import { describe, expect, it } from "vitest";
import { edgeCostOfRequest } from "../src/edgeSource.ts";
import {
  edgeCost,
  liveWire,
  lumaOf,
  MAX_WIRE_PIXELS,
  type Pixel,
  Wire,
  wireOptions,
} from "../src/livewire.ts";

/** A 40 × 30 grey image, dark left of column 20 and bright from it on. */
const width = 40;
const height = 30;
const step = Uint8Array.from({ length: width * height }, (_, i) => (i % width < 20 ? 30 : 200));
const map = edgeCost(step, width, height);
const costAt = (x: number, y: number) => map.cost[y * width + x] ?? -1;

describe("lumaOf", () => {
  it("reads a colour image's own RGB values, whatever its window", () => {
    const rgb = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
    expect([...lumaOf(rgb, 2, 2)]).toEqual([76, 149, 29, 255]);
    // RGBA too.
    const rgba = Uint8Array.from([255, 0, 0, 255, 0, 0, 0, 255]);
    expect([...lumaOf(rgba, 2, 1)]).toEqual([76, 0]);
  });

  it("shows a grey image through its window, in modality values", () => {
    const ct = Int16Array.from([-1000, 0, 40, 80, 2000, 1040]);
    // Window 0 to 80 HU.
    expect([...lumaOf(ct, 6, 1, { lower: 0, upper: 80, slope: 1, intercept: 0 })]).toEqual([
      0, 0, 127, 255, 255, 255,
    ]);
    // Slope and intercept apply first.
    expect([
      ...lumaOf(Uint16Array.from([1024, 1064]), 2, 1, {
        lower: 0,
        upper: 80,
        slope: 1,
        intercept: -1024,
      }),
    ]).toEqual([0, 127]);
    // No window: the image's range.
    expect([...lumaOf(Uint16Array.from([10, 20, 30]), 3, 1)]).toEqual([0, 127, 255]);
  });
});

describe("edgeCost", () => {
  it("is low on the image's edge and high elsewhere", () => {
    expect(costAt(19, 15)).toBe(0);
    expect(costAt(20, 15)).toBe(0);
    expect(costAt(5, 15)).toBe(255);
    expect(costAt(35, 15)).toBe(255);
    // The border costs the most.
    expect(costAt(0, 0)).toBe(255);
  });

  it("is what the worker computes from a request", () => {
    expect(edgeCostOfRequest({ data: step, width, height }).cost).toEqual(map.cost);
  });
});

describe("liveWire", () => {
  it("follows the edge between two points near it, not the straight line", () => {
    const path = liveWire(map, [16, 2], [16, 27], 8);
    expect(path?.[0]).toEqual([16, 2]);
    expect(path?.[path.length - 1]).toEqual([16, 27]);
    // Most of the way on the edge's two columns.
    const onEdge = (path ?? []).filter(([x]) => x === 19 || x === 20).length;
    expect(onEdge).toBeGreaterThan(18);
    // Every step to one of the 8 neighbours.
    const steps = path ?? [];
    for (let i = 1; i < steps.length; i++) {
      const [ax, ay] = steps[i - 1] as Pixel;
      const [bx, by] = steps[i] as Pixel;
      expect(Math.max(Math.abs(ax - bx), Math.abs(ay - by))).toBe(1);
    }
  });

  it("stays in the image, and refuses a search box too large", () => {
    const path = liveWire(map, [-5, -5], [100, 3], 4);
    expect(path?.[0]).toEqual([0, 0]);
    expect(path?.[path.length - 1]).toEqual([39, 3]);
    const side = Math.ceil(Math.sqrt(MAX_WIRE_PIXELS)) + 10;
    const big = { width: side, height: side, cost: new Uint8Array(side * side) };
    expect(liveWire(big, [0, 0], [side - 1, side - 1], 0)).toBeNull();
  });
});

describe("Wire", () => {
  it("drops anchors as the path grows, and goes straight on a jump", () => {
    const options = { margin: 6, anchorAfter: 10, keep: 6 };
    const wire = new Wire(map, [19, 0], options);
    expect(wire.extend([19, 5])).toHaveLength(6);
    expect(wire.anchors).toEqual([[19, 0]]);
    const path = wire.extend([19, 20]);
    expect(wire.anchors).toHaveLength(2);
    expect(path[path.length - 1]).toEqual([19, 20]);
    expect(path).toHaveLength(21);
    // A jump beyond what one search covers.
    const side = Math.ceil(Math.sqrt(MAX_WIRE_PIXELS)) + 10;
    const big = { width: side, height: side, cost: new Uint8Array(side * side) };
    const far = new Wire(big, [0, 0], options);
    expect(far.extend([side - 1, side - 1]).at(-1)).toEqual([side - 1, side - 1]);
    expect(far.anchors).toHaveLength(2);
  });

  it("searches about the same screen distance at any zoom, within bounds", () => {
    expect(wireOptions(1)).toEqual({ margin: 28, anchorAfter: 70, keep: 45 });
    expect(wireOptions(0.25)).toEqual({ margin: 64, anchorAfter: 280, keep: 180 });
    expect(wireOptions(8)).toEqual({ margin: 4, anchorAfter: 16, keep: 10 });
    expect(wireOptions(0)).toEqual(wireOptions(1));
  });
});
