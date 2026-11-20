import { describe, expect, it } from "vitest";
import { frameAt, Playback } from "../src/playback.ts";

/**
 * A player on a fake viewer: 30 frames at 10 per second, decoding each frame until the test
 * says it is done, on a clock and paints the test moves.
 */
function player() {
  const times = Array.from({ length: 30 }, (_, n) => n / 10);
  const decoding: { frame: number; done: () => void }[] = [];
  const paints: (() => void)[] = [];
  const shown: number[] = [];
  let screen = 0;
  let clock = 0;
  const playback = new Playback({
    current: () => screen,
    show: (frame) =>
      new Promise<void>((resolve) => {
        decoding.push({
          frame,
          done: () => {
            screen = frame;
            shown.push(frame);
            resolve();
          },
        });
      }),
    now: () => clock,
    tick: () => new Promise<void>((resolve) => paints.push(resolve)),
  });
  playback.load(times, 3);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    playback,
    shown,
    screen: () => screen,
    decoding: () => decoding.map(({ frame }) => frame),
    /** Finishes the oldest decode. */
    async decode() {
      decoding.shift()?.done();
      await settle();
    },
    /** Moves the clock by `ms` and paints. */
    async advance(ms: number) {
      clock += ms;
      for (const paint of paints.splice(0)) paint();
      await settle();
    },
    settle,
  };
}

describe("Playback", () => {
  it("plays the frame the clock reached", async () => {
    const video = player();
    video.playback.play();
    await video.settle();
    expect(video.playback.playing).toBe(true);
    await video.advance(250);
    expect(video.decoding()).toEqual([2]);
    await video.decode();
    expect(video.screen()).toBe(2);
  });

  it("a seek while a frame decodes pauses, waits for it, then lands on its frame", async () => {
    const video = player();
    video.playback.play();
    await video.settle();
    await video.advance(500);
    expect(video.decoding()).toEqual([5]);
    const landed = video.playback.seek(20);
    expect(video.playback.playing).toBe(false);
    await video.settle();
    // The seek's frame is asked for only once the frame being decoded is on screen.
    expect(video.decoding()).toEqual([5]);
    await video.decode();
    expect(video.decoding()).toEqual([20]);
    await video.decode();
    await landed;
    expect(video.screen()).toBe(20);
    // The clock goes on; the player stays on the frame.
    await video.advance(1000);
    await video.advance(1000);
    expect(video.decoding()).toEqual([]);
    expect(video.screen()).toBe(20);
    expect(video.shown).toEqual([5, 20]);
  });

  it("clamps a seek to the video and skips the frame on screen", async () => {
    const video = player();
    void video.playback.seek(99);
    await video.settle();
    expect(video.decoding()).toEqual([29]);
    await video.decode();
    void video.playback.seek(29);
    await video.settle();
    expect(video.decoding()).toEqual([]);
  });

  it("stop pauses and resolves once the frame being decoded is on screen", async () => {
    const video = player();
    video.playback.play();
    await video.settle();
    await video.advance(300);
    let stopped = false;
    void video.playback.stop().then(() => {
      stopped = true;
    });
    await video.settle();
    expect(stopped).toBe(false);
    await video.decode();
    expect(stopped).toBe(true);
    expect(video.playback.playing).toBe(false);
    await video.advance(1000);
    expect(video.decoding()).toEqual([]);
    expect(video.screen()).toBe(3);
  });

  it("stops at the end, and plays again from the start", async () => {
    const video = player();
    video.playback.setLoop(false);
    video.playback.play();
    await video.settle();
    await video.advance(3500);
    expect(video.decoding()).toEqual([29]);
    await video.decode();
    expect(video.playback.playing).toBe(false);
    video.playback.play();
    await video.settle();
    expect(video.decoding()).toEqual([0]);
  });

  it("loops a short clip from its first frame", async () => {
    const video = player();
    expect(video.playback.snapshot().loop).toBe(true);
    video.playback.play();
    await video.settle();
    await video.advance(3500);
    expect(video.decoding()).toEqual([29]);
    await video.decode();
    await video.settle();
    expect(video.decoding()).toEqual([0]);
    expect(video.playback.playing).toBe(true);
  });

  it("keeps playing at a new rate, from the frame on screen", async () => {
    const video = player();
    const states: boolean[] = [];
    video.playback.subscribe(() => states.push(video.playback.snapshot().playing));
    video.playback.play();
    await video.settle();
    await video.advance(100);
    await video.decode();
    video.playback.setRate(4);
    expect(video.playback.snapshot()).toEqual({ playing: true, rate: 4, loop: true });
    await video.settle();
    await video.advance(100);
    // From frame 1, 0.1 s at four times real time: frame 5.
    expect(video.decoding()).toEqual([5]);
    expect(states.at(-1)).toBe(true);
  });

  it("a new video pauses", async () => {
    const video = player();
    video.playback.play();
    await video.settle();
    video.playback.load([0, 1], 2);
    expect(video.playback.playing).toBe(false);
  });
});

describe("frameAt", () => {
  it("is the last frame at or before a time", () => {
    const times = [0, 0.1, 0.2, 0.3];
    expect(frameAt(times, 0)).toBe(0);
    expect(frameAt(times, 0.15)).toBe(1);
    expect(frameAt(times, 0.2)).toBe(2);
    expect(frameAt(times, 9)).toBe(3);
  });
});
