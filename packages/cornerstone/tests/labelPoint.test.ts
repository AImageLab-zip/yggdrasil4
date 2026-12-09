import { describe, expect, it } from "vitest";
import { labelPoint } from "../src/shapes.ts";

describe("labelPoint", () => {
  it("is a square's centre, closed or open", () => {
    const square = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ] as const;
    expect(labelPoint(square)).toEqual([5, 5]);
    expect(labelPoint([...square, [0, 0]])).toEqual([5, 5]);
  });

  it("is the area-weighted centroid, not the mean of the vertices", () => {
    // An L whose vertices crowd one corner: the mean would sit elsewhere.
    const ell = [
      [0, 0],
      [4, 0],
      [4, 1],
      [1, 1],
      [1, 4],
      [0, 4],
    ] as const;
    const [x, y] = labelPoint(ell);
    // Two rectangles: 4×1 at (2, 0.5) and 1×3 at (0.5, 2.5), areas 4 and 3.
    expect(x).toBeCloseTo((4 * 2 + 3 * 0.5) / 7, 9);
    expect(y).toBeCloseTo((4 * 0.5 + 3 * 2.5) / 7, 9);
  });

  it("does not depend on the winding", () => {
    const triangle = [
      [0, 0],
      [6, 0],
      [0, 6],
    ] as const;
    const [x, y] = labelPoint([...triangle].reverse());
    expect(x).toBeCloseTo(2, 9);
    expect(y).toBeCloseTo(2, 9);
  });

  it("falls back to the bounding box's centre on a ring crossing itself", () => {
    const bowtie = [
      [0, 0],
      [10, 10],
      [10, 0],
      [0, 10],
    ] as const;
    expect(labelPoint(bowtie)).toEqual([5, 5]);
  });

  it("falls back to the bounding box's centre on degenerate rings", () => {
    expect(labelPoint([[2, 3]])).toEqual([2, 3]);
    expect(
      labelPoint([
        [0, 0],
        [4, 2],
      ]),
    ).toEqual([2, 1]);
    // Collinear: no area.
    expect(
      labelPoint([
        [0, 0],
        [2, 2],
        [4, 4],
      ]),
    ).toEqual([2, 2]);
    expect(labelPoint([])).toEqual([0, 0]);
  });
});
