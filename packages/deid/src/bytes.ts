// Byte helpers shared by the non-DICOM formats. Streams only: plaintext never goes into a Blob.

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

export const gunzip = (bytes: Uint8Array): Promise<Uint8Array> =>
  transform(bytes, new DecompressionStream("gzip"));

/** Gzip with a bare header: no file name, comment or modification time. */
export const gzip = (bytes: Uint8Array): Promise<Uint8Array> =>
  transform(bytes, new CompressionStream("gzip"));
