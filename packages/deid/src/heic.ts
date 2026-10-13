// HEIC de-identification (spec §7, WP-93): a HEIF still image coded with HEVC, as phones save
// photos, kept as it is (no conversion) with its metadata emptied in place, so that no offset
// moves:
//
// - the payloads of Exif items and of XMP items (`mime` items of `application/rdf+xml`) are
//   zeroed where `iloc` places them (in the file or in `idat`);
// - item names, and user descriptions (`udes` properties: name, description, tags) are zeroed;
// - top-level and `meta` boxes that are not part of a still image (XML boxes, `uuid` boxes and any
//   other unknown box) become `free` boxes, whose content is zeroed too.
//
// Image sequences (a `moov` box: bursts, Live Photo movies) are refused, and so are files whose
// Exif or XMP lies where it cannot be zeroed. The image itself (HEVC tiles, grids, thumbnails,
// depth and gain maps) is untouched. Decoders apply the rotation, mirror and crop properties, so
// the stored image is shown as the camera meant it and no orientation is returned.
import { ascii, latin1 } from "./bytes.ts";
import { DeidError } from "./errors.ts";
import type { FieldChange, ImageDeidResult } from "./file.ts";

const invalid = (message: string) => new DeidError("format", message);

/** Brands of HEVC-coded HEIF still images. */
const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis"]);
/** Brands of HEVC-coded image sequences, refused. */
const SEQUENCE_BRANDS = new Set(["hevc", "hevx", "hevm", "hevs", "msf1"]);
/** Top-level boxes a still image keeps. */
const TOP_KEPT = new Set(["ftyp", "meta", "mdat", "free", "skip", "pdin"]);
/** `meta` children a still image keeps. */
const META_KEPT = new Set(["hdlr", "pitm", "iloc", "iinf", "iref", "iprp", "idat", "dinf", "grpl"]);

interface Box {
  readonly type: string;
  /** Where the box starts (its size field). */
  readonly start: number;
  /** Where its content starts, after the size, type and any large size. */
  readonly body: number;
  readonly end: number;
}

/** The boxes between `from` and `to`. */
function boxes(file: Uint8Array, from: number, to: number): Box[] {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const out: Box[] = [];
  let at = from;
  while (at < to) {
    if (at + 8 > to) throw invalid("A HEIF box header passes the end of its container");
    let size = view.getUint32(at);
    const type = latin1(file.subarray(at + 4, at + 8));
    let body = at + 8;
    if (size === 1) {
      if (at + 16 > to) throw invalid("A HEIF box header passes the end of its container");
      const large = view.getBigUint64(at + 8);
      if (large > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid("A HEIF box is too large");
      size = Number(large);
      body = at + 16;
    } else if (size === 0) {
      size = to - at;
    }
    const end = at + size;
    if (size < body - at || end > to) throw invalid(`The HEIF box ${type} passes its container`);
    out.push({ type, start: at, body, end });
    at = end;
  }
  return out;
}

/** The brands of an `ftyp` box: the major brand and the compatible ones. */
function brands(file: Uint8Array, ftyp: Box): string[] {
  const out = [latin1(file.subarray(ftyp.body, ftyp.body + 4))];
  for (let at = ftyp.body + 8; at + 4 <= ftyp.end; at += 4) {
    out.push(latin1(file.subarray(at, at + 4)));
  }
  return out;
}

/** A byte reader over a box's content. */
class Reader {
  private readonly view: DataView;

  constructor(
    private readonly file: Uint8Array,
    public at: number,
    private readonly end: number,
  ) {
    this.view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  }

  private need(bytes: number) {
    if (this.at + bytes > this.end) throw invalid("A HEIF box is shorter than its fields");
  }

  u8(): number {
    this.need(1);
    return this.view.getUint8(this.at++);
  }

  u16(): number {
    this.need(2);
    const value = this.view.getUint16(this.at);
    this.at += 2;
    return value;
  }

  u32(): number {
    this.need(4);
    const value = this.view.getUint32(this.at);
    this.at += 4;
    return value;
  }

  /** An unsigned integer of 0, 4 or 8 bytes. */
  uint(bytes: number): number {
    if (bytes === 0) return 0;
    if (bytes === 4) return this.u32();
    if (bytes === 8) {
      const high = this.u32();
      const low = this.u32();
      const value = high * 2 ** 32 + low;
      if (!Number.isSafeInteger(value)) throw invalid("A HEIF offset is too large");
      return value;
    }
    throw invalid(`Invalid HEIF field size ${bytes}`);
  }

  fourcc(): string {
    this.need(4);
    const value = latin1(this.file.subarray(this.at, this.at + 4));
    this.at += 4;
    return value;
  }

  /** A null-terminated string: where it starts and ends (before the null). */
  string(): { start: number; end: number; text: string } {
    const start = this.at;
    const nul = this.file.subarray(start, this.end).indexOf(0);
    const end = nul === -1 ? this.end : start + nul;
    this.at = nul === -1 ? this.end : end + 1;
    return { start, end, text: latin1(this.file.subarray(start, end)) };
  }
}

interface Item {
  readonly id: number;
  readonly type: string;
  readonly name: { start: number; end: number };
  readonly contentType?: string;
}

interface Location {
  readonly method: number;
  readonly extents: readonly { readonly offset: number; readonly length: number }[];
}

function items(file: Uint8Array, iinf: Box): Item[] {
  const reader = new Reader(file, iinf.body, iinf.end);
  const version = reader.u8();
  reader.at += 3;
  if (version === 0) reader.u16();
  else reader.u32();
  const out: Item[] = [];
  for (const infe of boxes(file, reader.at, iinf.end)) {
    if (infe.type !== "infe") continue;
    const entry = new Reader(file, infe.body, infe.end);
    const infeVersion = entry.u8();
    entry.at += 3;
    if (infeVersion < 2) throw invalid("HEIF item information of version 0 or 1");
    const id = infeVersion === 2 ? entry.u16() : entry.u32();
    entry.u16(); // Protection index.
    const type = entry.fourcc();
    const name = entry.string();
    const contentType = type === "mime" ? entry.string().text : undefined;
    out.push({ id, type, name, ...(contentType === undefined ? {} : { contentType }) });
  }
  return out;
}

function locations(file: Uint8Array, iloc: Box): Map<number, Location> {
  const reader = new Reader(file, iloc.body, iloc.end);
  const version = reader.u8();
  reader.at += 3;
  if (version > 2) throw invalid(`HEIF item locations of version ${version}`);
  const sizes = reader.u16();
  const offsetSize = sizes >> 12;
  const lengthSize = (sizes >> 8) & 0xf;
  const baseSize = (sizes >> 4) & 0xf;
  const indexSize = version > 0 ? sizes & 0xf : 0;
  const count = version < 2 ? reader.u16() : reader.u32();
  const out = new Map<number, Location>();
  for (let i = 0; i < count; i++) {
    const id = version < 2 ? reader.u16() : reader.u32();
    const method = version > 0 ? reader.u16() & 0xf : 0;
    reader.u16(); // Data reference index.
    const base = reader.uint(baseSize);
    const extentCount = reader.u16();
    const extents: { offset: number; length: number }[] = [];
    for (let e = 0; e < extentCount; e++) {
      reader.uint(indexSize);
      const offset = base + reader.uint(offsetSize);
      extents.push({ offset, length: reader.uint(lengthSize) });
    }
    out.set(id, { method, extents });
  }
  return out;
}

/** The primary image's shown size: `ispe`, after a clean aperture (`clap`) and rotation (`irot`). */
function shownSize(
  file: Uint8Array,
  iprp: Box | undefined,
  primary: number | undefined,
): { width: number; height: number } | undefined {
  if (!iprp || primary === undefined) return undefined;
  const children = boxes(file, iprp.body, iprp.end);
  const ipco = children.find(({ type }) => type === "ipco");
  const properties = ipco ? boxes(file, ipco.body, ipco.end) : [];
  const associated: Box[] = [];
  for (const ipma of children.filter(({ type }) => type === "ipma")) {
    const reader = new Reader(file, ipma.body, ipma.end);
    const version = reader.u8();
    const flags = (reader.u8() << 16) | reader.u16();
    const entries = reader.u32();
    for (let i = 0; i < entries; i++) {
      const id = version < 1 ? reader.u16() : reader.u32();
      const count = reader.u8();
      for (let a = 0; a < count; a++) {
        const index = flags & 1 ? reader.u16() & 0x7fff : reader.u8() & 0x7f;
        const property = properties[index - 1];
        if (id === primary && property) associated.push(property);
      }
    }
  }
  let size: { width: number; height: number } | undefined;
  for (const property of associated) {
    const reader = new Reader(file, property.body, property.end);
    if (property.type === "ispe") {
      reader.u32();
      size = { width: reader.u32(), height: reader.u32() };
    } else if (property.type === "clap" && size) {
      const rounded = (n: number, d: number) => (d > 0 ? Math.floor((n + d / 2) / d) : 0);
      const width = rounded(reader.u32(), reader.u32());
      const height = rounded(reader.u32(), reader.u32());
      if (width > 0 && height > 0) size = { width, height };
    } else if (property.type === "irot" && size && (reader.u8() & 3) % 2 === 1) {
      size = { width: size.height, height: size.width };
    }
  }
  return size && size.width > 0 && size.height > 0 ? size : undefined;
}

/** De-identifies a HEIC still image. Photos always carry the `photo` flag. */
export function deidentifyHeic(input: Uint8Array): ImageDeidResult {
  const file = input.slice();
  const changes: FieldChange[] = [];
  const top = boxes(file, 0, file.length);
  const ftyp = top[0];
  if (ftyp?.type !== "ftyp") throw invalid("Not a HEIF file");
  const found = brands(file, ftyp);
  if (!found.some((brand) => HEIC_BRANDS.has(brand))) throw invalid("Not a HEIC still image");
  if (top.some(({ type }) => type === "moov") || SEQUENCE_BRANDS.has(found[0] ?? "")) {
    throw invalid("HEIF image sequences are not read: keep one still image");
  }
  const zero = (from: number, to: number) => file.fill(0, from, to);
  /** Turns a box into a `free` box of the same size, its content zeroed. */
  const free = (box: Box) => {
    file.set(ascii("free"), box.start + 4);
    zero(box.body, box.end);
    changes.push({ field: `${box.type.trim() || "unnamed"} box`, action: "X" });
  };

  const metas = top.filter(({ type }) => type === "meta");
  if (metas.length !== 1) throw invalid("A HEIF file has one meta box");
  for (const box of top) if (!TOP_KEPT.has(box.type)) free(box);

  const meta = metas[0] as Box;
  const children = boxes(file, meta.body + 4, meta.end);
  for (const box of children) if (!META_KEPT.has(box.type)) free(box);
  const child = (type: string) => children.find((box) => box.type === type);
  const iinf = child("iinf");
  const iloc = child("iloc");
  if (!iinf || !iloc) throw invalid("A HEIF file without item information or locations");
  const idat = child("idat");
  const pitm = child("pitm");
  let primary: number | undefined;
  if (pitm) {
    const reader = new Reader(file, pitm.body, pitm.end);
    const version = reader.u8();
    reader.at += 3;
    primary = version === 0 ? reader.u16() : reader.u32();
  }
  const where = locations(file, iloc);

  for (const item of items(file, iinf)) {
    if (item.name.end > item.name.start) {
      // The name is the entry's last field but for `mime` and `uri ` items, whose type follows.
      if (item.type !== "mime" && item.type !== "uri ") {
        zero(item.name.start, item.name.end);
        changes.push({ field: "item name", action: "Z" });
      }
    }
    const field =
      item.type === "Exif"
        ? "Exif"
        : item.type === "mime" && /^application\/rdf\+xml$/i.test(item.contentType ?? "")
          ? "XMP"
          : undefined;
    if (!field) continue;
    const location = where.get(item.id);
    if (!location) continue;
    if (location.method !== 0 && location.method !== 1) {
      throw invalid(`${field} metadata stored where it cannot be removed`);
    }
    const base = location.method === 1 ? idat?.body : 0;
    const limit = location.method === 1 ? idat?.end : file.length;
    if (base === undefined || limit === undefined) throw invalid(`${field} data in a missing idat`);
    for (const { offset, length } of location.extents) {
      const from = base + offset;
      // A length of 0 runs to the end of the container.
      const to = length === 0 ? limit : from + length;
      if (to > limit) throw invalid(`${field} data passes the end of the file`);
      zero(from, to);
    }
    changes.push({ field, action: "Z" });
  }

  const iprp = child("iprp");
  if (iprp) {
    const ipco = boxes(file, iprp.body, iprp.end).find(({ type }) => type === "ipco");
    for (const property of ipco ? boxes(file, ipco.body, ipco.end) : []) {
      if (property.type !== "udes") continue;
      // Version and flags, then the language, name, description and tags.
      zero(property.body + 4, property.end);
      changes.push({ field: "udes", action: "Z" });
    }
  }

  const size = shownSize(file, iprp, primary);
  return {
    bytes: file,
    riskFlags: ["photo"],
    changes: unique(changes),
    ...(size ?? {}),
  };
}

/** Each change once, in order. */
function unique(changes: readonly FieldChange[]): FieldChange[] {
  const seen = new Set<string>();
  return changes.filter(({ field, action }) => {
    const key = `${action} ${field}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
