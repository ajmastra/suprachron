import { Aligner, type Alignment } from "./aligner";
import { detectNeurons, roiIntensity, type DetectParams, type Neuron, type Region } from "./detect";
import { demoFrame } from "./demo";
import { decodeTiff, type Frame } from "./tiff";
import wasmUrl from "./generated/align.wasm?url";

export type Request =
  | { type: "decode"; file: File }
  | { type: "demo"; index: number }
  | { type: "reference"; frame: Frame }
  | { type: "align"; pixels: Uint16Array<ArrayBuffer> }
  | { type: "analyze"; region: Region; params: DetectParams };

export interface Analysis {
  neurons: Neuron[];
  /** Mean brightness per frame for each ROI, or null if that ROI isn't drawn */
  intensity: [Float64Array | null, Float64Array | null];
}

export type Result = { decode: Frame[]; demo: Frame; reference: null; align: Alignment; analyze: Analysis };

let module: Promise<WebAssembly.Module> | undefined;
let aligner: Aligner | undefined;

async function handle(r: Request): Promise<{ value: Result[keyof Result]; transfer: Transferable[] }> {
  switch (r.type) {
    case "decode": {
      try {
        const frames = decodeTiff(await r.file.arrayBuffer());
        return { value: frames, transfer: frames.map((f) => f.data.buffer) };
      } catch (e) {
        throw new Error(`${r.file.name}: ${e instanceof Error ? e.message : e}`);
      }
    }
    case "demo": {
      const value = demoFrame(r.index);
      return { value, transfer: [value.data.buffer] };
    }
    case "reference": {
      module ??= fetch(wasmUrl).then(async (res) => WebAssembly.compile(await res.arrayBuffer()));
      const { width, height, data } = r.frame;
      if (aligner?.width !== width || aligner.height !== height) {
        aligner = new Aligner(await module, width, height);
      }
      aligner.setReference(data);
      return { value: null, transfer: [] };
    }
    case "align": {
      if (!aligner) throw new Error("No reference frame set");
      const value = aligner.align(r.pixels);
      return { value, transfer: [value.data.buffer] };
    }
    case "analyze": {
      const { region, params } = r;
      const value: Analysis = {
        neurons: detectNeurons(region, params),
        intensity: [roiIntensity(region, 0), roiIntensity(region, 1)],
      };
      return { value, transfer: [] };
    }
  }
}

addEventListener("message", async ({ data }: MessageEvent<Request>) => {
  try {
    const { value, transfer } = await handle(data);
    postMessage({ value }, { transfer });
  } catch (e) {
    postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
});
