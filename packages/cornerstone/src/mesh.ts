/**
 * The mesh viewer's geometry, free of rendering: an orthographic camera turning about the
 * mesh, rays through screen points, picking the triangle under one, the vertices a brush covers
 * along the surface, vertex normals and sorted index sets. `MeshViewer.tsx` draws with VTK.js from
 * the same camera, so what the reader clicks is what this module picks.
 */

export type Vec3 = readonly [number, number, number];

/** An orthographic camera: where it looks, along which direction, which way is up, how wide. */
export interface MeshCamera {
  /** The model point at the centre of the view. */
  readonly target: Vec3;
  /** Unit vector from the eye towards the target. */
  readonly direction: Vec3;
  /** Unit vector, perpendicular to `direction`: the view's up. */
  readonly up: Vec3;
  /** Half the view's height, in model units (VTK's parallel scale). */
  readonly scale: number;
}

export interface ViewSize {
  readonly width: number;
  readonly height: number;
}

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: Vec3): Vec3 => {
  const n = length(a);
  return n > 0 ? scale(a, 1 / n) : [0, 0, 0];
};

/** The view's right: `direction` × `up`. */
export const rightOf = (camera: MeshCamera): Vec3 => normalize(cross(camera.direction, camera.up));

/** The length of a mesh's bounding box diagonal (1 for a degenerate one). */
export function diagonal(min: Vec3, max: Vec3): number {
  return length(sub(max, min)) || 1;
}

/** Looking at the whole mesh from +z (its front, for most scanners), y up. */
export function fitCamera(min: Vec3, max: Vec3): MeshCamera {
  return {
    target: scale(add(min, max), 0.5),
    direction: [0, 0, -1],
    up: [0, 1, 0],
    scale: diagonal(min, max) * 0.55,
  };
}

/** Rotates vector `v` by `angle` radians about unit axis `axis` (Rodrigues). */
export function rotateVector(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return add(add(scale(v, cos), scale(cross(axis, v), sin)), scale(axis, dot(axis, v) * (1 - cos)));
}

/**
 * Turns the camera about its target: `yaw` radians about the view's up (the mesh turns right for
 * positive values), then `pitch` about the view's right (the mesh tips towards the reader).
 */
export function orbit(camera: MeshCamera, yaw: number, pitch: number): MeshCamera {
  let { direction, up } = camera;
  direction = rotateVector(direction, up, -yaw);
  const right = normalize(cross(direction, up));
  direction = rotateVector(direction, right, -pitch);
  up = rotateVector(up, right, -pitch);
  // Keep the frame orthonormal against drift.
  direction = normalize(direction);
  up = normalize(sub(up, scale(direction, dot(up, direction))));
  return { ...camera, direction, up };
}

/** Model units per screen pixel. */
export const unitsPerPixel = (camera: MeshCamera, size: ViewSize) =>
  (2 * camera.scale) / Math.max(1, size.height);

/** A drag of `dx`, `dy` pixels turns the mesh half a turn across the view's height. */
export function dragOrbit(camera: MeshCamera, dx: number, dy: number, size: ViewSize) {
  const perPixel = Math.PI / Math.max(1, size.height);
  return orbit(camera, dx * perPixel, dy * perPixel);
}

/** Moves the view so the mesh follows a drag of `dx`, `dy` pixels. */
export function pan(camera: MeshCamera, dx: number, dy: number, size: ViewSize): MeshCamera {
  const units = unitsPerPixel(camera, size);
  const right = rightOf(camera);
  const offset = add(scale(right, -dx * units), scale(camera.up, dy * units));
  return { ...camera, target: add(camera.target, offset) };
}

/** Zooms by `factor` (above 1: closer), keeping the model point under `at` (pixels) in place. */
export function zoom(
  camera: MeshCamera,
  factor: number,
  size: ViewSize,
  at?: readonly [number, number],
  limits: readonly [number, number] = [1e-6, Number.POSITIVE_INFINITY],
): MeshCamera {
  const next = Math.min(limits[1], Math.max(limits[0], camera.scale / factor));
  if (!at) return { ...camera, scale: next };
  const before = screenOffset(camera, size, at);
  const ratio = next / camera.scale;
  const right = rightOf(camera);
  const shift = add(
    scale(right, before[0] * (1 - ratio)),
    scale(camera.up, before[1] * (1 - ratio)),
  );
  return { ...camera, scale: next, target: add(camera.target, shift) };
}

/** A screen point's offset from the view's centre, in model units along right and up. */
function screenOffset(
  camera: MeshCamera,
  size: ViewSize,
  [x, y]: readonly [number, number],
): [number, number] {
  const units = unitsPerPixel(camera, size);
  return [(x - size.width / 2) * units, (size.height / 2 - y) * units];
}

export interface Ray {
  readonly origin: Vec3;
  readonly direction: Vec3;
}

/** The ray through screen point `at` (pixels from the view's top left), from in front of the mesh. */
export function rayAt(
  camera: MeshCamera,
  size: ViewSize,
  at: readonly [number, number],
  depth: number,
): Ray {
  const [u, v] = screenOffset(camera, size, at);
  const right = rightOf(camera);
  const onPlane = add(camera.target, add(scale(right, u), scale(camera.up, v)));
  return { origin: sub(onPlane, scale(camera.direction, depth)), direction: camera.direction };
}

/** Where model point `p` is on screen (pixels from the view's top left). */
export function project(camera: MeshCamera, size: ViewSize, p: Vec3): [number, number] {
  const units = unitsPerPixel(camera, size);
  const offset = sub(p, camera.target);
  const right = rightOf(camera);
  return [
    size.width / 2 + dot(offset, right) / units,
    size.height / 2 - dot(offset, camera.up) / units,
  ];
}

export interface Hit {
  /** The triangle hit. */
  readonly face: number;
  /** Where, in model coordinates. */
  readonly point: Vec3;
  /** How far along the ray. */
  readonly distance: number;
}

/**
 * The nearest triangle the ray meets, front or back (Möller–Trumbore), or null. Every triangle is
 * tried; a mesh of a million triangles takes some milliseconds.
 */
export function pick(positions: Float32Array, faces: Uint32Array, ray: Ray): Hit | null {
  const [ox, oy, oz] = ray.origin;
  const [dx, dy, dz] = ray.direction;
  let best = Number.POSITIVE_INFINITY;
  let bestFace = -1;
  for (let f = 0; f < faces.length; f += 3) {
    const a = (faces[f] as number) * 3;
    const b = (faces[f + 1] as number) * 3;
    const c = (faces[f + 2] as number) * 3;
    const ax = positions[a] as number;
    const ay = positions[a + 1] as number;
    const az = positions[a + 2] as number;
    const e1x = (positions[b] as number) - ax;
    const e1y = (positions[b + 1] as number) - ay;
    const e1z = (positions[b + 2] as number) - az;
    const e2x = (positions[c] as number) - ax;
    const e2y = (positions[c + 1] as number) - ay;
    const e2z = (positions[c + 2] as number) - az;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tx = ox - ax;
    const ty = oy - ay;
    const tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t > 0 && t < best) {
      best = t;
      bestFace = f / 3;
    }
  }
  if (bestFace < 0) return null;
  return {
    face: bestFace,
    point: add(ray.origin, scale(ray.direction, best)),
    distance: best,
  };
}

/** The vertex of triangle `face` nearest to `point`. */
export function nearestCorner(
  positions: Float32Array,
  faces: Uint32Array,
  face: number,
  point: Vec3,
): number {
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let corner = 0; corner < 3; corner++) {
    const vertex = faces[face * 3 + corner] as number;
    const d = length(sub(vertexAt(positions, vertex), point));
    if (d < bestDistance) {
      bestDistance = d;
      best = vertex;
    }
  }
  return best;
}

export const vertexAt = (positions: Float32Array, vertex: number): Vec3 => [
  positions[vertex * 3] as number,
  positions[vertex * 3 + 1] as number,
  positions[vertex * 3 + 2] as number,
];

/** Each vertex's neighbours along the triangles' edges: those of vertex v are
 * `list[start[v]]` to `list[start[v + 1] - 1]` (a vertex may be listed twice). */
export interface Neighbours {
  readonly start: Uint32Array;
  readonly list: Uint32Array;
}

export function vertexNeighbours(faces: Uint32Array, vertices: number): Neighbours {
  const start = new Uint32Array(vertices + 1);
  for (const vertex of faces) start[vertex + 1] = (start[vertex + 1] as number) + 2;
  for (let v = 0; v < vertices; v++) start[v + 1] = (start[v + 1] as number) + (start[v] as number);
  const list = new Uint32Array(start[vertices] as number);
  const next = start.slice(0, vertices);
  for (let f = 0; f < faces.length; f += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const vertex = faces[f + corner] as number;
      const at = next[vertex] as number;
      list[at] = faces[f + ((corner + 1) % 3)] as number;
      list[at + 1] = faces[f + ((corner + 2) % 3)] as number;
      next[vertex] = at + 2;
    }
  }
  return { start, list };
}

/** The distance from `p` to the segment from `a` to `b`. */
export function segmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const span = dot(ab, ab);
  const t = span > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / span)) : 0;
  return length(sub(p, add(a, scale(ab, t))));
}

/**
 * The vertices a brush stroke from `from` to `to` covers: those within `radius` of the segment
 * (a disc when they are the same point) that the surface joins to `seeds` (the corners of the
 * triangle under the pointer) without leaving that band. So the brush follows the surface it
 * touches and never jumps to another part of the mesh that comes near: the next tooth, the other
 * side of a thin wall. A brush too small to reach a corner still takes the nearest one.
 */
export function surfaceNear(
  positions: Float32Array,
  neighbours: Neighbours,
  seeds: readonly number[],
  from: Vec3,
  to: Vec3,
  radius: number,
): number[] {
  const inside = (vertex: number) =>
    segmentDistance(vertexAt(positions, vertex), from, to) <= radius;
  const seen = new Set<number>(seeds);
  const found: number[] = [];
  const queue = seeds.filter(inside);
  if (queue.length === 0) {
    const nearest = seeds.reduce<number | undefined>(
      (best, vertex) =>
        best === undefined ||
        segmentDistance(vertexAt(positions, vertex), to, to) <
          segmentDistance(vertexAt(positions, best), to, to)
          ? vertex
          : best,
      undefined,
    );
    return nearest === undefined ? [] : [nearest];
  }
  while (queue.length > 0) {
    const vertex = queue.pop() as number;
    found.push(vertex);
    const end = neighbours.start[vertex + 1] as number;
    for (let at = neighbours.start[vertex] as number; at < end; at++) {
      const next = neighbours.list[at] as number;
      if (seen.has(next)) continue;
      seen.add(next);
      if (inside(next)) queue.push(next);
    }
  }
  return found.sort((a, b) => a - b);
}

/** Each vertex's normal: the area-weighted sum of its triangles' normals, of unit length. */
export function vertexNormals(positions: Float32Array, faces: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let f = 0; f < faces.length; f += 3) {
    const a = faces[f] as number;
    const b = faces[f + 1] as number;
    const c = faces[f + 2] as number;
    const pa = vertexAt(positions, a);
    const n = cross(sub(vertexAt(positions, b), pa), sub(vertexAt(positions, c), pa));
    for (const vertex of [a, b, c]) {
      normals[vertex * 3] = (normals[vertex * 3] as number) + n[0];
      normals[vertex * 3 + 1] = (normals[vertex * 3 + 1] as number) + n[1];
      normals[vertex * 3 + 2] = (normals[vertex * 3 + 2] as number) + n[2];
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const n = Math.hypot(normals[i] as number, normals[i + 1] as number, normals[i + 2] as number);
    if (n > 0) {
      normals[i] = (normals[i] as number) / n;
      normals[i + 1] = (normals[i + 1] as number) / n;
      normals[i + 2] = (normals[i + 2] as number) / n;
    }
  }
  return normals;
}

/** The union of two ascending index lists, ascending without repeats. */
export function union(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const x = a[i];
    const y = b[j];
    let next: number;
    if (y === undefined || (x !== undefined && x < y)) {
      next = x as number;
      i++;
    } else if (x === y) {
      next = x;
      i++;
      j++;
    } else {
      next = y;
      j++;
    }
    if (out[out.length - 1] !== next) out.push(next);
  }
  return out;
}

/** `a` without the indices of `b` (both ascending). */
export function difference(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  let j = 0;
  for (const x of a) {
    while (j < b.length && (b[j] as number) < x) j++;
    if (b[j] !== x) out.push(x);
  }
  return out;
}

/** Ascending, without repeats. */
export function sortedIndices(indices: Iterable<number>): number[] {
  return [...new Set(indices)].sort((a, b) => a - b);
}

/** A region shown on the mesh: its vertices, its colour (`#RRGGBB`) and its opacity (0–1). */
export interface Tint {
  readonly indices: Iterable<number>;
  readonly color: string;
  readonly alpha: number;
}

/**
 * The triangles regions cover, drawn over the surface: a triangle takes a region's colour when the
 * region holds its three corners (a later region over an earlier one), blended over the surface's
 * own colour at its corners, so a region's edge is the sharp edge of its triangles rather than a
 * blur across them. Vertices in `erased` (an eraser stroke in progress) are in no region. Writes
 * VTK cells (3, a, b, c) into `cells` and one RGB per triangle into `colors`; returns how many.
 */
export function regionFaces(
  faces: Uint32Array,
  baseColors: Uint8Array,
  tints: readonly Tint[],
  erased: Iterable<number> | null,
  cells: Uint32Array,
  colors: Uint8Array,
): number {
  const owner = new Int32Array(baseColors.length / 3).fill(-1);
  tints.forEach(({ indices }, index) => {
    for (const vertex of indices) if (vertex < owner.length) owner[vertex] = index;
  });
  if (erased) for (const vertex of erased) if (vertex < owner.length) owner[vertex] = -1;
  const rgbs = tints.map(({ color }) =>
    [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) || 0),
  );
  let count = 0;
  for (let f = 0; f < faces.length; f += 3) {
    const a = faces[f] as number;
    const b = faces[f + 1] as number;
    const c = faces[f + 2] as number;
    const index = owner[a] as number;
    if (index < 0 || owner[b] !== index || owner[c] !== index) continue;
    const rgb = rgbs[index] as number[];
    const alpha = (tints[index] as Tint).alpha;
    cells.set([3, a, b, c], count * 4);
    for (let channel = 0; channel < 3; channel++) {
      const base =
        ((baseColors[a * 3 + channel] as number) +
          (baseColors[b * 3 + channel] as number) +
          (baseColors[c * 3 + channel] as number)) /
        3;
      colors[count * 3 + channel] = Math.round(
        base * (1 - alpha) + (rgb[channel] as number) * alpha,
      );
    }
    count++;
  }
  return count;
}
