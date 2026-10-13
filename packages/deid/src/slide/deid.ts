// De-identification of whole-slide images (WP-88): nothing that moves, as for videos (WP-87).
// Only the pyramid's levels stay reachable, each keeping the fields that lay out its pixels; the
// label, macro and thumbnail pictures (the glass slide's label shows a patient's name or barcode),
// descriptions, dates, scanner and software names, EXIF, GPS, XMP and private fields are unlinked
// and their bytes zeroed. Tile bytes are never moved, so every offset stays valid.
import type { SlideAssetStructure } from "@yggdrasil/specs";
import type { FieldChange } from "../file.ts";
import { bufferSource } from "../video/source.ts";
import { readSlide, type SlideImage, tileIndex } from "./slide.ts";
import { type Ifd, invalid, TAG, type Tiff, type TiffEntry } from "./tiff.ts";

export interface SlideDeid {
  /** A new file; the input is not changed. */
  readonly bytes: Uint8Array;
  readonly changes: FieldChange[];
  readonly slide: SlideAssetStructure;
}

/** Fields a level keeps: its pixels' layout and scale, nothing written by a person or a scanner. */
const KEPT = new Set<number>([
  TAG.newSubfileType,
  TAG.width,
  TAG.height,
  TAG.bitsPerSample,
  TAG.compression,
  TAG.photometric,
  TAG.stripOffsets,
  274, // Orientation
  TAG.samplesPerPixel,
  TAG.rowsPerStrip,
  TAG.stripByteCounts,
  TAG.xResolution,
  TAG.yResolution,
  TAG.planar,
  TAG.resolutionUnit,
  TAG.predictor,
  TAG.tileWidth,
  TAG.tileHeight,
  TAG.tileOffsets,
  TAG.tileByteCounts,
  338, // ExtraSamples
  TAG.sampleFormat,
  TAG.jpegTables,
  529, // YCbCrCoefficients
  530, // YCbCrSubSampling
  531, // YCbCrPositioning
  532, // ReferenceBlackWhite
]);

/** Names of the fields removed, for the review. */
const NAMES: Readonly<Record<number, string>> = {
  [TAG.description]: "ImageDescription",
  269: "DocumentName",
  271: "Make",
  272: "Model",
  285: "PageName",
  305: "Software",
  306: "DateTime",
  315: "Artist",
  316: "HostComputer",
  700: "XMP",
  33432: "Copyright",
  33723: "IPTC",
  34377: "Photoshop",
  34675: "ICCProfile",
  [TAG.exifIfd]: "EXIF",
  [TAG.gpsIfd]: "GPS",
  [TAG.interopIfd]: "Interoperability",
  [TAG.subIfds]: "SubIFDs",
};

/** Fields pointing to directories of their own (EXIF, GPS, Interoperability). */
const POINTERS = new Set<number>([TAG.exifIfd, TAG.gpsIfd, TAG.interopIfd]);

/** Sorted, merged byte ranges `[start, end)`, which zeroing leaves alone. */
class Ranges {
  private list: [number, number][] = [];

  add(start: number, end: number): void {
    if (end > start) this.list.push([start, end]);
  }

  finish(): void {
    this.list.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const range of this.list) {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push([...range]);
    }
    this.list = merged;
  }

  /** The parts of `[start, end)` outside every range. */
  outside(start: number, end: number): [number, number][] {
    const out: [number, number][] = [];
    let lo = 0;
    let hi = this.list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.list[mid] as [number, number])[1] <= start) lo = mid + 1;
      else hi = mid;
    }
    let at = start;
    for (let i = lo; i < this.list.length && at < end; i++) {
      const [s, e] = this.list[i] as [number, number];
      if (s >= end) break;
      if (s > at) out.push([at, s]);
      at = Math.max(at, e);
    }
    if (at < end) out.push([at, end]);
    return out;
  }
}

/** De-identifies a slide's TIFF file: see the module comment. Refuses forms `readSlide` does. */
export async function deidentifySlide(input: Uint8Array): Promise<SlideDeid> {
  const out = input.slice();
  const slide = await readSlide(bufferSource(out));
  const { tiff, levels } = slide;
  // Every plane's levels stay (a stack's planes, WP-88).
  const images = slide.planes.flat();
  const changes: FieldChange[] = [];
  const change = (field: string, action: FieldChange["action"] = "X") =>
    changes.push({ field, action });

  const chain = await tiff.chain();
  const first = chain[0] as Ifd;
  const keptAt = new Set(images.map(({ ifd }) => ifd.at));
  const chainAt = new Set(chain.map(({ at }) => at));

  // Every directory of the file: the chain, the SubIFDs of each, and EXIF, GPS and the like.
  const all = new Map<number, Ifd>();
  const pending = [...chain];
  while (pending.length > 0) {
    const ifd = pending.pop() as Ifd;
    if (all.has(ifd.at)) continue;
    all.set(ifd.at, ifd);
    for (const entry of ifd.entries) {
      if (entry.tag !== TAG.subIfds && !POINTERS.has(entry.tag)) continue;
      const offsets = await tiff.numbers(entry, 1024).catch(() => []);
      for (const at of offsets) {
        if (at === 0 || all.has(at)) continue;
        const found = await tiff.ifd(at).catch(() => undefined);
        if (found) pending.push(found);
      }
    }
  }

  // What the kept levels still use, which zeroing must not touch.
  const used = new Ranges();
  used.add(0, tiff.big ? 16 : 8);
  const keptEntries = (ifd: Ifd) =>
    ifd.entries.filter(
      ({ tag, length }) =>
        length > 0 &&
        // A plane's SubIFDs (OME-TIFF levels) stay linked from its page in the chain.
        (KEPT.has(tag) || (tag === TAG.subIfds && chainAt.has(ifd.at))),
    );
  for (const level of images) {
    used.add(level.ifd.at, level.ifd.at + level.ifd.size);
    for (const entry of keptEntries(level.ifd)) {
      if (!entry.inline) used.add(entry.value, entry.value + entry.length);
    }
    const index = await tileIndex(tiff, level);
    for (let i = 0; i < index.offsets.length; i++) {
      const at = index.offsets[i] ?? 0;
      used.add(at, at + (index.counts[i] ?? 0));
    }
  }
  used.finish();
  const zero = (start: number, end: number) => {
    for (const [s, e] of used.outside(start, end)) out.fill(0, s, e);
  };

  // Pictures that are not levels: unlinked, their directory, fields and pixels zeroed.
  for (const ifd of all.values()) {
    if (keptAt.has(ifd.at)) continue;
    const kind = await pictureKind(tiff, ifd, levels);
    if (kind) change(kind);
    for (const entry of ifd.entries) {
      if (!entry.inline) zero(entry.value, entry.value + entry.length);
    }
    for (const [offsetsTag, countsTag] of [
      [TAG.stripOffsets, TAG.stripByteCounts],
      [TAG.tileOffsets, TAG.tileByteCounts],
    ] as const) {
      const offsets = ifd.entries.find(({ tag }) => tag === offsetsTag);
      const counts = ifd.entries.find(({ tag }) => tag === countsTag);
      if (!offsets || !counts) continue;
      const starts = await tiff.numbers(offsets).catch(() => []);
      const lengths = await tiff.numbers(counts).catch(() => []);
      starts.forEach((at, i) => {
        zero(at, Math.min(out.length, at + (lengths[i] ?? 0)));
      });
    }
    zero(ifd.at, ifd.at + ifd.size);
  }

  // Levels keep their layout fields only; the rest go, their values zeroed.
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const entrySize = tiff.big ? 20 : 12;
  const countSize = tiff.big ? 8 : 2;
  const keptChain = chain.filter(({ at }) => keptAt.has(at));
  for (const level of images) {
    const { ifd } = level;
    const keep = keptEntries(ifd);
    for (const entry of ifd.entries) {
      if (keep.includes(entry)) continue;
      change(NAMES[entry.tag] ?? `TIFF field ${entry.tag}`);
      if (!entry.inline) zero(entry.value, entry.value + entry.length);
    }
    if (keep.length === 0) throw invalid("a level without its layout fields");
    const original = out.slice(ifd.at, ifd.at + ifd.size);
    const rows = keep.map((entry) => {
      const i = ifd.entries.indexOf(entry);
      return original.subarray(countSize + i * entrySize, countSize + (i + 1) * entrySize);
    });
    out.fill(0, ifd.at, ifd.at + ifd.size);
    if (tiff.big) writeU64(dv, ifd.at, keep.length, tiff.little);
    else dv.setUint16(ifd.at, keep.length, tiff.little);
    rows.forEach((row, i) => {
      out.set(row, ifd.at + countSize + i * entrySize);
    });
    const position = keptChain.findIndex(({ at }) => at === ifd.at);
    const next = position >= 0 ? (keptChain[position + 1]?.at ?? 0) : 0;
    const nextAt = ifd.at + countSize + keep.length * entrySize;
    if (tiff.big) writeU64(dv, nextAt, next, tiff.little);
    else dv.setUint32(nextAt, next, tiff.little);
    cleanTables(ifd, out, change);
  }

  // The header names the first level, which is the first directory.
  if (first.at !== levels[0]?.ifd.at) throw invalid("a slide whose first image is not level 0");
  // Check that the result reads back as the same pyramid.
  const check = await readSlide(bufferSource(out));
  const shape = ({ structure }: typeof slide) =>
    JSON.stringify([structure.levels, structure.planes]);
  if (shape(check) !== shape(slide)) {
    throw invalid("a slide whose levels change when its other pictures are removed");
  }
  return { bytes: out, changes, slide: slide.structure };
}

/** What a picture that is not a level is, for the review; undefined for non-image directories. */
async function pictureKind(
  tiff: Tiff,
  ifd: Ifd,
  levels: readonly SlideImage[],
): Promise<string | undefined> {
  if (!ifd.entries.some(({ tag }) => tag === TAG.width)) return undefined;
  const description = ((await tiff.text(ifd, TAG.description)) ?? "").toLowerCase();
  if (description.includes("label")) return "label image";
  if (description.includes("macro")) return "macro image";
  const width = (await tiff.number(ifd, TAG.width)) ?? 0;
  const height = (await tiff.number(ifd, TAG.height)) ?? 0;
  const tiled = ifd.entries.some(({ tag }) => tag === TAG.tileOffsets);
  const level0 = levels[0];
  const shaped =
    level0 && width > 0 && Math.abs((level0.height * width) / level0.width - height) <= 2;
  if (!tiled && shaped && width < (level0?.width ?? 0)) return "thumbnail image";
  return "associated image";
}

/**
 * Comments and application segments of a level's shared JPEG tables (an encoder's name, a date)
 * are zeroed in place; Adobe's segment, which says how colours are stored, stays.
 */
function cleanTables(
  ifd: Ifd,
  out: Uint8Array,
  change: (field: string, action?: FieldChange["action"]) => void,
): void {
  const entry: TiffEntry | undefined = ifd.entries.find(({ tag }) => tag === TAG.jpegTables);
  if (!entry || entry.inline) return;
  const start = entry.value;
  const end = entry.value + entry.length;
  let at = start + 2;
  while (at + 4 <= end && out[at] === 0xff) {
    const marker = out[at + 1] ?? 0;
    if (marker === 0xd9 || marker === 0xda) break;
    const length = ((out[at + 2] ?? 0) << 8) | (out[at + 3] ?? 0);
    if (length < 2 || at + 2 + length > end) break;
    const app = marker >= 0xe0 && marker <= 0xef;
    const adobe =
      marker === 0xee && String.fromCharCode(...out.subarray(at + 4, at + 9)) === "Adobe";
    if ((marker === 0xfe || app) && !adobe && out.subarray(at + 4, at + 2 + length).some(Boolean)) {
      out.fill(0, at + 4, at + 2 + length);
      change(marker === 0xfe ? "JPEG comment" : "JPEG application segment", "Z");
    }
    at += 2 + length;
  }
}

function writeU64(dv: DataView, at: number, value: number, little: boolean): void {
  const high = Math.floor(value / 2 ** 32);
  const low = value >>> 0;
  if (little) {
    dv.setUint32(at, low, true);
    dv.setUint32(at + 4, high, true);
  } else {
    dv.setUint32(at, high, false);
    dv.setUint32(at + 4, low, false);
  }
}
