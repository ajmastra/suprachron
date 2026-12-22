/** Neuron detection. Matches detect_neurons_in_roi in the desktop app. */
import { savgolDetrender } from "./stats";

export interface DetectParams {
  /** Cell diameter in pixels */
  cellSize: number;
  maxNeurons: number;
  /** Mean correlation with the other neurons needed to count as good */
  minCorrelation: number;
  /** Frames a neuron may have zero signal before it is rejected */
  maxAbsent: number;
  /** Lowest peak brightness, as a fraction of the brightest */
  minBrightness: number;
  detrend: boolean;
  projection: "max" | "mean";
  /** Gaussian blur before finding peaks */
  blur: number;
}

export const DEFAULTS: DetectParams = {
  cellSize: 8, maxNeurons: 800, minCorrelation: 0.5, maxAbsent: Infinity,
  minBrightness: 0.06, detrend: true, projection: "max", blur: 1,
};

/** Shorter recordings aren't detrended, as in the desktop app. */
export const DETREND_WINDOW = 71;

/** A stack cropped to the bounding box of the ROIs. */
export interface Region {
  frames: number;
  width: number;
  height: number;
  /** Position of the crop in the full image */
  left: number;
  top: number;
  pixels: Uint16Array<ArrayBuffer>;
  /** Per pixel: bit 0 = inside ROI 1, bit 1 = inside ROI 2 */
  labels: Uint8Array<ArrayBuffer>;
}

export interface Neuron {
  x: number;
  y: number;
  roi: 0 | 1;
  good: boolean;
  trace: Float32Array;
}

function gaussian(src: Float64Array, w: number, h: number, sigma: number): Float64Array {
  const r = Math.floor(4 * sigma + 0.5);
  const k = Float64Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const total = k.reduce((a, b) => a + b);
  const pass = (from: Float64Array, stride: number, size: number, other: number, otherStride: number) => {
    const out = new Float64Array(from.length);
    for (let o = 0; o < other; o++)
      for (let i = 0; i < size; i++) {
        let s = 0;
        for (let j = Math.max(-r, -i); j <= Math.min(r, size - 1 - i); j++) s += k[j + r] * from[o * otherStride + (i + j) * stride];
        out[o * otherStride + i * stride] = s / total;
      }
    return out;
  };
  return pass(pass(src, w, h, w, 1), 1, w, h, w);
}

/** Pixels that equal the maximum of a disk around them, brightest first. */
function localMaxima(img: Float64Array, w: number, h: number, radius: number, border: number, minRatio: number, limit: number) {
  let lo = Infinity, hi = -Infinity;
  for (const v of img) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const threshold = Math.max(lo, minRatio * hi);
  const disk: [number, number][] = [];
  for (let dy = -radius; dy <= radius; dy++)
    for (let dx = -radius; dx <= radius; dx++) if (dx * dx + dy * dy <= radius * radius) disk.push([dx, dy]);
  const found: { x: number; y: number; v: number }[] = [];
  for (let y = border; y < h - border; y++) {
    for (let x = border; x < w - border; x++) {
      const v = img[y * w + x];
      if (!(v > threshold)) continue;
      const highest = disk.every(([dx, dy]) => {
        const nx = Math.min(Math.max(x + dx, 0), w - 1);
        const ny = Math.min(Math.max(y + dy, 0), h - 1);
        return img[ny * w + nx] <= v;
      });
      if (highest) found.push({ x, y, v });
    }
  }
  return found.sort((a, b) => b.v - a.v).slice(0, limit);
}

export function detectNeurons(region: Region, p: DetectParams): Neuron[] {
  const { frames, width: w, height: h, pixels, labels } = region;
  const size = w * h;
  const highest = new Float64Array(size);
  const total = new Float64Array(size);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < size; i++) {
    if (!labels[i]) {
      lo = Math.min(lo, 0); // pixels outside the ROIs count as black
      hi = Math.max(hi, 0);
    }
  }
  for (let t = 0, q = 0; t < frames; t++) {
    for (let i = 0; i < size; i++, q++) {
      if (!labels[i]) continue;
      const v = pixels[q];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      if (v > highest[i]) highest[i] = v;
      total[i] += v;
    }
  }
  if (!(hi > lo)) return [];
  const scale = 1 / (hi - lo);

  let image: Float64Array = p.projection === "max" ? highest : total.map((v) => v / frames);
  image = image.map((v, i) => Math.fround(((labels[i] ? v : 0) - lo) * scale));
  if (p.blur > 0) image = gaussian(image, w, h, p.blur).map(Math.fround);

  const half = p.cellSize >> 1;
  const centres = localMaxima(image, w, h, Math.max(1, half), half, p.minBrightness, p.maxNeurons)
    .filter(({ x, y }) => labels[y * w + x]);

  const radius = p.cellSize / 2;
  const reach = Math.floor(radius);
  const neurons = centres.map(({ x, y }): Neuron => {
    const cell: number[] = [];
    for (let dy = -reach; dy <= reach; dy++)
      for (let dx = -reach; dx <= reach; dx++) {
        const nx = x + dx, ny = y + dy;
        if (dx * dx + dy * dy > radius * radius || nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        if (labels[ny * w + nx]) cell.push(ny * w + nx);
      }
    const trace = new Float32Array(frames);
    for (let t = 0; t < frames; t++) {
      let s = 0;
      for (const i of cell) s += pixels[t * size + i];
      trace[t] = (s / cell.length - lo) * scale;
    }
    // A cell in both ROIs belongs to ROI 1.
    return { x: x + region.left, y: y + region.top, roi: labels[y * w + x] & 1 ? 0 : 1, good: false, trace };
  });

  markGood(neurons, p);
  if (p.detrend && frames > DETREND_WINDOW) {
    const detrend = savgolDetrender(DETREND_WINDOW, 3);
    for (const n of neurons) detrend(n.trace);
  }
  return neurons;
}

/** Good neurons are rarely dark and, on average, correlate with the others. */
function markGood(neurons: Neuron[], p: DetectParams) {
  const present = neurons.filter((n) => n.trace.reduce((c, v) => c + (v <= 0 ? 1 : 0), 0) <= p.maxAbsent);
  if (present.length === 1) present[0].good = true;
  if (present.length < 2) return;
  const frames = present[0].trace.length;
  // With unit-length traces, summing correlations is a dot product with their sum.
  const sum = new Float64Array(frames);
  const unit = present.map(({ trace }) => {
    const m = trace.reduce((a, b) => a + b, 0) / frames;
    const z = Float64Array.from(trace, (v) => v - m);
    const norm = Math.sqrt(z.reduce((a, v) => a + v * v, 0));
    for (let t = 0; t < frames; t++) sum[t] += z[t] = norm > 0 ? z[t] / norm : 0;
    return z;
  });
  present.forEach((n, i) => {
    const own = unit[i].some((v) => v !== 0);
    const r = (unit[i].reduce((a, v, t) => a + v * sum[t], 0) - 1) / (present.length - 1);
    n.good = own && r > p.minCorrelation;
  });
}

/** Mean raw brightness inside one ROI for each frame. */
export function roiIntensity(region: Region, roi: 0 | 1): Float64Array | null {
  const inside: number[] = [];
  region.labels.forEach((l, i) => { if (l & (1 << roi)) inside.push(i); });
  if (!inside.length) return null;
  const size = region.width * region.height;
  return Float64Array.from({ length: region.frames }, (_, t) => {
    let s = 0;
    for (const i of inside) s += region.pixels[t * size + i];
    return s / inside.length;
  });
}
