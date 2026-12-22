import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Aligner } from "../src/aligner";
import { DEMO, demoDrift, demoFrame } from "../src/demo";

describe("synthetic demo", () => {
  it("is the same every time", () => {
    expect(demoFrame(5).data).toEqual(demoFrame(5).data);
  });

  it("drifts by amounts the aligner recovers", () => {
    const { width, height } = DEMO;
    const aligner = new Aligner(new WebAssembly.Module(readFileSync("src/generated/align.wasm")), width, height);
    aligner.setReference(demoFrame(0).data);
    for (const i of [1, 40, 95, 143]) {
      const { ok, transform } = aligner.align(demoFrame(i).data);
      const truth = demoDrift(i);
      expect(ok).toBe(true);
      expect(Math.abs(transform.tx - truth.tx)).toBeLessThan(0.15);
      expect(Math.abs(transform.ty - truth.ty)).toBeLessThan(0.15);
      expect(Math.abs(transform.theta - truth.theta)).toBeLessThan(0.0005);
    }
  });
});
