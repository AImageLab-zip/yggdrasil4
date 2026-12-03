import { describe, expect, test } from "vitest";
import { axialPlane } from "../src/seriesPicture.ts";

/**
 * A 20 × 20 × 5 volume, 1 mm voxels, with a bright voxel column at the patient's left and
 * anterior (LPS x = 15, y = 4), stored in index order `axes` (each index axis's LPS direction).
 */
function volume(flipX: boolean, flipY: boolean) {
  const dimensions: [number, number, number] = [20, 20, 5];
  const direction = [
    [flipX ? -1 : 1, 0, 0],
    [0, flipY ? -1 : 1, 0],
    [0, 0, 1],
  ] as [[number, number, number], [number, number, number], [number, number, number]];
  // The voxel [0, 0, 0] stays at the LPS corner that the flips make first.
  const origin: [number, number, number] = [flipX ? 19 : 0, flipY ? 19 : 0, 0];
  const scalars = new Int16Array(20 * 20 * 5);
  for (let k = 0; k < 5; k++) {
    const i = flipX ? 19 - 15 : 15;
    const j = flipY ? 19 - 4 : 4;
    scalars[i + 20 * (j + 20 * k)] = 1000;
  }
  return {
    geometry: { dimensions, spacing: [1, 1, 1] as [number, number, number], origin, direction },
    scalars,
  };
}

/** The brightest pixel's place in the picture, as fractions of its width and height. */
function brightest({ width, height, rgba }: ReturnType<typeof axialPlane>) {
  let at = 0;
  for (let p = 0; p < width * height; p++) if ((rgba[p * 4] ?? 0) > (rgba[at * 4] ?? 0)) at = p;
  return [(at % width) / width, Math.floor(at / width) / height];
}

describe("axialPlane", () => {
  test("shows the patient's left on the right and anterior at the top, whatever the index order", () => {
    for (const [flipX, flipY] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const { geometry, scalars } = volume(flipX, flipY);
      const picture = axialPlane(geometry, scalars);
      expect(picture.width).toBe(picture.height);
      const [x, y] = brightest(picture);
      expect(x, `${flipX} ${flipY}`).toBeGreaterThan(0.7);
      expect(y, `${flipX} ${flipY}`).toBeLessThan(0.3);
    }
  });
});
