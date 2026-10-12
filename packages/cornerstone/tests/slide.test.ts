import { readFileSync } from "node:fs";
import { readSlide, tileIndex } from "@yggdrasil/deid/slide";
import { bufferSource } from "@yggdrasil/deid/video";
import type { Geometry2D, SlideAssetStructure } from "@yggdrasil/specs";
import type { ShapeLayer } from "@yggdrasil/viewer-shell";
import { describe, expect, it, vi } from "vitest";
import { slideLayer } from "../src/SlideViewer.tsx";
import {
  canvasToImage,
  fitCamera,
  imageToCanvas,
  levelFor,
  lzwDecode,
  pan,
  slideScaleBar,
  tileRef,
  toRgba,
  undoPredictor,
  visibleTiles,
  zoomAt,
} from "../src/slide.ts";

const SLIDE: SlideAssetStructure = {
  width: 10_000,
  height: 6_000,
  levels: [
    { width: 10_000, height: 6_000, tileWidth: 256, tileHeight: 256 },
    { width: 2_500, height: 1_500, tileWidth: 256, tileHeight: 256 },
    { width: 625, height: 375, tileWidth: 256, tileHeight: 256 },
  ],
  mpp: 0.25,
};
const CANVAS = { width: 800, height: 600 };

describe("the slide camera", () => {
  it("fits the slide, and maps canvas and image points both ways", () => {
    const camera = fitCamera(SLIDE, CANVAS);
    expect(camera.cx).toBe(5_000);
    expect(camera.zoom).toBeCloseTo(0.076, 3);
    const point = canvasToImage(camera, CANVAS, [123, 456]);
    expect(imageToCanvas(camera, CANVAS, point)[0]).toBeCloseTo(123, 9);
    expect(imageToCanvas(camera, CANVAS, point)[1]).toBeCloseTo(456, 9);
  });

  it("zooms about a point, which stays where it was on screen", () => {
    const camera = fitCamera(SLIDE, CANVAS);
    const before = canvasToImage(camera, CANVAS, [200, 100]);
    const zoomed = zoomAt(camera, CANVAS, 4, [200, 100], { min: 0.01, max: 16 });
    expect(zoomed.zoom).toBeCloseTo(camera.zoom * 4, 9);
    const after = canvasToImage(zoomed, CANVAS, [200, 100]);
    expect(after[0]).toBeCloseTo(before[0], 6);
    expect(after[1]).toBeCloseTo(before[1], 6);
    expect(zoomAt(camera, CANVAS, 1e6, [0, 0], { min: 0.01, max: 16 }).zoom).toBe(16);
  });

  it("pans by canvas pixels, keeping the centre on the slide", () => {
    const camera = { cx: 100, cy: 100, zoom: 2 };
    expect(pan(camera, SLIDE, 20, -10)).toEqual({ cx: 90, cy: 105, zoom: 2 });
    expect(pan(camera, SLIDE, 1e6, 0).cx).toBe(0);
  });

  it("picks the coarsest level whose pixels are no larger than the screen's", () => {
    expect(levelFor(SLIDE, 1)).toBe(0);
    expect(levelFor(SLIDE, 4)).toBe(0);
    expect(levelFor(SLIDE, 0.25)).toBe(1);
    expect(levelFor(SLIDE, 0.2)).toBe(1);
    expect(levelFor(SLIDE, 0.0625)).toBe(2);
    expect(levelFor(SLIDE, 0.01)).toBe(2);
    // A screen of two device pixels per CSS pixel needs finer levels.
    expect(levelFor(SLIDE, 0.25, 2)).toBe(0);
  });

  it("lists the tiles on screen, nearest the centre first, clipped at the edges", () => {
    const camera = { cx: 5_000, cy: 3_000, zoom: 1 };
    const tiles = visibleTiles(SLIDE, 0, camera, CANVAS);
    // 800 × 600 pixels around (5000, 3000): columns 17–21, rows 10–12.
    expect(tiles).toHaveLength(15);
    expect(tiles[0]).toMatchObject({ column: 19, row: 11 });
    const edge = tileRef(SLIDE, 2, 2, 1);
    expect(edge).toMatchObject({ columns: 113, rows: 119, x: 8_192, y: 4_096 });
    expect(edge.width).toBeCloseTo(113 * 16, 9);
  });

  it("draws a scale bar of a round length", () => {
    expect(slideScaleBar(0.25, 1, 120)).toEqual({ micrometres: 20, pixels: 80 });
    expect(slideScaleBar(0.5, 0.01, 120)).toEqual({ micrometres: 5_000, pixels: 100 });
  });
});

describe("tile decoders", () => {
  const strip = async (name: string) => {
    const bytes = new Uint8Array(readFileSync(new URL(`./slide/${name}.tif`, import.meta.url)));
    const slide = await readSlide(bufferSource(bytes));
    const level = slide.levels[0];
    if (!level) throw new Error("no level");
    const index = await tileIndex(slide.tiff, level);
    const at = index.offsets[0] ?? 0;
    return { level, data: bytes.subarray(at, at + (index.counts[0] ?? 0)) };
  };
  const raw = (name: string) =>
    new Uint8Array(readFileSync(new URL(`./slide/${name}.rgb`, import.meta.url)));

  it("decodes LZW strips as libtiff writes them, codes of 9 to 12 bits and clears", async () => {
    // `lzw.tif`: 96 × 64 RGB, half noise, by ImageMagick (libtiff); `lzw-predictor.tif`: 40 × 20.
    const { level, data } = await strip("lzw");
    expect(level.codec).toBe("lzw");
    const decoded = lzwDecode(data, 96 * 64 * 3);
    // ImageMagick writes LZW with horizontal differencing.
    if (level.predictor) undoPredictor(decoded, 96, 64, 3);
    expect(decoded).toEqual(raw("lzw"));
  });

  it("undoes horizontal differencing", async () => {
    const { level, data } = await strip("lzw-predictor");
    expect(level.predictor).toBe(true);
    const decoded = lzwDecode(data, 40 * 20 * 3);
    undoPredictor(decoded, 40, 20, 3);
    expect(decoded).toEqual(raw("lzw-predictor"));
  });

  it("expands grey and RGB samples to RGBA", () => {
    expect([...toRgba(Uint8Array.of(7, 9), 2, 1)]).toEqual([7, 7, 7, 255, 9, 9, 9, 255]);
    expect([...toRgba(Uint8Array.of(1, 2, 3), 1, 3)]).toEqual([1, 2, 3, 255]);
    expect([...toRgba(Uint8Array.of(1, 2, 3, 4), 1, 4)]).toEqual([1, 2, 3, 4]);
  });
});

describe("slide selectors in the shape layer", () => {
  it("shows a slide's shapes as pixel selectors and stores them as slide ones", () => {
    const geometry: Geometry2D = { type: "Point", coordinates: [10, 20] };
    const outer = {
      shapes: [
        { key: "a", target: { kind: "series", id: "s" }, selector: { space: "slide", geometry } },
        {
          key: "b",
          target: { kind: "series", id: "other" },
          selector: { space: "pixel", geometry },
        },
      ],
      add: vi.fn(),
      change: vi.fn(),
      cut: vi.fn(),
    } as unknown as ShapeLayer;
    const layer = slideLayer(outer, "s", "asset");
    expect(layer.shapes[0]?.selector).toEqual({ space: "pixel", frame: 0, geometry });
    expect(layer.shapes[1]?.selector).toEqual({ space: "pixel", geometry });
    layer.add({ kind: "asset", id: "asset" }, { space: "pixel", frame: 0, geometry });
    expect(outer.add).toHaveBeenCalledWith(
      { kind: "asset", id: "asset" },
      { space: "slide", geometry },
      undefined,
    );
    layer.change("a", { space: "pixel", frame: 0, geometry });
    expect(outer.change).toHaveBeenCalledWith("a", { space: "slide", geometry }, undefined);
    layer.change("b", { space: "pixel", geometry });
    expect(outer.change).toHaveBeenLastCalledWith("b", { space: "pixel", geometry }, undefined);
  });
});
