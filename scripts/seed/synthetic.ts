/**
 * Synthetic images for the demo project: a small CT series as DICOM Part 10 files, an MR
 * volume as NIfTI-1 and a clinical photo as PNG. Every pixel is generated: no real patient
 * data is involved, so the files are fit for a project that has not passed gate G2.
 */
import { randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

// --- DICOM -------------------------------------------------------------------------------------

/** VRs whose explicit-VR length field is 4 bytes, after 2 reserved bytes. */
const LONG_VRS = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);

interface DataElement {
  readonly tag: number;
  readonly vr: string;
  readonly value: Uint8Array;
}

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

function text(tag: number, vr: string, value: string): DataElement {
  // UIs pad with NUL, other text VRs with a space, to an even length.
  const padded = value.length % 2 === 0 ? value : value + (vr === "UI" ? "\0" : " ");
  return { tag, vr, value: ascii(padded) };
}

function uint16(tag: number, value: number): DataElement {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value, true);
  return { tag, vr: "US", value: bytes };
}

function uint32(tag: number, value: number): DataElement {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return { tag, vr: "UL", value: bytes };
}

function encodeElements(elements: readonly DataElement[]): Uint8Array {
  const sorted = [...elements].sort((a, b) => a.tag - b.tag);
  const parts = sorted.map(({ tag, vr, value }) => {
    const long = LONG_VRS.has(vr);
    const head = new Uint8Array(long ? 12 : 8);
    const view = new DataView(head.buffer);
    view.setUint16(0, tag >>> 16, true);
    view.setUint16(2, tag & 0xffff, true);
    head.set(ascii(vr), 4);
    if (long) view.setUint32(8, value.length, true);
    else view.setUint16(6, value.length, true);
    return concat([head, value]);
  });
  return concat(parts);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** A UID under the `2.25` arc, from a random UUID (ITU-T X.667). */
export function newUid(): string {
  return `2.25.${BigInt(`0x${randomUUID().replaceAll("-", "")}`)}`;
}

const CT_IMAGE_STORAGE = "1.2.840.10008.5.1.4.1.1.2";
const EXPLICIT_VR_LITTLE_ENDIAN = "1.2.840.10008.1.2.1";
const IMPLEMENTATION_UID = "2.25.193318504424374216395307035117405330537";

export interface CtSeries {
  readonly studyUid: string;
  readonly seriesUid: string;
  /** One DICOM Part 10 file per slice, inferior to superior. */
  readonly files: Uint8Array[];
}

/**
 * A CT series of a cylindrical phantom: an elliptic body of soft tissue, a bright "spine" and a
 * spherical lesion, in Hounsfield units stored as unsigned 12-bit values with intercept -1024.
 */
export function ctSeries(pseudonym: string, size = 64, slices = 16): CtSeries {
  const studyUid = newUid();
  const seriesUid = newUid();
  const frameUid = newUid();
  const spacing = 4;
  const thickness = 5;
  const files: Uint8Array[] = [];
  for (let slice = 0; slice < slices; slice++) {
    const instanceUid = newUid();
    const z = (slice - slices / 2) * thickness;
    const pixels = new Uint8Array(size * size * 2);
    const view = new DataView(pixels.buffer);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const hu = ctValue(x, y, slice, size, slices);
        view.setUint16((y * size + x) * 2, hu + 1024, true);
      }
    }
    const meta = encodeElements([
      { tag: 0x0002_0001, vr: "OB", value: new Uint8Array([0, 1]) },
      text(0x0002_0002, "UI", CT_IMAGE_STORAGE),
      text(0x0002_0003, "UI", instanceUid),
      text(0x0002_0010, "UI", EXPLICIT_VR_LITTLE_ENDIAN),
      text(0x0002_0012, "UI", IMPLEMENTATION_UID),
    ]);
    const origin = -((size - 1) * spacing) / 2;
    const dataset = encodeElements([
      text(0x0008_0016, "UI", CT_IMAGE_STORAGE),
      text(0x0008_0018, "UI", instanceUid),
      text(0x0008_0060, "CS", "CT"),
      text(0x0008_103e, "LO", "Synthetic phantom"),
      text(0x0010_0010, "PN", pseudonym),
      text(0x0010_0020, "LO", pseudonym),
      text(0x0012_0062, "CS", "YES"),
      text(0x0018_0050, "DS", String(thickness)),
      text(0x0020_000d, "UI", studyUid),
      text(0x0020_000e, "UI", seriesUid),
      text(0x0020_0011, "IS", "1"),
      text(0x0020_0013, "IS", String(slice + 1)),
      text(0x0020_0032, "DS", `${origin}\\${origin}\\${z}`),
      text(0x0020_0037, "DS", "1\\0\\0\\0\\1\\0"),
      text(0x0020_0052, "UI", frameUid),
      text(0x0020_1041, "DS", String(z)),
      uint16(0x0028_0002, 1),
      text(0x0028_0004, "CS", "MONOCHROME2"),
      uint16(0x0028_0010, size),
      uint16(0x0028_0011, size),
      text(0x0028_0030, "DS", `${spacing}\\${spacing}`),
      uint16(0x0028_0100, 16),
      uint16(0x0028_0101, 12),
      uint16(0x0028_0102, 11),
      uint16(0x0028_0103, 0),
      text(0x0028_1050, "DS", "40"),
      text(0x0028_1051, "DS", "400"),
      text(0x0028_1052, "DS", "-1024"),
      text(0x0028_1053, "DS", "1"),
      { tag: 0x7fe0_0010, vr: "OW", value: pixels },
    ]);
    files.push(
      concat([
        new Uint8Array(128),
        ascii("DICM"),
        encodeElements([uint32(0x0002_0000, meta.length)]),
        meta,
        dataset,
      ]),
    );
  }
  return { studyUid, seriesUid, files };
}

function ctValue(x: number, y: number, slice: number, size: number, slices: number): number {
  const cx = (x - size / 2) / (size * 0.42);
  const cy = (y - size / 2) / (size * 0.34);
  if (cx * cx + cy * cy > 1) return -1000;
  const spine = Math.hypot(x - size / 2, y - size * 0.72) < size * 0.07;
  if (spine) return 700;
  const lesion = Math.hypot(x - size * 0.6, y - size * 0.42, (slice - slices / 2) * 1.25) < 6;
  if (lesion) return 120;
  return 40 + ((x * 7 + y * 13 + slice * 17) % 21) - 10;
}

// --- NIfTI-1 -----------------------------------------------------------------------------------

/**
 * An MR-like volume as a single-file NIfTI-1 (`.nii`): int16 voxels, millimetre units, a
 * scanner sform centred on the origin. The header's free-text fields stay empty.
 */
export function niftiVolume(nx = 48, ny = 48, nz = 24, spacing = 4): Uint8Array {
  const voxOffset = 352;
  const out = new Uint8Array(voxOffset + nx * ny * nz * 2);
  const view = new DataView(out.buffer);
  view.setInt32(0, 348, true);
  const dims = [3, nx, ny, nz, 1, 1, 1, 1];
  for (const [i, d] of dims.entries()) view.setInt16(40 + 2 * i, d, true);
  view.setInt16(70, 4, true); // DT_INT16
  view.setInt16(72, 16, true);
  const pixdim = [1, spacing, spacing, spacing, 0, 0, 0, 0];
  for (const [i, p] of pixdim.entries()) view.setFloat32(76 + 4 * i, p, true);
  view.setFloat32(108, voxOffset, true);
  view.setFloat32(112, 1, true);
  view.setFloat32(116, 0, true);
  out[123] = 2; // NIFTI_UNITS_MM
  view.setInt16(252, 0, true); // qform_code: unknown
  view.setInt16(254, 1, true); // sform_code: scanner
  const offsets = [nx, ny, nz].map((n) => (-(n - 1) * spacing) / 2);
  const rows = [
    [spacing, 0, 0, offsets[0] ?? 0],
    [0, spacing, 0, offsets[1] ?? 0],
    [0, 0, spacing, offsets[2] ?? 0],
  ];
  for (const [r, row] of rows.entries()) {
    for (const [c, v] of row.entries()) view.setFloat32(280 + 16 * r + 4 * c, v, true);
  }
  out.set(ascii("n+1\0"), 344);
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const index = voxOffset + 2 * (x + nx * (y + ny * z));
        view.setInt16(index, mrValue(x / nx - 0.5, y / ny - 0.5, z / nz - 0.5), true);
      }
    }
  }
  return out;
}

function mrValue(x: number, y: number, z: number): number {
  const brain = (x / 0.42) ** 2 + (y / 0.36) ** 2 + (z / 0.4) ** 2;
  if (brain > 1) return brain > 1.15 ? 0 : 300;
  if (Math.abs(x) < 0.06 && Math.abs(y) < 0.12 && Math.abs(z) < 0.15) return 150;
  if (Math.hypot(x - 0.15, y + 0.1, z - 0.05) < 0.09) return 900;
  return 600;
}

// --- PNG ---------------------------------------------------------------------------------------

function chunk(type: string, data: Uint8Array): Uint8Array {
  const head = new Uint8Array(8);
  const view = new DataView(head.buffer);
  view.setUint32(0, data.length);
  head.set(ascii(type), 4);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(concat([ascii(type), data])));
  return concat([head, data, crc]);
}

/** An 8-bit RGB "clinical photo": skin with an irregular pigmented lesion. No metadata. */
export function photoPng(width = 256, height = 192): Uint8Array {
  const raw = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3); // Filter byte 0: none.
    for (let x = 0; x < width; x++) {
      const dx = x - width / 2;
      const dy = y - height / 2;
      const border = 40 + 6 * Math.sin(Math.atan2(dy, dx) * 5);
      const inLesion = Math.hypot(dx, dy) < border;
      const shade = ((x * 3 + y * 5) % 9) - 4;
      const rgb = inLesion ? [92, 58, 44] : [222, 180, 150];
      for (const [c, v] of rgb.entries()) {
        raw[row + 1 + 3 * x + c] = Math.max(0, Math.min(255, v + shade));
      }
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8; // Bit depth.
  header[9] = 2; // Truecolour.
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ]);
}
