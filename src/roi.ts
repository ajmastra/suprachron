import type { Region } from "./detect";
import type { Frame } from "./tiff";

/** Vertex in image pixels; whole numbers are pixel centres. */
export type Point = [x: number, y: number];
export type Rois = [Point[] | null, Point[] | null];

/** Marks pixels inside or on the outline, like OpenCV's fillPoly. */
export function fillPolygon(points: Point[], width: number, height: number, mark: (x: number, y: number) => void) {
  const set = (x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < width && y < height) mark(x, y);
  };
  const edges = points.map((a, i) => [a, points[(i + 1) % points.length]] as const);
  for (let y = 0; y < height; y++) {
    const xs: number[] = [];
    for (const [[ax, ay], [bx, by]] of edges) {
      if (ay <= y !== by <= y) xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2)
      for (let x = Math.max(Math.ceil(xs[i]), 0); x <= Math.min(xs[i + 1], width - 1); x++) mark(x, y);
  }
  for (const [[ax, ay], [bx, by]] of edges) {
    const steps = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)));
    for (let k = 0; k <= steps; k++) {
      const f = steps ? k / steps : 0;
      set(Math.round(ax + f * (bx - ax)), Math.round(ay + f * (by - ay)));
    }
  }
}

/** Copies the part of each frame that the ROIs cover. */
export function cropToRois(frames: Frame[], rois: Rois): Region | null {
  const { width, height } = frames[0];
  const points = rois.flatMap((r) => r ?? []);
  if (!points.length) return null;
  const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);
  const left = clamp(Math.floor(Math.min(...points.map((p) => p[0]))), width - 1);
  const top = clamp(Math.floor(Math.min(...points.map((p) => p[1]))), height - 1);
  const w = clamp(Math.ceil(Math.max(...points.map((p) => p[0]))), width - 1) - left + 1;
  const h = clamp(Math.ceil(Math.max(...points.map((p) => p[1]))), height - 1) - top + 1;

  const labels = new Uint8Array(w * h);
  rois.forEach((roi, bit) => {
    if (roi) fillPolygon(roi.map(([x, y]): Point => [x - left, y - top]), w, h, (x, y) => { labels[y * w + x] |= 1 << bit; });
  });
  const pixels = new Uint16Array(frames.length * w * h);
  frames.forEach(({ data }, t) => {
    for (let y = 0; y < h; y++) {
      const from = (top + y) * width + left;
      pixels.set(data.subarray(from, from + w), (t * h + y) * w);
    }
  });
  return { frames: frames.length, width: w, height: h, left, top, pixels, labels };
}
