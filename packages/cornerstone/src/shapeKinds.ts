/**
 * The measurement and remaining shapes between selectors and the screen: lines, polylines, angles,
 * Cobb angles and bidirectional measurements (`LineString`, `MultiLineString`), ellipses and
 * oriented boxes (`Ellipse`, `OrientedBox`). Like `shapes.ts`, pure, so the round trips and edits
 * are unit-tested.
 *
 * Edits work in the selector's own space (pixels, patient millimetres or voxel indices), where the
 * schema asks the axes of an ellipse or an oriented box, and a bidirectional measurement's two
 * axes, to be perpendicular; the world only places handles and outlines on screen.
 */
import type { ShapeKind } from "@yggdrasil/plugin-api";
import type { Selector, VolumeGeometry } from "@yggdrasil/specs";
import { dot, indexToWorld, norm, sub, type Vec3, worldToIndex } from "./geometry.ts";
import type { DrawSpace, PixelFrame, ViewPlane, ViewShape } from "./shapes.ts";

/** A position or an offset in a selector space: 2 numbers (pixels) or 3 (millimetres, voxels). */
export type P = readonly number[];

/** A selector space and the world, both ways. */
export interface Coords {
  readonly dims: 2 | 3;
  toWorld(p: P): Vec3;
  fromWorld(world: Vec3): number[];
  /** A selector of this space with `geometry`. */
  make(geometry: object): Selector;
}

const pAdd = (a: P, b: P) => a.map((v, i) => v + (b[i] ?? 0));
const pSub = (a: P, b: P) => a.map((v, i) => v - (b[i] ?? 0));
const pScale = (a: P, s: number) => a.map((v) => v * s);
const pDot = (a: P, b: P) => a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);
const pNorm = (a: P) => Math.hypot(...a);
const pCross = (a: P, b: P): number[] => [
  (a[1] ?? 0) * (b[2] ?? 0) - (a[2] ?? 0) * (b[1] ?? 0),
  (a[2] ?? 0) * (b[0] ?? 0) - (a[0] ?? 0) * (b[2] ?? 0),
  (a[0] ?? 0) * (b[1] ?? 0) - (a[1] ?? 0) * (b[0] ?? 0),
];
const copy = (p: P) => [...p];

/** The coordinates of a pixel selector on frame `frame` of an image. */
export function pixelCoords(frame: number, pixels: PixelFrame): Coords {
  return {
    dims: 2,
    toWorld: (p) => pixels.toWorld([p[0] ?? 0, p[1] ?? 0]),
    fromWorld: (w) => [...pixels.fromWorld(w)],
    make: (geometry) =>
      ({ space: "pixel", ...(frame > 0 && { frame }), geometry }) as unknown as Selector,
  };
}

/** Patient millimetres (the viewports' world) on a frame of reference. */
export function lpsCoords(frameOfReference: string): Coords {
  return {
    dims: 3,
    toWorld: (p) => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0],
    fromWorld: (w) => [...w],
    make: (geometry) =>
      ({ space: "patient-LPS", frameOfReference, geometry }) as unknown as Selector,
  };
}

/** A series' voxel indices, through its canonical geometry. */
export function voxelCoords(volume: VolumeGeometry): Coords {
  return {
    dims: 3,
    toWorld: (p) => indexToWorld(volume, [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0]),
    fromWorld: (w) => [...worldToIndex(volume, w)],
    make: (geometry) =>
      ({ space: "voxel", frameOfReference: "series", geometry }) as unknown as Selector,
  };
}

/** Where new shapes go, as coordinates. */
export function drawCoords(draw: DrawSpace): Coords {
  return draw.space === "pixel"
    ? pixelCoords(draw.frame, draw.pixels)
    : lpsCoords(draw.frameOfReference);
}

/** The coordinates of a selector, if this view can place it (`null`: it cannot). */
export function selectorCoords(
  selector: Selector,
  pixels: PixelFrame | null,
  volume: VolumeGeometry | null,
): Coords | null {
  if (selector.space === "pixel") return pixels ? pixelCoords(selector.frame ?? 0, pixels) : null;
  if (selector.space === "voxel") return volume ? voxelCoords(volume) : null;
  // Slide selectors reach views as pixel selectors (`slideLayer` in SlideViewer.tsx).
  if (selector.space === "slide" || selector.space === "mesh") return null;
  return lpsCoords(selector.frameOfReference);
}

/** The offset `v` at `at` in world space. */
const worldOffset = (coords: Coords, at: P, v: P): Vec3 =>
  sub(coords.toWorld(pAdd(at, v)), coords.toWorld(at));

/** A unit vector perpendicular to `v` in the plane of normal `n` (3D) or the image (2D). */
function perpendicular(v: P, n: P | null): number[] {
  const p = v.length === 2 ? [-(v[1] ?? 0), v[0] ?? 0] : pCross(n ?? [0, 0, 1], v);
  const length = pNorm(p);
  return length === 0 ? p : pScale(p, 1 / length);
}

/** The view plane's normal in a 3D selector space (from its screen axes), or null in 2D. */
function planeNormal(coords: Coords, plane: ViewPlane): number[] | null {
  if (coords.dims === 2) return null;
  const o = coords.fromWorld(plane.origin);
  const right = pSub(coords.fromWorld(addW(plane.origin, plane.right)), o);
  const up = pSub(coords.fromWorld(addW(plane.origin, plane.up)), o);
  return pCross(right, up);
}

const addW = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const distance = (point: Vec3, plane: ViewPlane) =>
  Math.abs(dot(sub(point, plane.origin), plane.normal));

/** Points along an ellipse (closed by the caller), `count` of them. */
export function ellipsePoints(center: P, axes: readonly P[], count = 64): number[][] {
  const [a = [], b = []] = axes;
  const points: number[][] = [];
  for (let i = 0; i < count; i++) {
    const t = (2 * Math.PI * i) / count;
    points.push(pAdd(pAdd(center, pScale(a, Math.cos(t))), pScale(b, Math.sin(t))));
  }
  return points;
}

/** An oriented box's corners in order (its first two axes). */
export function orientedCorners(center: P, axes: readonly P[]): number[][] {
  const [a = [], b = []] = axes;
  return [
    pAdd(pAdd(center, a), b),
    pAdd(pSub(center, a), b),
    pSub(pSub(center, a), b),
    pSub(pAdd(center, a), b),
  ];
}

/**
 * The semi-axes after handle `index` (0 and 1 the ends of the first axis, 2 and 3 of the second)
 * moved to `to`: the opposite handle stays, so the centre moves to their middle; the moved axis
 * turns towards `to`, and the other keeps its length, turned to stay perpendicular.
 */
export function moveAxisHandle(
  center: P,
  axes: readonly P[],
  index: number,
  to: P,
  normal: P | null,
): { center: number[]; axes: number[][] } {
  const which = index < 2 ? 0 : 1;
  const sign = index % 2 === 0 ? 1 : -1;
  const axis = axes[which] ?? [];
  const other = axes[1 - which] ?? [];
  const opposite = pSub(center, pScale(axis, sign));
  const nextCenter = pScale(pAdd(to, opposite), 0.5);
  let nextAxis = pScale(pSub(to, opposite), sign / 2);
  if (pNorm(nextAxis) === 0) nextAxis = copy(axis);
  const n =
    normal ??
    (axes.length >= 2 && center.length === 3 ? pCross(axes[0] ?? [], axes[1] ?? []) : null);
  let side = perpendicular(nextAxis, n);
  if (pDot(side, other) < 0) side = pScale(side, -1);
  const nextOther = pScale(side, pNorm(other));
  const rest = axes.slice(2).map(copy);
  return {
    center: nextCenter,
    axes: which === 0 ? [nextAxis, nextOther, ...rest] : [nextOther, nextAxis, ...rest],
  };
}

/**
 * A bidirectional measurement after handle `index` moved to `to` (0 and 1 the long axis' ends, 2
 * and 3 the short axis'): a long-axis end moves freely, and the short axis follows, crossing it at
 * the same fraction with the same lengths on each side; a short-axis end slides along the short
 * axis' line (the other end stays).
 */
export function moveBidirectional(
  lines: readonly (readonly P[])[],
  index: number,
  to: P,
  normal: P | null,
): number[][][] {
  const [p0 = [], p1 = []] = lines[0] ?? [];
  const [q0 = [], q1 = []] = lines[1] ?? [];
  const long = pSub(p1, p0);
  const length = pNorm(long);
  const n = normal ?? (p0.length === 3 ? pCross(long, pSub(q1, q0)) : null);
  const t = length === 0 ? 0.5 : pDot(pSub(q0, p0), long) / (length * length);
  const crossing = pAdd(p0, pScale(long, t));
  let side = perpendicular(long, n);
  if (pDot(side, pSub(q0, crossing)) < 0) side = pScale(side, -1);
  const s0 = pDot(pSub(q0, crossing), side);
  const s1 = pDot(pSub(q1, crossing), side);
  if (index < 2) {
    const a = index === 0 ? copy(to) : copy(p0);
    const b = index === 1 ? copy(to) : copy(p1);
    const nextLong = pSub(b, a);
    const at = pAdd(a, pScale(nextLong, t));
    let nextSide = perpendicular(nextLong, n);
    if (pDot(nextSide, side) < 0) nextSide = pScale(nextSide, -1);
    return [
      [a, b],
      [pAdd(at, pScale(nextSide, s0)), pAdd(at, pScale(nextSide, s1))],
    ];
  }
  const along = pDot(pSub(to, crossing), side);
  return [
    [copy(p0), copy(p1)],
    index === 2
      ? [pAdd(crossing, pScale(side, along)), copy(q1)]
      : [copy(q0), pAdd(crossing, pScale(side, along))],
  ];
}

/** The short axis drawn with a long one: perpendicular through its middle, half as long. */
export function bidirectionalFrom(a: P, b: P, normal: P | null): number[][][] {
  const long = pSub(b, a);
  const middle = pScale(pAdd(a, b), 0.5);
  const side = pScale(perpendicular(long, normal), pNorm(long) / 4);
  return [
    [copy(a), copy(b)],
    [pAdd(middle, side), pSub(middle, side)],
  ];
}

type Geometry =
  | { readonly type: "LineString"; readonly coordinates: readonly P[] }
  | { readonly type: "MultiLineString"; readonly coordinates: readonly (readonly P[])[] }
  | { readonly type: "Ellipse"; readonly center: P; readonly axes: readonly P[] }
  | { readonly type: "OrientedBox"; readonly center: P; readonly axes: readonly P[] };

/** Whether a geometry is one of the measurement shapes this module draws. */
export function isKindGeometry(geometry: { readonly type: string }): geometry is Geometry {
  return ["LineString", "MultiLineString", "Ellipse", "OrientedBox"].includes(geometry.type);
}

/**
 * How a view shows one of these geometries, or undefined when it does not: on a 2D image
 * always (the caller checks the image), in 3D when every handle lies within half a slice of the
 * plane (a three-axis oriented box: where its third axis runs along the normal and the plane
 * crosses it, shown but not edited).
 */
export function kindShape(
  geometry: Geometry,
  kind: ShapeKind | undefined,
  plane: ViewPlane,
  coords: Coords,
): ViewShape | undefined {
  const { toWorld, fromWorld, make } = coords;
  const shift = (from: Vec3, to: Vec3) => pSub(fromWorld(to), fromWorld(from));
  const near = (points: readonly Vec3[]) =>
    coords.dims === 2 || points.every((p) => distance(p, plane) <= plane.half);
  const none = { removeVertex: () => undefined, withHole: () => undefined };

  if (geometry.type === "LineString" || geometry.type === "MultiLineString") {
    const lines: readonly (readonly P[])[] =
      geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;
    const flat = lines.flat();
    const world = lines.map((line) => line.map(toWorld));
    if (!near(world.flat())) return undefined;
    const rebuild = (next: readonly (readonly P[])[]) =>
      make(
        geometry.type === "LineString"
          ? { type: "LineString", coordinates: (next[0] ?? []).map(copy) }
          : { type: "MultiLineString", coordinates: next.map((line) => line.map(copy)) },
      );
    /** Lines with flat vertex `index` replaced by `point`. */
    const withVertex = (index: number, point: P) => {
      let start = 0;
      return lines.map((line) => {
        const moved = line.map((p, i) => (start + i === index ? copy(point) : copy(p)));
        start += line.length;
        return moved;
      });
    };
    const normal = planeNormal(coords, plane);
    return {
      geometry: geometry.type,
      rings: world,
      open: true,
      handles: world.flat(),
      moveHandle: (index, to) =>
        kind === "bidirectional" && geometry.type === "MultiLineString"
          ? rebuild(moveBidirectional(lines, index, fromWorld(to), normal))
          : rebuild(withVertex(index, fromWorld(to))),
      translate: (from, to) => {
        const d = shift(from, to);
        return rebuild(lines.map((line) => line.map((p) => pAdd(p, d))));
      },
      centre: kind === "angle" && flat.length === 3 ? toWorld(flat[1] ?? []) : toWorld(mean(flat)),
      removeVertex: (index) => {
        if (kind !== "polyline" || geometry.type !== "LineString" || flat.length <= 2) {
          return undefined;
        }
        return rebuild([flat.filter((_, i) => i !== index)]);
      },
      withHole: () => undefined,
    };
  }

  const { center, axes } = geometry;
  if (geometry.type === "OrientedBox" && axes.length === 3) {
    return cuboidSection(center, axes, plane, coords);
  }
  const handles = [
    pAdd(center, axes[0] ?? []),
    pSub(center, axes[0] ?? []),
    pAdd(center, axes[1] ?? []),
    pSub(center, axes[1] ?? []),
  ];
  const outline =
    geometry.type === "Ellipse" ? ellipsePoints(center, axes) : orientedCorners(center, axes);
  const worldHandles = handles.map(toWorld);
  if (!near([toWorld(center), ...worldHandles])) return undefined;
  const rebuild = (c: P, a: readonly P[]) =>
    make({ type: geometry.type, center: copy(c), axes: a.map(copy) });
  return {
    geometry: geometry.type,
    rings: [outline.map(toWorld)],
    handles: worldHandles,
    moveHandle: (index, to) => {
      const next = moveAxisHandle(center, axes, index, fromWorld(to), null);
      return rebuild(next.center, next.axes);
    },
    translate: (from, to) => rebuild(pAdd(center, shift(from, to)), axes),
    centre: toWorld(center),
    ...none,
  };
}

/** A cuboid where the plane crosses it along its third axis: its rectangle, shown, not edited. */
function cuboidSection(
  center: P,
  axes: readonly P[],
  plane: ViewPlane,
  coords: Coords,
): ViewShape | undefined {
  const third = worldOffset(coords, center, axes[2] ?? []);
  const length = norm(third);
  if (length === 0 || Math.abs(dot(third, plane.normal)) / length < 1 - 1e-3) return undefined;
  const c = coords.toWorld(center);
  const offset = dot(sub(plane.origin, c), plane.normal);
  if (Math.abs(offset) > length + plane.half) return undefined;
  const corners = orientedCorners(center, axes).map((p) => {
    const w = coords.toWorld(p);
    const along = dot(sub(plane.origin, w), plane.normal);
    return addW(w, [plane.normal[0] * along, plane.normal[1] * along, plane.normal[2] * along]);
  });
  const translate = (from: Vec3, to: Vec3) => {
    const d = pSub(coords.fromWorld(to), coords.fromWorld(from));
    return coords.make({ type: "OrientedBox", center: pAdd(center, d), axes: axes.map(copy) });
  };
  return {
    geometry: "OrientedBox",
    rings: [corners],
    handles: [],
    moveHandle: () => translate(c, c),
    translate,
    centre: c,
    removeVertex: () => undefined,
    withHole: () => undefined,
    fixed: true,
  };
}

function mean(points: readonly P[]): number[] {
  const n = Math.max(points.length, 1);
  const dims = points[0]?.length ?? 2;
  const sum = new Array<number>(dims).fill(0);
  for (const p of points) for (let i = 0; i < dims; i++) sum[i] = (sum[i] ?? 0) + (p[i] ?? 0);
  return sum.map((v) => v / n);
}

/** An open line through `points` (a line, a polyline, an angle). */
export function drawLine(draw: DrawSpace, points: readonly Vec3[]): Selector {
  const coords = drawCoords(draw);
  return coords.make({ type: "LineString", coordinates: points.map(coords.fromWorld) });
}

/** Lines of two points each (a Cobb angle's). */
export function drawLines(draw: DrawSpace, lines: readonly (readonly Vec3[])[]): Selector {
  const coords = drawCoords(draw);
  return coords.make({
    type: "MultiLineString",
    coordinates: lines.map((line) => line.map(coords.fromWorld)),
  });
}

/** A bidirectional measurement whose long axis runs from `from` to `to`. */
export function drawBidirectional(
  draw: DrawSpace,
  plane: ViewPlane,
  from: Vec3,
  to: Vec3,
): Selector {
  const coords = drawCoords(draw);
  return coords.make({
    type: "MultiLineString",
    coordinates: bidirectionalFrom(
      coords.fromWorld(from),
      coords.fromWorld(to),
      planeNormal(coords, plane),
    ),
  });
}

/**
 * An ellipse or an oriented box in the screen-aligned rectangle from `from` to `to`: its axes run
 * along the screen's right and up, made perpendicular in the selector's space.
 */
export function drawAxes(
  draw: DrawSpace,
  plane: ViewPlane,
  type: "Ellipse" | "OrientedBox",
  from: Vec3,
  to: Vec3,
): Selector {
  const coords = drawCoords(draw);
  const d = sub(to, from);
  const centreWorld: Vec3 = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2];
  const along = (axis: Vec3) => {
    const half = dot(d, axis) / 2;
    return addW(centreWorld, [axis[0] * half, axis[1] * half, axis[2] * half]);
  };
  const center = coords.fromWorld(centreWorld);
  const a = pSub(coords.fromWorld(along(plane.right)), center);
  let b = pSub(coords.fromWorld(along(plane.up)), center);
  // Gram–Schmidt: perpendicular in the selector's space (anisotropic pixels, turned views).
  const aa = pDot(a, a);
  if (aa > 0) b = pSub(b, pScale(a, pDot(a, b) / aa));
  return coords.make({ type, center, axes: [a, b] });
}
