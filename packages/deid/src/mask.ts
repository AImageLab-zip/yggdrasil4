// Pixel masks (spec §7 step 4, WP-93): rectangles blacked out in every image of a series before
// it is encrypted. Masks rewrite stored samples only where the file stores them as they are:
// uncompressed DICOM (native transfer syntaxes) and PNG (whose image data is inflated, masked
// and deflated again, a lossless rewrite of the same format). Compressed DICOM, JPEG, HEIC and
// videos would have to be decoded and encoded again, a conversion, so they are refused with the
// reason (`DeidError("mask")`), and the uploader converts the file first.
/// <reference path="./pako.d.ts" />
import type { DicomDict } from "dcmjs";
import { deflate } from "pako";
import { ascii, concat, crc32, latin1, startsWith } from "./bytes.ts";
import { DeidError } from "./errors.ts";
import { inflate } from "./zlib.ts";

/** A rectangle of stored pixels, from the top-left pixel: columns `x`… and rows `y`…. */
export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Why masks cannot be applied to a file's pixels: they are `compressed` (a codec would encode
 * them again), or stored in a `layout` masks do not handle (palette DICOM, subsampled colour,
 * fewer than 8 bits per sample, interlaced or animated PNG).
 */
export type MaskProblem = "compressed" | "layout";

/** The most masks a series takes. */
export const MAX_MASKS = 64;
/** The largest coordinate a mask names: DICOM's Rows and Columns are 16-bit. */
const MAX_SIDE = 65_535;

const refused = (problem: MaskProblem, message: string) =>
  Object.assign(new DeidError("mask", message), { problem });

/** The masks checked: whole numbers, inside the largest image, not empty, at most {@link MAX_MASKS}. */
export function checkedMasks(masks: readonly PixelRect[]): PixelRect[] {
  if (masks.length > MAX_MASKS) throw new DeidError("mask", `At most ${MAX_MASKS} masks`);
  return masks.map(({ x, y, width, height }) => {
    const values = [x, y, width, height];
    if (!values.every((value) => Number.isInteger(value) && value >= 0 && value <= MAX_SIDE)) {
      throw new DeidError("mask", "Mask bounds must be whole numbers of pixels");
    }
    if (width === 0 || height === 0) throw new DeidError("mask", "A mask covers no pixels");
    return { x, y, width, height };
  });
}

/** The masks' spans of each row of a `width` × `height` image: [row, first column, end]. */
function* spans(masks: readonly PixelRect[], width: number, height: number) {
  for (const { x, y, width: w, height: h } of masks) {
    const left = Math.min(x, width);
    const right = Math.min(x + w, width);
    if (right <= left) continue;
    for (let row = y; row < Math.min(y + h, height); row++) yield [row, left, right] as const;
  }
}

// --- DICOM -------------------------------------------------------------------------------------

const NATIVE = new Set(["1.2.840.10008.1.2", "1.2.840.10008.1.2.1"]);
const MASKED_PHOTOMETRIC = new Set(["MONOCHROME1", "MONOCHROME2", "RGB", "YBR_FULL"]);

const first = (dicom: DicomDict, tag: string): unknown => dicom.dict[tag]?.Value?.[0];
const numberOf = (dicom: DicomDict, tag: string, fallback?: number): number => {
  const value = Number(first(dicom, tag) ?? fallback);
  return Number.isFinite(value) ? value : Number.NaN;
};

/** How a DICOM instance stores its pixels, as masks need it. */
interface DicomPixels {
  readonly rows: number;
  readonly columns: number;
  readonly frames: number;
  readonly samples: number;
  /** Bytes per sample: 1 or 2. */
  readonly bytes: 1 | 2;
  readonly stored: number;
  readonly signed: boolean;
  readonly planar: boolean;
  readonly photometric: string;
}

/**
 * Why masks cannot be applied to a DICOM instance's pixels, from its header (the pixel data
 * need not be read); undefined when they can.
 */
export function dicomMaskProblem(dicom: DicomDict): MaskProblem | undefined {
  try {
    dicomPixels(dicom);
    return undefined;
  } catch (error) {
    const problem = (error as { problem?: MaskProblem }).problem;
    if (problem) return problem;
    throw error;
  }
}

function dicomPixels(dicom: DicomDict): DicomPixels {
  const syntax = String(dicom.meta["00020010"]?.Value?.[0] ?? "").replace(/\0+$/, "");
  if (!NATIVE.has(syntax)) {
    throw refused(
      "compressed",
      "The pixels are compressed: masking them would encode them again. Convert the files to an uncompressed transfer syntax first.",
    );
  }
  const photometric = String(first(dicom, "00280004") ?? "")
    .trim()
    .toUpperCase();
  const allocated = numberOf(dicom, "00280100");
  const samples = numberOf(dicom, "00280002", 1);
  const layout = (detail: string) =>
    refused("layout", `Masks do not handle these pixels (${detail}). Convert the files first.`);
  if (!MASKED_PHOTOMETRIC.has(photometric)) throw layout(`photometric ${photometric || "none"}`);
  if (allocated !== 8 && allocated !== 16) throw layout(`${allocated} bits allocated`);
  if (samples !== (photometric.startsWith("MONOCHROME") ? 1 : 3))
    throw layout(`${samples} samples`);
  const rows = numberOf(dicom, "00280010");
  const columns = numberOf(dicom, "00280011");
  const frames = numberOf(dicom, "00280008", 1);
  const stored = numberOf(dicom, "00280101", allocated);
  if (![rows, columns, frames].every((n) => Number.isInteger(n) && n >= 1)) {
    throw new DeidError("format", "The image's size is missing or invalid");
  }
  if (!Number.isInteger(stored) || stored < 1 || stored > allocated) {
    throw new DeidError("format", "Bits Stored is invalid");
  }
  return {
    rows,
    columns,
    frames,
    samples,
    bytes: allocated === 16 ? 2 : 1,
    stored,
    signed: numberOf(dicom, "00280103", 0) === 1,
    planar: samples === 3 && numberOf(dicom, "00280006", 0) === 1,
    photometric,
  };
}

/** The sample values a masked pixel gets: black, as each photometric interpretation shows it. */
function dicomFill({ photometric, stored, signed }: DicomPixels): number[] {
  const min = signed ? -(2 ** (stored - 1)) : 0;
  const max = signed ? 2 ** (stored - 1) - 1 : 2 ** stored - 1;
  switch (photometric) {
    case "MONOCHROME1":
      return [max];
    case "MONOCHROME2":
      return [min];
    case "YBR_FULL":
      return [0, 2 ** (stored - 1), 2 ** (stored - 1)];
    default:
      return [0, 0, 0];
  }
}

/**
 * Blacks out `masks` in every frame of a parsed DICOM instance, in place (its Pixel Data). Masks
 * are clipped to the image. Fails with `DeidError("mask")` for pixels masks cannot rewrite.
 */
export function maskDicom(dicom: DicomDict, masks: readonly PixelRect[]): void {
  const checked = checkedMasks(masks);
  if (checked.length === 0) return;
  const pixels = dicomPixels(dicom);
  const element = dicom.dict["7FE00010"];
  const buffer = element?.Value?.[0];
  if (!(buffer instanceof ArrayBuffer) || element?.Value?.length !== 1) {
    throw new DeidError("format", "The instance has no native pixel data");
  }
  const { rows, columns, frames, samples, bytes, planar } = pixels;
  const frameSamples = rows * columns * samples;
  if (buffer.byteLength < frames * frameSamples * bytes) {
    throw new DeidError("format", "The pixel data is shorter than the image's size");
  }
  const fill = dicomFill(pixels);
  const view = new DataView(buffer);
  const write = (sample: number, value: number) => {
    if (bytes === 1) view.setUint8(sample, value & 0xff);
    else view.setUint16(sample * 2, value & 0xffff, true);
  };
  const spanList = [...spans(checked, columns, rows)];
  for (let frame = 0; frame < frames; frame++) {
    const base = frame * frameSamples;
    for (const [row, left, right] of spanList) {
      for (let column = left; column < right; column++) {
        const pixel = row * columns + column;
        for (let s = 0; s < samples; s++) {
          const at = planar ? base + s * rows * columns + pixel : base + pixel * samples + s;
          write(at, fill[s] ?? 0);
        }
      }
    }
  }
}

// --- PNG ---------------------------------------------------------------------------------------

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = new Map([
  [0, 1],
  [2, 3],
  [3, 1],
  [4, 2],
  [6, 4],
]);

interface PngChunk {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly data: Uint8Array;
}

function pngChunks(file: Uint8Array): PngChunk[] {
  if (!startsWith(file, PNG_SIGNATURE)) throw new DeidError("format", "Not a PNG file");
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const chunks: PngChunk[] = [];
  let at = PNG_SIGNATURE.length;
  while (at + 12 <= file.length) {
    const end = at + 12 + view.getUint32(at);
    if (end > file.length) throw new DeidError("format", "The PNG is truncated");
    const type = latin1(file.subarray(at + 4, at + 8));
    chunks.push({ type, start: at, end, data: file.subarray(at + 8, end - 4) });
    at = end;
    if (type === "IEND") break;
  }
  return chunks;
}

/** A PNG's header as masks need it. */
interface PngHeader {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colour: number;
  readonly channels: number;
}

function pngHeader(chunks: readonly PngChunk[]): PngHeader {
  const ihdr = chunks[0];
  if (ihdr?.type !== "IHDR" || ihdr.data.length !== 13)
    throw new DeidError("format", "Invalid IHDR");
  const view = new DataView(ihdr.data.buffer, ihdr.data.byteOffset, 13);
  const [depth = 0, colour = 0, , , interlace = 0] = ihdr.data.subarray(8);
  const channels = CHANNELS.get(colour) ?? 0;
  const layout = (detail: string) =>
    refused("layout", `Masks do not handle this PNG (${detail}). Convert it first.`);
  if (interlace !== 0) throw layout("interlaced");
  if (depth !== 8 && depth !== 16) throw layout(`${depth} bits per sample`);
  if (colour === 3 && depth !== 8) throw layout("palette of 16 bits");
  if (chunks.some(({ type }) => type === "acTL")) throw layout("animated");
  if (!channels) throw new DeidError("format", "Invalid IHDR");
  return { width: view.getUint32(0), height: view.getUint32(4), depth, colour, channels };
}

/** Why masks cannot be applied to a PNG; undefined when they can. */
export function pngMaskProblem(file: Uint8Array): MaskProblem | undefined {
  try {
    pngHeader(pngChunks(file));
    return undefined;
  } catch (error) {
    const problem = (error as { problem?: MaskProblem }).problem;
    if (problem) return problem;
    throw error;
  }
}

/** The palette index shown darkest (lowest luma), the lowest such index on ties. */
function darkestIndex(plte: Uint8Array | undefined): number {
  if (!plte || plte.length < 3) return 0;
  let best = 0;
  let bestLuma = Number.POSITIVE_INFINITY;
  for (let i = 0; i + 2 < plte.length; i += 3) {
    const luma = 299 * (plte[i] ?? 0) + 587 * (plte[i + 1] ?? 0) + 114 * (plte[i + 2] ?? 0);
    if (luma < bestLuma) {
      bestLuma = luma;
      best = i / 3;
    }
  }
  return best;
}

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** The raw samples of each row, its filter reversed (the filter bytes dropped). */
function unfilter(data: Uint8Array, height: number, stride: number, bpp: number): Uint8Array {
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = data[y * (stride + 1)];
    const line = data.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = raw.subarray(y * stride, (y + 1) * stride);
    const above = y > 0 ? raw.subarray((y - 1) * stride, y * stride) : undefined;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? (out[i - bpp] ?? 0) : 0;
      const b = above?.[i] ?? 0;
      const c = i >= bpp ? (above?.[i - bpp] ?? 0) : 0;
      const x = line[i] ?? 0;
      switch (filter) {
        case 0:
          out[i] = x;
          break;
        case 1:
          out[i] = x + a;
          break;
        case 2:
          out[i] = x + b;
          break;
        case 3:
          out[i] = x + ((a + b) >> 1);
          break;
        case 4:
          out[i] = x + paeth(a, b, c);
          break;
        default:
          throw new DeidError("format", `Invalid PNG filter ${filter}`);
      }
    }
  }
  return raw;
}

/**
 * Filters each row again, choosing per row the filter whose output has the smallest sum of
 * absolute values (the usual heuristic), so the rewritten file stays about as small.
 */
function refilter(raw: Uint8Array, height: number, stride: number, bpp: number): Uint8Array {
  const out = new Uint8Array(height * (stride + 1));
  const candidate = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const line = raw.subarray(y * stride, (y + 1) * stride);
    const above = y > 0 ? raw.subarray((y - 1) * stride, y * stride) : undefined;
    let bestFilter = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let filter = 0; filter <= 4; filter++) {
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? (line[i - bpp] ?? 0) : 0;
        const b = above?.[i] ?? 0;
        const c = i >= bpp ? (above?.[i - bpp] ?? 0) : 0;
        const x = line[i] ?? 0;
        const value =
          (filter === 0
            ? x
            : filter === 1
              ? x - a
              : filter === 2
                ? x - b
                : filter === 3
                  ? x - ((a + b) >> 1)
                  : x - paeth(a, b, c)) & 0xff;
        candidate[i] = value;
        score += value < 128 ? value : 256 - value;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filter;
        out[y * (stride + 1)] = filter;
        out.set(candidate, y * (stride + 1) + 1);
      }
    }
    out[y * (stride + 1)] = bestFilter;
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * A PNG with `masks` blacked out (opaque black, or a palette's darkest entry): its image data is
 * inflated, masked, filtered and deflated again into one IDAT chunk where the first one was;
 * every other chunk is copied. Masks are clipped to the image; none returns the file unchanged.
 * Fails with `DeidError("mask")` for PNGs masks cannot rewrite (interlaced, animated, or fewer
 * than 8 bits per sample).
 */
export function maskPng(file: Uint8Array, masks: readonly PixelRect[]): Uint8Array {
  const checked = checkedMasks(masks);
  if (checked.length === 0) return file;
  const chunks = pngChunks(file);
  const header = pngHeader(chunks);
  const { width, height, depth, colour, channels } = header;
  const bpp = (channels * depth) / 8;
  const stride = width * bpp;
  const idats = chunks.filter(({ type }) => type === "IDAT");
  if (idats.length === 0) throw new DeidError("format", "The PNG has no image data");
  const { bytes: inflated } = inflate(
    concat(idats.map(({ data }) => data)),
    height * (stride + 1),
    { keep: true },
  );
  if (!inflated || inflated.length !== height * (stride + 1)) {
    throw new DeidError("format", "The PNG's image data does not have the size IHDR implies");
  }
  const raw = unfilter(inflated, height, stride, bpp);
  const sampleBytes = depth / 8;
  const fill =
    colour === 3
      ? [darkestIndex(chunks.find(({ type }) => type === "PLTE")?.data)]
      : Array.from({ length: channels }, (_, s) =>
          (colour === 4 && s === 1) || (colour === 6 && s === 3) ? 0xffff : 0,
        );
  for (const [row, left, right] of spans(checked, width, height)) {
    for (let column = left; column < right; column++) {
      for (let s = 0; s < channels; s++) {
        const at = row * stride + column * bpp + s * sampleBytes;
        const value = fill[s] ?? 0;
        if (sampleBytes === 1) raw[at] = value & 0xff;
        else {
          raw[at] = (value >> 8) & 0xff;
          raw[at + 1] = value & 0xff;
        }
      }
    }
  }
  const data = deflate(refilter(raw, height, stride, bpp), { level: 9 });
  const parts: Uint8Array[] = [PNG_SIGNATURE];
  let written = false;
  for (const { type, start, end } of chunks) {
    if (type !== "IDAT") parts.push(file.subarray(start, end));
    else if (!written) {
      parts.push(chunk("IDAT", data));
      written = true;
    }
  }
  return concat(parts);
}
