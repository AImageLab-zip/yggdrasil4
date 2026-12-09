import { describe, expect, it } from "vitest";
import {
  forward,
  nearestOnRing,
  pathLength,
  pointAt,
  REDRAW_TOLERANCE,
  replaceStretch,
  simplify,
} from "../src/redraw.ts";

type P = [number, number];
/** A 10 × 10 square, clockwise on screen from its top-left corner. */
const square: P[] = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
];

describe("nearestOnRing", () => {
  it("finds the nearest point of the closed ring, its edge and how far it is", () => {
    expect(nearestOnRing(square, [4, -2])).toMatchObject({
      k: 0,
      t: 0.4,
      point: [4, 0],
      distance: 2,
    });
    // The closing edge, from the last vertex back to the first.
    expect(nearestOnRing(square, [-1, 5])).toMatchObject({
      k: 3,
      t: 0.5,
      point: [0, 5],
      distance: 1,
    });
    expect(nearestOnRing([], [0, 0])).toBeUndefined();
  });
});

describe("forward", () => {
  it("walks the vertices from one spot to another along the ring", () => {
    expect(forward(square, { k: 0, t: 0.5 }, { k: 2, t: 0.5 })).toEqual([
      [10, 0],
      [10, 10],
    ]);
    expect(forward(square, { k: 2, t: 0.5 }, { k: 0, t: 0.5 })).toEqual([
      [0, 10],
      [0, 0],
    ]);
    // On the same edge: nothing ahead, or once round when behind.
    expect(forward(square, { k: 1, t: 0.2 }, { k: 1, t: 0.8 })).toEqual([]);
    expect(forward(square, { k: 1, t: 0.8 }, { k: 1, t: 0.2 })).toHaveLength(4);
  });
});

describe("simplify", () => {
  it("keeps the ends and the points farther than the tolerance (Douglas-Peucker)", () => {
    const zigzag: P[] = Array.from({ length: 21 }, (_, i) => [i, i % 2 === 0 ? 0 : 0.3]);
    expect(simplify(zigzag, REDRAW_TOLERANCE)).toEqual([
      [0, 0],
      [20, 0],
    ]);
    const corner: P[] = [
      [0, 0],
      [5, 0.2],
      [10, 0],
      [10, 5],
      [10.1, 10],
    ];
    expect(simplify(corner, REDRAW_TOLERANCE)).toEqual([
      [0, 0],
      [10, 0],
      [10.1, 10],
    ]);
    expect(simplify(corner, 0.01)).toHaveLength(5);
  });

  it("handles strokes of thousands of points", () => {
    const long: P[] = Array.from({ length: 20000 }, (_, i) => [i / 10, Math.sin(i / 300) * 50]);
    const kept = simplify(long, REDRAW_TOLERANCE);
    expect(kept.length).toBeGreaterThan(10);
    expect(kept.length).toBeLessThan(200);
  });
});

describe("replaceStretch", () => {
  it("replaces the shorter stretch between the stroke's ends, keeping the ring's direction", () => {
    // From the top edge's middle to the right edge's middle, bulging out: the top-right corner goes.
    const a = { k: 0, t: 0.5 };
    const b = { k: 1, t: 0.5 };
    expect(replaceStretch(square, a, b, [[12, -2] as P])).toEqual([
      [5, 0],
      [12, -2],
      [10, 5],
      [10, 10],
      [0, 10],
      [0, 0],
    ]);
    // Drawn the other way round (right to top): the same stretch goes, the stroke reversed.
    expect(replaceStretch(square, b, a, [[12, -2] as P])).toEqual([
      [5, 0],
      [12, -2],
      [10, 5],
      [10, 10],
      [0, 10],
      [0, 0],
    ]);
  });

  it("measures the stretches along the outline, not their vertex counts", () => {
    // Many vertices on the left edge: from (2, 0) to (2, 10) the right-hand way is longer.
    const ring: P[] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 8],
      [0, 6],
      [0, 4],
      [0, 2],
    ];
    const a = nearestOnRing(ring, [2, 0]);
    const b = nearestOnRing(ring, [2, 10]);
    if (!a || !b) throw new Error("no spot");
    const result = replaceStretch(ring, a, b, [[2, 5] as P]);
    expect(result).toEqual([
      [2, 10],
      [2, 5],
      [2, 0],
      [10, 0],
      [10, 10],
    ]);
    expect(pathLength([...result, result[0] as P])).toBeCloseTo(36, 9);
  });

  it("drops a repeated vertex where a stroke ends on one", () => {
    const result = replaceStretch(square, { k: 0, t: 0 }, { k: 1, t: 0 }, [[5, -1] as P]);
    expect(result).toEqual([
      [0, 0],
      [5, -1],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    expect(pointAt(square, { k: 3, t: 0.5 })).toEqual([0, 5]);
  });
});
