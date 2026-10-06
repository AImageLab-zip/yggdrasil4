// Regression tests for the internal review's finding L4 (WP-42): decompression and allocation
// bounded by what a file declares. A gzip stream that inflates past the declared size fails
// without inflating much past it, and a DICOM element whose length passes the end of the file
// fails before dcmjs allocates it.
import { deflateRawSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DeidError, deidentifyNifti, deidentifyNrrd, readPart10 } from "../src/index.ts";
import { ascii, concat } from "./files.ts";
import { part10 } from "./helpers.ts";

/** A small NIfTI-1 header: 3×2×2 int16 voxels at offset 352. */
function niftiHeader(): Uint8Array {
  const out = new Uint8Array(352);
  const view = new DataView(out.buffer);
  view.setInt32(0, 348, true);
  for (const [i, n] of [3, 3, 2, 2, 1, 1, 1, 1].entries()) view.setInt16(40 + 2 * i, n, true);
  view.setInt16(70, 4, true);
  view.setInt16(72, 16, true);
  view.setFloat32(108, 352, true);
  out.set(ascii("n+1\0"), 344);
  return out;
}

const BOMB = 64 * 1024 * 1024;
/** Zeros inflating to BOMB bytes after `head`, about 64 KiB compressed. */
const bomb = (head: Uint8Array) => gzipSync(concat([head, new Uint8Array(BOMB)]), { level: 9 });

// Counts what every DecompressionStream outputs, to show inflation stopped near the cap.
const Native = globalThis.DecompressionStream;
let inflated = 0;
beforeEach(() => {
  inflated = 0;
  globalThis.DecompressionStream = class {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<BufferSource>;
    constructor(format: CompressionFormat) {
      const inner = new Native(format);
      this.writable = inner.writable;
      this.readable = inner.readable.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            inflated += chunk.byteLength;
            controller.enqueue(chunk);
          },
        }),
      );
    }
  } as unknown as typeof DecompressionStream;
});
afterEach(() => {
  globalThis.DecompressionStream = Native;
});

const code = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: DeidError) => error.code,
  );

/** Inflation may pass the cap by the decompressor's last chunk, never by much more. */
const NEAR_CAP = 4 * 1024 * 1024;

describe("bounded inflation (L4)", () => {
  it("deidentifyNifti refuses a gzip stream inflating past the declared voxels", async () => {
    expect(await code(deidentifyNifti(bomb(concat([niftiHeader(), new Uint8Array(24)]))))).toBe(
      "format",
    );
    expect(inflated).toBeLessThan(NEAR_CAP);
  });

  it("deidentifyNifti still drops a few trailing bytes", async () => {
    const result = await deidentifyNifti(
      gzipSync(concat([niftiHeader(), new Uint8Array(24), ascii("trailer")])),
    );
    expect(result.changes).toContainEqual({ field: "trailing data", action: "X" });
  });

  it("deidentifyNrrd refuses gzip data inflating past the declared voxels", async () => {
    const header = ascii(
      [
        "NRRD0004",
        "type: short",
        "dimension: 3",
        "sizes: 3 2 2",
        "encoding: gzip",
        "endian: little",
        "",
        "",
      ].join("\n"),
    );
    expect(await code(deidentifyNrrd(concat([header, bomb(new Uint8Array(24))])))).toBe("format");
    expect(inflated).toBeLessThan(NEAR_CAP);
  });
});

/** A Part 10 file whose last element, of VR `vr`, claims `length` bytes it does not have. */
function lying(vr: string, length: number): Uint8Array {
  const file = new Uint8Array(part10({ "00100010": { vr: "PN", Value: [{ Alphabetic: "A^B" }] } }));
  const element = new Uint8Array(12 + 16);
  const view = new DataView(element.buffer);
  view.setUint16(0, 0x0009, true);
  view.setUint16(2, 0x1010, true);
  element.set(ascii(vr), 4);
  view.setUint32(8, length, true);
  return concat([file, element]);
}

/** Preamble, prefix and file meta information naming transfer syntax `syntax`. */
function fileMeta(syntax: string): Uint8Array {
  const element = (tag: number, vr: string, value: Uint8Array) => {
    const long = vr === "OB";
    const out = new Uint8Array((long ? 12 : 8) + value.length);
    const view = new DataView(out.buffer);
    view.setUint16(0, 0x0002, true);
    view.setUint16(2, tag, true);
    out.set(ascii(vr), 4);
    if (long) view.setUint32(8, value.length, true);
    else view.setUint16(6, value.length, true);
    out.set(value, long ? 12 : 8);
    return out;
  };
  const uid = (text: string) => ascii(text.length % 2 ? `${text}\0` : text);
  const group = concat([
    element(0x0001, "OB", new Uint8Array([0, 1])),
    element(0x0002, "UI", uid("1.2.840.10008.5.1.4.1.1.7")),
    element(0x0003, "UI", uid("1.2.826.0.1.99")),
    element(0x0010, "UI", uid(syntax)),
  ]);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, group.length, true);
  return concat([new Uint8Array(128), ascii("DICM"), element(0x0000, "UL", length), group]);
}

describe("DICOM element lengths (L4)", () => {
  it("refuses an element whose length passes the end of the file, before allocating it", () => {
    for (const vr of ["OB", "UN", "OW", "UT"]) {
      const before = process.memoryUsage().arrayBuffers;
      let error: unknown;
      try {
        readPart10(lying(vr, 0x7ffffff0));
      } catch (caught) {
        error = caught;
      }
      expect([vr, (error as DeidError | undefined)?.code]).toEqual([vr, "format"]);
      expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(64 * 1024 * 1024);
    }
  });

  it("refuses a deflated data set that inflates past the limit", () => {
    const bombed = concat([
      fileMeta("1.2.840.10008.1.2.1.99"),
      deflateRawSync(new Uint8Array(300 * 1024 * 1024), { level: 9 }),
    ]);
    let error: unknown;
    try {
      readPart10(bombed);
    } catch (caught) {
      error = caught;
    }
    expect((error as DeidError | undefined)?.code).toBe("format");
  });
});
