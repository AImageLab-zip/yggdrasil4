// PNG de-identification (spec §7): only the chunks that define the image and how it renders
// stay. Text (tEXt, zTXt, iTXt, which also carry XMP), eXIf, tIME, suggested palettes and
// unknown ancillary chunks go, with anything after IEND. The image data keeps exactly its zlib
// stream: bytes after the stream's end go (review finding L3), found by inflating it (counted,
// never decoded or kept) with the size IHDR or fcTL implies as the bound. The iCCP profile's name
// becomes a fixed one, and the profile stays only when it parses as an ICC profile. Other kept
// chunks are copied unchanged.
import { ascii, concat, crc32, latin1, startsWith } from "./bytes.ts";
import { DeidError } from "./errors.ts";
import type { FieldChange, ImageDeidResult } from "./file.ts";
import { isIccProfile } from "./icc.ts";
import { exifOrientation } from "./orientation.ts";
import { inflate } from "./zlib.ts";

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

/** The name every kept iCCP profile gets. */
export const ICC_NAME = "ICC profile";
/** The largest ICC profile inflated to check it. */
const ICC_LIMIT = 16 * 1024 * 1024;

const invalid = (message: string) => new DeidError("format", message);

interface Chunk {
  readonly type: string;
  /** The whole chunk: length, type, data, CRC. */
  readonly bytes: Uint8Array;
  readonly data: Uint8Array;
}

/** Samples per pixel by colour type. */
const CHANNELS = new Map([
  [0, 1],
  [2, 3],
  [3, 1],
  [4, 2],
  [6, 4],
]);

/** Adam7 passes: first column and row, column and row steps. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

/** The size of the inflated image data of a `width` × `height` image (filter bytes included). */
function imageDataSize(width: number, height: number, bitsPerPixel: number, interlaced: boolean) {
  const row = (columns: number) =>
    columns === 0 ? 0 : 1 + Math.ceil((columns * bitsPerPixel) / 8);
  if (!interlaced) return height * row(width);
  let size = 0;
  for (const [x, y, dx, dy] of ADAM7) {
    const columns = Math.ceil(Math.max(0, width - x) / dx);
    const rows = Math.ceil(Math.max(0, height - y) / dy);
    if (columns > 0) size += rows * row(columns);
  }
  return size;
}

function chunkOf(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** De-identifies a PNG and returns its EXIF orientation. Photos always carry the `photo` flag. */
export function deidentifyPng(file: Uint8Array): ImageDeidResult {
  if (!startsWith(file, SIGNATURE)) throw invalid("Not a PNG file");
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const chunks: Chunk[] = [];
  const changes: FieldChange[] = [];
  let orientation: number | undefined;
  let at = SIGNATURE.length;
  for (;;) {
    if (at + 12 > file.length) throw invalid("The PNG is truncated");
    const end = at + 12 + view.getUint32(at);
    if (end > file.length) throw invalid("The PNG is truncated");
    const type = latin1(file.subarray(at + 4, at + 8));
    if (!/^[A-Za-z]{4}$/.test(type)) throw invalid("Invalid PNG chunk type");
    const data = file.subarray(at + 8, end - 4);
    if (KEPT.has(type)) {
      chunks.push({ type, bytes: file.subarray(at, end), data });
    } else if (/^[A-Z]/.test(type)) {
      throw invalid(`Unknown critical PNG chunk ${type}`);
    } else {
      if (type === "eXIf") orientation ??= exifOrientation(data);
      changes.push({ field: `${type}${keyword(type, data)}`, action: "X" });
    }
    at = end;
    if (type === "IEND") break;
  }
  if (at < file.length) changes.push({ field: "trailing data", action: "X" });

  const ihdr = chunks[0];
  if (ihdr?.type !== "IHDR" || ihdr.data.length !== 13) throw invalid("Invalid IHDR");
  const header = new DataView(ihdr.data.buffer, ihdr.data.byteOffset, 13);
  const width = header.getUint32(0);
  const height = header.getUint32(4);
  const [depth = 0, colour = 0, , , interlace = 0] = ihdr.data.subarray(8);
  const channels = CHANNELS.get(colour);
  if (!channels || ![1, 2, 4, 8, 16].includes(depth) || interlace > 1 || !width || !height) {
    throw invalid("Invalid IHDR");
  }
  const bitsPerPixel = channels * depth;
  const interlaced = interlace === 1;

  const out = imageData(chunks, changes, (w, h) => imageDataSize(w, h, bitsPerPixel, interlaced), {
    width,
    height,
  });
  return {
    bytes: concat([SIGNATURE, ...out.flatMap(iccp(changes))]),
    riskFlags: ["photo"],
    changes,
    orientation,
    width,
    height,
  };
}

/**
 * The chunks with each image data stream (the IDAT run, and each APNG frame's fdAT run) cut at
 * the end of its zlib stream, and the APNG sequence numbers renumbered when chunks were dropped.
 */
function imageData(
  chunks: readonly Chunk[],
  changes: FieldChange[],
  sizeOf: (width: number, height: number) => number,
  image: { width: number; height: number },
): Uint8Array[] {
  const out: Uint8Array[] = [];
  let frame = image;
  let renumber = false;
  let seenIdat = false;
  for (let i = 0; i < chunks.length; ) {
    const chunk = chunks[i] as Chunk;
    if (chunk.type === "fcTL" && chunk.data.length >= 12) {
      const v = new DataView(chunk.data.buffer, chunk.data.byteOffset, chunk.data.byteLength);
      frame = { width: v.getUint32(4), height: v.getUint32(8) };
    }
    if (chunk.type !== "IDAT" && chunk.type !== "fdAT") {
      out.push(chunk.bytes);
      i++;
      continue;
    }
    // A run of chunks of the same type holds one zlib stream; fdAT data starts with a number.
    const type = chunk.type;
    if (type === "IDAT" && seenIdat) throw invalid("IDAT chunks are not consecutive");
    seenIdat ||= type === "IDAT";
    const run: Chunk[] = [];
    while (chunks[i]?.type === type) run.push(chunks[i++] as Chunk);
    const skip = type === "fdAT" ? 4 : 0;
    if (run.some(({ data }) => data.length < skip)) throw invalid("Invalid fdAT chunk");
    const stream = concat(run.map(({ data }) => data.subarray(skip)));
    const { end } = inflate(
      stream,
      sizeOf(
        type === "IDAT" ? image.width : frame.width,
        type === "IDAT" ? image.height : frame.height,
      ),
    );
    if (end === stream.length) {
      out.push(...run.map(({ bytes }) => bytes));
      continue;
    }
    changes.push({ field: `${type} trailing data`, action: "X" });
    let left = end;
    for (const { data } of run) {
      const length = data.length - skip;
      if (left <= 0) {
        renumber ||= type === "fdAT";
        continue;
      }
      if (length <= left) out.push(chunkOf(type, data));
      else out.push(chunkOf(type, data.subarray(0, skip + left)));
      left -= length;
    }
  }
  if (!renumber) return out;
  // APNG numbers fcTL and fdAT chunks together, without gaps.
  let sequence = 0;
  return out.map((bytes) => {
    const type = latin1(bytes.subarray(4, 8));
    if (type !== "fcTL" && type !== "fdAT") return bytes;
    const data = bytes.slice(8, bytes.length - 4);
    new DataView(data.buffer).setUint32(0, sequence++);
    return chunkOf(type, data);
  });
}

/** The iCCP chunk with the fixed name and only its zlib stream, or nothing when it is not a profile. */
function iccp(changes: FieldChange[]) {
  return (bytes: Uint8Array): Uint8Array[] => {
    if (latin1(bytes.subarray(4, 8)) !== "iCCP") return [bytes];
    const data = bytes.subarray(8, bytes.length - 4);
    const nul = data.indexOf(0);
    let profile: Uint8Array | undefined;
    let end = 0;
    if (nul >= 1 && nul <= 79 && data[nul + 1] === 0) {
      const stream = data.subarray(nul + 2);
      try {
        const inflated = inflate(stream, ICC_LIMIT, { keep: true });
        if (inflated.bytes && isIccProfile(inflated.bytes)) {
          profile = stream.subarray(0, inflated.end);
          end = inflated.end;
          if (end < stream.length) changes.push({ field: "iCCP trailing data", action: "X" });
        }
      } catch (error) {
        if (!(error instanceof DeidError)) throw error;
      }
    }
    if (!profile) {
      changes.push({ field: "iCCP", action: "X" });
      return [];
    }
    if (latin1(data.subarray(0, nul)) !== ICC_NAME) {
      changes.push({ field: "iCCP profile name", action: "D" });
    } else if (end === data.length - nul - 2) {
      return [bytes];
    }
    return [chunkOf("iCCP", concat([ascii(`${ICC_NAME}\0\0`), profile]))];
  };
}

/** The keyword of a text chunk, such as ` Author` or ` XML:com.adobe.xmp`. */
function keyword(type: string, data: Uint8Array): string {
  if (!["tEXt", "zTXt", "iTXt"].includes(type)) return "";
  const end = data.indexOf(0);
  const word = end > 0 && end < 80 ? latin1(data.subarray(0, end)) : "";
  return /^[\x20-\x7e]+$/.test(word) ? ` ${word}` : "";
}
