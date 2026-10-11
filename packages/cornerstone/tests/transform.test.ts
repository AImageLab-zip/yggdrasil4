import { describe, expect, it } from "vitest";
import { pixelFrame } from "../src/shapes.ts";
import {
  cropped,
  displayMap,
  exifMatrix,
  fittedCamera,
  isIdentity,
  mirrored,
  shownCorners,
  turned,
  uncropped,
  withRotation,
} from "../src/transform.ts";

const close = (actual: readonly number[], expected: readonly number[]) => {
  expect(actual).toHaveLength(expected.length);
  for (const [i, value] of actual.entries()) {
    expect(value).toBeCloseTo(expected[i] ?? Number.NaN, 9);
  }
};

/** A picture's pixel frame as Cornerstone lays it out: x along world x, y along world y. */
const picture = pixelFrame([0, 0, 0], [1, 0, 0, 0, 1, 0, 0, 0, 1], [1, 1]);

describe("display maps", () => {
  it("leaves an untransformed image where it is (pixel centres half a pixel in)", () => {
    const map = displayMap(undefined, [200, 100]);
    expect(map.canvas).toEqual([200, 100]);
    close(map.toCanvas([0, 0]), [0.5, 0.5]);
    close(map.fromCanvas([200, 100]), [199.5, 99.5]);
    expect(isIdentity(undefined)).toBe(true);
  });

  it("turns a quarter clockwise onto a canvas of swapped sides", () => {
    const map = displayMap({ rotation: 90 }, [200, 100]);
    expect(map.canvas).toEqual([100, 200]);
    // The top-left corner of the image goes to the top-right of the canvas.
    close(map.toCanvas([-0.5, -0.5]), [100, 0]);
    close(map.toCanvas([199.5, -0.5]), [100, 200]);
    close(map.fromCanvas(map.toCanvas([37, 12])), [37, 12]);
  });

  it("mirrors before turning", () => {
    const map = displayMap({ mirror: true, rotation: 90 }, [200, 100]);
    // Mirrored, the top-left corner is the top-right; turned, the bottom-right of the canvas.
    close(map.toCanvas([-0.5, -0.5]), [100, 200]);
  });

  it("puts a free turn on the turned image's bounding box", () => {
    const map = displayMap({ rotation: 30 }, [200, 100]);
    const c = Math.cos(Math.PI / 6);
    const s = 0.5;
    close(map.canvas, [200 * c + 100 * s, 200 * s + 100 * c]);
    // The image's centre stays the canvas' centre.
    close(map.toCanvas([99.5, 49.5]), [map.canvas[0] / 2, map.canvas[1] / 2]);
  });

  it("applies the EXIF orientation first", () => {
    close(exifMatrix(6), [0, -1, 1, 0]);
    const map = displayMap(undefined, [200, 100], 6);
    expect(map.canvas).toEqual([100, 200]);
    // Orientation 6 and a quarter turn of an upright image are the same map.
    const turned = displayMap({ rotation: 90 }, [200, 100]);
    close(map.toCanvas([10, 20]), turned.toCanvas([10, 20]));
  });

  it("shows the crop's corners in the stored image", () => {
    const map = displayMap(
      { rotation: 180, crop: { x: 0, y: 0, width: 50, height: 20 } },
      [200, 100],
    );
    const corners = shownCorners(map);
    // A half turn: the canvas' top-left is the image's bottom-right.
    close(corners[0] ?? [], [199.5, 99.5]);
    close(corners[2] ?? [], [149.5, 79.5]);
  });
});

describe("fitted cameras", () => {
  it("shows an untransformed picture upright and whole", () => {
    const camera = fittedCamera(displayMap(undefined, [200, 100]), picture, 1);
    close(camera.viewUp, [0, -1, 0]);
    close(camera.viewPlaneNormal, [0, 0, -1]);
    close(camera.focalPoint, [99.5, 49.5, 0]);
    expect(camera.parallelScale).toBeCloseTo(100);
  });

  it("turns the camera with the picture and fits the crop", () => {
    const map = displayMap(
      { rotation: 90, crop: { x: 10, y: 20, width: 40, height: 60 } },
      [200, 100],
    );
    const camera = fittedCamera(map, picture, 2);
    // Turned clockwise, the image's left edge is at the top: up is world −x.
    close(camera.viewUp, [-1, 0, 0]);
    expect(camera.parallelScale).toBeCloseTo(30);
    close(camera.focalPoint, [...map.fromCanvas([30, 50]), 0]);
  });

  it("looks from behind when mirrored", () => {
    const camera = fittedCamera(displayMap({ mirror: true }, [200, 100]), picture, 1);
    close(camera.viewUp, [0, -1, 0]);
    close(camera.viewPlaneNormal, [0, 0, 1]);
  });
});

describe("edits", () => {
  it("turns, mirrors and crops", () => {
    expect(turned(undefined, 90)).toEqual({ rotation: 90 });
    expect(turned({ rotation: 270 }, 90)).toEqual({});
    expect(turned({ rotation: 10, crop: { x: 0, y: 0, width: 5, height: 5 } }, -20)).toEqual({
      rotation: 350,
    });
    expect(mirrored({ rotation: 90 }, "horizontal")).toEqual({ mirror: true, rotation: 270 });
    expect(mirrored(undefined, "vertical")).toEqual({ mirror: true, rotation: 180 });
    expect(mirrored({ mirror: true, rotation: 180 }, "vertical")).toEqual({});
    expect(withRotation({ mirror: true }, -12.34567)).toEqual({ mirror: true, rotation: 347.654 });
    const map = displayMap({ rotation: 90 }, [200, 100]);
    expect(cropped({ rotation: 90 }, map, [80.04, 250], [-5, 30])).toEqual({
      rotation: 90,
      crop: { x: 0, y: 30, width: 80, height: 170 },
    });
    expect(cropped(undefined, map, [10, 10], [10.5, 40])).toBeUndefined();
    expect(uncropped({ rotation: 90, crop: { x: 0, y: 0, width: 1, height: 1 } })).toEqual({
      rotation: 90,
    });
  });

  it("keeps a mirror then a vertical mirror equal to a half turn", () => {
    const twice = mirrored(mirrored(undefined, "horizontal"), "vertical");
    expect(twice).toEqual({ rotation: 180 });
  });
});
