/**
 * Measurements of shapes (`common/v1` `Measurements`): lengths, angles, areas, volumes and
 * image values, computed from a selector placed in the world. Pure, so each formula is
 * unit-tested; the overlay measures a shape when the reader draws or edits it, and the host keeps
 * the values in its body.
 *
 * World units are millimetres where the view's world is the patient's or the image has a pixel
 * spacing (`spacing`); on a picture without one they are pixels, which a known-length calibration
 * turns into millimetres (`calibration`), or which stay pixels (`pixels`). On an ultrasound image
 * a shape inside a calibrated region measures through that region's physical deltas
 * (`region`).
 */
import type { ShapeKind } from "@yggdrasil/plugin-api";
import type {
  Measurements,
  Quantity,
  Selector,
  UltrasoundRegion,
  VolumeGeometry,
} from "@yggdrasil/specs";
import { cross, dot, norm, sub, type Vec3 } from "./geometry.ts";
import {
  type Coords,
  ellipsePoints,
  lpsCoords,
  orientedCorners,
  type P,
  voxelCoords,
} from "./shapeKinds.ts";
import type { PixelFrame } from "./shapes.ts";

/** How world units become the stored units. */
export interface Scale {
  readonly kind: "spacing" | "calibration" | "region" | "pixels";
  /** Millimetres per world unit (`calibration`: the image's mm per pixel); 1 otherwise. */
  readonly factor: number;
}

export const SPACING: Scale = { kind: "spacing", factor: 1 };
export const PIXELS: Scale = { kind: "pixels", factor: 1 };

/** A picture's scale: its calibration's mm per pixel, else pixels. */
export function pictureScale(mmPerPixel: number | undefined): Scale {
  return mmPerPixel !== undefined && mmPerPixel > 0
    ? { kind: "calibration", factor: mmPerPixel }
    : PIXELS;
}

/** Where a shape's values come from (`ROI statistics` and probes). */
export interface ValueSource {
  /** `HU` on CT, else `1`. */
  readonly unit: "HU" | "1";
  /** The image on screen as a pixel grid (stacks): the value at a column and row. */
  readonly pixels?: {
    readonly frame: PixelFrame;
    readonly at: (column: number, row: number) => number | undefined;
  };
  /** Otherwise the value at a world position, sampled every `step` millimetres (volumes). */
  readonly world?: { readonly at: (world: Vec3) => number | undefined; readonly step: number };
  /** The image's value range, its highest value less its lowest; undefined: not known. */
  readonly span?: number | undefined;
}

/** Rounded for storage: six significant digits, which no viewer measures beyond. */
export const round = (value: number) => (value === 0 ? 0 : Number(value.toPrecision(6)));

const quantity = (value: number, unit: Quantity["unit"]): Quantity => ({
  value: round(value),
  unit,
});

const lengthOf = (points: readonly Vec3[]) => {
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    sum += norm(sub(points[i] as Vec3, points[i - 1] as Vec3));
  }
  return sum;
};

/** The angle between two vectors, in degrees (0–180). */
export function angleBetween(a: Vec3, b: Vec3): number {
  const value = Math.atan2(norm(cross(a, b)), dot(a, b));
  return (value * 180) / Math.PI;
}

/** A Cobb angle: the angle between two lines' directions, folded to 0–90 degrees. */
export function cobbAngle(first: readonly Vec3[], second: readonly Vec3[]): number {
  const a = sub(first[1] as Vec3, first[0] as Vec3);
  const b = sub(second[1] as Vec3, second[0] as Vec3);
  const angle = angleBetween(a, b);
  return angle > 90 ? 180 - angle : angle;
}

/** The area of a planar ring in 3D (Newell's method). */
export function ringArea(ring: readonly Vec3[]): number {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i] as Vec3;
    const b = ring[(i + 1) % ring.length] as Vec3;
    x += (a[1] - b[1]) * (a[2] + b[2]);
    y += (a[2] - b[2]) * (a[0] + b[0]);
    z += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return Math.hypot(x, y, z) / 2;
}

/** A shape's geometry with world positions, which measurements read. */
export type WorldShape =
  | { readonly type: "Point"; readonly at: Vec3 }
  | { readonly type: "Box"; readonly corner: Vec3; readonly edges: readonly Vec3[] }
  | { readonly type: "Polygon"; readonly rings: readonly (readonly Vec3[])[] }
  | { readonly type: "Lines"; readonly lines: readonly (readonly Vec3[])[] }
  | {
      readonly type: "Ellipse" | "OrientedBox";
      readonly center: Vec3;
      /** The semi-axes or half-extents as world offsets (conjugate on anisotropic pixels). */
      readonly axes: readonly Vec3[];
    };

/** A selector's geometry in the world, through its coordinates. */
export function worldShape(selector: Selector, coords: Coords): WorldShape | undefined {
  const geometry = selector.geometry;
  if (!geometry) return undefined;
  const at = (p: P) => coords.toWorld(p);
  const offset = (c: P, v: P) => sub(at(c.map((x, i) => x + (v[i] ?? 0))), at(c));
  switch (geometry.type) {
    case "Point":
      return { type: "Point", at: at(geometry.coordinates) };
    case "Box": {
      const min: P = geometry.min;
      const max: P = geometry.max;
      const edges = min
        .map((low, axis) => {
          const step = min.map((_, i) => (i === axis ? (max[axis] ?? low) - low : 0));
          return offset(min, step);
        })
        .filter((edge) => norm(edge) > 0);
      return { type: "Box", corner: at(min), edges };
    }
    case "Polygon":
      return {
        type: "Polygon",
        rings: (geometry.coordinates as readonly (readonly P[])[]).map((ring) =>
          ring.slice(0, -1).map(at),
        ),
      };
    case "LineString":
      return { type: "Lines", lines: [(geometry.coordinates as readonly P[]).map(at)] };
    case "MultiLineString":
      return {
        type: "Lines",
        lines: (geometry.coordinates as readonly (readonly P[])[]).map((line) => line.map(at)),
      };
    case "Ellipse":
    case "OrientedBox": {
      const center: P = geometry.center;
      return {
        type: geometry.type,
        center: at(center),
        axes: (geometry.axes as readonly P[]).map((axis) => offset(center, axis)),
      };
    }
  }
}

/** Lengths, angles, areas and volumes of a shape of `kind` (no image values). */
export function measure(kind: ShapeKind, shape: WorldShape, scale: Scale): Measurements {
  const f = scale.factor;
  const pixels = scale.kind === "pixels";
  const length = (value: number) => quantity(value * f, pixels ? "px" : "mm");
  const area = (value: number) => quantity(value * f * f, pixels ? "px2" : "mm2");
  const volume = (value: number) => quantity(value * f * f * f, "mm3");
  const out: Record<string, unknown> = {};
  if (shape.type === "Lines") {
    const [first = [], second = []] = shape.lines;
    if (kind === "angle" && first.length === 3) {
      const [a, v, b] = first as [Vec3, Vec3, Vec3];
      out.angle = quantity(angleBetween(sub(a, v), sub(b, v)), "deg");
    } else if (kind === "cobb" && first.length >= 2 && second.length >= 2) {
      out.angle = quantity(cobbAngle(first, second), "deg");
    } else if (kind === "bidirectional") {
      out.longAxis = length(lengthOf(first));
      out.shortAxis = length(lengthOf(second));
    } else {
      out.length = length(shape.lines.reduce((sum, line) => sum + lengthOf(line), 0));
    }
  } else if (shape.type === "Polygon") {
    const [outer = [], ...holes] = shape.rings;
    out.area = area(ringArea(outer) - holes.reduce((sum, hole) => sum + ringArea(hole), 0));
    out.perimeter = length(lengthOf([...outer, outer[0] as Vec3]));
  } else if (shape.type === "Box") {
    const [a, b, c] = shape.edges;
    if (a && b && !c) {
      out.area = area(norm(cross(a, b)));
      out.perimeter = length(2 * (norm(a) + norm(b)));
    } else if (a && b && c && !pixels) {
      out.volume = volume(Math.abs(dot(cross(a, b), c)));
    }
  } else if (shape.type === "Ellipse") {
    const [a, b] = shape.axes as [Vec3, Vec3];
    out.area = area(Math.PI * norm(cross(a, b)));
    const ring = ellipsePoints(shape.center, [a, b], 360) as unknown as Vec3[];
    out.perimeter = length(lengthOf([...ring, ring[0] as Vec3]));
  } else if (shape.type === "OrientedBox") {
    const [a, b, c] = shape.axes as [Vec3, Vec3, Vec3 | undefined];
    out.area = area(4 * norm(cross(a, b)));
    out.perimeter = length(4 * (norm(a) + norm(b)));
    if (c && !pixels) out.volume = volume(8 * Math.abs(dot(cross(a, b), c)));
  }
  const hasLength = Object.values(out).some(
    (q) => (q as Quantity).unit !== "deg" && (q as Quantity).unit !== undefined,
  );
  return { ...(hasLength && { scale: scale.kind }), ...(out as Measurements) };
}

/**
 * A stored selector measured without a view, for a shape stored without measurements (drawn
 * before its client measured shapes): pixel and slide selectors in pixels (no calibration or
 * pixel spacing is applied), patient selectors in millimetres, voxel selectors through the
 * series' geometry (`volume`; none without it). Mesh selectors have no measurements.
 */
export function measureSelector(
  kind: ShapeKind,
  selector: Selector,
  volume: VolumeGeometry | null,
): Measurements | undefined {
  let coords: Coords | null = null;
  let scale = SPACING;
  if (selector.space === "pixel" || selector.space === "slide") {
    coords = {
      dims: 2,
      toWorld: (p) => [p[0] ?? 0, p[1] ?? 0, 0],
      fromWorld: (w) => [w[0], w[1]],
      make: () => selector,
    };
    scale = PIXELS;
  } else if (selector.space === "voxel") {
    coords = volume ? voxelCoords(volume) : null;
  } else if (selector.space !== "mesh") {
    coords = lpsCoords(selector.frameOfReference);
  }
  const shape = coords ? worldShape(selector, coords) : undefined;
  return shape ? measure(kind, shape, scale) : undefined;
}

/** The outline a shape's image values are read inside, in world positions, if it has an area. */
export function outlineOf(shape: WorldShape): Vec3[][] | undefined {
  if (shape.type === "Polygon") return shape.rings.map((ring) => [...ring]);
  if (shape.type === "Ellipse") {
    return [ellipsePoints(shape.center, shape.axes, 128) as unknown as Vec3[]];
  }
  if (shape.type === "OrientedBox") {
    return [orientedCorners(shape.center, shape.axes) as unknown as Vec3[]];
  }
  if (shape.type === "Box" && shape.edges.length === 2) {
    const [a, b] = shape.edges as [Vec3, Vec3];
    const o = shape.corner;
    return [
      [
        o,
        [o[0] + a[0], o[1] + a[1], o[2] + a[2]],
        [o[0] + a[0] + b[0], o[1] + a[1] + b[1], o[2] + a[2] + b[2]],
        [o[0] + b[0], o[1] + b[1], o[2] + b[2]],
      ],
    ];
  }
  return undefined;
}

/** Whether a 2D point lies inside rings (even-odd: holes excluded). */
export function insideRings(
  x: number,
  y: number,
  rings: readonly (readonly (readonly [number, number])[])[],
) {
  let within = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i] as readonly [number, number];
      const [xj, yj] = ring[j] as readonly [number, number];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
    }
  }
  return within;
}

/** At most this many pixels or samples are read for one shape. */
export const MAX_SAMPLES = 4_000_000;

/** The mean, population SD, min and max of values. */
export function statistics(values: readonly number[]): {
  mean: number;
  sd: number;
  min: number;
  max: number;
} {
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const mean = sum / values.length;
  let squares = 0;
  for (const v of values) squares += (v - mean) * (v - mean);
  return { mean, sd: Math.sqrt(squares / values.length), min, max };
}

/**
 * The image values inside an outline (ROI statistics): on a pixel grid, every pixel whose centre
 * lies inside; in a volume, the plane sampled every `step` millimetres from the outline's corner.
 * `plane` gives the screen axes the outline is flattened on (its own plane).
 */
export function sampleInside(
  rings: readonly (readonly Vec3[])[],
  source: ValueSource,
  plane: { readonly right: Vec3; readonly up: Vec3 },
): number[] {
  const values: number[] = [];
  if (source.pixels) {
    const { frame, at } = source.pixels;
    const flat = rings.map((ring) => ring.map((p) => frame.fromWorld(p)));
    const all = flat.flat();
    if (all.length === 0) return values;
    const x0 = Math.ceil(Math.min(...all.map((p) => p[0])));
    const x1 = Math.floor(Math.max(...all.map((p) => p[0])));
    const y0 = Math.ceil(Math.min(...all.map((p) => p[1])));
    const y1 = Math.floor(Math.max(...all.map((p) => p[1])));
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_SAMPLES) return values;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!insideRings(x, y, flat)) continue;
        const value = at(x, y);
        if (value !== undefined && Number.isFinite(value)) values.push(value);
      }
    }
    return values;
  }
  if (!source.world || !(source.world.step > 0)) return values;
  const anchor = rings[0]?.[0];
  if (!anchor) return values;
  const local = (p: Vec3): [number, number] => {
    const d = sub(p, anchor);
    return [dot(d, plane.right), dot(d, plane.up)];
  };
  const flat = rings.map((ring) => ring.map(local));
  const all = flat.flat();
  const { step, at } = source.world;
  const u0 = Math.min(...all.map((p) => p[0]));
  const u1 = Math.max(...all.map((p) => p[0]));
  const v0 = Math.min(...all.map((p) => p[1]));
  const v1 = Math.max(...all.map((p) => p[1]));
  if (((u1 - u0) / step + 1) * ((v1 - v0) / step + 1) > MAX_SAMPLES) return values;
  for (let v = v0 + step / 2; v < v1; v += step) {
    for (let u = u0 + step / 2; u < u1; u += step) {
      if (!insideRings(u, v, flat)) continue;
      const world: Vec3 = [
        anchor[0] + u * plane.right[0] + v * plane.up[0],
        anchor[1] + u * plane.right[1] + v * plane.up[1],
        anchor[2] + u * plane.right[2] + v * plane.up[2],
      ];
      const value = at(world);
      if (value !== undefined && Number.isFinite(value)) values.push(value);
    }
  }
  return values;
}

/** The kinds whose areas carry ROI statistics. */
const AREAS: ReadonlySet<ShapeKind> = new Set([
  "box",
  "polygon",
  "freehand",
  "ellipse",
  "oriented-box",
]);

/**
 * Everything measured on a shape: {@link measure}, then for a probe the value under it and for
 * an area the statistics of the values inside (when the view can read values).
 */
export function measureAll(
  kind: ShapeKind,
  shape: WorldShape,
  scale: Scale,
  source: ValueSource | null,
  plane: { readonly right: Vec3; readonly up: Vec3 },
): Measurements {
  const result: Record<string, unknown> = { ...measure(kind, shape, scale) };
  if (!source) return result as Measurements;
  if (kind === "probe" && shape.type === "Point") {
    let value: number | undefined;
    if (source.pixels) {
      const [x, y] = source.pixels.frame.fromWorld(shape.at);
      value = source.pixels.at(Math.round(x), Math.round(y));
    } else value = source.world?.at(shape.at);
    if (value !== undefined && Number.isFinite(value)) result.value = quantity(value, source.unit);
  } else if (AREAS.has(kind)) {
    const outline = outlineOf(shape);
    const values = outline ? sampleInside(outline, source, plane) : [];
    if (values.length > 0) {
      const { mean, sd, min, max } = statistics(values);
      result.mean = quantity(mean, source.unit);
      result.sd = quantity(sd, source.unit);
      result.min = quantity(min, source.unit);
      result.max = quantity(max, source.unit);
      result.samples = values.length;
    }
  }
  return result as Measurements;
}

/** The quantities shown for a kind, in order (the panel and the overlay's caption). */
export const SHOWN: Readonly<Record<ShapeKind, readonly (keyof Measurements)[]>> = {
  point: [],
  probe: ["value"],
  box: ["area", "volume", "mean", "sd"],
  polygon: ["area", "mean", "sd"],
  freehand: ["area", "mean", "sd"],
  line: ["length"],
  polyline: ["length"],
  angle: ["angle"],
  cobb: ["angle"],
  bidirectional: ["longAxis", "shortAxis"],
  ellipse: ["area", "mean", "sd"],
  "oriented-box": ["area", "volume"],
  "mesh-region": [],
};

// --- Ultrasound regions ------------------------------------------------------------------

/** Physical Units X and Y Direction code of centimetres (PS3.3 C.8.5.5.1.15). */
const CENTIMETRES = 3;
/** Region Spatial Format code of a 2D image (tissue or flow). */
const SPATIAL_2D = 1;

/** Whether an ultrasound region measures lengths: a 2D region in centimetres both ways. */
export function calibratedRegion(region: UltrasoundRegion): boolean {
  return (
    region.spatialFormat === SPATIAL_2D &&
    region.unitsX === CENTIMETRES &&
    region.unitsY === CENTIMETRES &&
    (region.deltaX ?? 0) > 0 &&
    (region.deltaY ?? 0) > 0
  );
}

/** Every position of a shape: its points, vertices, corners and axes' ends. */
function shapePoints(shape: WorldShape): Vec3[] {
  switch (shape.type) {
    case "Point":
      return [shape.at];
    case "Polygon":
      return shape.rings.flat();
    case "Lines":
      return shape.lines.flat();
    default:
      return outlineOf(shape)?.flat() ?? [];
  }
}

/**
 * The calibrated ultrasound region a shape in pixel coordinates (`[x, y]` of the image, the centre
 * of the top-left pixel at 0) lies in entirely, the first in the scanner's order; none when it
 * crosses a region's edge or lies outside every calibrated one.
 */
export function regionOf(
  regions: readonly UltrasoundRegion[] | undefined,
  pixelShape: WorldShape,
): UltrasoundRegion | undefined {
  const points = shapePoints(pixelShape);
  if (points.length === 0) return undefined;
  return regions?.find(
    (region) =>
      calibratedRegion(region) &&
      points.every(
        ([x, y]) =>
          x >= region.x0 - 0.5 &&
          x <= region.x1 + 0.5 &&
          y >= region.y0 - 0.5 &&
          y <= region.y1 + 0.5,
      ),
  );
}

/** Coordinates of a pixel selector scaled by `sx` and `sy` (no view involved). */
function scaledCoords(base: Coords, sx: number, sy: number): Coords {
  return {
    ...base,
    toWorld: (p) => [(p[0] ?? 0) * sx, (p[1] ?? 0) * sy, 0],
    fromWorld: ([x, y]) => [x / sx, y / sy],
  };
}

export const REGION: Scale = { kind: "region", factor: 1 };

/**
 * What a shape of `kind` with pixel selector `selector` measures in the calibrated ultrasound
 * region it lies in: lengths and areas in millimetres through the region's Physical Delta
 * X and Y (centimetres per pixel; anisotropic pixels allowed), angles in that physical space.
 * Undefined when it lies in no calibrated region.
 */
export function regionMeasures(
  kind: ShapeKind,
  selector: Selector,
  regions: readonly UltrasoundRegion[] | undefined,
  base: Coords,
): Measurements | undefined {
  if (selector.space !== "pixel" || !regions) return undefined;
  const inPixels = worldShape(selector, scaledCoords(base, 1, 1));
  const region = inPixels && regionOf(regions, inPixels);
  if (!region) return undefined;
  const shape = worldShape(
    selector,
    scaledCoords(base, (region.deltaX ?? 0) * 10, (region.deltaY ?? 0) * 10),
  );
  return shape && measure(kind, shape, REGION);
}
