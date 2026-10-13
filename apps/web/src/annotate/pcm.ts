/**
 * Dictation audio (WP-92, `specs/processor/api-v1.md` §6.3): 16-bit PCM, mono, at 16 kHz, as the
 * `transcribe` mode streams it, and the WAV files a task that keeps voices stores. Everything
 * here works on arrays in memory: audio is never put in a Blob, a File or an object URL (§4.7).
 */

/** The protocol's sample rate. */
export const SAMPLE_RATE = 16_000;
/** Samples per `audio` message: a quarter of a second. */
export const CHUNK_SAMPLES = 4_000;
/** The longest utterance: five minutes. */
export const MAX_UTTERANCE_SECONDS = 300;
/** A WAV file's header (RIFF, `fmt `, `data`). */
const WAV_HEADER = 44;

/**
 * Converts a stream of samples at `from` hertz to `to` hertz by linear interpolation, block by
 * block: what a block ends with carries over to the next.
 */
export class Resampler {
  private readonly step: number;
  /** Where the next output sample lies, in input samples from the current block's start. */
  private position = 0;
  /** The previous block's last sample (index -1 of the current one). */
  private last = 0;

  constructor(
    readonly from: number,
    readonly to: number = SAMPLE_RATE,
  ) {
    if (!(from > 0) || !(to > 0)) throw new RangeError("sample rates are positive");
    this.step = from / to;
  }

  push(input: Float32Array): Float32Array {
    const length = input.length;
    if (length === 0) return new Float32Array(0);
    const out: number[] = [];
    let t = this.position;
    while (t < length - 1) {
      const index = Math.floor(t);
      const fraction = t - index;
      const a = index < 0 ? this.last : (input[index] ?? 0);
      const b = input[index + 1] ?? 0;
      out.push(a + (b - a) * fraction);
      t += this.step;
    }
    this.position = t - length;
    this.last = input[length - 1] ?? 0;
    return Float32Array.from(out);
  }
}

/** Samples from -1 to 1 as 16-bit integers, clamped. */
export function toPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i] ?? 0));
    out[i] = Math.round(value < 0 ? value * 0x8000 : value * 0x7fff);
  }
  return out;
}

/** 16-bit samples as little-endian bytes, the `audio` message's body. */
export function pcmBytes(samples: Int16Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i] ?? 0, true);
  return out;
}

/** The samples of several chunks, in order, as one WAV file (16-bit PCM, mono). */
export function encodeWav(
  chunks: readonly Int16Array[],
  rate: number = SAMPLE_RATE,
): Uint8Array<ArrayBuffer> {
  const samples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(WAV_HEADER + samples * 2);
  const view = new DataView(out.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  let at = WAV_HEADER;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++, at += 2) view.setInt16(at, chunk[i] ?? 0, true);
  }
  return out;
}

/** A WAV file's samples, as `encodeWav` writes them; refuses any other layout. */
export function decodeWav(bytes: Uint8Array): { rate: number; samples: Float32Array<ArrayBuffer> } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (offset: number) =>
    String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 4, bytes.length)));
  if (bytes.length < WAV_HEADER || text(0) !== "RIFF" || text(8) !== "WAVE") {
    throw new Error("not a WAV file");
  }
  let offset = 12;
  let rate = 0;
  while (offset + 8 <= bytes.length) {
    const id = text(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      const format = view.getUint16(body, true);
      const channels = view.getUint16(body + 2, true);
      const bits = view.getUint16(body + 14, true);
      if (format !== 1 || channels !== 1 || bits !== 16) {
        throw new Error("not 16-bit PCM mono");
      }
      rate = view.getUint32(body + 4, true);
    } else if (id === "data") {
      if (rate <= 0) throw new Error("no format before the data");
      const count = Math.floor(Math.min(size, bytes.length - body) / 2);
      const samples = new Float32Array(count);
      for (let i = 0; i < count; i++) samples[i] = view.getInt16(body + i * 2, true) / 0x8000;
      return { rate, samples };
    }
    offset = body + size + (size % 2);
  }
  throw new Error("no data");
}
