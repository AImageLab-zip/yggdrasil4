// NIfTI-1 and NIfTI-2 de-identification (spec §7): the header's free-text fields are emptied and
// the extensions dropped; the voxels are copied unchanged. Single files (`.nii`, `.nii.gz`), and
// two-file `.hdr`/`.img` pairs, which become one single file (WP-68).
import { ascii, concat, gunzip, gzip, INFLATE_SLACK, isGzip, startsWith } from "./bytes.ts";
import { DeidError } from "./errors.ts";
import type { FieldChange, FileDeidResult } from "./file.ts";

interface Layout {
  readonly headerSize: number;
  readonly magic: Uint8Array;
  /** The magic of a two-file pair's header (`.hdr`), at the same place. */
  readonly pairMagic: Uint8Array;
  readonly magicAt: number;
  /** Free-text fields: name, offset, length. */
  readonly text: readonly (readonly [string, number, number])[];
  readonly dims: (view: DataView, little: boolean) => number[];
  readonly bitpix: (view: DataView, little: boolean) => number;
  readonly voxOffset: (view: DataView, little: boolean) => number;
  readonly setVoxOffset: (view: DataView, little: boolean, offset: number) => void;
}

const NIFTI1: Layout = {
  headerSize: 348,
  magic: ascii("n+1\0"),
  pairMagic: ascii("ni1\0"),
  magicAt: 344,
  text: [
    ["data_type", 4, 10],
    ["db_name", 14, 18],
    ["descrip", 148, 80],
    ["aux_file", 228, 24],
    ["intent_name", 328, 16],
  ],
  dims: (view, little) => Array.from({ length: 8 }, (_, i) => view.getInt16(40 + 2 * i, little)),
  bitpix: (view, little) => view.getInt16(72, little),
  voxOffset: (view, little) => view.getFloat32(108, little),
  setVoxOffset: (view, little, offset) => view.setFloat32(108, offset, little),
};

const NIFTI2: Layout = {
  headerSize: 540,
  magic: ascii("n+2\0\r\n\x1a\n"),
  pairMagic: ascii("ni2\0\r\n\x1a\n"),
  magicAt: 4,
  text: [
    ["descrip", 240, 80],
    ["aux_file", 320, 24],
    ["intent_name", 508, 16],
    ["unused_str", 525, 15],
  ],
  dims: (view, little) =>
    Array.from({ length: 8 }, (_, i) => Number(view.getBigInt64(16 + 8 * i, little))),
  bitpix: (view, little) => view.getInt16(14, little),
  voxOffset: (view, little) => Number(view.getBigInt64(168, little)),
  setVoxOffset: (view, little, offset) => view.setBigInt64(168, BigInt(offset), little),
};

const invalid = (message: string) => new DeidError("format", message);

/**
 * De-identifies a single-file NIfTI-1 or NIfTI-2 volume, gzipped or not; a gzipped input gives a
 * gzipped output (with a bare gzip header, so the original file name in it is dropped too).
 */
export async function deidentifyNifti(file: Uint8Array): Promise<FileDeidResult> {
  if (!isGzip(file)) return { ...clean(file), riskFlags: [] };
  // Inflation stops a little past the size the header declares (review finding L4).
  const inflated = await gunzip(
    file,
    (head) => {
      const { from, dataSize } = extent(head);
      return from + dataSize + INFLATE_SLACK;
    },
    NIFTI2.headerSize,
  );
  const { bytes, changes } = clean(inflated);
  return { bytes: await gzip(bytes), riskFlags: [], changes };
}

/** The most a gzipped `.hdr` may inflate to: its header and extensions. */
const MAX_PAIR_HEADER = 16 * 1024 * 1024;

/**
 * De-identifies a two-file NIfTI-1 or NIfTI-2 pair: its header (`.hdr`, magic `ni1`/`ni2`) and
 * its voxels (`.img`), either gzipped. The result is one single-file NIfTI (`n+1`/`n+2`) cleaned as
 * {@link deidentifyNifti} cleans one, gzipped when the voxel file was.
 */
export async function deidentifyNiftiPair(
  hdr: Uint8Array,
  img: Uint8Array,
): Promise<FileDeidResult> {
  const head = isGzip(hdr) ? await gunzip(hdr, MAX_PAIR_HEADER) : hdr;
  const pair = pairLayout(head);
  if (!pair) throw invalid("Not the header of a two-file NIfTI pair");
  const { layout, little } = pair;
  // A single file's header: the pair's, with the single-file magic, voxels after an empty
  // extension flag. The voxels start in the .img at its own vox_offset.
  const single = new Uint8Array(layout.headerSize + 4);
  single.set(head.subarray(0, layout.headerSize));
  single.set(layout.magic, layout.magicAt);
  const view = new DataView(single.buffer);
  const imgOffset = layout.voxOffset(view, little);
  if (!Number.isSafeInteger(imgOffset) || imgOffset < 0) throw invalid("Invalid vox_offset");
  layout.setVoxOffset(view, little, layout.headerSize + 4 + imgOffset);
  const { dataSize } = extent(single);
  const voxels = isGzip(img) ? await gunzip(img, imgOffset + dataSize + INFLATE_SLACK) : img;
  const { bytes, changes } = clean(concat([single, voxels]));
  if (head.length > layout.headerSize && head.subarray(layout.headerSize).some((b) => b !== 0)) {
    changes.push({ field: "extensions", action: "X" });
  }
  if (imgOffset > 0) changes.push({ field: "skipped data", action: "X" });
  return { bytes: isGzip(img) ? await gzip(bytes) : bytes, riskFlags: [], changes };
}

/** The layout and byte order of a pair's header, or undefined when it is not one. */
function pairLayout(file: Uint8Array): { layout: Layout; little: boolean } | undefined {
  if (file.length < 348) return undefined;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const little = [348, 540].includes(view.getInt32(0, true));
  const size = view.getInt32(0, little);
  const layout = size === 348 ? NIFTI1 : size === 540 ? NIFTI2 : undefined;
  if (!layout || file.length < layout.headerSize) return undefined;
  return startsWith(file, layout.pairMagic, layout.magicAt) ? { layout, little } : undefined;
}

interface Extent {
  readonly layout: Layout;
  readonly little: boolean;
  /** Where the voxels start, and their size in bytes. */
  readonly from: number;
  readonly dataSize: number;
}

/** What the header declares: its layout, byte order and where the voxels lie. */
function extent(file: Uint8Array): Extent {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < 348) throw invalid("Too short for a NIfTI header");
  // sizeof_hdr gives the version and the byte order, which the output keeps.
  const little = [348, 540].includes(view.getInt32(0, true));
  const headerSize = view.getInt32(0, little);
  if (headerSize !== 348 && headerSize !== 540) throw invalid("Not a NIfTI header");
  const layout = headerSize === 348 ? NIFTI1 : NIFTI2;
  if (file.length < layout.headerSize) throw invalid("Too short for a NIfTI-2 header");
  if (!startsWith(file, layout.magic, layout.magicAt)) {
    throw invalid("Not a single-file NIfTI (two-file .hdr/.img pairs are not supported)");
  }

  const dims = layout.dims(view, little);
  const rank = dims[0] ?? 0;
  if (rank < 1 || rank > 7) throw invalid("Invalid dim[0]");
  const voxels = dims.slice(1, rank + 1).reduce((product, n) => {
    if (n < 1) throw invalid("Invalid dimensions");
    return product * n;
  }, 1);
  const bitpix = layout.bitpix(view, little);
  if (bitpix < 1) throw invalid("Invalid bitpix");
  const dataSize = Math.ceil((voxels * bitpix) / 8);
  const from = layout.voxOffset(view, little);
  if (!Number.isSafeInteger(from) || from < layout.headerSize) throw invalid("Invalid vox_offset");
  if (!Number.isSafeInteger(dataSize)) throw invalid("Invalid dimensions");
  return { layout, little, from, dataSize };
}

function clean(file: Uint8Array): { bytes: Uint8Array; changes: FieldChange[] } {
  const { layout, little, from, dataSize } = extent(file);
  if (file.length < from + dataSize) throw invalid("The voxel data is truncated");

  const changes: FieldChange[] = [];
  // The extension flag and the extensions after it go; the voxels follow the empty flag.
  const to = layout.headerSize + 4;
  const out = new Uint8Array(to + dataSize);
  out.set(file.subarray(0, layout.headerSize));
  for (const [field, at, length] of layout.text) {
    if (out.subarray(at, at + length).some((byte) => byte !== 0)) {
      out.fill(0, at, at + length);
      changes.push({ field, action: "Z" });
    }
  }
  if (from > layout.headerSize && file[layout.headerSize] !== 0) {
    changes.push({ field: "extensions", action: "X" });
  }
  layout.setVoxOffset(new DataView(out.buffer), little, to);
  out.set(file.subarray(from, from + dataSize), to);
  if (file.length > from + dataSize) changes.push({ field: "trailing data", action: "X" });
  return { bytes: out, changes };
}
