import { svg } from "./svg";
import { token } from "./theme";

const INK = "text", MUTED = "muted", GRID = "line", SURFACE = "panel";
const FONT = "system-ui, sans-serif";

export interface Trace {
  id: number;
  y: ArrayLike<number>;
  /** Drawn more boldly than the rest */
  strong?: boolean;
}

export interface Line {
  name: string;
  color: string;
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  /** Thin background lines on the same x values, left out of the readout */
  behind?: Trace[];
  peaks?: number[];
  troughs?: number[];
  /** Drawn thinner, in front, for a single neuron */
  single?: boolean;
}

/** Part of the x axis on show */
export type Span = [number, number];

export interface LineChart {
  label: string;
  lines: Line[];
  xLabel: string;
  yLabel: string;
  log?: boolean;
  /** Text for an x value in the readout */
  at: (x: number) => string;
  /** Text for the gap between two peaks or two troughs */
  gap?: (x: number) => string;
  /** Colours for the markers, if not the line's own */
  peakColor?: string;
  troughColor?: string;
  digits: number;
  height: number;
  /** Null shows everything */
  view: Span | null;
  onView: (view: Span | null) => void;
  /** Names of lines switched off in the legend */
  hidden: ReadonlySet<string>;
  onToggle: (name: string) => void;
  /** Called with an x value when the chart is clicked or its frame marker is dragged */
  pick?: (x: number) => void;
  /** Called when a background line is clicked */
  pickTrace?: (id: number) => void;
  onHover?: (x: number | null) => void;
}

export interface Chart {
  /** Moves the "current frame" marker, or hides it when x is outside the chart. */
  now(x: number): void;
  /** Shows the crosshair without a readout, to follow another chart. */
  hover(x: number | null): void;
  /** Zooms about the frame marker, or the middle if that's out of sight. */
  zoom(factor: number): void;
}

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

/** Makes a drawn shape work as a button, with the mouse or the keyboard. */
function asButton(node: SVGElement, label: string, pressed: boolean, act: () => void) {
  for (const [k, v] of Object.entries({ role: "button", tabindex: 0, "aria-label": label, "aria-pressed": pressed })) node.setAttribute(k, String(v));
  node.classList.add("press");
  node.addEventListener("click", act);
  node.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    act();
  });
}

/** Follows a pointer until it's let go, even if the chart is redrawn meanwhile. */
function follow(move: (e: PointerEvent) => void, end: (e: PointerEvent | null) => void) {
  const stop = (e: PointerEvent) => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", stop);
    removeEventListener("pointercancel", stop);
    end(e.type === "pointerup" ? e : null);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", stop);
  addEventListener("pointercancel", stop);
}

const GRAB = 6; // px either side of the frame marker
let clips = 0;

/** Line chart that can be read, zoomed and clicked. Redraw it to resize or change the view. */
export function drawLines(host: HTMLElement, c: LineChart): Chart {
  const W = Math.max(host.clientWidth, 260), H = c.height;
  const m = { left: 60, right: 16, top: c.lines.length > 1 ? 30 : 12, bottom: 42 };
  const right = W - m.right, bottom = H - m.bottom;
  // A line on its own has no legend to bring it back with, so it always shows.
  const lines = c.lines.length > 1 ? c.lines.filter((l) => !c.hidden.has(l.name)) : c.lines;

  // Positions along x are worked out in u, which is x or its log.
  const toU = c.log ? Math.log : (v: number) => v;
  const fromU = c.log ? Math.exp : (u: number) => u;
  let full0 = Infinity, full1 = -Infinity;
  for (const l of c.lines) for (let i = 0; i < l.x.length; i++) { full0 = Math.min(full0, l.x[i]); full1 = Math.max(full1, l.x[i]); }
  const all: Span = [toU(full0), toU(full1)];
  const least = Math.min(c.log ? 0.05 : 3 * Math.abs(c.lines[0].x[1] - c.lines[0].x[0] || 1), all[1] - all[0]);
  /** Keeps a view inside the data; null once it covers everything. */
  const fit = (a: number, b: number): Span | null => {
    const size = Math.max(b - a, least);
    if (size >= (all[1] - all[0]) * 0.999) return null;
    const from = Math.min(Math.max((a + b - size) / 2, all[0]), all[1] - size);
    return [from, from + size];
  };
  const [u0, u1] = (c.view && fit(toU(c.view[0]), toU(c.view[1]))) ?? all;
  const show = (span: Span | null) => c.onView(span && [fromU(span[0]), fromU(span[1])]);
  const x0 = fromU(u0), x1 = fromU(u1);
  const X = (v: number) => m.left + ((toU(v) - u0) / (u1 - u0 || 1)) * (right - m.left);
  const uAt = (px: number) => u0 + ((px - m.left) / (right - m.left)) * (u1 - u0);
  const slack = (x1 - x0) * 1e-6;
  const inView = (x: number) => x >= x0 - slack && x <= x1 + slack;

  let y0 = Infinity, y1 = -Infinity;
  for (const l of lines.length ? lines : c.lines) {
    for (const s of [l.y, ...(l.behind ?? []).map((b) => b.y)]) {
      for (let i = 0; i < s.length; i++) if (inView(l.x[i])) { y0 = Math.min(y0, s[i]); y1 = Math.max(y1, s[i]); }
    }
  }
  const pad = (y1 - y0) * 0.06 || 1;
  y0 -= pad;
  y1 += pad;
  const Y = (v: number) => bottom - ((v - y0) / (y1 - y0)) * (bottom - m.top);
  const path = (xs: ArrayLike<number>, ys: ArrayLike<number>) => {
    let d = "";
    for (let i = 0; i < ys.length; i++) {
      // One point past each edge, so lines run off the side rather than stopping short.
      if (!inView(xs[i]) && !(i > 0 && inView(xs[i - 1])) && !(i + 1 < ys.length && inView(xs[i + 1]))) continue;
      d += `${d ? "L" : "M"}${X(xs[i]).toFixed(1)} ${Y(ys[i]).toFixed(1)}`;
    }
    return d;
  };

  const root = svg("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": c.label });
  const clip = `plot-${++clips}`;
  const clipPath = svg("clipPath", { id: clip });
  clipPath.append(svg("rect", { x: m.left - 1, y: 0, width: right - m.left + 2, height: H }));
  root.append(clipPath);
  for (const v of ticks(y0, y1, 4)) {
    root.append(svg("line", { x1: m.left, x2: right, y1: Y(v), y2: Y(v), stroke: token(GRID) }));
    root.append(text(m.left - 8, Y(v) + 4, String(v), { "text-anchor": "end" }));
  }
  let xt = c.log ? [0.5, 1, 2, 3, 6, 12, 24, 48, 96, 192].filter(inView) : ticks(x0, x1, W / 90).filter(inView);
  if (xt.length < 3) xt = ticks(x0, x1, W / 90).filter(inView);
  for (const v of xt) root.append(text(X(v), bottom + 18, String(v), { "text-anchor": "middle" }));
  root.append(text((m.left + right) / 2, H - 6, c.xLabel, { "text-anchor": "middle" }));
  root.append(text(0, 0, c.yLabel, { "text-anchor": "middle", transform: `translate(13 ${(m.top + bottom) / 2}) rotate(-90)` }));
  if (c.lines.length > 1) {
    c.lines.forEach((l, i) => {
      const x = m.left + i * 78, off = c.hidden.has(l.name);
      const item = svg("g", { opacity: off ? 0.4 : 1, class: off ? "off" : "" });
      item.append(
        svg("rect", { x: x - 4, y: 2, width: 76, height: 20, rx: 5, fill: "transparent" }),
        svg("line", { x1: x, x2: x + 16, y1: 12, y2: 12, stroke: l.color, "stroke-width": 2 }),
        text(x + 22, 16, l.name, { fill: token(INK) }), svg("title", {}, off ? `Show ${l.name}` : `Hide ${l.name}`),
      );
      asButton(item, l.name, !off, () => {
        c.onToggle(l.name);
        host.querySelectorAll<SVGElement>(".press")[i]?.focus();
      });
      root.append(item);
    });
  }

  const plot = svg("g", { "clip-path": `url(#${clip})` });
  root.append(plot);
  for (const l of lines) {
    for (const strong of [false, true]) {
      const some = l.behind?.filter((b) => !!b.strong === strong);
      if (!some?.length) continue;
      plot.append(svg("path", {
        d: some.map((b) => path(l.x, b.y)).join(""), fill: "none", stroke: l.color, "stroke-opacity": strong ? 0.6 : 0.13,
      }));
    }
  }
  const tips: { line: Line; i: number; x: number; y: number }[] = [];
  for (const l of lines) {
    plot.append(svg("path", { d: path(l.x, l.y), fill: "none", stroke: l.color, "stroke-width": l.single ? 1.5 : 2, "stroke-linejoin": "round" }));
    const mark = (i: number, up: number) => {
      if (!inView(l.x[i])) return;
      const x = X(l.x[i]), y = Y(l.y[i]) - up * 8;
      tips.push({ line: l, i, x, y });
      plot.append(svg("path", {
        d: `M${x - 5} ${y - up * 4}h10l-5 ${up * 8}z`, fill: (up > 0 ? c.peakColor : c.troughColor) ?? l.color, stroke: token(SURFACE), "stroke-width": 1.5,
      }));
    };
    l.peaks?.forEach((i) => mark(i, 1));
    l.troughs?.forEach((i) => mark(i, -1));
  }

  // Everything below is for the pointer, and is left out of saved images.
  const upright = { y1: m.top, y2: bottom, visibility: "hidden" };
  const now = svg("line", { ...upright, stroke: token("accent"), "stroke-width": 1.5, class: "live now" });
  const cross = svg("line", { ...upright, stroke: token(MUTED), class: "live cross" });
  const near = svg("path", { fill: "none", stroke: token(INK), "stroke-width": 1.5, class: "live near", visibility: "hidden" });
  const band = svg("rect", { y: m.top, height: bottom - m.top, fill: token("accent"), "fill-opacity": 0.16, class: "live band", visibility: "hidden" });
  plot.append(near);
  root.append(cross, now, band);
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  host.replaceChildren(root, tip);

  const xs = c.lines[0].x;
  const local = (e: MouseEvent): [number, number] => {
    const box = root.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  };
  const inPlot = ([px, py]: [number, number]) => px >= m.left - GRAB && px <= right + GRAB && py >= m.top && py <= bottom;
  const nearest = (px: number) => {
    let best = -1;
    for (let i = 0; i < xs.length; i++) if (inView(xs[i]) && (best < 0 || Math.abs(X(xs[i]) - px) < Math.abs(X(xs[best]) - px))) best = i;
    return Math.max(best, 0);
  };
  /** The background line under the pointer */
  const traceAt = ([px, py]: [number, number]) => {
    if (!c.pickTrace) return null;
    const i = nearest(px);
    let found: { line: Line; trace: Trace } | null = null, distance = 5;
    for (const line of lines) for (const trace of line.behind ?? []) {
      const d = Math.abs(Y(trace.y[i]) - py);
      if (d < distance) [found, distance] = [{ line, trace }, d];
    }
    return found;
  };
  let nowX: number | null = null;
  const onMarker = (px: number) => !!c.pick && nowX !== null && Math.abs(px - nowX) <= GRAB;
  const place = (line: SVGElement, x: number | null) => {
    line.setAttribute("visibility", x === null ? "hidden" : "visible");
    if (x === null) return;
    line.setAttribute("x1", String(x));
    line.setAttribute("x2", String(x));
  };
  const zoomAt = (u: number, factor: number) => show(fit(u - (u - u0) * factor, u + (u1 - u) * factor));

  let dragging = false;
  const leave = () => {
    tip.hidden = true;
    place(cross, null);
    near.setAttribute("visibility", "hidden");
    c.onHover?.(null);
  };
  root.addEventListener("pointerleave", leave);
  root.addEventListener("pointermove", (e) => {
    const at = local(e);
    if (dragging || !inPlot(at)) return dragging ? undefined : leave();
    // Being on a peak or trough counts as pointing at its exact frame.
    const mark = tips.find((t) => Math.hypot(t.x - at[0], t.y - at[1]) < 9);
    const best = mark ? mark.i : nearest(at[0]);
    const x = X(xs[best]);
    place(cross, x);
    c.onHover?.(xs[best]);
    const hit = mark ? null : traceAt(at);
    near.setAttribute("visibility", hit ? "visible" : "hidden");
    if (hit) near.setAttribute("d", path(hit.line.x, hit.trace.y));
    root.style.cursor = onMarker(at[0]) ? "ew-resize" : hit || c.pick ? "pointer" : "crosshair";

    const row = (color: string, value: number, name: string) => {
      const line = document.createElement("div");
      const key = document.createElement("i");
      key.style.background = color;
      const b = document.createElement("b");
      b.textContent = value.toFixed(c.digits);
      line.append(key, b, ` ${name}`);
      return line;
    };
    const rows = lines.map((l) => row(l.color, l.y[best], l.name));
    if (hit) rows.push(row(token(INK), hit.trace.y[best], `Neuron ${hit.trace.id}`));
    if (mark) {
      const kind = mark.line.peaks?.includes(mark.i) ? "peak" : "trough";
      const own = (kind === "peak" ? mark.line.peaks : mark.line.troughs)!;
      const before = own.filter((i) => i < mark.i).at(-1);
      const note = document.createElement("div");
      note.textContent = `${mark.line.name} ${kind}` +
        (before === undefined || !c.gap ? "" : `, ${c.gap(mark.line.x[mark.i] - mark.line.x[before])} after the last`);
      rows.push(note);
    }
    tip.replaceChildren(c.at(xs[best]), ...rows);
    tip.hidden = false;
    const flip = x > W / 2;
    tip.style.left = flip ? "auto" : `${x + 10}px`;
    tip.style.right = flip ? `${W - x + 10}px` : "auto";
  });

  root.addEventListener("pointerdown", (e) => {
    const from = local(e);
    if (e.button !== 0 || !inPlot(from)) return;
    e.preventDefault();
    host.focus({ preventScroll: true });
    const box = root.getBoundingClientRect();
    const offset = (p: MouseEvent) => p.clientX - box.left;
    const inside = (px: number) => Math.min(Math.max(px, m.left), right);
    const mode = e.shiftKey ? "pan" : onMarker(from[0]) ? "scrub" : "zoom";
    let moved = false;
    follow((p) => {
      const px = offset(p);
      if (!moved && Math.abs(px - from[0]) < 4) return;
      if (!moved) leave();
      moved = dragging = true;
      if (mode === "scrub") c.pick!(xs[nearest(inside(px))]);
      else if (mode === "pan") {
        const by = uAt(from[0]) - uAt(px);
        show(fit(u0 + by, u1 + by));
      } else {
        const a = inside(Math.min(px, from[0])), b = inside(Math.max(px, from[0]));
        band.setAttribute("x", String(a));
        band.setAttribute("width", String(b - a));
        band.setAttribute("visibility", "visible");
      }
    }, (p) => {
      dragging = false;
      band.setAttribute("visibility", "hidden");
      if (!p) return;
      if (moved) {
        const [a, b] = [inside(from[0]), inside(offset(p))].sort((q, r) => q - r);
        if (mode === "zoom" && b - a >= 4) show(fit(uAt(a), uAt(b)));
        return;
      }
      if (mode === "pan") return;
      const hit = traceAt(from);
      c.pick?.(xs[nearest(from[0])]);
      if (hit) c.pickTrace!(hit.trace.id);
    });
  });
  root.addEventListener("dblclick", (e) => { if (inPlot(local(e))) c.onView(null); });
  root.addEventListener("wheel", (e) => {
    const at = local(e);
    if (!inPlot(at)) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoomAt(uAt(at[0]), Math.exp(Math.min(Math.max(e.deltaY, -50), 50) * 0.01));
    } else if (c.view && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      const by = uAt(e.deltaX) - uAt(0);
      show(fit(u0 + by, u1 + by));
    }
  }, { passive: false });

  return {
    now(x) {
      nowX = inView(x) ? X(x) : null;
      place(now, nowX);
    },
    hover: (x) => place(cross, x !== null && inView(x) ? X(x) : null),
    zoom: (factor) => zoomAt(nowX === null ? (u0 + u1) / 2 : uAt(nowX), factor),
  };
}

export interface Rose {
  /** Neurons that peaked in each frame, one array per group */
  groups: { name: string; color: string; members: number[][] }[];
  /** Where the first of those frames sits, and how far apart they are, where 1 is a full turn */
  from: number;
  step: number;
  /** Text for the time of a frame */
  at: (i: number) => string;
  direction: number;
  length: number;
  size: number;
  /** Which wedge is picked, as "group-frame" */
  chosen: string | null;
  pick: (key: string, neurons: number[]) => void;
}

/** Turns the "current frame" hand to a point on the dial, where 1 is a full turn. Faint outside the cycle on show. */
export type Hand = (turn: number, inside: boolean) => void;

/** Circular histogram of peak times with the mean direction as an arrow. */
export function drawRose(host: HTMLElement, { groups, from: zero, step, at: when, direction, length, size: S, chosen, pick }: Rose): Hand {
  const R = S / 2 - 30, C = S / 2, inner = R * 0.23;
  const n = groups[0].members.length;
  const totals = groups[0].members.map((_, i) => groups.reduce((s, g) => s + g.members[i].length, 0));
  const top = Math.max(...totals);
  const at = (r: number, a: number) => `${(C + r * Math.sin(a)).toFixed(2)} ${(C - r * Math.cos(a)).toFixed(2)}`;
  const root = svg("svg", {
    width: S, height: S, viewBox: `0 0 ${S} ${S}`, role: "group", "aria-label": "Peak times around the cycle",
  });
  for (const r of [inner, (inner + R) / 2, R]) root.append(svg("circle", { cx: C, cy: C, r, fill: "none", stroke: token(GRID) }));
  for (let h = 0; h < 24; h += 3) {
    const a = (h / 24) * 2 * Math.PI;
    const [x, y] = at(R + 16, a).split(" ").map(Number);
    root.append(text(x, y + 4, String(h), { "text-anchor": "middle" }));
  }
  const half = Math.PI * step;
  for (let i = 0; i < n; i++) {
    let from = inner;
    const a = (zero + i * step) * 2 * Math.PI;
    for (const [k, g] of groups.entries()) {
      const count = g.members[i].length;
      if (!count) continue;
      const to = from + ((R - inner) * count) / top;
      const key = `${k}-${i}`;
      const wedge = svg("path", {
        d: `M${at(from, a - half)}L${at(to, a - half)}A${to} ${to} 0 0 1 ${at(to, a + half)}L${at(from, a + half)}A${from} ${from} 0 0 0 ${at(from, a - half)}`,
        fill: g.color, stroke: token(SURFACE), "fill-opacity": chosen === null || chosen === key ? 1 : 0.35, "data-key": key,
      });
      const label = `${g.name}: ${count} neuron${count > 1 ? "s" : ""} at ${when(i)}`;
      wedge.append(svg("title", {}, label));
      asButton(wedge, label, chosen === key, () => {
        pick(key, g.members[i]);
        host.querySelector<SVGElement>(`[data-key="${key}"]`)?.focus();
      });
      root.append(wedge);
      from = to;
    }
  }
  const reach = inner + (R - inner) * length;
  root.append(svg("path", { d: `M${C} ${C}L${at(reach, direction)}`, stroke: token(INK), "stroke-width": 2, "pointer-events": "none" }));
  root.append(svg("path", {
    d: `M${at(reach + 3, direction)}L${at(reach - 9, direction - 5 / reach)}L${at(reach - 9, direction + 5 / reach)}z`, fill: token(INK), "pointer-events": "none",
  }));
  const hand = svg("g", { class: "live hand", "pointer-events": "none" });
  hand.append(
    svg("line", { x1: C, x2: C, y1: C, y2: C - R, stroke: token("accent"), "stroke-width": 1.5 }),
    svg("circle", { cx: C, cy: C - R, r: 4, fill: token("accent") }),
  );
  root.append(hand);
  host.replaceChildren(root);
  return (turn, inside) => {
    hand.setAttribute("transform", `rotate(${((turn - Math.floor(turn)) * 360).toFixed(2)} ${C} ${C})`);
    hand.setAttribute("opacity", inside ? "1" : "0.35");
  };
}

/** Saves the chart inside host as a PNG at twice its size. */
export async function savePng(host: HTMLElement, name: string) {
  const chart = host.querySelector("svg");
  if (!chart) return;
  const root = chart.cloneNode(true) as SVGSVGElement;
  root.querySelectorAll(".live, .off").forEach((n) => n.remove());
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
