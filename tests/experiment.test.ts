import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/detect";
import { clockAt, minuteOfDay, newDetails, pack, unpack, type Experiment } from "../src/experiment";

const experiment: Experiment = {
  id: "abc", created: "2026-01-01T00:00:00Z", saved: "2026-01-02T00:00:00Z",
  details: { ...newDetails("SCN slice 4"), researcher: "R. Vance", notes: "line 1\n<b>é</b>", interval: 15, pixelSize: 0.65, recorded: "2025-07-19", start: "18:30" },
  files: ["a.tif", "b.tif", "c.tif"], width: 100, height: 80, range: [1, 2], reference: 0,
  rois: [[[1, 2], [30, 2], [30, 40]], null], params: { ...DEFAULTS, cellSize: 6 },
  brightness: Float32Array.of(1, 2.5, 3), detected: true, preview: "data:image/jpeg;base64,AAAA",
  results: {
    intensity: [Float64Array.of(300.1, 301.2), null],
    neurons: [{ x: 5, y: 6, roi: 0, good: true, trace: Float32Array.of(0.25, 0.5) }],
  },
};
const plain = async (change: object) => {
  const text = await new Response((await pack(experiment)).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return new Blob([JSON.stringify({ ...JSON.parse(text), ...change })]);
};

describe("experiment files", () => {
  it("survive a round trip", async () => expect(await unpack(await pack(experiment))).toEqual(experiment));
  it("work without results", async () => {
    const e = { ...experiment, results: null, detected: false, reference: null, preview: null };
    expect(await unpack(await pack(e))).toEqual(e);
  });

  it("open files saved under the app's earlier name", async () => {
    expect(await unpack(await plain({ format: "neurolight-experiment" }))).toEqual(experiment);
  });

  it("open sessions saved by the earlier version", async () => {
    const e = await unpack(new Blob([JSON.stringify({
      format: "neurolight-web-session", version: 1, files: ["a.tif", "b.tif"], width: 10, height: 10, range: [1, 1],
      aligned: true, detected: true, rois: [[[1, 1], [5, 1], [5, 5]], null], params: { cellSize: 7, maxAbsent: null }, interval: 20,
    })]));
    expect(e).toMatchObject({ reference: 1, detected: true, results: null, details: { interval: 20 }, params: { cellSize: 7, maxAbsent: Infinity } });
  });

  const damaged = "damaged", other = "isn't a Suprachron";
  it.each<[string, object, string]>([
    ["another format", { format: "x" }, other], ["a newer version", { version: 2 }, "newer version"],
    ["a range past the end", { range: [0, 3] }, damaged], ["a reversed range", { range: [2, 1] }, damaged],
    ["a two-point ROI", { rois: [[[1, 1], [2, 2]], null] }, damaged], ["an ROI off the image", { rois: [[[1, 1], [500, 2], [3, 3]], null] }, damaged],
    ["a bad reference", { reference: 9 }, damaged], ["short brightness data", { brightness: "AAAA" }, damaged],
    ["traces of the wrong length", { results: { intensity: ["", null], neurons: [] } }, damaged],
    ["results for no ROI", { results: { intensity: [null, null], neurons: [] } }, damaged],
  ])("reject %s", async (_, change, message) => expect(unpack(await plain(change))).rejects.toThrow(message));

  it("reject other files", async () => {
    for (const data of ["not json", "null", gzipSync("nope"), Uint8Array.of(0x1f, 0x8b, 1)]) {
      await expect(unpack(new Blob([data as BlobPart]))).rejects.toThrow(other);
    }
  });
  it("drop start times that aren't times", async () => {
    for (const start of ["25:00", "9:00", 5, undefined]) {
      expect((await unpack(await plain({ details: { ...experiment.details, start } }))).details.start).toBe("");
    }
  });
  it("drop previews that aren't images", async () => {
    expect((await unpack(await plain({ preview: "https://example.com/track.png" }))).preview).toBeNull();
  });
});

describe("clock times", () => {
  it.each([["18:30", 0, "18:30"], ["18:30", 330, "00:00"], ["09:05", 3 * 1440 + 0.5, "09:05"], ["00:00", 59.9999999, "01:00"], ["", 60, ""]])(
    "%s plus %d minutes", (start, minutes, clock) => expect(clockAt(start, minutes)).toBe(clock));

  // The desktop app's formula: (start_minutes + peak_frames * interval_minutes) % (24 * 60)
  it.each([["18:30", 29, 30, 540], ["00:00", 50, 30, 60], ["06:10", 100, 7, 1070], ["", 5, 30, null]])(
    "%s, frame %d, every %d minutes", (start, frame, interval, minute) => expect(minuteOfDay(start, frame * interval)).toBe(minute));
});
