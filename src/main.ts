import type { Alignment } from "./aligner";
import "./appearance";
import { download } from "./charts";
import { DEMO, DEMO_ROIS, demoName, isDemo } from "./demo";
import { DEFAULTS, type DetectParams } from "./detect";
import { ask } from "./dialogs";
import { clockAt, EXTENSION, isExperimentFile, newDetails, pack, unpack, type Details, type Experiment } from "./experiment";
import { deleteExperiment, listExperiments, openExperiment, saveExperiment, type Entry } from "./library";
import { Pool } from "./pool";
import { clearGroup, onGroup, onPickNeuron, onSeek, selectNeuron, setNow, setResults } from "./results";
import { cropToRois } from "./roi";
import { roiColor, RoiEditor } from "./roi-editor";
import { Stage } from "./stage";
import { svg } from "./svg";
import { onTheme, toggleTheme, token } from "./theme";
import type { Frame } from "./tiff";
import { Timeline } from "./timeline";
import { Viewer } from "./viewer";
import type { Analysis } from "./worker";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const button = (id: string) => $<HTMLButtonElement>(id);

const param = {
  cellSize: input("p-cell"), maxNeurons: input("p-count"), minBrightness: input("p-bright"), minCorrelation: input("p-corr"),
  maxAbsent: input("p-absent"), blur: input("p-blur"),
  projection: $<HTMLSelectElement>("p-projection"), detrend: input("p-detrend"),
};
const detail = {
  name: input("d-name"), researcher: input("d-researcher"), lab: input("d-lab"), sample: input("d-sample"),
  recorded: input("d-recorded"), start: input("d-start"), notes: $<HTMLTextAreaElement>("d-notes"),
};
const overlay = document.querySelector<SVGSVGElement>("#overlay")!;
const cells = document.querySelector<SVGGElement>("#cells")!;

interface Loaded extends Frame { name: string }

/** The open experiment. Its images may not be loaded, if it came from a file or the library. */
interface Document {
  id: string;
  created: string;
  saved: string;
  details: Details;
  files: string[];
  width: number;
  height: number;
  brightness: Float32Array;
  preview: string | null;
}

let doc: Document | null = null;
let dirty = false;
let frames: Loaded[] = [];
/** First and last frame in use */
let range: [number, number] = [0, 0];
/** Indexed like frames; empty until aligned */
let aligned: Alignment[] = [];
/** Frame the others were aligned to */
let reference: number | null = null;
/** Frame to align to next time, or null for the first in use */
let chosen: number | null = null;
let analysis: Analysis | null = null;
let frame = 0;
let original = false;
let selected: number | null = null;
/** Neurons picked out together from the peak timing chart */
let group: ReadonlySet<number> = new Set();
let tool: "select" | "hand" = "select";
let busy = false;
let timer: number | undefined;
let shown: Uint16Array | undefined;

// Leave a core for the UI. Each worker holds about 55 MB for 1344x1024 frames.
const pool = new Pool(Math.min(Math.max(navigator.hardwareConcurrency - 1, 1), 12));

// ---- Messages ----

let fade: number | undefined;

function say(text: string, stay = false) {
  const status = $("status");
  status.hidden = false;
  status.className = "";
  status.textContent = text;
  clearTimeout(fade);
  if (!stay) hideAfter(4000);
}

function hideAfter(ms: number) {
  fade = window.setTimeout(() => { $("status").hidden = true; }, ms);
}

function showError(e: unknown) {
  say(e instanceof Error ? e.message : String(e), true);
  $("status").className = "error";
  hideAfter(10_000);
}

const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(1)} s`;

// ---- Work ----

/** Runs one long operation at a time, with controls locked. */
async function exclusive(work: () => Promise<void>) {
  if (busy) return;
  busy = true;
  stop();
  update();
  try {
    await detecting;
    await work();
  } catch (e) {
    showError(e);
  } finally {
    busy = false;
    update();
  }
}

/** Call after any change worth saving. */
function touch() {
  dirty = true;
}

function closeDocument() {
  stop();
  doc = null;
  dirty = false;
  frames = [];
  range = [0, 0];
  aligned = [];
  reference = null;
  chosen = null;
  analysis = null;
  shown = undefined;
  frame = 0;
  original = false;
  pick(null);
  editor.cancel();
  editor.rois = [null, null];
}

/** Returns false if the person decides to stay. */
async function leaveDocument(): Promise<boolean> {
  if (!doc || !dirty) return true;
  const answer = await ask(`Save changes to “${doc.details.name}”?`, "Your changes will be lost if you don't save them.", [
    { value: "cancel", label: "Cancel" }, { value: "discard", label: "Don't save" }, { value: "save", label: "Save", main: true },
  ]);
  if (answer === "save") return save();
  return answer === "discard";
}

async function openFiles(list: File[]) {
  if (busy) return;
  const saved = list.find((f) => isExperimentFile(f.name));
  const files = list
    .filter((f) => /\.tiff?$/i.test(f.name) && !f.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!files.length) return saved ? importFile(saved) : showError("No TIF images found there.");

  // Images for the experiment that's already open, or a new one?
  const attaching = doc && !frames.length;
  if (!attaching && !(await leaveDocument())) return;

  await exclusive(async () => {
    const start = performance.now();
    if (!attaching) {
      // Drop the old stack first so two never sit in memory together.
      closeDocument();
      update();
    }
    const loaded: Loaded[][] = new Array(files.length);
    let count = 0;
    await pool.map(files.length, (i) => ({ type: "decode", file: files[i] }), (pages, i) => {
      loaded[i] = pages.map((p, n) => ({ ...p, name: pages.length > 1 ? `${files[i].name} (${n + 1})` : files[i].name }));
      say(`Loading ${++count} of ${files.length}`, true);
    });
    const all = loaded.flat();
    const [{ width, height }] = all;
    const odd = all.find((f) => f.width !== width || f.height !== height);
    if (odd) throw new Error(`${odd.name} is ${odd.width}×${odd.height}, but the first image is ${width}×${height}.`);

    if (attaching) {
      const d = doc!;
      const same = d.files.length === all.length && d.width === width && d.height === height && d.files.every((n, i) => n === all[i].name);
      if (same) return attach(all, start);
      const answer = await ask("These are different images", `“${d.details.name}” was made from ${d.files.length} frames starting with ${d.files[0]}.`, [
        { value: "cancel", label: "Cancel" }, { value: "new", label: "Start a new experiment", main: true },
      ]);
      if (answer !== "new" || !(await leaveDocument())) return say("Images not opened");
      closeDocument();
    }
    const folder = files[0].webkitRelativePath.split("/")[0];
    begin(all, newDetails(folder || "Untitled experiment"));
    say(`Loaded ${all.length} frames in ${seconds(start)}, assumed to be ${doc!.details.interval} minutes apart. Change this in Settings.`);
  });
}

/** Starts an experiment, or brings back the images of a saved demo. */
async function openDemo() {
  if (busy) return;
  const attaching = doc && !frames.length && isDemo(doc.files);
  if (!attaching && !(await leaveDocument())) return;
  await exclusive(async () => {
    const start = performance.now();
    if (!attaching) closeDocument();
    const all: Loaded[] = new Array(DEMO.frames);
    let count = 0;
    await pool.map(DEMO.frames, (index) => ({ type: "demo", index }), (made, i) => {
      all[i] = { ...made, name: demoName(i) };
      say(`Making ${++count} of ${DEMO.frames} demo frames`, true);
    });
    if (attaching) return attach(all, start);
    begin(all, { ...newDetails(DEMO.name), notes: DEMO.notes });
    editor.rois = DEMO_ROIS();
    say(`Made ${all.length} demo frames in ${seconds(start)}`);
  });
}

function begin(all: Loaded[], details: Details) {
  const [{ width, height }] = all;
  doc = {
    id: crypto.randomUUID(), created: new Date().toISOString(), saved: "", details,
    files: all.map((f) => f.name), width, height, brightness: brightnessOf(all), preview: null,
  };
  range = [0, all.length - 1];
  writeDetails();
  writeParams(DEFAULTS);
  showFrames(all);
  startSteps();
  setLayout("images");
}

function showFrames(all: Loaded[]) {
  frames = all;
  frame = Math.min(frame, all.length - 1);
  editor.setSize(all[0].width, all[0].height);
  stage.setSize(all[0].width, all[0].height);
  measureLevels();
  autoLevels();
}

/** Puts the original images back under a saved experiment. */
async function attach(all: Loaded[], start: number) {
  showFrames(all);
  if (!doc!.brightness.some(Boolean)) doc!.brightness = brightnessOf(all);
  if (reference !== null) await align(reference);
  if (wanted && !analysis) await detectNow();
  wanted = false;
  say(`Images opened in ${seconds(start)}`);
}

const brightnessOf = (all: Frame[]) => Float32Array.from(all, ({ data }) => {
  let sum = 0, n = 0;
  for (let i = 0; i < data.length; i += 13, n++) sum += data[i];
  return sum / n;
});

async function align(to = chosen ?? range[0]) {
  const start = performance.now();
  const [from, last] = range;
  const total = last - from + 1;
  const results: Alignment[] = new Array(frames.length);
  aligned = [];
  let count = 0;
  say("Preparing the reference frame", true);
  await pool.broadcast({ type: "reference", frame: frames[to] });
  await pool.map(total, (i) => ({ type: "align", pixels: frames[from + i].data }), (result, i) => {
    results[from + i] = result;
    say(`Aligning ${++count} of ${total}`, true);
  });
  aligned = results;
  reference = to;
  const failed = results.filter((r) => !r.ok).length;
  say(`Aligned ${total} frames in ${seconds(start)}` + (failed ? `. ${failed} couldn't be aligned and were left unchanged.` : ""));
}

async function detectNow() {
  const { width, height } = frames[0];
  const used: Frame[] = [];
  for (let i = range[0]; i <= range[1]; i++) used.push({ width, height, data: aligned[i]?.data ?? frames[i].data });
  const region = cropToRois(used, editor.rois);
  if (!region) {
    analysis = null;
    return;
  }
  const params = readParams();
  await pool.map(1, () => ({ type: "analyze", region, params }), (result) => { analysis = result; });
}

let detecting: Promise<void> | null = null;
let stale = false;
/** Neurons were detected in a saved file that doesn't include the results */
let wanted = false;

/** Updates results in the background. Changes made meanwhile cause one more run. */
function redetect(): Promise<void> {
  pick(null);
  if (detecting) {
    stale = true;
    return detecting;
  }
  detecting = (async () => {
    try {
      do {
        stale = false;
        await detectNow();
      } while (stale);
    } catch (e) {
      showError(e);
    } finally {
      detecting = null;
      update();
    }
  })();
  return detecting;
}

/** Something results depend on has changed. */
function changed() {
  touch();
  if (analysis && frames.length && !busy) void redetect();
  update();
}

const inUse = (i: number) => Number.isInteger(i) && i >= range[0] && i <= range[1];

function chooseReference(i: number) {
  if (inUse(i)) chosen = i;
  else say(`Choose a reference from the frames in use, ${range[0] + 1} to ${range[1] + 1}.`);
  update();
}

function setRange(from: number, to: number) {
  if (!frames.length || busy || (from === range[0] && to === range[1])) return;
  // Leaving out more frames keeps the alignment; bringing some back doesn't.
  const lost = aligned.length > 0 && (from < range[0] || to > range[1]);
  range = [from, to];
  if (chosen !== null && !inUse(chosen)) chosen = null;
  if (lost) {
    aligned = [];
    reference = null;
    analysis = null;
    say("Frames were added back, so align again.");
  }
  changed();
}

// ---- Saving ----

function snapshot(): Experiment {
  const d = doc!;
  return {
    id: d.id, created: d.created, saved: new Date().toISOString(), details: d.details, files: d.files, width: d.width, height: d.height,
    range, reference, rois: editor.rois, params: readParams(), brightness: d.brightness, detected: !!analysis, results: analysis,
    preview: frames.length ? makePreview() : d.preview,
  };
}

/** The first frame in use, at the current levels. */
function makePreview(): string {
  const { data, width, height } = frames[range[0]];
  const scale = Math.min(1, 900 / width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const g = canvas.getContext("2d")!;
  const image = g.createImageData(canvas.width, canvas.height);
  const [low, high] = levels();
  for (let y = 0, q = 0; y < canvas.height; y++) {
    const row = Math.floor(y / scale) * width;
    for (let x = 0; x < canvas.width; x++, q += 4) {
      const v = ((data[row + Math.floor(x / scale)] - low) / (high - low)) * 255;
      image.data[q] = image.data[q + 1] = image.data[q + 2] = v;
      image.data[q + 3] = 255;
    }
  }
  g.putImageData(image, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.8);
}

async function save(): Promise<boolean> {
  if (!doc) return false;
  try {
    await detecting;
    const e = snapshot();
    await saveExperiment(e);
    doc.saved = e.saved;
    doc.preview = e.preview;
    dirty = false;
    say(`Saved “${e.details.name}” to the library`);
    update();
    void showLibrary();
    return true;
  } catch (e) {
    showError(`Couldn't save: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

const fileName = (name: string) => (name.replace(/[^\p{L}\p{N} _.-]+/gu, "").trim() || "experiment") + EXTENSION;

async function exportFile() {
  if (!doc) return;
  await detecting;
  download(await pack(snapshot()), fileName(doc.details.name));
}

/** Opens an experiment someone exported. */
async function importFile(file: File) {
  try {
    const e = await unpack(file);
    // Don't let someone else's copy overwrite a different one with the same id.
    const mine = (await listExperiments().catch(() => [])).find((x) => x.id === e.id);
    const same = mine?.saved === e.saved;
    if (mine && !same) e.id = crypto.randomUUID();
    if (await leaveDocument()) openDocument(e, !same);
  } catch (e) {
    showError(e);
  }
}

function openDocument(e: Experiment, unsaved: boolean) {
  closeDocument();
  doc = {
    id: e.id, created: e.created, saved: unsaved ? "" : e.saved, details: e.details, files: e.files,
    width: e.width, height: e.height, brightness: e.brightness, preview: e.preview,
  };
  dirty = unsaved;
  range = e.range;
  reference = e.reference;
  // Trimming can leave out the frame that was aligned to.
  chosen = reference !== null && reference !== range[0] && inUse(reference) ? reference : null;
  analysis = e.results;
  wanted = e.detected;
  frame = e.range[0];
  editor.rois = e.rois;
  editor.setSize(e.width, e.height);
  stage.setSize(e.width, e.height);
  writeDetails();
  writeParams(e.params);
  startSteps();
  if (analysis) {
    step = reached = STEPS.length - 1;
    setLayout("split");
  } else setLayout("images");
  update();
  say(`Opened “${e.details.name}”`);
}

function entryRow(entry: Entry, manage: boolean) {
  const row = document.createElement("li");
  const open = document.createElement("button");
  open.className = "open";
  const picture = document.createElement(entry.preview ? "img" : "i");
  if (picture instanceof HTMLImageElement) {
    picture.src = entry.preview!;
    picture.alt = "";
  } else picture.className = "blank";
  const text = document.createElement("span");
  const name = document.createElement("b");
  name.textContent = entry.name;
  const about = document.createElement("small");
  about.textContent = [
    entry.researcher, new Date(entry.saved).toLocaleDateString(undefined, { dateStyle: "medium" }),
    entry.neurons === null ? `${entry.frames} frames` : `${entry.neurons} neurons`,
  ].filter(Boolean).join(", ");
  text.append(name, about);
  open.append(picture, text);
  open.onclick = async () => {
    try {
      if (busy || !(await leaveDocument())) return;
      openDocument(await openExperiment(entry), false);
      $<HTMLDialogElement>("library").close();
    } catch (e) {
      showError(e);
    }
  };
  row.append(open);
  if (manage) {
    const share = document.createElement("button");
    share.textContent = "Export";
    share.onclick = () => download(entry.file, fileName(entry.name));
    const remove = document.createElement("button");
    remove.textContent = "Delete";
    remove.onclick = async () => {
      const answer = await ask(`Delete “${entry.name}”?`, "It will be removed from this browser. Your images and exported files aren't affected.", [
        { value: "cancel", label: "Cancel" }, { value: "delete", label: "Delete", main: true },
      ]);
      if (answer !== "delete") return;
      await deleteExperiment(entry.id);
      if (doc?.id === entry.id) {
        doc.saved = "";
        dirty = true;
        update();
      }
      void showLibrary();
    };
    row.append(share, remove);
  }
  return row;
}

async function showLibrary() {
  let entries: Entry[] = [];
  try {
    entries = await listExperiments();
  } catch (e) {
    showError(`The library couldn't be opened: ${e instanceof Error ? e.message : e}`);
  }
  $("library-list").replaceChildren(...entries.map((e) => entryRow(e, true)));
  $("library-empty").hidden = entries.length > 0;
  $("recent-list").replaceChildren(...entries.slice(0, 5).map((e) => entryRow(e, false)));
  $("recent").hidden = !entries.length;
}

// ---- Steps ----

const STEPS = [...document.querySelectorAll<HTMLElement>(".step")].map((section) => ({
  section,
  head: section.querySelector("button")!,
  number: section.querySelector("i")!,
  summary: section.querySelector("small")!,
  controls: section.querySelector("fieldset")!,
}));
const [IMAGES, FRAMES, ALIGN, REGIONS, NEURONS, DETAILS] = [0, 1, 2, 3, 4, 5];

let guided = localStorage.getItem("guided") !== "false";
let step = 0;
/** Furthest step visited, for the guide's ticks */
let reached = 0;
/** Sections open when the guide is off */
const open = new Set([IMAGES, FRAMES, ALIGN, REGIONS, NEURONS]);

const canLeave = (i: number) => !!doc && !busy && (i !== REGIONS || editor.rois.some(Boolean)) && (i !== NEURONS || !!analysis);
const canVisit = (i: number) => i <= reached && STEPS.every((_, j) => j >= i || canLeave(j));

function startSteps() {
  step = guided && doc ? FRAMES : IMAGES;
  reached = step;
  if (!frames.length) step = reached = IMAGES;
}

function goTo(next: number) {
  if (step === REGIONS) editor.cancel();
  step = next;
  reached = Math.max(reached, next);
  if (guided && step === REGIONS && frames.length && !editor.rois.some(Boolean)) editor.draw(0);
  update();
  STEPS[next].section.scrollIntoView({ block: "nearest" });
}

function updateSteps() {
  while (guided && step > 0 && !busy && !canVisit(step)) step--;
  const count = doc ? range[1] - range[0] + 1 : 0;
  const good = analysis?.neurons.filter((n) => n.good).length;
  const rois = editor.rois.filter(Boolean).length;
  const done = [!!doc, !!doc && reached > FRAMES, reference !== null, rois > 0, !!analysis, !!doc?.saved && !dirty];
  const summary = [
    doc ? `${doc.files.length} frames` : "", doc && reached > FRAMES ? (count < doc.files.length ? `${count} used` : "All used") : "",
    reference !== null ? `Aligned to frame ${reference + 1}` : doc && reached > ALIGN ? "Skipped" : "", rois ? `${rois} drawn` : "",
    analysis ? `${good} good` : "", doc?.saved && !dirty ? "Saved" : "",
  ];
  STEPS.forEach(({ section, head, number, summary: text, controls }, i) => {
    const current = guided && i === step;
    const isOpen = guided ? current : open.has(i);
    section.classList.toggle("open", isOpen);
    section.classList.toggle("current", current);
    section.classList.toggle("done", done[i] && !current);
    head.setAttribute("aria-expanded", String(isOpen));
    head.disabled = guided && !canVisit(i);
    if (done[i] && !current) {
      const tick = svg("svg", { viewBox: "0 0 20 20" });
      tick.append(svg("use", { href: "#i-check" }));
      number.replaceChildren(tick);
    } else number.textContent = String(i + 1);
    text.textContent = summary[i];
    controls.disabled = busy || (i !== IMAGES && !doc) || (!frames.length && i >= FRAMES && i <= NEURONS);
  });
  $("inspector").classList.toggle("guided", guided);
  const last = step === STEPS.length - 1;
  button("back").disabled = step === 0 || busy;
  button("next").hidden = last;
  button("next").disabled = !canLeave(step);
  // While a step has its own main action to do first, moving on is the quiet option.
  const skipping = step === ALIGN && reference === null;
  button("next").textContent = skipping ? "Skip" : "Continue";
  button("next").classList.toggle("primary", !skipping && canLeave(step));
  button("detect").classList.toggle("primary", !analysis);
  button("align").classList.toggle("primary", reference === null);
}

// ---- Layout ----

function press(group: string, value: string) {
  for (const b of document.querySelectorAll<HTMLButtonElement>(`#${group} button`)) b.setAttribute("aria-pressed", String(b.value === value));
}

function setLayout(layout: string) {
  $("panes").dataset.layout = layout;
  press("layout", layout);
}

function setSplit(percent: number) {
  const p = Math.min(Math.max(percent, 20), 80);
  $("panes").style.setProperty("--split", String(p));
  $("divider").setAttribute("aria-valuenow", String(Math.round(p)));
  localStorage.setItem("split", String(p));
}

// ---- Levels ----

let histogram = new Uint32Array(0);
const levels = (): [number, number] => [Number(input("low").value), Number(input("high").value)];
let auto: [number, number] = [0, 1];

function measureLevels() {
  // Every 112th pixel of up to 16 frames is plenty.
  const sample: number[] = [];
  const every = Math.max(1, Math.floor(frames.length / 16));
  for (let f = 0; f < frames.length; f += every) for (let i = 0; i < frames[f].data.length; i += 112) sample.push(frames[f].data[i]);
  const sorted = Uint16Array.from(sample).sort();
  const at = (q: number) => sorted[Math.floor(q * (sorted.length - 1))];
  auto = [at(0.005), Math.max(at(0.997), at(0.005) + 1)];
  const min = Math.floor(at(0) * 0.95);
  const max = Math.min(65535, Math.ceil(Math.max(at(0.9999) * 1.1, at(0) + 2)));
  for (const slider of [input("low"), input("high")]) {
    slider.min = String(min);
    slider.max = String(max);
  }
  histogram = new Uint32Array(124);
  for (const v of sorted) if (v <= max) histogram[Math.min(Math.floor(((v - min) / (max - min)) * 124), 123)]++;
}

function autoLevels() {
  [input("low").value, input("high").value] = auto.map(String);
  drawLevels();
}

function drawLevels() {
  const [low, high] = levels();
  $("levels-out").textContent = `${low} to ${high}`;
  const canvas = $<HTMLCanvasElement>("histogram");
  const { clientWidth: w, clientHeight: h } = canvas;
  if (w && histogram.length) {
    canvas.width = w * devicePixelRatio;
    canvas.height = h * devicePixelRatio;
    const g = canvas.getContext("2d")!;
    g.scale(devicePixelRatio, devicePixelRatio);
    const top = Math.sqrt(Math.max(...histogram));
    const min = Number(input("low").min), max = Number(input("low").max);
    g.fillStyle = token("text");
    histogram.forEach((n, i) => {
      const value = min + ((i + 0.5) / histogram.length) * (max - min);
      g.globalAlpha = value < low || value > high ? 0.18 : 0.65;
      const tall = (Math.sqrt(n) / top) * h;
      // Line up with the slider thumbs, which stop half their width from the ends.
      g.fillRect(5.5 + (i / histogram.length) * (w - 11), h - tall, (w - 11) / histogram.length - 0.5, tall);
    });
  }
  requestDraw();
}

// ---- Image ----

let pending = false;
function requestDraw() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    draw();
  });
}

function draw() {
  if (!doc) return;
  $("position").querySelector("b")!.textContent = String(frame + 1);
  const { interval, start } = doc.details;
  $("position").querySelector("span")!.textContent = [`${((frame * interval) / 60).toFixed(1)} h`, clockAt(start, frame * interval)].filter(Boolean).join(" ");
  $("view").classList.toggle("unused", frame < range[0] || frame > range[1]);
  timeline.setFrame(frame);
  setNow(frame);
  const image = frames[frame];
  if (!image || !viewer) return;
  const result = aligned[frame];
  const data = result && !original ? result.data : image.data;
  if (data !== shown) {
    viewer.setFrame({ width: image.width, height: image.height, data });
    shown = data;
  }
  viewer.draw(...levels());
  readPixel();
  const { tx, ty, theta } = result?.transform ?? { tx: 0, ty: 0, theta: 0 };
  $("shift").textContent = !result ? "Not used" : result.ok ? `${tx.toFixed(2)}, ${ty.toFixed(2)} px` : "Not aligned";
  $("rotation").textContent = `${((theta * 180) / Math.PI).toFixed(3)}°`;
  $("match").textContent = result ? `${result.matchBefore.toFixed(3)} to ${result.matchAfter.toFixed(3)}` : "";
}

let pointer: [number, number] | null = null;
function readPixel() {
  const [x, y] = pointer ?? [-1, -1];
  const inside = doc && shown && x >= 0 && y >= 0 && x < doc.width && y < doc.height;
  $("pixel").textContent = inside ? `x ${x}  y ${y}  value ${shown![y * doc!.width + x]}` : "";
}

function drawCells() {
  const visible = input("show-cells").checked;
  const r = readParams().cellSize / 2 + 1;
  cells.replaceChildren(...(analysis?.neurons ?? []).flatMap((n, i) => {
    const chosen = i === selected;
    const grouped = group.has(i);
    if (!chosen && !grouped && !(visible && (n.good || input("show-rejected").checked))) return [];
    return [svg("circle", {
      cx: n.x, cy: n.y, r: chosen ? r + 2 : r, "vector-effect": "non-scaling-stroke", "stroke-width": chosen ? 2.5 : grouped ? 2 : 1.25,
      stroke: chosen || grouped || !n.good ? "#fff" : roiColor(n.roi), "stroke-opacity": n.good || chosen || grouped ? (group.size && !grouped && !chosen ? 0.35 : 1) : 0.6,
      ...(grouped ? { fill: roiColor(n.roi), class: "grouped" } : {}),
      ...(n.good ? {} : { "stroke-dasharray": "2 2" }),
    })];
  }));
}

function pick(i: number | null) {
  if (i === selected) return;
  selected = i;
  selectNeuron(i);
  const n = i === null ? undefined : analysis?.neurons[i];
  $("picked").hidden = !n;
  if (n) $("picked").textContent = `Neuron ${i}: ROI ${n.roi + 1}, x ${n.x}, y ${n.y}, ${n.good ? "good" : "rejected"}`;
  drawCells();
}

function pickAt([x, y]: [number, number]) {
  let best: number | null = null;
  let distance = Math.max(readParams().cellSize, 8);
  analysis?.neurons.forEach((n, i) => {
    if (!n.good && !input("show-rejected").checked) return;
    const d = Math.hypot(n.x - x, n.y - y);
    if (d < distance) [best, distance] = [i, d];
  });
  pick(best);
}

function seek(i: number) {
  if (!doc) return;
  frame = Math.min(Math.max(i, 0), doc.files.length - 1);
  requestDraw();
}

function setPlayIcon(name: "play" | "pause") {
  button("play").querySelector("use")!.setAttribute("href", `#i-${name}`);
  button("play").setAttribute("aria-label", name === "play" ? "Play" : "Pause");
}

function stop() {
  clearInterval(timer);
  timer = undefined;
  setPlayIcon("play");
}

function togglePlay() {
  if (timer !== undefined) return stop();
  if (frames.length < 2) return;
  setPlayIcon("pause");
  // Plays the frames in use, round and round.
  timer = window.setInterval(() => seek(frame >= range[1] || frame < range[0] ? range[0] : frame + 1), 1000 / 24);
}

function setTool(next: typeof tool) {
  tool = next;
  stage.hand = tool === "hand";
  $("stage").classList.toggle("hand", stage.hand);
  updateTools();
}

function startDrawing(roi: 0 | 1) {
  if (!frames.length || editor.locked) return;
  setTool("select");
  if ($("panes").dataset.layout === "graphs") setLayout("split");
  editor.draw(roi);
}

function updateTools() {
  button("tool-select").setAttribute("aria-pressed", String(tool === "select" && editor.draft === null));
  button("tool-hand").setAttribute("aria-pressed", String(tool === "hand"));
  for (const roi of [0, 1] as const) {
    button(`tool-${roi}`).setAttribute("aria-pressed", String(editor.draft === roi));
    button(`tool-${roi}`).disabled = !frames.length || editor.locked;
  }
}

function updateScale(scale: number) {
  $("zoom").textContent = doc ? `${Math.round(scale * 100)}%` : "";
  const size = doc?.details.pixelSize;
  $("scale").hidden = !size;
  if (!size) return;
  const perPixel = size / scale;
  const target = perPixel * 110;
  const base = 10 ** Math.floor(Math.log10(target));
  const length = [5, 2, 1].map((m) => m * base).find((v) => v <= target)!;
  $("scale").querySelector("i")!.style.width = `${length / perPixel}px`;
  $("scale").querySelector("span")!.textContent = length >= 1000 ? `${length / 1000} mm` : `${+length.toPrecision(2)} µm`;
}

// ---- Fields ----

function readParams(): DetectParams {
  const n = (field: HTMLInputElement, fallback: number) => (field.value !== "" && field.checkValidity() ? field.valueAsNumber : fallback);
  return {
    cellSize: n(param.cellSize, DEFAULTS.cellSize), maxNeurons: n(param.maxNeurons, DEFAULTS.maxNeurons),
    minBrightness: n(param.minBrightness, DEFAULTS.minBrightness), minCorrelation: n(param.minCorrelation, DEFAULTS.minCorrelation),
    maxAbsent: n(param.maxAbsent, DEFAULTS.maxAbsent), blur: n(param.blur, DEFAULTS.blur),
    projection: param.projection.value === "mean" ? "mean" : "max", detrend: param.detrend.checked,
  };
}

function writeParams(p: DetectParams) {
  for (const key of ["cellSize", "maxNeurons", "minBrightness", "minCorrelation", "blur"] as const) param[key].value = String(p[key]);
  param.maxAbsent.value = Number.isFinite(p.maxAbsent) ? String(p.maxAbsent) : "";
  param.projection.value = p.projection;
  param.detrend.checked = p.detrend;
}

function writeDetails() {
  const d = doc!.details;
  for (const key of Object.keys(detail) as (keyof typeof detail)[]) detail[key].value = d[key];
  input("interval").value = String(d.interval);
  input("pixel-size").value = d.pixelSize ? String(d.pixelSize) : "";
}

// ---- Everything on screen ----

function update() {
  const live = frames.length > 0;
  $("welcome").hidden = !!doc;
  $("view").hidden = $("tools").hidden = $("readout").hidden = !doc;
  $("canvas").hidden = !live;
  $("levels").hidden = !live;
  const preview = $<HTMLImageElement>("preview");
  preview.hidden = live || !doc?.preview;
  if (!preview.hidden && preview.src !== doc!.preview) preview.src = doc!.preview!;
  $("missing").hidden = !doc || live || busy;
  const demo = !!doc && isDemo(doc.files);
  $("missing-text").textContent = `Showing a saved preview. ${demo ? "Make the demo images again" : "Open the original images"} to browse frames.`;
  $("missing-open").textContent = demo ? "Make images" : "Open images";

  $("doc").hidden = !doc;
  $("doc-name").textContent = doc?.details.name ?? "";
  $("doc-state").textContent = !doc ? "" : dirty ? "Edited" : doc.saved ? "Saved" : "";
  document.title = doc ? `${doc.details.name} - Suprachron` : "Suprachron";
  button("save").disabled = !doc || busy || (!dirty && !!doc.saved);
  for (const id of ["open-folder", "open-files", "welcome-folder", "welcome-demo", "missing-open"]) button(id).disabled = busy || !viewer;
  button("play").disabled = frames.length < 2;
  $<HTMLFieldSetElement>("experiment-settings").disabled = !doc || busy;

  editor.locked = busy || !live || (guided && step < REGIONS);
  for (const roi of [0, 1] as const) {
    $(`draw-${roi}`).textContent = editor.rois[roi] ? "Redraw" : "Draw";
    $(`clear-${roi}`).hidden = !editor.rois[roi];
  }
  button("detect").disabled = !editor.rois.some(Boolean);
  $("detect").textContent = analysis ? "Detect again" : "Detect neurons";
  $("detected-info").hidden = !analysis;
  $("aligned-info").hidden = !aligned.length;
  press("compare", original ? "original" : "aligned");
  if (doc) {
    input("from").value = String(range[0] + 1);
    input("to").value = String(range[1] + 1);
    input("reference").value = String((chosen ?? range[0]) + 1);
    input("reference").min = String(range[0] + 1);
    input("reference").max = String(range[1] + 1);
    input("from").max = input("to").max = String(doc.files.length);
  }
  updateSteps();
  updateTools();
  drawCells();
  editor.render();
  timeline.set({
    count: doc?.files.length ?? 0, range, values: doc?.brightness ?? new Float32Array(), interval: doc?.details.interval ?? 30,
    editable: live && !busy && (!guided || step === FRAMES),
  });
  stage.refresh();
  setResults(analysis, doc?.details.interval ?? 30, range[0], doc?.details.start ?? "");
  drawLevels();
}

// ---- Wiring ----

const editor = new RoiEditor(overlay, changed, (roi) => {
  $("hint").hidden = roi === null;
  if (roi !== null) $("hint").textContent = `Click around ROI ${roi + 1}. Click the first point or press Enter to finish, Escape to cancel.`;
  updateTools();
}, pickAt);
const stage = new Stage($("stage"), $("view"), updateScale);
const timeline = new Timeline($("timeline"), (i) => { stop(); seek(i); }, ([from, to], final) => {
  if (final) setRange(from, to);
  else {
    input("from").value = String(from + 1);
    input("to").value = String(to + 1);
  }
});

let viewer: Viewer | undefined;
try {
  viewer = new Viewer($<HTMLCanvasElement>("canvas"));
} catch (e) {
  showError(e);
}

onSeek((i) => { stop(); seek(i); });
onPickNeuron((i) => pick(i === selected ? null : i));
onGroup((neurons) => { group = neurons; drawCells(); });
onTheme(() => { timeline.draw(); drawLevels(); editor.render(); drawCells(); });

const click = (id: string, f: () => void) => { $(id).onclick = f; };
click("theme", toggleTheme);
click("toggle-inspector", () => {
  const hidden = document.querySelector("main")!.classList.toggle("no-inspector");
  $("toggle-inspector").setAttribute("aria-pressed", String(!hidden));
});
click("save", save);
click("save-details", save);
click("export", () => void exportFile().catch(showError));
click("play", togglePlay);
click("auto", autoLevels);
click("align", () => void exclusive(async () => {
  await align();
  touch();
  if (analysis) await detectNow();
}));
click("detect", async () => {
  const start = performance.now();
  touch();
  await redetect();
  if (!analysis) return;
  if (!analysis.neurons.length) return say("No neurons found. Try a lower brightness or a smaller cell diameter in Detection settings.");
  if ($("panes").dataset.layout === "images") setLayout("split");
  say(`Detected ${analysis.neurons.length} neurons in ${seconds(start)}${aligned.length ? "" : ", on frames that aren't aligned"}`);
});
click("reference-here", () => chooseReference(frame));
click("trim-start", () => setRange(frame, Math.max(frame, range[1])));
click("trim-end", () => setRange(Math.min(frame, range[0]), frame));
click("trim-reset", () => setRange(0, frames.length - 1));
click("tool-select", () => { editor.cancel(); setTool("select"); });
click("tool-hand", () => { editor.cancel(); setTool("hand"); });
click("zoom-in", () => stage.zoom(1.4));
click("zoom-out", () => stage.zoom(1 / 1.4));
click("zoom-fit", () => stage.fit());
for (const roi of [0, 1] as const) {
  click(`tool-${roi}`, () => startDrawing(roi));
  click(`draw-${roi}`, () => startDrawing(roi));
  click(`clear-${roi}`, () => editor.clear(roi));
}
click("back", () => goTo(step - 1));
click("next", () => goTo(step + 1));
STEPS.forEach(({ head }, i) => {
  head.onclick = () => {
    if (guided) return goTo(i);
    if (!open.delete(i)) open.add(i);
    update();
  };
});
input("guided").checked = guided;
input("guided").onchange = () => {
  guided = input("guided").checked;
  localStorage.setItem("guided", String(guided));
  if (guided) {
    // Pick up wherever the work has got to.
    reached = !doc ? IMAGES : analysis ? DETAILS : editor.rois.some(Boolean) ? NEURONS : reference !== null ? REGIONS : FRAMES;
    step = reached;
  }
  update();
};

$("layout").onclick = (e) => {
  const { value } = e.target as HTMLButtonElement;
  if (value) setLayout(value);
};
$("compare").onclick = (e) => {
  const { value } = e.target as HTMLButtonElement;
  if (!value) return;
  original = value === "original";
  press("compare", value);
  requestDraw();
};
$("divider").onpointerdown = (e) => {
  e.preventDefault();
  $("divider").setPointerCapture(e.pointerId);
  const box = $("panes").getBoundingClientRect();
  $("divider").onpointermove = (m) => setSplit(((m.clientX - box.left) / box.width) * 100);
  $("divider").onlostpointercapture = () => { $("divider").onpointermove = null; };
};
$("divider").onkeydown = (e) => {
  const by = { ArrowLeft: -2, ArrowRight: 2 }[e.key];
  if (!by) return;
  e.stopPropagation();
  setSplit(Number($("divider").getAttribute("aria-valuenow")) + by);
};
setSplit(Number(localStorage.getItem("split")) || 52);

input("low").oninput = () => {
  if (+input("low").value >= +input("high").value) input("low").value = String(+input("high").value - 1);
  drawLevels();
};
input("high").oninput = () => {
  if (+input("high").value <= +input("low").value) input("high").value = String(+input("low").value + 1);
  drawLevels();
};
for (const field of Object.values(param)) field.onchange = changed;
input("show-cells").onchange = input("show-rejected").onchange = drawCells;
input("from").onchange = input("to").onchange = () => {
  const from = input("from").valueAsNumber - 1, to = input("to").valueAsNumber - 1;
  if (Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from <= to && to < frames.length) setRange(from, to);
  update();
};
input("reference").onchange = () => chooseReference(input("reference").valueAsNumber - 1);
for (const key of Object.keys(detail) as (keyof typeof detail)[]) {
  detail[key].oninput = () => {
    if (!doc) return;
    doc.details = { ...doc.details, [key]: detail[key].value };
    if (key === "name" && !detail.name.value.trim()) doc.details.name = "Untitled experiment";
    touch();
    update();
  };
}
input("interval").onchange = input("pixel-size").onchange = () => {
  if (!doc) return;
  const interval = input("interval").valueAsNumber, pixelSize = input("pixel-size").valueAsNumber;
  doc.details = { ...doc.details, interval: interval > 0 ? interval : doc.details.interval, pixelSize: pixelSize > 0 ? pixelSize : null };
  writeDetails();
  touch();
  update();
};

// Opening files
for (const id of ["open-folder", "welcome-folder"]) click(id, () => input("folder").click());
click("missing-open", () => { if (doc && isDemo(doc.files)) void openDemo(); else input("folder").click(); });
click("welcome-demo", () => void openDemo());
click("open-files", () => input("files").click());
click("welcome-file", () => input("file").click());
click("library-file", () => input("file").click());
for (const id of ["folder", "files", "file"]) {
  input(id).onchange = () => {
    const files = [...(input(id).files ?? [])];
    input(id).value = ""; // so choosing the same folder again still fires
    $<HTMLDialogElement>("library").close();
    if (files.length) void openFiles(files);
  };
}
click("library-open", () => {
  void showLibrary();
  $<HTMLDialogElement>("library").showModal();
});
click("settings-open", () => $<HTMLDialogElement>("settings").showModal());
click("library-close", () => $<HTMLDialogElement>("library").close());

addEventListener("dragover", (e) => {
  e.preventDefault();
  $("stage").classList.add("drop");
});
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("stage").classList.remove("drop"); });
addEventListener("drop", async (e) => {
  e.preventDefault();
  $("stage").classList.remove("drop");
  if (!viewer) return;
  // Entries must be read before the event ends; folders are then opened one level deep.
  const entries = [...(e.dataTransfer?.items ?? [])].map((i) => i.webkitGetAsEntry()).filter((x) => x !== null);
  try {
    const files = await Promise.all(entries.map(readEntry));
    if (files.length) await openFiles(files.flat());
  } catch (error) {
    showError(error);
  }
});

async function readEntry(entry: FileSystemEntry): Promise<File[]> {
  const file = (f: FileSystemEntry) => new Promise<File>((resolve, reject) => (f as FileSystemFileEntry).file(resolve, reject));
  if (entry.isFile) return [await file(entry)];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const found: FileSystemEntry[] = [];
  // Folders are handed over in batches of up to 100.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    found.push(...batch);
  }
  return Promise.all(found.filter((f) => f.isFile).map(file));
}

$("stage").addEventListener("pointermove", (e) => {
  if (!doc) return;
  const box = $("view").getBoundingClientRect();
  pointer = [Math.floor(((e.clientX - box.left) / box.width) * doc.width), Math.floor(((e.clientY - box.top) / box.height) * doc.height)];
  readPixel();
});
$("stage").addEventListener("pointerleave", () => { pointer = null; readPixel(); });
addEventListener("pointerdown", (e) => {
  for (const menu of document.querySelectorAll<HTMLDetailsElement>(".menu[open]")) if (!menu.contains(e.target as Node)) menu.open = false;
});

const keys: Record<string, () => void> = {
  " ": togglePlay, v: () => $("tool-select").click(), h: () => $("tool-hand").click(),
  "1": () => startDrawing(0), "2": () => startDrawing(1),
  "+": () => stage.zoom(1.4), "=": () => stage.zoom(1.4), "-": () => stage.zoom(1 / 1.4), "0": () => stage.fit(),
  i: () => button("trim-start").click(), o: () => button("trim-end").click(), Escape: () => { pick(null); clearGroup(); },
};
addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "s") {
    e.preventDefault();
    if (!button("save").disabled) void save();
    return;
  }
  const target = e.target as HTMLElement;
  if (!doc || e.metaKey || e.ctrlKey || e.altKey || target.closest("input:not([type=range], [type=checkbox]), select, textarea, dialog")) return;
  if (e.key === " " && target.closest("button, summary, input")) return;
  const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (by && !target.closest("input")) {
    e.preventDefault();
    stop();
    seek(frame + by * (e.shiftKey ? 10 : 1));
  } else if (keys[e.key] && editor.draft === null) {
    e.preventDefault();
    keys[e.key]();
  }
});
addEventListener("beforeunload", (e) => { if (dirty) e.preventDefault(); });

writeParams(DEFAULTS);
input("interval").value = "30";
setLayout("images");
update();
void showLibrary();
