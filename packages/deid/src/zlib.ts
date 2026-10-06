// Deflate streams inside other formats (PNG image data and ICC profiles, DICOM's deflated
// transfer syntax), inflated through pako with a bound on the output. Plaintext stays in memory.
/// <reference path="./pako.d.ts" />
import { Inflate } from "pako";
import { concat } from "./bytes.ts";
import { DeidError } from "./errors.ts";

const invalid = (message: string) => new DeidError("format", message);

class TooLarge extends Error {}

export interface Inflated {
  /** Where the stream ends in the input: bytes after it are not part of it. */
  readonly end: number;
  /** How many bytes it inflates to. */
  readonly size: number;
  /** The inflated bytes, when asked for. */
  readonly bytes?: Uint8Array;
}

/**
 * Inflates the zlib stream (or, with `raw`, the raw deflate stream) at the start of `input`,
 * failing with `DeidError("format")` once its output passes `limit` bytes, when it is corrupt or
 * when it does not end. With `keep`, the output is returned; otherwise it is only counted.
 */
export function inflate(
  input: Uint8Array,
  limit: number,
  options: { raw?: boolean; keep?: boolean } = {},
): Inflated {
  let start = 0;
  if (!options.raw) {
    // CMF and FLG: deflate with a window of at most 32 KiB, a valid check, no preset dictionary.
    const [cmf = 0, flg = 0] = input;
    if ((cmf & 0x0f) !== 8 || cmf >> 4 > 7 || ((cmf << 8) | flg) % 31 !== 0 || flg & 0x20) {
      throw invalid("Not a zlib stream");
    }
    start = 2;
  }
  const inflater = new Inflate({ raw: true, chunkSize: 64 * 1024 });
  const parts: Uint8Array[] = [];
  let size = 0;
  inflater.onData = (chunk) => {
    size += chunk.length;
    if (size > limit) throw new TooLarge();
    if (options.keep) parts.push(chunk.slice());
  };
  try {
    inflater.push(input.subarray(start), true);
  } catch (error) {
    if (error instanceof TooLarge) throw invalid("The compressed data inflates past its size");
    throw error;
  }
  if (inflater.err !== 0) throw invalid(`The compressed data is corrupt (${inflater.msg})`);
  if (!inflater.ended) throw invalid("The compressed data is truncated");
  // A zlib stream ends with the Adler-32 of its output.
  const end = input.length - inflater.strm.avail_in + (options.raw ? 0 : 4);
  if (end > input.length) throw invalid("The compressed data is truncated");
  return { end, size, ...(options.keep ? { bytes: concat(parts) } : {}) };
}
