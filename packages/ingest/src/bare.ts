/**
 * DICOM files without the Part 10 preamble (WP-70). Some archives and older tools write a data
 * set without the 128-byte preamble and `DICM`: either starting with its file meta information
 * (group 0002) or with no meta at all, starting with group 0008. Such files are recognized by
 * walking their first elements, and wrapped as Part 10 in memory before parsing, so the
 * de-identified output is always a Part 10 file. No DICOM library is imported here.
 */

/** Where a DICOM file's elements start. */
export type DicomLayout =
  /** Preamble, `DICM`, then the file meta information. */
  | { readonly kind: "part10" }
  /** The file meta information (group 0002) at byte 0, without preamble. */
  | { readonly kind: "meta" }
  /** A data set at byte 0 starting with group 0008, without meta: little endian. */
  | { readonly kind: "bare"; readonly explicit: boolean };

export const EXPLICIT_LITTLE = "1.2.840.10008.1.2.1";
export const IMPLICIT_LITTLE = "1.2.840.10008.1.2";

const VRS = new Set(
  "AE AS AT CS DA DS DT FD FL IS LO LT OB OD OF OL OV OW PN SH SL SQ SS ST SV TM UC UI UL UN UR US UT UV".split(
    " ",
  ),
);
const LONG_VRS = new Set(["OB", "OD", "OF", "OL", "OV", "OW", "SQ", "UC", "UN", "UR", "UT", "UV"]);
/** Elements a bare data set's start must hold in order before it counts as DICOM. */
const MIN_ELEMENTS = 2;

const ascii = (bytes: Uint8Array, from: number, length: number) =>
  String.fromCharCode(...bytes.subarray(from, from + length));

/** One element header: its tag, where its value starts, and its length (undefined: undefined). */
interface Header {
  readonly group: number;
  readonly tag: number;
  readonly value: number;
  readonly length: number | undefined;
}

function header(view: DataView, at: number, explicit: boolean): Header | undefined {
  if (at + 8 > view.byteLength) return undefined;
  const group = view.getUint16(at, true);
  const tag = group * 0x10000 + view.getUint16(at + 2, true);
  if (!explicit || group === 0xfffe) {
    const length = view.getUint32(at + 4, true);
    return { group, tag, value: at + 8, length: length === 0xffff_ffff ? undefined : length };
  }
  const vr = String.fromCharCode(view.getUint8(at + 4), view.getUint8(at + 5));
  if (!VRS.has(vr)) return undefined;
  if (!LONG_VRS.has(vr)) return { group, tag, value: at + 8, length: view.getUint16(at + 6, true) };
  if (at + 12 > view.byteLength) return undefined;
  const length = view.getUint32(at + 8, true);
  return { group, tag, value: at + 12, length: length === 0xffff_ffff ? undefined : length };
}

/**
 * Whether the bytes from 0 walk as elements of `group` onwards, in ascending tag order: at least
 * {@link MIN_ELEMENTS} of them, or all of a shorter file. The walk stops at an undefined length or
 * a value past `head`, which says nothing against the start. `size` is the whole file's.
 */
function walks(head: Uint8Array, size: number, group: number, explicit: boolean): boolean {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let at = 0;
  let previous = -1;
  let count = 0;
  while (count < 16) {
    if (at === size) return count > 0;
    const element = header(view, at, explicit);
    if (!element) return count >= MIN_ELEMENTS;
    if (count === 0 && element.group !== group) return false;
    if (element.tag <= previous || element.group === 0xfffe) return false;
    if (!explicit && element.length !== undefined && element.value + element.length > size) {
      return false;
    }
    count++;
    previous = element.tag;
    if (element.length === undefined || element.value + element.length > head.length) {
      return count >= MIN_ELEMENTS;
    }
    at = element.value + element.length;
  }
  return true;
}

/** How a DICOM file is laid out, from its first bytes; undefined when it is not DICOM. */
export function dicomLayout(head: Uint8Array, size = head.length): DicomLayout | undefined {
  if (ascii(head, 128, 4) === "DICM") return { kind: "part10" };
  if (head.length < 8) return undefined;
  const group = head[0] === 0x02 && head[1] === 0x00 ? 0x0002 : 0x0008;
  if (head[0] !== group || head[1] !== 0) return undefined;
  const explicit = VRS.has(ascii(head, 4, 2));
  if (group === 0x0002)
    return explicit && walks(head, size, 0x0002, true) ? { kind: "meta" } : undefined;
  return walks(head, size, 0x0008, explicit) ? { kind: "bare", explicit } : undefined;
}

/** An explicit VR little endian element of group 0002. */
function metaElement(element: number, vr: string, value: Uint8Array): Uint8Array {
  const long = LONG_VRS.has(vr);
  const out = new Uint8Array((long ? 12 : 8) + value.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0x0002, true);
  view.setUint16(2, element, true);
  out[4] = vr.charCodeAt(0);
  out[5] = vr.charCodeAt(1);
  if (long) view.setUint32(8, value.length, true);
  else view.setUint16(6, value.length, true);
  out.set(value, long ? 12 : 8);
  return out;
}

/** A UID value, padded to an even length with a NUL. */
function uid(value: string): Uint8Array {
  return new TextEncoder().encode(value.length % 2 ? `${value}\0` : value);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The preamble, `DICM` and a group length over `meta`. */
function part10(meta: readonly Uint8Array[], rest: Uint8Array): Uint8Array {
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(
    0,
    meta.reduce((sum, part) => sum + part.length, 0),
    true,
  );
  const prefix = new Uint8Array(132);
  prefix.set([0x44, 0x49, 0x43, 0x4d], 128);
  return concat([prefix, metaElement(0x0000, "UL", length), ...meta, rest]);
}

/**
 * The file as DICOM Part 10: unchanged when it is one; a file starting with its meta gets the
 * preamble and (again) its group length; a bare data set gets the preamble and minimal meta
 * information naming its transfer syntax. De-identification then writes new meta information
 * (`@yggdrasil/deid`), so what is wrapped here never reaches the output. `file` may be the first
 * bytes of a file of `size` bytes (its header, WP-71). Throws when the file is not DICOM.
 */
export function wrapPart10(file: Uint8Array, size = file.length): Uint8Array {
  const layout = dicomLayout(file.subarray(0, 64 * 1024), size);
  if (!layout) throw new Error("Not a DICOM file");
  if (layout.kind === "part10") return file;
  if (layout.kind === "bare") {
    const syntax = layout.explicit ? EXPLICIT_LITTLE : IMPLICIT_LITTLE;
    return part10(
      [metaElement(0x0001, "OB", new Uint8Array([0, 1])), metaElement(0x0010, "UI", uid(syntax))],
      file,
    );
  }
  // The meta's own elements, but its group length, which is written again.
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const meta: Uint8Array[] = [];
  let at = 0;
  for (;;) {
    const element = header(view, at, true);
    if (element?.group !== 0x0002) break;
    if (element.length === undefined) throw new Error("Undefined length in file meta information");
    const end = element.value + element.length;
    if (end > file.length) throw new Error("File meta information past the end of the file");
    if (element.tag !== 0x0002_0000) meta.push(file.subarray(at, end));
    at = end;
  }
  return part10(meta, file.subarray(at));
}
