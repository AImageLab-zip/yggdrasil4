/**
 * Metadata removal for intraoral photos, run in the ingest worker before anything is encrypted:
 * the bytes uploaded are always the stripped ones. Both formats are cut by an allowlist of the
 * structures a decoder needs, never re-encoded, so the pixels are exactly the camera's.
 *
 * - JPEG: frames, Huffman and quantization tables, restart intervals, scans and their entropy
 *   data, and Adobe's APP14 cut to its fixed fields (decoders need its colour transform) stay;
 *   an ICC profile (APP2) stays with the `keep-icc-profile` option. Everything else goes: EXIF
 *   (camera, serial number, dates, GPS), XMP, IPTC, JFIF and its thumbnail, MPF, comments, other
 *   application segments and anything after the end of the image.
 * - PNG: the critical chunks (IHDR, PLTE, IDAT, IEND) and the rendering ones (tRNS, gAMA, cHRM,
 *   sRGB, sBIT, bKGD, pHYs) stay; iCCP stays with `keep-icc-profile`. Text (tEXt, zTXt, iTXt),
 *   eXIf, tIME and every other chunk go, as does anything after IEND.
 *
 * The EXIF orientation is read before EXIF goes, so viewers can still turn the photo upright.
 */
import type { AssetChange } from "@yggdrasil/plugin-api";

export interface StripOptions {
  /** Keep the embedded colour profile (it describes the camera's colours, not the patient). */
  readonly keepIcc: boolean;
}

export interface Stripped {
  readonly bytes: Uint8Array<ArrayBuffer>;
  /** What was removed, by the format's name for it (`APP1 Exif`, `tEXt`), never its value. */
  readonly changes: AssetChange[];
  readonly width: number;
  readonly height: number;
  /** The EXIF orientation (2–8) when the file had one other than upright. */
  readonly orientation?: number;
}

/** A failure the ingest host reports by its code (`unreadable`, `format`). */
export class PhotoError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PhotoError";
  }
}

function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const ascii = (bytes: Uint8Array, from: number, length: number) =>
  String.fromCharCode(...bytes.subarray(from, from + length));

const startsWith = (bytes: Uint8Array, text: string) => ascii(bytes, 0, text.length) === text;

/** The orientation tag (0x0112) of a TIFF structure (EXIF's), or undefined. */
export function tiffOrientation(tiff: Uint8Array): number | undefined {
  if (tiff.length < 8) return undefined;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!little && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return undefined;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const ifd = view.getUint32(4, little);
  if (ifd + 2 > tiff.length) return undefined;
  const count = view.getUint16(ifd, little);
  for (let entry = 0; entry < count; entry++) {
    const at = ifd + 2 + entry * 12;
    if (at + 12 > tiff.length) return undefined;
    if (view.getUint16(at, little) === 0x0112) {
      const value = view.getUint16(at + 8, little);
      return value >= 1 && value <= 8 ? value : undefined;
    }
  }
  return undefined;
}

const SOS = 0xda;
const EOI = 0xd9;
const isSof = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
/** Tables, frames, scans and restart intervals: what a decoder needs. */
const isKept = (marker: number) =>
  isSof(marker) || marker === 0xc4 || marker === 0xcc || marker === 0xdb || marker === 0xdd;

const appName = (payload: Uint8Array) => {
  let end = 0;
  while (
    end < Math.min(payload.length, 16) &&
    (payload[end] ?? 0) >= 0x20 &&
    (payload[end] ?? 0) < 0x7f
  ) {
    end++;
  }
  return end > 0 ? ` ${ascii(payload, 0, end)}` : "";
};

/** A JPEG without its metadata. */
export function stripJpeg(file: Uint8Array, options: StripOptions): Stripped {
  if (file[0] !== 0xff || file[1] !== 0xd8) throw new PhotoError("format", "not a JPEG file");
  const parts: Uint8Array[] = [file.subarray(0, 2)];
  const changes: AssetChange[] = [];
  let width = 0;
  let height = 0;
  let orientation: number | undefined;
  let at = 2;
  for (;;) {
    if (at + 2 > file.length)
      throw new PhotoError("unreadable", "the JPEG ends before its end marker");
    if (file[at] !== 0xff) throw new PhotoError("unreadable", "expected a JPEG marker");
    while (file[at + 1] === 0xff) at++; // Fill bytes.
    const marker = file[at + 1] ?? EOI;
    if (marker === EOI) {
      parts.push(new Uint8Array([0xff, EOI]));
      if (at + 2 < file.length) changes.push({ field: "trailing data", action: "X" });
      break;
    }
    if (marker >= 0xd0 && marker <= 0xd7) {
      parts.push(file.subarray(at, at + 2)); // A restart outside a scan: harmless, kept.
      at += 2;
      continue;
    }
    if (at + 4 > file.length) throw new PhotoError("unreadable", "the JPEG is truncated");
    const end = at + 2 + (((file[at + 2] ?? 0) << 8) | (file[at + 3] ?? 0));
    if (end > file.length || end < at + 4)
      throw new PhotoError("unreadable", "the JPEG is truncated");
    const segment = file.subarray(at, end);
    const payload = segment.subarray(4);
    at = end;

    if (marker === SOS) {
      parts.push(segment);
      // Entropy-coded data runs to the next marker that is neither a stuffed 0xFF00 nor a restart.
      let next = at;
      while (next + 1 < file.length) {
        const byte = file[next + 1] ?? 0;
        if (file[next] === 0xff && byte !== 0 && (byte < 0xd0 || byte > 0xd7)) break;
        next++;
      }
      parts.push(file.subarray(at, next));
      at = next;
    } else if (isKept(marker)) {
      parts.push(segment);
      if (isSof(marker) && payload.length >= 5) {
        height = ((payload[1] ?? 0) << 8) | (payload[2] ?? 0);
        width = ((payload[3] ?? 0) << 8) | (payload[4] ?? 0);
      }
    } else if (marker === 0xee && startsWith(payload, "Adobe") && payload.length >= 12) {
      // "Adobe", version, two flag words and the colour transform: nothing else stays.
      const cut = segment.slice(0, 4 + 12);
      cut[2] = 0;
      cut[3] = 2 + 12;
      parts.push(cut);
      if (payload.length > 12) changes.push({ field: "APP14 Adobe trailing data", action: "X" });
    } else if (marker === 0xe2 && startsWith(payload, "ICC_PROFILE\0") && options.keepIcc) {
      parts.push(segment);
    } else if (marker >= 0xe0 && marker <= 0xef) {
      if (marker === 0xe1 && startsWith(payload, "Exif\0\0")) {
        orientation ??= tiffOrientation(payload.subarray(6));
      }
      changes.push({ field: `APP${marker - 0xe0}${appName(payload)}`, action: "X" });
    } else if (marker === 0xfe) {
      changes.push({ field: "COM", action: "X" });
    } else {
      changes.push({ field: `marker 0x${marker.toString(16).toUpperCase()}`, action: "X" });
    }
  }
  if (width === 0 || height === 0) throw new PhotoError("unreadable", "the JPEG has no frame");
  return {
    bytes: concat(parts),
    changes,
    width,
    height,
    ...(orientation !== undefined && orientation !== 1 && { orientation }),
  };
}

export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** Chunks a PNG keeps: the critical ones and those that only say how to render the pixels. */
const PNG_KEPT = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "sBIT",
  "bKGD",
  "pHYs",
]);

/** A PNG without its metadata. */
export function stripPng(file: Uint8Array, options: StripOptions): Stripped {
  if (!PNG_SIGNATURE.every((byte, index) => file[index] === byte)) {
    throw new PhotoError("format", "not a PNG file");
  }
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const parts: Uint8Array[] = [file.subarray(0, 8)];
  const changes: AssetChange[] = [];
  let width = 0;
  let height = 0;
  let orientation: number | undefined;
  let at = 8;
  for (;;) {
    if (at + 12 > file.length) throw new PhotoError("unreadable", "the PNG ends before IEND");
    const length = view.getUint32(at);
    const type = ascii(file, at + 4, 4);
    const end = at + 12 + length;
    if (end > file.length)
      throw new PhotoError("unreadable", `the PNG's ${type} chunk is truncated`);
    const chunk = file.subarray(at, end);
    if (type === "IHDR" && length >= 8) {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
    }
    if (PNG_KEPT.has(type) || (type === "iCCP" && options.keepIcc)) parts.push(chunk);
    else {
      if (type === "eXIf") orientation ??= tiffOrientation(chunk.subarray(8, 8 + length));
      changes.push({ field: type, action: "X" });
    }
    at = end;
    if (type === "IEND") {
      if (at < file.length) changes.push({ field: "trailing data", action: "X" });
      break;
    }
  }
  if (width === 0 || height === 0) throw new PhotoError("unreadable", "the PNG has no IHDR");
  return {
    bytes: concat(parts),
    changes,
    width,
    height,
    ...(orientation !== undefined && orientation !== 1 && { orientation }),
  };
}

/** The photo's format from its first bytes: `jpeg`, `png`, or undefined. */
export function formatOf(head: Uint8Array): "jpeg" | "png" | undefined {
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (PNG_SIGNATURE.every((byte, index) => head[index] === byte)) return "png";
  return undefined;
}

/** Strips a photo of either format. */
export function stripPhoto(
  file: Uint8Array,
  options: StripOptions,
): Stripped & { format: "jpeg" | "png" } {
  const format = formatOf(file);
  if (format === "jpeg") return { ...stripJpeg(file, options), format };
  if (format === "png") return { ...stripPng(file, options), format };
  throw new PhotoError("format", "neither a JPEG nor a PNG file");
}
