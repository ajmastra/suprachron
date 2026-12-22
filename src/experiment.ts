/** Saved experiments: details, choices and results. The images themselves aren't included. */
import { DEFAULTS, type DetectParams, type Neuron } from "./detect";
import type { Point, Rois } from "./roi";
import type { Analysis } from "./worker";

export interface Details {
  name: string;
  researcher: string;
  lab: string;
  sample: string;
  recorded: string;
  /** Clock time of the first image, as "HH:MM", or empty if unknown */
  start: string;
  notes: string;
  /** Minutes between frames */
  interval: number;
  /** Microns per pixel, if known */
  pixelSize: number | null;
}

export interface Experiment {
  id: string;
  created: string;
  saved: string;
  details: Details;
  /** One name per frame */
  files: string[];
  width: number;
  height: number;
  /** First and last frame used, counted from 0 */
  range: [number, number];
  /** Frame the others were aligned to, or null if not aligned */
  reference: number | null;
  rois: Rois;
  params: DetectParams;
  /** Mean brightness of every frame */
  brightness: Float32Array;
  /** Whether neurons had been detected; older files say so without including results */
  detected: boolean;
  results: Analysis | null;
  /** Small picture of the first frame used, as a data URL */
  preview: string | null;
}

const FORMAT = "suprachron-experiment";
/** The same format, from when the app was called NeuroLight */
const RENAMED = "neurolight-experiment";
/** Its predecessor, which held choices but no results */
const LEGACY = "neurolight-web-session";
export const EXTENSION = ".suprachron";
export const isExperimentFile = (name: string) => /\.(suprachron|neurolight|json)$/i.test(name);

export const newDetails = (name: string): Details => ({
  name, researcher: "", lab: "", sample: "", recorded: "", start: "", notes: "", interval: 30, pixelSize: null,
});

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

const DAY = 1440;

/** Minutes past midnight some minutes after the start, or null if the start isn't known. */
export function minuteOfDay(start: string, minutes: number): number | null {
  if (!CLOCK.test(start)) return null;
  const [h, m] = start.split(":").map(Number);
  return (h * 60 + m + minutes) % DAY;
}

/** The same as "HH:MM", or empty. */
export function clockAt(start: string, minutes: number): string {
  const exact = minuteOfDay(start, minutes);
  if (exact === null) return "";
  const t = Math.floor(exact + 1e-6) % DAY;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

function toBase64(a: Float32Array | Float64Array): string {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const pipe = (data: Blob, through: ReadableWritablePair) => new Response(data.stream().pipeThrough(through)).blob();

export async function pack(e: Experiment): Promise<Blob> {
  const { results, brightness, params, ...rest } = e;
  const text = JSON.stringify({
    format: FORMAT, version: 1, ...rest,
    // Infinity isn't valid JSON; null means no limit.
    params: { ...params, maxAbsent: Number.isFinite(params.maxAbsent) ? params.maxAbsent : null },
    brightness: toBase64(brightness),
    results: results && {
      intensity: results.intensity.map((y) => y && toBase64(y)),
      neurons: results.neurons.map((n) => [n.x, n.y, n.roi, n.good ? 1 : 0, toBase64(n.trace)]),
    },
  });
  return pipe(new Blob([text]), new CompressionStream("gzip"));
}

export async function unpack(file: Blob): Promise<Experiment> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  let d: any;
  try {
    const plain = head[0] === 0x1f && head[1] === 0x8b ? await pipe(file, new DecompressionStream("gzip")) : file;
    d = JSON.parse(await plain.text());
  } catch {
    throw new Error("That isn't a Suprachron experiment file.");
  }
  if (![FORMAT, RENAMED, LEGACY].includes(d?.format)) throw new Error("That isn't a Suprachron experiment file.");
  if (d.version !== 1) throw new Error("This file was saved by a newer version of Suprachron.");
  return read(d, d.format === LEGACY);
}

/** Files can come from anyone, so every value is checked. */
function read(d: any, legacy: boolean): Experiment {
  const bad = (): never => { throw new Error("This experiment file is damaged."); };
  const int = (v: unknown, below = Infinity) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < below ? (v as number) : bad());
  const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback);
  const text = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
  const list = (v: unknown, length?: number): any[] => (Array.isArray(v) && (length === undefined || v.length === length) ? v : bad());
  const bytes = (v: unknown, length: number): ArrayBuffer => {
    let s = "";
    try {
      s = atob(text(v));
    } catch {
      bad();
    }
    if (s.length !== length) bad();
    return Uint8Array.from(s, (c) => c.charCodeAt(0)).buffer;
  };

  const files = list(d.files).map((f) => (typeof f === "string" ? f : bad()));
  const n = files.length;
  const [from, to] = list(d.range, 2).map((v) => int(v, n));
  if (from > to) bad();
  const frames = to - from + 1;
  const width = int(d.width), height = int(d.height);
  const [roi1, roi2] = list(d.rois, 2).map((r): Point[] | null => {
    if (r === null) return null;
    const points = list(r).map((p): Point => [int(p?.[0], width), int(p?.[1], height)]);
    return points.length >= 3 ? points : bad();
  });

  let results: Analysis | null = null;
  if (d.results) {
    const [a, b] = list(d.results.intensity, 2).map((y) => (y === null ? null : new Float64Array(bytes(y, frames * 8))));
    if (!a && !b) bad();
    results = {
      intensity: [a, b],
      neurons: list(d.results.neurons).map((v): Neuron => {
        const [x, y, roi, good, trace] = list(v, 5);
        return {
          x: int(x, width), y: int(y, height), roi: int(roi, 2) as 0 | 1, good: good === 1,
          trace: new Float32Array(bytes(trace, frames * 4)),
        };
      }),
    };
  }
  const p = d.params ?? {};
  const m = d.details ?? {};
  const pixelSize = num(m.pixelSize, 0);
  return {
    id: text(d.id) || crypto.randomUUID(),
    created: text(d.created), saved: text(d.saved),
    details: {
      name: text(m.name) || "Untitled experiment", researcher: text(m.researcher), lab: text(m.lab), sample: text(m.sample),
      recorded: /^\d{4}-\d\d-\d\d$/.test(m.recorded) ? m.recorded : "", start: CLOCK.test(m.start) ? m.start : "", notes: text(m.notes),
      interval: num(legacy ? d.interval : m.interval, 30) || 30, pixelSize: pixelSize || null,
    },
    files, width, height, range: [from, to],
    reference: legacy ? (d.aligned === true ? from : null) : d.reference === null ? null : int(d.reference, n),
    rois: [roi1, roi2],
    params: {
      cellSize: num(p.cellSize, DEFAULTS.cellSize), maxNeurons: num(p.maxNeurons, DEFAULTS.maxNeurons),
      minCorrelation: num(p.minCorrelation, DEFAULTS.minCorrelation), maxAbsent: num(p.maxAbsent, Infinity),
      minBrightness: num(p.minBrightness, DEFAULTS.minBrightness), blur: num(p.blur, DEFAULTS.blur),
      detrend: p.detrend !== false, projection: p.projection === "mean" ? "mean" : "max",
    },
    brightness: legacy ? new Float32Array(n) : new Float32Array(bytes(d.brightness, n * 4)),
    detected: d.detected === true || !!results,
    results,
    preview: /^data:image\/(jpeg|png|webp);base64,[\w+/=]+$/.test(d.preview) ? d.preview : null,
  };
}
