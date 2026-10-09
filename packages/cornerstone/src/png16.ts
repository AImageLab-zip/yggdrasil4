/**
 * 16-bit PNG decoding (WP-68). `ImageDecoder` hands frames to a canvas, which holds 8 bits per
 * sample, so a 16-bit radiograph exported as PNG would lose its low byte. PNGs of bit depth 16 are
 * decoded here instead, from memory: the image data inflated through `DecompressionStream`
 * (bounded by the size IHDR implies), unfiltered and de-interlaced (Adam7). Grey images (and
 * colour ones whose pixels are all grey) keep 16 bits per sample; colour images keep the high byte
 * of each sample, as the viewer shows colour at 8 bits. Alpha is dropped, as on the canvas path.
 */
import type { DecodedImage } from "./decode.ts";

/** Thrown for a PNG this module cannot decode (the viewer says the image cannot be shown). */
export class PngError extends Error {
  constructor(message: string) {
    super(`PNG: ${message}`);
    this.name = "PngError";
  }
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The largest side decoded: the viewer's WebGL limit (`MAX_FRAME_SIDE` in `loader.ts`). */
const MAX_SIDE = 16384;

/** Samples per pixel by colour type, at bit depth 16 (types 0, 2, 4 and 6). */
const CHANNELS = new Map([
  [0, 1],
  [2, 3],
  [4, 2],
  [6, 4],
]);

interface Header {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly interlaced: boolean;
}

/** IHDR of a PNG, or undefined when the bytes are not a PNG. */
export function pngHeader(bytes: Uint8Array): Header | undefined {
  if (bytes.length < 33 || !SIGNATURE.every((byte, i) => bytes[i] === byte)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13 || ascii(bytes, 12) !== "IHDR") return undefined;
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
    bitDepth: bytes[24] ?? 0,
    colorType: bytes[25] ?? 0,
    interlaced: bytes[28] === 1,
  };
}

/** Whether a PNG has 16 bits per sample, which only {@link decodePng16} keeps. */
export const isPng16 = (bytes: Uint8Array) => pngHeader(bytes)?.bitDepth === 16;

const ascii = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

/** The Adam7 passes: start column and row, then the step of each. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

/** The passes of an image: their pixel sizes and where each pixel goes. */
function passesOf({ width, height, interlaced }: Header) {
  if (!interlaced) return [{ x0: 0, y0: 0, dx: 1, dy: 1, w: width, h: height }];
  return ADAM7.map(([x0, y0, dx, dy]) => ({
    x0,
    y0,
    dx,
    dy,
    w: Math.ceil(Math.max(0, width - x0) / dx),
    h: Math.ceil(Math.max(0, height - y0) / dy),
  }));
}

/** Decodes a PNG of bit depth 16 (colour types 0, 2, 4 and 6; interlaced or not). */
export async function decodePng16(bytes: Uint8Array): Promise<DecodedImage> {
  const header = pngHeader(bytes);
  if (!header) throw new PngError("not a PNG");
  const { width, height, bitDepth, colorType } = header;
  const channels = CHANNELS.get(colorType);
  if (bitDepth !== 16 || channels === undefined) throw new PngError("not a 16-bit PNG");
  if (!(width >= 1 && height >= 1 && width <= MAX_SIDE && height <= MAX_SIDE)) {
    throw new PngError(`a ${width} × ${height} image is not one the viewer decodes`);
  }
  if (bytes[26] !== 0 || bytes[27] !== 0) throw new PngError("unknown compression or filter");

  // The image data: every IDAT chunk's payload, in order.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = ascii(bytes, at + 4);
    if (at + 12 + length > bytes.length) throw new PngError("truncated chunk");
    if (type === "IDAT") parts.push(bytes.subarray(at + 8, at + 8 + length));
    if (type === "IEND") break;
    at += 12 + length;
  }
  const bpp = 2 * channels;
  const passes = passesOf(header);
  const expected = passes.reduce((sum, { w, h }) => sum + (w && h ? h * (1 + w * bpp) : 0), 0);
  const raw = await inflate(parts, expected);
  if (raw.length < expected) throw new PngError("the image data is truncated");

  // Unfiltered samples of the whole image, 16-bit big-endian, `channels` per pixel.
  const samples = new Uint16Array(width * height * channels);
  let at = 0;
  for (const { x0, y0, dx, dy, w, h } of passes) {
    if (!w || !h) continue;
    const stride = w * bpp;
    let previous = new Uint8Array(stride);
    for (let y = 0; y < h; y++) {
      const filter = raw[at] ?? 0;
      const line = raw.slice(at + 1, at + 1 + stride);
      at += 1 + stride;
      unfilter(filter, line, previous, bpp);
      for (let x = 0; x < w; x++) {
        const out = ((y0 + y * dy) * width + (x0 + x * dx)) * channels;
        for (let c = 0; c < channels; c++) {
          const i = x * bpp + 2 * c;
          samples[out + c] = ((line[i] ?? 0) << 8) | (line[i + 1] ?? 0);
        }
      }
      previous = line;
    }
  }
  return toImage(samples, width, height, channels);
}

/** Grey images keep 16 bits; colour ones the high byte of R, G and B. Alpha goes. */
export function toImage(
  samples: Uint16Array,
  width: number,
  height: number,
  channels: number,
): DecodedImage {
  const count = width * height;
  const colour = channels >= 3;
  let grey = true;
  if (colour) {
    for (let i = 0; i < count && grey; i++) {
      const r = samples[channels * i];
      grey = r === samples[channels * i + 1] && r === samples[channels * i + 2];
    }
  }
  if (grey) {
    const pixels = new Uint16Array(count);
    for (let i = 0; i < count; i++) pixels[i] = samples[channels * i] ?? 0;
    return { width, height, pixels, samples: 1 };
  }
  const pixels = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 3; c++) pixels[3 * i + c] = (samples[channels * i + c] ?? 0) >> 8;
  }
  return { width, height, pixels, samples: 3 };
}

/** Reverses a scanline's filter (PNG §9) in place, from the line above. */
export function unfilter(filter: number, line: Uint8Array, above: Uint8Array, bpp: number): void {
  const n = line.length;
  switch (filter) {
    case 0:
      return;
    case 1:
      for (let i = bpp; i < n; i++) line[i] = ((line[i] ?? 0) + (line[i - bpp] ?? 0)) & 0xff;
      return;
    case 2:
      for (let i = 0; i < n; i++) line[i] = ((line[i] ?? 0) + (above[i] ?? 0)) & 0xff;
      return;
    case 3:
      for (let i = 0; i < n; i++) {
        const left = i >= bpp ? (line[i - bpp] ?? 0) : 0;
        line[i] = ((line[i] ?? 0) + ((left + (above[i] ?? 0)) >> 1)) & 0xff;
      }
      return;
    case 4:
      for (let i = 0; i < n; i++) {
        const a = i >= bpp ? (line[i - bpp] ?? 0) : 0;
        const b = above[i] ?? 0;
        const c = i >= bpp ? (above[i - bpp] ?? 0) : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        line[i] = ((line[i] ?? 0) + predictor) & 0xff;
      }
      return;
    default:
      throw new PngError(`unknown filter ${filter}`);
  }
}

/** Inflates a zlib stream split over `parts`, stopping once it passes `limit` bytes. */
async function inflate(parts: readonly Uint8Array[], limit: number): Promise<Uint8Array> {
  const reader = new ReadableStream<BufferSource>({
    start(controller) {
      for (const part of parts) controller.enqueue(part.slice());
      controller.close();
    },
  })
    .pipeThrough(new DecompressionStream("deflate"))
    .getReader();
  const out = new Uint8Array(limit);
  let length = 0;
  try {
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      const chunk = read.value;
      if (length + chunk.length > limit) {
        // More than IHDR implies: what fits is the image; the rest is not read.
        out.set(chunk.subarray(0, limit - length), length);
        length = limit;
        await reader.cancel();
        break;
      }
      out.set(chunk, length);
      length += chunk.length;
    }
  } catch {
    throw new PngError("corrupt image data");
  }
  return out.subarray(0, length);
}
