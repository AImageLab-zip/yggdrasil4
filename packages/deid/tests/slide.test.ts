import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DeidError } from "../src/errors.ts";
import {
  deidentifySlide,
  readSlide,
  tileIndex,
  tileStream,
  UnsupportedSlide,
} from "../src/slide/index.ts";
import { bufferSource } from "../src/video/source.ts";
import { buildTiff, type Picture } from "./slide/build.ts";

/** `slide/slide.svs`, made by `slide/make-fixtures.ts` (see there). */
const SVS = new Uint8Array(readFileSync(new URL("./slide/slide.svs", import.meta.url)));

const IDENTIFYING = ["Rossi", "Bianchi", "Ospedale", "2026", "1956", "barcode"];
const leaks = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString("latin1");
  return IDENTIFYING.filter((word) => text.includes(word));
};

/** Tile `i` of a synthetic level: recognizable bytes (these tests decode no pixels). */
const tile = (level: number, i: number) =>
  new TextEncoder().encode(`tile ${level}.${i} `.padEnd(40, "#"));

function pyramid(levels: readonly [number, number][], tileSize = 64): Picture[] {
  return levels.map(([width, height], level) => ({
    width,
    height,
    tile: [tileSize, tileSize] as const,
    data: Array.from(
      { length: Math.ceil(width / tileSize) * Math.ceil(height / tileSize) },
      (_, i) => tile(level, i),
    ),
    compression: 8,
    photometric: 2,
  }));
}

/** Every tile's bytes of every level, read back. */
async function tiles(bytes: Uint8Array): Promise<string[]> {
  const slide = await readSlide(bufferSource(bytes));
  const out: string[] = [];
  for (const level of slide.levels) {
    const index = await tileIndex(slide.tiff, level);
    index.offsets.forEach((at, i) => {
      out.push(Buffer.from(bytes.subarray(at, at + (index.counts[i] ?? 0))).toString("hex"));
    });
  }
  return out;
}

describe("whole-slide images", () => {
  it("reads an Aperio slide's pyramid and scale, leaving out its other pictures", async () => {
    const slide = await readSlide(bufferSource(SVS));
    expect(slide.structure).toEqual({
      width: 1024,
      height: 768,
      levels: [
        { width: 1024, height: 768, tileWidth: 256, tileHeight: 256 },
        { width: 512, height: 384, tileWidth: 256, tileHeight: 256 },
        { width: 256, height: 192, tileWidth: 256, tileHeight: 256 },
      ],
      mpp: 0.5,
      magnification: 20,
      container: "svs",
    });
    expect(slide.levels.map(({ codec }) => codec)).toEqual(["jpeg", "jpeg", "jpeg"]);
  });

  it("removes the label, macro and thumbnail and every text, keeping the tiles", async () => {
    expect(leaks(SVS).length).toBeGreaterThan(4);
    const result = await deidentifySlide(SVS);
    expect(result.bytes.length).toBe(SVS.length);
    expect(leaks(result.bytes)).toEqual([]);
    expect(await tiles(result.bytes)).toEqual(await tiles(SVS));
    const fields = result.changes.map(({ field }) => field);
    for (const field of [
      "thumbnail image",
      "label image",
      "macro image",
      "ImageDescription",
      "DateTime",
      "Software",
      "Artist",
      "XMP",
    ]) {
      expect(fields).toContain(field);
    }
    expect(result.slide.mpp).toBe(0.5);
    // The result reads as the same pyramid, and de-identifying it again changes nothing.
    const again = await deidentifySlide(result.bytes);
    expect(again.bytes).toEqual(result.bytes);
    expect(again.changes).toEqual([]);
    // Deterministic: the same input gives the same bytes (resumed uploads match by hash).
    expect((await deidentifySlide(SVS)).bytes).toEqual(result.bytes);
  });

  it("splices a level's shared JPEG tables into each tile", async () => {
    const slide = await readSlide(bufferSource(SVS));
    const level = slide.levels[0];
    if (!level) throw new Error("no level");
    const index = await tileIndex(slide.tiff, level);
    const at = index.offsets[0] ?? 0;
    const data = SVS.subarray(at, at + (index.counts[0] ?? 0));
    const stream = tileStream(level, index, data);
    expect([...stream.subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xee]);
    // Quantization and Huffman tables (from the shared tables) come before the frame header.
    const hex = Buffer.from(stream).toString("hex");
    expect(hex.indexOf("ffdb")).toBeLessThan(hex.indexOf("ffc0"));
    expect(hex.endsWith("ffd9")).toBe(true);
    expect(hex.split("ffd8").length - 1).toBe(1);
  });

  for (const options of [
    { little: true, big: false },
    { little: false, big: false },
    { little: true, big: true },
    { little: false, big: true },
  ]) {
    const name = `${options.big ? "BigTIFF" : "TIFF"}, ${options.little ? "little" : "big"} endian`;
    it(`reads and de-identifies an OME-TIFF pyramid of SubIFDs (${name})`, async () => {
      const [level0, ...subs] = pyramid([
        [640, 480],
        [320, 240],
        [160, 120],
      ]);
      const ome =
        '<?xml version="1.0"?><OME><Experimenter FirstName="Mario" LastName="Rossi"/>' +
        '<Instrument><Objective NominalMagnification="40"/></Instrument><Image Name="Rossi 2026">' +
        '<Pixels PhysicalSizeX="0.25" PhysicalSizeXUnit="µm"/></Image></OME>';
      const label: Picture = {
        width: 100,
        height: 50,
        data: [new TextEncoder().encode("Rossi label pixels".padEnd(200, "."))],
        compression: 1,
        photometric: 1,
        samples: 1,
      };
      const bytes = buildTiff(
        [
          {
            ...(level0 as Picture),
            description: ome,
            subs,
            fields: [
              { tag: 306, type: 2, value: "2026:01:01 10:00:00" },
              { tag: 34665, type: 4, value: [0] },
            ],
          },
          label,
        ],
        options,
      );
      const slide = await readSlide(bufferSource(bytes));
      expect(slide.structure.levels.map(({ width }) => width)).toEqual([640, 320, 160]);
      expect(slide.structure).toMatchObject({
        mpp: 0.25,
        magnification: 40,
        container: "ome-tiff",
      });
      const result = await deidentifySlide(bytes);
      expect(leaks(result.bytes)).toEqual([]);
      expect(await tiles(result.bytes)).toEqual(await tiles(bytes));
      expect(result.changes.map(({ field }) => field)).toContain("associated image");
    });
  }

  it("reads a plain pyramidal TIFF chain and its resolution in centimetres", async () => {
    const [level0, ...rest] = pyramid([
      [512, 512],
      [256, 256],
      [128, 128],
    ]);
    const bytes = buildTiff([
      {
        ...(level0 as Picture),
        fields: [
          { tag: 282, type: 5, value: [40_000, 1] },
          { tag: 283, type: 5, value: [40_000, 1] },
          { tag: 296, type: 3, value: [3] },
        ],
      },
      ...rest,
    ]);
    const slide = await readSlide(bufferSource(bytes));
    expect(slide.structure).toMatchObject({ mpp: 0.25, container: "tiff" });
    expect(slide.structure.levels).toHaveLength(3);
  });

  it("reads a flat TIFF in strips as one level", async () => {
    const bytes = buildTiff([
      {
        width: 300,
        height: 100,
        rowsPerStrip: 40,
        data: [tile(0, 0), tile(0, 1), tile(0, 2)],
        compression: 5,
        photometric: 2,
      },
    ]);
    const slide = await readSlide(bufferSource(bytes));
    expect(slide.structure.levels).toEqual([
      { width: 300, height: 100, tileWidth: 300, tileHeight: 40 },
    ]);
    expect(slide.levels[0]?.codec).toBe("lzw");
  });

  it("refuses NDPI slides and JPEG 2000 tiles as unsupported, and other files as invalid", async () => {
    const [level0] = pyramid([[256, 256]]);
    const ndpi = buildTiff([
      { ...(level0 as Picture), fields: [{ tag: 65420, type: 4, value: [1] }] },
    ]);
    await expect(readSlide(bufferSource(ndpi))).rejects.toBeInstanceOf(UnsupportedSlide);
    const j2k = buildTiff([{ ...(level0 as Picture), compression: 33003 }]);
    await expect(readSlide(bufferSource(j2k))).rejects.toThrow(/JPEG 2000/);
    const [big, small] = pyramid([
      [256, 256],
      [128, 128],
    ]);
    const uneven = buildTiff([big as Picture, small as Picture, big as Picture]);
    await expect(readSlide(bufferSource(uneven))).rejects.toThrow(/different pyramids/);
    const wide = buildTiff([{ ...(level0 as Picture), samples: 2 }]);
    await expect(readSlide(bufferSource(wide))).rejects.toBeInstanceOf(UnsupportedSlide);
    const notTiff = new TextEncoder().encode("GIF89a and the rest");
    const error = await readSlide(bufferSource(notTiff)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeidError);
    expect(error).not.toBeInstanceOf(UnsupportedSlide);
  });

  it("reads a stack's planes, each with its levels, and keeps them all", async () => {
    // A confocal stack of three planes, each a pyramid of two levels in the chain, then a label.
    const plane = (p: number): Picture[] =>
      pyramid([
        [256, 192],
        [128, 96],
      ]).map((picture) => ({
        ...picture,
        data: picture.data.map((_, i) =>
          new TextEncoder().encode(`plane ${p} ${i} `.padEnd(40, "#")),
        ),
      }));
    const label: Picture = {
      width: 100,
      height: 40,
      rowsPerStrip: 40,
      data: [new Uint8Array(100 * 40 * 3)],
      compression: 1,
      photometric: 2,
      samples: 3,
      description: "label Rossi",
    };
    const bytes = buildTiff([...plane(0), ...plane(1), ...plane(2), label]);
    const slide = await readSlide(bufferSource(bytes));
    expect(slide.structure.planes).toBe(3);
    expect(slide.structure.levels.map(({ width }) => width)).toEqual([256, 128]);
    expect(slide.planes.map((levels) => levels.length)).toEqual([2, 2, 2]);
    const result = await deidentifySlide(bytes);
    expect(leaks(result.bytes)).toEqual([]);
    const again = await readSlide(bufferSource(result.bytes));
    expect(again.structure.planes).toBe(3);
    for (const [p, levels] of again.planes.entries()) {
      const index = await tileIndex(again.tiff, levels[1] as (typeof levels)[number]);
      const [at = 0] = index.offsets;
      const text = Buffer.from(result.bytes.subarray(at, at + 8)).toString("latin1");
      expect(text).toBe(`plane ${p} `);
    }
    // One plane is a slide without `planes`.
    expect((await readSlide(bufferSource(buildTiff(plane(0))))).structure.planes).toBeUndefined();
  });

  it("refuses directory loops and fields past the end of the file", async () => {
    const [level0] = pyramid([[128, 128]]);
    const bytes = buildTiff([level0 as Picture]);
    const dv = new DataView(bytes.buffer);
    const first = dv.getUint32(4, true);
    const count = dv.getUint16(first, true);
    // The first directory's next pointer names itself.
    const looped = bytes.slice();
    new DataView(looped.buffer).setUint32(first + 2 + count * 12, first, true);
    await expect(readSlide(bufferSource(looped))).rejects.toThrow(/loop/);
    await expect(readSlide(bufferSource(bytes.subarray(0, first + 20)))).rejects.toBeInstanceOf(
      DeidError,
    );
  });
});
