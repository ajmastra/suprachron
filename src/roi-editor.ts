import type { Point, Rois } from "./roi";
import { svg } from "./svg";
import { customColor, type ColorName } from "./theme";

/** Used over the image, which is dark in either theme. Charts use the roi tokens. */
/** Used over images, which look the same in either theme */
const ROI_COLORS = ["#338ced", "#e76624"] as const;
export const roiColor = (roi: 0 | 1) => customColor(`roi-${roi + 1}` as ColorName) ?? ROI_COLORS[roi];
const NEAR = 12; // screen px

/** Draws and edits the two ROI outlines over the image. */
export class RoiEditor {
  rois: Rois = [null, null];
  locked = false;
  #draft: { roi: 0 | 1; points: Point[]; cursor?: Point } | null = null;
  #layer = svg("g");
  #size = [1, 1];

  constructor(
    readonly root: SVGSVGElement,
    readonly changed: () => void,
    readonly drawing: (roi: 0 | 1 | null) => void,
    /** A plain click on the image, in image pixels */
    readonly clicked: (at: Point) => void,
  ) {
    root.append(this.#layer);
    root.addEventListener("pointerdown", (e) => this.#down(e));
    root.addEventListener("pointermove", (e) => {
      if (!this.#draft) return;
      this.#draft.cursor = this.#point(e);
      this.render();
    });
    addEventListener("keydown", (e) => {
      if (!this.#draft || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "Escape") this.cancel();
      else if (e.key === "Enter") this.#finish();
      else if (e.key === "Backspace") {
        this.#draft.points.pop();
        this.render();
      } else return;
      e.preventDefault();
    });
    new ResizeObserver(() => this.render()).observe(root);
  }

  setSize(width: number, height: number) {
    this.#size = [width, height];
    // Whole-number coordinates sit on pixel centres.
    this.root.setAttribute("viewBox", `-0.5 -0.5 ${width} ${height}`);
  }

  draw(roi: 0 | 1) {
    this.#draft = { roi, points: [] };
    this.drawing(roi);
    this.render();
  }

  cancel() {
    if (!this.#draft) return;
    this.#draft = null;
    this.drawing(null);
    this.render();
  }

  get draft() {
    return this.#draft?.roi ?? null;
  }

  clear(roi: 0 | 1) {
    this.rois[roi] = null;
    this.render();
    this.changed();
  }

  #finish() {
    const d = this.#draft;
    if (!d || d.points.length < 3) return;
    this.rois[d.roi] = d.points;
    this.#draft = null;
    this.drawing(null);
    this.render();
    this.changed();
  }

  /** Nearest image pixel to the pointer */
  #point(e: MouseEvent): Point {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(this.root.getScreenCTM()!.inverse());
    return this.#clamp([p.x, p.y]);
  }

  #clamp([x, y]: Point): Point {
    const [w, h] = this.#size;
    return [Math.min(Math.max(Math.round(x), 0), w - 1), Math.min(Math.max(Math.round(y), 0), h - 1)];
  }

  /** Image pixels per screen pixel */
  get #scale() {
    return 1 / (this.root.getScreenCTM()?.a || 1);
  }

  #down(e: PointerEvent) {
    if (e.button !== 0) return;
    const at = this.#point(e);
    const near = (p: Point) => Math.hypot(p[0] - at[0], p[1] - at[1]) < NEAR * this.#scale;
    if (this.#draft) {
      e.preventDefault();
      const { points } = this.#draft;
      const last = points.at(-1);
      if (points.length >= 3 && (near(points[0]) || (e.detail > 1 && near(last!)))) this.#finish();
      else if (!last || last[0] !== at[0] || last[1] !== at[1]) points.push(at);
      this.render();
      return;
    }
    const target = e.target as SVGElement;
    const roi = Number(target.dataset.roi) as 0 | 1;
    const before = this.rois[roi];
    if (this.locked || target.dataset.roi === undefined || !before) return this.clicked(at);
    const vertex = target.dataset.vertex === undefined ? -1 : Number(target.dataset.vertex);
    if (vertex >= 0 && e.detail > 1) {
      if (before.length > 3) {
        this.rois[roi] = before.filter((_, i) => i !== vertex);
        this.render();
        this.changed();
      }
      return;
    }
    const xs = before.map((p) => p[0]), ys = before.map((p) => p[1]);
    const [w, h] = this.#size;
    let moved = false;
    const move = (m: PointerEvent) => {
      const [x, y] = this.#point(m);
      // Keep the whole shape inside the image so moving never distorts it.
      const dx = Math.min(Math.max(x - at[0], -Math.min(...xs)), w - 1 - Math.max(...xs));
      const dy = Math.min(Math.max(y - at[1], -Math.min(...ys)), h - 1 - Math.max(...ys));
      if (!moved && Math.hypot(x - at[0], y - at[1]) < 3 * this.#scale) return;
      moved = true;
      this.rois[roi] = before.map((p, i): Point =>
        vertex >= 0 ? (i === vertex ? [x, y] : p) : [p[0] + dx, p[1] + dy]);
      this.render();
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
      if (moved) this.changed();
      else this.clicked(at);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  }

  render() {
    const s = this.#scale;
    const nodes: SVGElement[] = [];
    this.rois.forEach((points, roi) => {
      if (!points || this.#draft?.roi === roi) return;
      const color = roiColor(roi as 0 | 1);
      nodes.push(svg("polygon", {
        points: points.join(" "), fill: color, "fill-opacity": 0.06, stroke: color, "stroke-width": 2 * s,
        "data-roi": roi, class: "roi",
      }));
      const [x, y] = points.reduce((a, b) => (b[1] < a[1] ? b : a));
      nodes.push(svg("text", {
        x, y: Math.max(y - 10 * s, 14 * s), "font-size": 13 * s, "text-anchor": "middle", class: "roi-label",
        "stroke-width": 3 * s,
      }, `ROI ${roi + 1}`));
      points.forEach(([cx, cy], i) => nodes.push(svg("circle", {
        cx, cy, r: 4.5 * s, fill: color, stroke: "#fff", "stroke-width": 1.5 * s,
        "data-roi": roi, "data-vertex": i, class: "vertex",
      })));
    });
    if (this.#draft) {
      const { roi, points, cursor } = this.#draft;
      const color = roiColor(roi as 0 | 1);
      nodes.push(svg("polyline", {
        points: [...points, ...(cursor && points.length ? [cursor] : [])].join(" "),
        fill: "none", stroke: color, "stroke-width": 2 * s,
      }));
      points.forEach(([cx, cy], i) => nodes.push(svg("circle", {
        cx, cy, r: (i === 0 && points.length > 2 ? 7 : 4) * s, fill: color, stroke: "#fff", "stroke-width": 1.5 * s,
      })));
    }
    this.root.classList.toggle("drawing", !!this.#draft);
    this.#layer.replaceChildren(...nodes);
  }
}
