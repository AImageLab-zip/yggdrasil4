/**
 * Canonical volume geometry (`specs/geometry/volume-v1.md`): vector helpers, the geometry of a
 * DICOM series from its assets' metadata (§3) and world/index mapping. No Cornerstone import, so
 * it runs in unit tests and workers.
 */
import type { ViewerAsset } from "@yggdrasil/plugin-api";
import type { VolumeGeometry, VolumeKey } from "@yggdrasil/specs";

export type Vec3 = readonly [number, number, number];

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scaled = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => scaled(a, 1 / norm(a));

/** Tolerance on direction cosines (§2). */
export const EPS_DIR = 1e-4;
/** Tolerance on positions and spacings, for spacing `s` (§2). */
export const epsMm = (s: number) => Math.max(0.01, 0.01 * s);

/** Whether three unit vectors are orthonormal within {@link EPS_DIR} (§2). */
export function orthonormal(direction: readonly Vec3[]): boolean {
  return direction.every(
    (a, i) =>
      Math.abs(norm(a) - 1) <= EPS_DIR &&
      direction.slice(i + 1).every((b) => Math.abs(dot(a, b)) <= EPS_DIR),
  );
}

/** The LPS position of continuous voxel index `[i, j, k]`. */
export function indexToWorld({ origin, spacing, direction }: VolumeGeometry, index: Vec3): Vec3 {
  const along = (axis: 0 | 1 | 2) => scaled(direction[axis], index[axis] * spacing[axis]);
  return add(add(add(origin, along(0)), along(1)), along(2));
}

/** The continuous voxel index at an LPS position (the directions are orthonormal). */
export function worldToIndex({ origin, spacing, direction }: VolumeGeometry, world: Vec3): Vec3 {
  const offset = sub(world, origin);
  const along = (axis: 0 | 1 | 2) => dot(offset, direction[axis]) / spacing[axis];
  return [along(0), along(1), along(2)];
}

/** Why a DICOM series is not one volume (§3); it may still be shown as a 2D stack. */
export type NotAVolume =
  /** An instance lacks its position, orientation, rows or columns. */
  | "missing"
  /** A multi-frame instance without per-frame positions in its metadata (`framePositions`). */
  | "multi-frame"
  /** Rows, columns, pixel spacing or orientation differ, or the orientation is not orthogonal. */
  | "inconsistent"
  /** Instances at the same position: echoes, phases or repeated acquisitions. */
  | "several-volumes"
  /** Irregular slice spacing or a gantry tilt. */
  | "irregular";

/** One slice of a DICOM volume: an instance, or a frame (1-based) of a multi-frame instance. */
export interface DicomSlice {
  readonly assetId: string;
  readonly frame?: number;
}

export type DicomVolume =
  | {
      readonly ok: true;
      readonly geometry: VolumeGeometry;
      /** The asset of each slice, in slice order (k); a multi-frame instance's repeats. */
      readonly order: readonly string[];
      /** Each slice in slice order (k), with its frame for multi-frame instances. */
      readonly slices: readonly DicomSlice[];
    }
  | { readonly ok: false; readonly reason: NotAVolume };

/**
 * The canonical geometry of a DICOM series from its assets' metadata (§3), with its slices in
 * order (k), before any instance is downloaded. The frames of enhanced multi-frame instances are
 * slices too, placed by the positions their functional groups give (`framePositions`).
 */
export function dicomVolume(assets: readonly ViewerAsset[]): DicomVolume {
  const fail = (reason: NotAVolume): DicomVolume => ({ ok: false, reason });
  type Dicom = NonNullable<ViewerAsset["meta"]["dicom"]>;
  const placed: {
    id: string;
    frame: number | undefined;
    dicom: Dicom;
    position: Vec3;
    iop: NonNullable<Dicom["imageOrientationPatient"]>;
  }[] = [];
  for (const { id, meta } of assets) {
    const dicom = meta.dicom;
    const { imagePositionPatient: position, imageOrientationPatient: iop } = dicom ?? {};
    if (!dicom) return fail("missing");
    const frames = dicom.frames ?? 1;
    const positions = dicom.framePositions;
    if (!positions && frames > 1) return fail("multi-frame");
    if (!iop || !dicom.rows || !dicom.columns) return fail("missing");
    if (positions) {
      if (positions.length !== frames) return fail("multi-frame");
      positions.forEach((at, f) => {
        placed.push({ id, frame: frames > 1 ? f + 1 : undefined, dicom, position: at, iop });
      });
      continue;
    }
    if (!position) return fail("missing");
    placed.push({ id, frame: undefined, dicom, position, iop });
  }
  const [first] = placed;
  if (!first) return fail("missing");

  // 1. Consistency.
  const spacingOf = (ps: readonly number[] | undefined) => ps ?? [1, 1];
  const [rowSpacing = 1, columnSpacing = 1] = spacingOf(first.dicom.pixelSpacing);
  for (const { dicom, iop } of placed) {
    const [rs = 1, cs = 1] = spacingOf(dicom.pixelSpacing);
    if (
      dicom.rows !== first.dicom.rows ||
      dicom.columns !== first.dicom.columns ||
      Math.abs(rs - rowSpacing) > epsMm(rowSpacing) ||
      Math.abs(cs - columnSpacing) > epsMm(columnSpacing) ||
      iop.some((value, i) => Math.abs(value - (first.iop[i] ?? 0)) > EPS_DIR)
    ) {
      return fail("inconsistent");
    }
  }

  // 2. Axes.
  const [r0, r1, r2, c0, c1, c2] = first.iop;
  const r = unit([r0, r1, r2]);
  const c = unit([c0, c1, c2]);
  if (Math.abs(dot(r, c)) > EPS_DIR) return fail("inconsistent");
  const n = unit(cross(r, c));

  // 3. Sorting.
  const sorted = placed
    .map((item) => ({ ...item, along: dot(n, item.position) }))
    .sort((a, b) => a.along - b.along);
  const head = sorted[0] ?? { along: 0, position: first.position };
  const last = sorted.at(-1) ?? head;
  const count = sorted.length;

  // 4. Slice axis: one slice is Slice Thickness thick, when its metadata has it.
  let sliceSpacing = count === 1 ? (first.dicom.sliceThickness ?? 1) : 1;
  if (count > 1) {
    sliceSpacing = (last.along - head.along) / (count - 1);
    const eps = epsMm(sliceSpacing);
    for (let m = 1; m < count; m++) {
      const step = (sorted[m]?.along ?? 0) - (sorted[m - 1]?.along ?? 0);
      if (step < eps) return fail("several-volumes");
      if (Math.abs(step - sliceSpacing) > eps) return fail("irregular");
    }
    for (const item of sorted) {
      const inPlane = sub(sub(item.position, head.position), scaled(n, item.along - head.along));
      if (norm(inPlane) > eps) return fail("irregular");
    }
  }

  return {
    ok: true,
    order: sorted.map(({ id }) => id),
    slices: sorted.map(({ id, frame }) =>
      frame === undefined ? { assetId: id } : { assetId: id, frame },
    ),
    geometry: {
      dimensions: [first.dicom.columns ?? 1, first.dicom.rows ?? 1, count],
      spacing: [columnSpacing, rowSpacing, sliceSpacing],
      origin: [...head.position],
      direction: [[...r], [...c], [...n]],
    },
  };
}

/** One volume of a series that holds several (volume-v1.md §7): its key and its assets. */
export interface SeriesVolume {
  readonly key: VolumeKey;
  readonly assets: readonly ViewerAsset[];
}

type DicomKeyField =
  | "echoNumber"
  | "temporalPosition"
  | "diffusionBValue"
  | "diffusionDirection"
  | "triggerTime";

/** The distinguishing attributes, in the order §7 takes them (b-value and orientation as one). */
const DISTINGUISHING: readonly (readonly DicomKeyField[])[] = [
  ["echoNumber"],
  ["temporalPosition"],
  ["diffusionBValue", "diffusionDirection"],
  ["triggerTime"],
];

/** Positions closer than this along the normal are one position, for Trigger Time (§7). */
const SAME_POSITION_MM = 0.01;

/**
 * The most instances at one position of a series (§7): positions along the normal of the first
 * instance's orientation, within {@link SAME_POSITION_MM}. Undefined when an instance has no
 * single-frame placement.
 */
function crowdedPosition(assets: readonly ViewerAsset[]): number | undefined {
  const iop = assets[0]?.meta.dicom?.imageOrientationPatient;
  if (!iop) return undefined;
  const n = cross([iop[0], iop[1], iop[2]], [iop[3], iop[4], iop[5]]);
  const along: number[] = [];
  for (const { meta } of assets) {
    const position = meta.dicom?.imagePositionPatient;
    if (!position || (meta.dicom?.frames ?? 1) > 1) return undefined;
    along.push(dot(n, position));
  }
  along.sort((a, b) => a - b);
  let most = 0;
  let run = 0;
  along.forEach((value, i) => {
    run = i > 0 && value - (along[i - 1] ?? value) < SAME_POSITION_MM ? run + 1 : 1;
    most = Math.max(most, run);
  });
  return most;
}

/** An asset's values of `fields`, as a key (absent values left out). */
function keyOf(asset: ViewerAsset, fields: readonly DicomKeyField[]): VolumeKey {
  const dicom = asset.meta.dicom ?? {};
  const key: Record<string, unknown> = {};
  for (const field of fields) {
    const value = dicom[field];
    if (value !== undefined) key[field] = Array.isArray(value) ? [...value] : value;
  }
  return key as VolumeKey;
}

/** Orders keys attribute by attribute (§7): a missing value first, then ascending. */
export function compareKeys(a: VolumeKey, b: VolumeKey): number {
  const fields = [...DISTINGUISHING.flat(), "index"] as const;
  for (const field of fields) {
    const [x, y] = [a[field], b[field]];
    if (x === y) continue;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const [xs, ys] = [[x].flat() as number[], [y].flat() as number[]];
    for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
      const difference = (xs[i] ?? 0) - (ys[i] ?? 0);
      if (difference !== 0) return difference;
    }
  }
  return 0;
}

/**
 * The volumes of a DICOM series that is not one volume because instances share positions
 * (volume-v1.md §7): grouped by Echo Numbers, then Temporal Position Identifier, then the
 * diffusion b-value and orientation, then Trigger Time (one group per cardiac phase), taking as few of them as leave no group with two instances at
 * one position, in key order. Null when the series is not split that way (one volume, another
 * reason, or nothing tells its volumes apart). Each volume's geometry is `dicomVolume` of its
 * assets, which may still refuse it (irregular spacing, for example).
 */
export function splitVolumes(assets: readonly ViewerAsset[]): SeriesVolume[] | null {
  if (assets.length < 2 || !assets.every(({ meta }) => meta.format === "dicom" && meta.dicom)) {
    return null;
  }
  const whole = dicomVolume(assets);
  if (whole.ok || whole.reason !== "several-volumes") return null;
  const kept: DicomKeyField[] = [];
  for (const fields of DISTINGUISHING) {
    const values = new Set(assets.map((asset) => JSON.stringify(keyOf(asset, fields))));
    if (values.size < 2) continue;
    // Trigger Time names a cardiac phase only when it makes one group per phase: as many as the
    // instances at the most crowded position (acquisitions of several slices in separate breath
    // holds have trigger times that differ from slice to slice).
    if (fields.includes("triggerTime") && values.size !== crowdedPosition(assets)) continue;
    kept.push(...fields);
    const groups = new Map<string, { key: VolumeKey; assets: ViewerAsset[] }>();
    for (const asset of assets) {
      const key = keyOf(asset, kept);
      const id = JSON.stringify(key);
      const group = groups.get(id) ?? { key, assets: [] };
      group.assets.push(asset);
      groups.set(id, group);
    }
    const volumes = [...groups.values()];
    if (volumes.length < 2) continue;
    const separate = volumes.every((volume) => {
      const layout = dicomVolume(volume.assets);
      return layout.ok || layout.reason !== "several-volumes";
    });
    if (!separate) continue;
    if (volumes.some(({ key }) => Object.keys(key).length === 0)) return null;
    return volumes.sort((a, b) => compareKeys(a.key, b.key));
  }
  return null;
}
