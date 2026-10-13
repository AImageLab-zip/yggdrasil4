/**
 * Where a slide viewer's tiles come from (WP-88): a tiled TIFF (one asset: its pyramid, and its
 * planes for a stack) or a DICOM whole-slide image (a series of instances, each a level, read
 * from each instance by range). A tile comes back as its decoder takes it: a JPEG for the
 * browser's `ImageDecoder`, a codestream for the DICOM image loader's codecs (JPEG 2000, HTJ2K),
 * or 8-bit samples; `null` where a sparse level has no tile.
 */
import {
  type DicomSlideLevel,
  DicomTileMap,
  dicomFrame,
  dicomFrameIndex,
  type FrameIndex,
  readDicomSlide,
  readSlide,
  type TileIndex,
  tileIndex,
  tileStream,
} from "@yggdrasil/deid/slide";
import type { ViewerAsset } from "@yggdrasil/plugin-api";
import type { SlideAssetStructure } from "@yggdrasil/specs";
import { lzwDecode, type TileRef, undoPredictor } from "./slide.ts";

export type EncodedTile =
  | { readonly kind: "jpeg"; readonly bytes: Uint8Array }
  | {
      readonly kind: "codec";
      readonly bytes: Uint8Array;
      readonly transferSyntax: string;
      readonly samples: number;
      readonly photometric: string;
      readonly columns: number;
      readonly rows: number;
    }
  | {
      readonly kind: "raw";
      readonly data: Uint8Array;
      readonly columns: number;
      readonly rows: number;
      readonly samples: number;
    };

export interface SlideSource {
  /** The pyramid (and planes) the view shows: level-0 pixels are what `slide` selectors name. */
  readonly structure: SlideAssetStructure;
  /** The asset `slide` selectors lie on: the slide's file, or a DICOM slide's largest level. */
  readonly assetId: string;
  /** What shows where a sparse level has no tile: white for a stained slide, black for grey. */
  readonly background: string;
  tile(plane: number, tile: TileRef): Promise<EncodedTile | null>;
}

export type Read = (assetId: string, start?: number, end?: number) => Promise<Uint8Array>;

/** The view's source for a series' assets, or undefined when they hold no slide. */
export async function slideSource(
  assets: readonly ViewerAsset[],
  read: Read,
): Promise<SlideSource | undefined> {
  const slides = assets.filter((asset) => asset.meta.slide && asset.size !== undefined);
  if (slides.length === 0) return undefined;
  if (slides.every((asset) => asset.meta.slide?.container === "dicom")) {
    return dicomSource(slides, read);
  }
  const [asset] = slides;
  return slides.length === 1 && asset ? tiffSource(asset, read) : undefined;
}

async function tiffSource(asset: ViewerAsset, read: Read): Promise<SlideSource> {
  const ranged = (start: number, end: number) => read(asset.id, start, end);
  const slide = await readSlide({ size: asset.size ?? 0, read: ranged });
  const indexes = new Map<string, Promise<TileIndex>>();
  const structure = asset.meta.slide ?? slide.structure;
  return {
    structure,
    assetId: asset.id,
    background: slide.levels[0]?.samples === 1 ? "#000" : "#fff",
    async tile(plane, tile) {
      const image = slide.planes[plane]?.[tile.level];
      if (!image) throw new Error(`no level ${tile.level} of plane ${plane}`);
      const key = `${plane}/${tile.level}`;
      let pending = indexes.get(key);
      if (!pending) {
        pending = tileIndex(slide.tiff, image);
        indexes.set(key, pending);
      }
      const index = await pending;
      const at = tile.row * index.columns + tile.column;
      const offset = index.offsets[at] ?? 0;
      const data = await ranged(offset, offset + (index.counts[at] ?? 0));
      if (image.codec === "jpeg") return { kind: "jpeg", bytes: tileStream(image, index, data) };
      const columns = image.tileWidth;
      // Strips and edge tiles: the rows the data holds.
      const rows = image.tiled ? image.tileHeight : tile.rows;
      const expected = columns * rows * image.samples;
      let raw: Uint8Array;
      if (image.codec === "raw") raw = data;
      else if (image.codec === "lzw") raw = lzwDecode(data, expected);
      else raw = await inflate(data, expected);
      if (raw.length < expected) throw new Error("a short tile");
      if (image.predictor) undoPredictor(raw, columns, rows, image.samples);
      return { kind: "raw", data: raw, columns, rows, samples: image.samples };
    },
  };
}

/** Whether `small` is `big` scaled down: the same aspect, within a pixel of rounding. */
const sameShape = (big: DicomSlideLevel, small: DicomSlideLevel) =>
  Math.abs(big.height / (big.width / small.width) - small.height) <=
  Math.max(2, small.height * 0.01);

async function dicomSource(assets: readonly ViewerAsset[], read: Read): Promise<SlideSource> {
  const instances = await Promise.all(
    assets.map(async (asset) => {
      const source = {
        size: asset.size ?? 0,
        read: (start: number, end: number) => read(asset.id, start, end),
      };
      return { asset, source, level: await readDicomSlide(source) };
    }),
  );
  // Levels by size, the largest first; a level's parts are the instances of one concatenation
  // (else the first instance of that size). Levels not of level 0's shape are left out.
  const bySize = new Map<string, typeof instances>();
  for (const instance of instances) {
    if (instance.level.flavor !== "VOLUME" && instance.level.flavor !== "OTHER") continue;
    const key = `${instance.level.width}x${instance.level.height}`;
    bySize.set(key, [...(bySize.get(key) ?? []), instance]);
  }
  let levels = [...bySize.values()]
    .map((group) => {
      const [first] = group as [(typeof group)[number]];
      const uid = first.level.concatenation?.uid;
      return uid ? group.filter(({ level }) => level.concatenation?.uid === uid) : [first];
    })
    .sort((a, b) => (b[0]?.level.width ?? 0) - (a[0]?.level.width ?? 0));
  const top = levels[0]?.[0];
  if (!top) throw new Error("no level of the slide");
  levels = levels.filter((parts) => parts[0] && sameShape(top.level, parts[0].level));
  const maps = levels.map((parts) => new DicomTileMap(parts.map(({ level }) => level)));
  const indexes = new Map<string, Promise<FrameIndex | undefined>>();
  const structure: SlideAssetStructure = {
    width: top.level.width,
    height: top.level.height,
    levels: levels.map((parts) => {
      const { width, height, tileWidth, tileHeight } = (parts[0] as (typeof parts)[number]).level;
      return { width, height, tileWidth, tileHeight };
    }) as SlideAssetStructure["levels"],
    ...(top.level.mpp ? { mpp: top.level.mpp } : {}),
    ...(top.level.magnification ? { magnification: top.level.magnification } : {}),
    container: "dicom",
  };
  return {
    structure,
    assetId: top.asset.id,
    background: top.level.samples === 1 ? "#000" : "#fff",
    async tile(_plane, tile) {
      const found = maps[tile.level]?.frameOf(tile.column, tile.row);
      if (!found) return null;
      const part = levels[tile.level]?.[found[0]];
      if (!part) return null;
      const { asset, source, level } = part;
      let index = indexes.get(asset.id);
      if (!index) {
        index = dicomFrameIndex(source, level);
        indexes.set(asset.id, index);
      }
      const bytes = await dicomFrame(source, level, await index, found[1]);
      const { tileWidth: columns, tileHeight: rows, samples } = level;
      switch (level.codec) {
        case "jpeg":
          return { kind: "jpeg", bytes };
        case "raw":
          return { kind: "raw", data: bytes, columns, rows, samples };
        default:
          return {
            kind: "codec",
            bytes,
            transferSyntax: level.transferSyntax,
            samples,
            photometric: level.photometric,
            columns,
            rows,
          };
      }
    },
  };
}

/** Inflates a zlib (TIFF Deflate) stream, stopping a little past the bytes a tile holds. */
async function inflate(data: Uint8Array, expected: number): Promise<Uint8Array> {
  // A stream of the bytes themselves: plaintext never becomes a Blob (§4.7).
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(data.slice());
      controller.close();
    },
  }).pipeThrough(new DecompressionStream("deflate"));
  const reader = stream.getReader();
  const out = new Uint8Array(expected);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    const room = Math.min(value.length, expected - length);
    out.set(value.subarray(0, room), length);
    length += room;
    if (length >= expected) {
      await reader.cancel();
      break;
    }
  }
  return out.subarray(0, length);
}
