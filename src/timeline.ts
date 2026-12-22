import { token } from "./theme";

interface State {
  count: number;
  range: [number, number];
  /** Mean brightness of each frame */
  values: Float32Array;
  /** Minutes between frames */
  interval: number;
  /** Whether the start and stop handles can be moved */
  editable: boolean;
}

const EDGE = 26; // room for the handles
const RULER = 18;

/** Frame timeline: a brightness trace, a playhead, and start and stop handles. */
export class Timeline {
  #s: State = { count: 0, range: [0, 0], values: new Float32Array(), interval: 30, editable: false };
  #frame = 0;
  #canvas = document.createElement("canvas");
  #before = this.#part("div", "cut");
  #after = this.#part("div", "cut");
  #window = this.#part("div", "window");
  #start = this.#handle("start", "First frame to use");
  #stop = this.#handle("stop", "Last frame to use");
  #head = this.#part("div", "playhead");

  constructor(
    readonly host: HTMLElement,
    readonly seek: (frame: number) => void,
    /** final is false while a handle is still being dragged */
    readonly trim: (range: [number, number], final: boolean) => void,
  ) {
    host.append(this.#canvas, this.#before, this.#after, this.#window, this.#start, this.#stop, this.#head);
    this.#head.tabIndex = 0;
    this.#head.setAttribute("role", "slider");
    this.#head.setAttribute("aria-label", "Frame");
    host.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.#s.count) return;
      const which: number = this.#s.editable ? (e.target === this.#start ? 0 : e.target === this.#stop ? 1 : -1) : -1;
      e.preventDefault();
      host.setPointerCapture(e.pointerId);
      const before = this.#s.range;
      // Keep the handle under the pointer where it was grabbed.
      const slip = which < 0 ? 0 : this.#x(before[which]) - this.#local(e);
      const move = (m: PointerEvent) => {
        const frame = this.#at(this.#local(m) + slip);
        if (which < 0) return this.seek(frame);
        const range: [number, number] = [...this.#s.range];
        range[which] = which ? Math.max(frame, range[0]) : Math.min(frame, range[1]);
        this.#s.range = range;
        this.#layout();
        this.trim(range, false);
        this.seek(range[which]);
      };
      (which < 0 ? this.#head : [this.#start, this.#stop][which]).focus({ preventScroll: true });
      if (which < 0) move(e);
      host.addEventListener("pointermove", move);
      host.addEventListener("lostpointercapture", () => {
        host.removeEventListener("pointermove", move);
        const range = this.#s.range;
        this.#s.range = before;
        this.#layout();
        if (which >= 0 && (range[0] !== before[0] || range[1] !== before[1])) this.trim(range, true);
      }, { once: true });
    });
    for (const [i, handle] of [this.#start, this.#stop].entries()) {
      handle.addEventListener("keydown", (e) => {
        const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (!by || !this.#s.editable) return;
        e.preventDefault();
        e.stopPropagation();
        const range: [number, number] = [...this.#s.range];
        range[i] = Math.min(Math.max(range[i] + by * (e.shiftKey ? 10 : 1), i ? range[0] : 0), i ? this.#s.count - 1 : range[1]);
        this.seek(range[i]);
        this.trim(range, true);
      });
    }
    new ResizeObserver(() => this.draw()).observe(host);
  }

  set(state: State) {
    const same = (Object.keys(state) as (keyof State)[]).every((k) => state[k] === this.#s[k]);
    this.#s = state;
    if (!same) this.draw();
  }

  setFrame(frame: number) {
    this.#frame = frame;
    this.#head.style.left = `${this.#x(frame)}px`;
    this.#head.setAttribute("aria-valuemin", "1");
    this.#head.setAttribute("aria-valuemax", String(this.#s.count));
    this.#head.setAttribute("aria-valuenow", String(frame + 1));
  }

  #part(tag: string, name: string) {
    const node = document.createElement(tag);
    node.className = `tl-${name}`;
    return node;
  }

  #handle(name: string, label: string) {
    const node = this.#part("button", `handle ${name}`);
    node.setAttribute("role", "slider");
    node.setAttribute("aria-label", label);
    return node;
  }

  #local = (e: PointerEvent) => e.clientX - this.host.getBoundingClientRect().left;
  #x = (frame: number) => EDGE + (frame / Math.max(this.#s.count - 1, 1)) * (this.host.clientWidth - 2 * EDGE);
  #at = (x: number) => {
    const last = this.#s.count - 1;
    return Math.min(Math.max(Math.round(((x - EDGE) / (this.host.clientWidth - 2 * EDGE)) * last), 0), last);
  };

  #layout() {
    const { range: [from, to], count, editable } = this.#s;
    const a = this.#x(from), b = this.#x(to);
    this.#before.style.width = `${a}px`;
    this.#after.style.left = `${b}px`;
    this.#window.style.left = `${a}px`;
    this.#window.style.width = `${b - a}px`;
    this.#start.style.left = `${a}px`;
    this.#stop.style.left = `${b}px`;
    for (const [node, v] of [[this.#start, from], [this.#stop, to]] as const) {
      node.dataset.frame = String(v + 1);
      node.setAttribute("aria-valuemin", "1");
      node.setAttribute("aria-valuemax", String(count));
      node.setAttribute("aria-valuenow", String(v + 1));
      (node as HTMLButtonElement).disabled = !editable;
    }
    this.host.classList.toggle("editable", editable);
    this.setFrame(this.#frame);
  }

  draw() {
    const { count, values, interval } = this.#s;
    this.host.classList.toggle("blank", !count);
    const { clientWidth: W, clientHeight: H } = this.host;
    if (!W || !count) return;
    const dpr = devicePixelRatio;
    this.#canvas.width = W * dpr;
    this.#canvas.height = H * dpr;
    const g = this.#canvas.getContext("2d")!;
    g.scale(dpr, dpr);

    // Ruler in hours
    const span = ((count - 1) * interval) / 60;
    const room = Math.max(Math.floor(W / 80), 1);
    const step = [0.1, 0.25, 0.5, 1, 2, 3, 6, 12, 24, 48, 96, 240, 480, 960].find((s) => span / s <= room) ?? span;
    g.font = "10px ui-monospace, 'SF Mono', Menlo, monospace";
    g.textAlign = "center";
    g.fillStyle = token("muted");
    g.strokeStyle = token("line");
    g.beginPath();
    for (let h = 0; h <= span + 1e-9; h += step) {
      const x = Math.round(this.#x((h * 60) / interval)) + 0.5;
      g.moveTo(x, RULER - 4);
      g.lineTo(x, H);
      g.fillText(`${+h.toFixed(2)} h`, x, 10);
    }
    g.stroke();

    // Brightness of the whole frame, to make bad frames easy to spot
    let lo = Infinity, hi = -Infinity;
    for (const v of values) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (hi > lo) {
      const y = (v: number) => H - 7 - ((v - lo) / (hi - lo)) * (H - RULER - 16);
      g.beginPath();
      for (let i = 0; i < count; i++) g.lineTo(this.#x(i), y(values[i]));
      g.strokeStyle = token("text");
      g.globalAlpha = 0.75;
      g.lineWidth = 1.25;
      g.stroke();
      g.lineTo(this.#x(count - 1), H);
      g.lineTo(this.#x(0), H);
      g.globalAlpha = 0.07;
      g.fillStyle = token("text");
      g.fill();
    }
    this.#layout();
  }
}
