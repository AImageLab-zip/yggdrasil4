// Byte helpers shared by the non-DICOM formats. Streams only: plaintext never goes into a Blob.
import { DeidError } from "./errors.ts";

export const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

export const latin1 = (bytes: Uint8Array): string => new TextDecoder("latin1").decode(bytes);

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function startsWith(bytes: Uint8Array, prefix: Uint8Array, at = 0): boolean {
  return bytes.length >= at + prefix.length && prefix.every((byte, i) => bytes[at + i] === byte);
}

export const isGzip = (bytes: Uint8Array): boolean => bytes[0] === 0x1f && bytes[1] === 0x8b;

const unshared = (bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> =>
  bytes.buffer instanceof ArrayBuffer;

async function transform(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
  const reader = new ReadableStream<BufferSource>({
    start(controller) {
      // Streams take no views of shared memory; such input is copied.
      controller.enqueue(unshared(bytes) ? bytes : bytes.slice());
      controller.close();
    },
  })
    .pipeThrough(stream)
    .getReader();
  const parts: Uint8Array[] = [];
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    parts.push(read.value);
  }
  return concat(parts);
}

/**
 * Bytes a stream may inflate past the size its file declares. They are dropped as trailing data;
 * more fails.
 */
export const INFLATE_SLACK = 64 * 1024;

/** The fewest and the most compressed bytes fed to the decompressor at a time ({@link gunzip}). */
const GUNZIP_SLICE_MIN = 1024;
const GUNZIP_SLICE_MAX = 1024 * 1024;

/** The most any file may declare or inflate to: 2 GiB. */
export const MAX_INFLATED = 2 ** 31;

/**
 * Inflates a gzip stream, failing with `DeidError("format")` once the output passes `limit` bytes,
 * or when the stream is corrupt. A function `limit` reads the size from the first `head` bytes of
 * output (a header), and is called once they are in or the stream has ended; it may throw. The
 * limit never passes {@link MAX_INFLATED}.
 */
export async function gunzip(
  bytes: Uint8Array,
  limit: number | ((head: Uint8Array) => number),
  head = 0,
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let length = 0;
  let cap = typeof limit === "number" ? limit : undefined;
  // The input goes in slices, each when the stream asks for it: a decompressor may inflate a
  // whole input chunk before it yields (Deno's does), so each slice is small enough that even
  // deflate's largest expansion (about 1032:1) stays within what the limit leaves, and a bomb
  // stops near the limit everywhere.
  let offset = 0;
  const source = unshared(bytes) ? bytes : bytes.slice();
  const reader = new ReadableStream<BufferSource>(
    {
      pull(controller) {
        if (offset >= source.length) {
          controller.close();
          return;
        }
        const room = cap === undefined ? 0 : Math.min(cap, MAX_INFLATED) - length;
        const size = Math.min(GUNZIP_SLICE_MAX, Math.max(GUNZIP_SLICE_MIN, room / 1032));
        const slice = source.subarray(offset, offset + Math.floor(size));
        offset += slice.length;
        controller.enqueue(slice);
      },
    },
    { highWaterMark: 0 },
  )
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  const check = () => {
    if (cap === undefined && typeof limit === "function") cap = limit(concat(parts));
    if (cap !== undefined && length > Math.min(cap, MAX_INFLATED)) {
      throw new DeidError("format", "The gzip data inflates past its declared size");
    }
  };
  try {
    for (;;) {
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await reader.read();
      } catch {
        throw new DeidError("format", "The gzip stream is corrupt");
      }
      if (read.done) break;
      parts.push(read.value);
      length += read.value.length;
      if (length >= head) check();
    }
    check();
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return concat(parts);
}

/**
 * The first `n` inflated bytes of a gzip stream, or fewer when `bytes` (which may be only the
 * start of a compressed file) inflate to fewer: decompression stops once `n` bytes are out. A
 * stream that is corrupt before then fails with `DeidError("format")`; one that is only cut short
 * gives what it inflated.
 */
export async function gunzipHead(bytes: Uint8Array, n: number): Promise<Uint8Array> {
  let offset = 0;
  const source = unshared(bytes) ? bytes : bytes.slice();
  const reader = new ReadableStream<BufferSource>(
    {
      pull(controller) {
        if (offset >= source.length) {
          controller.close();
          return;
        }
        const slice = source.subarray(offset, offset + GUNZIP_SLICE_MIN);
        offset += slice.length;
        controller.enqueue(slice);
      },
    },
    { highWaterMark: 0 },
  )
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (length < n) {
      const read = await reader.read();
      if (read.done) break;
      parts.push(read.value);
      length += read.value.length;
    }
  } catch {
    // A stream cut short ends in an error once its bytes are out.
    if (length === 0) throw new DeidError("format", "The gzip stream is corrupt");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return concat(parts).subarray(0, n);
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** The CRC-32 of PNG chunks and gzip (ISO 3309). */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Gzip with a bare header: no file name, comment or modification time. */
export const gzip = (bytes: Uint8Array): Promise<Uint8Array> =>
  transform(bytes, new CompressionStream("gzip"));
