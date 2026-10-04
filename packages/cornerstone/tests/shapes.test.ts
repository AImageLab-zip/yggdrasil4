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
