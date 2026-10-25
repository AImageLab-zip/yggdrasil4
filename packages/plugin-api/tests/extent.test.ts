import { describe, expect, it } from "vitest";
import { positionDistances, rangeExtents, rangeOverlaps } from "../src/index.ts";

describe("range extents", () => {
  it("counts overlapping runs of a label once", () => {
    expect(
      rangeExtents(
        [
          { label: "a", start: 0, end: 4 },
          { label: "b", start: 1, end: 2 },
          { label: "a", start: 2, end: 6 },
        ],
        "s",
      ),
    ).toEqual([
      { label: "a", value: 6, unit: "s" },
      { label: "b", value: 1, unit: "s" },
    ]);
  });

  it("counts whole frames, both ends included", () => {
    expect(rangeExtents([{ label: "a", start: 3, end: 3 }], "frames", true)).toEqual([
      { label: "a", value: 1, unit: "frames" },
    ]);
  });
});

describe("range overlaps", () => {
  it("gives each label's coverage and what both readers cover", () => {
    const overlaps = rangeOverlaps(
      [
        { label: "a", start: 0, end: 10 },
        { label: "a", start: 20, end: 30 },
        { label: "b", start: 0, end: 5 },
      ],
      [
        { label: "a", start: 5, end: 25 },
        { label: "c", start: 0, end: 1 },
      ],
    );
    expect(overlaps).toEqual([
      { label: "a", a: 20, b: 20, both: 10 },
      { label: "b", a: 5, b: 0, both: 0 },
      { label: "c", a: 0, b: 1, both: 0 },
    ]);
  });

  it("is a temporal IoU of 1 for the same frames", () => {
    const run = [{ label: "a", start: 2, end: 9 }];
    const [overlap] = rangeOverlaps(run, run, true);
    expect(overlap).toEqual({ label: "a", a: 8, b: 8, both: 8 });
  });
});

describe("position distances", () => {
  it("averages each mark's distance to the other reader's nearest", () => {
    // a: 0 → 1, 10 → 9 (distances 1, 1); b: 1 → 0, 9 → 10, 30 → 10 (1, 1, 20): mean 24 / 5.
    const [found] = positionDistances(
      [
        { label: "r", at: 0 },
        { label: "r", at: 10 },
      ],
      [
        { label: "r", at: 30 },
        { label: "r", at: 1 },
        { label: "r", at: 9 },
      ],
      "s",
    );
    expect(found).toEqual({ label: "r", distance: 24 / 5, unit: "s", a: 2, b: 3 });
  });

  it("has no distance for a label only one reader marked", () => {
    expect(positionDistances([{ label: "r", at: 1 }], [], "frames")).toEqual([
      { label: "r", distance: null, unit: "frames", a: 1, b: 0 },
    ]);
  });
});
