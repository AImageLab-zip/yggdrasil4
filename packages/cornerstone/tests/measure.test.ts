import type { Selector, VolumeGeometry } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import type { Vec3 } from "../src/geometry.ts";
import {
  angleBetween,
  cobbAngle,
  measure,
  measureAll,
  measureSelector,
  PIXELS,
  pictureScale,
  regionMeasures,
  regionOf,
  ringArea,
  SPACING,
  sampleInside,
  statistics,
  type ValueSource,
  worldShape,
} from "../src/measure.ts";
import { lpsCoords, pixelCoords, voxelCoords } from "../src/shapeKinds.ts";
import { pixelFrame } from "../src/shapes.ts";

/** An image 0.5 mm per column and 2 mm per row (anisotropic), axial, at the origin. */
const anisotropic = pixelFrame([0, 0, 0], [1, 0, 0, 0, 1, 0], [0.5, 2]);
/** A picture: no spacing, world units are pixels. */
const picture = pixelFrame([0, 0, 0], [1, 0, 0, 0, 1, 0], [1, 1]);
const pixel = (geometry: object): Selector => ({ space: "pixel", geometry }) as Selector;
const lps = (geometry: object): Selector =>
  ({ space: "patient-LPS", frameOfReference: "series", geometry }) as Selector;
const flat = { right: [1, 0, 0] as Vec3, up: [0, -1, 0] as Vec3 };

const measured = (
  selector: Selector,
  coords: Parameters<typeof worldShape>[1],
  kind: Parameters<typeof measure>[0],
  scale = SPACING,
) => {
  const shape = worldShape(selector, coords);
  if (!shape) throw new Error("no shape");
  return measure(kind, shape, scale);
};

describe("lengths", () => {
  it("measures a line in millimetres on anisotropic pixels", () => {
    // 6 columns × 0.5 mm = 3 mm across, 2 rows × 2 mm = 4 mm down: 5 mm.
    const line = pixel({
      type: "LineString",
      coordinates: [
        [1, 1],
        [7, 3],
      ],
    });
    expect(measured(line, pixelCoords(0, anisotropic), "line")).toEqual({
      scale: "spacing",
      length: { value: 5, unit: "mm" },
    });
  });

  it("sums a polyline's segments", () => {
    const line = lps({
      type: "LineString",
      coordinates: [
        [0, 0, 0],
        [3, 4, 0],
        [3, 4, 12],
      ],
    });
    expect(measured(line, lpsCoords("series"), "polyline").length).toEqual({
      value: 17,
      unit: "mm",
    });
  });

  it("uses a picture's calibration, or stays in pixels without one", () => {
    const line = pixel({
      type: "LineString",
      coordinates: [
        [0, 0],
        [30, 40],
      ],
    });
    const coords = pixelCoords(0, picture);
    expect(measured(line, coords, "line", PIXELS)).toEqual({
      scale: "pixels",
      length: { value: 50, unit: "px" },
    });
    expect(measured(line, coords, "line", pictureScale(0.2))).toEqual({
      scale: "calibration",
      length: { value: 10, unit: "mm" },
    });
    expect(pictureScale(undefined)).toBe(PIXELS);
  });

  it("measures a bidirectional's two axes", () => {
    const shape = lps({
      type: "MultiLineString",
      coordinates: [
        [
          [0, 0, 0],
          [10, 0, 0],
        ],
        [
          [5, -3, 0],
          [5, 3, 0],
        ],
      ],
    });
    expect(measured(shape, lpsCoords("series"), "bidirectional")).toEqual({
      scale: "spacing",
      longAxis: { value: 10, unit: "mm" },
      shortAxis: { value: 6, unit: "mm" },
    });
  });
});

describe("angles", () => {
  it("measures the angle at the middle vertex", () => {
    expect(angleBetween([1, 0, 0], [0, 1, 0])).toBeCloseTo(90, 9);
    const angle = pixel({
      type: "LineString",
      coordinates: [
        [10, 0],
        [0, 0],
        [10, 10],
      ],
    });
    expect(measured(angle, pixelCoords(0, picture), "angle")).toEqual({
      angle: { value: 45, unit: "deg" },
    });
  });

  it("corrects angles for anisotropic pixels", () => {
    // In pixels the angle looks like 45°, but rows are 4× taller than columns: atan(4).
    const angle = pixel({
      type: "LineString",
      coordinates: [
        [10, 0],
        [0, 0],
        [10, 10],
      ],
    });
    const value = measured(angle, pixelCoords(0, anisotropic), "angle").angle?.value;
    expect(value).toBeCloseTo((Math.atan(4) * 180) / Math.PI, 3);
  });

  it("folds a Cobb angle to the acute angle between the lines, whatever their direction", () => {
    const a: Vec3[] = [
      [0, 0, 0],
      [10, 0, 0],
    ];
    const b: Vec3[] = [
      [0, 5, 0],
      [10, 5 + 10 * Math.tan(Math.PI / 6), 0],
    ];
    expect(cobbAngle(a, b)).toBeCloseTo(30, 9);
    expect(cobbAngle(a, [b[1] as Vec3, b[0] as Vec3])).toBeCloseTo(30, 9);
  });
});

describe("areas and volumes", () => {
  it("measures a polygon with a hole", () => {
    const polygon = lps({
      type: "Polygon",
      coordinates: [
        [
          [0, 0, 5],
          [10, 0, 5],
          [10, 10, 5],
          [0, 10, 5],
          [0, 0, 5],
        ],
        [
          [2, 2, 5],
          [4, 2, 5],
          [4, 4, 5],
          [2, 2, 5],
        ],
      ],
    });
    const m = measured(polygon, lpsCoords("series"), "polygon");
    expect(m.area).toEqual({ value: 98, unit: "mm2" });
    expect(m.perimeter).toEqual({ value: 40, unit: "mm" });
    expect(
      ringArea([
        [0, 0, 0],
        [0, 3, 0],
        [0, 3, 4],
      ]),
    ).toBeCloseTo(6, 9);
  });

  it("measures an ellipse's area and perimeter on anisotropic pixels", () => {
    // Semi-axes of 8 columns (4 mm) and 1 row (2 mm).
    const ellipse = pixel({
      type: "Ellipse",
      center: [20, 20],
      axes: [
        [8, 0],
        [0, 1],
      ],
    });
    const m = measured(ellipse, pixelCoords(0, anisotropic), "ellipse");
    expect(m.area?.value).toBeCloseTo(Math.PI * 8, 3);
    // Ramanujan's approximation for a = 4, b = 2.
    const h = ((4 - 2) / (4 + 2)) ** 2;
    const ramanujan = Math.PI * 6 * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
    expect(m.perimeter?.value).toBeCloseTo(ramanujan, 2);
  });

  it("measures a circle in pixels squared on an uncalibrated picture", () => {
    const circle = pixel({
      type: "Ellipse",
      center: [0, 0],
      axes: [
        [10, 0],
        [0, 10],
      ],
    });
    const m = measured(circle, pixelCoords(0, picture), "ellipse", PIXELS);
    expect(m.area).toEqual({ value: 314.159, unit: "px2" });
    expect(m.scale).toBe("pixels");
  });

  it("measures an oriented box and a voxel box's volume", () => {
    const box = lps({
      type: "OrientedBox",
      center: [0, 0, 0],
      axes: [
        [3, 3, 0],
        [-1, 1, 0],
      ],
    });
    const m = measured(box, lpsCoords("series"), "oriented-box");
    expect(m.area?.value).toBeCloseTo(4 * Math.hypot(3, 3) * Math.hypot(1, 1), 3);
    const volume: VolumeGeometry = {
      dimensions: [64, 64, 20],
      spacing: [0.5, 0.5, 2],
      origin: [0, 0, 0],
      direction: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    } as VolumeGeometry;
    const voxels: Selector = {
      space: "voxel",
      frameOfReference: "series",
      geometry: { type: "Box", min: [0, 0, 0], max: [10, 20, 5] },
    };
    // 5 × 10 × 10 mm.
    expect(measured(voxels, voxelCoords(volume), "box").volume).toEqual({
      value: 500,
      unit: "mm3",
    });
    const flatBox = pixel({ type: "Box", min: [0, 0], max: [4, 3] });
    expect(measured(flatBox, pixelCoords(0, anisotropic), "box").area).toEqual({
      value: 12,
      unit: "mm2",
    });
  });
});

describe("image values", () => {
  it("computes population statistics", () => {
    expect(statistics([2, 4, 4, 4, 5, 5, 7, 9])).toEqual({ mean: 5, sd: 2, min: 2, max: 9 });
  });

  /** A 10 × 10 image whose value is its column + 10 × its row. */
  const grid: ValueSource = {
    unit: "HU",
    pixels: {
      frame: picture,
      at: (x, y) => (x >= 0 && y >= 0 && x < 10 && y < 10 ? x + 10 * y : undefined),
    },
  };

  it("reads pixels whose centres lie inside a box", () => {
    const box = pixel({ type: "Box", min: [1.5, 1.5], max: [3.5, 2.5] });
    const shape = worldShape(box, pixelCoords(0, picture));
    if (!shape) throw new Error("no shape");
    // Pixels (2, 2), (3, 2): values 22 and 23.
    const m = measureAll("box", shape, PIXELS, grid, flat);
    expect(m).toMatchObject({
      mean: { value: 22.5, unit: "HU" },
      min: { value: 22, unit: "HU" },
      max: { value: 23, unit: "HU" },
      samples: 2,
    });
  });

  it("reads a probe's value", () => {
    const point = pixel({ type: "Point", coordinates: [4.2, 6.8] });
    const shape = worldShape(point, pixelCoords(0, picture));
    if (!shape) throw new Error("no shape");
    expect(measureAll("probe", shape, PIXELS, grid, flat)).toEqual({
      value: { value: 74, unit: "HU" },
    });
  });

  it("samples a volume's plane on a grid", () => {
    const ring: Vec3[] = [
      [0, 0, 0],
      [4, 0, 0],
      [4, -4, 0],
      [0, -4, 0],
    ];
    const values = sampleInside([ring], { unit: "1", world: { at: () => 7, step: 1 } }, flat);
    expect(values).toHaveLength(16);
  });
});

describe("ultrasound regions", () => {
  /** 2D tissue in centimetres: 0.05 cm (0.5 mm) along the rows, 0.1 cm (1 mm) down the columns. */
  const tissue = {
    x0: 10,
    y0: 20,
    x1: 109,
    y1: 99,
    spatialFormat: 1,
    dataType: 1,
    unitsX: 3,
    unitsY: 3,
    deltaX: 0.05,
    deltaY: 0.1,
  };
  /** A Doppler strip: seconds across, centimetres per second down; no lengths. */
  const doppler = { ...tissue, y0: 100, y1: 150, spatialFormat: 3, unitsX: 4, unitsY: 7 };
  const coords = pixelCoords(0, picture);

  it("measures a line inside a calibrated region in its millimetres", () => {
    // 6 columns × 0.5 mm = 3 mm across, 4 rows × 1 mm = 4 mm down: 5 mm.
    const line = pixel({
      type: "LineString",
      coordinates: [
        [20, 30],
        [26, 34],
      ],
    });
    expect(regionMeasures("line", line, [doppler, tissue], coords)).toEqual({
      scale: "region",
      length: { value: 5, unit: "mm" },
    });
  });

  it("measures areas and angles in physical space", () => {
    const box = pixel({ type: "Box", min: [20, 30], max: [40, 40] });
    expect(regionMeasures("box", box, [tissue], coords)).toEqual({
      scale: "region",
      area: { value: 100, unit: "mm2" },
      perimeter: { value: 40, unit: "mm" },
    });
    // Two pixels right and one down is 45° in millimetres (1 mm each way), not 26.6°.
    const angle = pixel({
      type: "LineString",
      coordinates: [
        [32, 30],
        [30, 30],
        [32, 31],
      ],
    });
    expect(regionMeasures("angle", angle, [tissue], coords)?.angle?.value).toBeCloseTo(45, 4);
  });

  it("leaves shapes outside every calibrated region, or across an edge, to the image's scale", () => {
    const across = pixel({
      type: "LineString",
      coordinates: [
        [5, 30],
        [30, 30],
      ],
    });
    expect(regionMeasures("line", across, [tissue], coords)).toBeUndefined();
    const inDoppler = pixel({
      type: "LineString",
      coordinates: [
        [20, 120],
        [30, 130],
      ],
    });
    expect(regionMeasures("line", inDoppler, [tissue, doppler], coords)).toBeUndefined();
    expect(regionMeasures("line", inDoppler, undefined, coords)).toBeUndefined();
    const shape = worldShape(inDoppler, coords);
    expect(shape && regionOf([doppler], shape)).toBeUndefined();
  });
});

describe("stored selectors without a view", () => {
  it("measures pixel selectors in pixels, voxel ones through the series' geometry", () => {
    const box = pixel({ type: "Box", min: [0, 0], max: [4, 3] });
    expect(measureSelector("box", box, null)?.area).toEqual({ value: 12, unit: "px2" });
    const line = lps({
      type: "LineString",
      coordinates: [
        [0, 0, 0],
        [3, 4, 0],
      ],
    });
    expect(measureSelector("line", line, null)?.length).toEqual({ value: 5, unit: "mm" });
    const voxels: Selector = {
      space: "voxel",
      frameOfReference: "series",
      geometry: { type: "Box", min: [0, 0, 2], max: [10, 20, 2] },
    };
    expect(measureSelector("box", voxels, null)).toBeUndefined();
    const volume = {
      dimensions: [64, 64, 20],
      spacing: [0.5, 0.5, 2],
      origin: [0, 0, 0],
      direction: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    } as VolumeGeometry;
    // 5 × 10 mm on one slice.
    expect(measureSelector("box", voxels, volume)?.area).toEqual({ value: 50, unit: "mm2" });
    const mesh = { space: "mesh", geometry: { type: "VertexSet", indices: [1, 2] } } as Selector;
    expect(measureSelector("point", mesh, null)).toBeUndefined();
  });
});
