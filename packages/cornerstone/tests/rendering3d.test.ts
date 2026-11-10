import type { VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { greyRamp, MIN_SURFACE, rgbOf, SCAN_OPACITY, surfaceOpacity } from "../src/rendering3d.ts";
import { labelSurfaces } from "../src/surfaces.ts";

describe("greyRamp", () => {
  it("maps the window from black to white, clear below its centre", () => {
    const ramp = greyRamp({ lower: -1000, upper: 3000 });
    expect(ramp.grey).toEqual([
      [-1000, 0],
      [3000, 1],
    ]);
    expect(ramp.opacity).toEqual([
      [-1000, 0],
      [1000, 0],
      [3000, SCAN_OPACITY],
    ]);
  });

  it("keeps an empty or broken window drawable", () => {
    expect(greyRamp({ lower: 5, upper: 5 }).grey).toEqual([
      [5, 0],
      [6, 1],
    ]);
    expect(greyRamp({ lower: Number.NaN, upper: Number.NaN }).grey).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });
});

describe("surfaceOpacity", () => {
  it("hides with the layer or the label, else is at least faintly visible", () => {
    expect(surfaceOpacity(0)).toBe(0);
    expect(surfaceOpacity(0.5, 0)).toBe(0);
    expect(surfaceOpacity(0.5)).toBe(1);
    expect(surfaceOpacity(0.05)).toBe(MIN_SURFACE);
    expect(surfaceOpacity(0.5, 1, false)).toBe(1);
    expect(surfaceOpacity(0.3, 1, false)).toBeCloseTo((0.3 * 0.9) / 0.35);
  });

  it("reads colours as fractions", () => {
    expect(rgbOf("#ff8000")).toEqual([1, 128 / 255, 0]);
    expect(rgbOf("nope")).toEqual([0.6, 0.6, 0.6]);
  });
});

const identity: VolumeGeometry["direction"] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

function mask(
  dimensions: [number, number, number],
  fill: (i: number, j: number, k: number) => number,
) {
  const [I, J, K] = dimensions;
  const voxels = new Uint8Array(I * J * K);
  for (let k = 0; k < K; k++) {
    for (let j = 0; j < J; j++)
      for (let i = 0; i < I; i++) voxels[i + I * (j + J * k)] = fill(i, j, k);
  }
  return voxels;
}

/** Every vertex's normal points away from `centre`, and every vertex lies within `[lo, hi]`. */
function expectClosedAround(
  surface: { points: Float32Array; normals: Float32Array; triangles: Uint32Array },
  centre: number[],
  lo: number[],
  hi: number[],
) {
  expect(surface.triangles.length).toBeGreaterThan(0);
  expect(surface.triangles.length % 3).toBe(0);
  const vertices = surface.points.length / 3;
  for (const index of surface.triangles) expect(index).toBeLessThan(vertices);
  for (let v = 0; v < surface.points.length; v += 3) {
    const out = [0, 1, 2].map((a) => (surface.points[v + a] ?? 0) - (centre[a] ?? 0));
    const dot = out.reduce((sum, value, a) => sum + value * (surface.normals[v + a] ?? 0), 0);
    expect(dot).toBeGreaterThan(0);
    for (let a = 0; a < 3; a++) {
      expect(surface.points[v + a]).toBeGreaterThanOrEqual((lo[a] ?? 0) - 1e-3);
      expect(surface.points[v + a]).toBeLessThanOrEqual((hi[a] ?? 0) + 1e-3);
    }
  }
}

describe("labelSurfaces", () => {
  it("closes a cube of one label around its voxels, in world coordinates", () => {
    // Voxels 2–4 along each axis, 2 mm apart, from origin (10, 20, 30).
    const geometry: VolumeGeometry = {
      dimensions: [8, 8, 8],
      spacing: [2, 2, 2],
      origin: [10, 20, 30],
      direction: identity,
    };
    const voxels = mask([8, 8, 8], (i, j, k) =>
      i >= 2 && i <= 4 && j >= 2 && j <= 4 && k >= 2 && k <= 4 ? 3 : 0,
    );
    const [surface] = labelSurfaces(voxels, geometry, [3]);
    if (!surface) throw new Error("no surface");
    expect(surface.value).toBe(3);
    expect(surface.step).toBe(1);
    // The surface runs half a voxel outside the outer voxels' centres at most.
    expectClosedAround(surface, [16, 26, 36], [13, 23, 33], [19, 29, 39]);
  });

  it("keeps normals outward on a left-handed geometry and skips absent labels", () => {
    const geometry: VolumeGeometry = {
      dimensions: [6, 6, 6],
      spacing: [1, 1, 3],
      origin: [0, 0, 0],
      direction: [
        [-1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    };
    const voxels = mask([6, 6, 6], (i, j, k) => (i === 2 && j === 2 && k === 2 ? 1 : 0));
    const surfaces = labelSurfaces(voxels, geometry, [1, 2]);
    expect(surfaces.map(({ value }) => value)).toEqual([1]);
    const [single] = surfaces;
    if (!single) throw new Error("no surface");
    // One voxel at index (2, 2, 2): x = −2, y = 2, z = 6.
    expectClosedAround(single, [-2, 2, 6], [-3, 1, 4.5], [-1, 3, 7.5]);
  });

  it("builds big labels on coarser blocks without losing thin ones", () => {
    const geometry: VolumeGeometry = {
      dimensions: [40, 40, 40],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: identity,
    };
    // A big block of label 1 and a one-voxel line of label 2.
    const voxels = mask([40, 40, 40], (i, j, k) =>
      i >= 1 && i < 39 && j >= 1 && j < 39 && k >= 1 && k < 20
        ? 1
        : i === 20 && j === 20 && k > 25
          ? 2
          : 0,
    );
    const surfaces = labelSurfaces(voxels, geometry, [1, 2], { label: 1000, total: 1_000_000 });
    const [block, line] = surfaces;
    expect(block?.step).toBeGreaterThan(1);
    expect(line?.value).toBe(2);
    expect(line?.triangles.length).toBeGreaterThan(0);
  });
});
