import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { detectNeurons, roiIntensity, type Region } from "../src/detect";
import { cropToRois, fillPolygon, type Point } from "../src/roi";
import { findCycles, lombScargle, peaksAndTroughs, raoSpacing, rayleigh } from "../src/stats";

// Results recorded from the desktop app by scripts/make-fixtures.py
const desktop = JSON.parse(gunzipSync(readFileSync("tests/fixtures/desktop.json.gz")).toString());
const bytes = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const region: Region = {
  frames: desktop.frames, width: desktop.width, height: desktop.height, left: desktop.left, top: desktop.top,
  pixels: new Uint16Array(bytes(desktop.stack).buffer), labels: bytes(desktop.mask),
};

function expectClose(actual: ArrayLike<number>, expected: number[], tolerance: number) {
  expect(actual.length).toBe(expected.length);
  let worst = 0;
  for (let i = 0; i < expected.length; i++) worst = Math.max(worst, Math.abs(actual[i] - expected[i]));
  expect(worst).toBeLessThan(tolerance);
}

describe("matches the desktop app", () => {
  it.each([0, 1])("detection and cycles, settings %i", (i) => {
    const c = desktop.cases[i];
    const neurons = detectNeurons(region, {
      cellSize: c.params.cell_size, maxNeurons: c.params.num_peaks, minCorrelation: c.params.correlation_threshold,
      maxAbsent: c.params.max_absent_frames, minBrightness: c.params.threshold_rel, detrend: c.params.apply_detrending,
      projection: c.params.use_max_projection ? "max" : "mean", blur: c.params.preprocess_sigma,
    });
    expect(neurons.map((n) => [n.y, n.x])).toEqual(c.locations);
    expect(neurons.map((n) => n.good)).toEqual(c.good);
    neurons.forEach((n, k) => expectClose(n.trace, c.trajectories[k], 2e-6));

    const ids = neurons.flatMap((n, k) => (n.good ? [k] : []));
    const cycles = findCycles(ids.map((k) => neurons[k].trace), ids);
    expect(cycles.map(({ theta: _, ...rest }) => rest)).toEqual(c.cycles.map(({ theta: _, ...rest }: any) => rest));
    cycles.forEach((x, k) => expectClose(x.theta, c.cycles[k].theta, 1e-12));
  });

  it("peaks and troughs", () => {
    for (const c of desktop.peaks) expect(peaksAndTroughs(c.signal)).toEqual({ peaks: c.peaks, troughs: c.troughs });
  });

  it("Lomb-Scargle periodogram", () => {
    for (const c of desktop.periodograms) {
      const r = lombScargle(c.t, c.y)!;
      expectClose(r.frequency, c.frequency, 1e-12);
      expectClose(r.power, c.power, 1e-9);
      expect(r.peakPeriod).toBeCloseTo(c.peakPeriod, 8);
    }
  });

  it("polygon masks, apart from outline rounding", () => {
    const [w, h] = desktop.polygonSize;
    for (const c of desktop.polygons) {
      const expected = bytes(c.mask);
      const actual = new Uint8Array(w * h);
      fillPolygon(c.points, w, h, (x, y) => { actual[y * w + x] = 1; });
      const differs = actual.reduce((n, v, i) => n + (v !== expected[i] ? 1 : 0), 0);
      expect(differs / expected.reduce((a, b) => a + b)).toBeLessThan(0.02);
    }
  });

  it("Rayleigh test", () => {
    for (const c of desktop.rayleigh) {
      const r = rayleigh(c.theta);
      expectClose([r.r, r.z, r.p], [c.r, c.Z, c.p_value], 1e-10);
    }
  });
});

describe("Rao spacing", () => {
  let seed = 1;
  const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);

  it("agrees with the published critical value when ties are rare", () => {
    // Russell & Levitin (1995): U = 174.0 is about p = 0.05 for n = 9..10
    const at = (u: number) => {
      const cycle = 36000, n = 10, even = cycle / n;
      // One gap absorbs the excess: U = gap - 360/n
      const gap = (u / 360) * cycle + even;
      const step = (cycle - gap) / (n - 1);
      return raoSpacing(Array.from({ length: n }, (_, i) => Math.round(i * step)), cycle)!;
    };
    expect(at(172).u).toBeCloseTo(172, 0);
    expect(at(172).p).toBeGreaterThan(0.035);
    expect(at(172).p).toBeLessThan(0.065);
  });

  // With far more neurons than frames U can take few values, so the test turns conservative.
  it.each([[20, 0.015], [400, 0]])("raises about 5%% false alarms at most with %i tied neurons", (n, least) => {
    let alarms = 0;
    for (let k = 0; k < 300; k++) {
      const offsets = Array.from({ length: n }, () => 1 + Math.floor(random() * 47));
      if (raoSpacing(offsets, 48, 199)!.p <= 0.05) alarms++;
    }
    expect(alarms / 300).toBeGreaterThanOrEqual(least);
    expect(alarms / 300).toBeLessThan(0.09);
  });

  it("detects clustering, and needs four neurons", () => {
    expect(raoSpacing(Array.from({ length: 40 }, () => 10 + Math.floor(random() * 6)), 48)!.p).toBeLessThan(0.001);
    expect(raoSpacing([1, 2, 3], 48)).toBeNull();
  });
});

describe("ROIs", () => {
  const fill = (points: Point[], w = 8, h = 6) => {
    const out = Array.from({ length: h }, () => new Array(w).fill("."));
    fillPolygon(points, w, h, (x, y) => { out[y][x] = "#"; });
    return out.map((r) => r.join(""));
  };
  it("fills up to and including the outline", () => {
    expect(fill([[1, 1], [4, 1], [4, 3], [1, 3]])).toEqual(["........", ".####...", ".####...", ".####...", "........", "........"]);
    expect(fill([[0, 0], [4, 0], [0, 4]])).toEqual(["#####...", "####....", "###.....", "##......", "#.......", "........"]);
  });
  it("clips to the image", () => {
    expect(fill([[-5, -5], [20, -5], [20, 20], [-5, 20]]).join("")).toBe("#".repeat(48));
  });
  it("crops frames, labels both ROIs and averages each", () => {
    const frame = (add: number) => ({ width: 8, height: 6, data: Uint16Array.from({ length: 48 }, (_, i) => i + add) });
    const r = cropToRois([frame(0), frame(100)], [[[1, 1], [2, 1], [2, 2], [1, 2]], [[2, 2], [3, 2], [3, 3], [2, 3]]])!;
    expect([r.left, r.top, r.width, r.height]).toEqual([1, 1, 3, 3]);
    expect([...r.labels]).toEqual([1, 1, 0, 1, 3, 2, 0, 2, 2]);
    expect([...r.pixels.slice(0, 9)]).toEqual([9, 10, 11, 17, 18, 19, 25, 26, 27]);
    expect([...roiIntensity(r, 0)!]).toEqual([13.5, 113.5]);
    expect([...roiIntensity(r, 1)!]).toEqual([22.5, 122.5]);
  });
});
