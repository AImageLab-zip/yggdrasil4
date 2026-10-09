import { gunzipSync } from "node:zlib";
import { niftiVolume } from "@yggdrasil/scripts/synthetic";
import { describe, expect, it } from "vitest";
import { type DeidError, deidentifyNifti, deidentifyNiftiPair } from "../src/index.ts";
import { ascii, concat, gzipFlags, gzipNamed, leaks, PLANTED, same } from "./files.ts";

const TEXT1 = {
  data_type: [4, 10],
  db_name: [14, 18],
  descrip: [148, 80],
  aux_file: [228, 24],
  intent_name: [328, 16],
} as const;
const TEXT2 = {
  descrip: [240, 80],
  aux_file: [320, 24],
  intent_name: [508, 16],
  unused_str: [525, 15],
} as const;

function plant(header: Uint8Array, fields: Record<string, readonly [number, number]>) {
  for (const [at, length] of Object.values(fields))
    header.set(ascii(PLANTED).subarray(0, length), at);
}

/** An extension (code 6, comment) holding the planted identifier, padded to 16 bytes. */
const extension = () => {
  const ext = new Uint8Array(48);
  const view = new DataView(ext.buffer);
  view.setInt32(0, 48, true);
  view.setInt32(4, 6, true);
  ext.set(ascii(PLANTED), 8);
  return ext;
};

/** The seed's NIfTI-1 with every text field planted, an extension and trailing bytes. */
function plantedNifti1() {
  const clean = niftiVolume(8, 6, 4, 2);
  const header = clean.slice(0, 348);
  plant(header, TEXT1);
  const voxels = clean.subarray(352);
  const ext = extension();
  new DataView(header.buffer).setFloat32(108, 352 + ext.length, true);
  const file = concat([header, new Uint8Array([1, 0, 0, 0]), ext, voxels, ascii(PLANTED)]);
  return { file, voxels, clean };
}

/** A big-endian NIfTI-2 of 3×2×2 int16 voxels with planted text fields and an extension. */
function plantedNifti2() {
  const header = new Uint8Array(540);
  const view = new DataView(header.buffer);
  view.setInt32(0, 540, false);
  header.set(ascii("n+2\0\r\n\x1a\n"), 4);
  view.setInt16(12, 4, false);
  view.setInt16(14, 16, false);
  for (const [i, d] of [3, 3, 2, 2, 1, 1, 1, 1].entries())
    view.setBigInt64(16 + 8 * i, BigInt(d), false);
  view.setFloat64(176, 1, false);
  plant(header, TEXT2);
  const ext = extension();
  view.setBigInt64(168, BigInt(544 + ext.length), false);
  const voxels = new Uint8Array(24).map((_, i) => i * 11);
  return { file: concat([header, new Uint8Array([1, 0, 0, 0]), ext, voxels]), voxels, header };
}

describe("deidentifyNifti", () => {
  it("empties NIfTI-1 text fields, drops extensions and keeps the voxels", async () => {
    const { file, voxels, clean } = plantedNifti1();
    const result = await deidentifyNifti(file);
    expect(leaks(file)).toBe(true);
    expect(leaks(result.bytes)).toBe(false);
    // Text emptied and vox_offset back to 352: exactly the seed's clean file.
    expect(same(result.bytes, clean)).toBe(true);
    expect(same(result.bytes.subarray(352), voxels)).toBe(true);
    expect(result.riskFlags).toEqual([]);
    expect(result.changes).toEqual([
      ...Object.keys(TEXT1).map((field) => ({ field, action: "Z" })),
      { field: "extensions", action: "X" },
      { field: "trailing data", action: "X" },
    ]);
  });

  it("handles big-endian NIfTI-2", async () => {
    const { file, voxels, header } = plantedNifti2();
    const result = await deidentifyNifti(file);
    expect(leaks(result.bytes)).toBe(false);
    expect(result.bytes.length).toBe(544 + voxels.length);
    const view = new DataView(result.bytes.buffer);
    expect(view.getBigInt64(168, false)).toBe(544n);
    expect(same(result.bytes.subarray(544), voxels)).toBe(true);
    expect(Array.from(result.bytes.subarray(540, 544))).toEqual([0, 0, 0, 0]);
    // Everything else in the header is unchanged.
    const expected = header.slice();
    for (const [at, length] of Object.values(TEXT2)) expected.fill(0, at, at + length);
    new DataView(expected.buffer).setBigInt64(168, 544n, false);
    expect(same(result.bytes.subarray(0, 540), expected)).toBe(true);
    expect(result.changes.map(({ field }) => field)).toEqual([...Object.keys(TEXT2), "extensions"]);
  });

  it("keeps gzipped input gzipped, without the original file name", async () => {
    const { file, clean } = plantedNifti1();
    const gz = gzipNamed(file, "Doe_John.nii");
    expect(gzipFlags(gz) & 0x08).toBe(0x08);
    const result = await deidentifyNifti(gz);
    expect(result.bytes[0]).toBe(0x1f);
    expect(gzipFlags(result.bytes) & 0x1c).toBe(0);
    expect(leaks(result.bytes)).toBe(false);
    expect(same(gunzipSync(result.bytes), clean)).toBe(true);
  });

  it("leaves a clean file as it is", async () => {
    const clean = niftiVolume(4, 4, 2, 1);
    const result = await deidentifyNifti(clean);
    expect(same(result.bytes, clean)).toBe(true);
    expect(result.changes).toEqual([]);
  });

  it("refuses other files, two-file pairs and truncated voxels", async () => {
    const code = (file: Uint8Array) =>
      deidentifyNifti(file).then(
        () => undefined,
        (error: DeidError) => error.code,
      );
    const clean = niftiVolume(4, 4, 2, 1);
    const pair = clean.slice();
    pair.set(ascii("ni1\0"), 344);
    expect(await code(ascii("not a volume".repeat(40)))).toBe("format");
    expect(await code(pair)).toBe("format");
    expect(await code(clean.subarray(0, clean.length - 1))).toBe("format");
    expect(await code(new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2, 3]))).toBe("format");
  });
});

/** A `.hdr`/`.img` pair holding the seed's clean NIfTI-1: magic `ni1`, voxels at the .img's start. */
function pairOf(clean: Uint8Array, imgOffset = 0) {
  const hdr = clean.slice(0, 348);
  hdr.set(ascii("ni1\0"), 344);
  new DataView(hdr.buffer).setFloat32(108, imgOffset, true);
  return { hdr, img: concat([new Uint8Array(imgOffset), clean.subarray(352)]) };
}

describe("deidentifyNiftiPair", () => {
  it("joins a .hdr/.img pair into one single-file NIfTI", async () => {
    const clean = niftiVolume(8, 6, 4, 2);
    const { hdr, img } = pairOf(clean);
    const result = await deidentifyNiftiPair(hdr, img);
    expect(same(result.bytes, clean)).toBe(true);
    expect(result.changes).toEqual([]);
  });

  it("cleans the pair's header, extensions, skipped and trailing bytes", async () => {
    const clean = niftiVolume(8, 6, 4, 2);
    const { hdr, img } = pairOf(clean, 16);
    plant(hdr, TEXT1);
    img.set(ascii(PLANTED).subarray(0, 16));
    const planted = concat([hdr, new Uint8Array([1, 0, 0, 0]), extension()]);
    const result = await deidentifyNiftiPair(planted, concat([img, ascii(PLANTED)]));
    expect(leaks(result.bytes)).toBe(false);
    expect(same(result.bytes, clean)).toBe(true);
    expect(result.changes.map(({ field }) => field)).toEqual([
      ...Object.keys(TEXT1),
      "trailing data",
      "extensions",
      "skipped data",
    ]);
  });

  it("keeps a gzipped .img gzipped and reads a gzipped .hdr", async () => {
    const clean = niftiVolume(4, 4, 2, 1);
    const { hdr, img } = pairOf(clean);
    const result = await deidentifyNiftiPair(gzipNamed(hdr, PLANTED), gzipNamed(img, PLANTED));
    expect(result.bytes[0]).toBe(0x1f);
    expect(leaks(result.bytes)).toBe(false);
    expect(same(gunzipSync(result.bytes), clean)).toBe(true);
  });

  it("handles a big-endian NIfTI-2 pair", async () => {
    const { header, voxels } = plantedNifti2();
    const hdr = header.slice();
    hdr.set(ascii("ni2\0\r\n\x1a\n"), 4);
    new DataView(hdr.buffer).setBigInt64(168, 0n, false);
    const result = await deidentifyNiftiPair(hdr, voxels);
    expect(leaks(result.bytes)).toBe(false);
    expect(same(result.bytes.subarray(4, 12), ascii("n+2\0\r\n\x1a\n"))).toBe(true);
    expect(new DataView(result.bytes.buffer).getBigInt64(168, false)).toBe(544n);
    expect(same(result.bytes.subarray(544), voxels)).toBe(true);
  });

  it("refuses a single-file header and truncated voxels", async () => {
    const code = (hdr: Uint8Array, img: Uint8Array) =>
      deidentifyNiftiPair(hdr, img).then(
        () => undefined,
        (error: DeidError) => error.code,
      );
    const clean = niftiVolume(4, 4, 2, 1);
    const { hdr, img } = pairOf(clean);
    expect(await code(clean.slice(0, 348), img)).toBe("format");
    expect(await code(hdr, img.subarray(1))).toBe("format");
  });
});
