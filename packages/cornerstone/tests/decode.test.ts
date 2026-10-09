// @vitest-environment jsdom
/**
 * Picture decoding without WebCodecs' `ImageDecoder` (WP-69): PNGs of every colour type and bit
 * depth through `png.ts`, JPEGs through the DICOM image loader's decode worker (libjpeg-turbo),
 * never through a Blob, an `<img>` or a URL. jsdom has no `ImageDecoder`, as such browsers.
 */
import { getWebWorkerManager } from "@cornerstonejs/core";
import { synthPng } from "@yggdrasil/scripts/synthetic";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeImage } from "../src/decode.ts";
import { decodePng8, PngError } from "../src/png.ts";

const W = 13;
const H = 9;

/** A level of `bits` bits at (x, y), and its value scaled to 8 bits. */
const level = (x: number, y: number, bits: number) => (x + 3 * y) % (1 << bits);
const eight = (value: number, bits: number) => Math.round((value * 255) / ((1 << bits) - 1));

const PALETTE = [
  [200, 30, 30],
  [30, 200, 30],
  [30, 30, 200],
  [250, 250, 10],
] as const;

const bytes = (data: Uint8Array) => Uint8Array.from(data) as Uint8Array<ArrayBuffer>;

describe("decodePng8", () => {
  for (const bitDepth of [1, 2, 4, 8] as const) {
    for (const interlaced of [false, true]) {
      it(`grey at ${bitDepth} bits${interlaced ? ", Adam7" : ""}`, async () => {
        const png = synthPng(
          { width: W, height: H, colourType: 0, bitDepth, interlaced },
          (x, y) => [level(x, y, bitDepth)],
        );
        const { width, height, rgba } = await decodePng8(png);
        expect([width, height]).toEqual([W, H]);
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const grey = eight(level(x, y, bitDepth), bitDepth);
            expect([...rgba.subarray(4 * (y * W + x), 4 * (y * W + x) + 4)]).toEqual([
              grey,
              grey,
              grey,
              255,
            ]);
          }
        }
      });
    }
  }

  it("palette indices at 2 bits, looked up in PLTE", async () => {
    const png = synthPng(
      { width: W, height: H, colourType: 3, bitDepth: 2, palette: PALETTE },
      (x, y) => [level(x, y, 2)],
    );
    const { rgba } = await decodePng8(png);
    for (const [x, y] of [
      [0, 0],
      [5, 3],
      [12, 8],
    ] as const) {
      const at = 4 * (y * W + x);
      expect([...rgba.subarray(at, at + 3)]).toEqual([...(PALETTE[level(x, y, 2)] ?? [])]);
    }
  });

  it("grey with alpha, RGB and RGBA keep their samples", async () => {
    const colour = (x: number, y: number) => [x * 19, y * 27, 255 - x * 7];
    for (const [colourType, pixel] of [
      [4, (x: number, y: number) => [level(x, y, 8), 100]],
      [2, colour],
      [6, (x: number, y: number) => [...colour(x, y), 7]],
    ] as const) {
      const png = synthPng(
        { width: W, height: H, colourType, bitDepth: 8, interlaced: colourType === 2 },
        pixel,
      );
      const { rgba } = await decodePng8(png);
      const at = 4 * (4 * W + 6);
      const [a, b, c, d] = pixel(6, 4);
      expect([...rgba.subarray(at, at + 4)]).toEqual(
        colourType === 4 ? [a, a, a, b] : [a, b, c, d ?? 255],
      );
    }
  });

  it("refuses a palette image without PLTE, and an index past its entries", async () => {
    const without = synthPng({ width: W, height: H, colourType: 3, bitDepth: 2 }, () => [0]);
    await expect(decodePng8(without)).rejects.toBeInstanceOf(PngError);
    const short = synthPng(
      { width: W, height: H, colourType: 3, bitDepth: 2, palette: PALETTE.slice(0, 2) },
      () => [3],
    );
    await expect(decodePng8(short)).rejects.toBeInstanceOf(PngError);
  });
});

describe("decodeImage without ImageDecoder", () => {
  afterEach(() => vi.restoreAllMocks());

  it("decodes a PNG in memory, all-grey pictures to one sample", async () => {
    expect(typeof ImageDecoder).toBe("undefined");
    const png = synthPng({ width: W, height: H, colourType: 2, bitDepth: 8 }, (x, y) => {
      const v = level(x, y, 8);
      return [v, v, v];
    });
    const image = await decodeImage(bytes(png), "image/png");
    expect(image.samples).toBe(1);
    expect(image.pixels[3 * W + 5]).toBe(level(5, 3, 8));
  });

  it("decodes a JPEG in the DICOM decode worker", async () => {
    const tasks: { transferSyntax: string }[] = [];
    vi.spyOn(getWebWorkerManager(), "executeTask").mockImplementation(
      async (_worker: string, _name: string, args: unknown) => {
        tasks.push(args as { transferSyntax: string });
        // What libjpeg-turbo gives for a colour JPEG: interleaved RGB.
        const pixelData = new Uint8Array(W * H * 3).map((_, i) => (i % 3 === 0 ? 200 : i % 251));
        return { pixelData, columns: W, rows: H, componentsPerPixel: 3 };
      },
    );
    const image = await decodeImage(bytes(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), "image/jpeg");
    expect(tasks.map((task) => task.transferSyntax)).toEqual(["1.2.840.10008.1.2.4.50"]);
    expect([image.width, image.height, image.samples]).toEqual([W, H, 3]);
    expect(image.pixels[0]).toBe(200);
  });

  it("refuses a JPEG of four components (CMYK)", async () => {
    vi.spyOn(getWebWorkerManager(), "executeTask").mockResolvedValue({
      pixelData: new Uint8Array(W * H * 4),
      columns: W,
      rows: H,
      componentsPerPixel: 4,
    });
    await expect(
      decodeImage(bytes(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), "image/jpeg"),
    ).rejects.toThrow(/4 components/);
  });
});
