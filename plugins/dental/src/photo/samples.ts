/**
 * The wizard's workspace preview of a photo set (`previewSamples`): one synthetic photo per view,
 * drawn pixel by pixel in the page from nothing a patient gave, and written as an 8-bit RGB PNG
 * without metadata (stored deflate blocks: valid, and no compressor needed).
 */
import type { PreviewSequence, PreviewSeries } from "@yggdrasil/plugin-api";
import { sequenceMatches, VIEWS, type View } from "./views.ts";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A PNG chunk: length, type, data and the CRC of type and data. */
export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typed = concat([new TextEncoder().encode(type), data]);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typed, 4);
  view.setUint32(8 + data.length, crc32(typed));
  return out;
}

/** A zlib stream of stored deflate blocks. */
function zlibStored(data: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  const count = Math.max(1, Math.ceil(data.length / 65535));
  for (let n = 0; n < count; n++) {
    const part = data.subarray(n * 65535, (n + 1) * 65535);
    const head = new Uint8Array(5);
    head[0] = n === count - 1 ? 1 : 0;
    new DataView(head.buffer).setUint16(1, part.length, true);
    new DataView(head.buffer).setUint16(3, ~part.length & 0xffff, true);
    blocks.push(head, part);
  }
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, ((b << 16) | a) >>> 0);
  blocks.push(adler);
  return concat(blocks);
}

/** An 8-bit RGB PNG of `width` × `height` pixels, `pixel(x, y)` giving each one's colour. */
export function encodePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number],
  extra: readonly Uint8Array[] = [],
): Uint8Array<ArrayBuffer> {
  const stride = 1 + width * 3;
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * stride + 1 + x * 3);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    ...extra,
    pngChunk("IDAT", zlibStored(raw)),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

export const SAMPLE_SIZE = { width: 160, height: 120 } as const;

type Rgb = readonly [number, number, number];
const CHEEK: Rgb = [120, 52, 58];
const GUM: Rgb = [214, 120, 128];
const TOOTH: Rgb = [238, 232, 214];
const SHADOW: Rgb = [70, 30, 36];

/** Inside an ellipse centred at (cx, cy) with radii rx, ry. */
const inEllipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) =>
  ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;

/** A face-on row of teeth between `from` and `to` (x), crowns from `top` to `bottom` (y). */
function teethRow(
  x: number,
  y: number,
  from: number,
  to: number,
  top: number,
  bottom: number,
  count: number,
) {
  if (y < top || y > bottom || x < from || x > to) return false;
  const width = (to - from) / count;
  return (x - from) % width > 1.5;
}

/** A synthetic photo of `view`: lips and cheeks, gums and teeth as the camera sees them. */
export function samplePixel(view: View): (x: number, y: number) => Rgb {
  const { width, height } = SAMPLE_SIZE;
  const cx = width / 2;
  const cy = height / 2;
  switch (view) {
    case "frontal":
      return (x, y) => {
        if (!inEllipse(x, y, cx, cy, 70, 46)) return CHEEK;
        if (teethRow(x, y, 30, 130, 30, 58, 8) || teethRow(x, y, 36, 124, 62, 86, 8)) return TOOTH;
        if (y > 58 && y < 62) return SHADOW;
        return GUM;
      };
    case "left-buccal":
    case "right-buccal": {
      const mirror = view === "right-buccal";
      return (x0, y) => {
        const x = mirror ? width - 1 - x0 : x0;
        if (!inEllipse(x, y, cx, cy, 72, 44)) return CHEEK;
        // Back teeth are larger and nearer the camera on the side photographed.
        if (teethRow(x, y, 20, 140, 32, 58, 6) || teethRow(x, y, 26, 136, 62, 86, 6)) return TOOTH;
        if (y > 58 && y < 62) return SHADOW;
        return GUM;
      };
    }
    case "upper-occlusal":
    case "lower-occlusal": {
      // A horseshoe arch seen from below (upper) or above (lower): the front teeth at the top.
      const flip = view === "lower-occlusal";
      return (x, y0) => {
        const y = flip ? height - 1 - y0 : y0;
        const ax = (x - cx) / 58;
        const ay = (y - 18) / 92;
        const r = Math.hypot(ax, ay);
        if (y < 18 || r > 1.05) return CHEEK;
        if (r > 0.78 && r < 1) {
          const angle = Math.atan2(ay, ax);
          return Math.floor(angle * 9) % 2 === 0 ? TOOTH : [224, 218, 200];
        }
        return GUM;
      };
    }
  }
}

/** The PNG of `view`'s sample photo. */
export function samplePhoto(view: View): Uint8Array<ArrayBuffer> {
  const { width, height } = SAMPLE_SIZE;
  return encodePng(width, height, samplePixel(view));
}

/**
 * One sample series per view. With the entry's sequences, each view goes to the sequence that
 * stands for it (and views without one are left out); without, one series per view.
 */
export function photoSamples(sequences: readonly PreviewSequence[]): PreviewSeries[] {
  const { width, height } = SAMPLE_SIZE;
  return VIEWS.flatMap((view) => {
    const sequence = sequences.find((candidate) => sequenceMatches(view, candidate));
    if (sequences.length > 0 && !sequence) return [];
    return [
      {
        key: `dental-${view}`,
        ...(sequence && { sequence: sequence.id }),
        assets: [
          {
            key: `dental-${view}`,
            meta: {
              kind: "asset",
              format: "png",
              mediaType: "image/png",
              image: { width, height },
            },
            bytes: () => samplePhoto(view),
          },
        ],
      },
    ];
  });
}
