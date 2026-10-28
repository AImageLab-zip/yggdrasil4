// @vitest-environment node
import { readFileSync } from "node:fs";
import type { Geometry2D, Polygon2D } from "@yggdrasil/specs";

type Ring = Polygon2D["coordinates"][0];

import { describe, expect, it } from "vitest";
import { interpolateGeometry, type Keyframe, resampleRing, tweensAt } from "../src/tracks.ts";

const box = (x: number, y: number, size = 10): Geometry2D => ({
  type: "Box",
  min: [x, y],
  max: [x + size, y + size],
});

const keyframe = (
  frame: number,
  geometry: Geometry2D,
  track = "t1",
  group = "task|target|me",
): Keyframe<string> => ({
  track,
  group,
  selector: { space: "pixel", frame, geometry },
  item: `${track}@${frame}`,
});

describe("interpolation", () => {
  it("moves boxes, points and ellipses linearly", () => {
    expect(interpolateGeometry(box(0, 0), box(10, 20, 20), 0.5)).toEqual({
      type: "Box",
      min: [5, 10],
      max: [20, 25],
    });
    expect(
      interpolateGeometry(
        { type: "Point", coordinates: [0, 0] },
        { type: "Point", coordinates: [4, 8] },
        0.25,
      ),
    ).toEqual({ type: "Point", coordinates: [1, 2] });
    expect(
      interpolateGeometry(
        {
          type: "Ellipse",
          center: [0, 0],
          axes: [
            [2, 0],
            [0, 1],
          ],
        },
        {
          type: "Ellipse",
          center: [10, 0],
          axes: [
            [4, 0],
            [0, 3],
          ],
        },
        0.5,
      ),
    ).toEqual({
      type: "Ellipse",
      center: [5, 0],
      axes: [
        [3, 0],
        [0, 2],
      ],
    });
  });

  it("refuses different shapes and polygons with holes", () => {
    expect(interpolateGeometry(box(0, 0), { type: "Point", coordinates: [0, 0] }, 0.5)).toBe(
      undefined,
    );
    const ring: Ring = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ];
    const hole: Ring = [
      [1, 1],
      [2, 1],
      [2, 2],
      [1, 1],
    ];
    expect(
      interpolateGeometry(
        { type: "Polygon", coordinates: [ring, hole] },
        { type: "Polygon", coordinates: [ring] },
        0.5,
      ),
    ).toBe(undefined);
    expect(
      interpolateGeometry(
        {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 1],
          ],
        },
        {
          type: "LineString",
          coordinates: [
            [0, 0],
            [1, 1],
            [2, 2],
          ],
        },
        0.5,
      ),
    ).toBe(undefined);
  });

  it("moves polygons vertex by vertex, or resampled along their perimeter", () => {
    const square: Ring = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ];
    const moved = square.map(([x, y]): [number, number] => [x + 2, y]) as Ring;
    expect(
      interpolateGeometry(
        { type: "Polygon", coordinates: [square] },
        { type: "Polygon", coordinates: [moved] },
        0.5,
      ),
    ).toEqual({ type: "Polygon", coordinates: [square.map(([x, y]) => [x + 1, y])] });
    // A triangle against a square: both resampled to four points.
    expect(resampleRing(square, 8)).toEqual([
      [0, 0],
      [2, 0],
      [4, 0],
      [4, 2],
      [4, 4],
      [2, 4],
      [0, 4],
      [0, 2],
      [0, 0],
    ]);
    const triangle: Ring = [
      [0, 0],
      [6, 0],
      [0, 6],
      [0, 0],
    ];
    const between = interpolateGeometry(
      { type: "Polygon", coordinates: [triangle] },
      { type: "Polygon", coordinates: [square] },
      0,
    );
    expect(between?.type).toBe("Polygon");
    const ring = between?.type === "Polygon" ? between.coordinates[0] : [];
    expect(ring).toHaveLength(5);
    expect(ring?.[0]).toEqual(ring?.at(-1));
  });
});

describe("tracks", () => {
  it("shows a track between its keyframes, and holds it after the last", () => {
    const keyframes = [keyframe(0, box(0, 0)), keyframe(10, box(10, 0)), keyframe(20, box(10, 10))];
    expect(tweensAt(keyframes, 5)).toEqual([
      { track: "t1", from: "t1@0", selector: { space: "pixel", frame: 5, geometry: box(5, 0) } },
    ]);
    expect(tweensAt(keyframes, 15)[0]?.selector.geometry).toEqual(box(10, 5));
    // On a keyframe and before the first: nothing.
    expect(tweensAt(keyframes, 10)).toEqual([]);
    expect(tweensAt(keyframes, -1)).toEqual([]);
    // After the last: held there.
    expect(tweensAt(keyframes, 25)).toEqual([
      {
        track: "t1",
        from: "t1@20",
        selector: { space: "pixel", frame: 25, geometry: box(10, 10) },
        held: true,
      },
    ]);
  });

  it("hides a track out of view, and never holds a single shape", () => {
    const out = { ...keyframe(20, box(10, 10)), outside: true };
    const keyframes = [keyframe(0, box(0, 0)), keyframe(10, box(10, 0)), out];
    expect(tweensAt(keyframes, 15)[0]).toMatchObject({ held: true, from: "t1@10" });
    expect(tweensAt(keyframes, 25)).toEqual([]);
    expect(tweensAt([keyframe(0, box(0, 0))], 5)).toEqual([]);
  });

  it("matches the shared vectors (specs/geometry/vectors/tracks-v1.json)", () => {
    const vectors = JSON.parse(
      readFileSync(
        new URL("../../../specs/geometry/vectors/tracks-v1.json", import.meta.url),
        "utf8",
      ),
    ) as {
      cases: {
        name: string;
        keyframes: { track: string; frame: number; geometry: Geometry2D; outside?: true }[];
        frames: {
          frame: number;
          shown: { track: string; from: number; geometry: Geometry2D; held?: true }[];
        }[];
      }[];
    };
    for (const { name, keyframes, frames } of vectors.cases) {
      const given = keyframes.map(
        ({ track, frame, geometry, outside }): Keyframe<number> => ({
          track,
          group: "g",
          selector: { space: "pixel", frame, geometry },
          ...(outside && { outside }),
          item: frame,
        }),
      );
      for (const { frame, shown } of frames) {
        const got = tweensAt(given, frame).map(({ track, from, selector, held }) => ({
          track,
          from,
          geometry: selector.geometry,
          ...(held && { held }),
        }));
        expect(got, `${name} at ${frame}`).toEqual(shown);
      }
    }
  });

  it("keeps tracks, tasks and authors apart", () => {
    const keyframes = [
      keyframe(0, box(0, 0), "a"),
      keyframe(10, box(10, 0), "b"),
      keyframe(0, box(0, 0), "c", "task|target|other"),
      keyframe(10, box(10, 0), "c", "task|target|me"),
    ];
    expect(tweensAt(keyframes, 5)).toEqual([]);
  });
});
