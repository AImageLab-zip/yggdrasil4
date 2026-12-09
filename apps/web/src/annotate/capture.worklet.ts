/**
 * The microphone's audio worklet: resamples what the microphone gives to 16 kHz, converts
 * it to 16-bit PCM and posts it to the page a quarter of a second at a time, and the input's level
 * (RMS, 0 to 1) about twenty times a second (`{ level }`), for the panel's sound wave. On `flush`
 * it posts what it holds and then `flushed`. Samples stay in memory: transferred buffers, never a Blob.
 *
 * Loaded with `audioWorklet.addModule` (`microphone.ts`); it runs in the AudioWorkletGlobalScope,
 * whose names TypeScript's DOM library does not declare.
 */
import { CHUNK_SAMPLES, Resampler, toPcm16 } from "./pcm.ts";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new () => AudioWorkletProcessor & {
    process(inputs: Float32Array[][]): boolean;
  },
): void;

class Capture extends AudioWorkletProcessor {
  private readonly resampler = new Resampler(sampleRate);
  private held: Int16Array[] = [];
  private count = 0;
  /** The input's energy and frames since the last level posted. */
  private energy = 0;
  private frames = 0;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data !== "flush") return;
      this.post(true);
      this.port.postMessage("flushed");
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (channel && channel.length > 0) {
      for (const sample of channel) this.energy += sample * sample;
      this.frames += channel.length;
      if (this.frames >= sampleRate / 20) {
        this.port.postMessage({ level: Math.sqrt(this.energy / this.frames) });
        this.energy = 0;
        this.frames = 0;
      }
      const pcm = toPcm16(this.resampler.push(channel));
      this.held.push(pcm);
      this.count += pcm.length;
      if (this.count >= CHUNK_SAMPLES) this.post(false);
    }
    return true;
  }

  /** Posts whole chunks of what is held, and the rest too when `all`. */
  private post(all: boolean): void {
    const joined = new Int16Array(this.count);
    let at = 0;
    for (const part of this.held) {
      joined.set(part, at);
      at += part.length;
    }
    let start = 0;
    while (joined.length - start >= CHUNK_SAMPLES || (all && start < joined.length)) {
      const chunk = joined.slice(start, start + CHUNK_SAMPLES);
      // Counted before the transfer, which empties `chunk` here.
      start += chunk.length;
      this.port.postMessage(chunk, [chunk.buffer]);
    }
    const rest = joined.slice(start);
    this.held = rest.length > 0 ? [rest] : [];
    this.count = rest.length;
  }
}

registerProcessor("ygg-capture", Capture);
