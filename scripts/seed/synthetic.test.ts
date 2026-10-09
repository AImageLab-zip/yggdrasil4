import { crc32, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  brainSeries,
  ctSeries,
  newUid,
  niftiVolume,
  ORIENTATION_PHANTOM,
  ORIENTATION_PNG,
  orientationPhantom,
  orientationPng,
  photoPng,
} from "./synthetic.ts";

const LONG_VRS = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);

/** Walks an explicit-VR little-endian DICOM file: tag → [VR, value]. */
function parseDicom(file: Uint8Array): Map<number, [string, Uint8Array]> {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  expect(new TextDecoder().decode(file.subarray(128, 132))).toBe("DICM");
  const elements = new Map<number, [string, Uint8Array]>();
  let offset = 132;
  let previous = -1;
  while (offset < file.length) {
    const tag = (view.getUint16(offset, true) << 16) | view.getUint16(offset + 2, true);
    const vr = new TextDecoder().decode(file.subarray(offset + 4, offset + 6));
    const long = LONG_VRS.has(vr);
    const length = long ? view.getUint32(offset + 8, true) : view.getUint16(offset + 6, true);
    const start = offset + (long ? 12 : 8);
    expect(tag >>> 0).toBeGreaterThan(previous);
    expect(length % 2).toBe(0);
    previous = tag >>> 0;
    elements.set(tag >>> 0, [vr, file.subarray(start, start + length)]);
    offset = start + length;
  }
  expect(offset).toBe(file.length);
  return elements;
}

const text = (bytes: Uint8Array | undefined) =>
  new TextDecoder().decode(bytes).replace(/[\0 ]+$/, "");

describe("ctSeries", () => {
  it("writes one well-formed Part 10 file per slice", () => {
    const series = ctSeries("SEED-001", { size: 32, slices: 4 });
    expect(series.files).toHaveLength(4);
    const positions = series.files.map((file, index) => {
      const elements = parseDicom(file);
      const group = elements.get(0x0002_0000)?.[1];
      expect(group && new DataView(group.buffer, group.byteOffset).getUint32(0, true)).toBe(
        [...elements]
          .filter(([tag]) => tag >>> 16 === 2 && tag !== 0x0002_0000)
          .reduce((sum, [, [vr, value]]) => sum + (LONG_VRS.has(vr) ? 12 : 8) + value.length, 0),
      );
      expect(text(elements.get(0x0008_0060)?.[1])).toBe("CT");
      expect(text(elements.get(0x0020_000e)?.[1])).toBe(series.seriesUid);
      expect(text(elements.get(0x0020_0013)?.[1])).toBe(String(index + 1));
      expect(elements.get(0x7fe0_0010)?.[1].length).toBe(32 * 32 * 2);
      return text(elements.get(0x0020_0032)?.[1]);
    });
    expect(new Set(positions).size).toBe(4);
  });

  it("encapsulates compressed frames", () => {
    const encoding = { transferSyntax: "1.2.3.4", encode: () => new Uint8Array([7, 8, 9]) };
    const [file = new Uint8Array()] = ctSeries("SEED-001", { size: 8, slices: 1, encoding }).files;
    const tail = [
      ...[0xe0, 0x7f, 0x10, 0x00, 0x4f, 0x42, 0, 0, 0xff, 0xff, 0xff, 0xff], // OB, undefined length
      ...[0xfe, 0xff, 0x00, 0xe0, 0, 0, 0, 0], // empty basic offset table
      ...[0xfe, 0xff, 0x00, 0xe0, 4, 0, 0, 0, 7, 8, 9, 0], // the frame, padded to even length
      ...[0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0], // sequence delimiter
    ];
    expect([...file.subarray(file.length - tail.length)]).toEqual(tail);
    expect(new TextDecoder().decode(file.subarray(0, 400))).toContain("1.2.3.4\0");
  });

  it("draws UIDs under 2.25 within the 64-character limit", () => {
    const uid = newUid();
    expect(uid).toMatch(/^2\.25\.[1-9][0-9]*$/);
    expect(uid.length).toBeLessThanOrEqual(64);
  });
});

describe("niftiVolume", () => {
  it("writes a single-file NIfTI-1 header and int16 voxels", () => {
    const file = niftiVolume(8, 6, 4, 2);
    const view = new DataView(file.buffer);
    expect(view.getInt32(0, true)).toBe(348);
    expect([0, 1, 2, 3].map((i) => view.getInt16(40 + 2 * i, true))).toEqual([3, 8, 6, 4]);
    expect(view.getInt16(70, true)).toBe(4);
    expect(view.getFloat32(108, true)).toBe(352);
    expect(new TextDecoder().decode(file.subarray(344, 348))).toBe("n+1\0");
    expect(file.length).toBe(352 + 8 * 6 * 4 * 2);
    expect(file.subarray(148, 228).every((b) => b === 0)).toBe(true); // descrip stays empty.
  });
});

describe("orientationPhantom", () => {
  const voxel = (file: Uint8Array, i: number, j: number, k: number) =>
    new DataView(file.buffer).getInt16(352 + 2 * (i + 41 * (j + 37 * k)), true);

  it("stores the same RAS content with an sform or a qform", () => {
    const las = orientationPhantom("sform-las");
    const rps = orientationPhantom("qform-rps");
    const lasView = new DataView(las.buffer);
    const rpsView = new DataView(rps.buffer);
    expect([lasView.getInt16(252, true), lasView.getInt16(254, true)]).toEqual([0, 1]);
    expect([rpsView.getInt16(252, true), rpsView.getInt16(254, true)]).toEqual([1, 0]);
    expect([0, 1, 2, 3].map((c) => lasView.getFloat32(280 + 4 * c, true))).toEqual([-3, 0, 0, 60]);
    expect(rpsView.getFloat32(76, true)).toBe(-1); // qfac
    expect(rpsView.getFloat32(256, true)).toBe(1); // quatern_b: 180° about x
    // Voxel centres nearest to RAS (35, 0, 0), (0, 35, 0) and (0, 0, 35), then the centre.
    expect(voxel(las, 8, 18, 16)).toBe(ORIENTATION_PHANTOM.right);
    expect(voxel(rps, 32, 18, 16)).toBe(ORIENTATION_PHANTOM.right);
    expect(voxel(las, 20, 27, 16)).toBe(ORIENTATION_PHANTOM.anterior);
    expect(voxel(rps, 20, 9, 16)).toBe(ORIENTATION_PHANTOM.anterior);
    expect(voxel(las, 20, 18, 23)).toBe(ORIENTATION_PHANTOM.superior);
    expect(voxel(rps, 20, 18, 23)).toBe(ORIENTATION_PHANTOM.superior);
    expect(voxel(las, 20, 18, 16)).toBe(ORIENTATION_PHANTOM.body);
  });
});

describe("photoPng", () => {
  it("writes valid chunks and no metadata", () => {
    const png = photoPng(16, 12);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer);
    const types: string[] = [];
    let offset = 8;
    let idat: Uint8Array = new Uint8Array();
    while (offset < png.length) {
      const length = view.getUint32(offset);
      const typeAndData = png.subarray(offset + 4, offset + 8 + length);
      types.push(new TextDecoder().decode(typeAndData.subarray(0, 4)));
      expect(view.getUint32(offset + 8 + length)).toBe(crc32(typeAndData));
      if (types.at(-1) === "IDAT") idat = typeAndData.subarray(4);
      offset += 12 + length;
    }
    expect(types).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(inflateSync(idat).length).toBe(12 * (1 + 16 * 3));
  });
});

describe("orientationPng", () => {
  /** Chunk types and the inflated image data. */
  function chunks(png: Uint8Array) {
    const view = new DataView(png.buffer, png.byteOffset);
    const types: string[] = [];
    const data = new Map<string, Uint8Array>();
    for (let offset = 8; offset < png.length; ) {
      const length = view.getUint32(offset);
      const type = new TextDecoder().decode(png.subarray(offset + 4, offset + 8));
      types.push(type);
      data.set(type, png.subarray(offset + 8, offset + 8 + length));
      offset += 12 + length;
    }
    return { types, data };
  }

  it("puts the markers at the stored top corners and the orientation in eXIf", () => {
    const { width } = ORIENTATION_PNG;
    const { types, data } = chunks(orientationPng(6));
    expect(types).toEqual(["IHDR", "eXIf", "IDAT", "IEND"]);
    const exif = data.get("eXIf") ?? new Uint8Array();
    expect(new DataView(exif.buffer, exif.byteOffset).getUint16(18, true)).toBe(6);
    const raw = inflateSync(data.get("IDAT") ?? new Uint8Array());
    const pixel = (x: number, y: number) =>
      [...raw.subarray(y * (1 + width * 3) + 1 + 3 * x)].slice(0, 3);
    expect(pixel(0, 0)).toEqual([...ORIENTATION_PNG.red]);
    expect(pixel(width - 1, 0)).toEqual([...ORIENTATION_PNG.blue]);
    expect(pixel(32, 20)).toEqual([...ORIENTATION_PNG.background]);
    expect(chunks(orientationPng()).types).toEqual(["IHDR", "IDAT", "IEND"]);
  });
});

describe("brainSeries", () => {
  it("writes four MR sequences whose contrasts differ: CSF bright on T2, dark on FLAIR", () => {
    const middle = (sequence: "t1" | "t1c" | "t2" | "flair") => {
      const series = brainSeries("SEED-003", sequence);
      expect(series.files).toHaveLength(12);
      const elements = parseDicom(series.files[6] as Uint8Array);
      expect(text(elements.get(0x0008_0060)?.[1])).toBe("MR");
      const pixels = elements.get(0x7fe0_0010)?.[1] as Uint8Array;
      const view = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
      // The ventricle, at the centre of the 32×32 slice; values are stored with intercept −1024.
      return view.getUint16((15 * 32 + 15) * 2, true) - 1024;
    };
    expect(middle("t2")).toBeGreaterThan(middle("t1"));
    expect(middle("flair")).toBeLessThan(middle("t2"));
    expect(middle("t1c")).toBe(middle("t1"));
  });
});
