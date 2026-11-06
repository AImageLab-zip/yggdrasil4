import type { VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, it, vi } from "vitest";
import { maskSlice, sliceCounts, type ViewSlice, ViewSlices } from "../src/slices.ts";

const geometry: VolumeGeometry = {
  dimensions: [4, 3, 5],
  spacing: [1, 2, 2.5],
  origin: [10, 20, 30],
  direction: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
};

const plane = (origin: [number, number, number], normal: [number, number, number]) => ({
  origin,
  normal,
  half: 0.5,
  patient: true,
});

describe("the slice of a mask a view shows", () => {
  it("takes the index axis nearest the plane's normal and the slice through its origin", () => {
    expect(maskSlice(geometry, plane([11, 21, 30 + 2 * 2.5], [0, 0, 1]))).toEqual({
      axis: 2,
      index: 2,
    });
    expect(maskSlice(geometry, plane([10, 20 + 2 * 2, 31], [0, -1, 0]))).toEqual({
      axis: 1,
      index: 2,
    });
    // An oblique plane: the nearest axis.
    expect(maskSlice(geometry, plane([13, 20, 30], [0.9, 0.1, 0.3]))).toEqual({
      axis: 0,
      index: 3,
    });
    // Outside the volume.
    expect(maskSlice(geometry, plane([10, 20, 28], [0, 0, 1]))).toBeNull();
    expect(maskSlice(geometry, plane([10, 20, 30 + 5 * 2.5], [0, 0, 1]))).toBeNull();
  });

  it("counts each value on one slice, along every axis", () => {
    const [I, J, K] = geometry.dimensions;
    const voxels = new Uint8Array(I * J * K);
    const at = (i: number, j: number, k: number) => i + I * (j + J * k);
    voxels[at(0, 0, 1)] = 1;
    voxels[at(3, 2, 1)] = 1;
    voxels[at(1, 1, 1)] = 2;
    voxels[at(1, 1, 4)] = 2;
    expect(sliceCounts(geometry.dimensions, voxels, 2, 1)).toEqual(
      new Map([
        [1, 2],
        [2, 1],
      ]),
    );
    expect(sliceCounts(geometry.dimensions, voxels, 2, 0)).toEqual(new Map());
    expect(sliceCounts(geometry.dimensions, voxels, 1, 1)).toEqual(new Map([[2, 2]]));
    expect(sliceCounts(geometry.dimensions, voxels, 0, 3)).toEqual(new Map([[1, 1]]));
  });
});

describe("the current view", () => {
  const report = (view: string, shapes: string[] = []): ViewSlice => ({
    seriesId: "s",
    view,
    sliced: true,
    shapes,
  });

  it("is the first to report, then the one claimed; reports reach listeners once per frame", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame"] });
    const slices = new ViewSlices();
    const listener = vi.fn();
    slices.subscribe(listener);
    const [axial, sagittal] = [{}, {}];
    slices.report(axial, report("axial", ["a"]));
    slices.report(sagittal, report("sagittal", ["b"]));
    slices.report(axial, report("axial", ["a", "c"]));
    expect(slices.getSnapshot()).toBeNull();
    vi.advanceTimersToNextFrame();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(slices.getSnapshot()).toMatchObject({ view: "axial", shapes: ["a", "c"] });
    // The same again: nobody is told.
    slices.report(axial, report("axial", ["a", "c"]));
    vi.advanceTimersToNextFrame();
    expect(listener).toHaveBeenCalledTimes(1);
    // The reader scrolls the sagittal view.
    slices.claim(sagittal);
    vi.advanceTimersToNextFrame();
    expect(slices.getSnapshot()).toMatchObject({ view: "sagittal", shapes: ["b"] });
    // It goes: the axial one is current again.
    slices.leave(sagittal);
    vi.advanceTimersToNextFrame();
    expect(slices.getSnapshot()?.view).toBe("axial");
    slices.leave(axial);
    vi.advanceTimersToNextFrame();
    expect(slices.getSnapshot()).toBeNull();
    vi.useRealTimers();
  });
});
