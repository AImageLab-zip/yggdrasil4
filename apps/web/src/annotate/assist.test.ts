import type { ProcessorDescriptor, VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, test } from "vitest";
import {
  type AssistProcessor,
  answersFrames,
  fittingProcessors,
  frameOf,
  objectVoxels,
  planeAxes,
  proposalSelector,
  proposalVoxels,
  rasterStroke,
  sliceOf,
  voxelOf,
  writeRegion,
} from "./assist.ts";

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

/** The crop's rows, top to bottom, as strings of 0 and 1. */
function rows(raster: { min: readonly number[]; max: readonly number[]; mask: Uint8Array }) {
  const width = (raster.max[0] ?? 0) - (raster.min[0] ?? 0) + 1;
  const out: string[] = [];
  for (let at = 0; at < raster.mask.length; at += width) {
    out.push([...raster.mask.subarray(at, at + width)].join(""));
  }
  return out;
}

describe("strokes of volume results", () => {
  test("a scribble marks the pixels it passes over", () => {
    const raster = rasterStroke("scribble", [
      [2, 1],
      [5, 1],
      [5, 3],
    ]);
    expect(raster?.min).toEqual([2, 1]);
    expect(raster?.max).toEqual([5, 3]);
    expect(raster && rows(raster)).toEqual(["1111", "0001", "0001"]);
    expect(rasterStroke("scribble", [[4, 4]])?.mask).toEqual(new Uint8Array([1]));
    expect(rasterStroke("lasso", [])).toBeNull();
  });

  test("a lasso marks what it encloses, its outline included", () => {
    const raster = rasterStroke("lasso", [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ]);
    expect(raster && rows(raster)).toEqual(["11111", "11111", "11111", "11111", "11111"]);
    const triangle = rasterStroke("lasso", [
      [0, 0],
      [6, 0],
      [0, 6],
    ]);
    expect(triangle && rows(triangle)[3]).toBe("1111000");
  });
});

describe("the reader's copy of a 3D object", () => {
  const dimensions = [4, 3, 2];

  test("a region rewrites its voxels and nothing else", () => {
    const object = new Uint8Array(24).fill(1);
    // i 1..2, j 0..1, k 1: four voxels, i fastest.
    writeRegion(object, dimensions, [1, 0, 1], [2, 1, 1], new Uint8Array([0, 1, 0, 0]));
    expect([...objectVoxels(object)].length).toBe(24 - 3);
    expect(object[1 + 4 * (0 + 3 * 1)]).toBe(0);
    expect(object[2 + 4 * (0 + 3 * 1)]).toBe(1);
    expect(object[1 + 4 * (1 + 3 * 1)]).toBe(0);
    expect(() =>
      writeRegion(object, dimensions, [3, 0, 0], [4, 0, 0], new Uint8Array(2)),
    ).toThrow();
    expect(() =>
      writeRegion(object, dimensions, [0, 0, 0], [1, 0, 0], new Uint8Array(3)),
    ).toThrow();
  });

  test("a slice of it is a proposal's mask", () => {
    const object = new Uint8Array(24);
    object[2 + 4 * (1 + 3 * 1)] = 1; // voxel [2, 1, 1]
    const across = sliceOf(object, dimensions, 1, 1); // x = i, y = k
    expect([across.width, across.height]).toEqual([4, 2]);
    expect([...across.mask]).toEqual([0, 0, 0, 0, 0, 0, 1, 0]);
    expect([...sliceOf(object, dimensions, 2, 0).mask].some(Boolean)).toBe(false);
    expect([...objectVoxels(object)]).toEqual([2 + 4 * (1 + 3 * 1)]);
  });
});

describe("an object through a video (frame results)", () => {
  const processor = (id: string, result?: string): AssistProcessor =>
    ({
      processor: { id },
      descriptor: { interaction: { mode: "segment", ...(result && { result }) } },
    }) as unknown as AssistProcessor;

  test("frame results go to per-frame mask tasks only, other results never there", () => {
    const tracker = processor("tracker", "frames");
    const sam = processor("sam");
    const nn = processor("nn", "volume");
    expect(answersFrames(tracker.descriptor)).toBe(true);
    expect(answersFrames(nn.descriptor as ProcessorDescriptor)).toBe(false);
    const fit = fittingProcessors(
      new Map([
        ["frames", [tracker, sam]],
        ["organ", [tracker, nn]],
        ["video-only", [sam]],
      ]),
      (taskId) => taskId !== "organ",
    );
    expect(fit.get("frames")?.map((p) => p.processor.id)).toEqual(["tracker"]);
    expect(fit.get("organ")?.map((p) => p.processor.id)).toEqual(["nn"]);
    expect(fit.has("video-only")).toBe(false);
  });

  test("a frames answer's region lands on its frames, x fastest, and each frame shares the copy", () => {
    // 4 columns, 3 rows, 5 frames: the copy is x + W·(y + H·frame).
    const dimensions = [4, 3, 5] as const;
    const object = new Uint8Array(4 * 3 * 5);
    // Columns 1–2 of row 2 on frames 3 and 4.
    writeRegion(object, dimensions, [1, 2, 3], [2, 2, 4], new Uint8Array([1, 1, 0, 1]));
    const third = frameOf(object, 4, 3, 3);
    expect([...third]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0]);
    expect([...frameOf(object, 4, 3, 4)].filter(Boolean)).toHaveLength(1);
    expect(frameOf(object, 4, 3, 4)[2 + 4 * 2]).toBe(1);
    expect([...frameOf(object, 4, 3, 0)].some(Boolean)).toBe(false);
    // The frame's mask is a view of the copy: a reset (fill 0) clears it too.
    object.fill(0);
    expect([...third].some(Boolean)).toBe(false);
    // The frame on screen as a proposal's slice: across axis 2 at the frame.
    writeRegion(object, dimensions, [0, 0, 2], [0, 0, 2], new Uint8Array([1]));
    expect(sliceOf(object, dimensions, 2, 2).mask[0]).toBe(1);
  });
});
