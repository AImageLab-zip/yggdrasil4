// A walk over a DICOM Part 10 file's element headers before dcmjs parses it (review finding L4):
// dcmjs allocates what an element's length says before reading it, so a 300-byte file claiming
// a 2 GiB element made it allocate 2 GiB. Every defined length must fit in what contains it (the
// file, a sequence, an item), sequences and items must be well nested, and a deflated data set
// must inflate to at most DEFLATED_LIMIT bytes. Values are not read.
import { data } from "dcmjs";
import { DeidError } from "./errors.ts";
import { inflate } from "./zlib.ts";

/** The most a deflated data set may inflate to: 256 MiB. */
export const DEFLATED_LIMIT = 256 * 1024 * 1024;

const IMPLICIT = "1.2.840.10008.1.2";
const BIG_ENDIAN = "1.2.840.10008.1.2.2";
const DEFLATED = "1.2.840.10008.1.2.1.99";

/** VRs whose explicit header has two reserved bytes and a 32-bit length. */
const LONG_VRS = new Set([
  "OB",
  "OD",
  "OF",
  "OL",
  "OV",
  "OW",
  "SQ",
  "SV",
  "UC",
  "UN",
  "UR",
  "UT",
  "UV",
]);
const SHORT_VRS = new Set(
  "AE AS AT CS DA DS DT FD FL IS LO LT PN SH SL SS ST TM UI UL US".split(" "),
);

const UNDEFINED = 0xffffffff;
const ITEM = 0xfffee000;
const ITEM_END = 0xfffee00d;
const SEQUENCE_END = 0xfffee0dd;
/** Nesting deeper than this is refused rather than recursed into. */
const MAX_DEPTH = 64;

const invalid = (message: string) =>
  new DeidError("format", `Not a readable DICOM Part 10 file: ${message}`);

interface Syntax {
  readonly explicit: boolean;
  readonly little: boolean;
}

/** Whether the dictionary gives tag `tag` the VR SQ (for implicit VR data sets). */
function isSequenceTag(tag: number): boolean {
  const hex = tag.toString(16).toUpperCase().padStart(8, "0");
  return data.DicomMetaDictionary.dictionary[`(${hex.slice(0, 4)},${hex.slice(4)})`]?.vr === "SQ";
}

class Walker {
  constructor(
    private readonly view: DataView,
    private readonly syntax: Syntax,
  ) {}

  private tag(at: number, end: number): number {
    if (at + 8 > end) throw invalid("an element header passes the end of its container");
    const little = this.syntax.little;
    return ((this.view.getUint16(at, little) << 16) | this.view.getUint16(at + 2, little)) >>> 0;
  }

  /** The tag of the element at `at` (its header must lie before `end`). */
  tagAt(at: number, end: number): number {
    return this.tag(at, end);
  }

  /** Where the top-level element at `at`, of tag `tag`, ends, its value checked as `elements` does. */
  skip(tag: number, at: number, end: number): number {
    if (tag >>> 16 === 0xfffe) throw invalid("an item outside a sequence");
    return this.element(tag, at, end, 0);
  }

  /** Walks elements from `at` to `end`; inside an undefined-length item, until its delimiter. */
  elements(at: number, end: number, depth: number, untilItemEnd: boolean): number {
    if (depth > MAX_DEPTH) throw invalid("sequences are nested too deeply");
    while (at < end) {
      const tag = this.tag(at, end);
      if (tag === ITEM_END) {
        if (!untilItemEnd) throw invalid("an item delimiter outside an item");
        return at + 8;
      }
      if (tag >>> 16 === 0xfffe) throw invalid("an item outside a sequence");
      at = this.element(tag, at, end, depth);
    }
    if (untilItemEnd) throw invalid("an item without its delimiter");
    return at;
  }

  private element(tag: number, at: number, end: number, depth: number): number {
    const little = this.syntax.little;
    let vr: string | undefined;
    let length: number;
    let header: number;
    if (this.syntax.explicit) {
      vr = String.fromCharCode(this.view.getUint8(at + 4), this.view.getUint8(at + 5));
      if (LONG_VRS.has(vr)) {
        if (at + 12 > end) throw invalid("an element header passes the end of its container");
        length = this.view.getUint32(at + 8, little);
        header = 12;
      } else if (SHORT_VRS.has(vr)) {
        length = this.view.getUint16(at + 6, little);
        header = 8;
      } else {
        throw invalid(`unknown VR ${JSON.stringify(vr)}`);
      }
    } else {
      length = this.view.getUint32(at + 4, little);
      header = 8;
    }
    const start = at + header;
    if (length === UNDEFINED) {
      if (vr === undefined || vr === "SQ") return this.items(start, end, depth, this.syntax);
      // An unknown attribute of undefined length holds implicit VR little endian items.
      if (vr === "UN") return this.items(start, end, depth, { explicit: false, little: true });
      if ((vr === "OB" || vr === "OW") && tag === 0x7fe00010) return this.fragments(start, end);
      throw invalid(`an undefined length on VR ${vr}`);
    }
    const valueEnd = start + length;
    if (valueEnd > end) throw invalid("an element's length passes the end of its container");
    if (vr === "SQ" || (vr === undefined && isSequenceTag(tag))) {
      this.items(start, valueEnd, depth, this.syntax, true);
    }
    return valueEnd;
  }

  /** The items of a sequence, to its delimiter, or (`bounded`) to `end`. */
  private items(at: number, end: number, depth: number, syntax: Syntax, bounded = false): number {
    const walker = syntax === this.syntax ? this : new Walker(this.view, syntax);
    while (at < end) {
      const tag = walker.tag(at, end);
      const length = this.view.getUint32(at + 4, syntax.little);
      at += 8;
      if (tag === SEQUENCE_END) {
        if (bounded) throw invalid("a sequence delimiter in a sequence of defined length");
        return at;
      }
      if (tag !== ITEM) throw invalid("a sequence holds something other than items");
      if (length === UNDEFINED) at = walker.elements(at, end, depth + 1, true);
      else {
        if (at + length > end) throw invalid("an item's length passes the end of its sequence");
        walker.elements(at, at + length, depth + 1, false);
        at += length;
      }
    }
    if (!bounded) throw invalid("a sequence without its delimiter");
    return at;
  }

  /** Encapsulated pixel data: items of defined length, then the sequence delimiter. */
  private fragments(at: number, end: number): number {
    while (at < end) {
      const tag = this.tag(at, end);
      const length = this.view.getUint32(at + 4, this.syntax.little);
      at += 8;
      if (tag === SEQUENCE_END) return at;
      if (tag !== ITEM || length === UNDEFINED || at + length > end) {
        throw invalid("invalid encapsulated pixel data");
      }
      at += length;
    }
    throw invalid("encapsulated pixel data without its delimiter");
  }
}

/** The value of a short-VR explicit little endian element as text, trimmed of padding. */
function text(view: DataView, at: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(view.getUint8(at + i));
  return out.replace(/[\0 ]+$/, "");
}

/**
 * Checks a Part 10 file's element lengths and nesting before dcmjs reads it, so dcmjs allocates
 * no more than the file holds. Fails with `DeidError("format")`.
 */
export function checkPart10(file: Uint8Array): void {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < 132 || text(view, 128, 4) !== "DICM") throw invalid("no DICM prefix");
  // File meta information: explicit VR little endian group 0002 elements.
  const meta = new Walker(view, { explicit: true, little: true });
  let at = 132;
  let syntax = "";
  while (at + 8 <= file.length && view.getUint16(at, true) === 0x0002) {
    const element = view.getUint16(at + 2, true);
    const next = meta.elements(at, Math.min(file.length, nextElement(view, at)), 0, false);
    if (element === 0x0010) syntax = text(view, at + 8, view.getUint16(at + 6, true));
    at = next;
  }
  if (syntax === DEFLATED) {
    const { bytes } = inflate(file.subarray(at), DEFLATED_LIMIT, { raw: true, keep: true });
    const inflated = bytes ?? new Uint8Array();
    const dataView = new DataView(inflated.buffer, inflated.byteOffset, inflated.byteLength);
    new Walker(dataView, { explicit: true, little: true }).elements(0, inflated.length, 0, false);
    return;
  }
  const walker = new Walker(view, {
    explicit: syntax !== IMPLICIT,
    little: syntax !== BIG_ENDIAN,
  });
  walker.elements(at, file.length, 0, false);
}

/** Pixel Data, Float Pixel Data and Double Float Pixel Data (group 7FE0). */
const PIXEL_TAGS = new Set([0x7fe00010, 0x7fe00008, 0x7fe00009]);

/**
 * How many leading bytes of a DICOM Part 10 file come before its pixel data (WP-71): the offset
 * of the top-level Pixel Data element (or Float or Double Float Pixel Data), or `size` when the
 * file has none. `prefix` is the file's first bytes and `size` the whole file's length. Returns
 * undefined when `prefix` ends before that can be told, so the caller reads more, and for a
 * deflated data set unless `prefix` is the whole file. Every element before the pixel data is
 * checked as {@link checkPart10} checks it, so the bytes up to the result parse with
 * `readPart10(…, true)`. Fails with `DeidError("format")` on a whole file that does not walk.
 */
export function headerLength(prefix: Uint8Array, size: number): number | undefined {
  const whole = prefix.length >= size;
  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
  try {
    if (prefix.length < 132 || text(view, 128, 4) !== "DICM") throw invalid("no DICM prefix");
    const meta = new Walker(view, { explicit: true, little: true });
    let at = 132;
    let syntax = "";
    while (at + 8 <= prefix.length && view.getUint16(at, true) === 0x0002) {
      const element = view.getUint16(at + 2, true);
      const next = meta.elements(at, Math.min(prefix.length, nextElement(view, at)), 0, false);
      if (element === 0x0010) syntax = text(view, at + 8, view.getUint16(at + 6, true));
      at = next;
    }
    if (at + 8 > prefix.length && !whole) return undefined;
    if (syntax === DEFLATED) {
      if (!whole) return undefined;
      checkPart10(prefix);
      return size;
    }
    const walker = new Walker(view, {
      explicit: syntax !== IMPLICIT,
      little: syntax !== BIG_ENDIAN,
    });
    while (at < prefix.length) {
      const tag = walker.tagAt(at, prefix.length);
      if (PIXEL_TAGS.has(tag)) return at;
      at = walker.skip(tag, at, prefix.length);
    }
    return whole ? size : undefined;
  } catch (error) {
    if (whole) throw error;
    // The prefix may end inside an element: read more before calling the file invalid.
    return undefined;
  }
}

/** Where the explicit VR little endian element at `at` ends, by its header alone. */
function nextElement(view: DataView, at: number): number {
  const vr = String.fromCharCode(view.getUint8(at + 4), view.getUint8(at + 5));
  if (LONG_VRS.has(vr)) {
    if (at + 12 > view.byteLength) throw invalid("the file meta information is truncated");
    return at + 12 + view.getUint32(at + 8, true);
  }
  return at + 8 + view.getUint16(at + 6, true);
}
