import type { VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, test } from "vitest";
import { planeAxes, proposalSelector, proposalVoxels, voxelOf } from "./assist.ts";

const geometry: VolumeGeometry = {
  dimensions: [4, 3, 2],
  spacing: [1, 2, 3],
  origin: [10, 20, 30],
  direction: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
};

describe("AI assist proposals on the series' geometry", () => {
  test("a slice's x and y are the other two index axes in order", () => {
    expect(planeAxes(0)).toEqual([1, 2]);
    expect(planeAxes(1)).toEqual([0, 2]);
    expect(planeAxes(2)).toEqual([0, 1]);
    expect(voxelOf(2, 1, 3, 2)).toEqual([3, 2, 1]);
    expect(voxelOf(0, 3, 1, 0)).toEqual([3, 1, 0]);
    expect(voxelOf(1, 2, 0, 1)).toEqual([0, 2, 1]);
  });

  test("a mask of slice k = 1 paints those voxels", () => {
    const mask = new Uint8Array(12);
    mask[1 + 4 * 2] = 1;
    mask[0] = 1;
    const proposal = { id: 1, axis: 2 as const, slice: 1, width: 4, height: 3, mask };
    // i + I·(j + J·k)
    expect(proposalVoxels(proposal, geometry)).toEqual([0 + 4 * (0 + 3), 1 + 4 * (2 + 3)]);
  });

  test("its outline is a closed polygon in patient space on the slice", () => {
    const mask = new Uint8Array(12);
    mask[1 + 4 * 1] = 1;
    mask[2 + 4 * 1] = 1;
    const proposal = { id: 1, axis: 2 as const, slice: 1, width: 4, height: 3, mask };
    const selector = proposalSelector(proposal, geometry) as unknown as {
      space: string;
      geometry: { type: string; coordinates: number[][][] };
    };
    expect(selector.space).toBe("patient-LPS");
    const [ring = []] = selector.geometry.coordinates;
    expect(ring).toHaveLength(5);
    expect(ring[0]).toEqual(ring[4]);
    // Corners of pixels (1..2, 1) at k = 1: x from 0.5 to 2.5, y from 0.5 to 1.5.
    expect(new Set(ring.map((p) => p.join()))).toEqual(
      new Set(["10.5,21,33", "12.5,21,33", "12.5,23,33", "10.5,23,33"]),
    );
    expect(proposalSelector({ ...proposal, mask: new Uint8Array(12) }, geometry)).toBeNull();
  });
});
