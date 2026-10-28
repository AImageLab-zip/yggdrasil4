/**
 * Tracked objects on videos (`specs/geometry/volume-v1.md` §8): shapes of one task, target and
 * author that name the same track are one object's keyframes. Between two consecutive keyframes
 * the object is shown interpolated; after the last one (or before one marking it out of view) a
 * track of several keyframes is held where it was. Nothing is stored for those frames.
 */
import type {
  Geometry2D,
  LineString2D,
  MultiLineString2D,
  PixelSelector,
  Polygon2D,
  Position2D,
  Selector,
} from "@yggdrasil/specs";

type Point = readonly [number, number];

const lerp = (a: Point, b: Point, t: number): Position2D => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];

const point = (position: Position2D): Point => [position[0] ?? 0, position[1] ?? 0];

const lerpAll = (a: readonly Position2D[], b: readonly Position2D[], t: number) =>
  a.length === b.length ? a.map((p, i) => lerp(point(p), point(b[i] ?? p), t)) : undefined;

/**
 * A closed ring (last position equal to the first) resampled to `n` points equally spaced along
 * its perimeter, starting at its first vertex; closed again.
 */
export function resampleRing(ring: readonly Position2D[], n: number): Position2D[] {
  const open = ring.slice(0, -1).map(point);
  if (open.length === 0) return [];
  const edges = open.map((p, i) => {
    const q = open[(i + 1) % open.length] ?? p;
    return Math.hypot(q[0] - p[0], q[1] - p[1]);
  });
  const perimeter = edges.reduce((sum, length) => sum + length, 0);
  const out: Position2D[] = [];
  let edge = 0;
  let before = 0;
  for (let k = 0; k < n; k++) {
    const at = (perimeter * k) / n;
    while (edge < open.length - 1 && before + (edges[edge] ?? 0) < at) {
      before += edges[edge] ?? 0;
      edge++;
    }
    const p = open[edge] ?? [0, 0];
    const q = open[(edge + 1) % open.length] ?? p;
    const length = edges[edge] ?? 0;
    out.push(lerp(p, q, length > 0 ? (at - before) / length : 0));
  }
  const first = out[0];
  if (first) out.push([first[0] ?? 0, first[1] ?? 0]);
  return out;
}

/** The geometry between `a` (at t = 0) and `b` (t = 1), or undefined where none is defined. */
export function interpolateGeometry(
  a: Geometry2D,
  b: Geometry2D,
  t: number,
): Geometry2D | undefined {
  switch (a.type) {
    case "Point":
      return b.type === "Point"
        ? { type: "Point", coordinates: lerp(point(a.coordinates), point(b.coordinates), t) }
        : undefined;
    case "Box":
      return b.type === "Box"
        ? {
            type: "Box",
            min: lerp(point(a.min), point(b.min), t),
            max: lerp(point(a.max), point(b.max), t),
          }
        : undefined;
    case "Ellipse":
    case "OrientedBox": {
      if (b.type !== a.type) return undefined;
      const axes = lerpAll(a.axes, b.axes, t);
      return axes
        ? {
            type: a.type,
            center: lerp(point(a.center), point(b.center), t),
            axes: axes as [Position2D, Position2D],
          }
        : undefined;
    }
    case "LineString": {
      if (b.type !== "LineString") return undefined;
      const coordinates = lerpAll(a.coordinates, b.coordinates, t);
      return coordinates
        ? { type: "LineString", coordinates: coordinates as LineString2D["coordinates"] }
        : undefined;
    }
    case "MultiLineString": {
      if (b.type !== "MultiLineString" || a.coordinates.length !== b.coordinates.length) {
        return undefined;
      }
      const lines = a.coordinates.map((line, i) => lerpAll(line, b.coordinates[i] ?? [], t));
      return lines.every((line) => line !== undefined)
        ? { type: "MultiLineString", coordinates: lines as MultiLineString2D["coordinates"] }
        : undefined;
    }
    case "Polygon": {
      // Outer rings only: polygons with holes are not interpolated.
      if (b.type !== "Polygon" || a.coordinates.length !== 1 || b.coordinates.length !== 1) {
        return undefined;
      }
      const ringA = a.coordinates[0] ?? [];
      const ringB = b.coordinates[0] ?? [];
      const n = Math.max(ringA.length, ringB.length) - 1;
      const ring =
        ringA.length === ringB.length
          ? lerpAll(ringA, ringB, t)
          : lerpAll(resampleRing(ringA, n), resampleRing(ringB, n), t);
      return ring && { type: "Polygon", coordinates: [ring as Polygon2D["coordinates"][0]] };
    }
    default:
      return undefined;
  }
}

/** One keyframe of a track: a shape on a video frame. */
export interface Keyframe<T> {
  readonly track: string;
  /** What else the keyframe groups by: task, target and author. */
  readonly group: string;
  readonly selector: PixelSelector & { readonly frame: number; readonly geometry: Geometry2D };
  /** The object is out of view from this keyframe until the next (the payload's `outside`). */
  readonly outside?: boolean;
  readonly item: T;
}

/** A selector of a shape on a video frame (a `pixel` selector with `frame` and geometry). */
export function framedSelector(selector: Selector | undefined): Keyframe<never>["selector"] | null {
  return selector?.space === "pixel" &&
    selector.frame !== undefined &&
    selector.geometry !== undefined
    ? (selector as Keyframe<never>["selector"])
    : null;
}

/**
 * An interpolated or held shape: the keyframe before it (whose label and task it shows) and
 * where.
 */
export interface Tween<T> {
  readonly track: string;
  readonly from: T;
  readonly selector: PixelSelector & { readonly frame: number };
  /** Held where the keyframe before shows it (no keyframe in view after it). */
  readonly held?: boolean;
}

/**
 * The tracks' shapes at frame `frame` where none has a keyframe (§8): between a keyframe in view
 * and the next, the shape interpolated between them; after a track's last keyframe, or before
 * one out of view, the shape held where it was, when the track has several keyframes.
 */
export function tweensAt<T>(keyframes: readonly Keyframe<T>[], frame: number): Tween<T>[] {
  const tracks = new Map<string, Keyframe<T>[]>();
  for (const keyframe of keyframes) {
    const id = `${keyframe.group}\u0000${keyframe.track}`;
    const list = tracks.get(id);
    if (list) list.push(keyframe);
    else tracks.set(id, [keyframe]);
  }
  const out: Tween<T>[] = [];
  for (const list of tracks.values()) {
    let before: Keyframe<T> | undefined;
    let after: Keyframe<T> | undefined;
    let on = false;
    for (const keyframe of list) {
      const at = keyframe.selector.frame;
      if (at === frame) on = true;
      else if (at < frame && (!before || at > before.selector.frame)) before = keyframe;
      else if (at > frame && (!after || at < after.selector.frame)) after = keyframe;
    }
    if (on || !before || before.outside) continue;
    if (after && !after.outside) {
      const t = (frame - before.selector.frame) / (after.selector.frame - before.selector.frame);
      const geometry = interpolateGeometry(before.selector.geometry, after.selector.geometry, t);
      if (!geometry) continue;
      out.push({
        track: before.track,
        from: before.item,
        selector: { space: "pixel", frame, geometry },
      });
    } else if (list.length > 1) {
      out.push({
        track: before.track,
        from: before.item,
        selector: { space: "pixel", frame, geometry: before.selector.geometry },
        held: true,
      });
    }
  }
  return out;
}
