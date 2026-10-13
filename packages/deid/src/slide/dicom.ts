// DICOM whole-slide images (WP-88): an instance of a VL Whole Slide Microscopy series (Modality
// SM) is one level of its series' pyramid, its frames the level's tiles. This module reads what a
// viewer needs from an instance, by range and without a DICOM library: the header up to the pixel
// data (sizes, tile layout, scale, transfer syntax, sparse tiles' positions), then where each frame
// lies (the Basic or Extended Offset Table, else the fragments' item headers), and a frame's bytes
// as its decoder takes them.
import type { SlideAssetStructure } from "@yggdrasil/specs";
import { DeidError } from "../errors.ts";
import { type ByteSource, Reader } from "../video/source.ts";
import { adobeRgb } from "./slide.ts";
import { MAX_TILES, UnsupportedSlide } from "./tiff.ts";

const invalid = (message: string) =>
  new DeidError("format", `Not a readable DICOM slide: ${message}`);

/** How a level's frames are compressed, by its decoder: the browser's JPEG, or the DICOM codecs'. */
export type DicomTileCodec = "raw" | "jpeg" | "jpeg2000" | "htj2k";

const IMPLICIT_LITTLE = "1.2.840.10008.1.2";
const EXPLICIT_LITTLE = "1.2.840.10008.1.2.1";
/** Transfer syntaxes whose frames viewers decode, and how. */
export const DICOM_SLIDE_SYNTAXES: Readonly<Record<string, DicomTileCodec>> = {
  [IMPLICIT_LITTLE]: "raw",
  [EXPLICIT_LITTLE]: "raw",
  "1.2.840.10008.1.2.4.50": "jpeg", // JPEG Baseline (Process 1)
  "1.2.840.10008.1.2.4.90": "jpeg2000", // JPEG 2000 (lossless only)
  "1.2.840.10008.1.2.4.91": "jpeg2000", // JPEG 2000
  "1.2.840.10008.1.2.4.201": "htj2k", // High-Throughput JPEG 2000 (lossless only)
  "1.2.840.10008.1.2.4.202": "htj2k", // HTJ2K with RPCL options (lossless only)
  "1.2.840.10008.1.2.4.203": "htj2k", // HTJ2K
};

/** What Image Type's third value says an instance is (PS3.3 C.8.12.4.1.1). */
export type SlideFlavor = "VOLUME" | "LABEL" | "OVERVIEW" | "THUMBNAIL" | "OTHER";

/** One instance of a DICOM whole-slide image: one level (or a part of one, a concatenation). */
export interface DicomSlideLevel {
  /** Total Pixel Matrix Columns and Rows: the level's size. */
  readonly width: number;
  readonly height: number;
  /** Columns and Rows: a tile's (a frame's) size. */
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly frames: number;
  readonly samples: 1 | 3;
  readonly photometric: string;
  readonly transferSyntax: string;
  readonly codec: DicomTileCodec;
  readonly flavor: SlideFlavor;
  /** Micrometres per pixel along the rows (square pixels), from Pixel Spacing. */
  readonly mpp?: number;
  /** Objective Lens Power of the first optical path. */
  readonly magnification?: number;
  /** A concatenation's UID and this part's first frame in it (Concatenation Frame Offset Number). */
  readonly concatenation?: { readonly uid: string; readonly offset: number };
  /**
   * TILED_SPARSE (or positions given per frame): each frame's tile, column then row, two values a
   * frame; absent for TILED_FULL, whose frames are the tiles row by row.
   */
  readonly positions?: Int32Array;
  /** Where the pixel data's value starts, and whether it is encapsulated (fragments). */
  readonly pixelData?: { readonly at: number; readonly encapsulated: boolean };
  /** The Extended Offset Table's offsets, when the instance has one. */
  readonly extendedOffsets?: readonly number[];
}

/** The level as `SlideAssetStructure` (since contracts 1.14.0): a slide of one level. */
export function dicomSlideStructure(level: DicomSlideLevel): SlideAssetStructure {
  const { width, height, tileWidth, tileHeight, mpp, magnification } = level;
  return {
    width,
    height,
    levels: [{ width, height, tileWidth, tileHeight }],
    ...(mpp ? { mpp } : {}),
    ...(magnification ? { magnification } : {}),
    container: "dicom",
  };
}

// --- Elements --------------------------------------------------------------------------------

const UNDEFINED = 0xffffffff;
const ITEM = 0xfffee000;
const ITEM_END = 0xfffee00d;
const SEQUENCE_END = 0xfffee0dd;
const PIXEL_DATA = 0x7fe00010;
const MAX_DEPTH = 16;

const LONG_VRS = new Set("OB OD OF OL OV OW SQ SV UC UN UR UT UV".split(" "));

/** Tags read, and the VR their values are read as in implicit VR data sets. */
const TAGS = {
  imageType: [0x00080008, "CS"],
  modality: [0x00080060, "CS"],
  frames: [0x00280008, "IS"],
  rows: [0x00280010, "US"],
  columns: [0x00280011, "US"],
  samples: [0x00280002, "US"],
  photometric: [0x00280004, "CS"],
  planar: [0x00280006, "US"],
  bitsAllocated: [0x00280100, "US"],
  pixelSpacing: [0x00280030, "DS"],
  totalColumns: [0x00480006, "UL"],
  totalRows: [0x00480007, "UL"],
  imagedWidth: [0x00480001, "FL"],
  focalPlanes: [0x00480303, "UL"],
  opticalPaths: [0x00480302, "UL"],
  dimensionOrganization: [0x00209311, "CS"],
  concatenationUid: [0x00209161, "UI"],
  concatenationOffset: [0x00209228, "UL"],
  columnPosition: [0x0048021e, "SL"],
  rowPosition: [0x0048021f, "SL"],
  objectivePower: [0x00480112, "DS"],
  extendedOffsets: [0x7fe00001, "OV"],
} as const satisfies Record<string, readonly [number, string]>;

const SEQUENCES = {
  shared: 0x52009229,
  perFrame: 0x52009230,
  pixelMeasures: 0x00289110,
  planePosition: 0x0048021a,
  opticalPath: 0x00480105,
} as const;

/** Sequences walked into, by the sequence they lie in (`0` the top level). */
const WALKED: ReadonlyMap<number, ReadonlySet<number>> = new Map([
  [0, new Set<number>([SEQUENCES.shared, SEQUENCES.perFrame, SEQUENCES.opticalPath])],
  [SEQUENCES.shared, new Set<number>([SEQUENCES.pixelMeasures])],
  [SEQUENCES.perFrame, new Set<number>([SEQUENCES.planePosition, SEQUENCES.pixelMeasures])],
]);
const VR_OF = new Map<number, string>([
  ...Object.values(TAGS).map(([tag, vr]) => [tag, vr] as const),
  ...Object.values(SEQUENCES).map((tag) => [tag, "SQ"] as const),
]);
const WANTED = new Set<number>(Object.values(TAGS).map(([tag]) => tag));

interface Value {
  readonly vr: string;
  readonly bytes: Uint8Array;
}

/** One data set's values that were read: elements by tag, sequences as their items. */
interface Dataset {
  readonly values: Map<number, Value>;
  readonly items: Map<number, Dataset[]>;
}

const emptyDataset = (): Dataset => ({ values: new Map(), items: new Map() });

class Walker {
  /** Where the pixel data's value starts, once reached. */
  pixelData: { at: number; length: number } | undefined;

  constructor(
    private readonly reader: Reader,
    private readonly explicit: boolean,
  ) {}

  private async header(
    at: number,
  ): Promise<{ tag: number; vr: string; length: number; value: number }> {
    const head = await this.reader.get(at, 8);
    const dv = new DataView(head.buffer, head.byteOffset, 8);
    const tag = ((dv.getUint16(0, true) << 16) | dv.getUint16(2, true)) >>> 0;
    if (tag >>> 16 === 0xfffe) return { tag, vr: "", length: dv.getUint32(4, true), value: at + 8 };
    if (!this.explicit) {
      return { tag, vr: VR_OF.get(tag) ?? "UN", length: dv.getUint32(4, true), value: at + 8 };
    }
    const vr = String.fromCharCode(head[4] ?? 0, head[5] ?? 0);
    if (!/^[A-Z]{2}$/.test(vr)) throw invalid(`an element of VR ${JSON.stringify(vr)}`);
    if (LONG_VRS.has(vr)) {
      const long = await this.reader.get(at + 8, 4);
      const length = new DataView(long.buffer, long.byteOffset, 4).getUint32(0, true);
      return { tag, vr, length, value: at + 12 };
    }
    return { tag, vr, length: dv.getUint16(6, true), value: at + 8 };
  }

  /**
   * Walks the elements from `at` to `end` (or an item's delimiter), keeping the wanted values in
   * `into`; stops at the top level's pixel data. Returns where it stopped.
   */
  async walk(
    at: number,
    end: number,
    into: Dataset,
    within: number,
    depth: number,
  ): Promise<number> {
    if (depth > MAX_DEPTH) throw invalid("sequences nested too deeply");
    while (at < end) {
      const element = await this.header(at);
      const { tag, length, value } = element;
      if (tag === ITEM_END) return value;
      if (tag === PIXEL_DATA && depth === 0) {
        this.pixelData = { at: value, length };
        return at;
      }
      const sequence = element.vr === "SQ" || (length === UNDEFINED && tag >>> 16 !== 0xfffe);
      if (sequence) {
        const walked = WALKED.get(within)?.has(tag) ? [] : undefined;
        if (walked) into.items.set(tag, walked);
        at = await this.sequence(value, length, walked, tag, depth);
        continue;
      }
      if (length === UNDEFINED) throw invalid("an element of undefined length");
      if (value + length > end && end !== Number.POSITIVE_INFINITY) {
        throw invalid("an element past the end of its container");
      }
      if (WANTED.has(tag)) {
        into.values.set(tag, {
          vr: element.vr,
          bytes: (await this.reader.get(value, length)).slice(),
        });
      }
      at = value + length;
    }
    return at;
  }

  private async sequence(
    at: number,
    length: number,
    items: Dataset[] | undefined,
    tag: number,
    depth: number,
  ): Promise<number> {
    const end = length === UNDEFINED ? Number.POSITIVE_INFINITY : at + length;
    while (at < end) {
      const item = await this.header(at);
      if (item.tag === SEQUENCE_END) return item.value;
      if (item.tag !== ITEM) throw invalid("a sequence holding something other than items");
      const dataset = emptyDataset();
      if (items) {
        if (items.length >= MAX_TILES) throw invalid("a sequence of too many items");
        items.push(dataset);
      }
      if (item.length === UNDEFINED) {
        at = await this.walk(item.value, Number.POSITIVE_INFINITY, dataset, tag, depth + 1);
      } else {
        await this.walk(item.value, item.value + item.length, dataset, tag, depth + 1);
        at = item.value + item.length;
      }
    }
    if (length === UNDEFINED) throw invalid("a sequence without its end");
    return at;
  }
}

const decoder = new TextDecoder("latin1");
const texts = (value: Value | undefined): string[] =>
  value
    ? decoder
        .decode(value.bytes)
        .split("\\")
        .map((text) => text.replace(/[\0 ]+$/, "").trim())
    : [];

function numbersOf(value: Value | undefined): number[] {
  if (!value) return [];
  const dv = new DataView(value.bytes.buffer, value.bytes.byteOffset, value.bytes.byteLength);
  const count = (size: number) => Math.floor(value.bytes.length / size);
  const read = (size: number, get: (at: number) => number) =>
    Array.from({ length: count(size) }, (_, i) => get(i * size));
  switch (value.vr) {
    case "US":
      return read(2, (at) => dv.getUint16(at, true));
    case "SS":
      return read(2, (at) => dv.getInt16(at, true));
    case "UL":
      return read(4, (at) => dv.getUint32(at, true));
    case "SL":
      return read(4, (at) => dv.getInt32(at, true));
    case "FL":
      return read(4, (at) => dv.getFloat32(at, true));
    case "FD":
      return read(8, (at) => dv.getFloat64(at, true));
    case "OV":
    case "UV":
      return read(8, (at) => {
        const high = dv.getUint32(at + 4, true);
        if (high >= 2 ** 21) throw invalid("a 64-bit offset too large to read");
        return high * 2 ** 32 + dv.getUint32(at, true);
      });
    default:
      return texts(value)
        .filter((text) => text !== "")
        .map(Number);
  }
}

const first = (dataset: Dataset | undefined, [tag]: readonly [number, string]) =>
  numbersOf(dataset?.values.get(tag))[0];

/**
 * Reads an instance's header (a Part 10 file, by range) as a slide level. With `header`, the
 * source may end before the pixel data (an upload's header, read while scanning). Refuses, as
 * `UnsupportedSlide`, instances a viewer cannot show: compressions it does not decode, samples of
 * more than 8 bits, several focal planes or optical paths, tiles off the tile grid.
 */
export async function readDicomSlide(
  source: ByteSource,
  options: { header?: boolean } = {},
): Promise<DicomSlideLevel> {
  const reader = new Reader(source, 256 * 1024);
  if (source.size < 132 || String.fromCharCode(...(await reader.get(128, 4))) !== "DICM") {
    throw invalid("no Part 10 preamble");
  }
  // File meta information: explicit VR little endian, group 0002.
  let at = 132;
  let syntax = "";
  for (;;) {
    if (at + 8 > source.size) break;
    const head = await reader.get(at, 8);
    if (head[0] !== 0x02 || head[1] !== 0x00) break;
    const vr = String.fromCharCode(head[4] ?? 0, head[5] ?? 0);
    const long = LONG_VRS.has(vr);
    const dv = new DataView(head.buffer, head.byteOffset, 8);
    const length = long
      ? new DataView((await reader.get(at + 8, 4)).slice().buffer).getUint32(0, true)
      : dv.getUint16(6, true);
    const value = at + (long ? 12 : 8);
    if (dv.getUint16(2, true) === 0x0010)
      syntax = texts({ vr, bytes: await reader.get(value, length) })[0] ?? "";
    at = value + length;
  }
  const codec = DICOM_SLIDE_SYNTAXES[syntax];
  if (codec === undefined)
    throw new UnsupportedSlide(`frames in transfer syntax ${syntax || "(none)"}`);
  const dataset = emptyDataset();
  const walker = new Walker(reader, syntax !== IMPLICIT_LITTLE);
  await walker.walk(at, source.size, dataset, 0, 0);
  if (!walker.pixelData && !options.header) throw invalid("no pixel data");

  const top = (tag: readonly [number, string]) => first(dataset, tag);
  const imageType = texts(dataset.values.get(TAGS.imageType[0])).map((text) => text.toUpperCase());
  const third = imageType[2] ?? "";
  const flavor: SlideFlavor = ["VOLUME", "LABEL", "OVERVIEW", "THUMBNAIL"].includes(third)
    ? (third as SlideFlavor)
    : "OTHER";
  const width = top(TAGS.totalColumns) ?? top(TAGS.columns);
  const height = top(TAGS.totalRows) ?? top(TAGS.rows);
  const tileWidth = top(TAGS.columns);
  const tileHeight = top(TAGS.rows);
  const frames = top(TAGS.frames) ?? 1;
  if (!width || !height || !tileWidth || !tileHeight || !Number.isInteger(frames) || frames < 1) {
    throw invalid("no total pixel matrix or tile size");
  }
  const tiles = Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight);
  if (tiles > MAX_TILES || frames > MAX_TILES) throw invalid(`a level of ${tiles} tiles`);
  const samples = top(TAGS.samples) ?? 1;
  const photometric = texts(dataset.values.get(TAGS.photometric[0]))[0]?.toUpperCase() ?? "";
  if (samples !== 1 && samples !== 3) throw new UnsupportedSlide(`${samples} samples per pixel`);
  if ((top(TAGS.bitsAllocated) ?? 8) !== 8) {
    throw new UnsupportedSlide(`${top(TAGS.bitsAllocated)} bits per sample`);
  }
  checkPhotometric(codec, samples, photometric);
  if (codec === "raw" && samples === 3 && (top(TAGS.planar) ?? 0) !== 0) {
    throw new UnsupportedSlide("samples stored in separate planes");
  }
  if ((top(TAGS.focalPlanes) ?? 1) > 1 || (top(TAGS.opticalPaths) ?? 1) > 1) {
    throw new UnsupportedSlide("several focal planes or optical paths");
  }

  // Scale: Pixel Measures of the shared functional groups, else the imaged volume's width.
  const shared = dataset.items.get(SEQUENCES.shared)?.[0];
  const measures = shared?.items.get(SEQUENCES.pixelMeasures)?.[0];
  const spacing = numbersOf(measures?.values.get(TAGS.pixelSpacing[0]));
  const column = spacing[1] ?? spacing[0];
  const imaged = top(TAGS.imagedWidth);
  const mm = column && column > 0 ? column : imaged && imaged > 0 ? imaged / width : undefined;
  const mpp = mm !== undefined && Number.isFinite(mm) ? mm * 1000 : undefined;
  const power = first(dataset.items.get(SEQUENCES.opticalPath)?.[0], TAGS.objectivePower);
  const magnification =
    power !== undefined && Number.isFinite(power) && power > 0 ? power : undefined;

  const uid = texts(dataset.values.get(TAGS.concatenationUid[0]))[0];
  const offset = top(TAGS.concatenationOffset);
  const concatenation = uid ? { uid, offset: offset ?? 0 } : undefined;

  // Sparse tiles: each frame's position in the total pixel matrix (1-based), on the tile grid.
  const organization = texts(dataset.values.get(TAGS.dimensionOrganization[0]))[0]?.toUpperCase();
  const perFrame = dataset.items.get(SEQUENCES.perFrame) ?? [];
  let positions: Int32Array | undefined;
  const placed = perFrame.some((item) => item.items.has(SEQUENCES.planePosition));
  if (organization !== "TILED_FULL" && placed) {
    if (perFrame.length !== frames) throw invalid("per-frame groups that are not one per frame");
    positions = new Int32Array(frames * 2);
    for (const [i, item] of perFrame.entries()) {
      const plane = item.items.get(SEQUENCES.planePosition)?.[0];
      const x = first(plane, TAGS.columnPosition);
      const y = first(plane, TAGS.rowPosition);
      if (x === undefined || y === undefined) throw invalid(`frame ${i + 1} without its position`);
      const columnAt = (x - 1) / tileWidth;
      const rowAt = (y - 1) / tileHeight;
      if (!Number.isInteger(columnAt) || !Number.isInteger(rowAt)) {
        throw new UnsupportedSlide("tiles off the tile grid");
      }
      if (columnAt < 0 || rowAt < 0 || x > width || y > height) {
        throw invalid(`frame ${i + 1} outside the total pixel matrix`);
      }
      positions[2 * i] = columnAt;
      positions[2 * i + 1] = rowAt;
    }
  } else if (organization === "TILED_SPARSE") {
    throw invalid("TILED_SPARSE frames without their positions");
  } else if (!concatenation && frames < tiles) {
    throw invalid(`${frames} frames for ${tiles} tiles`);
  }
  const pixelData = walker.pixelData
    ? { at: walker.pixelData.at, encapsulated: walker.pixelData.length === UNDEFINED }
    : undefined;
  if (pixelData && pixelData.encapsulated !== (codec !== "raw")) {
    throw invalid("pixel data not encoded as its transfer syntax says");
  }
  if (pixelData && !pixelData.encapsulated) {
    const length = walker.pixelData?.length ?? 0;
    if (length < frames * tileWidth * tileHeight * samples) throw invalid("short pixel data");
  }
  return {
    width,
    height,
    tileWidth,
    tileHeight,
    frames,
    samples,
    photometric,
    transferSyntax: syntax,
    codec,
    flavor,
    ...(mpp ? { mpp } : {}),
    ...(magnification ? { magnification } : {}),
    ...(concatenation ? { concatenation } : {}),
    ...(positions ? { positions } : {}),
    ...(pixelData ? { pixelData } : {}),
    ...(dataset.values.has(TAGS.extendedOffsets[0])
      ? { extendedOffsets: numbersOf(dataset.values.get(TAGS.extendedOffsets[0])) }
      : {}),
  };
}

/** Photometric interpretations viewers show: grey, RGB, and the YCbCr forms of each codec. */
function checkPhotometric(codec: DicomTileCodec, samples: number, photometric: string): void {
  const allowed: Readonly<Record<DicomTileCodec, readonly string[]>> = {
    raw: samples === 1 ? ["MONOCHROME2"] : ["RGB"],
    jpeg: samples === 1 ? ["MONOCHROME2"] : ["RGB", "YBR_FULL_422", "YBR_FULL"],
    jpeg2000: samples === 1 ? ["MONOCHROME2"] : ["RGB", "YBR_ICT", "YBR_RCT"],
    htj2k: samples === 1 ? ["MONOCHROME2"] : ["RGB", "YBR_ICT", "YBR_RCT"],
  };
  if (!allowed[codec].includes(photometric)) {
    throw new UnsupportedSlide(`photometric interpretation ${photometric || "(none)"}`);
  }
}

// --- Frames ----------------------------------------------------------------------------------

/** Where each frame of an encapsulated instance lies: its first fragment's item, and its end. */
export interface FrameIndex {
  /** File offsets of each frame's first item header. */
  readonly starts: readonly number[];
  /** Where the last frame's items end (the sequence delimiter), when known. */
  readonly end?: number;
}

/**
 * The places of an instance's frames. Encapsulated pixel data: the Basic Offset Table when it has
 * one entry a frame, else the Extended Offset Table, else the fragments' item headers walked one
 * by one (one fragment a frame; refused otherwise, as frames cannot be told apart). Native pixel
 * data needs no index. With `basicOnly`, the Extended Offset Table is ignored, as the DICOM
 * writer of de-identification (dcmjs) ignores it: ingest checks so that an instance whose frames
 * span several fragments with no Basic Offset Table is refused rather than split wrongly.
 */
export async function dicomFrameIndex(
  source: ByteSource,
  level: DicomSlideLevel,
  options: { basicOnly?: boolean } = {},
): Promise<FrameIndex | undefined> {
  const pixelData = level.pixelData;
  if (!pixelData) throw invalid("no pixel data");
  if (!pixelData.encapsulated) return undefined;
  const reader = new Reader(source, 64 * 1024);
  const item = async (at: number) => {
    const head = await reader.get(at, 8);
    const dv = new DataView(head.buffer, head.byteOffset, 8);
    const tag = ((dv.getUint16(0, true) << 16) | dv.getUint16(2, true)) >>> 0;
    return { tag, length: dv.getUint32(4, true), value: at + 8 };
  };
  const table = await item(pixelData.at);
  if (table.tag !== ITEM || table.length === UNDEFINED || table.length % 4 !== 0) {
    throw invalid("encapsulated pixel data without its offset table item");
  }
  const base = table.value + table.length;
  const frames = level.frames;
  const check = (starts: number[]) => {
    for (const [i, start] of starts.entries()) {
      if (start < base || start + 8 > source.size || (i > 0 && start <= (starts[i - 1] ?? 0))) {
        throw invalid("frame offsets out of order or past the end of the file");
      }
    }
    return starts;
  };
  if (table.length / 4 === frames && frames > 0) {
    const bytes = await reader.get(table.value, table.length);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      starts: check(Array.from({ length: frames }, (_, i) => base + dv.getUint32(i * 4, true))),
    };
  }
  const extended = level.extendedOffsets;
  if (table.length === 0 && extended && extended.length === frames && !options.basicOnly) {
    return { starts: check(extended.map((offset) => base + offset)) };
  }
  if (table.length !== 0) throw invalid("an offset table that is not one entry a frame");
  // No table: one fragment a frame, walked.
  const starts: number[] = [];
  let at = base;
  for (;;) {
    const next = await item(at);
    if (next.tag === SEQUENCE_END) break;
    if (next.tag !== ITEM || next.length === UNDEFINED)
      throw invalid("a fragment that is not an item");
    if (starts.length >= frames) {
      throw new UnsupportedSlide("frames split across fragments without an offset table");
    }
    starts.push(at);
    at = next.value + next.length;
    if (at > source.size) throw invalid("a fragment past the end of the file");
  }
  if (starts.length !== frames) {
    throw new UnsupportedSlide("frames split across fragments without an offset table");
  }
  return { starts, end: at };
}

/**
 * Frame `frame`'s bytes (zero-based) as its decoder takes them: a JPEG, JPEG 2000 or HTJ2K
 * codestream (its fragments joined; an Adobe marker added to RGB JPEG frames, which decoders
 * otherwise take for YCbCr), or a native frame's samples.
 */
export async function dicomFrame(
  source: ByteSource,
  level: DicomSlideLevel,
  index: FrameIndex | undefined,
  frame: number,
): Promise<Uint8Array> {
  const pixelData = level.pixelData;
  if (!pixelData) throw invalid("no pixel data");
  if (!Number.isInteger(frame) || frame < 0 || frame >= level.frames) {
    throw invalid(`no frame ${frame}`);
  }
  if (!pixelData.encapsulated) {
    const size = level.tileWidth * level.tileHeight * level.samples;
    const start = pixelData.at + frame * size;
    if (start + size > source.size) throw invalid("a frame past the end of the file");
    return source.read(start, start + size);
  }
  if (!index) throw invalid("no frame index");
  const start = index.starts[frame] ?? 0;
  const next = index.starts[frame + 1] ?? index.end;
  const fragments: Uint8Array[] = [];
  if (next !== undefined) {
    const bytes = await source.read(start, next);
    let at = 0;
    while (at + 8 <= bytes.length) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset + at, 8);
      const tag = ((dv.getUint16(0, true) << 16) | dv.getUint16(2, true)) >>> 0;
      if (tag === SEQUENCE_END) break;
      const length = dv.getUint32(4, true);
      if (tag !== ITEM || at + 8 + length > bytes.length) throw invalid("a broken fragment");
      fragments.push(bytes.subarray(at + 8, at + 8 + length));
      at += 8 + length;
    }
  } else {
    // The last frame: its items, up to the sequence's delimiter.
    let at = start;
    for (;;) {
      if (at + 8 > source.size) break;
      const head = await source.read(at, at + 8);
      const dv = new DataView(head.buffer, head.byteOffset, 8);
      const tag = ((dv.getUint16(0, true) << 16) | dv.getUint16(2, true)) >>> 0;
      if (tag !== ITEM) break;
      const length = dv.getUint32(4, true);
      if (at + 8 + length > source.size) throw invalid("a fragment past the end of the file");
      fragments.push(await source.read(at + 8, at + 8 + length));
      at += 8 + length;
    }
  }
  if (fragments.length === 0) throw invalid(`frame ${frame} has no fragment`);
  let bytes = fragments.length === 1 ? (fragments[0] as Uint8Array) : join(fragments);
  if (level.codec === "jpeg" && level.photometric === "RGB") bytes = adobeRgb(bytes);
  return bytes;
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * The frame that holds tile (`column`, `row`) of a level's parts (a concatenation's instances, or
 * one instance): `[part, frame]`, or undefined where a sparse level has no tile.
 */
export class DicomTileMap {
  private readonly sparse = new Map<number, readonly [number, number]>();
  private readonly full: { part: number; first: number; frames: number }[] = [];
  private readonly columns: number;
  private readonly rows: number;

  constructor(parts: readonly DicomSlideLevel[]) {
    const [level] = parts;
    if (!level) throw invalid("a level without instances");
    this.columns = Math.ceil(level.width / level.tileWidth);
    this.rows = Math.ceil(level.height / level.tileHeight);
    for (const [part, instance] of parts.entries()) {
      if (instance.positions) {
        for (let frame = 0; frame < instance.frames; frame++) {
          const column = instance.positions[2 * frame] ?? 0;
          const row = instance.positions[2 * frame + 1] ?? 0;
          const key = row * this.columns + column;
          // The first frame at a place wins (several focal planes are refused before).
          if (!this.sparse.has(key)) this.sparse.set(key, [part, frame]);
        }
      } else {
        this.full.push({
          part,
          first: instance.concatenation?.offset ?? 0,
          frames: instance.frames,
        });
      }
    }
  }

  frameOf(column: number, row: number): readonly [number, number] | undefined {
    if (column < 0 || row < 0 || column >= this.columns || row >= this.rows) return undefined;
    const key = row * this.columns + column;
    const sparse = this.sparse.get(key);
    if (sparse) return sparse;
    for (const { part, first, frames } of this.full) {
      if (key >= first && key < first + frames) return [part, key - first];
    }
    return undefined;
  }
}
