import { describe, expect, it } from "vitest";
import { decodeTiff } from "../src/tiff";

interface Options { le?: boolean; bits?: number; samples?: number; compression?: number; rows?: number }

/** Builds a TIFF with one page per pixel array. */
function tiff(width: number, height: number, pages: number[][], o: Options = {}) {
  const { le = true, bits = 16, samples = 1, compression = 1, rows = height } = o;
  const strips = Math.ceil(height / rows);
  const rowBytes = (width * samples * bits) / 8;
  const pageSize = 2 + 9 * 12 + 4 + strips * 4 + rowBytes * height;
  const v = new DataView(new ArrayBuffer(8 + pages.length * pageSize));
  v.setUint16(0, le ? 0x4949 : 0x4d4d);
  v.setUint16(2, 42, le);
  v.setUint32(4, 8, le);
  pages.forEach((pixels, n) => {
    const ifd = 8 + n * pageSize;
    const table = ifd + 2 + 9 * 12 + 4;
    const data = table + strips * 4;
    const tags = [
      [256, 4, 1, width], [257, 4, 1, height], [258, 3, 1, bits], [259, 3, 1, compression],
      [262, 3, 1, 1], [273, 4, strips, strips === 1 ? data : table], [277, 3, 1, samples],
      [278, 4, 1, rows], [339, 3, 1, 1],
    ];
    v.setUint16(ifd, tags.length, le);
    tags.forEach(([id, type, count, value], i) => {
      const p = ifd + 2 + i * 12;
      v.setUint16(p, id, le);
      v.setUint16(p + 2, type, le);
      v.setUint32(p + 4, count, le);
      if (type === 3) v.setUint16(p + 8, value, le);
      else v.setUint32(p + 8, value, le);
    });
    v.setUint32(ifd + 2 + 9 * 12, n + 1 < pages.length ? ifd + pageSize : 0, le);
    for (let s = 0; s < strips; s++) v.setUint32(table + s * 4, data + s * rows * rowBytes, le);
    pixels.forEach((x, i) => (bits === 8 ? v.setUint8(data + i, x) : v.setUint16(data + i * 2, x, le)));
  });
  return v.buffer;
}

const px = [1, 300, 65535, 4, 5, 6];

describe("decodeTiff", () => {
  it.each([true, false])("reads 16-bit pixels, little-endian=%s", (le) => {
    const [f] = decodeTiff(tiff(2, 3, [px], { le }));
    expect([f.width, f.height, ...f.data]).toEqual([2, 3, ...px]);
  });
  it("reads multiple strips", () => {
    expect([...decodeTiff(tiff(2, 3, [px], { rows: 2 }))[0].data]).toEqual(px);
  });
  it("reads every page", () => {
    expect(decodeTiff(tiff(1, 1, [[7], [8], [9]])).map((f) => f.data[0])).toEqual([7, 8, 9]);
  });
  it("reads 8-bit and averages colour", () => {
    expect([...decodeTiff(tiff(2, 1, [[3, 6, 9, 30, 60, 90]], { bits: 8, samples: 3 }))[0].data]).toEqual([6, 60]);
  });
  it("rejects what it can't read", () => {
    expect(() => decodeTiff(new ArrayBuffer(4))).toThrow("Not a TIFF");
    expect(() => decodeTiff(tiff(2, 3, [px], { compression: 5 }))).toThrow("Compressed");
    expect(() => decodeTiff(tiff(2, 3, [px]).slice(0, -2))).toThrow("truncated");
    expect(() => decodeTiff(tiff(2, 3, [px]).slice(0, 40))).toThrow("truncated");
  });
});
