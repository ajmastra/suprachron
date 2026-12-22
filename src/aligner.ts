/**
 * Typed wrapper around the WASM registration core. This is the only module that
 * knows about the core's memory layout; another implementation of the same
 * exports can be dropped in here.
 */
interface Exports {
  memory: WebAssembly.Memory;
  init(w: number, h: number): void;
  refPtr(): number;
  movPtr(): number;
  outPtr(): number;
  resPtr(): number;
  setReference(): void;
  register(): number;
  warp(theta: number, tx: number, ty: number): void;
}

/** Maps output pixels to source pixels: q = R(theta)(p - centre) + centre + (tx, ty) */
export interface Transform {
  theta: number;
  tx: number;
  ty: number;
}

export interface Alignment {
  ok: boolean;
  transform: Transform;
  iterations: number;
  /** Correlation of fine detail with the reference (background removed), -1 to 1 */
  matchBefore: number;
  matchAfter: number;
  data: Uint16Array<ArrayBuffer>;
}

export class Aligner {
  readonly #x: Exports;
  readonly #n: number;

  constructor(module: WebAssembly.Module, readonly width: number, readonly height: number) {
    const env = { abort: () => { throw new Error("WASM core aborted (out of memory?)"); } };
    this.#x = new WebAssembly.Instance(module, { env }).exports as unknown as Exports;
    this.#x.init(width, height);
    this.#n = width * height;
  }

  // Re-created on each use: memory growth detaches old views.
  #u16(ptr: number) {
    return new Uint16Array(this.#x.memory.buffer, ptr, this.#n);
  }

  setReference(pixels: Uint16Array) {
    this.#u16(this.#x.refPtr()).set(pixels);
    this.#x.setReference();
  }

  /** Frames that can't be registered come back unchanged with ok = false. */
  align(pixels: Uint16Array): Alignment {
    const x = this.#x;
    this.#u16(x.movPtr()).set(pixels);
    const ok = x.register() === 1;
    const [theta, tx, ty, iterations, matchBefore, matchAfter] = new Float64Array(x.memory.buffer, x.resPtr(), 6);
    x.warp(theta, tx, ty);
    return {
      ok,
      transform: { theta, tx, ty },
      iterations,
      matchBefore,
      matchAfter,
      data: this.#u16(x.outPtr()).slice(),
    };
  }
}
