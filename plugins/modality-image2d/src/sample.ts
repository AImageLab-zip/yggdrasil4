/**
 * The 2D image plugin's sample for the wizard's workspace preview (WP-73; declared by the plugin
 * since WP-106): a synthetic skin photo as a PNG, made in the page without a compressor.
 */
import type { PreviewSeries } from "@yggdrasil/plugin-api";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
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

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typed = concat([new TextEncoder().encode(type), data]);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typed, 4);
  view.setUint32(8 + data.length, crc32(typed));
  return out;
}

/** A zlib stream of stored (uncompressed) deflate blocks: valid, and needs no compressor. */
function zlibStored(data: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  const count = Math.max(1, Math.ceil(data.length / 65535));
  for (let n = 0; n < count; n++) {
    const part = data.subarray(n * 65535, (n + 1) * 65535);
    const head = new Uint8Array(5);
    head[0] = n === count - 1 ? 1 : 0; // BFINAL on the last block; BTYPE 00, stored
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

/** The sample photo's size. */
export const SAMPLE_PHOTO = { width: 192, height: 144 } as const;

/** A synthetic skin photo with a pigmented lesion, as an 8-bit RGB PNG without metadata. */
export function samplePhoto(): Uint8Array<ArrayBuffer> {
  const { width, height } = SAMPLE_PHOTO;
  const raw = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 3)] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const dx = (x - width * 0.52) / (width * 0.16);
      const dy = (y - height * 0.48) / (height * 0.2);
      const edge = 1 + 0.15 * Math.sin(5 * Math.atan2(dy, dx));
      const lesion = Math.hypot(dx, dy) < edge;
      const shade = ((x * 7 + y * 13) % 9) - 4;
      const rgb = lesion ? [92 + shade, 58 + shade, 44 + shade] : [224 + shade, 182 + shade, 160];
      raw.set(rgb, y * (1 + width * 3) + 1 + x * 3);
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, deflate, adaptive filtering, no interlace
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlibStored(raw)),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

/** One series holding the photo. */
export function imageSamples(): PreviewSeries[] {
  const { width, height } = SAMPLE_PHOTO;
  return [
    {
      key: "photo",
      assets: [
        {
          key: "photo",
          meta: { kind: "asset", format: "png", mediaType: "image/png", image: { width, height } },
          bytes: samplePhoto,
        },
      ],
    },
  ];
}
