/**
 * Shapes between selectors and the screen (spec §6, `specs/annotation/selectors-v1`): which
 * shapes a view shows, where their outlines and handles lie in world space, and the selectors that
 * drawing and editing produce. Pure, so the round trips are unit-tested; `ShapeOverlay.tsx` does
 * the screen side through the viewport.
 *
 * Two spaces: `pixel` (a stored image's column and row, `[0, 0]` the centre of the top-left pixel)
 * through the image's {@link PixelFrame}, and `patient-LPS` (millimetres), which is the viewports'
 * world space.
 */
import type { GeometryType, ViewerAsset } from "@yggdrasil/plugin-api";
import type {
  PatientLpsSelector,
  PixelSelector,
  Polygon2D,
  Polygon3D,
  Selector,
} from "@yggdrasil/specs";
import { dot, norm, scaled, sub, type Vec3 } from "./geometry.ts";

export type Vec2 = readonly [number, number];

/** A stored image's pixel coordinates and the world, both ways (the image on screen). */
export interface PixelFrame {
  toWorld(pixel: Vec2): Vec3;
  fromWorld(world: Vec3): Vec2;
}

/** What a view shows: its plane, the screen axes on it, and half the slice spacing along it. */
export interface ViewPlane {
  /** A point on the plane (the focal point). */
  readonly origin: Vec3;
  readonly normal: Vec3;
  /** World directions of the screen's right and up. */
  readonly right: Vec3;
  readonly up: Vec3;
  /** Shapes this far from the plane (mm) are on the slice shown. */
  readonly half: number;
}

/** Selector-space coordinates: 2 for pixel selectors, 3 for patient-LPS ones. */
export type SpacePoint = readonly number[];

/** Directions closer than this to an axis count as along it. */
const ALIGNED = 1 - 1e-3;

/** A shape as one view shows it. */
export interface ViewShape {
  readonly geometry: GeometryType;
  /** Outline rings in world space, without the closing position (one point for a point). */
  readonly rings: readonly (readonly Vec3[])[];
  /** Points the reader can drag, in world space: a point, a box's corners, a polygon's vertices. */
  readonly handles: readonly Vec3[];
  /** The selector after handle `index` moved to world position `world` (on the view's plane). */
  moveHandle(index: number, world: Vec3): Selector;
  /** The selector after the whole shape moved by the world offset from `from` to `to`. */
  translate(from: Vec3, to: Vec3): Selector;
  /** The centre handle, in world space: moving it moves the whole shape (a point is its own). */
  readonly centre: Vec3;
  /**
   * The selector without polygon vertex `index` (counted over every ring), or undefined when that
   * is not valid: not a polygon, or the ring would keep fewer than three vertices.
   */
  removeVertex(index: number): Selector | undefined;
  /**
   * The polygon with one more hole through `ring` (world positions on the view's plane), or
   * undefined when the hole is not valid: not a polygon, fewer than three vertices, no area, a ring
   * crossing itself, or not inside the outer ring and apart from the other holes.
   */
  withHole(ring: readonly Vec3[]): Selector | undefined;
}

/** A handle of a shape: a vertex or corner (its index), or the centre (the whole shape). */
export type HandleRef = number | "centre";

/** The selector after handle `handle` of `shape` was moved to world position `to` (a click). */
export function moveTo(shape: ViewShape, handle: HandleRef, to: Vec3): Selector {
  if (handle === "centre" || shape.geometry === "Point") return shape.translate(shape.centre, to);
  return shape.moveHandle(handle, to);
}

/** The selector after handle `handle` of `shape` moved by the world offset `by` (a key press). */
export function nudge(shape: ViewShape, handle: HandleRef, by: Vec3): Selector {
  const from = handle === "centre" ? shape.centre : (shape.handles[handle] ?? shape.centre);
  return moveTo(shape, handle, [from[0] + by[0], from[1] + by[1], from[2] + by[2]]);
}

/** The axis (0, 1, 2) a unit direction lies along, if any. */
export function axisOf(direction: Vec3): 0 | 1 | 2 | undefined {
  const index = direction.findIndex((c) => Math.abs(c) >= ALIGNED);
  return index < 0 ? undefined : (index as 0 | 1 | 2);
}

/** Newell's normal of a ring; zero for a degenerate one. */
function ringNormal(ring: readonly Vec3[]): Vec3 {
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
  return [x, y, z];
}

/** Twice the signed area of a 2D ring (positive when counterclockwise). */
function area2(ring: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i] as Vec2;
    const b = ring[(i + 1) % ring.length] as Vec2;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum;
}

/** Whether `p` lies inside a 2D ring (even-odd rule). */
function inside(p: Vec2, ring: readonly Vec2[]): boolean {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as Vec2;
    const [xj, yj] = ring[j] as Vec2;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      within = !within;
    }
  }
  return within;
}

const orient = (a: Vec2, b: Vec2, c: Vec2) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** Whether segments `ab` and `cd` cross or touch. */
function segmentsMeet(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const [d1, d2, d3, d4] = [orient(c, d, a), orient(c, d, b), orient(a, b, c), orient(a, b, d)];
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  const on = (p: Vec2, q: Vec2, r: Vec2) =>
    Math.min(p[0], q[0]) <= r[0] &&
    r[0] <= Math.max(p[0], q[0]) &&
    Math.min(p[1], q[1]) <= r[1] &&
    r[1] <= Math.max(p[1], q[1]);
  return (
    (d1 === 0 && on(c, d, a)) ||
    (d2 === 0 && on(c, d, b)) ||
    (d3 === 0 && on(a, b, c)) ||
    (d4 === 0 && on(a, b, d))
  );
}

const edges = (ring: readonly Vec2[]): [Vec2, Vec2][] =>
  ring.map((p, i) => [p, ring[(i + 1) % ring.length] as Vec2]);

/** Whether a 2D ring crosses itself (edges that are not neighbours meet). */
function selfCrossing(ring: readonly Vec2[]): boolean {
  const all = edges(ring);
  const n = all.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [a, b] = all[i] as [Vec2, Vec2];
      const [c, d] = all[j] as [Vec2, Vec2];
      if (segmentsMeet(a, b, c, d)) return true;
    }
  }
  return false;
}

/**
 * Whether `hole` (2D, open) may be cut into the polygon of open rings `rings` (the outer ring
 * first): at least three vertices and some area, not crossing itself, strictly inside the outer
 * ring, and apart from the other holes (no edges meeting, neither inside the other).
 */
export function holeFits(rings: readonly (readonly Vec2[])[], hole: readonly Vec2[]): boolean {
  const [outer, ...holes] = rings;
  if (!outer || outer.length < 3 || hole.length < 3) return false;
  if (Math.abs(area2(hole)) < 1e-9 || selfCrossing(hole)) return false;
  if (!hole.every((p) => inside(p, outer))) return false;
  for (const ring of rings) {
    for (const [a, b] of edges(ring)) {
      if (edges(hole).some(([c, d]) => segmentsMeet(a, b, c, d))) return false;
    }
  }
  return !holes.some(
    (other) => other.some((p) => inside(p, hole)) || hole.some((p) => inside(p, other)),
  );
}

/** `hole` wound against `outer` (GeoJSON: holes turn the other way). */
function wound<T>(hole: readonly T[], flat: readonly Vec2[], outer: readonly Vec2[]): T[] {
  return Math.sign(area2(flat)) === Math.sign(area2(outer)) ? [...hole].reverse() : [...hole];
}

/** Rings, closed, without vertex `index` (counted over every ring); undefined below three. */
function withoutVertex<T extends readonly number[]>(
  rings: readonly (readonly T[])[],
  index: number,
): number[][][] | undefined {
  let start = 0;
  let found = false;
  const result: number[][][] = [];
  for (const ring of rings) {
    const local = index - start;
    start += ring.length;
    if (local < 0 || local >= ring.length) {
      result.push(closed(ring.map((p) => [...p])));
      continue;
    }
    if (ring.length - 1 < 3) return undefined;
    found = true;
    result.push(closed(ring.filter((_, i) => i !== local).map((p) => [...p])));
  }
  return found ? result : undefined;
}

/** The mean of some points (a polygon's centre handle). */
function mean(points: readonly Vec3[]): Vec3 {
  const sum = points.reduce<Vec3>((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]);
  return points.length > 0 ? scaled(sum, 1 / points.length) : [0, 0, 0];
}

/** A ring without its closing position. */
const open = <T>(ring: readonly T[]): T[] => ring.slice(0, -1);
/** A ring closed again. */
const closed = <T>(ring: readonly T[]): T[] => (ring.length > 0 ? [...ring, ring[0] as T] : []);
const distance = (point: Vec3, plane: ViewPlane) =>
  Math.abs(dot(sub(point, plane.origin), plane.normal));

function pixelSelector(frame: number, geometry: PixelSelector["geometry"]): PixelSelector {
  return { space: "pixel", ...(frame > 0 && { frame }), geometry };
}

function lpsSelector(frameOfReference: string, geometry: PatientLpsSelector["geometry"]): Selector {
  return { space: "patient-LPS", frameOfReference, geometry };
}

/**
 * How a view shows `selector`, or undefined when it does not: a pixel selector needs the frame of
 * the image it lies on (the caller checks it is the image on screen); a patient-LPS shape shows on
 * the slice it lies in, a point within `half` of the plane, a box when the plane is perpendicular
 * to one of its axes and crosses it, a polygon when it lies in the plane.
 */
export function viewShape(
  selector: Selector,
  plane: ViewPlane,
  pixels: PixelFrame | null,
): ViewShape | undefined {
  if (selector.space === "pixel") {
    return pixels && selector.geometry
      ? pixelShape(selector.geometry, selector.frame ?? 0, pixels)
      : undefined;
  }
  if (selector.space !== "patient-LPS") return undefined;
  return lpsShape(selector, plane);
}

function pixelShape(
  geometry: NonNullable<PixelSelector["geometry"]>,
  frame: number,
  pixels: PixelFrame,
): ViewShape {
  const world = (p: Vec2) => pixels.toWorld(p);
  const local = (w: Vec3): Vec2 => pixels.fromWorld(w);
  const shift = (from: Vec3, to: Vec3) => {
    const [a, b] = [local(from), local(to)];
    return (p: Vec2): Vec2 => [p[0] + b[0] - a[0], p[1] + b[1] - a[1]];
  };
  if (geometry.type === "Point") {
    const point = geometry.coordinates;
    return {
      geometry: "Point",
      rings: [[world(point)]],
      handles: [world(point)],
      moveHandle: (_, to) => pixelSelector(frame, { type: "Point", coordinates: [...local(to)] }),
      translate: (from, to) =>
        pixelSelector(frame, { type: "Point", coordinates: [...shift(from, to)(point)] }),
      centre: world(point),
      removeVertex: () => undefined,
      withHole: () => undefined,
    };
  }
  if (geometry.type === "Box") {
    const corners = boxCorners2d(geometry.min, geometry.max);
    return {
      geometry: "Box",
      rings: [corners.map(world)],
      handles: corners.map(world),
      moveHandle: (index, to) => {
        const opposite = corners[(index + 2) % 4] as Vec2;
        return pixelSelector(frame, { type: "Box", ...bounds2d(local(to), opposite) });
      },
      translate: (from, to) => {
        const move = shift(from, to);
        return pixelSelector(frame, {
          type: "Box",
          min: [...move(geometry.min)],
          max: [...move(geometry.max)],
        });
      },
      centre: world([
        (geometry.min[0] + geometry.max[0]) / 2,
        (geometry.min[1] + geometry.max[1]) / 2,
      ]),
      removeVertex: () => undefined,
      withHole: () => undefined,
    };
  }
  const rings = geometry.coordinates.map((ring) => open(ring));
  const flat = rings.flat();
  const plain = (ring: readonly (readonly number[])[]): Vec2[] =>
    ring.map((p) => [p[0] ?? 0, p[1] ?? 0]);
  return {
    geometry: "Polygon",
    rings: rings.map((ring) => ring.map(world)),
    handles: flat.map(world),
    moveHandle: (index, to) => pixelSelector(frame, polygon2d(moveVertex(rings, index, local(to)))),
    translate: (from, to) => {
      const move = shift(from, to);
      return pixelSelector(
        frame,
        polygon2d(rings.map((ring) => closed(ring.map(move)).map((p) => [...p]))),
      );
    },
    centre: world(
      (() => {
        const outer = plain(rings[0] ?? []);
        const n = Math.max(outer.length, 1);
        return [
          outer.reduce((a, p) => a + p[0], 0) / n,
          outer.reduce((a, p) => a + p[1], 0) / n,
        ] as Vec2;
      })(),
    ),
    removeVertex: (index) => {
      const rest = withoutVertex(rings, index);
      return rest && pixelSelector(frame, polygon2d(rest));
    },
    withHole: (ring) => {
      const hole = ring.map(local);
      if (!holeFits(rings.map(plain), hole)) return undefined;
      const cut = wound(hole, hole, plain(rings[0] ?? []));
      return pixelSelector(
        frame,
        polygon2d([
          ...rings.map((r) => closed(r.map((p) => [...p]))),
          closed(cut.map((p) => [...p])),
        ]),
      );
    },
  };
}

/** A polygon geometry from closed rings (the schema's tuple types need the cast). */
const polygon2d = (rings: readonly (readonly number[])[][]) =>
  ({ type: "Polygon", coordinates: rings }) as unknown as Polygon2D;
const polygon3d = (rings: readonly (readonly number[])[][]) =>
  ({ type: "Polygon", coordinates: rings }) as unknown as Polygon3D;

/** Rings, closed, with vertex `index` (counted over every ring) moved to `point`. */
function moveVertex<T extends readonly number[]>(
  rings: readonly (readonly T[])[],
  index: number,
  point: T,
): number[][][] {
  let start = 0;
  return rings.map((ring) => {
    const moved = ring.map((p, i) => [...(start + i === index ? point : p)]);
    start += ring.length;
    return closed(moved);
  });
}

function boxCorners2d(min: readonly number[], max: readonly number[]): Vec2[] {
  const [x0 = 0, y0 = 0] = min;
  const [x1 = 0, y1 = 0] = max;
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

function bounds2d(a: Vec2, b: Vec2): { min: [number, number]; max: [number, number] } {
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1])],
  };
}

function lpsShape(selector: PatientLpsSelector, plane: ViewPlane): ViewShape | undefined {
  const { geometry, frameOfReference } = selector;
  const make = (g: PatientLpsSelector["geometry"]) => lpsSelector(frameOfReference, g);
  const offset = (from: Vec3, to: Vec3) => sub(to, from);
  const moved = (p: readonly number[], d: Vec3): number[] => [
    (p[0] ?? 0) + d[0],
    (p[1] ?? 0) + d[1],
    (p[2] ?? 0) + d[2],
  ];
  if (geometry.type === "Point") {
    const point = geometry.coordinates as Vec3;
    if (distance(point, plane) > plane.half) return undefined;
    return {
      geometry: "Point",
      rings: [[point]],
      handles: [point],
      moveHandle: (_, to) => make({ type: "Point", coordinates: [...to] }),
      translate: (from, to) =>
        make({
          type: "Point",
          coordinates: moved(point, offset(from, to)) as [number, number, number],
        }),
      centre: point,
      removeVertex: () => undefined,
      withHole: () => undefined,
    };
  }
  if (geometry.type === "Box") {
    const k = axisOf(plane.normal);
    if (k === undefined) return undefined;
    const { min, max } = geometry;
    const at = plane.origin[k];
    if (at < min[k] - plane.half || at > max[k] + plane.half) return undefined;
    const [a, b] = ([0, 1, 2] as const).filter((axis) => axis !== k) as [0 | 1 | 2, 0 | 1 | 2];
    const level = Math.min(Math.max(at, min[k]), max[k]);
    const corner = (u: number, v: number): Vec3 => {
      const p: [number, number, number] = [0, 0, 0];
      p[a] = u;
      p[b] = v;
      p[k] = level;
      return p;
    };
    const corners = [
      corner(min[a], min[b]),
      corner(max[a], min[b]),
      corner(max[a], max[b]),
      corner(min[a], max[b]),
    ];
    return {
      geometry: "Box",
      rings: [corners],
      handles: corners,
      moveHandle: (index, to) => {
        const opposite = corners[(index + 2) % 4] as Vec3;
        const lo = [...min] as [number, number, number];
        const hi = [...max] as [number, number, number];
        for (const axis of [a, b]) {
          lo[axis] = Math.min(to[axis], opposite[axis]);
          hi[axis] = Math.max(to[axis], opposite[axis]);
        }
        return make({ type: "Box", min: lo, max: hi });
      },
      translate: (from, to) => {
        const d = offset(from, to);
        return make({
          type: "Box",
          min: moved(min, d) as [number, number, number],
          max: moved(max, d) as [number, number, number],
        });
      },
      centre: scaled(
        [
          (corners[0] as Vec3)[0] + (corners[2] as Vec3)[0],
          (corners[0] as Vec3)[1] + (corners[2] as Vec3)[1],
          (corners[0] as Vec3)[2] + (corners[2] as Vec3)[2],
        ],
        0.5,
      ),
      removeVertex: () => undefined,
      withHole: () => undefined,
    };
  }
  const rings = geometry.coordinates.map((ring) => open(ring as readonly Vec3[]));
  const outer = rings[0] ?? [];
  const normal = ringNormal(outer);
  const length = norm(normal);
  if (length === 0 || Math.abs(dot(normal, plane.normal)) / length < ALIGNED) return undefined;
  if (rings.some((ring) => ring.some((p) => distance(p, plane) > plane.half))) return undefined;
  return {
    geometry: "Polygon",
    rings,
    handles: rings.flat(),
    moveHandle: (index, to) => make(polygon3d(moveVertex(rings, index, to))),
    translate: (from, to) => {
      const d = offset(from, to);
      return make(polygon3d(rings.map((ring) => closed(ring.map((p) => moved(p, d))))));
    },
    centre: mean(outer),
    removeVertex: (index) => {
      const rest = withoutVertex(rings, index);
      return rest && make(polygon3d(rest));
    },
    withHole: (ring) => {
      // On the polygon's own plane, in the view's screen axes.
      const unitNormal = scaled(normal, 1 / length);
      const anchor = outer[0] as Vec3;
      const onPlane = ring.map((p) => sub(p, scaled(unitNormal, dot(sub(p, anchor), unitNormal))));
      const flatten = (r: readonly Vec3[]): Vec2[] =>
        r.map((p) => [dot(p, plane.right), dot(p, plane.up)]);
      const hole = flatten(onPlane);
      if (!holeFits(rings.map(flatten), hole)) return undefined;
      const cut = wound(onPlane, hole, flatten(outer));
      return make(
        polygon3d([
          ...rings.map((r) => closed(r.map((p) => [...p]))),
          closed(cut.map((p) => [...p])),
        ]),
      );
    },
  };
}

/** Where new shapes go in a view: the space of their selectors. */
export type DrawSpace =
  | { readonly space: "pixel"; readonly frame: number; readonly pixels: PixelFrame }
  | { readonly space: "patient-LPS"; readonly frameOfReference: string };

/** Whether a view can draw boxes in `space`: its screen axes run along the space's axes. */
export function boxesAligned(draw: DrawSpace, plane: ViewPlane): boolean {
  if (draw.space === "patient-LPS") {
    return axisOf(plane.right) !== undefined && axisOf(plane.up) !== undefined;
  }
  const origin = draw.pixels.toWorld([0, 0]);
  const column = sub(draw.pixels.toWorld([1, 0]), origin);
  const length = norm(column);
  if (length === 0) return false;
  const along = Math.max(Math.abs(dot(column, plane.right)), Math.abs(dot(column, plane.up)));
  return along / length >= ALIGNED;
}

/** A point drawn at `world`. */
export function drawPoint(draw: DrawSpace, world: Vec3): Selector {
  if (draw.space === "pixel") {
    return pixelSelector(draw.frame, {
      type: "Point",
      coordinates: [...draw.pixels.fromWorld(world)],
    });
  }
  return lpsSelector(draw.frameOfReference, { type: "Point", coordinates: [...world] });
}

/**
 * A box dragged from `from` to `to` (both on the plane). In patient-LPS space, the plane's axis
 * gets one value, so the box is flat on its slice.
 */
export function drawBox(draw: DrawSpace, plane: ViewPlane, from: Vec3, to: Vec3): Selector {
  if (draw.space === "pixel") {
    return pixelSelector(draw.frame, {
      type: "Box",
      ...bounds2d(draw.pixels.fromWorld(from), draw.pixels.fromWorld(to)),
    });
  }
  const min: [number, number, number] = [0, 0, 0];
  const max: [number, number, number] = [0, 0, 0];
  for (const axis of [0, 1, 2] as const) {
    min[axis] = Math.min(from[axis], to[axis]);
    max[axis] = Math.max(from[axis], to[axis]);
  }
  const k = axisOf(plane.normal);
  if (k !== undefined) {
    const level = (from[k] + to[k]) / 2;
    min[k] = level;
    max[k] = level;
  }
  return lpsSelector(draw.frameOfReference, { type: "Box", min, max });
}

/** A polygon through `vertices` (at least three), closed. */
export function drawPolygon(draw: DrawSpace, vertices: readonly Vec3[]): Selector {
  if (draw.space === "pixel") {
    const ring = closed(vertices.map((v) => [...draw.pixels.fromWorld(v)]));
    return pixelSelector(draw.frame, polygon2d([ring]));
  }
  return lpsSelector(draw.frameOfReference, polygon3d([closed(vertices.map((v) => [...v]))]));
}

/** The pixel frame of an image laid out as Cornerstone's image data (index → world). */
export function pixelFrame(
  origin: readonly number[],
  direction: ArrayLike<number>,
  spacing: readonly number[],
): PixelFrame {
  const o: Vec3 = [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0];
  const column: Vec3 = [direction[0] ?? 1, direction[1] ?? 0, direction[2] ?? 0];
  const row: Vec3 = [direction[3] ?? 0, direction[4] ?? 1, direction[5] ?? 0];
  const [sx = 1, sy = 1] = spacing;
  return {
    toWorld: ([x, y]) => [
      o[0] + x * sx * column[0] + y * sy * row[0],
      o[1] + x * sx * column[1] + y * sy * row[1],
      o[2] + x * sx * column[2] + y * sy * row[2],
    ],
    fromWorld: (world) => {
      const d = sub(world, o);
      return [dot(d, column) / sx, dot(d, row) / sy];
    },
  };
}

/**
 * Half the spacing between a DICOM stack's slices along their normal: patient-LPS shapes within
 * it of an image lie on that image. Unbounded for one image or images without positions.
 */
export function stackHalfSpacing(assets: readonly ViewerAsset[]): number {
  const placed = assets.flatMap(({ meta }) => {
    const { imagePositionPatient: p, imageOrientationPatient: o } = meta.dicom ?? {};
    return p && o && p.length === 3 && o.length === 6 ? [{ p: p as Vec3, o }] : [];
  });
  const first = placed[0];
  if (!first || placed.length < 2) return Number.POSITIVE_INFINITY;
  const [a, b, c, d, e, f] = first.o as [number, number, number, number, number, number];
  const normal: Vec3 = [b * f - c * e, c * d - a * f, a * e - b * d];
  const along = placed.map(({ p }) => dot(p, normal)).sort((x, y) => x - y);
  const gaps = along
    .slice(1)
    .map((value, i) => value - (along[i] ?? value))
    .filter((g) => g > 1e-6);
  return gaps.length > 0 ? Math.min(...gaps) / 2 : Number.POSITIVE_INFINITY;
}
