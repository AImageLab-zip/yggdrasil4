// The header of a DICOM file, up to its pixel data (WP-71): scanning reads only these bytes.
import { describe, expect, it } from "vitest";
import { DeidError, dicomHeaderLength, readPart10 } from "../src/index.ts";
import { part10 } from "./helpers.ts";

const PIXELS = 256 * 1024;

/** A file with a nested sequence of undefined length before `PIXELS` bytes of pixel data. */
function file(syntax?: string): Uint8Array {
  return new Uint8Array(
    part10(
      {
        "00080018": { vr: "UI", Value: ["1.2.3.4"] },
        "00080060": { vr: "CS", Value: ["CT"] },
        "00081140": {
          vr: "SQ",
          Value: [{ "00081155": { vr: "UI", Value: ["1.2.3.5"] } }],
        },
        "00100010": { vr: "PN", Value: [{ Alphabetic: "Doe^Jane" }] },
        "00280010": { vr: "US", Value: [256] },
        "00280011": { vr: "US", Value: [512] },
        "00280100": { vr: "US", Value: [16] },
        "7FE00010": { vr: "OW", Value: [new Uint8Array(PIXELS).fill(9).buffer] },
      },
      syntax,
    ),
  );
}

/** The offset of the top-level Pixel Data element, found by its tag and VR. */
function pixelOffset(bytes: Uint8Array): number {
  for (let at = 132; at < bytes.length - 6; at++) {
    if (
      bytes[at] === 0xe0 &&
      bytes[at + 1] === 0x7f &&
      bytes[at + 2] === 0x10 &&
      bytes[at + 3] === 0x00
    ) {
      return at;
    }
  }
  return -1;
}

describe("dicomHeaderLength", () => {
  for (const [name, syntax] of [
    ["explicit", "1.2.840.10008.1.2.1"],
    ["implicit", "1.2.840.10008.1.2"],
  ] as const) {
    it(`ends at the pixel data (${name} VR)`, () => {
      const bytes = file(syntax);
      const offset = pixelOffset(bytes);
      expect(offset).toBeGreaterThan(132);
      expect(dicomHeaderLength(bytes, bytes.length)).toBe(offset);
      // A prefix that holds the header is enough; a shorter one asks for more.
      expect(dicomHeaderLength(bytes.subarray(0, offset + 8), bytes.length)).toBe(offset);
      expect(dicomHeaderLength(bytes.subarray(0, offset - 3), bytes.length)).toBeUndefined();
      expect(dicomHeaderLength(bytes.subarray(0, 100), bytes.length)).toBeUndefined();
      // The header parses alone, without its pixel data.
      const header = readPart10(bytes.slice(0, offset), true);
      expect(header.dict["00080018"]?.Value).toEqual(["1.2.3.4"]);
      expect(header.dict["7FE00010"]).toBeUndefined();
    });
  }

  it("needs the whole of a deflated data set", () => {
    const bytes = file("1.2.840.10008.1.2.1.99");
    expect(dicomHeaderLength(bytes.subarray(0, 4096), bytes.length)).toBeUndefined();
  });

  it("refuses a whole file that does not walk", () => {
    const bytes = file();
    const offset = pixelOffset(bytes);
    // The last element before the pixel data passes the end of the file.
    const broken = bytes.slice(0, offset - 3);
    expect(dicomHeaderLength(broken.subarray(0, 200), broken.length)).toBeUndefined();
    expect(() => dicomHeaderLength(broken, broken.length)).toThrow(DeidError);
  });

  it("gives the whole length of a file without pixel data", () => {
    const bytes = new Uint8Array(part10({ "00080060": { vr: "CS", Value: ["SR"] } }));
    expect(dicomHeaderLength(bytes, bytes.length)).toBe(bytes.length);
  });
});
