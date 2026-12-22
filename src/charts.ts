import { svg } from "./svg";
import { token } from "./theme";

const INK = "text", MUTED = "muted", GRID = "line", SURFACE = "panel";
const FONT = "system-ui, sans-serif";

export interface Line {
  name: string;
  color: string;
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  /** Thin background lines on the same x values, left out of the readout */
  behind?: ArrayLike<number>[];
  peaks?: number[];
  troughs?: number[];
  /** Drawn thinner, in front, for a single neuron */
  single?: boolean;
}

export interface LineChart {
  label: string;
  lines: Line[];
  xLabel: string;
  yLabel: string;
  log?: boolean;
  /** Text for an x value in the readout */
  at: (x: number) => string;
  /** Colours for the markers, if not the line's own */
  peakColor?: string;
  troughColor?: string;
  digits: number;
  height: number;
  /** Called with an x value when the chart is clicked */
  pick?: (x: number) => void;
}

/** Moves the "current frame" marker, or hides it when x is outside the chart. */
export type Marker = (x: number) => void;

function ticks(lo: number, hi: number, about: number): number[] {
  if (!(hi > lo)) return [lo];
  const rough = (hi - lo) / about;
  const base = 10 ** Math.floor(Math.log10(rough));
  const step = base * [1, 2, 5, 10].find((m) => m * base >= rough)!;
  const out = [];
  for (let i = Math.ceil(lo / step); i * step <= hi * (1 + 1e-9); i++) out.push(+(i * step).toPrecision(10));
  return out;
}

const text = (x: number, y: number, s: string, extra = {}) =>
  svg("text", { x, y, fill: token(MUTED), "font-size": 12, "font-family": FONT, ...extra }, s);

/** Line chart with a crosshair readout. Redraw it to resize. */
export function drawLines(host: HTMLElement, c: LineChart): Marker {
  const W = Math.max(host.clientWidth, 260), H = c.height;
  const m = { left: 60, right: 16, top: c.lines.length > 1 ? 30 : 12, bottom: 42 };
  const all = c.lines.flatMap((l) => [l.y, ...(l.behind ?? [])]);
  let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity;
  for (const s of all) for (let i = 0; i < s.length; i++) { y0 = Math.min(y0, s[i]); y1 = Math.max(y1, s[i]); }
  for (const l of c.lines) for (let i = 0; i < l.x.length; i++) { x0 = Math.min(x0, l.x[i]); x1 = Math.max(x1, l.x[i]); }
  const pad = (y1 - y0) * 0.06 || 1;
  y0 -= pad;
  y1 += pad;
  const fx = c.log ? Math.log : (v: number) => v;
  const X = (v: number) => m.left + ((fx(v) - fx(x0)) / (fx(x1) - fx(x0) || 1)) * (W - m.left - m.right);
  const Y = (v: number) => H - m.bottom - ((v - y0) / (y1 - y0)) * (H - m.top - m.bottom);
  const path = (xs: ArrayLike<number>, ys: ArrayLike<number>) => {
    let d = "";
    for (let i = 0; i < ys.length; i++) d += `${i ? "L" : "M"}${X(xs[i]).toFixed(1)} ${Y(ys[i]).toFixed(1)}`;
    return d;
  };

  const root = svg("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": c.label });
  for (const v of ticks(y0, y1, 4)) {
    root.append(svg("line", { x1: m.left, x2: W - m.right, y1: Y(v), y2: Y(v), stroke: token(GRID) }));
    root.append(text(m.left - 8, Y(v) + 4, String(v), { "text-anchor": "end" }));
  }
  const xt = c.log ? [0.5, 1, 2, 3, 6, 12, 24, 48, 96, 192].filter((v) => v >= x0 && v <= x1) : ticks(x0, x1, W / 90);
  for (const v of xt) root.append(text(X(v), H - m.bottom + 18, String(v), { "text-anchor": "middle" }));
  root.append(text((m.left + W - m.right) / 2, H - 6, c.xLabel, { "text-anchor": "middle" }));
  root.append(text(0, 0, c.yLabel, { "text-anchor": "middle", transform: `translate(13 ${(m.top + H - m.bottom) / 2}) rotate(-90)` }));
  if (c.lines.length > 1) {
    c.lines.forEach((l, i) => {
      const x = m.left + i * 74;
      root.append(svg("line", { x1: x, x2: x + 16, y1: 12, y2: 12, stroke: l.color, "stroke-width": 2 }));
      root.append(text(x + 22, 16, l.name, { fill: token(INK) }));
    });
  }
  for (const l of c.lines) {
    if (l.behind?.length) {
      root.append(svg("path", {
        d: l.behind.map((y) => path(l.x, y)).join(""), fill: "none", stroke: l.color, "stroke-opacity": 0.13,
      }));
    }
  }
  for (const l of c.lines) {
    root.append(svg("path", { d: path(l.x, l.y), fill: "none", stroke: l.color, "stroke-width": l.single ? 1.5 : 2, "stroke-linejoin": "round" }));
    const mark = (i: number, up: number) => {
      const x = X(l.x[i]), y = Y(l.y[i]) - up * 8;
      root.append(svg("path", {
        d: `M${x - 5} ${y - up * 4}h10l-5 ${up * 8}z`, fill: (up > 0 ? c.peakColor : c.troughColor) ?? l.color, stroke: token(SURFACE), "stroke-width": 1.5,
      }));
    };
    l.peaks?.forEach((i) => mark(i, 1));
    l.troughs?.forEach((i) => mark(i, -1));
  }

  const now = svg("line", { y1: m.top, y2: H - m.bottom, stroke: token("accent"), "stroke-width": 1.5, visibility: "hidden", class: "now" });
  root.append(now);
  const cross = svg("line", { y1: m.top, y2: H - m.bottom, stroke: token(MUTED), visibility: "hidden" });
  root.append(cross);
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  host.replaceChildren(root, tip);

  const xs = c.lines[0].x;
  const nearest = (e: MouseEvent) => {
    const px = e.clientX - root.getBoundingClientRect().left;
    let best = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(X(xs[i]) - px) < Math.abs(X(xs[best]) - px)) best = i;
    return best;
  };
  if (c.pick) {
    root.classList.add("pickable");
    root.addEventListener("click", (e) => c.pick!(xs[nearest(e)]));
  }
  root.addEventListener("pointermove", (e) => {
    const best = nearest(e);
    const x = X(xs[best]);
    cross.setAttribute("x1", String(x));
    cross.setAttribute("x2", String(x));
    cross.setAttribute("visibility", "visible");
    const rows = c.lines.map((l) => {
      const row = document.createElement("div");
      const key = document.createElement("i");
      key.style.background = l.color;
      const value = document.createElement("b");
      value.textContent = l.y[best].toFixed(c.digits);
      row.append(key, value, ` ${l.name}`);
      return row;
    });
    tip.replaceChildren(c.at(xs[best]), ...rows);
    tip.hidden = false;
    const flip = x > W / 2;
    tip.style.left = flip ? "auto" : `${x + 10}px`;
    tip.style.right = flip ? `${W - x + 10}px` : "auto";
  });
  root.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
  });

  return (x) => {
    const inside = x >= x0 && x <= x1;
    now.setAttribute("visibility", inside ? "visible" : "hidden");
    if (!inside) return;
    now.setAttribute("x1", String(X(x)));
    now.setAttribute("x2", String(X(x)));
  };
}

export interface Rose {
  /** Counts per frame of the cycle, one array per group */
  groups: { name: string; color: string; counts: number[] }[];
  direction: number;
  length: number;
  size: number;
}

/** Circular histogram of peak times with the mean direction as an arrow. */
export function drawRose(host: HTMLElement, { groups, direction, length, size: S }: Rose) {
  const R = S / 2 - 30, C = S / 2, inner = R * 0.23;
  const n = groups[0].counts.length;
  const totals = groups[0].counts.map((_, i) => groups.reduce((s, g) => s + g.counts[i], 0));
  const top = Math.max(...totals);
  const at = (r: number, a: number) => `${(C + r * Math.sin(a)).toFixed(2)} ${(C - r * Math.cos(a)).toFixed(2)}`;
  const root = svg("svg", {
    width: S, height: S, viewBox: `0 0 ${S} ${S}`, role: "img", "aria-label": "Peak times around the cycle",
  });
  for (const r of [inner, (inner + R) / 2, R]) root.append(svg("circle", { cx: C, cy: C, r, fill: "none", stroke: token(GRID) }));
  for (let h = 0; h < 24; h += 3) {
    const a = (h / 24) * 2 * Math.PI;
    const [x, y] = at(R + 16, a).split(" ").map(Number);
    root.append(text(x, y + 4, String(h), { "text-anchor": "middle" }));
  }
  const half = Math.PI / n;
  for (let i = 0; i < n; i++) {
    let from = inner;
    const a = i * 2 * half;
    for (const g of groups) {
      if (!g.counts[i]) continue;
      const to = from + ((R - inner) * g.counts[i]) / top;
      const wedge = svg("path", {
        d: `M${at(from, a - half)}L${at(to, a - half)}A${to} ${to} 0 0 1 ${at(to, a + half)}L${at(from, a + half)}A${from} ${from} 0 0 0 ${at(from, a - half)}`,
        fill: g.color, stroke: token(SURFACE),
      });
      wedge.append(svg("title", {}, `${g.name}: ${g.counts[i]} neurons at ${((i / n) * 24).toFixed(1)} h`));
      root.append(wedge);
      from = to;
    }
  }
  const reach = inner + (R - inner) * length;
  root.append(svg("path", { d: `M${C} ${C}L${at(reach, direction)}`, stroke: token(INK), "stroke-width": 2 }));
  root.append(svg("path", {
    d: `M${at(reach + 3, direction)}L${at(reach - 9, direction - 5 / reach)}L${at(reach - 9, direction + 5 / reach)}z`, fill: token(INK),
  }));
  host.replaceChildren(root);
}

/** Saves the chart inside host as a PNG at twice its size. */
export async function savePng(host: HTMLElement, name: string) {
  const chart = host.querySelector("svg");
  if (!chart) return;
  const root = chart.cloneNode(true) as SVGSVGElement;
  root.querySelectorAll(".now").forEach((n) => n.remove());
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.width * 2;
  canvas.height = image.height * 2;
  const g = canvas.getContext("2d")!;
  g.fillStyle = token(SURFACE);
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  canvas.toBlob((blob) => blob && download(blob, name));
}

export function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
