import { describe, expect, it } from "vitest";
import { decodeWav, encodeWav, pcmBytes, Resampler, SAMPLE_RATE, toPcm16 } from "./pcm.ts";

describe("dictation audio (WP-92)", () => {
  it("resamples a stream block by block, as if it were one block", () => {
    const tone = (n: number) => Math.sin((2 * Math.PI * 440 * n) / 48_000);
    const input = Float32Array.from({ length: 48_000 }, (_, n) => tone(n));
    const whole = new Resampler(48_000).push(input);
    const resampler = new Resampler(48_000);
    const blocks: number[] = [];
    for (let at = 0; at < input.length; at += 128) {
      blocks.push(...resampler.push(input.subarray(at, at + 128)));
    }
    expect(Math.abs(whole.length - SAMPLE_RATE)).toBeLessThanOrEqual(1);
    expect(Math.abs(blocks.length - whole.length)).toBeLessThanOrEqual(1);
    for (let i = 0; i < 1000; i++) {
      expect(blocks[i]).toBeCloseTo(tone(i * 3), 5);
      expect(whole[i]).toBeCloseTo(tone(i * 3), 5);
    }
    // 44.1 kHz: a fractional step, interpolated between samples.
    const odd = new Resampler(44_100).push(Float32Array.from({ length: 441 }, (_, n) => n));
    expect(odd.length).toBe(160);
    expect(odd[1]).toBeCloseTo(44_100 / 16_000, 5);
    expect(() => new Resampler(0)).toThrow(RangeError);
  });

  it("writes 16-bit little-endian samples, clamped", () => {
    const pcm = toPcm16(Float32Array.from([0, 1, -1, 2, -0.5]));
    expect([...pcm]).toEqual([0, 32767, -32768, 32767, -16384]);
    expect([...pcmBytes(Int16Array.from([1, -2]))]).toEqual([1, 0, 0xfe, 0xff]);
  });

  it("round-trips a recording through WAV", () => {
    const chunks = [Int16Array.from([0, 16384]), Int16Array.from([-16384])];
    const wav = encodeWav(chunks);
    expect(wav.length).toBe(44 + 6);
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
    const { rate, samples } = decodeWav(wav);
    expect(rate).toBe(SAMPLE_RATE);
    expect([...samples]).toEqual([0, 0.5, -0.5]);
    expect(() => decodeWav(new Uint8Array(10))).toThrow("not a WAV file");
    const stereo = wav.slice();
    new DataView(stereo.buffer).setUint16(22, 2, true);
    expect(() => decodeWav(stereo)).toThrow("not 16-bit PCM mono");
  });
});
