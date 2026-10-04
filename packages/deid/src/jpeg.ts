// JPEG de-identification (spec §7): application segments other than JFIF, ICC profiles and
// Adobe's colour transform go (EXIF, XMP, IPTC, MPF and the like), with comments, the JFIF
// thumbnail and anything after the end of the image. Frame, tables and scans are copied unchanged.
import { ascii, concat, latin1, startsWith } from "./bytes.ts";
import { DeidError } from "./errors.ts";
import type { FieldChange, ImageDeidResult } from "./file.ts";
import { exifOrientation } from "./orientation.ts";

const JFIF = ascii("JFIF\0");
const ICC = ascii("ICC_PROFILE\0");
const ADOBE = ascii("Adobe");
const EXIF = ascii("Exif\0\0");

const SOS = 0xda;
const EOI = 0xd9;
const COM = 0xfe;

const invalid = (message: string) => new DeidError("format", message);

/** De-identifies a JPEG and returns its EXIF orientation. Photos always carry the `photo` flag. */
export function deidentifyJpeg(file: Uint8Array): ImageDeidResult {
  if (file[0] !== 0xff || file[1] !== 0xd8) throw invalid("Not a JPEG file");
  const parts: Uint8Array[] = [file.subarray(0, 2)];
  const changes: FieldChange[] = [];
  let orientation: number | undefined;
  let size: { width: number; height: number } | undefined;
  let at = 2;
  while (at < file.length) {
    if (file[at] !== 0xff) throw invalid("Expected a JPEG marker");
    while (file[at + 1] === 0xff) at++; // Fill bytes.
    const marker = file[at + 1] ?? EOI;
    if (marker === EOI) {
      parts.push(new Uint8Array([0xff, EOI]));
      if (at + 2 < file.length) changes.push({ field: "trailing data", action: "X" });
      at = file.length;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(file.subarray(at, at + 2)); // Markers without a length.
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
      parts.push(jfifWithoutThumbnail(segment, changes));
    } else if (
      (marker === 0xe2 && startsWith(payload, ICC)) ||
      (marker === 0xee && startsWith(payload, ADOBE))
    ) {
      parts.push(segment);
    } else if (marker >= 0xe0 && marker <= 0xef) {
      if (marker === 0xe1 && startsWith(payload, EXIF)) {
        orientation ??= exifOrientation(payload.subarray(EXIF.length));
      }
      changes.push({ field: `APP${marker - 0xe0}${identifier(payload)}`, action: "X" });
    } else if (marker === COM) {
      changes.push({ field: "COM", action: "X" });
    } else {
      parts.push(segment);
      // Start of frame (SOF0–SOF15 but DHT, JPG and DAC): precision, height, width.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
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
        parts.push(file.subarray(at, next));
        at = next;
      }
    }
  }
  return { bytes: concat(parts), riskFlags: ["photo"], changes, orientation, ...size };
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
