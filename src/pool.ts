import type { Request, Result } from "./worker";

type Reply = { value: unknown } | { error: string };

/** Runs requests across web workers, one at a time per worker. */
export class Pool {
  readonly #workers: Worker[];

  constructor(readonly size: number) {
    this.#workers = Array.from(
      { length: size },
      () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    );
  }

  /** Sends the same request to every worker. */
  async broadcast(request: Request): Promise<void> {
    await Promise.all(this.#workers.map((w) => send(w, request)));
  }

  /**
   * Runs count jobs. Requests are built only when a worker is free, so at most
   * one frame per worker is copied at a time. The first failure stops new work
   * and is thrown once running jobs have finished.
   */
  async map<T extends Request["type"]>(
    count: number,
    request: (i: number) => Extract<Request, { type: T }>,
    done: (value: Result[T], i: number) => void,
  ): Promise<void> {
    let next = 0;
    let failure: unknown;
    await Promise.all(this.#workers.map(async (worker) => {
      while (next < count && failure === undefined) {
        const i = next++;
        try {
          done((await send(worker, request(i))) as Result[T], i);
        } catch (e) {
          failure ??= e;
        }
      }
    }));
    if (failure !== undefined) throw failure;
  }
}

function send(worker: Worker, request: Request): Promise<unknown> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Reply>) =>
      "error" in data ? reject(new Error(data.error)) : resolve(data.value);
    worker.onerror = (e) => reject(new Error(e.message || "A worker failed to start"));
    // A region is built for this one request, so hand it over instead of copying it.
    worker.postMessage(request, request.type === "analyze" ? [request.region.pixels.buffer] : []);
  });
}
