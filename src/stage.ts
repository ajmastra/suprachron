/** Zooming and panning of the image. Fits the window until someone zooms. */
export class Stage {
  #size: [number, number] = [1, 1];
  #scale = 1;
  #x = 0;
  #y = 0;
  #fitted = true;
  hand = false;

  constructor(readonly host: HTMLElement, readonly view: HTMLElement, readonly moved: (scale: number) => void) {
    new ResizeObserver(() => (this.#fitted ? this.fit() : this.#place())).observe(host);
    host.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const box = host.getBoundingClientRect();
        this.zoom(Math.exp(-e.deltaY * 0.01), e.clientX - box.left, e.clientY - box.top);
      } else if (!this.#fitted) {
        this.#x -= e.deltaX;
        this.#y -= e.deltaY;
        this.#place();
      }
    }, { passive: false });
    // Capture, so panning wins over the drawing tools.
    host.addEventListener("pointerdown", (e) => {
      if (!(e.button === 1 || (this.hand && e.button === 0 && view.contains(e.target as Node)))) return;
      e.preventDefault();
      e.stopPropagation();
      host.setPointerCapture(e.pointerId);
      host.classList.add("panning");
      const move = (m: PointerEvent) => {
        this.#fitted = false;
        this.#x += m.movementX;
        this.#y += m.movementY;
        this.#place();
      };
      const up = () => {
        host.classList.remove("panning");
        host.removeEventListener("pointermove", move);
      };
      host.addEventListener("pointermove", move);
      host.addEventListener("lostpointercapture", up, { once: true });
    }, true);
  }

  setSize(width: number, height: number) {
    this.#size = [width, height];
    this.fit();
  }

  fit() {
    const [w, h] = this.#size;
    const { clientWidth: W, clientHeight: H } = this.host;
    if (!W || !H) return;
    this.#fitted = true;
    this.#scale = Math.min(W / w, H / h);
    this.#x = (W - w * this.#scale) / 2;
    this.#y = (H - h * this.#scale) / 2;
    this.#place();
  }

  zoom(factor: number, x = this.host.clientWidth / 2, y = this.host.clientHeight / 2) {
    const next = Math.min(Math.max(this.#scale * factor, 0.1), 24);
    this.#x = x - ((x - this.#x) * next) / this.#scale;
    this.#y = y - ((y - this.#y) * next) / this.#scale;
    this.#scale = next;
    this.#fitted = false;
    this.#place();
  }

  /** Reports the scale again, after something that depends on it changed. */
  refresh() {
    this.moved(this.#scale);
  }

  #place() {
    const [w, h] = this.#size.map((v) => v * this.#scale);
    // Always leave a corner of the image in reach.
    const keep = 60;
    this.#x = Math.min(Math.max(this.#x, keep - w), this.host.clientWidth - keep);
    this.#y = Math.min(Math.max(this.#y, keep - h), this.host.clientHeight - keep);
    Object.assign(this.view.style, { left: `${this.#x}px`, top: `${this.#y}px`, width: `${w}px`, height: `${h}px` });
    this.view.classList.toggle("magnified", this.#scale > 1.5);
    this.moved(this.#scale);
  }
}
