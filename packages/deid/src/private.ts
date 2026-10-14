// Retain Safe Private (WP-72, PS3.15 E.3.10): which private attributes of a data set Table
// E.3.10-1 lists as safe. A private attribute (gggg,bbee) belongs to the block its Private
// Creator (gggg,00bb) reserves; it is safe only when the table lists that group, creator and
// element byte, and its value has the listed VR. Values read as UN (implicit VR, where dcmjs does
// not know private tags) are read as the listed VR when they parse as it, and dropped otherwise.
import type { DicomDataset, DicomElement } from "dcmjs";
import { SAFE_PRIVATE } from "./generated/rules.ts";

const SAFE = new Map(
  SAFE_PRIVATE.map((row) => [`${row.group}|${row.creator}|${row.element}`, row]),
);

export interface SafePrivate {
  /** Private Creator elements (gggg,0010–00FF) by tag, with their trimmed values. */
  readonly creators: ReadonlyMap<string, string>;
  /** The Private Creators of blocks that keep an attribute. */
  readonly reserved: ReadonlySet<string>;
  /** The safe attributes by tag, with the listed VR (values read as UN parsed as it). */
  readonly typed: ReadonlyMap<string, DicomElement>;
}

const isPrivate = (tag: string) => Number.parseInt(tag.slice(0, 4), 16) % 2 === 1;

/** The safe private attributes of one data set (one level: items have their own creators). */
export function safePrivate(dict: DicomDataset): SafePrivate {
  const creators = new Map<string, string>();
  for (const [tag, element] of Object.entries(dict)) {
    const low = Number.parseInt(tag.slice(4), 16);
    if (!isPrivate(tag) || low < 0x10 || low > 0xff) continue;
    const value = text(element)[0]?.trim();
    if (value) creators.set(tag, value);
  }
  const reserved = new Set<string>();
  const typed = new Map<string, DicomElement>();
  for (const [tag, element] of Object.entries(dict)) {
    if (!isPrivate(tag) || Number.parseInt(tag.slice(4, 6), 16) < 0x10) continue;
    const creatorTag = `${tag.slice(0, 4)}00${tag.slice(4, 6)}`;
    const creator = creators.get(creatorTag);
    const row = creator && SAFE.get(`${tag.slice(0, 4)}|${creator}|${tag.slice(6)}`);
    if (!row) continue;
    const value = element.vr === "UN" ? fromUN(element, row.vr) : element;
    if (value?.vr !== row.vr) continue;
    typed.set(tag, value);
    reserved.add(creatorTag);
  }
  return { creators, reserved, typed };
}

const STRING_VRS = new Set(["CS", "DS", "IS", "LO", "LT", "SH", "ST", "UI"]);
const MULTI_VALUED = new Set(["CS", "DS", "IS", "LO", "SH", "UI"]);
const NUMBER_SIZES: Readonly<Record<string, number>> = {
  FD: 8,
  FL: 4,
  SL: 4,
  SS: 2,
  UL: 4,
  US: 2,
};

/** C0 controls and DEL, except tab, line feed, form feed and carriage return. */
function isControl(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code < 0x20 && ![0x09, 0x0a, 0x0c, 0x0d].includes(code)) || code === 0x7f;
}

function text(element: DicomElement): string[] {
  if (element.vr === "UN") {
    const bytes = element.Value?.find((value) => value instanceof ArrayBuffer);
    return bytes ? [new TextDecoder("latin1").decode(bytes).replace(/[\0 ]+$/, "")] : [];
  }
  return (element.Value ?? []).filter((value): value is string => typeof value === "string");
}

/** A value read as UN (implicit VR little endian), read as `vr`; undefined when it does not parse. */
function fromUN(element: DicomElement, vr: string): DicomElement | undefined {
  const bytes = element.Value?.find((value) => value instanceof ArrayBuffer);
  if (!bytes) return undefined;
  if (vr === "AT") {
    // Tags as dcmjs holds them: group and element in one number (WP-106).
    if (bytes.byteLength % 4 !== 0) return undefined;
    const view = new DataView(bytes);
    const values: number[] = [];
    for (let at = 0; at < bytes.byteLength; at += 4) {
      values.push(((view.getUint16(at, true) << 16) | view.getUint16(at + 2, true)) >>> 0);
    }
    return { vr, Value: values };
  }
  const size = NUMBER_SIZES[vr];
  if (size !== undefined) {
    if (bytes.byteLength % size !== 0) return undefined;
    const view = new DataView(bytes);
    const values: number[] = [];
    for (let at = 0; at < bytes.byteLength; at += size) {
      values.push(
        vr === "FD"
          ? view.getFloat64(at, true)
          : vr === "FL"
            ? view.getFloat32(at, true)
            : vr === "SL"
              ? view.getInt32(at, true)
              : vr === "SS"
                ? view.getInt16(at, true)
                : vr === "UL"
                  ? view.getUint32(at, true)
                  : view.getUint16(at, true),
      );
    }
    return { vr, Value: values };
  }
  if (!STRING_VRS.has(vr)) return undefined;
  const decoded = new TextDecoder("latin1").decode(bytes).replace(/[\0 ]+$/, "");
  // A control character other than the text VRs' own breaks means the value is not this VR.
  if ([...decoded].some(isControl)) return undefined;
  const parts = MULTI_VALUED.has(vr) ? decoded.split("\\") : [decoded];
  if (vr === "DS" || vr === "IS") {
    const numbers = parts.map((part) => (part.trim() === "" ? Number.NaN : Number(part.trim())));
    if (numbers.some((n) => !Number.isFinite(n) || (vr === "IS" && !Number.isInteger(n)))) {
      return undefined;
    }
    // Kept as the text it was (WP-106): a number would be written again in dcmjs's format.
    return { vr, Value: parts.map((part) => part.trim()) };
  }
  if (vr === "UI" && parts.some((part) => !/^[0-9.]*$/.test(part.replace(/\0$/, "")))) {
    return undefined;
  }
  return { vr, Value: parts.map((part) => (vr === "UI" ? part.replace(/\0$/, "") : part.trim())) };
}
