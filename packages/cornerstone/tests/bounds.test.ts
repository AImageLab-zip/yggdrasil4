/**
 * Regression tests for the internal review's finding L4 (WP-42): a gzip stream that inflates past
 * what the file declares (or, for a labelmap, past the target's geometry) fails without
 * inflating much past it, in the readers the viewer and the labelmap workers run.
 */
import { gzipSync } from "node:zlib";
import type { VolumeGeometry } from "@yggdrasil/specs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { labelmapNifti, readLabelmap } from "../src/labelmapFile.ts";
import { readVolumeFile } from "../src/volumeFile.ts";

const GEOMETRY: VolumeGeometry = {
  dimensions: [4, 3, 2],
  spacing: [1, 1, 2],
  origin: [0, 0, 0],
  direction: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
};

const BOMB = 64 * 1024 * 1024;
const NEAR_CAP = 4 * 1024 * 1024;

const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
/** The mask's NIfTI followed by BOMB zero bytes, gzipped (about 64 KiB). */
const bombed = (nifti: Uint8Array) => gzipSync(concat(nifti, new Uint8Array(BOMB)), { level: 9 });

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

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: { code?: string }) => error.code ?? "error",
  );

describe("bounded inflation (L4)", () => {
  const mask = labelmapNifti({ geometry: GEOMETRY, voxels: new Uint8Array(24) });

  it("readLabelmap refuses a mask inflating past its target's geometry", async () => {
    expect(await failure(readLabelmap(bombed(mask), GEOMETRY))).toBe("format");
    expect(inflated).toBeLessThan(NEAR_CAP);
  });

  it("readLabelmap refuses a mask inflating past its own header", async () => {
    expect(await failure(readLabelmap(bombed(mask)))).toBe("format");
    expect(inflated).toBeLessThan(NEAR_CAP);
  });

  it("readLabelmap refuses a header larger than the target before inflating it", async () => {
    const big = labelmapNifti({
      geometry: { ...GEOMETRY, dimensions: [512, 512, 256] },
      voxels: new Uint8Array(512 * 512 * 256),
    });
    expect(await failure(readLabelmap(gzipSync(big), GEOMETRY))).toBe("geometry");
    expect(inflated).toBeLessThan(NEAR_CAP);
  });

  it("readVolumeFile refuses a NIfTI inflating past its voxels", async () => {
    expect(await failure(readVolumeFile(bombed(mask), "nifti"))).toBe("format");
    expect(inflated).toBeLessThan(NEAR_CAP);
  });

  it("readVolumeFile refuses NRRD gzip data inflating past its voxels", async () => {
    const header = new TextEncoder().encode(
      [
        "NRRD0004",
        "type: uint8",
        "dimension: 3",
        "space: left-posterior-superior",
        "sizes: 4 3 2",
        "space directions: (1,0,0) (0,1,0) (0,0,2)",
        "encoding: gzip",
        "",
        "",
      ].join("\n"),
    );
    const file = concat(header, gzipSync(new Uint8Array(BOMB), { level: 9 }));
    expect(await failure(readVolumeFile(file, "nrrd"))).toBe("format");
    expect(inflated).toBeLessThan(NEAR_CAP);
  });

  it("still reads a mask with a few trailing bytes", async () => {
    const read = await readLabelmap(gzipSync(concat(mask, new Uint8Array(16))), GEOMETRY);
    expect(read.voxels.length).toBe(24);
  });
});
