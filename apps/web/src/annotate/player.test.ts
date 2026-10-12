import { expect, it } from "vitest";
import { annotatedFrame } from "./player.ts";

it("tells the annotated frame the player is on, at a task's annotation frame rate", () => {
  // Ten frames at 4 frames per second: at 1 FPS, frames 0, 4 and 8 are annotated.
  const times = Array.from({ length: 10 }, (_, frame) => frame / 4);
  const at = (frame: number) => ({ frame, time: times[frame] ?? 0, times });
  expect(annotatedFrame(at(4), 1)).toBe(4);
  expect(annotatedFrame(at(5), 1)).toBeNull();
  expect(annotatedFrame(at(5), undefined)).toBe(5);
  expect(annotatedFrame(null, 1)).toBeNull();
});
