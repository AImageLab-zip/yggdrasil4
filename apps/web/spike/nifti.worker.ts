/**
 * WP-12 spike: parses a decrypted NIfTI file off the main thread into what
 * `volumeLoader.createLocalVolume` takes. The plaintext arrives and leaves as transferred
 * ArrayBuffers, so it is never copied through structured clone.
 *
 * Geometry: nifti-reader-js computes `header.affine` (RAS+, voxel centres) from the qform or the
 * sform; it is converted to LPS+ (DICOM patient space) by negating x and y.
 */
import {
  decompress,
  isCompressed,
  NIFTI1,
  type NIFTI2,
  readHeader,
  readImage,
} from "nifti-reader-js";

export interface NiftiVolume {
  readonly dimensions: [number, number, number];
  readonly spacing: [number, number, number];
  /** LPS position of voxel (0, 0, 0). */
  readonly origin: [number, number, number];
  /** LPS unit vectors of the i, j and k axes, one after the other. */
  readonly direction: number[];
  readonly scalars: Int16Array | Uint16Array | Uint8Array | Int8Array | Float32Array;
}

export type NiftiReply = { ok: true; volume: NiftiVolume } | { ok: false; error: string };

function scalarsOf(header: NIFTI1 | NIFTI2, image: ArrayBuffer): NiftiVolume["scalars"] {
  let scalars: NiftiVolume["scalars"] | Int32Array | Float64Array;
  switch (header.datatypeCode) {
    case NIFTI1.TYPE_UINT8:
      scalars = new Uint8Array(image);
      break;
    case NIFTI1.TYPE_INT8:
      scalars = new Int8Array(image);
      break;
    case NIFTI1.TYPE_INT16:
      scalars = new Int16Array(image);
      break;
    case NIFTI1.TYPE_UINT16:
      scalars = new Uint16Array(image);
      break;
    case NIFTI1.TYPE_INT32:
      scalars = new Int32Array(image);
      break;
    case NIFTI1.TYPE_FLOAT32:
      scalars = new Float32Array(image);
      break;
    case NIFTI1.TYPE_FLOAT64:
      scalars = new Float64Array(image);
      break;
    default:
      throw new Error(`unsupported NIfTI datatype ${header.datatypeCode}`);
  }
  const slope = header.scl_slope;
  const scaled = Number.isFinite(slope) && slope !== 0 && (slope !== 1 || header.scl_inter !== 0);
  // createLocalVolume handles 8/16-bit integers and float32 only.
  if (!scaled && !(scalars instanceof Int32Array || scalars instanceof Float64Array)) {
    return scalars;
  }
  const out = new Float32Array(scalars.length);
  const [m, b] = scaled ? [slope, header.scl_inter] : [1, 0];
  for (let i = 0; i < scalars.length; i++) out[i] = (scalars[i] ?? 0) * m + b;
  return out;
}

function parse(file: ArrayBuffer): NiftiVolume {
  const data = isCompressed(file) ? (decompress(file) as ArrayBuffer) : file;
  const header = readHeader(data);
  if (!header.littleEndian) throw new Error("big-endian NIfTI is not supported by the spike");
  if ((header.dims[4] ?? 1) > 1) throw new Error("4D NIfTI is not supported by the spike");
  const dimensions: [number, number, number] = [
    header.dims[1] ?? 1,
    header.dims[2] ?? 1,
    header.dims[3] ?? 1,
  ];
  const affine = header.affine;
  const lps = [-1, -1, 1];
  const spacing: number[] = [];
  const direction: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const column = [0, 1, 2].map((row) => (lps[row] ?? 1) * (affine[row]?.[axis] ?? 0));
    const length = Math.hypot(...column);
    spacing.push(length);
    direction.push(...column.map((v) => v / length));
  }
  const origin = [0, 1, 2].map((row) => (lps[row] ?? 1) * (affine[row]?.[3] ?? 0));
  return {
    dimensions,
    spacing: spacing as [number, number, number],
    origin: origin as [number, number, number],
    direction,
    scalars: scalarsOf(header, readImage(header, data)),
  };
}

self.onmessage = (event: MessageEvent<ArrayBuffer>) => {
  let reply: NiftiReply;
  try {
    reply = { ok: true, volume: parse(event.data) };
  } catch (error) {
    reply = { ok: false, error: String(error) };
  }
  const transfer = reply.ok ? [reply.volume.scalars.buffer as ArrayBuffer] : [];
  self.postMessage(reply, { transfer });
};
