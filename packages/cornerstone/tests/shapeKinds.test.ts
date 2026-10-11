import { geometryProblems } from "@yggdrasil/plugin-api";
import { type Selector, validate } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import type { Vec3 } from "../src/geometry.ts";
import {
  drawAxes,
  drawBidirectional,
  drawLine,
  drawLines,
  moveAxisHandle,
  moveBidirectional,
} from "../src/shapeKinds.ts";
import { type DrawSpace, pixelFrame, type ViewPlane, viewShape } from "../src/shapes.ts";

const anisotropic = pixelFrame([0, 0, 0], [1, 0, 0, 0, 1, 0], [0.5, 2]);
const view: ViewPlane = {
  origin: [0, 0, 0],
  normal: [0, 0, -1],
  right: [1, 0, 0],
  up: [0, -1, 0],
  half: 0.5,
};
const draw: DrawSpace = { space: "pixel", frame: 0, pixels: anisotropic };
const lps: DrawSpace = { space: "patient-LPS", frameOfReference: "series" };
const at = (x: number, y: number) => anisotropic.toWorld([x, y]);

const valid = (selector: Selector) => {
  const result = validate("urn:ygg:schema:annotation:selectors:1", selector);
  if (!result.ok) return ["schema"];
  return selector.geometry ? geometryProblems(selector.geometry).map((p) => p.code) : [];
};
const reload = (selector: Selector): Selector => JSON.parse(JSON.stringify(selector)) as Selector;
const close = (a: readonly number[], b: readonly number[], digits = 9) => {
  expect(a).toHaveLength(b.length);
  a.forEach((value, i) => {
    expect(value).toBeCloseTo(b[i] ?? Number.NaN, digits);
  });
};

describe("lines", () => {
  it("round-trips a line and moves one end", () => {
    const selector = drawLine(draw, [at(1, 2), at(9, 4)]);
    expect(selector).toEqual({
      space: "pixel",
      geometry: {
        type: "LineString",
        coordinates: [
          [1, 2],
          [9, 4],
        ],
      },
    });
    expect(valid(selector)).toEqual([]);
    const shown = viewShape(reload(selector), view, anisotropic, null, "line");
    expect(shown?.open).toBe(true);
    close(shown?.handles[1] ?? [], at(9, 4));
    const moved = shown?.moveHandle(1, at(3, 3));
    expect(moved?.geometry).toEqual({
      type: "LineString",
      coordinates: [
        [1, 2],
        [3, 3],
      ],
    });
  });

  it("removes a polyline's vertex, never below two", () => {
    const selector = drawLine(draw, [at(0, 0), at(5, 0), at(5, 5)]);
    const shown = viewShape(selector, view, anisotropic, null, "polyline");
    const rest = shown?.removeVertex(1);
    expect(rest?.geometry).toEqual({
      type: "LineString",
      coordinates: [
        [0, 0],
        [5, 5],
      ],
    });
    const two = rest && viewShape(rest, view, anisotropic, null, "polyline");
    expect(two?.removeVertex(0)).toBeUndefined();
  });

  it("shows a patient-LPS angle only on its slice", () => {
    const angle = drawLine(lps, [
      [10, 0, 0],
      [0, 0, 0],
      [0, 10, 0],
    ]);
    expect(viewShape(angle, view, null, null, "angle")?.centre).toEqual([0, 0, 0]);
    expect(viewShape(angle, { ...view, origin: [0, 0, 3] }, null, null, "angle")).toBeUndefined();
  });

  it("draws a Cobb angle's two lines", () => {
    const cobb = drawLines(draw, [
      [at(0, 0), at(10, 0)],
      [at(0, 5), at(10, 8)],
    ]);
    expect(valid(cobb)).toEqual([]);
    expect(viewShape(cobb, view, anisotropic, null, "cobb")?.handles).toHaveLength(4);
  });
});

describe("bidirectional", () => {
  it("draws the short axis perpendicular through the middle, half as long", () => {
    const selector = drawBidirectional(lps, view, [0, 0, 0], [10, 0, 0]);
    const lines = (selector.geometry as { coordinates: number[][][] }).coordinates;
    const ends = [...(lines[1] ?? [])].sort((a, b) => (a[1] ?? 0) - (b[1] ?? 0));
    close(ends[0] ?? [], [5, -2.5, 0]);
    close(ends[1] ?? [], [5, 2.5, 0]);
  });

  it("keeps the short axis perpendicular, at the same place, when the long axis turns", () => {
    const lines = [
      [
        [0, 0],
        [10, 0],
      ],
      [
        [3, 2],
        [3, -1],
      ],
    ];
    const next = moveBidirectional(lines, 1, [0, 10], null);
    expect(next[0]).toEqual([
      [0, 0],
      [0, 10],
    ]);
    close(next[1]?.[0] ?? [], [-2, 3]);
    close(next[1]?.[1] ?? [], [1, 3]);
  });

  it("slides a short-axis end along its line", () => {
    const lines = [
      [
        [0, 0],
        [10, 0],
      ],
      [
        [3, 2],
        [3, -1],
      ],
    ];
    const next = moveBidirectional(lines, 2, [7, 5], null);
    close(next[1]?.[0] ?? [], [3, 5]);
    close(next[1]?.[1] ?? [], [3, -1]);
  });
});

describe("ellipses and oriented boxes", () => {
  it("draws an ellipse in the dragged rectangle, axes perpendicular in pixels", () => {
    const selector = drawAxes(draw, view, "Ellipse", at(2, 2), at(10, 6));
    expect(selector.geometry).toEqual({
      type: "Ellipse",
      center: [6, 4],
      axes: [
        [4, 0],
        [0, 2],
      ],
    });
    expect(valid(selector)).toEqual([]);
  });

  it("turns and stretches an axis from the opposite end, keeping the other perpendicular", () => {
    const next = moveAxisHandle(
      [0, 0],
      [
        [4, 0],
        [0, 2],
      ],
      0,
      [0, 8],
      null,
    );
    close(next.center, [-2, 4]);
    close(next.axes[0] ?? [], [2, 4]);
    expect(Math.hypot(...(next.axes[1] ?? []))).toBeCloseTo(2, 9);
    expect(
      (next.axes[0]?.[0] ?? 0) * (next.axes[1]?.[0] ?? 0) +
        (next.axes[0]?.[1] ?? 0) * (next.axes[1]?.[1] ?? 0),
    ).toBeCloseTo(0, 9);
  });

  it("edits an oriented box in 3D within its plane", () => {
    const selector = drawAxes(lps, view, "OrientedBox", [0, 0, 0], [6, -4, 0]);
    const shown = viewShape(selector, view, null, null, "oriented-box");
    expect(shown?.rings[0]).toHaveLength(4);
    const turned = shown?.moveHandle(0, [3, -2 + 5, 0] as Vec3);
    expect(turned && valid(turned)).toEqual([]);
    const geometry = turned?.geometry as { axes: number[][] };
    expect(geometry.axes.every((axis) => Math.abs(axis[2] ?? 0) < 1e-9)).toBe(true);
  });

  it("refuses axes that are not perpendicular", () => {
    expect(
      geometryProblems({
        type: "Ellipse",
        center: [0, 0],
        axes: [
          [1, 0],
          [1, 1],
        ],
      }).map((p) => p.code),
    ).toEqual(["axes-not-perpendicular"]);
  });
});
