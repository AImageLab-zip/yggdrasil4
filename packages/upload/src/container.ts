/**
 * An asset's container, produced range by range (architecture §4.7): the upload client asks for
 * any byte range of it (`UploadSource.read`), and the chunks covering the range are sealed again
 * under the one header the asset was given, which gives the same bytes. So a container is never
 * held whole. Shared by the web app (whose crypto worker seals) and the `ygg` command line.
 */
import { type AssetHeader, chunkSpan, HEADER_BYTES, TAG_BYTES } from "@yggdrasil/crypto";

/** Seals the chunks from `first` whose plaintext is `plaintext` (`encryptChunks`). */
export type ChunkSealer = (first: number, plaintext: Uint8Array) => Promise<Uint8Array>;

/**
 * Container bytes `[start, end)` of an asset: its header, then the chunks covering the range,
 * sealed again from `plaintext` (the whole asset) with `seal`.
 */
export function containerReader(
  header: AssetHeader,
  plaintext: Uint8Array,
  seal: ChunkSealer,
): (start: number, end: number) => Promise<Uint8Array<ArrayBuffer>> {
  const sealedChunk = header.chunkSize + TAG_BYTES;
  return async (start, end) => {
    const out = new Uint8Array(end - start);
    if (start < HEADER_BYTES) out.set(header.bytes.subarray(start, Math.min(end, HEADER_BYTES)));
    if (end <= HEADER_BYTES) return out;
    const from = Math.max(start, HEADER_BYTES);
    const first = Math.floor((from - HEADER_BYTES) / sealedChunk);
    const last = Math.floor((end - 1 - HEADER_BYTES) / sealedChunk);
    const run = await seal(
      first,
      plaintext.slice(
        first * header.chunkSize,
        Math.min(plaintext.length, (last + 1) * header.chunkSize),
      ),
    );
    const runStart = chunkSpan(header, first).start;
    out.set(run.subarray(from - runStart, end - runStart), from - start);
    return out;
  };
}
