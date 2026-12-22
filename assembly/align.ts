// Rigid-body (rotation + translation) image registration.
//
// Exhaustive shift search at the coarsest scale, then coarse-to-fine
// inverse-compositional Gauss-Newton. Intensities are matched up
// to a gain and offset, and local background is subtracted first: in SCN slices
// the diffuse glow drifts independently of the cells and would otherwise pull the
// fit several pixels off. A transform maps output pixels to source pixels:
//   q = R(theta) * (p - c) + c + t
//
// One instance handles one image size. The host writes u16 pixels to
// refPtr()/movPtr() and reads results from resPtr()/outPtr().

const MAX_LEVELS: i32 = 4; // coarsest is 1/8 scale; cells vanish beyond that
const SEARCH: i32 = 10; // px at the coarsest level, so +/-80 px on a full-size frame
const MIN_SIZE: i32 = 64;
const BACKGROUND_RADIUS: i32 = 20; // px; larger than a cell, smaller than tissue-scale glow

let W: i32 = 0;
let H: i32 = 0;
let levels: i32 = 0;

const lw = new StaticArray<i32>(MAX_LEVELS);
const lh = new StaticArray<i32>(MAX_LEVELS);
const cx = new StaticArray<f64>(MAX_LEVELS);
const cy = new StaticArray<f64>(MAX_LEVELS);
const tImg = new StaticArray<usize>(MAX_LEVELS); // reference, smoothed
const tGrad = new StaticArray<usize>(MAX_LEVELS); // interleaved gx, gy
const mImg = new StaticArray<usize>(MAX_LEVELS); // moving, smoothed
const tMean = new StaticArray<f64>(MAX_LEVELS);
const tStd = new StaticArray<f64>(MAX_LEVELS);
const hInv = new StaticArray<f64>(MAX_LEVELS * 6);
const solvable = new StaticArray<i32>(MAX_LEVELS);

let refU16: usize = 0;
let movU16: usize = 0;
let outU16: usize = 0;
let rawA: usize = 0;
let rawB: usize = 0;
let tmp: usize = 0;
let colSum: usize = 0;
let res: usize = 0;

let gMean: f64 = 0;
let gStd: f64 = 0;

export function refPtr(): usize { return refU16; }
export function movPtr(): usize { return movU16; }
export function outPtr(): usize { return outU16; }
/** f64 x6: theta (radians), tx, ty, iterations, match before, match after */
export function resPtr(): usize { return res; }

/** Call exactly once per instance. */
export function init(w: i32, h: i32): void {
  W = w;
  H = h;
  const n = <usize>(w * h);
  refU16 = heap.alloc(n * 2);
  movU16 = heap.alloc(n * 2);
  outU16 = heap.alloc(n * 2);
  rawA = heap.alloc(n * 4);
  rawB = heap.alloc(n * 4);
  tmp = heap.alloc(n * 4);
  colSum = heap.alloc(<usize>w * 8);
  res = heap.alloc(48);

  let x: f64 = (<f64>w - 1) / 2;
  let y: f64 = (<f64>h - 1) / 2;
  levels = 0;
  while (levels < MAX_LEVELS) {
    if (levels > 0 && min(w, h) < MIN_SIZE) break;
    lw[levels] = w;
    lh[levels] = h;
    cx[levels] = x;
    cy[levels] = y;
    const m = <usize>(w * h);
    tImg[levels] = heap.alloc(m * 4);
    tGrad[levels] = heap.alloc(m * 8);
    mImg[levels] = heap.alloc(m * 4);
    // 2x2 box averaging moves pixel centres: x' = (x + 0.5) / 2 - 0.5
    x = (x + 0.5) / 2 - 0.5;
    y = (y + 0.5) / 2 - 0.5;
    w >>= 1;
    h >>= 1;
    levels++;
  }
}

// @ts-ignore: decorator
@inline
function at(p: usize, i: i32): f32 { return load<f32>(p + ((<usize>i) << 2)); }

/** 3x3 binomial blur with clamped edges. */
function smooth(src: usize, dst: usize, w: i32, h: i32): void {
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const a = at(src, r + max(x - 1, 0));
      const c = at(src, r + min(x + 1, w - 1));
      store<f32>(tmp + ((<usize>(r + x)) << 2), (a + 2 * at(src, r + x) + c) * 0.25);
    }
  }
  for (let y = 0; y < h; y++) {
    const r = y * w;
    const u = max(y - 1, 0) * w;
    const d = min(y + 1, h - 1) * w;
    for (let x = 0; x < w; x++) {
      store<f32>(dst + ((<usize>(r + x)) << 2), (at(tmp, u + x) + 2 * at(tmp, r + x) + at(tmp, d + x)) * 0.25);
    }
  }
}

/** Pixels to leave out at each edge, where the background estimate is one-sided. */
function edge(l: i32): i32 {
  return max(1, min(BACKGROUND_RADIUS, min(W, H) / 8) >> l);
}

/** Box mean of radius r, normalised at the edges. Uses tmp. */
function boxBlur(src: usize, dst: usize, r: i32): void {
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let sum: f32 = 0;
    let n = 0;
    for (let x = 0; x < min(r, W); x++) { sum += at(src, row + x); n++; }
    for (let x = 0; x < W; x++) {
      if (x + r < W) { sum += at(src, row + x + r); n++; }
      if (x - r - 1 >= 0) { sum -= at(src, row + x - r - 1); n--; }
      store<f32>(tmp + ((<usize>(row + x)) << 2), sum / <f32>n);
    }
  }
  memory.fill(colSum, 0, (<usize>W) << 3);
  let n = 0;
  for (let y = 0; y < min(r, H); y++) { addRow(y, 1); n++; }
  for (let y = 0; y < H; y++) {
    if (y + r < H) { addRow(y + r, 1); n++; }
    if (y - r - 1 >= 0) { addRow(y - r - 1, -1); n--; }
    const inv = 1 / <f64>n;
    for (let x = 0; x < W; x++) {
      store<f32>(dst + ((<usize>(y * W + x)) << 2), <f32>(load<f64>(colSum + ((<usize>x) << 3)) * inv));
    }
  }
}

function addRow(y: i32, sign: f64): void {
  for (let x = 0; x < W; x++) {
    const p = colSum + ((<usize>x) << 3);
    store<f64>(p, load<f64>(p) + sign * at(tmp, y * W + x));
  }
}

function pyramid(src: usize, out: StaticArray<usize>): void {
  const n = W * H;
  for (let i = 0; i < n; i++) {
    store<f32>(rawA + ((<usize>i) << 2), <f32>load<u16>(src + ((<usize>i) << 1)));
  }
  boxBlur(rawA, rawB, BACKGROUND_RADIUS);
  boxBlur(rawB, rawB, BACKGROUND_RADIUS);
  for (let i = 0; i < n; i++) {
    const p = (<usize>i) << 2;
    store<f32>(rawA + p, load<f32>(rawA + p) - load<f32>(rawB + p));
  }
  let a = rawA;
  let b = rawB;
  for (let l = 0; l < levels; l++) {
    const w = lw[l];
    smooth(a, out[l], w, lh[l]);
    if (l + 1 < levels) {
      const w2 = lw[l + 1];
      const h2 = lh[l + 1];
      for (let y = 0; y < h2; y++) {
        const r = 2 * y * w;
        for (let x = 0; x < w2; x++) {
          const i = r + 2 * x;
          store<f32>(b + ((<usize>(y * w2 + x)) << 2), (at(a, i) + at(a, i + 1) + at(a, i + w) + at(a, i + w + 1)) * 0.25);
        }
      }
      const s = a;
      a = b;
      b = s;
    }
  }
}

function stats(p: usize, n: i32): void {
  let s: f64 = 0;
  for (let i = 0; i < n; i++) s += at(p, i);
  gMean = s / n;
  let v: f64 = 0;
  for (let i = 0; i < n; i++) {
    const d = <f64>at(p, i) - gMean;
    v += d * d;
  }
  gStd = Math.sqrt(v / n);
}

/** Prepare the image at refPtr() as the fixed reference. */
export function setReference(): void {
  pyramid(refU16, tImg);
  for (let l = 0; l < levels; l++) {
    const w = lw[l];
    const h = lh[l];
    const t = tImg[l];
    const g = tGrad[l];
    stats(t, w * h);
    tMean[l] = gMean;
    tStd[l] = gStd;
    const mg = edge(l);
    let a: f64 = 0, b: f64 = 0, c: f64 = 0, d: f64 = 0, e: f64 = 0, f: f64 = 0;
    for (let y = mg; y < h - mg; y++) {
      const yy = <f64>y - cy[l];
      for (let x = mg; x < w - mg; x++) {
        const i = y * w + x;
        const gx = (at(t, i + 1) - at(t, i - 1)) * 0.5;
        const gy = (at(t, i + w) - at(t, i - w)) * 0.5;
        store<f32>(g + ((<usize>i) << 3), gx);
        store<f32>(g + ((<usize>i) << 3), gy, 4);
        const j = <f64>gy * (<f64>x - cx[l]) - <f64>gx * yy;
        a += j * j;
        b += j * gx;
        c += j * gy;
        d += <f64>gx * gx;
        e += <f64>gx * gy;
        f += <f64>gy * gy;
      }
    }
    // Invert the symmetric 3x3 [[a b c] [b d e] [c e f]]
    const A = d * f - e * e;
    const B = c * e - b * f;
    const C = b * e - c * d;
    const det = a * A + b * B + c * C;
    const ok = det > 1e-9 * a * d * f && a * d * f > 0;
    solvable[l] = ok ? 1 : 0;
    if (ok) {
      const k = l * 6;
      hInv[k] = A / det;
      hInv[k + 1] = B / det;
      hInv[k + 2] = C / det;
      hInv[k + 3] = (a * f - c * c) / det;
      hInv[k + 4] = (b * c - a * e) / det;
      hInv[k + 5] = (a * d - b * b) / det;
    }
  }
}

/** Correlation of background-subtracted detail (-1..1) under a transform. */
function detailMatch(theta: f64, tx: f64, ty: f64): f64 {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const m = mImg[0];
  const t = tImg[0];
  let n: f64 = 0, a: f64 = 0, b: f64 = 0, aa: f64 = 0, bb: f64 = 0, ab: f64 = 0;
  for (let y = 0; y < H; y++) {
    const dy = <f64>y - cy[0];
    for (let x = 0; x < W; x++) {
      const dx = <f64>x - cx[0];
      const u = c * dx - s * dy + cx[0] + tx;
      const v = s * dx + c * dy + cy[0] + ty;
      if (!(u >= 0 && v >= 0 && u < <f64>(W - 1) && v < <f64>(H - 1))) continue;
      const i = <i32>v * W + <i32>u;
      const du = <f32>(u - Math.floor(u));
      const dv = <f32>(v - Math.floor(v));
      const top = at(m, i) + du * (at(m, i + 1) - at(m, i));
      const bot = at(m, i + W) + du * (at(m, i + W + 1) - at(m, i + W));
      const p = <f64>(top + dv * (bot - top));
      const q = <f64>at(t, y * W + x);
      a += p; b += q; aa += p * p; bb += q * q; ab += p * q;
      n++;
    }
  }
  const den = Math.sqrt((aa - a * a / n) * (bb - b * b / n));
  return den > 0 ? (ab - a * b / n) / den : 0;
}

let bestX: i32 = 0;
let bestY: i32 = 0;

/** Best whole-pixel shift at level l. Starts Gauss-Newton on the right cells. */
function searchShift(l: i32): void {
  const w = lw[l];
  const h = lh[l];
  const t = tImg[l];
  const m = mImg[l];
  const mg = edge(l);
  let best: f64 = -2;
  for (let sy = -SEARCH; sy <= SEARCH; sy++) {
    for (let sx = -SEARCH; sx <= SEARCH; sx++) {
      let ab: f64 = 0, aa: f64 = 0, bb: f64 = 0;
      for (let y = max(mg, mg - sy); y < min(h - mg, h - mg - sy); y++) {
        let q0: f32 = 0, q1: f32 = 0, q2: f32 = 0;
        for (let x = max(mg, mg - sx); x < min(w - mg, w - mg - sx); x++) {
          const a = at(t, y * w + x);
          const b = at(m, (y + sy) * w + x + sx);
          q0 += a * b;
          q1 += a * a;
          q2 += b * b;
        }
        ab += q0; aa += q1; bb += q2;
      }
      const den = Math.sqrt(aa * bb);
      const score = den > 0 ? ab / den : -1;
      if (score > best) {
        best = score;
        bestX = sx;
        bestY = sy;
      }
    }
  }
}

/**
 * Register the image at movPtr(). Returns 1 on success. Returns 0, with an
 * identity transform, if there is no usable fit or the fit matches worse.
 */
export function register(): i32 {
  memory.fill(res, 0, 48);
  pyramid(movU16, mImg);
  searchShift(levels - 1);
  let theta: f64 = 0;
  let tx = <f64>(bestX << (levels - 1));
  let ty = <f64>(bestY << (levels - 1));
  let total = 0;

  for (let l = levels - 1; l >= 0; l--) {
    if (!solvable[l]) return 0;
    const w = lw[l];
    const h = lh[l];
    const scale: f64 = 1.0 / <f64>(1 << l);
    let lx = tx * scale;
    let ly = ty * scale;
    const m = mImg[l];
    const t = tImg[l];
    const g = tGrad[l];
    const x0 = cx[l];
    const y0 = cy[l];
    const mg = edge(l);
    const lo = <f32>mg;
    const xMax = <f32>(w - 1 - mg);
    const yMax = <f32>(h - 1 - mg);
    const k = l * 6;
    const radius: f64 = 0.5 * Math.sqrt(<f64>w * w + <f64>h * h);
    const maxIter = l > 1 ? 40 : 12;
    const tol: f64 = l > 0 ? 0.02 : 0.005;

    stats(m, w * h);
    if (gStd < 1e-6) return 0;
    let gain = tStd[l] / gStd;
    let offset = tMean[l] - gain * gMean;

    for (let it = 0; it < maxIter; it++) {
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const fc = <f32>c;
      const fs = <f32>s;
      const fg = <f32>gain;
      const fo = <f32>offset;
      let n = 0;
      let b0: f64 = 0, b1: f64 = 0, b2: f64 = 0;
      let sI: f64 = 0, sII: f64 = 0, sT: f64 = 0, sTT: f64 = 0;
      for (let y = mg; y < h - mg; y++) {
        const yy = <f32>(<f64>y - y0);
        const bx = <f32>(-c * x0 - s * (<f64>y - y0) + x0 + lx);
        const by = <f32>(-s * x0 + c * (<f64>y - y0) + y0 + ly);
        let r0: f32 = 0, r1: f32 = 0, r2: f32 = 0;
        let q0: f32 = 0, q1: f32 = 0, q2: f32 = 0, q3: f32 = 0;
        const row = y * w;
        for (let x = mg; x < w - mg; x++) {
          const fx = <f32>x;
          const u = fc * fx + bx;
          const v = fs * fx + by;
          if (!(u >= lo && v >= lo && u < xMax && v < yMax)) continue;
          const ui = <i32>u;
          const vi = <i32>v;
          const du = u - <f32>ui;
          const dv = v - <f32>vi;
          const p = m + ((<usize>(vi * w + ui)) << 2);
          const p2 = p + ((<usize>w) << 2);
          const top = load<f32>(p) + du * (load<f32>(p, 4) - load<f32>(p));
          const bot = load<f32>(p2) + du * (load<f32>(p2, 4) - load<f32>(p2));
          const I = (top + dv * (bot - top)) * fg + fo;
          const i = row + x;
          const T = at(t, i);
          const e = I - T;
          const gx = load<f32>(g + ((<usize>i) << 3));
          const gy = load<f32>(g + ((<usize>i) << 3), 4);
          r0 += (gy * (fx - <f32>x0) - gx * yy) * e;
          r1 += gx * e;
          r2 += gy * e;
          const ic = I - <f32>tMean[l];
          const tc = T - <f32>tMean[l];
          q0 += ic;
          q1 += ic * ic;
          q2 += tc;
          q3 += tc * tc;
          n++;
        }
        b0 += r0; b1 += r1; b2 += r2;
        sI += q0; sII += q1; sT += q2; sTT += q3;
      }
      total++;
      if (n < (w * h) / 4) return 0;

      const d0 = hInv[k] * b0 + hInv[k + 1] * b1 + hInv[k + 2] * b2;
      const d1 = hInv[k + 1] * b0 + hInv[k + 3] * b1 + hInv[k + 4] * b2;
      const d2 = hInv[k + 2] * b0 + hInv[k + 4] * b1 + hInv[k + 5] * b2;
      theta -= d0;
      const c2 = Math.cos(theta);
      const s2 = Math.sin(theta);
      lx -= c2 * d1 - s2 * d2;
      ly -= s2 * d1 + c2 * d2;

      // Refine gain/offset over the pixels that actually overlapped.
      const mi = sI / n;
      const mt = sT / n;
      const vi2 = sII / n - mi * mi;
      const vt2 = sTT / n - mt * mt;
      if (vi2 <= 0 || vt2 <= 0) return 0;
      const ratio = Math.sqrt(vt2 / vi2);
      const base = tMean[l];
      offset = ratio * (offset - base - mi) + mt + base;
      gain *= ratio;

      if (Math.abs(d0) * radius + Math.abs(d1) + Math.abs(d2) < tol) break;
    }
    tx = lx / scale;
    ty = ly / scale;
  }
  if (!isFinite(theta + tx + ty)) return 0;
  const before = detailMatch(0, 0, 0);
  const after = detailMatch(theta, tx, ty);
  store<f64>(res, <f64>total, 24);
  store<f64>(res, before, 32);
  store<f64>(res, before, 40);
  if (after < before - 1e-3) return 0;
  store<f64>(res, theta);
  store<f64>(res, tx, 8);
  store<f64>(res, ty, 16);
  store<f64>(res, after, 40);
  return 1;
}

// @ts-ignore: decorator
@inline
function px(x: i32, y: i32): f32 {
  return <f32>load<u16>(movU16 + ((<usize>(y * W + x)) << 1));
}

// @ts-ignore: decorator
@inline
function cubic(a: f32, b: f32, c: f32, d: f32, t: f32): f32 {
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

/** Resample movPtr() into outPtr() with bicubic interpolation; 0 outside. */
export function warp(theta: f64, tx: f64, ty: f64): void {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const x0 = cx[0];
  const y0 = cy[0];
  const xm = W - 1;
  const ym = H - 1;
  for (let y = 0; y < H; y++) {
    const bx = -c * x0 - s * (<f64>y - y0) + x0 + tx;
    const by = -s * x0 + c * (<f64>y - y0) + y0 + ty;
    for (let x = 0; x < W; x++) {
      const u = <f32>(c * x + bx);
      const v = <f32>(s * x + by);
      let val: f32 = 0;
      // Half a pixel of slack keeps the edge rows/columns under sub-pixel drift.
      if (u > -0.5 && v > -0.5 && u < <f32>xm + 0.5 && v < <f32>ym + 0.5) {
        const fu = floor(u);
        const fv = floor(v);
        const i = <i32>fu;
        const j = <i32>fv;
        const du = u - fu;
        const dv = v - fv;
        if (i >= 1 && j >= 1 && i < W - 2 && j < H - 2) {
          val = cubic(
            cubic(px(i - 1, j - 1), px(i, j - 1), px(i + 1, j - 1), px(i + 2, j - 1), du),
            cubic(px(i - 1, j), px(i, j), px(i + 1, j), px(i + 2, j), du),
            cubic(px(i - 1, j + 1), px(i, j + 1), px(i + 1, j + 1), px(i + 2, j + 1), du),
            cubic(px(i - 1, j + 2), px(i, j + 2), px(i + 1, j + 2), px(i + 2, j + 2), du),
            dv
          );
        } else {
          const i0 = max(i, 0), i1 = min(i + 1, xm);
          const j0 = max(j, 0), j1 = min(j + 1, ym);
          const top = px(i0, j0) + du * (px(i1, j0) - px(i0, j0));
          const bot = px(i0, j1) + du * (px(i1, j1) - px(i0, j1));
          val = top + dv * (bot - top);
        }
      }
      store<u16>(outU16 + ((<usize>(y * W + x)) << 1), <u16>(min(max(val, 0), 65535) + 0.5));
    }
  }
}
