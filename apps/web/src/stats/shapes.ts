/**
 * Overlap of two readers' shapes: each reader's boxes and polygons of one label on one
 * target, as a union, compared by area. Shapes lie in planes (a frame of an image, a slice of a
 * volume); each plane is sampled on a grid over both readers' shapes there, fine enough (256
 * cells on its longer side) that the Dice and IoU it gives are within about a percent. Points
 * have no area and are left out; a box spanning several slices counts on each whole slice. Regions
 * of a surface mesh are compared by their vertices: the size of a reader's union of vertex
 * sets, and of both readers' intersection.
 */

import type { LabelDistance } from "@yggdrasil/plugin-api";
import type { Selector } from "@yggdrasil/specs";
import type { Overlap } from "./metrics.ts";

type Point = readonly [number, number];
type Ring = readonly Point[];

/** A shape flattened onto its plane: a rectangle, or polygon rings (outer ring, then holes). */
type Flat =
  | { readonly kind: "box"; readonly min: Point; readonly max: Point }
  | { readonly kind: "polygon"; readonly rings: readonly Ring[] };

const CELLS = 256;
/** Slices a box spanning several is counted on, at most (a whole volume's box is unusual). */
const MAX_SLICES = 1024;

/** The planes a selector's shape lies in, with the shape on each; none for points. */
export function planesOf(selector: Selector): [string, Flat][] {
  const geometry = selector.geometry;
  if (geometry?.type === "Ellipse" || geometry?.type === "OrientedBox") {
    // Compared as the polygon of their outline; lines have no area, like points.
    return planesOf({
      ...selector,
      geometry: { type: "Polygon", coordinates: [outlineOf(geometry)] },
    } as unknown as Selector);
  }
  if (!geometry || geometry.type === "Point" || selector.space === "mesh") return [];
  if (selector.space === "pixel" || selector.space === "slide") {
    // A slide's shapes lie in the level-0 pixels of their plane (one, but for stacks).
    const plane =
      selector.space === "slide" ? `slide:${selector.plane ?? 0}` : `pixel:${selector.frame ?? 0}`;
    if (geometry.type === "Box") {
      const [minX, minY] = geometry.min as [number, number];
      const [maxX, maxY] = geometry.max as [number, number];
      return [[plane, { kind: "box", min: [minX, minY], max: [maxX, maxY] }]];
    }
    if (geometry.type === "Polygon") {
      return [[plane, { kind: "polygon", rings: geometry.coordinates as unknown as Ring[] }]];
    }
    return [];
  }
  const space = selector.space === "voxel" ? "voxel" : `lps:${selector.frameOfReference}`;
  if (geometry.type === "Box") {
    const min = geometry.min as unknown as number[];
    const max = geometry.max as unknown as number[];
    // The flat axis of a box drawn on a slice, else slices along the last axis.
    const flat = [0, 1, 2].find((axis) => min[axis] === max[axis]);
    const axis = flat ?? 2;
    const [u, v] = [0, 1, 2].filter((other) => other !== axis) as [number, number];
    const rect: Flat = {
      kind: "box",
      min: [min[u] as number, min[v] as number],
      max: [max[u] as number, max[v] as number],
    };
    if (flat !== undefined) return [[`${space}:${axis}:${min[axis]}`, rect]];
    const first = Math.ceil(min[axis] as number);
    const last = Math.min(Math.floor(max[axis] as number), first + MAX_SLICES - 1);
    const planes: [string, Flat][] = [];
    for (let slice = first; slice <= last; slice += 1)
      planes.push([`${space}:${axis}:${slice}`, rect]);
    return planes;
  }
  if (geometry.type === "Polygon") {
    const rings = geometry.coordinates as unknown as (readonly number[])[][];
    const first = rings[0]?.[0];
    if (!first) return [];
    const axis = [0, 1, 2].find((a) => rings.every((ring) => ring.every((p) => p[a] === first[a])));
    if (axis === undefined) return [];
    const [u, v] = [0, 1, 2].filter((other) => other !== axis) as [number, number];
    const flat = rings.map((ring) => ring.map((p) => [p[u] as number, p[v] as number] as const));
    return [[`${space}:${axis}:${first[axis]}`, { kind: "polygon", rings: flat }]];
  }
  return [];
}

/** An ellipse's (64 points) or an oriented box's outline, closed, in its selector's space. */
function outlineOf(geometry: {
  readonly type: "Ellipse" | "OrientedBox";
  readonly center: readonly number[];
  readonly axes: readonly (readonly number[])[];
}): number[][] {
  const { center } = geometry;
  const [a = [], b = []] = geometry.axes;
  const at = (s: number, t: number) => center.map((c, i) => c + s * (a[i] ?? 0) + t * (b[i] ?? 0));
  const ring =
    geometry.type === "OrientedBox"
      ? [at(1, 1), at(-1, 1), at(-1, -1), at(1, -1)]
      : Array.from({ length: 64 }, (_, i) => {
          const angle = (2 * Math.PI * i) / 64;
          return at(Math.cos(angle), Math.sin(angle));
        });
  return [...ring, ring[0] ?? []];
}

function inside(shape: Flat, x: number, y: number): boolean {
  if (shape.kind === "box") {
    return x >= shape.min[0] && x <= shape.max[0] && y >= shape.min[1] && y <= shape.max[1];
  }
  // Even-odd rule over every ring: holes take their area back out.
  let odd = false;
  for (const ring of shape.rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const [xi, yi] = ring[i] as Point;
      const [xj, yj] = ring[j] as Point;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
    }
  }
  return odd;
}

function bounds(shape: Flat): [number, number, number, number] {
  if (shape.kind === "box") return [shape.min[0], shape.min[1], shape.max[0], shape.max[1]];
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of shape.rings) {
    for (const [x, y] of ring) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return [x0, y0, x1, y1];
}

function byPlane(selectors: readonly Selector[]): Map<string, Flat[]> {
  const planes = new Map<string, Flat[]>();
  for (const selector of selectors) {
    for (const [plane, shape] of planesOf(selector)) {
      const list = planes.get(plane);
      if (list) list.push(shape);
      else planes.set(plane, [shape]);
    }
  }
  return planes;
}

/**
 * The areas of reader A's shapes, reader B's and their intersection, each a union of the
 * reader's shapes, summed over the planes either drew in.
 */
export function shapeOverlap(a: readonly Selector[], b: readonly Selector[]): Overlap {
  const left = byPlane(a);
  const right = byPlane(b);
  const verticesA = vertices(a);
  const verticesB = vertices(b);
  let sizeA = verticesA.size;
  let sizeB = verticesB.size;
  let both = 0;
  for (const vertex of verticesA) if (verticesB.has(vertex)) both += 1;
  for (const plane of new Set([...left.keys(), ...right.keys()])) {
    const shapesA = left.get(plane) ?? [];
    const shapesB = right.get(plane) ?? [];
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const shape of [...shapesA, ...shapesB]) {
      const [sx0, sy0, sx1, sy1] = bounds(shape);
      x0 = Math.min(x0, sx0);
      y0 = Math.min(y0, sy0);
      x1 = Math.max(x1, sx1);
      y1 = Math.max(y1, sy1);
    }
    const width = x1 - x0;
    const height = y1 - y0;
    if (!(width > 0 && height > 0)) continue;
    const step = Math.max(width, height) / CELLS;
    const cell = step * step;
    for (let y = y0 + step / 2; y < y1; y += step) {
      for (let x = x0 + step / 2; x < x1; x += step) {
        const inA = shapesA.some((shape) => inside(shape, x, y));
        const inB = shapesB.some((shape) => inside(shape, x, y));
        if (inA) sizeA += cell;
        if (inB) sizeB += cell;
        if (inA && inB) both += cell;
      }
    }
  }
  return { a: sizeA, b: sizeB, both };
}

/** The vertices of a reader's mesh regions (`VertexSet` selectors), as one set. */
function vertices(selectors: readonly Selector[]): Set<number> {
  const set = new Set<number>();
  for (const selector of selectors) {
    if (selector.space === "mesh" && selector.geometry?.type === "VertexSet") {
      for (const vertex of selector.geometry.indices) set.add(vertex);
    }
  }
  return set;
}

/** A marked position: its label, the plane it lies in, its coordinates and their unit. */
export interface Position {
  readonly label: string;
  readonly plane: string;
  readonly at: readonly number[];
  readonly unit: string;
}

const between = (p: readonly number[], q: readonly number[]) =>
  Math.hypot(...p.map((value, i) => value - (q[i] ?? 0)));

/**
 * Per label either reader marked, the mean distance from each of either reader's positions to
 * the nearest of the other's in the same plane (a frame, a slice's space), as
 * `positionDistances` in `@yggdrasil/plugin-api` does on one axis. A position whose plane the
 * other reader marked nothing of that label in is left out; the label's distance is null when no
 * position has a counterpart.
 */
export function pointDistances(a: readonly Position[], b: readonly Position[]): LabelDistance[] {
  const labels = [...new Set([...a, ...b].map(({ label }) => label))];
  return labels.map((label) => {
    const x = a.filter((p) => p.label === label);
    const y = b.filter((p) => p.label === label);
    let sum = 0;
    let matched = 0;
    for (const [from, to] of [
      [x, y],
      [y, x],
    ] as const) {
      for (const p of from) {
        let nearest = Infinity;
        for (const q of to)
          if (q.plane === p.plane) nearest = Math.min(nearest, between(p.at, q.at));
        if (Number.isFinite(nearest)) {
          sum += nearest;
          matched += 1;
        }
      }
    }
    const unit = (x[0] ?? y[0])?.unit ?? "px";
    return {
      label,
      distance: matched === 0 ? null : sum / matched,
      unit,
      a: x.length,
      b: y.length,
    };
  });
}
