import type { SignalPosition, SignalServices } from "@yggdrasil/plugin-api";
import { expect, it, vi } from "vitest";
import { annotatedFrame, PlayerPosition, timeAxisServices } from "./player.ts";

it("tells the annotated frame the player is on, at a task's annotation frame rate", () => {
  // Ten frames at 4 frames per second: at 1 FPS, frames 0, 4 and 8 are annotated.
  const times = Array.from({ length: 10 }, (_, frame) => frame / 4);
  const at = (frame: number) => ({ frame, time: times[frame] ?? 0, times });
  expect(annotatedFrame(at(4), 1)).toBe(4);
  expect(annotatedFrame(at(5), 1)).toBeNull();
  expect(annotatedFrame(at(5), undefined)).toBe(5);
  expect(annotatedFrame(null, 1)).toBeNull();
});

it("gives the panel one time axis: the video player, else the waveform viewer", () => {
  const player = new PlayerPosition();
  const times = Array.from({ length: 10 }, (_, frame) => frame / 4);
  let cursor: SignalPosition | null = { time: 12, duration: 60, channels: ["II"] };
  const signalSeek = vi.fn();
  const signal: SignalServices = {
    subscribe: () => () => undefined,
    position: () => cursor,
    seek: signalSeek,
  };
  const seekFrame = vi.fn();
  const axis = timeAxisServices(player, "s1", seekFrame, signal);
  const recording = axis.position();
  expect(recording).toEqual({ kind: "signal", time: 12, duration: 60, channels: ["II"] });
  // The same object while nothing changed.
  expect(axis.position()).toBe(recording);
  axis.seek({ time: 30 });
  expect(signalSeek).toHaveBeenLastCalledWith(30);

  player.set({ seriesId: "s1", assetId: "a1", frame: 3, time: 0.75, times, duration: 2.5 });
  expect(axis.position()).toEqual({
    kind: "video",
    time: 0.75,
    frame: 3,
    times,
    duration: 2.5,
  });
  expect(player.assetOn("s1")).toBe("a1");
  // A time on a video shows the frame shown then.
  axis.seek({ time: 1.3 });
  expect(seekFrame).toHaveBeenLastCalledWith(5);
  axis.seek({ frame: 7 });
  expect(seekFrame).toHaveBeenLastCalledWith(7);
  cursor = null;
  player.set(null);
  expect(axis.position()).toBeNull();
});
