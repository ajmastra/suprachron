import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Aligner, type Transform } from "../src/aligner";

const module = new WebAssembly.Module(readFileSync("src/generated/align.wasm"));
const W = 320;
const H = 240;

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = rng(1);
const cells = Array.from({ length: 150 }, () => ({
  x: random() * W, y: random() * H, r: 2 + random() * 3, a: 40 + random() * 160,
}));

/** Cells are moved analytically, so no interpolation error enters the ground truth. */
function render(t: Transform, { gain = 1, offset = 0, noise = 0, seed = 2, glow = 0 } = {}) {
  const rand = rng(seed);
  const cx = (W - 1) / 2, cy = (H - 1) / 2;
  const c = Math.cos(t.theta), s = Math.sin(t.theta);
  const img = new Float64Array(W * H).fill(240);
  for (const cell of cells) {
    const X = c * (cell.x - cx) - s * (cell.y - cy) + cx + t.tx;
    const Y = s * (cell.x - cx) + c * (cell.y - cy) + cy + t.ty;
    for (let y = Math.max(0, Math.floor(Y - 20)); y < Math.min(H, Y + 20); y++)
      for (let x = Math.max(0, Math.floor(X - 20)); x < Math.min(W, X + 20); x++)
        img[y * W + x] += cell.a * Math.exp(-((x - X) ** 2 + (y - Y) ** 2) / (2 * cell.r ** 2));
  }
  return Uint16Array.from(img, (v, i) => v * gain + offset + (glow * (i % W)) / W + (rand() - 0.5) * noise + 0.5);
}

function aligner(reference: Uint16Array) {
  const a = new Aligner(module, W, H);
  a.setReference(reference);
  return a;
}

/** Worst-case pixel error at the image corners. */
function cornerError(a: Transform, b: Transform) {
  return Math.hypot(a.tx - b.tx, a.ty - b.ty) + Math.abs(a.theta - b.theta) * Math.hypot(W, H) / 2;
}

const identity = { theta: 0, tx: 0, ty: 0 };

describe("Aligner", () => {
  it.each([
    identity,
    { theta: 0, tx: 0.4, ty: -0.7 },
    { theta: 0.003, tx: 3.1, ty: -1.3 },
    { theta: -0.03, tx: -14.5, ty: 9.25 },
    { theta: 0.01, tx: 17, ty: -18.4 },
  ])("recovers %o", (t) => {
    const r = aligner(render(identity)).align(render(t));
    expect(r.ok).toBe(true);
    expect(cornerError(r.transform, t)).toBeLessThan(0.05);
  });

  it("ignores brightness changes", () => {
    const t = { theta: 0.004, tx: 2.2, ty: -3.6 };
    const r = aligner(render(identity)).align(render(t, { gain: 1.4, offset: 300 }));
    expect(cornerError(r.transform, t)).toBeLessThan(0.05);
  });

  it("ignores a drifting background glow", () => {
    const t = { theta: 0.004, tx: 2.2, ty: -3.6 };
    const r = aligner(render(identity)).align(render(t, { gain: 0.6, glow: 400 }));
    expect(cornerError(r.transform, t)).toBeLessThan(0.05);
  });

  it("tolerates independent noise in both frames", () => {
    const t = { theta: 0.004, tx: 2.2, ty: -3.6 };
    const r = aligner(render(identity, { noise: 60, seed: 3 })).align(render(t, { noise: 60, seed: 4 }));
    expect(cornerError(r.transform, t)).toBeLessThan(0.1);
  });

  it("brings the warped frame back onto the reference", () => {
    const ref = render(identity);
    const r = aligner(ref).align(render({ theta: 0.005, tx: 4.3, ty: 2.6 }));
    let worst = 0;
    for (let y = 20; y < H - 20; y++)
      for (let x = 20; x < W - 20; x++)
        worst = Math.max(worst, Math.abs(r.data[y * W + x] - ref[y * W + x]));
    expect(worst).toBeLessThan(12); // peak signal is ~200+
    expect(r.matchAfter).toBeGreaterThan(0.999);
    expect(r.matchAfter).toBeGreaterThan(r.matchBefore);
  });

  it("gives the same answer regardless of earlier frames", () => {
    const f = render({ theta: 0.004, tx: 2, ty: 1 });
    const a = aligner(render(identity));
    const first = a.align(f);
    a.align(render({ theta: -0.02, tx: 9, ty: -8 }));
    expect(a.align(f)).toEqual(first);
  });

  it("reports blank frames as failed and leaves them unchanged", () => {
    const blank = new Uint16Array(W * H).fill(500);
    const r = aligner(render(identity)).align(blank);
    expect(r.ok).toBe(false);
    expect(r.data).toEqual(blank);
    expect(aligner(blank).align(render(identity)).ok).toBe(false);
  });
});
