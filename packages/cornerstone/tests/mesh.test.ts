import { describe, expect, it } from "vitest";
import {
  difference,
  dot,
  dragOrbit,
  fitCamera,
  length,
  nearestCorner,
  orbit,
  paint,
  pan,
  pick,
  project,
  rayAt,
  rightOf,
  sortedIndices,
  union,
  type Vec3,
  vertexNormals,
  verticesNear,
  zoom,
} from "../src/mesh.ts";

/** A cube from −1 to 1: eight corners, twelve triangles facing out. */
const CUBE_POSITIONS = new Float32Array([
  -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
]);
const CUBE_FACES = new Uint32Array([
  4, 5, 6, 4, 6, 7, 1, 0, 3, 1, 3, 2, 0, 4, 7, 0, 7, 3, 5, 1, 2, 5, 2, 6, 3, 7, 6, 3, 6, 2, 0, 1, 5,
  0, 5, 4,
]);
const SIZE = { width: 400, height: 300 };

const close = (a: readonly number[], b: readonly number[], digits = 6) => {
  for (const [i, value] of a.entries()) expect(value).toBeCloseTo(b[i] as number, digits);
};

describe("the camera", () => {
  it("fits the mesh, looking at its front from +z with y up", () => {
    const camera = fitCamera([-1, -1, -1], [1, 1, 1]);
    expect(camera.target).toEqual([0, 0, 0]);
    expect(camera.direction).toEqual([0, 0, -1]);
    expect(camera.up).toEqual([0, 1, 0]);
    close(rightOf(camera), [1, 0, 0]);
    // The whole diagonal fits in the view's height.
    expect(camera.scale * 2).toBeGreaterThan(length([2, 2, 2]));
  });

  it("projects model points and casts rays through the same screen points", () => {
    const camera = orbit(fitCamera([-1, -1, -1], [1, 1, 1]), 0.4, -0.3);
    const p: Vec3 = [0.3, -0.5, 0.8];
    const at = project(camera, SIZE, p);
    const ray = rayAt(camera, SIZE, at, 10);
    // The point lies on the ray.
    const offset: Vec3 = [p[0] - ray.origin[0], p[1] - ray.origin[1], p[2] - ray.origin[2]];
    const along = dot(offset, ray.direction);
    close(
      [
        ray.origin[0] + ray.direction[0] * along,
        ray.origin[1] + ray.direction[1] * along,
        ray.origin[2] + ray.direction[2] * along,
      ],
      p,
    );
    expect(project(camera, SIZE, camera.target)).toEqual([200, 150]);
  });

  it("turns: dragging right brings the right side's front forward, the frame stays orthonormal", () => {
    const camera = fitCamera([-1, -1, -1], [1, 1, 1]);
    const turned = dragOrbit(camera, 60, 0, SIZE);
    // The front's centre moves right on screen.
    expect(project(turned, SIZE, [0, 0, 1])[0]).toBeGreaterThan(200);
    const tipped = dragOrbit(camera, 0, 60, SIZE);
    expect(project(tipped, SIZE, [0, 0, 1])[1]).toBeGreaterThan(150);
    let spun = camera;
    for (let i = 0; i < 100; i++) spun = orbit(spun, 0.37, 0.21);
    expect(length(spun.direction)).toBeCloseTo(1, 9);
    expect(length(spun.up)).toBeCloseTo(1, 9);
    expect(dot(spun.direction, spun.up)).toBeCloseTo(0, 9);
  });

  it("pans with the pointer and zooms about it", () => {
    const camera = fitCamera([-1, -1, -1], [1, 1, 1]);
    const moved = pan(camera, 40, -20, SIZE);
    const [x, y] = project(moved, SIZE, [0, 0, 0]);
    expect(x).toBeCloseTo(240, 6);
    expect(y).toBeCloseTo(130, 6);
    const at: [number, number] = [300, 100];
    const under = rayAt(camera, SIZE, at, 0).origin;
    const zoomed = zoom(camera, 2, SIZE, at);
    expect(zoomed.scale).toBeCloseTo(camera.scale / 2, 9);
    close(project(zoomed, SIZE, under), at);
    expect(zoom(camera, 1000, SIZE, undefined, [0.5, 5]).scale).toBe(0.5);
  });
});

describe("picking", () => {
  it("finds the nearest triangle under a screen point, front or back", () => {
    const camera = fitCamera([-1, -1, -1], [1, 1, 1]);
    const hit = pick(CUBE_POSITIONS, CUBE_FACES, rayAt(camera, SIZE, [210, 140], 10));
    expect(hit).not.toBeNull();
    // The front face (z = 1): triangles 0 and 1.
    expect([0, 1]).toContain(hit?.face);
    expect(hit?.point[2]).toBeCloseTo(1, 6);
    // Looking from behind, the back face (z = −1).
    const behind = orbit(camera, Math.PI, 0);
    const back = pick(CUBE_POSITIONS, CUBE_FACES, rayAt(behind, SIZE, [200, 150], 10));
    expect(back?.point[2]).toBeCloseTo(-1, 6);
    // Off the cube: nothing.
    expect(pick(CUBE_POSITIONS, CUBE_FACES, rayAt(camera, SIZE, [5, 5], 10))).toBeNull();
  });

  it("names the corner nearest a hit and the vertices a brush covers", () => {
    expect(nearestCorner(CUBE_POSITIONS, CUBE_FACES, 0, [0.9, -0.8, 1])).toBe(5);
    expect(verticesNear(CUBE_POSITIONS, [1, 1, 1], 0.1)).toEqual([6]);
    expect(verticesNear(CUBE_POSITIONS, [1, 1, 0], 1.01)).toEqual([2, 6]);
  });
});

describe("vertex data", () => {
  it("averages triangle normals at each vertex", () => {
    const normals = vertexNormals(CUBE_POSITIONS, CUBE_FACES);
    // Corner 6 (1, 1, 1) points out along the diagonal.
    const n = [normals[18], normals[19], normals[20]] as number[];
    for (const value of n) expect(value).toBeGreaterThan(0.2);
    expect(Math.hypot(...n)).toBeCloseTo(1, 6);
  });

  it("joins and subtracts sorted vertex sets", () => {
    expect(union([1, 3, 5], [2, 3, 9])).toEqual([1, 2, 3, 5, 9]);
    expect(union([], [4])).toEqual([4]);
    expect(difference([1, 2, 3, 5, 9], [2, 9, 10])).toEqual([1, 3, 5]);
    expect(sortedIndices([5, 1, 5, 3])).toEqual([1, 3, 5]);
  });

  it("blends a label's colour over vertices", () => {
    const colors = new Uint8Array([100, 100, 100, 100, 100, 100]);
    paint(colors, [1], "#ff0000", 0.5);
    expect(Array.from(colors)).toEqual([100, 100, 100, 178, 50, 50]);
  });
});
