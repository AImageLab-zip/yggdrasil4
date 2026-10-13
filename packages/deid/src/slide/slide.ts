// Whole-slide images (WP-88): the pyramid of a tiled TIFF (Aperio SVS, OME-TIFF, a pyramidal
// TIFF), its scale, and its tiles' bytes as a decoder takes them.
import type { SlideAssetStructure } from "@yggdrasil/specs";
import type { ByteSource } from "../video/source.ts";
import { type Ifd, invalid, MAX_TILES, TAG, Tiff, UnsupportedSlide } from "./tiff.ts";

/** Tile compressions viewers decode: none, LZW, JPEG, Deflate (Adobe and old). */
export const COMPRESSIONS: Readonly<Record<number, TileCodec>> = {
  1: "raw",
  5: "lzw",
  7: "jpeg",
  8: "deflate",
  32946: "deflate",
};

export type TileCodec = "raw" | "lzw" | "jpeg" | "deflate";

/** Compressions named in the refusal of slides that use them. */
const NAMED: Readonly<Record<number, string>> = {
  6: "old-style JPEG",
  33003: "JPEG 2000",
  33005: "JPEG 2000",
  34712: "JPEG 2000",
  34713: "NEF",
  50000: "Zstandard",
  50001: "WebP",
};

/** One level of the pyramid, as stored. */
export interface SlideImage {
  readonly ifd: Ifd;
  readonly width: number;
  readonly height: number;
  /** A tile's size; a strip's (the level's width × rows per strip) for levels stored in strips. */
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly tiled: boolean;
  readonly codec: TileCodec;
  /** 1 (grey), 3 (RGB or YCbCr) or 4 (RGBA). */
  readonly samples: number;
  /** TIFF Photometric Interpretation: 1 (grey), 2 (RGB) or 6 (YCbCr, JPEG only). */
  readonly photometric: number;
  /** Horizontal differencing (TIFF Predictor 2) before LZW or Deflate. */
  readonly predictor: boolean;
}

export interface Slide {
  readonly tiff: Tiff;
  /** The levels of the first plane, full resolution first (`planes[0]`). */
  readonly levels: readonly SlideImage[];
  /**
   * Each plane's levels (WP-88): one plane for most slides; a confocal or focal stack, or
   * channels, has several, each with the same levels.
   */
  readonly planes: readonly (readonly SlideImage[])[];
  readonly structure: SlideAssetStructure;
}

/** The most planes a slide holds (`SlideAssetStructure.planes`). */
export const MAX_PLANES = 65535;

const aperio = (description: string | undefined) => description?.startsWith("Aperio") === true;
const ome = (description: string | undefined) => description?.includes("<OME") === true;

/**
 * Reads a slide's pyramid. Level 0 is the first image. Pages of the main chain of level 0's size
 * are planes (a confocal or focal stack, channels), each starting a plane. A plane's other levels
 * are its SubIFDs when it has some (OME-TIFF), else the tiled pages of the chain after it, up to
 * the next plane, whose shape is level 0's, smaller (Aperio's label and macro pictures are not
 * levels). Every plane must have the same levels. Refuses NDPI (its levels are single JPEG
 * streams) and tiles of a compression viewers do not decode.
 */
export async function readSlide(source: ByteSource): Promise<Slide> {
  const tiff = await Tiff.open(source);
  const chain = await tiff.chain();
  const first = chain[0] as Ifd;
  if (first.entries.some(({ tag }) => tag === TAG.ndpi)) {
    throw new UnsupportedSlide("a Hamamatsu NDPI slide");
  }
  const description = await tiff.text(first, TAG.description);
  const level0 = await imageOf(tiff, first);
  const starts: number[] = [];
  for (const [i, ifd] of chain.entries()) {
    const width = await tiff.number(ifd, TAG.width);
    const height = await tiff.number(ifd, TAG.height);
    if (width === level0.width && height === level0.height) starts.push(i);
  }
  if (starts.length > MAX_PLANES) throw invalid(`a slide of ${starts.length} planes`);
  const planes: SlideImage[][] = [];
  for (const [p, start] of starts.entries()) {
    const page = chain[start] as Ifd;
    const top = p === 0 ? level0 : await imageOf(tiff, page);
    const subs = await tiff.subIfds(page);
    const candidates = subs.length > 0 ? subs : chain.slice(start + 1, starts[p + 1]);
    let levels: SlideImage[] = [top];
    for (const ifd of candidates) {
      const image = await imageOf(tiff, ifd).catch(() => undefined);
      if (!image || (subs.length === 0 && !image.tiled)) continue;
      if (
        aperio(description) &&
        /label|macro/i.test((await tiff.text(ifd, TAG.description)) ?? "")
      ) {
        continue;
      }
      if (image.width >= top.width || !sameShape(top, image)) continue;
      levels.push(image);
    }
    levels = levels
      .sort((a, b) => b.width - a.width)
      .filter((image, i, all) => i === 0 || image.width < (all[i - 1] as SlideImage).width);
    planes.push(levels);
  }
  const levels = planes[0] as SlideImage[];
  const sizes = (plane: readonly SlideImage[]) =>
    plane.map(({ width, height }) => `${width}x${height}`).join(" ");
  for (const plane of planes) {
    if (sizes(plane) !== sizes(levels)) throw new UnsupportedSlide("planes of different pyramids");
    for (const image of plane) {
      checkDecodable(image);
      await checkSamples(tiff, image);
    }
  }
  const scale = await scaleOf(tiff, first, description);
  const structure: SlideAssetStructure = {
    width: level0.width,
    height: level0.height,
    levels: levels.map(({ width, height, tileWidth, tileHeight }) => ({
      width,
      height,
      tileWidth,
      tileHeight,
    })) as SlideAssetStructure["levels"],
    ...scale,
    container: aperio(description) ? "svs" : ome(description) ? "ome-tiff" : "tiff",
    ...(planes.length > 1 ? { planes: planes.length } : {}),
  };
  return { tiff, levels, planes, structure };
}

/** Whether `image` is `level0` scaled down: the same aspect, within a pixel of rounding. */
function sameShape(level0: SlideImage, image: SlideImage): boolean {
  const down = level0.width / image.width;
  return Math.abs(level0.height / down - image.height) <= Math.max(2, image.height * 0.01);
}

async function imageOf(tiff: Tiff, ifd: Ifd): Promise<SlideImage> {
  const number = (tag: number, fallback?: number) => tiff.number(ifd, tag, fallback);
  const width = await number(TAG.width);
  const height = await number(TAG.height);
  if (!width || !height) throw invalid("an image without a size");
  const tiled = ifd.entries.some(({ tag }) => tag === TAG.tileOffsets);
  const tileWidth = tiled ? await number(TAG.tileWidth) : width;
  const tileHeight = tiled
    ? await number(TAG.tileHeight)
    : Math.min(height, (await number(TAG.rowsPerStrip, height)) ?? height);
  if (!tileWidth || !tileHeight) throw invalid("an image without a tile size");
  const tiles = Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight);
  if (tiles > MAX_TILES) throw invalid(`an image of ${tiles} tiles`);
  const compression = (await number(TAG.compression, 1)) ?? 1;
  const codec = COMPRESSIONS[compression];
  if (codec === undefined) {
    const name = NAMED[compression] ?? `compression ${compression}`;
    throw new UnsupportedSlide(`tiles in ${name}`);
  }
  return {
    ifd,
    width,
    height,
    tileWidth,
    tileHeight,
    tiled,
    codec,
    samples: (await number(TAG.samplesPerPixel, 1)) ?? 1,
    photometric: (await number(TAG.photometric, 1)) ?? 1,
    predictor: (await number(TAG.predictor, 1)) === 2,
  };
}

/** Refuses levels a viewer cannot show: 8 bits per sample, chunky, grey, RGB(A) or JPEG YCbCr. */
function checkDecodable(image: SlideImage): void {
  const { samples, photometric, codec } = image;
  if (![1, 3, 4].includes(samples)) throw new UnsupportedSlide(`${samples} samples per pixel`);
  const known = photometric === 1 || photometric === 2 || (photometric === 6 && codec === "jpeg");
  if (!known) throw new UnsupportedSlide(`photometric interpretation ${photometric}`);
}

/** Bits per sample and planar configuration, which `imageOf` leaves to this check. */
export async function checkSamples(tiff: Tiff, image: SlideImage): Promise<void> {
  const entry = image.ifd.entries.find(({ tag }) => tag === TAG.bitsPerSample);
  const bits = entry ? await tiff.numbers(entry, 16) : [1];
  if (bits.some((b) => b !== 8)) throw new UnsupportedSlide(`${bits.join("/")} bits per sample`);
  if ((await tiff.number(image.ifd, TAG.planar, 1)) !== 1) {
    throw new UnsupportedSlide("samples stored in separate planes");
  }
}

/** Micrometres per pixel and the objective's magnification, as the scanner recorded them. */
async function scaleOf(
  tiff: Tiff,
  first: Ifd,
  description: string | undefined,
): Promise<{ mpp?: number; magnification?: number }> {
  const out: { mpp?: number; magnification?: number } = {};
  const positive = (value: number | undefined) =>
    value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
  if (aperio(description)) {
    const field = (name: string) => {
      const match = new RegExp(`\\|\\s*${name}\\s*=\\s*([0-9.eE+-]+)`).exec(description ?? "");
      return positive(match ? Number(match[1]) : undefined);
    };
    const mpp = field("MPP");
    const magnification = field("AppMag");
    if (mpp) out.mpp = mpp;
    if (magnification) out.magnification = magnification;
    return out;
  }
  if (ome(description)) {
    const pixels = /<(?:\w+:)?Pixels\b[^>]*>/.exec(description ?? "")?.[0] ?? "";
    const attribute = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(pixels)?.[1];
    const size = positive(Number(attribute("PhysicalSizeX")));
    const unit = attribute("PhysicalSizeXUnit") ?? "µm";
    const micrometres: Readonly<Record<string, number>> = { µm: 1, μm: 1, nm: 1e-3, mm: 1e3 };
    const factor = micrometres[unit];
    if (size && factor) out.mpp = size * factor;
    const objective = /<(?:\w+:)?Objective\b[^>]*\bNominalMagnification="([^"]*)"/.exec(
      description ?? "",
    );
    const magnification = positive(objective ? Number(objective[1]) : undefined);
    if (magnification) out.magnification = magnification;
    return out;
  }
  // A plain TIFF's resolution counts only in centimetres: inches are mostly a screen's 72 dpi.
  const unit = await tiff.number(first, TAG.resolutionUnit, 2);
  const resolution = positive(await tiff.number(first, TAG.xResolution));
  if (unit === 3 && resolution) out.mpp = 10_000 / resolution;
  return out;
}

/** Where a level's tiles (or strips) lie: offsets and byte counts, row by row. */
export interface TileIndex {
  readonly offsets: readonly number[];
  readonly counts: readonly number[];
  readonly columns: number;
  readonly rows: number;
  /** The JPEG tables the level's tiles share (TIFF JPEGTables), if any. */
  readonly tables?: Uint8Array;
}

export async function tileIndex(tiff: Tiff, image: SlideImage): Promise<TileIndex> {
  const { ifd, tiled } = image;
  const find = (tag: number) => ifd.entries.find((entry) => entry.tag === tag);
  const offsetsEntry = find(tiled ? TAG.tileOffsets : TAG.stripOffsets);
  const countsEntry = find(tiled ? TAG.tileByteCounts : TAG.stripByteCounts);
  if (!offsetsEntry || !countsEntry) throw invalid("an image without its tiles' places");
  const columns = Math.ceil(image.width / image.tileWidth);
  const rows = Math.ceil(image.height / image.tileHeight);
  const offsets = await tiff.numbers(offsetsEntry);
  const counts = await tiff.numbers(countsEntry);
  if (offsets.length < columns * rows || counts.length < columns * rows) {
    throw invalid("an image with fewer tiles than its size needs");
  }
  for (let i = 0; i < columns * rows; i++) {
    if ((offsets[i] ?? 0) + (counts[i] ?? 0) > tiff.reader.size) {
      throw invalid("a tile past the end of the file");
    }
  }
  const tablesEntry = image.codec === "jpeg" ? find(TAG.jpegTables) : undefined;
  const tables = tablesEntry
    ? (await tiff.reader.get(tablesEntry.value, tablesEntry.length)).slice()
    : undefined;
  return { offsets, counts, columns, rows, ...(tables && { tables }) };
}

/**
 * A tile's bytes as its decoder takes them. A JPEG tile becomes a whole JPEG stream: the shared
 * tables spliced in after its start marker, and, for tiles stored as RGB rather than YCbCr
 * (Aperio's photometric RGB), an Adobe marker saying so, which decoders otherwise would not know.
 */
export function tileStream(image: SlideImage, index: TileIndex, data: Uint8Array): Uint8Array {
  if (image.codec !== "jpeg") return data;
  let body = data;
  if (index.tables && index.tables.length > 4) {
    // Tables: SOI … EOI; the tile: SOI … EOI. Keep the tables' segments, then the tile's.
    const tables = index.tables.subarray(0, endsWithEoi(index.tables) ? -2 : undefined);
    const tile = isSoi(data, 0) ? data.subarray(2) : data;
    body = concat(tables, tile);
  }
  if (image.photometric === 2) body = adobeRgb(body);
  return body;
}

/**
 * A JPEG stream of RGB components (not YCbCr) with an Adobe marker saying so, which decoders
 * otherwise would not know: added after its start marker unless it has one.
 */
export function adobeRgb(body: Uint8Array): Uint8Array {
  if (hasAdobe(body)) return body;
  // APP14 "Adobe", version 100, flags 0, 0, transform 0 (RGB, not YCbCr).
  const adobe = Uint8Array.of(
    0xff,
    0xee,
    0x00,
    0x0e,
    0x41,
    0x64,
    0x6f,
    0x62,
    0x65,
    0x00,
    0x64,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  );
  return concat(body.subarray(0, 2), adobe, body.subarray(2));
}

const isSoi = (bytes: Uint8Array, at: number) => bytes[at] === 0xff && bytes[at + 1] === 0xd8;
const endsWithEoi = (bytes: Uint8Array) =>
  bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;

/** Whether a JPEG stream has an Adobe APP14 segment before its first scan. */
function hasAdobe(bytes: Uint8Array): boolean {
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xda || marker === 0xd9) return false;
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    if (marker === 0xee && String.fromCharCode(...bytes.subarray(at + 4, at + 9)) === "Adobe") {
      return true;
    }
    at += 2 + length;
  }
  return false;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
