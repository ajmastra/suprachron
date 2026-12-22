/** Minimal TIFF reader: uncompressed, strip-based, 8/16-bit unsigned, any byte order, multi-page. */
export interface Frame {
  width: number;
  height: number;
  data: Uint16Array<ArrayBuffer>;
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 3: 2, 4: 4 };

export function decodeTiff(buffer: ArrayBuffer): Frame[] {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8) throw new Error("Not a TIFF file");
  const order = view.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) throw new Error("Not a TIFF file");
  const le = order === 0x4949;
  const magic = view.getUint16(2, le);
  if (magic === 43) throw new Error("BigTIFF is not supported yet");
  if (magic !== 42) throw new Error("Not a TIFF file");

  const frames: Frame[] = [];
  const seen = new Set<number>();
  let ifd = view.getUint32(4, le);
  try {
    while (ifd !== 0) {
      if (seen.has(ifd)) throw new Error("Corrupt TIFF: looping page directory");
      seen.add(ifd);
      const count = view.getUint16(ifd, le);
      frames.push(readPage(view, ifd, count, le));
      ifd = view.getUint32(ifd + 2 + count * 12, le);
    }
  } catch (e) {
    if (e instanceof RangeError) throw new Error("Corrupt or truncated TIFF");
    throw e;
  }
  if (!frames.length) throw new Error("TIFF contains no images");
  return frames;
}

function readPage(view: DataView, ifd: number, count: number, le: boolean): Frame {
  const tags = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const p = ifd + 2 + i * 12;
    const size = TYPE_SIZE[view.getUint16(p + 2, le)];
    if (!size) continue;
    const n = view.getUint32(p + 4, le);
    if (n * size > view.byteLength) throw new Error("Corrupt or truncated TIFF");
    const at = n * size <= 4 ? p + 8 : view.getUint32(p + 8, le);
    const values = new Array<number>(n);
    for (let j = 0; j < n; j++) {
      const q = at + j * size;
      values[j] = size === 1 ? view.getUint8(q) : size === 2 ? view.getUint16(q, le) : view.getUint32(q, le);
    }
    tags.set(view.getUint16(p, le), values);
  }
  const tag = (id: number, fallback: number) => tags.get(id)?.[0] ?? fallback;

  const width = tag(256, 0);
  const height = tag(257, 0);
  const bits = tag(258, 1);
  const samples = tag(277, 1);
  const compression = tag(259, 1);
  const offsets = tags.get(273);
  if (compression !== 1) throw new Error(`Compressed TIFFs are not supported yet (type ${compression})`);
  if (tags.has(322) || !offsets) throw new Error("Tiled TIFFs are not supported yet");
  if (bits !== 8 && bits !== 16) throw new Error(`${bits}-bit TIFFs are not supported yet`);
  if (tag(339, 1) !== 1) throw new Error("Only unsigned integer TIFFs are supported");
  if (samples > 1 && tag(284, 1) !== 1) throw new Error("Planar colour TIFFs are not supported yet");
  if (!width || !height) throw new Error("TIFF has no image size");

  const perRow = width * samples;
  const bytes = bits / 8;
  const rows = Math.min(tag(278, height), height);
  if (offsets.length < Math.ceil(height / rows)) throw new Error("Corrupt or truncated TIFF");
  // Checked before allocating so a corrupt header can't request a huge buffer.
  if (perRow * height * bytes > view.byteLength) throw new Error("Corrupt or truncated TIFF");

  const raw = new Uint16Array(perRow * height);
  const src = new Uint8Array(view.buffer);
  for (let y = 0, strip = 0; y < height; y += rows, strip++) {
    const n = Math.min(rows, height - y) * perRow;
    const from = offsets[strip];
    const to = y * perRow;
    if (from + n * bytes > src.length) throw new Error("Corrupt or truncated TIFF");
    if (bytes === 1) raw.set(src.subarray(from, from + n), to);
    else {
      const lo = le ? 0 : 1;
      for (let i = 0, p = from; i < n; i++, p += 2) raw[to + i] = src[p + lo] | (src[p + 1 - lo] << 8);
    }
  }
  if (samples === 1) return { width, height, data: raw };

  // Colour: average the channels, as the desktop app does.
  const data = new Uint16Array(width * height);
  for (let i = 0; i < data.length; i++) {
    let sum = 0;
    for (let s = 0; s < samples; s++) sum += raw[i * samples + s];
    data[i] = sum / samples;
  }
  return { width, height, data };
}
