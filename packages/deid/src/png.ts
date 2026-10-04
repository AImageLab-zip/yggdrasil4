// PNG de-identification (spec §7): only the chunks that define the image and how it renders
// stay. Text (tEXt, zTXt, iTXt, which also carry XMP), eXIf, tIME, suggested palettes and
// unknown ancillary chunks go, with anything after IEND. Kept chunks are copied unchanged.
import { concat, latin1, startsWith } from "./bytes.ts";
import { DeidError } from "./errors.ts";
import type { FieldChange, ImageDeidResult } from "./file.ts";
import { exifOrientation } from "./orientation.ts";

const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Critical chunks, then the ancillary chunks that affect rendering or animation (APNG). */
const KEPT = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "cHRM",
  "gAMA",
  "iCCP",
  "sBIT",
  "sRGB",
  "cICP",
  "mDCV",
  "cLLI",
  "bKGD",
  "hIST",
  "pHYs",
  "acTL",
  "fcTL",
  "fdAT",
]);

const invalid = (message: string) => new DeidError("format", message);

/** De-identifies a PNG and returns its EXIF orientation. Photos always carry the `photo` flag. */
export function deidentifyPng(file: Uint8Array): ImageDeidResult {
  if (!startsWith(file, SIGNATURE)) throw invalid("Not a PNG file");
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const parts: Uint8Array[] = [SIGNATURE];
  const changes: FieldChange[] = [];
  let orientation: number | undefined;
  let width: number | undefined;
  let height: number | undefined;
  let at = SIGNATURE.length;
  for (;;) {
    if (at + 12 > file.length) throw invalid("The PNG is truncated");
    const end = at + 12 + view.getUint32(at);
    if (end > file.length) throw invalid("The PNG is truncated");
    const type = latin1(file.subarray(at + 4, at + 8));
    if (!/^[A-Za-z]{4}$/.test(type)) throw invalid("Invalid PNG chunk type");
    if (KEPT.has(type)) {
      parts.push(file.subarray(at, end));
      if (type === "IHDR" && end - at >= 20) {
        width = view.getUint32(at + 8);
        height = view.getUint32(at + 12);
      }
    } else if (/^[A-Z]/.test(type)) {
      throw invalid(`Unknown critical PNG chunk ${type}`);
    } else {
      if (type === "eXIf") orientation ??= exifOrientation(file.subarray(at + 8, end - 4));
      changes.push({
        field: `${type}${keyword(type, file.subarray(at + 8, end - 4))}`,
        action: "X",
      });
    }
    at = end;
    if (type === "IEND") break;
  }
  if (at < file.length) changes.push({ field: "trailing data", action: "X" });
  return {
    bytes: concat(parts),
    riskFlags: ["photo"],
    changes,
    orientation,
    ...(width && height ? { width, height } : {}),
  };
}

/** The keyword of a text chunk, such as ` Author` or ` XML:com.adobe.xmp`. */
function keyword(type: string, data: Uint8Array): string {
  if (!["tEXt", "zTXt", "iTXt"].includes(type)) return "";
  const end = data.indexOf(0);
  const word = end > 0 && end < 80 ? latin1(data.subarray(0, end)) : "";
  return /^[\x20-\x7e]+$/.test(word) ? ` ${word}` : "";
}
