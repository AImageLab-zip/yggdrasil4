// Reading a video container from memory or by ranges (an encrypted asset read chunk by chunk).
import { DeidError } from "../errors.ts";

/** Bytes `[start, end)` of a file of `size` bytes, from memory or a ranged reader. */
export interface ByteSource {
  readonly size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

export const bufferSource = (bytes: Uint8Array): ByteSource => ({
  size: bytes.length,
  read: async (start, end) => bytes.subarray(start, end),
});

export const invalid = (message: string) => new DeidError("format", message);

/** The window a {@link Reader} fetches at once when it needs bytes it does not hold. */
const WINDOW = 4 * 1024 * 1024;

/**
 * Reads a source in windows, so walking a container's small headers one after the other costs a
 * few large reads instead of many small ones.
 */
export class Reader {
  private start = 0;
  private bytes: Uint8Array = new Uint8Array(0);

  constructor(
    readonly source: ByteSource,
    private readonly window = WINDOW,
  ) {}

  get size(): number {
    return this.source.size;
  }

  /** Bytes `[at, at + length)`; fails past the end of the source. */
  async get(at: number, length: number): Promise<Uint8Array> {
    if (at < 0 || length < 0 || at + length > this.size) {
      throw invalid(`a read past the end of the file (${at} + ${length} > ${this.size})`);
    }
    const end = this.start + this.bytes.length;
    if (at >= this.start && at + length <= end) {
      return this.bytes.subarray(at - this.start, at - this.start + length);
    }
    const stop = Math.min(this.size, at + Math.max(length, this.window));
    this.bytes = await this.source.read(at, stop);
    this.start = at;
    if (this.bytes.length !== stop - at) throw invalid("a short read");
    return this.bytes.subarray(0, length);
  }

  /** Up to `length` bytes from `at`, fewer at the end of the source. */
  upTo(at: number, length: number): Promise<Uint8Array> {
    return this.get(at, Math.max(0, Math.min(length, this.size - at)));
  }
}

export const ascii4 = (bytes: Uint8Array, at: number) =>
  String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);

export function u16(bytes: Uint8Array, at: number): number {
  if (at + 2 > bytes.length) throw invalid("a truncated field");
  return ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
}

export function u32(bytes: Uint8Array, at: number): number {
  if (at + 4 > bytes.length) throw invalid("a truncated field");
  return (
    (bytes[at] ?? 0) * 2 ** 24 +
    (((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0))
  );
}

/** A big-endian unsigned 64-bit field, refused above 2^53. */
export function u64(bytes: Uint8Array, at: number): number {
  const high = u32(bytes, at);
  if (high >= 2 ** 21) throw invalid("a 64-bit field too large to read");
  return high * 2 ** 32 + u32(bytes, at + 4);
}

/** A big-endian two's complement 32-bit field. */
export const s32 = (bytes: Uint8Array, at: number) => u32(bytes, at) | 0;
