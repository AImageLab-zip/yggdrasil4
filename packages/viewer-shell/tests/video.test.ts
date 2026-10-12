import { describe, expect, it } from "vitest";
import { annotationFrames, timecode } from "../src/video.ts";

describe("annotation frames", () => {
  const times = Array.from({ length: 30 }, (_, i) => Math.round(i * 0.1 * 1e6) / 1e6);

  it("takes the first frame at or after each step", () => {
    expect(annotationFrames(times, 1)).toEqual([0, 10, 20]);
    expect(annotationFrames(times, 4)).toEqual([0, 3, 5, 8, 10, 13, 15, 18, 20, 23, 25, 28]);
    expect(annotationFrames(times)).toHaveLength(30);
    // Faster than the video: every frame, once.
    expect(annotationFrames(times, 25)).toEqual(times.map((_, i) => i));
  });

  it("follows irregular times", () => {
    expect(annotationFrames([0, 0.4, 0.95, 1.3, 2.2], 1)).toEqual([0, 3, 4]);
  });
});

it("writes times as timecodes", () => {
  expect(timecode(0)).toBe("0:00.000");
  expect(timecode(61.2)).toBe("1:01.200");
  expect(timecode(3725.0049)).toBe("1:02:05.005");
});
