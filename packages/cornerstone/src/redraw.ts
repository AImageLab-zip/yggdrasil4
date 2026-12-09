/**
 * Redrawing a stretch of a polygon's outline (spec §12): with the polygon tool armed on the
 * selected polygon, a stroke that starts and ends on its outline replaces the shorter of the two
 * stretches between those points, measured along the outline. The stroke is simplified first
 * (Douglas-Peucker), so the new stretch has about the outline's own density of vertices.
 *
 * Pure geometry, over points of any dimension: the overlay finds the stroke's ends on the outline
 * in screen pixels (`nearestOnRing`) and replaces the stretch in world positions.
 */

/**
 * How far (in image pixels) the simplified stroke may stray from the pointer's path: about the
 * density of hand-drawn and imported outlines (tuned by eye on intraoral photos; a tighter value
 * kept too many points, a looser one too few).
 */
export const REDRAW_TOLERANCE = 0.7;

/** Within this many screen pixels of the selected polygon's outline, a stroke redraws it. */
export const REDRAW_SNAP_PX = 10;
/** The same for a finger. */
export const REDRAW_TOUCH_SNAP_PX = 20;

type Point = readonly number[];

/** A place on a closed ring: on the edge from vertex `k` to the next, at `t` (0 to 1) along it. */
export interface RingSpot {
  readonly k: number;
  readonly t: number;
}

/** The point of a closed ring nearest `p`, and how far it is (in the ring's units). */
export function nearestOnRing(
  ring: readonly Point[],
  p: Point,
): (RingSpot & { readonly point: number[]; readonly distance: number }) | undefined {
  let best: (RingSpot & { point: number[]; distance: number }) | undefined;
  for (let k = 0; k < ring.length; k++) {
    const a = ring[k] as Point;
    const b = ring[(k + 1) % ring.length] as Point;
    const d = a.map((v, i) => (b[i] ?? 0) - v);
    const length2 = d.reduce((sum, v) => sum + v * v, 0);
    const along = a.reduce((sum, v, i) => sum + ((p[i] ?? 0) - v) * (d[i] ?? 0), 0);
    const t = length2 > 0 ? Math.min(1, Math.max(0, along / length2)) : 0;
    const point = a.map((v, i) => v + t * (d[i] ?? 0));
    const distance = Math.hypot(...point.map((v, i) => v - (p[i] ?? 0)));
    if (!best || distance < best.distance) best = { k, t, point, distance };
  }
  return best;
}

/** The point at `spot` of a closed ring. */
export function pointAt<T extends Point>(ring: readonly T[], { k, t }: RingSpot): T {
  const a = ring[k] as T;
  const b = ring[(k + 1) % ring.length] as T;
  return a.map((v, i) => v + t * ((b[i] ?? 0) - v)) as unknown as T;
}

/** The vertices met walking forward along a closed ring from spot `x` to spot `y`. */
export function forward<T>(ring: readonly T[], x: RingSpot, y: RingSpot): T[] {
  const n = ring.length;
  let count = (y.k - x.k + n) % n;
  // On the same edge, behind: once round the whole ring.
  if (x.k === y.k && x.t > y.t) count = n;
  return Array.from({ length: count }, (_, i) => ring[(x.k + 1 + i) % n] as T);
}

const distance = (a: Point, b: Point) => Math.hypot(...a.map((v, i) => v - (b[i] ?? 0)));

/** The length of an open path. */
export function pathLength(points: readonly Point[]): number {
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    sum += distance(points[i - 1] as Point, points[i] as Point);
  }
  return sum;
}

/** How far `p` is from the segment from `a` to `b`. */
function segmentDistance(p: Point, a: Point, b: Point): number {
  const d = a.map((v, i) => (b[i] ?? 0) - v);
  const length2 = d.reduce((sum, v) => sum + v * v, 0);
  if (length2 === 0) return distance(p, a);
  const along = a.reduce((sum, v, i) => sum + ((p[i] ?? 0) - v) * (d[i] ?? 0), 0);
  const t = Math.min(1, Math.max(0, along / length2));
  return Math.hypot(...a.map((v, i) => v + t * (d[i] ?? 0) - (p[i] ?? 0)));
}

/**
 * An open path simplified with Douglas-Peucker: its ends kept, and of the points between, only
 * those farther than `tolerance` from the simplified path. Iterative, for strokes of thousands of
 * pixels.
 */
export function simplify<T extends Point>(points: readonly T[], tolerance: number): T[] {
  if (points.length < 3) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [i, j] = stack.pop() as [number, number];
    let far = -1;
    let most = 0;
    for (let k = i + 1; k < j; k++) {
      const d = segmentDistance(points[k] as T, points[i] as T, points[j] as T);
      if (d > most) {
        most = d;
        far = k;
      }
    }
    if (far >= 0 && most > tolerance) {
      keep[far] = 1;
      stack.push([i, far], [far, j]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

/**
 * The closed ring (without its closing position) with the stretch between spots `a` and `b`
 * replaced by `a`'s point, `inner` (the stroke's points between its ends, from `a` to `b`) and
 * `b`'s point. Of the two stretches between them, the shorter along the ring goes; the ring keeps
 * its direction. Repeated positions (a spot on a vertex) are dropped.
 */
export function replaceStretch<T extends Point>(
  ring: readonly T[],
  a: RingSpot,
  b: RingSpot,
  inner: readonly T[],
): T[] {
  const pa = pointAt(ring, a);
  const pb = pointAt(ring, b);
  const ab = forward(ring, a, b);
  const ba = forward(ring, b, a);
  const result =
    pathLength([pa, ...ab, pb]) <= pathLength([pb, ...ba, pa])
      ? [pa, ...inner, pb, ...ba]
      : [pb, ...[...inner].reverse(), pa, ...ab];
  return withoutRepeats(result);
}

/** A closed ring without consecutive repeated positions (nor a last one equal to the first). */
function withoutRepeats<T extends Point>(ring: readonly T[]): T[] {
  const same = (p: Point, q: Point) => distance(p, q) < 1e-9;
  const out: T[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (!last || !same(last, p)) out.push(p);
  }
  while (out.length > 1 && same(out[0] as T, out[out.length - 1] as T)) out.pop();
  return out;
}
