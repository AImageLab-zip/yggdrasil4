/**
 * The review's pixel tools (spec §7 step 4, WP-93), the parts without a page: what OCR found and
 * the masks drawn from it. Pixels and recognized text stay on the device, in memory.
 */
import type { PixelMask } from "@yggdrasil/plugin-api";

/** The most masks a series takes (`@yggdrasil/deid` `MAX_MASKS`). */
export const MAX_MASKS = 64;

/** A word OCR recognized, in the previewed image's pixels. */
export interface TextBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Tesseract's confidence, 0–100. */
  readonly confidence: number;
  readonly text: string;
  /** The line it belongs to: words of one line are masked together. */
  readonly line: string;
}

/** Words below this confidence are left out: noise in textures and gradients. */
const MIN_CONFIDENCE = 40;

/**
 * The words of Tesseract's TSV output (level 5 rows: level, page, block, paragraph, line, word,
 * left, top, width, height, confidence, text), scaled by `scale` (the recognized image was
 * reduced by it), without empty, punctuation-only or unsure words.
 */
export function wordsOfTsv(tsv: string, scale = 1): TextBox[] {
  const words: TextBox[] = [];
  for (const row of tsv.split("\n")) {
    const fields = row.split("\t");
    if (fields[0] !== "5" || fields.length < 12) continue;
    const [, page, block, paragraph, line, , left, top, width, height, confidence] = fields.map(
      (field) => Number(field),
    );
    const text = fields.slice(11).join("\t").trim();
    if (!/[\p{L}\p{N}]/u.test(text) || !((confidence ?? 0) >= MIN_CONFIDENCE)) continue;
    words.push({
      x: Math.floor((left ?? 0) * scale),
      y: Math.floor((top ?? 0) * scale),
      width: Math.max(1, Math.ceil((width ?? 0) * scale)),
      height: Math.max(1, Math.ceil((height ?? 0) * scale)),
      confidence: confidence ?? 0,
      text,
      line: `${page}.${block}.${paragraph}.${line}`,
    });
  }
  return words;
}

/** A mask clipped to a `width` × `height` image; undefined when nothing of it is inside. */
export function clipped(mask: PixelMask, width: number, height: number): PixelMask | undefined {
  const x = Math.max(0, Math.min(width, Math.round(mask.x)));
  const y = Math.max(0, Math.min(height, Math.round(mask.y)));
  const right = Math.max(x, Math.min(width, Math.round(mask.x + mask.width)));
  const bottom = Math.max(y, Math.min(height, Math.round(mask.y + mask.height)));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

/**
 * Masks over the words found: one per line (the words' union), grown by `pad` pixels, clipped to
 * the image.
 */
export function masksOfWords(
  words: readonly TextBox[],
  width: number,
  height: number,
  pad = 2,
): PixelMask[] {
  const lines = new Map<string, { left: number; top: number; right: number; bottom: number }>();
  for (const word of words) {
    const line = lines.get(word.line);
    const box = {
      left: word.x,
      top: word.y,
      right: word.x + word.width,
      bottom: word.y + word.height,
    };
    lines.set(
      word.line,
      line
        ? {
            left: Math.min(line.left, box.left),
            top: Math.min(line.top, box.top),
            right: Math.max(line.right, box.right),
            bottom: Math.max(line.bottom, box.bottom),
          }
        : box,
    );
  }
  return [...lines.values()].flatMap(({ left, top, right, bottom }) => {
    const mask = clipped(
      {
        x: left - pad,
        y: top - pad,
        width: right - left + 2 * pad,
        height: bottom - top + 2 * pad,
      },
      width,
      height,
    );
    return mask ? [mask] : [];
  });
}

/** `added` after `masks`, leaving out exact repeats, at most {@link MAX_MASKS} in all. */
export function withMasks(
  masks: readonly PixelMask[],
  added: readonly PixelMask[],
): readonly PixelMask[] {
  const key = ({ x, y, width, height }: PixelMask) => `${x} ${y} ${width} ${height}`;
  const seen = new Set(masks.map(key));
  const out = [...masks];
  for (const mask of added) {
    if (out.length >= MAX_MASKS) break;
    if (seen.has(key(mask))) continue;
    seen.add(key(mask));
    out.push(mask);
  }
  return out;
}

/**
 * Grey samples of RGBA pixels (Rec. 601 luma), reduced by a whole factor so that neither side
 * passes `maxSide` (each output pixel the mean of its block): what OCR reads. Returns the factor.
 */
export function greyForOcr(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  maxSide = 2400,
): { grey: Uint8Array; width: number; height: number; scale: number } {
  const scale = Math.max(1, Math.ceil(Math.max(width, height) / maxSide));
  const w = Math.max(1, Math.floor(width / scale));
  const h = Math.max(1, Math.floor(height / scale));
  const grey = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = ((y * scale + dy) * width + x * scale + dx) * 4;
          sum += 0.299 * (rgba[i] ?? 0) + 0.587 * (rgba[i + 1] ?? 0) + 0.114 * (rgba[i + 2] ?? 0);
        }
      }
      grey[y * w + x] = Math.round(sum / (scale * scale));
    }
  }
  return { grey, width: w, height: h, scale };
}

/** A binary PGM (P5) of grey samples: an image format Tesseract's Leptonica reads. */
export function pgm(grey: Uint8Array, width: number, height: number): Uint8Array {
  const header = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`);
  const out = new Uint8Array(header.length + grey.length);
  out.set(header);
  out.set(grey, header.length);
  return out;
}
