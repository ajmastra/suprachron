/** A made-up recording for trying the app without images. The same frames come out every time. */
import type { Rois } from "./roi";
import type { Frame } from "./tiff";

export const DEMO = { name: "Synthetic demo", frames: 144, width: 800, height: 600, notes: "Computer-generated data, not a real recording." };
export const demoName = (i: number) => `demo-${String(i + 1).padStart(3, "0")}`;
export const isDemo = (files: string[]) => files.length === DEMO.frames && files[0] === demoName(0);
export const DEMO_ROIS = (): Rois => [
  [[262, 300], [330, 262], [380, 310], [384, 400], [330, 452], [268, 420]],
  [[538, 300], [470, 262], [420, 310], [416, 400], [470, 452], [532, 420]],
];

const PERIOD = 24.3;
const HOURS = 0.5;

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const normal = (next: () => number) => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());

/** Hours of the peak, or null for a cell without a rhythm */
interface Cell { x: number; y: number; size: number; amp: number; peak: number | null; period: number }

function makeCells(): Cell[] {
  const next = random(11);
  const list: Cell[] = [];
  const add = (x: number, y: number, amp: number, peak: number | null) => {
    if (list.some((c) => Math.hypot(c.x - x, c.y - y) < 10)) return;
    list.push({ x, y, size: 1.8 + 0.7 * next(), amp, peak, period: PERIOD + 0.4 * normal(next) });
  };
  for (const [cx, late] of [[322, 0], [478, 1.5]]) {
    for (let i = 0; i < 220; i++) {
      const r = Math.sqrt(next()), a = 2 * Math.PI * next();
      add(cx + 58 * r * Math.cos(a), 356 + 90 * r * Math.sin(a), 60 + 120 * next(), next() < 0.08 ? null : 13 + late + 1.6 * normal(next));
    }
  }
  for (let i = 0; i < 90; i++) add(30 + 740 * next(), 30 + 540 * next(), 30 + 60 * next(), null);
  return list;
}

/** How far the tissue has moved since the first frame, as the alignment core reports it. */
export function demoDrift(i: number) {
  if (i === 0) return { theta: 0, tx: 0, ty: 0 };
  const next = random(500 + i);
  const t = i / DEMO.frames;
  return {
    theta: 0.012 * Math.sin(3.1 * t) + 0.001 * normal(next),
    tx: 9 * t + 2 * Math.sin(9 * t) + 0.5 * normal(next),
    ty: -6 * t + 1.5 * Math.sin(7 * t) + 0.5 * normal(next),
  };
}

let cells: Cell[] | undefined;
let noise: Float32Array | undefined;

export function demoFrame(i: number): Frame {
  const { width, height } = DEMO;
  cells ??= makeCells();
  if (!noise) {
    const next = random(3);
    noise = Float32Array.from({ length: 1 << 16 }, () => 6 * normal(next));
  }
  const hour = i * HOURS;
  const wave = (peak: number, period = PERIOD) => 0.5 + 0.5 * Math.cos((2 * Math.PI * (hour - peak)) / period);
  const { theta, tx, ty } = demoDrift(i);
  const cos = Math.cos(theta), sin = Math.sin(theta);
  const cx = (width - 1) / 2, cy = (height - 1) / 2;
  const place = (x: number, y: number) => [cos * (x - cx) - sin * (y - cy) + cx + tx, sin * (x - cx) + cos * (y - cy) + cy + ty];

  const light = new Float32Array(width * height).fill(230);
  /** Adds a soft spot, `sx` by `sy` pixels */
  const spot = (x: number, y: number, sx: number, sy: number, amp: number) => {
    const x0 = Math.max(0, Math.floor(x - 4 * sx)), x1 = Math.min(width - 1, Math.ceil(x + 4 * sx));
    const row = Float32Array.from({ length: Math.max(0, x1 - x0 + 1) }, (_, k) => Math.exp(-((x0 + k - x) ** 2) / (2 * sx * sx)));
    for (let py = Math.max(0, Math.floor(y - 4 * sy)); py <= Math.min(height - 1, y + 4 * sy); py++) {
      const v = amp * Math.exp(-((py - y) ** 2) / (2 * sy * sy));
      for (let k = 0, at = py * width + x0; k < row.length; k++, at++) light[at] += v * row[k];
    }
  };
  spot(cx, cy, 330, 260, 70);
  for (const [x, late] of [[322, 0], [478, 1.5]]) {
    const [gx, gy] = place(x, 356);
    spot(gx, gy, 44, 66, 25 + 45 * wave(13 + late));
  }
  // The bright tissue between the two halves
  for (let y = 20; y < 290; y += 10) {
    const [gx, gy] = place(400 + 5 * Math.sin(y / 60), y);
    spot(gx, gy, 7, 9, 45);
  }
  for (const c of cells) {
    const [x, y] = place(c.x, c.y);
    spot(x, y, c.size, c.size, c.amp * (c.peak === null ? 0.6 : 0.25 + 0.75 * wave(c.peak, c.period)));
  }

  const next = random(9000 + i);
  const data = new Uint16Array(light.length);
  for (let y = 0, at = 0; y < height; y++) {
    // A random start and odd stride per row, so the noise never lines up between rows or frames
    let n = Math.floor(next() * noise.length);
    const stride = 2 * Math.floor(next() * 5000) + 1;
    for (let x = 0; x < width; x++, at++, n += stride) data[at] = Math.max(0, light[at] + noise[n & 0xffff]);
  }
  return { width, height, data };
}
