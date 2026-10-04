import { crc32 } from "node:zlib";
import { photoPng } from "@yggdrasil/scripts/synthetic";
import { describe, expect, it } from "vitest";
import { DeidError, deidentifyPng } from "../src/index.ts";
import { ascii, concat, leaks, PLANTED, same } from "./files.ts";

function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** The seed photo's chunks: signature, IHDR, IDAT, IEND. */
function seedChunks() {
  const png = photoPng(16, 12);
  const view = new DataView(png.buffer);
  const chunks: Uint8Array[] = [];
  for (let at = 8; at < png.length; ) {
    const end = at + 12 + view.getUint32(at);
    chunks.push(png.subarray(at, end));
    at = end;
  }
  const [ihdr, idat, iend] = chunks as [Uint8Array, Uint8Array, Uint8Array];
  return { signature: png.subarray(0, 8), ihdr, idat, iend };
}

/** Big-endian TIFF with Orientation only. */
const exif = (orientation: number) =>
  new Uint8Array([
    0x4d,
    0x4d,
    0,
    42,
    0,
    0,
    0,
    8,
    0,
    1,
    0x01,
    0x12,
    0,
    3,
    0,
    0,
    0,
    1,
    0,
    orientation,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);

describe("deidentifyPng", () => {
  const { signature, ihdr, idat, iend } = seedChunks();
  const gama = chunk("gAMA", new Uint8Array([0, 0, 0xb1, 0x8f]));
  const phys = chunk("pHYs", new Uint8Array([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]));

  it("drops text, EXIF, time and unknown ancillary chunks and keeps the rest byte for byte", () => {
    const file = concat([
      signature,
      ihdr,
      chunk("tEXt", ascii(`Author\0${PLANTED}`)),
      gama,
      chunk("eXIf", concat([exif(3), ascii(PLANTED)])),
      chunk("iTXt", ascii(`XML:com.adobe.xmp\0\0\0\0\0<x>${PLANTED}</x>`)),
      chunk("zTXt", ascii(`Comment\0\0${PLANTED}`)),
      chunk("tIME", new Uint8Array([7, 178, 1, 1, 0, 0, 0])),
      chunk("sPLT", ascii(`${PLANTED}\0`)),
      chunk("prVt", ascii(PLANTED)),
      phys,
      idat,
      iend,
      ascii(PLANTED),
    ]);
    const result = deidentifyPng(file);
    expect(leaks(file)).toBe(true);
    expect(leaks(result.bytes)).toBe(false);
    expect(same(result.bytes, concat([signature, ihdr, gama, phys, idat, iend]))).toBe(true);
    expect(result.orientation).toBe(3);
    expect([result.width, result.height]).toEqual([16, 12]);
    expect(result.riskFlags).toEqual(["photo"]);
    expect(result.changes).toEqual([
      { field: "tEXt Author", action: "X" },
      { field: "eXIf", action: "X" },
      { field: "iTXt XML:com.adobe.xmp", action: "X" },
      { field: "zTXt Comment", action: "X" },
      { field: "tIME", action: "X" },
      { field: "sPLT", action: "X" },
      { field: "prVt", action: "X" },
      { field: "trailing data", action: "X" },
    ]);
  });

  it("leaves the seed photo as it is", () => {
    const png = photoPng(16, 12);
    const result = deidentifyPng(png);
    expect(same(result.bytes, png)).toBe(true);
    expect(result.changes).toEqual([]);
    expect(result.orientation).toBeUndefined();
  });

  it("refuses unknown critical chunks and broken files", () => {
    expect(() =>
      deidentifyPng(concat([signature, ihdr, chunk("ABCD", new Uint8Array()), idat, iend])),
    ).toThrow(DeidError);
    expect(() => deidentifyPng(concat([signature, ihdr, idat]))).toThrow(DeidError);
    expect(() => deidentifyPng(ascii("\x89PNX"))).toThrow(DeidError);
  });
});
