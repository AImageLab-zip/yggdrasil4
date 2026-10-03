import { crc32, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ctSeries, newUid, niftiVolume, photoPng } from "./synthetic.ts";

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
    const series = ctSeries("SEED-001", 32, 4);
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
