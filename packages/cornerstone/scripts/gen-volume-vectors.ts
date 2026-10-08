// Writes the shared volume geometry vectors to specs/geometry/vectors/volume-v1.json: small
// NIfTI and NRRD files built from a chosen canonical geometry (volume-v1.md §4, §5), and a DICOM
// series' instance placement (§3), with the geometry a reader must find and the voxel values.
// Vitest (`tests/vectors.test.ts`) and the SDK (`tests/test_volume_vectors.py`) read them.
// Run through `make gen`; CI fails if the committed vectors drift.

import { mkdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];

interface Geometry {
  dimensions: Vec3;
  spacing: Vec3;
  origin: Vec3;
  direction: Mat3;
}

/** Voxel `[i, j, k]` holds `base + i·steps[0] + j·steps[1] + k·steps[2]`. */
interface Voxels {
  base: number;
  steps: Vec3;
}

const OUT = new URL("../../../specs/geometry/vectors/", import.meta.url);

const flip = (v: Vec3): Vec3 => [-v[0], -v[1], v[2]];
const scaled = (v: Vec3, s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s];
const negated = (v: Vec3): Vec3 => scaled(v, -1);

/** The rotation by `degrees` about `axis` (Rodrigues), as its columns. */
function rotation(axis: Vec3, degrees: number): Mat3 {
  const n = Math.hypot(...axis);
  const [x, y, z] = scaled(axis, 1 / n);
  const t = (degrees * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const C = 1 - c;
  // Rows of the matrix; columns are what the geometry needs.
  const rows: Mat3 = [
    [c + x * x * C, x * y * C - z * s, x * z * C + y * s],
    [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
    [z * x * C - y * s, z * y * C + x * s, c + z * z * C],
  ];
  return [0, 1, 2].map((a) => rows.map((row) => row[a] ?? 0)) as Mat3;
}

function geometry(dimensions: Vec3, spacing: Vec3, origin: Vec3, direction: Mat3): Geometry {
  return { dimensions, spacing, origin, direction };
}

/** The RAS affine's columns (scaled by the spacing) and offset (§4.3, inverted). */
function rasAffine(g: Geometry): { columns: Mat3; offset: Vec3 } {
  const columns = g.direction.map((d, a) => flip(scaled(d, g.spacing[a] ?? 1))) as Mat3;
  return { columns, offset: flip(g.origin) };
}

function voxelValues(g: Geometry, v: Voxels): number[] {
  const [I, J, K] = g.dimensions;
  const out: number[] = [];
  for (let k = 0; k < K; k++) {
    for (let j = 0; j < J; j++) {
      for (let i = 0; i < I; i++)
        out.push(v.base + i * v.steps[0] + j * v.steps[1] + k * v.steps[2]);
    }
  }
  return out;
}

type Datatype = "uint8" | "int16" | "uint16" | "float32";
const NIFTI_CODES: Record<Datatype, [number, number]> = {
  uint8: [2, 8],
  int16: [4, 16],
  uint16: [512, 16],
  float32: [16, 32],
};

function encode(values: number[], type: Datatype, little: boolean): Uint8Array {
  const size = NIFTI_CODES[type][1] / 8;
  const out = new Uint8Array(values.length * size);
  const view = new DataView(out.buffer);
  values.forEach((value, n) => {
    const at = n * size;
    if (type === "uint8") view.setUint8(at, value);
    else if (type === "int16") view.setInt16(at, value, little);
    else if (type === "uint16") view.setUint16(at, value, little);
    else view.setFloat32(at, value, little);
  });
  return out;
}

/** A unit quaternion (b, c, d, with a ≥ 0) of a proper rotation given by its columns. */
function quaternion(columns: Mat3): Vec3 {
  const r = (row: number, column: number) => columns[column]?.[row] ?? 0;
  const trace = r(0, 0) + r(1, 1) + r(2, 2);
  let q: [number, number, number, number];
  if (trace > 0) {
    const s = 2 * Math.sqrt(1 + trace);
    q = [s / 4, (r(2, 1) - r(1, 2)) / s, (r(0, 2) - r(2, 0)) / s, (r(1, 0) - r(0, 1)) / s];
  } else if (r(0, 0) >= r(1, 1) && r(0, 0) >= r(2, 2)) {
    const s = 2 * Math.sqrt(1 + r(0, 0) - r(1, 1) - r(2, 2));
    q = [(r(2, 1) - r(1, 2)) / s, s / 4, (r(0, 1) + r(1, 0)) / s, (r(0, 2) + r(2, 0)) / s];
  } else if (r(1, 1) >= r(2, 2)) {
    const s = 2 * Math.sqrt(1 + r(1, 1) - r(0, 0) - r(2, 2));
    q = [(r(0, 2) - r(2, 0)) / s, (r(0, 1) + r(1, 0)) / s, s / 4, (r(1, 2) + r(2, 1)) / s];
  } else {
    const s = 2 * Math.sqrt(1 + r(2, 2) - r(0, 0) - r(1, 1));
    q = [(r(1, 0) - r(0, 1)) / s, (r(0, 2) + r(2, 0)) / s, (r(1, 2) + r(2, 1)) / s, s / 4];
  }
  const sign = q[0] < 0 ? -1 : 1;
  return [q[1] * sign, q[2] * sign, q[3] * sign];
}

interface NiftiOptions {
  version: 1 | 2;
  transform: "sform" | "qform" | "none";
  /** xyzt_units' spatial code: 1 metres, 2 millimetres, 3 micrometres. */
  units: 1 | 2 | 3;
  type: Datatype;
  little: boolean;
  gzip: boolean;
}

/** A single-file NIfTI holding `values` on `g`, written as `options` say. */
function nifti(g: Geometry, v: Voxels, options: NiftiOptions): Uint8Array {
  const perMm = { 1: 0.001, 2: 1, 3: 1000 }[options.units];
  const { columns, offset } = rasAffine(g);
  const [code, bitpix] = NIFTI_CODES[options.type];
  const two = options.version === 2;
  const headerSize = two ? 540 : 348;
  const voxOffset = two ? 544 : 352;
  const data = encode(voxelValues(g, v), options.type, options.little);
  const out = new Uint8Array(voxOffset + data.length);
  const view = new DataView(out.buffer);
  const le = options.little;
  const float = (at: number, value: number) =>
    two ? view.setFloat64(at, value, le) : view.setFloat32(at, value, le);
  const at = two
    ? { pixdim: 104, units: 500, qcode: 344, scode: 348, quat: 352, srow: 400 }
    : { pixdim: 76, units: 123, qcode: 252, scode: 254, quat: 256, srow: 280 };
  const step = two ? 8 : 4;
  view.setInt32(0, headerSize, le);
  const dims = [3, ...g.dimensions, 1, 1, 1, 1];
  if (two) {
    out.set([0x6e, 0x2b, 0x32, 0, 0x0d, 0x0a, 0x1a, 0x0a], 4);
    view.setInt16(12, code, le);
    view.setInt16(14, bitpix, le);
    for (const [i, n] of dims.entries()) view.setBigInt64(16 + 8 * i, BigInt(n), le);
    view.setBigInt64(168, BigInt(voxOffset), le);
    view.setInt32(at.units, options.units, le);
    view.setInt32(at.qcode, options.transform === "qform" ? 1 : 0, le);
    view.setInt32(at.scode, options.transform === "sform" ? 2 : 0, le);
  } else {
    for (const [i, n] of dims.entries()) view.setInt16(40 + 2 * i, n, le);
    view.setInt16(70, code, le);
    view.setInt16(72, bitpix, le);
    view.setFloat32(108, voxOffset, le);
    view.setUint8(at.units, options.units);
    view.setInt16(at.qcode, options.transform === "qform" ? 1 : 0, le);
    view.setInt16(at.scode, options.transform === "sform" ? 2 : 0, le);
    out.set([0x6e, 0x2b, 0x31, 0], 344);
  }
  // pixdim[1..3] is the spacing; pixdim[0] is qfac, with −1 for a left-handed qform.
  const axes = columns.map((c, a) => scaled(c, 1 / (g.spacing[a] ?? 1))) as Mat3;
  const [x, y, z] = axes;
  const det =
    x[0] * (y[1] * z[2] - y[2] * z[1]) -
    y[0] * (x[1] * z[2] - x[2] * z[1]) +
    z[0] * (x[1] * y[2] - x[2] * y[1]);
  const qfac = det < 0 ? -1 : 1;
  float(at.pixdim, options.transform === "qform" ? qfac : 1);
  for (const [a, s] of g.spacing.entries()) float(at.pixdim + step * (a + 1), s * perMm);
  if (options.transform === "qform") {
    const proper: Mat3 = [x, y, scaled(z, qfac)];
    for (const [i, value] of [...quaternion(proper), ...scaled(offset, perMm)].entries()) {
      float(at.quat + step * i, value);
    }
  }
  if (options.transform === "sform") {
    for (let row = 0; row < 3; row++) {
      const values = [...columns.map((c) => (c[row] ?? 0) * perMm), (offset[row] ?? 0) * perMm];
      for (const [i, value] of values.entries()) float(at.srow + step * (4 * row + i), value);
    }
  }
  out.set(data, voxOffset);
  return options.gzip ? gzipSync(out) : out;
}

interface NrrdOptions {
  space: "right-anterior-superior" | "left-posterior-superior";
  type: Datatype;
  little: boolean;
  encoding: "raw" | "gzip";
}

const NRRD_TYPES: Record<Datatype, string> = {
  uint8: "uchar",
  int16: "short",
  uint16: "ushort",
  float32: "float",
};

/** An attached NRRD holding `values` on `g`. */
function nrrd(g: Geometry, v: Voxels, options: NrrdOptions): Uint8Array {
  const toSpace = options.space === "left-posterior-superior" ? (x: Vec3) => x : flip;
  const vector = (x: Vec3) => `(${x.map((n) => String(n)).join(",")})`;
  const directions = g.direction.map((d, a) => vector(toSpace(scaled(d, g.spacing[a] ?? 1))));
  const header = [
    "NRRD0004",
    "# Yggdrasil volume-v1 vector",
    `type: ${NRRD_TYPES[options.type]}`,
    "dimension: 3",
    `space: ${options.space}`,
    `sizes: ${g.dimensions.join(" ")}`,
    `space directions: ${directions.join(" ")}`,
    "kinds: domain domain domain",
    `endian: ${options.little ? "little" : "big"}`,
    `encoding: ${options.encoding}`,
    `space origin: ${vector(toSpace(g.origin))}`,
    "",
    "",
  ].join("\n");
  const data = encode(voxelValues(g, v), options.type, options.little);
  const body = options.encoding === "gzip" ? gzipSync(data) : data;
  const head = new TextEncoder().encode(header);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

const oblique = rotation([1, 2, 3], 30);
const tilted = rotation([0, 0, 1], 15);
const leftHanded: Mat3 = [tilted[0], tilted[1], negated(tilted[2])];
const halfTurn = rotation([0, 1, 1], 180);
const steps: Vec3 = [1, 7, 31];

const files = [
  {
    name: "nifti1-sform-oblique-gzip",
    description: "NIfTI-1, sform (code 2), oblique axes, int16, gzipped",
    geometry: geometry([5, 4, 3], [0.8, 1.25, 2.5], [12.5, -30, 41], oblique),
    voxels: { base: -40, steps },
    options: { version: 1, transform: "sform", units: 2, type: "int16", little: true, gzip: true },
  },
  {
    name: "nifti1-qform-left-handed",
    description: "NIfTI-1, qform only with qfac −1 (left-handed axes), uint8",
    geometry: geometry([4, 3, 5], [1.5, 1.5, 3], [-20, 10, 5], leftHanded),
    voxels: { base: 2, steps },
    options: { version: 1, transform: "qform", units: 2, type: "uint8", little: true, gzip: false },
  },
  {
    name: "nifti1-qform-half-turn-gzip",
    description: "NIfTI-1, qform only, a 180° rotation (quaternion a = 0), int16, gzipped",
    geometry: geometry([3, 4, 2], [2, 1, 0.5], [7, -8, 9], halfTurn),
    voxels: { base: 0, steps },
    options: { version: 1, transform: "qform", units: 2, type: "int16", little: true, gzip: true },
  },
  {
    name: "nifti1-pixdim-metres",
    description: "NIfTI-1 without a transform (pixdim only), spacing in metres, big-endian uint16",
    geometry: geometry(
      [3, 2, 4],
      [2, 3, 4],
      [0, 0, 0],
      [flip([1, 0, 0]), flip([0, 1, 0]), [0, 0, 1]],
    ),
    voxels: { base: 500, steps },
    options: {
      version: 1,
      transform: "none",
      units: 1,
      type: "uint16",
      little: false,
      gzip: false,
    },
  },
  {
    name: "nifti2-sform-micrometres-big-endian",
    description: "NIfTI-2, big-endian, sform in micrometres, oblique axes, float32",
    geometry: geometry([3, 4, 2], [0.5, 0.75, 1.5], [-3.5, 4.25, -60], rotation([2, -1, 1], 50)),
    voxels: { base: -1.5, steps },
    options: {
      version: 2,
      transform: "sform",
      units: 3,
      type: "float32",
      little: false,
      gzip: false,
    },
  },
] as const;

const nrrds = [
  {
    name: "nrrd-ras-oblique-gzip",
    description: "NRRD, space RAS, oblique axes, int16, gzip encoding",
    geometry: geometry([4, 5, 3], [0.9, 1.1, 2], [30, -12.5, 8], oblique),
    voxels: { base: -100, steps },
    options: { space: "right-anterior-superior", type: "int16", little: true, encoding: "gzip" },
  },
  {
    name: "nrrd-lps-left-handed-raw",
    description: "NRRD, space LPS, left-handed axes, big-endian uint16, raw encoding",
    geometry: geometry([5, 3, 4], [1.2, 0.6, 3.3], [-15, 22, -7], leftHanded),
    voxels: { base: 1000, steps },
    options: { space: "left-posterior-superior", type: "uint16", little: false, encoding: "raw" },
  },
] as const;

/**
 * A DICOM series of 5 oblique slices, 2.5 mm apart, listed out of order: each slice's Image
 * Position (Patient), as instances of a single-frame series or frames of an Enhanced CT.
 */
function dicomSeries() {
  const r = rotation([1, 1, 0], 20);
  const [row, column, normal] = r;
  const spacing: Vec3 = [0.7, 0.6, 2.5];
  const origin: Vec3 = [5, -3, 7];
  const order = [3, 0, 4, 1, 2];
  const position = (k: number) => origin.map((o, a) => o + k * spacing[2] * (normal[a] ?? 0));
  return {
    name: "dicom-oblique-shuffled",
    description:
      "Five oblique slices listed out of order (slice k of each item in `slices`); stored values are value + 1024 with Rescale Intercept −1024",
    rows: 3,
    columns: 4,
    pixelSpacing: [spacing[1], spacing[0]],
    imageOrientationPatient: [...row, ...column],
    rescale: { slope: 1, intercept: -1024 },
    slices: order.map((k) => ({ k, imagePositionPatient: position(k) })),
    geometry: geometry([4, 3, 5], spacing, origin, r),
    voxels: { base: -20, steps },
  };
}

mkdirSync(OUT, { recursive: true });
writeFileSync(
  new URL("volume-v1.json", OUT),
  `${JSON.stringify(
    {
      description:
        "Shared vectors of specs/geometry/volume-v1.md: files whose canonical geometry is `geometry` (§4, §5) and whose voxel [i, j, k] holds voxels.base + i·steps[0] + j·steps[1] + k·steps[2]; a DICOM series' placement (§3).",
      files: [
        ...files.map(({ options, ...vector }) => ({
          ...vector,
          format: "nifti",
          file: base64(nifti(vector.geometry, vector.voxels, options)),
        })),
        ...nrrds.map(({ options, ...vector }) => ({
          ...vector,
          format: "nrrd",
          file: base64(nrrd(vector.geometry, vector.voxels, options)),
        })),
      ],
      dicom: [dicomSeries()],
    },
    null,
    2,
  )}\n`,
);
