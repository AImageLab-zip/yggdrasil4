import type { VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { applyDiff, interpolateSlices, Labelmap, LabelmapEdit } from "../src/labelmaps.ts";

const geometry = (dimensions: [number, number, number], spacing: [number, number, number]) =>
  ({
    dimensions,
    spacing,
    origin: [0, 0, 0],
    direction: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  }) satisfies VolumeGeometry;

const index = ([i, j, k]: number[], [I, J]: readonly number[]) =>
  (i ?? 0) + (I ?? 0) * ((j ?? 0) + (J ?? 0) * (k ?? 0));

/** Paints a disc of radius `r` (mm) centred on (cx, cy) mm on slice k. */
function disc(map: Labelmap, k: number, cx: number, cy: number, r: number, value: number) {
  const [I, J] = map.geometry.dimensions;
  const [sx, sy] = map.geometry.spacing;
  for (let j = 0; j < J; j++) {
    for (let i = 0; i < I; i++) {
      if ((i * sx - cx) ** 2 + (j * sy - cy) ** 2 <= r * r)
        map.voxels[index([i, j, k], [I, J])] = value;
    }
  }
}

function area(map: Labelmap, k: number, value: number) {
  const [I, J] = map.geometry.dimensions;
  const [sx, sy] = map.geometry.spacing;
  let count = 0;
  for (let j = 0; j < J; j++) {
    for (let i = 0; i < I; i++) if (map.voxels[index([i, j, k], [I, J])] === value) count++;
  }
  return count * sx * sy;
}

describe("Labelmap", () => {
  it("picks its voxel type from the values it holds", () => {
    expect(Labelmap.empty(geometry([2, 2, 2], [1, 1, 1])).voxels).toBeInstanceOf(Uint8Array);
    expect(Labelmap.empty(geometry([2, 2, 2], [1, 1, 1]), 300).voxels).toBeInstanceOf(Uint16Array);
    expect(() => new Labelmap(geometry([2, 2, 2], [1, 1, 1]), new Uint8Array(7))).toThrow();
  });

  it("records edits as diffs that undo and redo", () => {
    const map = Labelmap.empty(geometry([4, 4, 1], [1, 1, 1]));
    map.voxels[0] = 2;
    let calls = 0;
    map.subscribe(() => calls++);
    const edit = new LabelmapEdit(map);
    expect(edit.set(0, 1)).toBe(true);
    edit.set(5, 1);
    edit.set(5, 3);
    edit.set(6, 1);
    edit.set(6, 0);
    const diff = edit.finish();
    expect(diff && [...diff.indices]).toEqual([0, 5]);
    expect(diff && [...diff.before]).toEqual([2, 0]);
    expect(diff && [...diff.after]).toEqual([1, 3]);
    if (!diff) throw new Error("no diff");
    applyDiff(map, diff, "before");
    expect([map.voxels[0], map.voxels[5]]).toEqual([2, 0]);
    applyDiff(map, diff, "after");
    expect([map.voxels[0], map.voxels[5]]).toEqual([1, 3]);
    expect(calls).toBe(2);
    expect(map.values()).toEqual([1, 3]);
    expect([...map.mapped(new Map([[3, 7]])).values()]).toEqual([7]);
    expect(new LabelmapEdit(map).finish()).toBeNull();
  });
});

describe("interpolateSlices", () => {
  it("blends the outlines of two slices into the slices between them", () => {
    const map = Labelmap.empty(geometry([64, 64, 11], [0.5, 0.5, 2]));
    disc(map, 0, 16, 16, 5, 1);
    disc(map, 10, 16, 16, 10, 1);
    const diff = interpolateSlices(map, 1, 2);
    expect(diff).not.toBeNull();
    // Halfway, a disc of radius 7.5 mm.
    expect(area(map, 5, 1) / (Math.PI * 7.5 ** 2)).toBeCloseTo(1, 1);
    for (let k = 1; k < 10; k++) {
      expect(area(map, k, 1)).toBeGreaterThan(area(map, k - 1, 1) - 1e-9);
    }
    if (!diff) throw new Error("no diff");
    applyDiff(map, diff, "before");
    expect(area(map, 5, 1)).toBe(0);
  });

  it("follows the axis it is given and leaves other labels alone", () => {
    const map = Labelmap.empty(geometry([9, 9, 9], [1, 1, 1]));
    const [I, J] = map.geometry.dimensions;
    // Slices i = 0 and i = 8 each hold a 3×3 square of label 2 in the middle.
    for (const i of [0, 8]) {
      for (let j = 3; j <= 5; j++)
        for (let k = 3; k <= 5; k++) map.voxels[index([i, j, k], [I, J])] = 2;
    }
    map.voxels[index([4, 4, 4], [I, J])] = 1;
    interpolateSlices(map, 2, 0);
    expect(map.voxels[index([4, 3, 3], [I, J])]).toBe(2);
    expect(map.voxels[index([4, 4, 4], [I, J])]).toBe(1);
    expect(map.voxels[index([4, 1, 1], [I, J])]).toBe(0);
    expect(interpolateSlices(map, 3, 0)).toBeNull();
  });
});
