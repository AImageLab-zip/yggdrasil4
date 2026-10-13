import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deidentifyPart10 } from "../src/dicom.ts";
import { DeidError } from "../src/errors.ts";
import {
  DicomTileMap,
  dicomFrame,
  dicomFrameIndex,
  dicomSlideStructure,
  readDicomSlide,
  readSlide,
  tileIndex,
  tileStream,
  UnsupportedSlide,
} from "../src/slide/index.ts";
import { importUidKey } from "../src/uid.ts";
import { bufferSource } from "../src/video/source.ts";
import { buildDicom, type Element } from "./slide/build-dicom.ts";

/** `slide/dicom/*.dcm`, made by `slide/make-dicom-fixtures.ts` (see there). */
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./slide/dicom/${name}`, import.meta.url)));
const SVS = new Uint8Array(readFileSync(new URL("./slide/slide.svs", import.meta.url)));
const IDENTIFYING = ["Rossi", "Bianchi", "Ospedale", "PATH-77", "1956", "barcode", "ACC-"];
const leaks = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString("latin1");
  return IDENTIFYING.filter((word) => text.includes(word));
};

async function frames(bytes: Uint8Array): Promise<string[]> {
  const source = bufferSource(bytes);
  const level = await readDicomSlide(source);
  const index = await dicomFrameIndex(source, level);
  const out: string[] = [];
  for (let frame = 0; frame < level.frames; frame++) {
    out.push(Buffer.from(await dicomFrame(source, level, index, frame)).toString("hex"));
  }
  return out;
}

/** A small slide instance of synthetic frames (these tests decode no pixels). */
function instance(options: {
  syntax?: string;
  frames?: number;
  table?: "basic" | "extended" | "none";
  fragments?: number;
  extra?: Element[];
}): Uint8Array {
  const count = options.frames ?? 4;
  const elements: Element[] = [
    [0x00080008, "CS", "DERIVED\\PRIMARY\\VOLUME\\NONE"],
    [0x00080060, "CS", "SM"],
    [0x00280002, "US", [3]],
    [0x00280004, "CS", "YBR_FULL_422"],
    [0x00280008, "IS", [count]],
    [0x00280010, "US", [64]],
    [0x00280011, "US", [64]],
    [0x00280100, "US", [8]],
    [0x00480006, "UL", [128]],
    [0x00480007, "UL", [100]],
    ...(options.extra ?? []),
  ];
  return buildDicom({
    transferSyntax: options.syntax ?? "1.2.840.10008.1.2.4.50",
    encapsulated: true,
    table: options.table ?? "basic",
    fragments: options.fragments ?? 1,
    elements: elements.sort((a, b) => a[0] - b[0]),
    frames: Array.from({ length: count }, (_, i) =>
      new TextEncoder().encode(`frame ${i} `.padEnd(30 + i, "#")),
    ),
  });
}

describe("DICOM whole-slide images", () => {
  it("reads a TILED_FULL level: sizes, tiles, scale, and each frame as a JPEG", async () => {
    const source = bufferSource(fixture("level-0.dcm"));
    const level = await readDicomSlide(source);
    expect(level).toMatchObject({
      width: 1024,
      height: 768,
      tileWidth: 256,
      tileHeight: 256,
      frames: 12,
      samples: 3,
      photometric: "RGB",
      codec: "jpeg",
      flavor: "VOLUME",
      mpp: 0.5,
      magnification: 20,
    });
    expect(level.positions).toBeUndefined();
    expect(dicomSlideStructure(level)).toEqual({
      width: 1024,
      height: 768,
      levels: [{ width: 1024, height: 768, tileWidth: 256, tileHeight: 256 }],
      mpp: 0.5,
      magnification: 20,
      container: "dicom",
    });
    // Frame 5 is the SVS's tile 5, with its tables, and (RGB) an Adobe marker.
    const index = await dicomFrameIndex(source, level);
    const frame = await dicomFrame(source, level, index, 5);
    const svs = await readSlide(bufferSource(SVS));
    const tiles = await tileIndex(svs.tiff, svs.levels[0] as (typeof svs.levels)[number]);
    const at = tiles.offsets[5] ?? 0;
    const tile = tileStream(
      svs.levels[0] as (typeof svs.levels)[number],
      tiles,
      SVS.subarray(at, at + (tiles.counts[5] ?? 0)),
    );
    // The fragment is padded to an even length after the end of the image.
    expect(Buffer.from(frame.subarray(0, tile.length)).equals(Buffer.from(tile))).toBe(true);
    expect(frame.length - tile.length).toBeLessThanOrEqual(1);
    expect(new DicomTileMap([level]).frameOf(1, 1)).toEqual([0, 5]);
    expect(new DicomTileMap([level]).frameOf(4, 0)).toBeUndefined();
  });

  it("reads a sparse JPEG 2000 level without an offset table, by its frames' positions", async () => {
    const source = bufferSource(fixture("level-1.dcm"));
    const level = await readDicomSlide(source);
    expect(level).toMatchObject({
      width: 512,
      height: 384,
      frames: 4,
      mpp: 1,
      codec: "jpeg2000",
      photometric: "YBR_RCT",
    });
    // The frames run from the last tile to the first.
    expect(Array.from(level.positions ?? [])).toEqual([1, 1, 0, 1, 1, 0, 0, 0]);
    const map = new DicomTileMap([level]);
    expect(map.frameOf(0, 0)).toEqual([0, 3]);
    expect(map.frameOf(1, 1)).toEqual([0, 0]);
    const index = await dicomFrameIndex(source, level);
    expect(index?.starts).toHaveLength(4);
    const first = await dicomFrame(source, level, index, 3);
    // A JPEG 2000 codestream (SOC, SIZ), its padding byte or none.
    expect([first[0], first[1], first[2], first[3]]).toEqual([0xff, 0x4f, 0xff, 0x51]);
  });

  it("reads native frames, and tells label and overview pictures apart", async () => {
    const source = bufferSource(fixture("level-2.dcm"));
    const level = await readDicomSlide(source);
    expect(level).toMatchObject({ width: 256, height: 192, codec: "raw", frames: 1, mpp: 2 });
    expect(await dicomFrameIndex(source, level)).toBeUndefined();
    expect((await dicomFrame(source, level, undefined, 0)).length).toBe(256 * 256 * 3);
    expect((await readDicomSlide(bufferSource(fixture("label.dcm")))).flavor).toBe("LABEL");
    expect((await readDicomSlide(bufferSource(fixture("overview.dcm")))).flavor).toBe("OVERVIEW");
  });

  it("reads a header alone, as a scan does", async () => {
    const bytes = fixture("level-1.dcm");
    const whole = await readDicomSlide(bufferSource(bytes));
    const header = bytes.subarray(0, (whole.pixelData?.at ?? 0) - 12);
    const level = await readDicomSlide(bufferSource(header), { header: true });
    expect(level.pixelData).toBeUndefined();
    expect(level.frames).toBe(4);
  });

  it("joins a frame's fragments by the Basic or the Extended Offset Table", async () => {
    const expected = await frames(instance({ fragments: 1 }));
    expect(expected[2]).toBe(Buffer.from("frame 2 ".padEnd(32, "#")).toString("hex"));
    expect(await frames(instance({ fragments: 3 }))).toEqual(expected);
    expect(await frames(instance({ fragments: 3, table: "extended" }))).toEqual(expected);
    expect(await frames(instance({ table: "none" }))).toEqual(expected);
    await expect(frames(instance({ fragments: 2, table: "none" }))).rejects.toBeInstanceOf(
      UnsupportedSlide,
    );
    // Ingest's check: without a Basic Offset Table, one fragment a frame, whatever else.
    const split = bufferSource(instance({ fragments: 3, table: "extended" }));
    const level = await readDicomSlide(split);
    await expect(dicomFrameIndex(split, level, { basicOnly: true })).rejects.toBeInstanceOf(
      UnsupportedSlide,
    );
  });

  it("refuses what viewers do not show, and broken files", async () => {
    const refused = async (bytes: Uint8Array) =>
      readDicomSlide(bufferSource(bytes)).catch((error: unknown) => error);
    expect(await refused(instance({ syntax: "1.2.840.10008.1.2.4.80" }))).toBeInstanceOf(
      UnsupportedSlide,
    );
    expect(await refused(instance({ extra: [[0x00480303, "UL", [3]]] }))).toBeInstanceOf(
      UnsupportedSlide,
    );
    const broken = instance({}).subarray(0, 300);
    const error = await refused(broken);
    expect(error).toBeInstanceOf(DeidError);
    expect(error).not.toBeInstanceOf(UnsupportedSlide);
    expect(await refused(new TextEncoder().encode("not DICOM at all"))).toBeInstanceOf(DeidError);
  });

  it("de-identifies an instance with the Annex E profile, keeping every frame", async () => {
    const uidKey = await importUidKey(new Uint8Array(32).fill(7));
    for (const name of ["level-0.dcm", "level-1.dcm", "level-2.dcm"]) {
      const input = fixture(name);
      expect(leaks(input).length).toBeGreaterThan(4);
      const result = await deidentifyPart10(input, {
        profile: "ps3.15-basic",
        options: [],
        uidKey,
        pseudonym: "SLIDE-01",
      });
      const output = new Uint8Array(result.bytes);
      expect(leaks(output)).toEqual([]);
      expect(await frames(output)).toEqual(await frames(input));
      const level = await readDicomSlide(bufferSource(output));
      expect(dicomSlideStructure(level)).toEqual(
        dicomSlideStructure(await readDicomSlide(bufferSource(input))),
      );
    }
    // The Extended Offset Table goes: the writer lays the fragments out anew.
    const extended = instance({ fragments: 1, table: "extended" });
    const result = await deidentifyPart10(extended, {
      profile: "ps3.15-basic",
      options: [],
      uidKey,
    });
    const output = new Uint8Array(result.bytes);
    expect((await readDicomSlide(bufferSource(output))).extendedOffsets).toBeUndefined();
    expect(await frames(output)).toEqual(await frames(extended));
  });
});
