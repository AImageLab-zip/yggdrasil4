/**
 * Surfaces of a labelmap's labels for the volume rendering (spec §12): one closed triangle mesh
 * per label, in world coordinates (LPS mm) on the mask's geometry (`specs/geometry/volume-v1.md`),
 * with outward vertex normals. Naive surface nets over the label's voxels: one vertex per cell the
 * surface crosses, at the mean of the crossings, which is smoother than marching cubes on a binary
 * mask and needs no case table. Big labels are built on coarser voxels (`SurfaceBudget`): a block
 * of `step`³ voxels counts as the label where any of them is, so thin structures (a nerve canal, a
 * pulp) stay. Pure code, run in `surface.worker.ts`.
 */
import type { VolumeGeometry } from "@yggdrasil/specs";
import type { LabelmapVoxels } from "@yggdrasil/viewer-shell";

export interface LabelSurface {
  readonly value: number;
  /** x, y, z per vertex, LPS mm. */
  readonly points: Float32Array<ArrayBuffer>;
  /** Unit outward normal per vertex. */
  readonly normals: Float32Array<ArrayBuffer>;
  /** Three vertex indices per triangle. */
  readonly triangles: Uint32Array<ArrayBuffer>;
  /** The side, in voxels, of the blocks the surface was built on (1: every voxel). */
  readonly step: number;
}

/** How many grid cells the surfaces may cover: per label, and for every label together. */
export interface SurfaceBudget {
  readonly label: number;
  readonly total: number;
}

/**
 * About a second in a worker for a 512³ cone-beam CT with ToothFairy3's 77 labels; a label's own
 * surface stays fine up to 160³ voxels of its bounding box.
 */
export const SURFACE_BUDGET: SurfaceBudget = { label: 4_000_000, total: 24_000_000 };

type Vec3 = [number, number, number];
const AXES = [0, 1, 2] as const;

/**
 * The surfaces of labels `values` of a mask of `geometry`, in the order given; a value no voxel
 * holds has none.
 */
export function labelSurfaces(
  voxels: LabelmapVoxels,
  geometry: VolumeGeometry,
  values: readonly number[],
  budget: SurfaceBudget = SURFACE_BUDGET,
): LabelSurface[] {
  const [I, J, K] = geometry.dimensions;
  const wanted = values.filter((value) => Number.isInteger(value) && value > 0 && value <= 0xffff);
  if (wanted.length === 0 || voxels.length !== I * J * K) return [];
  const slot = new Int32Array(Math.max(...wanted) + 1).fill(-1);
  wanted.forEach((value, index) => {
    slot[value] = index;
  });
  const n = wanted.length;
  const lo = new Int32Array(n * 3).fill(0x7fffffff);
  const hi = new Int32Array(n * 3).fill(-1);
  let index = 0;
  for (let k = 0; k < K; k++) {
    for (let j = 0; j < J; j++) {
      for (let i = 0; i < I; i++, index++) {
        const value = voxels[index] ?? 0;
        if (value === 0 || value >= slot.length) continue;
        const s = slot[value] ?? -1;
        if (s < 0) continue;
        const b = s * 3;
        if (i < (lo[b] ?? 0)) lo[b] = i;
        if (i > (hi[b] ?? 0)) hi[b] = i;
        if (j < (lo[b + 1] ?? 0)) lo[b + 1] = j;
        if (j > (hi[b + 1] ?? 0)) hi[b + 1] = j;
        if (k < (lo[b + 2] ?? 0)) lo[b + 2] = k;
        if (k > (hi[b + 2] ?? 0)) hi[b + 2] = k;
      }
    }
  }
  const boxes = wanted.map((value, s) => {
    const min: Vec3 = [lo[s * 3] ?? 0, lo[s * 3 + 1] ?? 0, lo[s * 3 + 2] ?? 0];
    const max: Vec3 = [hi[s * 3] ?? -1, hi[s * 3 + 1] ?? -1, hi[s * 3 + 2] ?? -1];
    const size: Vec3 = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
    return { value, min, size, cells: max[0] < 0 ? 0 : size[0] * size[1] * size[2] };
  });
  const all = boxes.reduce((sum, box) => sum + box.cells, 0);
  const coarsest = Math.max(1, Math.ceil(Math.cbrt(all / budget.total)));
  const surfaces: LabelSurface[] = [];
  for (const { value, min, size, cells } of boxes) {
    if (cells === 0) continue;
    const step = Math.max(coarsest, Math.ceil(Math.cbrt(cells / budget.label)));
    // The label on blocks of step³ voxels, with a clear border so every surface closes.
    const dims: Vec3 = [
      Math.ceil(size[0] / step) + 2,
      Math.ceil(size[1] / step) + 2,
      Math.ceil(size[2] / step) + 2,
    ];
    const grid = new Uint8Array(dims[0] * dims[1] * dims[2]);
    for (let k = 0; k < size[2]; k++) {
      const gk = Math.floor(k / step) + 1;
      for (let j = 0; j < size[1]; j++) {
        const gj = Math.floor(j / step) + 1;
        const row = min[0] + I * (min[1] + j + J * (min[2] + k));
        const gRow = dims[0] * (gj + dims[1] * gk);
        for (let i = 0; i < size[0]; i++) {
          if (voxels[row + i] === value) grid[gRow + Math.floor(i / step) + 1] = 1;
        }
      }
    }
    const mesh = surfaceNets(grid, dims);
    if (mesh.triangles.length === 0) continue;
    surfaces.push({ value, step, ...toWorld(mesh, geometry, min, step) });
  }
  return surfaces;
}

interface GridMesh {
  /** Vertex positions in grid coordinates (grid points at integers). */
  readonly positions: Float32Array<ArrayBuffer>;
  readonly normals: Float32Array<ArrayBuffer>;
  readonly triangles: Uint32Array<ArrayBuffer>;
}

/** The 12 edges of a cell, as pairs of corners `dx + 2·dy + 4·dz`. */
const EDGES: readonly (readonly [number, number])[] = (() => {
  const edges: [number, number][] = [];
  for (let corner = 0; corner < 8; corner++) {
    for (const bit of [1, 2, 4]) if ((corner & bit) === 0) edges.push([corner, corner | bit]);
  }
  return edges;
})();

/** A growable typed array. */
class Growing<T extends Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>> {
  length = 0;
  constructor(
    public data: T,
    private readonly make: (size: number) => T,
  ) {}
  push3(a: number, b: number, c: number): void {
    if (this.length + 3 > this.data.length) {
      const next = this.make(Math.max(this.data.length * 2, 3 * 1024));
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
  done(): T {
    return this.data.slice(0, this.length) as T;
  }
}

/**
 * Naive surface nets on a binary grid (1 inside) whose border is clear: a closed mesh, triangles
 * wound counter-clockwise seen from outside, with area-weighted vertex normals.
 */
export function surfaceNets(grid: Uint8Array, dims: Vec3): GridMesh {
  const [n0, n1, n2] = dims;
  const [c0, c1] = [n0 - 1, n1 - 1];
  const cellIndex = new Int32Array(Math.max(0, c0 * c1 * (n2 - 1))).fill(-1);
  const positions = new Growing(new Float32Array(3 * 1024), (size) => new Float32Array(size));
  const corner = new Uint8Array(8);
  const offsets = [0, 1, n0, n0 + 1, n0 * n1, n0 * n1 + 1, n0 * n1 + n0, n0 * n1 + n0 + 1];
  let vertices = 0;
  for (let z = 0; z < n2 - 1; z++) {
    for (let y = 0; y < c1; y++) {
      for (let x = 0; x < c0; x++) {
        const base = x + n0 * (y + n1 * z);
        let inside = 0;
        for (let c = 0; c < 8; c++) {
          corner[c] = grid[base + (offsets[c] ?? 0)] ?? 0;
          inside += corner[c] ?? 0;
        }
        if (inside === 0 || inside === 8) continue;
        let [sx, sy, sz, count] = [0, 0, 0, 0];
        for (const [a, b] of EDGES) {
          if (corner[a] === corner[b]) continue;
          // The crossing of a binary edge is its midpoint.
          sx += ((a & 1) + (b & 1)) / 2;
          sy += (((a >> 1) & 1) + ((b >> 1) & 1)) / 2;
          sz += (((a >> 2) & 1) + ((b >> 2) & 1)) / 2;
          count++;
        }
        cellIndex[x + c0 * (y + c1 * z)] = vertices++;
        positions.push3(x + sx / count, y + sy / count, z + sz / count);
      }
    }
  }
  const triangles = new Growing(new Uint32Array(3 * 1024), (size) => new Uint32Array(size));
  const cell = (x: number, y: number, z: number) => cellIndex[x + c0 * (y + c1 * z)] ?? -1;
  const at: Vec3 = [0, 0, 0];
  const stride: Vec3 = [1, n0, n0 * n1];
  for (let z = 0; z < n2; z++) {
    for (let y = 0; y < n1; y++) {
      for (let x = 0; x < n0; x++) {
        const p = x + n0 * (y + n1 * z);
        const here = grid[p] ?? 0;
        at[0] = x;
        at[1] = y;
        at[2] = z;
        for (const a of AXES) {
          if (at[a] === dims[a] - 1) continue;
          if ((grid[p + stride[a]] ?? 0) === here) continue;
          const b = AXES[(a + 1) % 3] ?? 0;
          const c = AXES[(a + 2) % 3] ?? 0;
          if (at[b] < 1 || at[c] < 1 || at[b] > dims[b] - 2 || at[c] > dims[c] - 2) continue;
          // The four cells around the edge, counter-clockwise seen from +a (b × c = a).
          const around = (db: number, dc: number) => {
            const q: Vec3 = [at[0], at[1], at[2]];
            q[b] -= db;
            q[c] -= dc;
            return cell(q[0], q[1], q[2]);
          };
          const [q00, q10, q11, q01] = [around(1, 1), around(0, 1), around(0, 0), around(1, 0)];
          if (q00 < 0 || q10 < 0 || q11 < 0 || q01 < 0) continue;
          // Inside at the edge's start: the surface faces +a.
          if (here) {
            triangles.push3(q00, q10, q11);
            triangles.push3(q00, q11, q01);
          } else {
            triangles.push3(q00, q11, q10);
            triangles.push3(q00, q01, q11);
          }
        }
      }
    }
  }
  const points = positions.done();
  const faces = triangles.done();
  const normals = new Float32Array(points.length);
  for (let t = 0; t < faces.length; t += 3) {
    const [ia, ib, ic] = [(faces[t] ?? 0) * 3, (faces[t + 1] ?? 0) * 3, (faces[t + 2] ?? 0) * 3];
    const u: Vec3 = [0, 1, 2].map((d) => (points[ib + d] ?? 0) - (points[ia + d] ?? 0)) as Vec3;
    const v: Vec3 = [0, 1, 2].map((d) => (points[ic + d] ?? 0) - (points[ia + d] ?? 0)) as Vec3;
    const nx = u[1] * v[2] - u[2] * v[1];
    const ny = u[2] * v[0] - u[0] * v[2];
    const nz = u[0] * v[1] - u[1] * v[0];
    for (const i of [ia, ib, ic]) {
      normals[i] = (normals[i] ?? 0) + nx;
      normals[i + 1] = (normals[i + 1] ?? 0) + ny;
      normals[i + 2] = (normals[i + 2] ?? 0) + nz;
    }
  }
  return { positions: points, normals, triangles: faces };
}

/**
 * Grid coordinates to world: grid point `g` is the block whose voxels start at
 * `min + (g − 1)·step`, centred `(step − 1)/2` further. Normals go through the inverse transpose
 * (the directions are orthonormal), so they stay outward whatever the axes' handedness.
 */
function toWorld(
  mesh: GridMesh,
  { origin, spacing, direction }: VolumeGeometry,
  min: Vec3,
  step: number,
): Pick<LabelSurface, "points" | "normals" | "triangles"> {
  const points = new Float32Array(mesh.positions.length);
  const normals = new Float32Array(mesh.normals.length);
  const shift = (step - 1) / 2;
  for (let v = 0; v < points.length; v += 3) {
    let [x, y, z] = [origin[0], origin[1], origin[2]];
    let [nx, ny, nz] = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      const index = ((mesh.positions[v + a] ?? 0) - 1) * step + (min[a] ?? 0) + shift;
      const axis = direction[a] ?? [0, 0, 0];
      const mm = index * (spacing[a] ?? 1);
      x += mm * axis[0];
      y += mm * axis[1];
      z += mm * axis[2];
      const n = (mesh.normals[v + a] ?? 0) / ((spacing[a] ?? 1) * step);
      nx += n * axis[0];
      ny += n * axis[1];
      nz += n * axis[2];
    }
    const length = Math.hypot(nx, ny, nz) || 1;
    points[v] = x;
    points[v + 1] = y;
    points[v + 2] = z;
    normals[v] = nx / length;
    normals[v + 1] = ny / length;
    normals[v + 2] = nz / length;
  }
  return { points, normals, triangles: mesh.triangles };
}
