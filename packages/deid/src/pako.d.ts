// The part of pako (which ships no types) this package uses: streaming raw inflation that reports
// where a stream ended, and deflation (masked PNG image data, WP-93). pako is the zlib port dcmjs
// and Cornerstone's image loader already bundle.
declare module "pako" {
  export interface InflateOptions {
    /** Raw deflate: no zlib header or Adler-32 trailer. */
    raw?: boolean;
    chunkSize?: number;
  }

  export class Inflate {
    constructor(options?: InflateOptions);
    /** Called with each chunk of output; throwing from it aborts `push`. */
    onData: (chunk: Uint8Array) => void;
    /** Feeds input; `true` finishes the stream. False when the stream is invalid. */
    push(data: Uint8Array, finish?: boolean): boolean;
    /** A zlib status: 0 is fine. */
    err: number;
    msg: string;
    /** The stream ended (or failed). */
    ended: boolean;
    /** The input left unread after the stream's end. */
    strm: { avail_in: number };
  }

  export interface DeflateOptions {
    /** 0 (none) to 9 (best). */
    level?: number;
  }

  /** Deflates `data` into a zlib stream (header and Adler-32 included). */
  export function deflate(data: Uint8Array, options?: DeflateOptions): Uint8Array;
}
