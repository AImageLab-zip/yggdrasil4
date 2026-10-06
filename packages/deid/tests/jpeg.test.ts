import { describe, expect, it } from "vitest";
import { DeidError, deidentifyJpeg } from "../src/index.ts";
import { ascii, concat, iccProfile, leaks, PLANTED, same } from "./files.ts";

const segment = (marker: number, payload: Uint8Array) => {
  const head = new Uint8Array([0xff, marker, 0, 0]);
  new DataView(head.buffer).setUint16(2, payload.length + 2);
  return concat([head, payload]);
};

const jfif = (thumbnail: boolean) =>
  segment(
    0xe0,
    concat([
      ascii("JFIF\0"),
      new Uint8Array([1, 2, 1, 0, 72, 0, 72]),
      thumbnail ? new Uint8Array([1, 1, 0xde, 0xad, 0xbe]) : new Uint8Array([0, 0]),
    ]),
  );

/** A little-endian TIFF with Orientation and Artist (the planted identifier) in IFD0. */
function exif(orientation: number) {
  const tiff = new Uint8Array(8 + 2 + 2 * 12 + 4 + PLANTED.length + 1);
  const view = new DataView(tiff.buffer);
  tiff.set(ascii("II"), 0);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, 2, true);
  view.setUint16(10, 0x0112, true);
  view.setUint16(12, 3, true);
  view.setUint32(14, 1, true);
  view.setUint16(18, orientation, true);
  view.setUint16(22, 0x013b, true); // Artist, ASCII
  view.setUint16(24, 2, true);
  view.setUint32(26, PLANTED.length + 1, true);
  view.setUint32(30, 38, true);
  tiff.set(ascii(PLANTED), 38);
  return tiff;
}

// Structurally complete: tables, a frame and two scans with stuffed bytes and restart markers.
const DQT = segment(
  0xdb,
  new Uint8Array(65).map((_, i) => i),
);
const SOF = segment(0xc2, new Uint8Array([8, 0, 16, 0, 16, 1, 1, 0x11, 0]));
const DHT = segment(0xc4, new Uint8Array([0, 1, ...new Array(15).fill(0), 0]));
const SCAN1 = concat([
  segment(0xda, new Uint8Array([1, 1, 0, 0, 0, 0])),
  new Uint8Array([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd1, 0x78]),
]);
const SCAN2 = concat([
  segment(0xda, new Uint8Array([1, 1, 0, 1, 63, 0])),
  new Uint8Array([0x9a, 0xff, 0x00, 0xbc]),
]);
const ICC = segment(0xe2, concat([ascii("ICC_PROFILE\0"), new Uint8Array([1, 1]), iccProfile()]));
const ADOBE = segment(0xee, concat([ascii("Adobe"), new Uint8Array([0, 100, 0, 0, 0, 0, 1])]));
const SOI = new Uint8Array([0xff, 0xd8]);
const EOI = new Uint8Array([0xff, 0xd9]);

describe("deidentifyJpeg", () => {
  it("drops metadata segments and keeps tables, frame and scans byte for byte", () => {
    const file = concat([
      SOI,
      jfif(true),
      segment(0xe1, concat([ascii("Exif\0\0"), exif(6)])),
      segment(0xe1, ascii(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${PLANTED}</x:xmpmeta>`)),
      ICC,
      segment(0xe2, concat([ascii("MPF\0"), ascii(PLANTED)])),
      segment(0xed, concat([ascii("Photoshop 3.0\0"), ascii(PLANTED)])),
      ADOBE,
      segment(0xfe, ascii(PLANTED)),
      DQT,
      SOF,
      DHT,
      SCAN1,
      new Uint8Array([0xff, 0xff]), // Fill bytes before a marker.
      segment(0xfe, ascii(PLANTED)),
      DHT,
      SCAN2,
      EOI,
      ascii(PLANTED),
    ]);
    const result = deidentifyJpeg(file);
    expect(leaks(file)).toBe(true);
    expect(leaks(result.bytes)).toBe(false);
    const kept = concat([SOI, jfif(false), ICC, ADOBE, DQT, SOF, DHT, SCAN1, DHT, SCAN2, EOI]);
    expect(same(result.bytes, kept)).toBe(true);
    expect(result.orientation).toBe(6);
    expect([result.width, result.height]).toEqual([16, 16]);
    expect(result.riskFlags).toEqual(["photo"]);
    expect(result.changes).toEqual([
      { field: "APP0 JFIF thumbnail", action: "X" },
      { field: "APP1 Exif", action: "X" },
      { field: "APP1 http://ns.adobe.com/xap/1.0/", action: "X" },
      { field: "APP2 MPF", action: "X" },
      { field: "APP13 Photoshop 3.0", action: "X" },
      { field: "COM", action: "X" },
      { field: "COM", action: "X" },
      { field: "trailing data", action: "X" },
    ]);
  });

  it("leaves a clean file as it is", () => {
    const clean = concat([SOI, jfif(false), DQT, SOF, DHT, SCAN1, EOI]);
    const result = deidentifyJpeg(clean);
    expect(same(result.bytes, clean)).toBe(true);
    expect(result.orientation).toBeUndefined();
    expect(result.changes).toEqual([]);
  });

  it("ignores malformed EXIF and refuses broken files", () => {
    const badExif = segment(0xe1, concat([ascii("Exif\0\0"), ascii("MM\0*\0\0\xff\xff")]));
    expect(deidentifyJpeg(concat([SOI, badExif, SOF, SCAN1, EOI])).orientation).toBeUndefined();
    expect(() => deidentifyJpeg(ascii("GIF89a"))).toThrow(DeidError);
    expect(() => deidentifyJpeg(concat([SOI, DQT.subarray(0, 10)]))).toThrow(DeidError);
    expect(() => deidentifyJpeg(concat([SOI, ascii("xx")]))).toThrow(DeidError);
  });
});
