import { geometryProblems } from "@yggdrasil/plugin-api";
import { type Selector, validate } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { add, scaled, type Vec3 } from "../src/geometry.ts";
import {
  boxesAligned,
  type DrawSpace,
  drawBox,
  drawPoint,
  drawPolygon,
  holeFits,
  moveTo,
  nudge,
  type PixelFrame,
  type Vec2,
  type ViewPlane,
  viewShape,
} from "../src/shapes.ts";

/** A DICOM-like image: columns along `right`, rows along `down`, with their spacings. */
function frame(origin: Vec3, right: Vec3, down: Vec3, [sx, sy]: Vec2): PixelFrame {
  return {
    toWorld: ([x, y]) => add(add(origin, scaled(right, x * sx)), scaled(down, y * sy)),
    fromWorld: (w) => {
      const d: Vec3 = [w[0] - origin[0], w[1] - origin[1], w[2] - origin[2]];
      const along = (a: Vec3) => a[0] * d[0] + a[1] * d[1] + a[2] * d[2];
      return [along(right) / sx, along(down) / sy];
    },
  };
}

const plane = (origin: Vec3, normal: Vec3, right: Vec3, up: Vec3, half = 0.5): ViewPlane => ({
  origin,
  normal,
  right,
  up,
  half,
});

/** Schema and geometry problems of a selector (payload rules 2–3). */
const valid = (selector: Selector) => {
  const result = validate("urn:ygg:schema:annotation:selectors:1", selector);
  if (!result.ok) return ["schema"];
  return selector.geometry ? geometryProblems(selector.geometry) : ["no geometry"];
};
/** What a save and a reload do to a selector: JSON there and back. */
const reload = (selector: Selector): Selector => JSON.parse(JSON.stringify(selector)) as Selector;
const close = (a: readonly number[], b: readonly number[]) => {
  expect(a).toHaveLength(b.length);
  a.forEach((value, i) => {
    expect(value).toBeCloseTo(b[i] ?? Number.NaN, 9);
  });
};

describe("pixel selectors", () => {
  // An axial image 0.5 × 0.75 mm per pixel, seen face on.
  const pixels = frame([10, 20, 30], [1, 0, 0], [0, 1, 0], [0.5, 0.75]);
  const view = plane([10, 20, 30], [0, 0, -1], [1, 0, 0], [0, -1, 0]);
  const draw: DrawSpace = { space: "pixel", frame: 0, pixels };
  const at = (p: Vec2) => pixels.toWorld(p);

  it("round-trips a point: drawn, saved, reloaded and shown where it was drawn", () => {
    const selector = drawPoint(draw, at([12.25, 40.5]));
    expect(selector).toEqual({
      space: "pixel",
      geometry: { type: "Point", coordinates: [12.25, 40.5] },
    });
    expect(valid(selector)).toEqual([]);
    const shown = viewShape(reload(selector), view, pixels);
    close(shown?.handles[0] ?? [], at([12.25, 40.5]));
  });

  it("keeps a frame index for multi-frame images", () => {
    const selector = drawPoint({ ...draw, frame: 3 }, at([1, 2]));
    expect(selector).toMatchObject({ space: "pixel", frame: 3 });
  });

  it("round-trips a box, whichever corner the drag started at, and edits it", () => {
    const selector = drawBox(draw, view, at([30, 8]), at([10.5, 22]));
    expect(selector).toEqual({
      space: "pixel",
      geometry: { type: "Box", min: [10.5, 8], max: [30, 22] },
    });
    expect(valid(selector)).toEqual([]);
    const shown = viewShape(reload(selector), view, pixels);
    expect(shown?.handles).toHaveLength(4);
    close(shown?.handles[2] ?? [], at([30, 22]));
    // Dragging the min corner past the max one flips the box, which stays valid.
    const flipped = shown?.moveHandle(0, at([40, 30])) as Selector;
    expect(flipped.geometry).toEqual({ type: "Box", min: [30, 22], max: [40, 30] });
    const moved = shown?.translate(at([0, 0]), at([1, -2])) as Selector;
    expect(moved.geometry).toMatchObject({ min: [11.5, 6], max: [31, 20] });
  });

  it("round-trips a closed polygon and edits its vertices", () => {
    const vertices: Vec2[] = [
      [1, 1],
      [9, 2],
      [5, 8],
    ];
    const selector = drawPolygon(draw, vertices.map(at));
    expect(selector.geometry).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [1, 1],
          [9, 2],
          [5, 8],
          [1, 1],
        ],
      ],
    });
    expect(valid(selector)).toEqual([]);
    const shown = viewShape(reload(selector), view, pixels);
    expect(shown?.handles).toHaveLength(3);
    const edited = shown?.moveHandle(0, at([0, 0])) as Selector;
    // Moving the first vertex moves the closing position too.
    expect(edited.geometry).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [9, 2],
          [5, 8],
          [0, 0],
        ],
      ],
    });
    expect(valid(edited)).toEqual([]);
  });

  it("needs the image's frame to be shown", () => {
    expect(viewShape(drawPoint(draw, at([1, 1])), view, null)).toBeUndefined();
  });

  it("draws boxes only when the image axes run along the screen's", () => {
    expect(boxesAligned(draw, view)).toBe(true);
    // EXIF orientations turn the camera by quarter turns: still aligned.
    expect(boxesAligned(draw, plane([0, 0, 0], [0, 0, -1], [0, 1, 0], [1, 0, 0]))).toBe(true);
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    expect(boxesAligned(draw, plane([0, 0, 0], [0, 0, -1], [c, s, 0], [s, -c, 0]))).toBe(false);
  });
});

describe("patient-LPS selectors", () => {
  const draw: DrawSpace = { space: "patient-LPS", frameOfReference: "series" };
  // Cornerstone's MPR cameras: axial looks along -z, sagittal along +x, coronal along +y.
  const axial = (z: number) => plane([0, 0, z], [0, 0, -1], [1, 0, 0], [0, -1, 0]);
  const sagittal = (x: number) => plane([x, 0, 0], [1, 0, 0], [0, -1, 0], [0, 0, 1]);
  const coronal = (y: number) => plane([0, y, 0], [0, 1, 0], [1, 0, 0], [0, 0, 1]);

  it("round-trips a point and shows it on the slices within half a spacing", () => {
    const selector = drawPoint(draw, [-35, 12.25, 7]);
    expect(selector).toEqual({
      space: "patient-LPS",
      frameOfReference: "series",
      geometry: { type: "Point", coordinates: [-35, 12.25, 7] },
    });
    expect(valid(selector)).toEqual([]);
    const saved = reload(selector);
    close(viewShape(saved, axial(7.4), null)?.handles[0] ?? [], [-35, 12.25, 7]);
    expect(viewShape(saved, axial(7.6), null)).toBeUndefined();
    // A landmark placed in one view shows in the others through it.
    expect(viewShape(saved, sagittal(-35), null)).toBeDefined();
    expect(viewShape(saved, coronal(12.25), null)).toBeDefined();
  });

  it("round-trips a box flat on its slice and shows its cross-sections", () => {
    const view = axial(12.5);
    expect(boxesAligned(draw, view)).toBe(true);
    const selector = drawBox(draw, view, [1, 5, 12.5], [-3, 2, 12.5]);
    expect(selector.geometry).toEqual({ type: "Box", min: [-3, 2, 12.5], max: [1, 5, 12.5] });
    expect(valid(selector)).toEqual([]);
    const saved = reload(selector);
    const shown = viewShape(saved, view, null);
    close(shown?.handles[0] ?? [], [-3, 2, 12.5]);
    close(shown?.handles[2] ?? [], [1, 5, 12.5]);
    // Off its slice, or across it in a plane that misses it, it is not shown.
    expect(viewShape(saved, axial(13.5), null)).toBeUndefined();
    expect(viewShape(saved, sagittal(10), null)).toBeUndefined();
    // A sagittal plane through it shows its edge; dragging there moves y and z only.
    const edge = viewShape(saved, sagittal(0), null);
    expect(edge?.handles).toHaveLength(4);
    const grown = edge?.moveHandle(2, [0, 9, 20]) as Selector;
    expect(grown.geometry).toEqual({ type: "Box", min: [-3, 2, 12.5], max: [1, 9, 20] });
  });

  it("refuses boxes in views turned off the patient axes", () => {
    const c = Math.SQRT1_2;
    expect(boxesAligned(draw, plane([0, 0, 0], [0, 0, -1], [c, c, 0], [c, -c, 0]))).toBe(false);
  });

  it("round-trips a planar polygon, shown only in its own plane", () => {
    const selector = drawPolygon(draw, [
      [0, 40, 0],
      [10, 40, 0],
      [10, 40, 10],
      [0, 40, 12],
    ]);
    expect(valid(selector)).toEqual([]);
    const saved = reload(selector);
    const shown = viewShape(saved, coronal(40.2), null);
    expect(shown?.handles).toHaveLength(4);
    expect(viewShape(saved, coronal(41), null)).toBeUndefined();
    expect(viewShape(saved, axial(0), null)).toBeUndefined();
    const moved = shown?.translate([0, 40, 0], [5, 40, -1]) as Selector;
    expect(moved.geometry).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [5, 40, -1],
          [15, 40, -1],
          [15, 40, 9],
          [5, 40, 11],
          [5, 40, -1],
        ],
      ],
    });
    expect(valid(moved)).toEqual([]);
  });
});

describe("edits without dragging (WP-59)", () => {
  const pixels = frame([0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1]);
  const view = plane([0, 0, 0], [0, 0, -1], [1, 0, 0], [0, -1, 0]);
  const draw: DrawSpace = { space: "pixel", frame: 0, pixels };
  const at = (p: Vec2) => pixels.toWorld(p);
  const square = (x0: number, y0: number, side: number): Vec2[] => [
    [x0, y0],
    [x0 + side, y0],
    [x0 + side, y0 + side],
    [x0, y0 + side],
  ];
  const shown = (selector: Selector) => {
    const result = viewShape(reload(selector), view, pixels);
    if (!result) throw new Error("not shown");
    return result;
  };

  it("moves a box by its centre handle, then a corner, by two clicks", () => {
    const box = shown(drawBox(draw, view, at([10, 10]), at([20, 30])));
    close(box.centre, at([15, 20]));
    const moved = moveTo(box, "centre", at([50, 50]));
    expect(moved.geometry).toEqual({ type: "Box", min: [45, 40], max: [55, 60] });
    const corner = moveTo(shown(moved), 2, at([70, 65]));
    expect(corner.geometry).toEqual({ type: "Box", min: [45, 40], max: [70, 65] });
    expect(valid(corner)).toEqual([]);
  });

  it("moves a point to the clicked position, whichever handle", () => {
    const point = shown(drawPoint(draw, at([3, 4])));
    expect(moveTo(point, "centre", at([8, 9])).geometry).toEqual({
      type: "Point",
      coordinates: [8, 9],
    });
    expect(moveTo(point, 0, at([1, 2])).geometry).toEqual({ type: "Point", coordinates: [1, 2] });
  });

  it("nudges a whole shape or one vertex by an offset", () => {
    const triangle = shown(drawPolygon(draw, [at([0, 0]), at([10, 0]), at([5, 8])]));
    const whole = nudge(triangle, "centre", [1, -2, 0]);
    expect(whole.geometry).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [1, -2],
          [11, -2],
          [6, 6],
          [1, -2],
        ],
      ],
    });
    const vertex = nudge(triangle, 2, [0, 10, 0]);
    expect(vertex.geometry).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [5, 18],
          [0, 0],
        ],
      ],
    });
    // In patient space the offset is millimetres along the screen axes.
    const lps = viewShape(
      drawPoint({ space: "patient-LPS", frameOfReference: "series" }, [1, 2, 3]),
      plane([0, 0, 3], [0, 0, -1], [1, 0, 0], [0, -1, 0]),
      null,
    );
    expect(lps && nudge(lps, "centre", [0, -1, 0]).geometry).toEqual({
      type: "Point",
      coordinates: [1, 1, 3],
    });
  });

  it("cuts a hole inside a polygon, wound against the outer ring", () => {
    const outer = shown(drawPolygon(draw, square(0, 0, 20).map(at)));
    const cut = outer.withHole(square(5, 5, 5).map(at)) as Selector;
    expect(valid(cut)).toEqual([]);
    const rings = (cut.geometry as { coordinates: number[][][] }).coordinates;
    expect(rings).toHaveLength(2);
    expect(rings[0]).toEqual([...square(0, 0, 20), [0, 0]]);
    // The outer square turns one way on the image, the hole the other.
    expect(rings[1]).toEqual([
      [5, 10],
      [10, 10],
      [10, 5],
      [5, 5],
      [5, 10],
    ]);
    // The holed polygon shows both rings and edits every vertex.
    const holed = shown(cut);
    expect(holed.rings).toHaveLength(2);
    expect(holed.handles).toHaveLength(8);
    // A second hole apart from the first is fine; one overlapping it is not.
    expect(holed.withHole(square(12, 12, 4).map(at))).toBeDefined();
    expect(holed.withHole(square(7, 7, 6).map(at))).toBeUndefined();
  });

  it("refuses holes that are not inside, too small or crossing themselves", () => {
    const outer = shown(drawPolygon(draw, square(0, 0, 20).map(at)));
    expect(outer.withHole(square(15, 15, 10).map(at))).toBeUndefined();
    expect(outer.withHole(square(30, 30, 2).map(at))).toBeUndefined();
    expect(outer.withHole([at([5, 5]), at([6, 6])])).toBeUndefined();
    expect(outer.withHole([at([5, 5]), at([6, 6]), at([7, 7])])).toBeUndefined();
    const bowtie: Vec2[] = [
      [5, 5],
      [10, 10],
      [10, 5],
      [5, 10],
    ];
    expect(outer.withHole(bowtie.map(at))).toBeUndefined();
    // A hole around the other hole is refused too.
    expect(holeFits([square(0, 0, 20), square(8, 8, 2)], square(5, 5, 10))).toBe(false);
    // Boxes and points take no holes.
    expect(
      shown(drawBox(draw, view, at([0, 0]), at([9, 9]))).withHole(square(2, 2, 2).map(at)),
    ).toBeUndefined();
  });

  it("cuts a hole into a patient-space polygon on its own plane", () => {
    const coronal = plane([0, 40, 0], [0, 1, 0], [1, 0, 0], [0, 0, 1]);
    const lps: DrawSpace = { space: "patient-LPS", frameOfReference: "series" };
    const selector = drawPolygon(lps, [
      [0, 40, 0],
      [20, 40, 0],
      [20, 40, 20],
      [0, 40, 20],
    ]);
    const outer = viewShape(selector, coronal, null);
    // Positions a hair off the plane are put back on it.
    const cut = outer?.withHole([
      [5, 40.1, 5],
      [10, 40.1, 5],
      [10, 39.9, 10],
    ]) as Selector;
    expect(valid(cut)).toEqual([]);
    const rings = (cut.geometry as { coordinates: number[][][] }).coordinates;
    expect(rings).toHaveLength(2);
    for (const p of rings[1] ?? []) expect(p[1]).toBeCloseTo(40, 9);
  });

  it("deletes a vertex, never below three on a ring", () => {
    const quad = shown(drawPolygon(draw, square(0, 0, 10).map(at)));
    const triangle = quad.removeVertex(1) as Selector;
    expect(triangle.geometry).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
      ],
    });
    expect(valid(triangle)).toEqual([]);
    // Removing the first vertex closes the ring on the next one.
    const fromFirst = quad.removeVertex(0) as Selector;
    expect((fromFirst.geometry as { coordinates: number[][][] }).coordinates[0]).toEqual([
      [10, 0],
      [10, 10],
      [0, 10],
      [10, 0],
    ]);
    // A triangle keeps its three vertices; out-of-range indices and boxes are refused.
    expect(shown(triangle).removeVertex(0)).toBeUndefined();
    expect(quad.removeVertex(4)).toBeUndefined();
    expect(shown(drawBox(draw, view, at([0, 0]), at([9, 9]))).removeVertex(0)).toBeUndefined();
    // A hole's vertex counts after the outer ring's; a triangular hole keeps its three.
    const holed = shown(quad.withHole([at([2, 2]), at([6, 2]), at([4, 6])]) as Selector);
    expect(holed.removeVertex(5)).toBeUndefined();
    expect(holed.removeVertex(0)).toBeDefined();
  });
});
