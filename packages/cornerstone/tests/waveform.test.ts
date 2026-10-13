import { describe, expect, it } from "vitest";
import {
  columns,
  filtered,
  hitMark,
  lanes,
  millivoltsPer,
  NO_FILTERS,
  PX_PER_MM,
  pixelsPerUnit,
  secondsPerPixel,
  timeStep,
} from "../src/waveform.ts";

describe("waveform geometry", () => {
  it("maps paper speed and gain to pixels", () => {
    expect(1 / secondsPerPixel(25)).toBeCloseTo(25 * PX_PER_MM);
    const [lane] = lanes(2, 200).lanes;
    expect(lane).toEqual({ top: 0, height: 100, middle: 50 });
    if (!lane) return;
    expect(pixelsPerUnit("mV", 10, lane, undefined)).toBeCloseTo(10 * PX_PER_MM);
    expect(pixelsPerUnit("uV", 10, lane, undefined)).toBeCloseTo(0.01 * PX_PER_MM);
    expect(millivoltsPer("µV")).toBe(1e-3);
    // Other units fill most of the lane.
    expect(pixelsPerUnit("mmHg", 10, lane, [0, 100])).toBeCloseTo(0.8);
    expect(lanes(10, 100, 36).height).toBe(360);
  });

  it("takes each pixel column's extremes", () => {
    const values = Float32Array.from([0, 5, -2, 1, Number.NaN, Number.NaN, 3, 3]);
    const { min, max } = columns({ start: 0, rate: 4, values }, 0, 0.5, 4);
    expect([...min]).toEqual([0, -2, Number.NaN, 3]);
    expect([...max]).toEqual([5, 1, Number.NaN, 3]);
  });

  it("finds events, edges and bodies under the pointer", () => {
    const marks = [
      { start: 1, end: 2 },
      { start: 3, end: 3 },
      { start: 5, end: 6, channels: [1] },
    ];
    expect(hitMark(marks, 1.01, 0, 0.05)).toEqual({ index: 0, part: "start" });
    expect(hitMark(marks, 1.98, 0, 0.05)).toEqual({ index: 0, part: "end" });
    expect(hitMark(marks, 1.5, 0, 0.05)).toEqual({ index: 0, part: "body" });
    expect(hitMark(marks, 3.02, 0, 0.05)).toEqual({ index: 1, part: "start" });
    expect(hitMark(marks, 5.5, 0, 0.05)).toBeUndefined();
    expect(hitMark(marks, 5.5, 1, 0.05)).toEqual({ index: 2, part: "body" });
  });

  it("filters for display only", () => {
    const rate = 500;
    const values = Float32Array.from(
      { length: rate * 4 },
      (_, i) => 1 + Math.sin((2 * Math.PI * 50 * i) / rate),
    );
    const window = { start: 0, rate, values };
    expect(filtered(window, NO_FILTERS)).toBe(window);
    const notched = filtered(window, { highPass: 0.5, lowPass: 0, notch: 50 });
    const tail = notched.values.subarray(rate * 3);
    expect(Math.max(...tail.map(Math.abs))).toBeLessThan(0.1);
    expect(values[1]).not.toBe(notched.values[1]);
    expect(timeStep(secondsPerPixel(25))).toBe(1);
  });
});
