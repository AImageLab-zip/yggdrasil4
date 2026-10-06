// JPEG de-identification (spec §7): an allowlist of markers (review finding L3). Frames, tables,
// scans, restarts and the end of the image stay, each checked to hold exactly its fields; so do
// JFIF (without its thumbnail), an ICC profile in APP2 when the segments join into a well-formed
// profile, and Adobe's APP14 cut to its fixed fields (decoders need its colour transform).
// Everything else goes: other application segments (EXIF, XMP, IPTC, MPF, JFXX), comments, JPGn
// and reserved markers, and anything after the end of the image.
import { ascii, concat, latin1, startsWith } from "./bytes.ts";
import { DeidError } from "./errors.ts";
import type { FieldChange, ImageDeidResult } from "./file.ts";
import { isIccProfile } from "./icc.ts";
import { exifOrientation } from "./orientation.ts";

const JFIF = ascii("JFIF\0");
const ICC = ascii("ICC_PROFILE\0");
const ADOBE = ascii("Adobe");
const EXIF = ascii("Exif\0\0");
/** "Adobe", version, flags0, flags1, colour transform. */
const ADOBE_LENGTH = 12;

const SOS = 0xda;
const EOI = 0xd9;
const COM = 0xfe;

const invalid = (message: string) => new DeidError("format", message);

/** Start of frame markers (SOF0–SOF15 but DHT, JPG and DAC). */
const isSof = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

/** Whether a kept segment's payload holds exactly its fields, so no text can follow them. */
function exact(marker: number, payload: Uint8Array): boolean {
  if (isSof(marker)) return payload.length >= 6 && payload.length === 6 + 3 * (payload[5] ?? 0);
  if (marker === SOS) return payload.length >= 1 && payload.length === 4 + 2 * (payload[0] ?? 0);
  if (marker === 0xdd || marker === 0xdc) return payload.length === 2; // DRI, DNL
  if (marker === 0xcc) return payload.length % 2 === 0; // DAC
  let at = 0;
  if (marker === 0xdb) {
    // DQT: tables of 64 one- or two-byte entries.
    while (at < payload.length) at += 1 + 64 * ((payload[at] ?? 0) >> 4 ? 2 : 1);
    return at === payload.length;
  }
  if (marker === 0xc4) {
    // DHT: class and ID, 16 counts, then that many symbols.
    while (at < payload.length) {
      if (at + 17 > payload.length) return false;
      let symbols = 0;
      for (let i = 1; i <= 16; i++) symbols += payload[at + i] ?? 0;
      at += 17 + symbols;
    }
    return at === payload.length;
  }
  return false;
}

/** Markers kept after the check above. */
const KEPT = (marker: number) =>
  isSof(marker) || [0xc4, 0xcc, 0xdb, 0xdc, 0xdd, SOS].includes(marker);

type Part =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "icc"; readonly segment: Uint8Array; readonly payload: Uint8Array };

/** De-identifies a JPEG and returns its EXIF orientation. Photos always carry the `photo` flag. */
export function deidentifyJpeg(file: Uint8Array): ImageDeidResult {
  if (file[0] !== 0xff || file[1] !== 0xd8) throw invalid("Not a JPEG file");
  const parts: Part[] = [{ kind: "bytes", bytes: file.subarray(0, 2) }];
  const changes: FieldChange[] = [];
  let orientation: number | undefined;
  let size: { width: number; height: number } | undefined;
  let at = 2;
  while (at < file.length) {
    if (file[at] !== 0xff) throw invalid("Expected a JPEG marker");
    while (file[at + 1] === 0xff) at++; // Fill bytes.
    const marker = file[at + 1] ?? EOI;
    if (marker === EOI) {
      parts.push({ kind: "bytes", bytes: new Uint8Array([0xff, EOI]) });
      if (at + 2 < file.length) changes.push({ field: "trailing data", action: "X" });
      at = file.length;
      break;
    }
    if (marker >= 0xd0 && marker <= 0xd7) {
      parts.push({ kind: "bytes", bytes: file.subarray(at, at + 2) }); // Restarts.
      at += 2;
      continue;
    }
    if (marker === 0x01) {
      changes.push({ field: "TEM", action: "X" }); // No length.
      at += 2;
      continue;
    }
    if (at + 4 > file.length) throw invalid("The JPEG is truncated");
    const end = at + 2 + ((file[at + 2] ?? 0) << 8) + (file[at + 3] ?? 0);
    if (end > file.length || end < at + 4) throw invalid("The JPEG is truncated");
    const segment = file.subarray(at, end);
    const payload = segment.subarray(4);
    at = end;

    if (marker === 0xe0 && startsWith(payload, JFIF)) {
      parts.push({ kind: "bytes", bytes: jfifWithoutThumbnail(segment, changes) });
    } else if (marker === 0xe2 && startsWith(payload, ICC) && payload.length > ICC.length + 2) {
      parts.push({ kind: "icc", segment, payload: payload.subarray(ICC.length) });
    } else if (marker === 0xee && startsWith(payload, ADOBE) && payload.length >= ADOBE_LENGTH) {
      if (payload.length === ADOBE_LENGTH) parts.push({ kind: "bytes", bytes: segment });
      else {
        const cut = segment.slice(0, 4 + ADOBE_LENGTH);
        cut[2] = 0;
        cut[3] = 2 + ADOBE_LENGTH;
        parts.push({ kind: "bytes", bytes: cut });
        changes.push({ field: "APP14 Adobe trailing data", action: "X" });
      }
    } else if (marker >= 0xe0 && marker <= 0xef) {
      if (marker === 0xe1 && startsWith(payload, EXIF)) {
        orientation ??= exifOrientation(payload.subarray(EXIF.length));
      }
      changes.push({ field: `APP${marker - 0xe0}${identifier(payload)}`, action: "X" });
    } else if (marker === COM) {
      changes.push({ field: "COM", action: "X" });
    } else if (KEPT(marker)) {
      if (!exact(marker, payload)) {
        throw invalid(`Invalid JPEG segment 0x${marker.toString(16).toUpperCase()}`);
      }
      parts.push({ kind: "bytes", bytes: segment });
      if (isSof(marker)) {
        // Precision, height, width.
        const height = ((payload[1] ?? 0) << 8) | (payload[2] ?? 0);
        const width = ((payload[3] ?? 0) << 8) | (payload[4] ?? 0);
        if (width > 0 && height > 0) size ??= { width, height };
      }
      if (marker === SOS) {
        // Entropy-coded data runs to the next marker other than a stuffed 0xFF00 or a restart.
        let next = at;
        while (next < file.length) {
          const byte = file[next + 1];
          if (
            file[next] === 0xff &&
            byte !== undefined &&
            byte !== 0 &&
            (byte < 0xd0 || byte > 0xd7)
          ) {
            break;
          }
          next++;
        }
        parts.push({ kind: "bytes", bytes: file.subarray(at, next) });
        at = next;
      }
    } else {
      // JPGn, JPG, DHP, EXP and reserved markers.
      changes.push({ field: `marker 0x${marker.toString(16).toUpperCase()}`, action: "X" });
    }
  }

  const icc = iccSegments(parts);
  if (!icc && parts.some(({ kind }) => kind === "icc")) {
    changes.push({ field: "APP2 ICC_PROFILE", action: "X" });
  }
  const bytes = parts.flatMap((part) =>
    part.kind === "bytes" ? [part.bytes] : icc ? [part.segment] : [],
  );
  return { bytes: concat(bytes), riskFlags: ["photo"], changes, orientation, ...size };
}

/**
 * Whether the APP2 ICC segments join into one well-formed profile: numbered 1 to their count,
 * each once, with the same count.
 */
function iccSegments(parts: readonly Part[]): boolean {
  const chunks = parts.flatMap((part) => (part.kind === "icc" ? [part.payload] : []));
  if (chunks.length === 0) return false;
  const count = chunks[0]?.[1] ?? 0;
  if (count !== chunks.length || chunks.some((chunk) => chunk[1] !== count)) return false;
  const ordered: Uint8Array[] = [];
  for (const chunk of chunks) {
    const index = (chunk[0] ?? 0) - 1;
    if (index < 0 || index >= count || ordered[index]) return false;
    ordered[index] = chunk.subarray(2);
  }
  return isIccProfile(concat(ordered));
}

/** The JFIF segment without its thumbnail, which can show the patient too. */
function jfifWithoutThumbnail(segment: Uint8Array, changes: FieldChange[]): Uint8Array {
  // Marker (2), length (2), "JFIF\0" (5), version (2), units (1), densities (4), thumbnail
  // width and height (2), thumbnail pixels.
  if (segment.length < 18) throw invalid("Invalid JFIF segment");
  if (segment.length === 18 && segment[16] === 0 && segment[17] === 0) return segment;
  const out = segment.slice(0, 18);
  out[2] = 0;
  out[3] = 16;
  out[16] = 0;
  out[17] = 0;
  changes.push({ field: "APP0 JFIF thumbnail", action: "X" });
  return out;
}

/** The segment's null-terminated identifier, such as ` Exif` or ` http://ns.adobe.com/xap/1.0/`. */
function identifier(payload: Uint8Array): string {
  const end = payload.indexOf(0);
  const id = end > 0 && end <= 64 ? latin1(payload.subarray(0, end)) : "";
  return /^[\x20-\x7e]+$/.test(id) ? ` ${id}` : "";
}
