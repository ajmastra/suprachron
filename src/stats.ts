/** Signal and circular statistics. Matches the desktop app (SciPy) unless noted. */

export const mean = (a: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
};

/** Small seeded generator, so simulated p-values are repeatable. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Local maxima, as scipy.signal.find_peaks(x, distance, prominence). */
export function findPeaks(x: ArrayLike<number>, distance: number, prominence: number): number[] {
  const n = x.length;
  const found: number[] = [];
  for (let i = 1; i < n - 1; i++) {
    if (x[i - 1] >= x[i]) continue;
    let end = i;
    while (end + 1 < n && x[end + 1] === x[i]) end++;
    if (end + 1 < n && x[end + 1] < x[i]) found.push((i + end) >> 1);
    i = end;
  }
  // Tallest first, drop neighbours that are too close.
  const keep = new Array<boolean>(found.length).fill(true);
  const order = found.map((_, i) => i).sort((a, b) => x[found[b]] - x[found[a]] || b - a);
  for (const i of order) {
    if (!keep[i]) continue;
    for (let j = i - 1; j >= 0 && found[i] - found[j] < distance; j--) keep[j] = false;
    for (let j = i + 1; j < found.length && found[j] - found[i] < distance; j++) keep[j] = false;
  }
  return found.filter((p, i) => {
    if (!keep[i]) return false;
    let left = x[p], right = x[p];
    for (let j = p; j >= 0 && x[j] <= x[p]; j--) left = Math.min(left, x[j]);
    for (let j = p; j < n && x[j] <= x[p]; j++) right = Math.min(right, x[j]);
    return x[p] - Math.max(left, right) >= prominence;
  });
}

export function peaksAndTroughs(x: ArrayLike<number>): { peaks: number[]; troughs: number[] } {
  if (x.length < 3) return { peaks: [], troughs: [] };
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < x.length; i++) {
    lo = Math.min(lo, x[i]);
    hi = Math.max(hi, x[i]);
  }
  const prominence = hi - lo > 1e-6 ? (hi - lo) * 0.1 : 1e-6;
  const distance = Math.max(2, Math.floor(x.length / 100));
  return {
    peaks: findPeaks(x, distance, prominence),
    troughs: findPeaks(Array.from(x, (v) => -v), distance, prominence),
  };
}

/** Subtracts a Savitzky-Golay trend, as scipy.signal.savgol_filter(mode="interp"). */
export function savgolDetrender(window: number, order: number): (x: Float32Array) => void {
  const half = window >> 1;
  // Orthonormal polynomials on the window; smoothing is projection onto them.
  const basis: Float64Array[] = [];
  for (let k = 0; k <= order; k++) {
    const v = Float64Array.from({ length: window }, (_, i) => ((i - half) / half) ** k);
    for (let pass = 0; pass < 2; pass++) {
      for (const b of basis) {
        let dot = 0;
        for (let i = 0; i < window; i++) dot += v[i] * b[i];
        for (let i = 0; i < window; i++) v[i] -= dot * b[i];
      }
    }
    const norm = Math.hypot(...v);
    basis.push(v.map((a) => a / norm));
  }
  const weight = (at: number, i: number) => basis.reduce((s, b) => s + b[at] * b[i], 0);
  const rows = Array.from({ length: window }, (_, at) => Float64Array.from({ length: window }, (_, i) => weight(at, i)));

  return (x) => {
    const n = x.length;
    const trend = new Float64Array(n);
    for (let t = 0; t < n; t++) {
      const start = Math.min(Math.max(t - half, 0), n - window);
      const row = rows[t - start];
      let s = 0;
      for (let i = 0; i < window; i++) s += row[i] * x[start + i];
      trend[t] = s;
    }
    for (let t = 0; t < n; t++) x[t] -= trend[t];
  };
}

export interface Periodogram {
  frequency: Float64Array;
  power: Float64Array;
  peakPeriod: number;
  peakPower: number;
}

/**
 * Normalised Lomb-Scargle periodogram (0 to 1). By default it spans one cycle
 * over the whole recording up to half the sampling rate. Returns null if there
 * is too little data for the requested range.
 */
export function lombScargle(
  t: ArrayLike<number>, y: ArrayLike<number>, { minPeriod = 0, maxPeriod = Infinity, count = 1000 } = {},
): Periodogram | null {
  const n = t.length;
  if (n < 4) return null;
  const sorted = Float64Array.from(t).sort();
  const span = sorted[n - 1] - sorted[0];
  const steps = Array.from({ length: n - 1 }, (_, i) => sorted[i + 1] - sorted[i]).filter((d) => d > 0).sort((a, b) => a - b);
  if (!steps.length) return null;
  const mid = steps.length >> 1;
  const step = steps.length % 2 ? steps[mid] : (steps[mid - 1] + steps[mid]) / 2;
  const low = Math.max(1 / span, 1 / maxPeriod);
  const high = Math.min(0.5 / step, minPeriod > 0 ? 1 / minPeriod : Infinity);
  if (!(high > low)) return null;

  const m = mean(y);
  let yy = 0;
  for (let i = 0; i < n; i++) yy += (y[i] - m) ** 2;
  const frequency = new Float64Array(count);
  const power = new Float64Array(count);
  let best = 0;
  for (let k = 0; k < count; k++) {
    const f = low + ((high - low) * k) / (count - 1);
    const w = 2 * Math.PI * f;
    let s2 = 0, c2 = 0;
    for (let i = 0; i < n; i++) {
      s2 += Math.sin(2 * w * (t[i] - sorted[0]));
      c2 += Math.cos(2 * w * (t[i] - sorted[0]));
    }
    const tau = Math.atan2(s2, c2) / 2;
    let yc = 0, ys = 0, cc = 0, ss = 0;
    for (let i = 0; i < n; i++) {
      const a = w * (t[i] - sorted[0]) - tau;
      const c = Math.cos(a), s = Math.sin(a);
      yc += (y[i] - m) * c;
      ys += (y[i] - m) * s;
      cc += c * c;
      ss += s * s;
    }
    // At exactly half the sampling rate one term vanishes to rounding noise.
    const part = (num: number, den: number) => (den > 1e-9 * n ? (num * num) / den : 0);
    frequency[k] = f;
    power[k] = yy > 0 ? (part(yc, cc) + part(ys, ss)) / yy : 0;
    if (power[k] > power[best]) best = k;
  }
  return { frequency, power, peakPeriod: 1 / frequency[best], peakPower: power[best] };
}

/** Rayleigh test: are angles clustered around one direction? */
export function rayleigh(theta: ArrayLike<number>) {
  const n = theta.length;
  let c = 0, s = 0;
  for (let i = 0; i < n; i++) {
    c += Math.cos(theta[i]);
    s += Math.sin(theta[i]);
  }
  const r = Math.hypot(c, s) / n;
  const z = n * r * r;
  let p = Math.exp(-z);
  if (n <= 50) {
    p *= 1 + (2 * z - z ** 2) / (4 * n) - (24 * z - 132 * z ** 2 + 76 * z ** 3 - 9 * z ** 4) / (288 * n ** 2);
  }
  return { r, z, p: Math.min(Math.max(p, 0), 1), direction: Math.atan2(s, c) };
}

/** Rao's U in degrees, from how many events fall on each step of a circle. */
function raoFromCounts(counts: Uint32Array, n: number): number {
  const even = 360 / n;
  const step = 360 / counts.length;
  let first = -1, last = -1, sum = 0;
  for (let i = 0; i < counts.length; i++) {
    if (!counts[i]) continue;
    if (first < 0) first = i;
    else sum += Math.abs((i - last) * step - even);
    last = i;
    sum += (counts[i] - 1) * even; // ties have zero spacing
  }
  return (sum + Math.abs((first + counts.length - last) * step - even)) / 2;
}

/**
 * Rao's spacing test for events on whole frames of a cycle.
 *
 * Differs from the desktop app on purpose. Its critical value table rises with
 * n where the published one falls, and any table assumes no ties, while many
 * neurons here peak on the same frame. The p-value is instead simulated: the
 * share of random draws, over frames 1..cycle-1, with a U at least as large.
 */
export function raoSpacing(offsets: ArrayLike<number>, cycle: number, draws = 4999) {
  const n = offsets.length;
  if (n < 4 || cycle < 3) return null;
  const counts = new Uint32Array(cycle);
  for (let i = 0; i < n; i++) counts[((offsets[i] % cycle) + cycle) % cycle]++;
  const u = raoFromCounts(counts, n);
  const random = rng(1);
  let asLarge = 0;
  for (let d = 0; d < draws; d++) {
    counts.fill(0);
    for (let i = 0; i < n; i++) counts[1 + Math.floor(random() * (cycle - 1))]++;
    if (raoFromCounts(counts, n) >= u - 1e-9) asLarge++;
  }
  return { u, p: (asLarge + 1) / (draws + 1) };
}

export interface Cycle {
  start: number;
  end: number;
  /** Earliest neuron peak, used as time zero for the cycle. */
  first: number;
  neurons: number[];
  peaks: number[];
  /** Peak time as an angle; one trough-to-trough cycle is a full turn. */
  theta: number[];
}

/** Splits a recording at the troughs of the mean trace and finds each neuron's main peak per cycle. */
export function findCycles(trajectories: Float32Array[], ids: number[]): Cycle[] {
  if (!trajectories.length) return [];
  const average = Float64Array.from(trajectories[0], (_, t) => {
    let s = 0;
    for (const x of trajectories) s += x[t];
    return s / trajectories.length;
  });
  const { troughs } = peaksAndTroughs(average);
  const cycles: Cycle[] = [];
  for (let k = 0; k + 1 < troughs.length; k++) {
    const start = troughs[k], end = troughs[k + 1];
    const neurons: number[] = [], peaks: number[] = [];
    trajectories.forEach((x, i) => {
      const w = x.subarray(start, end + 1);
      let best = -1;
      for (const p of peaksAndTroughs(w).peaks) if (best < 0 || w[p] > w[best]) best = p;
      if (best < 0) return;
      neurons.push(ids[i]);
      peaks.push(start + best);
    });
    if (!peaks.length) continue;
    const first = Math.min(...peaks);
    cycles.push({
      start, end, first, neurons, peaks,
      theta: peaks.map((p) => ((p - first) / (end - start)) * 2 * Math.PI),
    });
  }
  return cycles;
}
