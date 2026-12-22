import { download, drawLines, drawRose, savePng, type Chart, type Hand, type Line, type Span } from "./charts";
import { DETREND_WINDOW, type Neuron } from "./detect";
import { clockAt, minuteOfDay } from "./experiment";
import { findCycles, lombScargle, mean, peaksAndTroughs, raoSpacing, rayleigh, type Cycle, type Periodogram } from "./stats";
import { customColor, onTheme, token, type ColorName } from "./theme";
import type { Analysis } from "./worker";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const MAX_BEHIND = 60;
const HOURS = 60;

const VIEWS = ["all", "intensity", "traces", "period", "timing"] as const;
type View = (typeof VIEWS)[number];

const el = {
  pane: $("graphs"), empty: $("graphs-empty"), body: $("charts"), tools: $("graph-tools"),
  rejected: $<HTMLInputElement>("use-rejected"), marks: $<HTMLInputElement>("show-marks"),
  minPeriod: $<HTMLInputElement>("min-period"), maxPeriod: $<HTMLInputElement>("max-period"),
  intensity: $("chart-intensity"), traces: $("chart-traces"), tracesNote: $("traces-note"),
  period: $("chart-period"), periodNote: $("period-note"),
  rose: $("chart-rose"), cycles: $("cycles"), cyclesNote: $("cycles-note"), cyclesBody: $("cycles-body"),
};

export type CsvCell = string | number;
/** Quotes cells when needed; numbers are written in full. */
export const csv = (rows: CsvCell[][]) =>
  rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replaceAll('"', '""')}"` : c)).join(",")).join("\n") + "\n";
const saveCsv = (name: string, rows: CsvCell[][]) => download(new Blob([csv(rows)], { type: "text/csv" }), name);

const showP = (p: number) => (p < 0.001 ? "< 0.001" : p.toFixed(3));

interface Test { r: number; p: number; direction: number; rao: { u: number; p: number } | null }

let analysis: Analysis | null = null;
let interval = 30;
/** First frame used, so hours and frame numbers match the timeline */
let offset = 0;
/** Clock time of the first image, if known */
let start = "";
let view: View = "all";
let roi: "both" | "0" | "1" = "both";
let selected: number | null = null;
let current = 0;
let seek: (frame: number) => void = () => {};

let cycles: Cycle[] = [];
let tests: Test[] = [];
let picked = 0;
let periodograms: (Periodogram | null)[] = [];
/** Neurons picked out by clicking the peak timing chart */
let group: { key: string; neurons: Set<number> } | null = null;

type Plot = "intensity" | "traces" | "period";
let drawn: Partial<Record<Plot, Chart>> = {};
let hand: Hand | null = null;
/** Zoom, shared by the two time charts */
const views: { time: Span | null; period: Span | null } = { time: null, period: null };
const hidden: Record<Plot, Set<string>> = { intensity: new Set(), traces: new Set(), period: new Set() };
let pickNeuron: (i: number) => void = () => {};
let groupChanged: (neurons: ReadonlySet<number>) => void = () => {};

export const onSeek = (f: (frame: number) => void) => { seek = f; };

export const onPickNeuron = (f: (i: number) => void) => { pickNeuron = f; };
export const onGroup = (f: (neurons: ReadonlySet<number>) => void) => { groupChanged = f; };

function setGroup(next: typeof group) {
  if (!next && !group) return;
  group = next;
  groupChanged(next?.neurons ?? new Set());
}

/** Forgets the picked wedge. */
export function clearGroup() {
  if (!group) return;
  setGroup(null);
  paint();
}

export function setResults(a: Analysis | null, minutes: number, first: number, clock: string) {
  const same = a === analysis && minutes === interval && first === offset;
  if (same && clock === start) return;
  start = clock;
  if (!a || minutes !== interval || first !== offset) views.time = views.period = null;
  if (same) return paint();
  analysis = a;
  interval = minutes;
  offset = first;
  compute();
}

/** Marks the current frame on the time charts, and on the dial. */
export function setNow(frame: number) {
  current = frame;
  for (const name of ["intensity", "traces"] as const) drawn[name]?.now((frame * interval) / HOURS);
  const c = cycles[picked];
  if (!hand || !c) return;
  // The same scale as the wedges, so the hand meets each one as its neurons peak.
  const t = frame - offset;
  hand(dial(c).turn(t), t >= c.start && t <= c.end);
}

export function selectNeuron(i: number | null) {
  selected = i;
  paintTime();
}

const shownRois = () => ([0, 1] as const).filter((r) => roi === "both" || roi === String(r));
const included = (n: Neuron) => n.good || el.rejected.checked;
const color = (r: 0 | 1) => token(`roi-${r + 1}`);
const averageColor = (r: 0 | 1) => customColor(`average-${r + 1}` as ColorName) ?? color(r);

/** The slow part: statistics. Drawing happens separately so resizing stays smooth. */
function compute() {
  setGroup(null);
  if (analysis) {
    const { neurons, intensity } = analysis;
    const frames = (intensity[0] ?? intensity[1])!.length;
    const hours = Float64Array.from({ length: frames }, (_, i) => (i * interval) / HOURS);
    const limits = { minPeriod: Number(el.minPeriod.value) || 0, maxPeriod: Number(el.maxPeriod.value) || Infinity };
    periodograms = intensity.map((y) => (y ? lombScargle(hours, y, limits) : null));
    const rois = shownRois();
    const use = neurons.flatMap((n, i) => (rois.includes(n.roi) && included(n) ? [i] : []));
    cycles = findCycles(use.map((i) => neurons[i].trace), use);
    tests = cycles.map((c) => ({ ...rayleigh(c.theta), rao: raoSpacing(c.peaks.map((p) => p - c.start), c.end - c.start) }));
    picked = Math.min(picked, Math.max(cycles.length - 1, 0));
  }
  paint();
}

export function paint() {
  el.empty.hidden = !!analysis;
  el.body.hidden = el.tools.hidden = !analysis;
  drawn = {};
  hand = null;
  if (!analysis || !el.pane.clientWidth) return;
  el.body.dataset.view = view;
  for (const card of el.body.querySelectorAll<HTMLElement>("section")) {
    card.hidden = view !== "all" && card.dataset.chart !== view;
  }
  paintTime();
  paintPeriod();
  if (shows("timing")) {
    el.cycles.hidden = !cycles.length;
    el.cyclesNote.textContent = cycles.length
      ? (group ? `${group.neurons.size} picked out in the image and the Neurons graph. Click the wedge again to clear. ` : "Click a wedge to pick out its neurons. ") +
        "The green hand is the current frame, and is faint outside this cycle. " +
        (minuteOfDay(start, 0) !== null
          ? `The dial shows the time of day, with midnight at the top, for images starting at ${start}. ` +
            "In the table, each trough-to-trough cycle counts as a full turn, so the start time doesn't affect r or p. "
          : "Hours are scaled so each trough-to-trough cycle lasts 24, starting from the first neuron to peak. " +
            "Set the time of the first image in Settings to see the time of day instead. ") +
        "r runs from 0 (scattered) to 1 (all together). Good neurons are chosen because they correlate, which by itself " +
        "favours a low p; include rejected neurons to check."
      : "No complete cycle found. This needs at least two troughs in the average neuron trace, so usually more than two days of images.";
    if (cycles.length) drawCycles();
  }
}

/** What every chart needs to be zoomed and to have lines switched off. */
function controls(name: Plot) {
  const axis = name === "period" ? "period" : "time";
  const repaint = axis === "time" ? paintTime : paintPeriod;
  document.querySelector<HTMLElement>(`[data-unzoom="${name}"]`)!.hidden = !views[axis];
  return {
    view: views[axis], hidden: hidden[name],
    onView: (view: Span | null) => {
      if (!view && !views[axis]) return;
      views[axis] = view;
      repaint();
    },
    onToggle: (line: string) => {
      if (!hidden[name].delete(line)) hidden[name].add(line);
      repaint();
    },
  };
}

/** The two charts with time along the bottom. */
function paintTime() {
  delete drawn.intensity;
  delete drawn.traces;
  if (!analysis || !el.pane.clientWidth) return;
  const { neurons, intensity } = analysis;
  const rois = shownRois();
  const frames = (intensity[0] ?? intensity[1])!.length;
  const hours = Float64Array.from({ length: frames }, (_, i) => ((i + offset) * interval) / HOURS);
  const marks = (y: ArrayLike<number>) => (el.marks.checked ? peaksAndTroughs(y) : {});
  const frameAt = (h: number) => Math.round((h * HOURS) / interval);
  const timed = {
    xLabel: "Hours", peakColor: customColor("peak"), troughColor: customColor("trough"),
    at: (h: number) => [`${h.toFixed(1)} h`, clockAt(start, h * HOURS), `frame ${frameAt(h) + 1}`].filter(Boolean).join(", "),
    gap: (h: number) => `${h.toFixed(1)} h`,
    pick: (h: number) => seek(frameAt(h)),
  };

  if (shows("intensity")) {
    const lines = rois.flatMap((r): Line[] => {
      const y = intensity[r];
      return y ? [{ name: `ROI ${r + 1}`, color: color(r), x: hours, y, ...marks(y) }] : [];
    });
    if (lines.length) {
      drawn.intensity = drawLines(el.intensity, {
        ...timed, ...controls("intensity"), onHover: (x) => drawn.traces?.hover(x), label: "Mean brightness of each ROI over time", lines, yLabel: "Mean brightness", digits: 1, height: height(el.intensity),
      });
    } else el.intensity.replaceChildren("This ROI hasn't been drawn.");
  }

  if (shows("traces")) {
    let undrawn = 0;
    const lines = rois.flatMap((r): Line[] => {
      const own = neurons.flatMap((n, id) => (n.roi === r && included(n) ? [{ id, y: n.trace, strong: !!group?.neurons.has(id) }] : []));
      if (!own.length) return [];
      const behind = own.filter((n, i) => i < MAX_BEHIND || n.strong);
      undrawn += own.length - behind.length;
      const y = Float64Array.from(hours, (_, t) => own.reduce((s, n) => s + n.y[t], 0) / own.length);
      return [{ name: `ROI ${r + 1}`, color: averageColor(r), x: hours, y, behind, ...marks(y) }];
    });
    const one = selected === null ? undefined : neurons[selected];
    if (one) lines.push({ name: `Neuron ${selected}`, color: token("text"), x: hours, y: one.trace, single: true });
    if (lines.length) {
      drawn.traces = drawLines(el.traces, {
        ...timed, ...controls("traces"), onHover: (x) => drawn.intensity?.hover(x), pickTrace: (id) => pickNeuron(id), label: "Neuron brightness over time", lines, yLabel: "Relative brightness", digits: 3, height: height(el.traces),
      });
    } else el.traces.replaceChildren("No neurons to show here.");
    el.tracesNote.textContent = "Bold lines are averages; faint lines are single neurons." +
      (one ? "" : " Click a line, or a neuron in the image, to pick it out.") +
      (undrawn ? ` ${undrawn} more neurons are averaged but not drawn.` : "") +
      (frames <= DETREND_WINDOW ? ` Slow drift isn't removed, which takes at least ${DETREND_WINDOW + 1} frames.` : "");
  }

  setNow(current);
}

const shows = (v: View) => view === "all" || view === v;

/** A single chart fills the pane; its host then has a height of its own. */
function height(host: HTMLElement) {
  if (view === "all") return 230;
  host.replaceChildren();
  return Math.max(host.clientHeight, 220);
}

function paintPeriod() {
  delete drawn.period;
  if (!analysis || !el.pane.clientWidth || !shows("period")) return;
  const { intensity } = analysis;
  const rois = shownRois();
  const span = (((intensity[0] ?? intensity[1])!.length - 1) * interval) / HOURS;
  const lines = rois.flatMap((r): Line[] => {
    const p = periodograms[r];
    return p ? [{ name: `ROI ${r + 1}`, color: color(r), x: p.frequency.map((f) => 1 / f), y: p.power }] : [];
  });
  if (!lines.length) {
    el.period.replaceChildren("There isn't enough data for this period range.");
    el.periodNote.textContent = "";
    return;
  }
  const h = height(el.period);
  drawn.period = drawLines(el.period, {
    ...controls("period"),
    label: "Strength of each period", lines, xLabel: "Period (hours)", yLabel: "Power", log: true,
    at: (h) => `${h.toFixed(1)} h period`, digits: 3, height: h,
  });
  const found = rois.flatMap((r) => {
    const p = periodograms[r];
    return p ? [`ROI ${r + 1}: ${p.peakPeriod.toFixed(1)} h (power ${p.peakPower.toFixed(2)})`] : [];
  });
  const long = rois.some((r) => periodograms[r] && periodograms[r].peakPeriod > span / 2);
  el.periodNote.textContent = `Strongest period: ${found.join(", ")}.` +
    (long ? ` The recording is ${span.toFixed(1)} h, under two cycles of that period, so treat it as a rough guess.` : "");
}

/**
 * Where frames of a cycle sit on the dial. With a start time that's the time of day, midnight at the top;
 * without one, the cycle is stretched to 24 hours from its first peak. Frames count from the first in use.
 */
function dial(c: Cycle) {
  const minutes = (t: number) => (t + offset) * interval;
  const byClock = minuteOfDay(start, 0) !== null;
  const frames = byClock ? Math.max(1, Math.round((24 * HOURS) / interval)) : c.end - c.start;
  const step = byClock ? interval / (24 * HOURS) : 1 / frames;
  return {
    byClock, frames, step,
    turn: (t: number) => (byClock ? minuteOfDay(start, minutes(t))! / (24 * HOURS) : (t - c.first) * step),
    at: (t: number) => (byClock ? clockAt(start, minutes(t)) : `${((t - c.first) * step * 24).toFixed(1)} h`),
  };
}

function drawCycles() {
  const { neurons } = analysis!;
  el.cyclesBody.replaceChildren(...cycles.map((c, i) => {
    const { r, p, rao } = tests[i];
    const row = document.createElement("tr");
    const head = document.createElement("td");
    const button = document.createElement("button");
    button.textContent = `Cycle ${i + 1}`;
    button.setAttribute("aria-pressed", String(i === picked));
    button.onclick = () => {
      picked = i;
      if (group) {
        setGroup(null);
        paint();
      }
      drawCycles();
      el.cyclesBody.querySelectorAll("button")[i].focus();
    };
    head.append(button);
    row.append(head);
    for (const v of [
      `${(((c.end - c.start) * interval) / HOURS).toFixed(1)} h`, c.neurons.length, r.toFixed(3), showP(p),
      rao ? rao.u.toFixed(1) : "n/a", rao ? showP(rao.p) : "n/a",
    ]) {
      const cell = document.createElement("td");
      cell.textContent = String(v);
      row.append(cell);
    }
    return row;
  }));
  const c = cycles[picked];
  const { byClock, frames, step, turn, at } = dial(c);
  const groups = shownRois().map((r) => {
    const members = Array.from({ length: frames }, (): number[] => []);
    c.neurons.forEach((n, i) => { if (neurons[n].roi === r) members[(c.peaks[i] - c.first) % frames].push(n); });
    return { name: `ROI ${r + 1}`, color: color(r), members };
  });
  const size = view === "all" ? 260 : Math.min(Math.max(el.pane.clientHeight - 220, 280), el.body.clientWidth - 48, 460);
  // The arrow points to the mean of what's drawn. The table's figures always use the cycle, so a start time can't change them.
  const { direction, r: length } = byClock ? rayleigh(c.peaks.map((p) => turn(p) * 2 * Math.PI)) : tests[picked];
  hand = drawRose(el.rose, {
    groups, from: turn(c.first), step, at: (i) => at(c.first + i), direction, length, size,
    chosen: group?.key ?? null,
    pick: (key, members) => {
      setGroup(group?.key === key ? null : { key, neurons: new Set(members) });
      paint();
    },
  });
  setNow(current);
}

const exports: Record<string, () => void> = {
  intensity() {
    const { intensity } = analysis!;
    const rois = ([0, 1] as const).filter((r) => intensity[r]);
    saveCsv("roi_intensity_data.csv", [
      ["Time_Minutes", ...rois.map((r) => `ROI ${r + 1}_Mean_Intensity`)],
      ...Array.from(intensity[rois[0]]!, (_, t) => [t * interval, ...rois.map((r) => intensity[r]![t])]),
    ]);
  },
  traces() {
    const { neurons, intensity } = analysis!;
    saveCsv("neuron_trajectories.csv", [
      ["Frame", ...neurons.map((n, i) => `Neuron_${i}_${n.good ? "Good" : "Bad"}`)],
      ...Array.from((intensity[0] ?? intensity[1])!, (_, t) => [t, ...neurons.map((n) => n.trace[t])]),
    ]);
  },
  marks() {
    const rows = analysis!.neurons.flatMap((n, i) => {
      const { peaks, troughs } = peaksAndTroughs(n.trace);
      return [...peaks.map((f) => [f, "peak"] as const), ...troughs.map((f) => [f, "trough"] as const)]
        .sort((a, b) => a[0] - b[0])
        .map(([f, type]) => [`ROI ${n.roi + 1}`, i, type, f, f * interval, n.trace[f]]);
    });
    rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    saveCsv("peaks_troughs_export.csv", [["roi", "neuron_id", "type", "frame", "time", "value"], ...rows]);
  },
  neurons() {
    saveCsv("neurons.csv", [
      ["neuron_id", "roi", "x", "y", "quality", "mean_value"],
      ...analysis!.neurons.map((n, i) => [i, `ROI ${n.roi + 1}`, n.x, n.y, n.good ? "good" : "bad", mean(n.trace)]),
    ]);
  },
  period() {
    const kept = ([0, 1] as const).filter((r) => periodograms[r]);
    if (!kept.length) return;
    const { frequency } = periodograms[kept[0]]!;
    saveCsv("lomb_scargle_periodogram.csv", [
      ["period_hours", "frequency_per_hour", ...kept.map((r) => `ROI ${r + 1}_power`)],
      ...Array.from(frequency, (f, i) => [1 / f, f, ...kept.map((r) => periodograms[r]!.power[i])]),
    ]);
  },
  cycles() {
    const known = minuteOfDay(start, 0) !== null;
    saveCsv("rayleigh_cycles.csv", [
      ["cycle_index", "trough_start_frame", "trough_end_frame", "cycle_length_minutes", "first_peak_frame",
        "neuron_index", "roi_label", "peak_frame", "normalized_day_hours", "theta_radians", ...(known ? ["peak_clock_time"] : [])],
      ...cycles.flatMap((c, k) => c.neurons.map((n, i) => [
        k + 1, c.start, c.end, (c.end - c.start) * interval, c.first, n, `ROI ${analysis!.neurons[n].roi + 1}`,
        c.peaks[i], (c.theta[i] / (2 * Math.PI)) * 24, c.theta[i],
        ...(known ? [dial(c).at(c.peaks[i])] : []),
      ])),
    ]);
  },
};

/** Marks the button that matches in a segmented control. */
function press(group: string, value: string) {
  for (const b of document.querySelectorAll<HTMLButtonElement>(`#${group} button`)) {
    b.setAttribute("aria-pressed", String(b.value === value));
  }
}

function show(next: View) {
  view = next;
  press("graph-view", next);
  for (const b of el.body.querySelectorAll<HTMLElement>("[data-focus]")) b.title = next === "all" ? "Show only this graph" : "Show all graphs";
  paint();
  el.pane.scrollTop = 0;
}

$("graph-view").onclick = (e) => {
  const { value } = e.target as HTMLButtonElement;
  if (value) show(value as View);
};
$("graph-roi").onclick = (e) => {
  const { value } = e.target as HTMLButtonElement;
  if (!value) return;
  roi = value as typeof roi;
  press("graph-roi", value);
  compute();
};
el.body.addEventListener("click", (e) => {
  const button = (e.target as HTMLElement).closest("button");
  if (!button) return;
  const { csv: table, png, focus, unzoom } = button.dataset;
  if (unzoom) {
    views[unzoom === "period" ? "period" : "time"] = null;
    paint();
  }
  if (table) exports[table]();
  if (png) void savePng($(`chart-${png}`), `${png}.png`);
  if (table || png) button.closest("details")!.open = false;
  if (focus) show(view === "all" ? (focus as View) : "all");
});
el.rejected.onchange = compute;
el.minPeriod.onchange = el.maxPeriod.onchange = () => {
  views.period = null;
  compute();
};
for (const name of ["intensity", "traces", "period"] as const) {
  el[name].tabIndex = 0;
  el[name].setAttribute("role", "group");
  el[name].setAttribute("aria-label", "Graph. Plus and minus zoom, 0 shows everything.");
  el[name].addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !["+", "=", "-", "0"].includes(e.key)) return;
    // These keys zoom the image everywhere else.
    e.preventDefault();
    e.stopPropagation();
    if (e.key !== "0") return drawn[name]?.zoom(e.key === "-" ? 1.5 : 1 / 1.5);
    views[name === "period" ? "period" : "time"] = null;
    paint();
  });
}
el.marks.onchange = paint;
onTheme(paint);

let size = "";
new ResizeObserver(([{ contentRect: r }]) => {
  const next = `${Math.round(r.width)}x${view === "all" ? "" : Math.round(r.height)}`;
  if (r.width && next !== size) {
    size = next;
    paint();
  }
}).observe(el.pane);
