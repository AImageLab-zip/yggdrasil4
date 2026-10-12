// TIFF and BigTIFF structure (WP-88): the image file directories of a whole-slide image, read
// from memory or by ranges (an encrypted asset read chunk by chunk), without a TIFF library.
import { DeidError } from "../errors.ts";
import { type ByteSource, Reader } from "../video/source.ts";

/** A slide this module reads the structure of, but whose form is not supported (NDPI, JPEG 2000). */
export class UnsupportedSlide extends DeidError {
  constructor(message: string) {
    super("format", message);
    this.name = "UnsupportedSlide";
  }
}

export const invalid = (message: string) => new DeidError("format", message);

/** Tags this module reads by name. */
export const TAG = {
  newSubfileType: 254,
  width: 256,
  height: 257,
  bitsPerSample: 258,
  compression: 259,
  photometric: 262,
  description: 270,
  stripOffsets: 273,
  samplesPerPixel: 277,
  rowsPerStrip: 278,
  stripByteCounts: 279,
  xResolution: 282,
  yResolution: 283,
  planar: 284,
  resolutionUnit: 296,
  predictor: 317,
  tileWidth: 322,
  tileHeight: 323,
  tileOffsets: 324,
  tileByteCounts: 325,
  subIfds: 330,
  sampleFormat: 339,
  jpegTables: 347,
  exifIfd: 34665,
  gpsIfd: 34853,
  interopIfd: 40965,
  /** Hamamatsu NDPI's first private tag (file format version). */
  ndpi: 65420,
} as const;

/** Bytes per value of each TIFF field type. */
const TYPE_SIZE: Readonly<Record<number, number>> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
  16: 8,
  17: 8,
  18: 8,
};

/** Most image file directories a file may hold, and entries one may hold. */
const MAX_IFDS = 1024;
const MAX_ENTRIES = 4096;
/** Most tiles or strips of one image (a 1M × 1M slide in 256-pixel tiles is 16M). */
export const MAX_TILES = 2 ** 24;
/** Most bytes of a text field this module reads (descriptions, OME-XML). */
const MAX_TEXT = 4 * 1024 * 1024;

export interface TiffEntry {
  readonly tag: number;
  readonly type: number;
  readonly count: number;
  /** Where the value's bytes start: in the entry itself when they fit, else where it points. */
  readonly value: number;
  /** The value's length in bytes. */
  readonly length: number;
  /** Whether the value lies in the entry itself. */
  readonly inline: boolean;
}

export interface Ifd {
  /** Offset of the directory: its entry count. */
  readonly at: number;
  /** Bytes of the directory: count, entries and next offset. */
  readonly size: number;
  readonly entries: readonly TiffEntry[];
  /** Offset of the next directory in its chain (0: none). */
  readonly next: number;
}

/** A TIFF file's layout and its directories, read lazily. */
export class Tiff {
  readonly reader: Reader;
  readonly little: boolean;
  readonly big: boolean;
  /** Offset of the first directory. */
  readonly first: number;

  private constructor(reader: Reader, little: boolean, big: boolean, first: number) {
    this.reader = reader;
    this.little = little;
    this.big = big;
    this.first = first;
  }

  static async open(source: ByteSource): Promise<Tiff> {
    const reader = new Reader(source, 256 * 1024);
    const head = await reader.upTo(0, 16);
    if (head.length < 8) throw invalid("not a TIFF file");
    const order = String.fromCharCode(head[0] ?? 0, head[1] ?? 0);
    if (order !== "II" && order !== "MM") throw invalid("not a TIFF file");
    const little = order === "II";
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const magic = view.getUint16(2, little);
    if (magic === 42) return new Tiff(reader, little, false, view.getUint32(4, little));
    if (magic === 43) {
      if (head.length < 16 || view.getUint16(4, little) !== 8 || view.getUint16(6, little) !== 0) {
        throw invalid("a BigTIFF header this module does not read");
      }
      return new Tiff(reader, little, true, readU64(view, 8, little));
    }
    throw invalid("not a TIFF file");
  }

  /** Offset of the pointer to the first directory. */
  get firstAt(): number {
    return this.big ? 8 : 4;
  }

  /** The directory at `at`. */
  async ifd(at: number): Promise<Ifd> {
    const { big, little } = this;
    const countSize = big ? 8 : 2;
    const entrySize = big ? 20 : 12;
    const pointerSize = big ? 8 : 4;
    if (at < 8 || at + countSize > this.reader.size) throw invalid("a directory past the file");
    const countBytes = await this.reader.get(at, countSize);
    const countView = view(countBytes);
    const count = big ? readU64(countView, 0, little) : countView.getUint16(0, little);
    if (count === 0 || count > MAX_ENTRIES) throw invalid(`a directory of ${count} entries`);
    const size = countSize + count * entrySize + pointerSize;
    const bytes = await this.reader.get(at, size);
    const dv = view(bytes);
    const entries: TiffEntry[] = [];
    for (let i = 0; i < count; i++) {
      const e = countSize + i * entrySize;
      const tag = dv.getUint16(e, little);
      const type = dv.getUint16(e + 2, little);
      const n = big ? readU64(dv, e + 4, little) : dv.getUint32(e + 4, little);
      const unit = TYPE_SIZE[type];
      const valueField = e + (big ? 12 : 8);
      if (unit === undefined) {
        // An unknown type: kept only as an entry de-identification removes.
        entries.push({ tag, type, count: n, value: at + valueField, length: 0, inline: true });
        continue;
      }
      const length = n * unit;
      const inline = length <= pointerSize;
      const value = inline
        ? at + valueField
        : big
          ? readU64(dv, valueField, little)
          : dv.getUint32(valueField, little);
      if (!inline && value + length > this.reader.size) {
        throw invalid(`field ${tag} lies past the end of the file`);
      }
      entries.push({ tag, type, count: n, value, length, inline });
    }
    const nextAt = countSize + count * entrySize;
    const next = big ? readU64(dv, nextAt, little) : dv.getUint32(nextAt, little);
    return { at, size, entries, next };
  }

  /** The numbers of an integer field (BYTE, SHORT, LONG, LONG8, IFD, IFD8). */
  async numbers(entry: TiffEntry, limit = MAX_TILES): Promise<number[]> {
    if (entry.count > limit) throw invalid(`field ${entry.tag} holds ${entry.count} values`);
    const bytes = await this.reader.get(entry.value, entry.length);
    const dv = view(bytes);
    const out: number[] = new Array(entry.count);
    const { little } = this;
    for (let i = 0; i < entry.count; i++) {
      switch (entry.type) {
        case 1:
        case 7:
          out[i] = dv.getUint8(i);
          break;
        case 3:
          out[i] = dv.getUint16(i * 2, little);
          break;
        case 4:
        case 13:
          out[i] = dv.getUint32(i * 4, little);
          break;
        case 16:
        case 18:
          out[i] = readU64(dv, i * 8, little);
          break;
        default:
          throw invalid(`field ${entry.tag} is not an integer field`);
      }
    }
    return out;
  }

  /** The first value of an integer field, or `fallback` when the directory lacks it. */
  async number(ifd: Ifd, tag: number, fallback?: number): Promise<number | undefined> {
    const entry = ifd.entries.find((e) => e.tag === tag);
    if (!entry) return fallback;
    if (entry.type === 5) {
      const dv = view(await this.reader.get(entry.value, 8));
      const den = dv.getUint32(4, this.little);
      return den === 0 ? undefined : dv.getUint32(0, this.little) / den;
    }
    const [value] = await this.numbers({ ...entry, count: Math.min(entry.count, 1) }, 1);
    return value;
  }

  /** An ASCII field's text, up to its first NUL. */
  async text(ifd: Ifd, tag: number): Promise<string | undefined> {
    const entry = ifd.entries.find((e) => e.tag === tag);
    if (!entry || (entry.type !== 2 && entry.type !== 7 && entry.type !== 1)) return undefined;
    const bytes = await this.reader.get(entry.value, Math.min(entry.length, MAX_TEXT));
    const end = bytes.indexOf(0);
    return new TextDecoder("utf-8", { fatal: false }).decode(
      end < 0 ? bytes : bytes.subarray(0, end),
    );
  }

  /** The main chain of directories, from the first one. */
  async chain(): Promise<Ifd[]> {
    const out: Ifd[] = [];
    const seen = new Set<number>();
    let at = this.first;
    while (at !== 0) {
      if (seen.has(at) || out.length >= MAX_IFDS) throw invalid("a loop in the directory chain");
      seen.add(at);
      const ifd = await this.ifd(at);
      out.push(ifd);
      at = ifd.next;
    }
    if (out.length === 0) throw invalid("a TIFF file without images");
    return out;
  }

  /** The directories a SubIFDs field of `ifd` points to (OME-TIFF pyramids). */
  async subIfds(ifd: Ifd): Promise<Ifd[]> {
    const entry = ifd.entries.find((e) => e.tag === TAG.subIfds);
    if (!entry) return [];
    const offsets = await this.numbers(entry, MAX_IFDS);
    const out: Ifd[] = [];
    for (const at of offsets) if (at !== 0) out.push(await this.ifd(at));
    return out;
  }
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** An unsigned 64-bit field, refused above 2^53. */
export function readU64(dv: DataView, at: number, little: boolean): number {
  const [low, high] = little
    ? [dv.getUint32(at, true), dv.getUint32(at + 4, true)]
    : [dv.getUint32(at + 4, false), dv.getUint32(at, false)];
  if (high >= 2 ** 21) throw invalid("a 64-bit field too large to read");
  return high * 2 ** 32 + low;
}
