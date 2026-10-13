/**
 * Series thumbnails (WP-94, spec §5 "generate thumbnails"): a small picture of one image of a
 * series, made from the review's pixel preview with the series' masks applied, written as an
 * 8-bit RGBA PNG and uploaded as an encrypted asset of role `thumbnail`. It is a new, small
 * object beside the series' files, never a conversion of them, so `prepare` is unchanged.
 */
import type { PixelMask, PixelPreview } from "@yggdrasil/plugin-api";

/** The longest side of a thumbnail, in pixels. */
export const THUMBNAIL_SIZE = 128;

export interface Thumbnail {
  readonly width: number;
  readonly height: number;
  /** `width` × `height` RGBA pixels, 8 bits per sample. */
  readonly rgba: Uint8Array;
}

/**
 * `preview` with `masks` blacked out (as `prepare` blacks them out in the stored pixels, WP-93),
 * scaled down by area averaging so its longest side is at most `size` pixels (never up).
 */
export function thumbnailOf(
  preview: Pick<PixelPreview, "width" | "height" | "rgba">,
  masks: readonly PixelMask[] = [],
  size = THUMBNAIL_SIZE,
): Thumbnail {
  const { width, height } = preview;
  if (!(width > 0 && height > 0) || preview.rgba.byteLength < width * height * 4) {
    throw new Error("The preview's pixels do not match its size");
  }
  const source = new Uint8Array(preview.rgba, 0, width * height * 4);
  const masked = (x: number, y: number) =>
    masks.some((m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
  const scale = Math.min(1, size / Math.max(width, height));
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));
  const rgba = new Uint8Array(outWidth * outHeight * 4);
  for (let oy = 0; oy < outHeight; oy++) {
    const y0 = Math.floor((oy * height) / outHeight);
    const y1 = Math.max(y0 + 1, Math.floor(((oy + 1) * height) / outHeight));
    for (let ox = 0; ox < outWidth; ox++) {
      const x0 = Math.floor((ox * width) / outWidth);
      const x1 = Math.max(x0 + 1, Math.floor(((ox + 1) * width) / outWidth));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * 4;
          // A masked pixel is stored as 0 (black, opaque).
          if (masked(x, y)) {
            a += 255;
            continue;
          }
          r += source[i] ?? 0;
          g += source[i + 1] ?? 0;
          b += source[i + 2] ?? 0;
          a += source[i + 3] ?? 0;
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (oy * outWidth + ox) * 4;
      rgba[o] = Math.round(r / n);
      rgba[o + 1] = Math.round(g / n);
      rgba[o + 2] = Math.round(b / n);
      rgba[o + 3] = Math.round(a / n);
    }
  }
  return { width: outWidth, height: outHeight, rgba };
}

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

let crcTable: Uint32Array | undefined;

function crc32(bytes: Uint8Array): number {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** zlib-deflates `bytes` in memory with the platform's `CompressionStream`. */
async function deflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  }).pipeThrough(new CompressionStream("deflate"));
  const parts: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** An 8-bit RGBA, non-interlaced PNG of `picture` (each row with filter type 0). */
export async function encodePng(picture: Thumbnail): Promise<Uint8Array<ArrayBuffer>> {
  const { width, height, rgba } = picture;
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, deflate, adaptive filtering, no interlace.
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (1 + width * 4) + 1);
  }
  const parts = [
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", await deflate(raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
