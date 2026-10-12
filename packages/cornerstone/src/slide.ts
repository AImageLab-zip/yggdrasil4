/**
 * The slide viewer's arithmetic (WP-88), free of the DOM: the camera over level-0 pixels, the
 * level a zoom shows, the tiles a view needs, and the decoders of uncompressed, LZW and Deflate
 * tiles (JPEG tiles go to the browser's `ImageDecoder`).
 */
import type { SlideAssetStructure } from "@yggdrasil/specs";

/**
 * Where the view looks: the level-0 image point at the canvas' centre (`cx`, `cy`, continuous,
 * the top-left pixel spanning [0, 1)) and the zoom in CSS pixels per level-0 pixel.
 */
export interface SlideCamera {
  readonly cx: number;
  readonly cy: number;
  readonly zoom: number;
}

/** The canvas' size in CSS pixels. */
export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

/** Farthest in: this many CSS pixels per level-0 pixel. */
export const MAX_ZOOM = 16;

/** The camera showing the whole slide, centred, with a small margin. */
export function fitCamera(slide: SlideAssetStructure, canvas: CanvasSize): SlideCamera {
  const zoom = Math.min(canvas.width / slide.width, canvas.height / slide.height) * 0.95;
  return { cx: slide.width / 2, cy: slide.height / 2, zoom: zoom > 0 ? zoom : 1 };
}

/** The farthest out a camera goes: the whole slide in a quarter of the canvas. */
export function minZoom(slide: SlideAssetStructure, canvas: CanvasSize): number {
  return Math.min(fitCamera(slide, canvas).zoom / 4, MAX_ZOOM);
}

/** Zooms by `factor` keeping the image point under canvas point `at` where it is. */
export function zoomAt(
  camera: SlideCamera,
  canvas: CanvasSize,
  factor: number,
  at: readonly [number, number],
  bounds: { readonly min: number; readonly max: number },
): SlideCamera {
  const zoom = Math.min(bounds.max, Math.max(bounds.min, camera.zoom * factor));
  const [x, y] = at;
  const ix = camera.cx + (x - canvas.width / 2) / camera.zoom;
  const iy = camera.cy + (y - canvas.height / 2) / camera.zoom;
  return {
    cx: ix - (x - canvas.width / 2) / zoom,
    cy: iy - (y - canvas.height / 2) / zoom,
    zoom,
  };
}

/** Moves the view by canvas pixels (a drag), keeping the slide's centre within the slide. */
export function pan(
  camera: SlideCamera,
  slide: SlideAssetStructure,
  dx: number,
  dy: number,
): SlideCamera {
  const clamp = (value: number, size: number) => Math.min(size, Math.max(0, value));
  return {
    ...camera,
    cx: clamp(camera.cx - dx / camera.zoom, slide.width),
    cy: clamp(camera.cy - dy / camera.zoom, slide.height),
  };
}

/** Canvas point → level-0 image point (continuous: pixel `i` spans [i, i + 1)). */
export function canvasToImage(
  camera: SlideCamera,
  canvas: CanvasSize,
  [x, y]: readonly [number, number],
): [number, number] {
  return [
    camera.cx + (x - canvas.width / 2) / camera.zoom,
    camera.cy + (y - canvas.height / 2) / camera.zoom,
  ];
}

export function imageToCanvas(
  camera: SlideCamera,
  canvas: CanvasSize,
  [u, v]: readonly [number, number],
): [number, number] {
  return [
    (u - camera.cx) * camera.zoom + canvas.width / 2,
    (v - camera.cy) * camera.zoom + canvas.height / 2,
  ];
}

/** Level-0 pixels per pixel of each level, along columns and rows. */
export function downsamples(slide: SlideAssetStructure): [number, number][] {
  return slide.levels.map(({ width, height }) => [slide.width / width, slide.height / height]);
}

/**
 * The level a zoom shows: the coarsest whose pixels are still no larger than a device pixel, so
 * the screen gets the detail it can show and no more (level 0 when zoomed past it).
 */
export function levelFor(slide: SlideAssetStructure, zoom: number, pixelRatio = 1): number {
  const wanted = 1 / (zoom * pixelRatio);
  let best = 0;
  downsamples(slide).forEach(([down], level) => {
    if (down <= wanted * 1.0001) best = level;
  });
  return best;
}

/** One tile of a level, and the level-0 rectangle it covers. */
export interface TileRef {
  readonly level: number;
  readonly column: number;
  readonly row: number;
  /** Level-0 image rectangle: left, top, width, height (clipped to the level). */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** The tile's pixels that lie in the level (edge tiles are padded): columns, rows. */
  readonly columns: number;
  readonly rows: number;
}

export const tileKey = ({ level, column, row }: Pick<TileRef, "level" | "column" | "row">) =>
  `${level}/${column}/${row}`;

/** The tiles of `level` a camera shows, nearest the centre first. */
export function visibleTiles(
  slide: SlideAssetStructure,
  level: number,
  camera: SlideCamera,
  canvas: CanvasSize,
): TileRef[] {
  const info = slide.levels[level];
  if (!info) return [];
  const [dx, dy] = downsamples(slide)[level] ?? [1, 1];
  const [left, top] = canvasToImage(camera, canvas, [0, 0]);
  const [right, bottom] = canvasToImage(camera, canvas, [canvas.width, canvas.height]);
  const columns = Math.ceil(info.width / info.tileWidth);
  const rows = Math.ceil(info.height / info.tileHeight);
  const span = (from: number, to: number, size: number, count: number) => [
    Math.max(0, Math.floor(from / size)),
    Math.min(count - 1, Math.floor(to / size)),
  ];
  const [c0, c1] = span(left / dx, right / dx, info.tileWidth, columns) as [number, number];
  const [r0, r1] = span(top / dy, bottom / dy, info.tileHeight, rows) as [number, number];
  const tiles: TileRef[] = [];
  for (let row = r0; row <= r1; row++) {
    for (let column = c0; column <= c1; column++) {
      tiles.push(tileRef(slide, level, column, row));
    }
  }
  const distance = (tile: TileRef) =>
    Math.hypot(tile.x + tile.width / 2 - camera.cx, tile.y + tile.height / 2 - camera.cy);
  return tiles.sort((a, b) => distance(a) - distance(b));
}

export function tileRef(
  slide: SlideAssetStructure,
  level: number,
  column: number,
  row: number,
): TileRef {
  const info = slide.levels[level];
  if (!info) throw new Error(`no level ${level}`);
  const [dx, dy] = downsamples(slide)[level] ?? [1, 1];
  const columns = Math.min(info.tileWidth, info.width - column * info.tileWidth);
  const rows = Math.min(info.tileHeight, info.height - row * info.tileHeight);
  return {
    level,
    column,
    row,
    x: column * info.tileWidth * dx,
    y: row * info.tileHeight * dy,
    width: columns * dx,
    height: rows * dy,
    columns,
    rows,
  };
}

/** Every tile of a level (the coarsest level's are fetched first, as the view's backdrop). */
export function allTiles(slide: SlideAssetStructure, level: number): TileRef[] {
  const info = slide.levels[level];
  if (!info) return [];
  const tiles: TileRef[] = [];
  for (let row = 0; row < Math.ceil(info.height / info.tileHeight); row++) {
    for (let column = 0; column < Math.ceil(info.width / info.tileWidth); column++) {
      tiles.push(tileRef(slide, level, column, row));
    }
  }
  return tiles;
}

/** A scale bar for the view: a round length in micrometres and its width in CSS pixels. */
export function slideScaleBar(
  mpp: number,
  zoom: number,
  maxPixels: number,
): { micrometres: number; pixels: number } | undefined {
  const perPixel = mpp / zoom;
  const most = perPixel * maxPixels;
  if (!(most > 0)) return undefined;
  const power = 10 ** Math.floor(Math.log10(most));
  const step = [5, 2, 1].map((m) => m * power).find((value) => value <= most) ?? power;
  return { micrometres: step, pixels: step / perPixel };
}

/** Decodes a TIFF LZW stream (MSB-first codes, early change), stopping at `expected` bytes. */
export function lzwDecode(input: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  // Each code: its prefix code, last byte, first byte and length (codes below 258 are bytes).
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  const lengths = new Int32Array(4096);
  for (let i = 0; i < 256; i++) {
    suffix[i] = i;
    first[i] = i;
    lengths[i] = 1;
  }
  let next = 258;
  let bits = 9;
  let length = 0;
  let previous = -1;
  let buffer = 0;
  let held = 0;
  let at = 0;
  /** Writes code `code`'s bytes at `length` (as many as fit), returning its count. */
  const emit = (code: number): number => {
    const count = lengths[code] ?? 0;
    let c = code;
    for (let i = count - 1; i >= 0; i--) {
      if (length + i < expected) out[length + i] = suffix[c] ?? 0;
      c = prefix[c] ?? 0;
    }
    length = Math.min(expected, length + count);
    return count;
  };
  while (length < expected) {
    while (held < bits && at < input.length) {
      buffer = ((buffer << 8) | (input[at++] ?? 0)) >>> 0;
      held += 8;
    }
    if (held < bits) break;
    const code = (buffer >>> (held - bits)) & ((1 << bits) - 1);
    held -= bits;
    buffer &= (1 << held) - 1;
    if (code === 257) break;
    if (code === 256) {
      next = 258;
      bits = 9;
      previous = -1;
      continue;
    }
    if (previous < 0) {
      if (code > 255) throw new Error("a corrupt LZW stream");
      emit(code);
      previous = code;
      continue;
    }
    if (code > next || next >= 4096) throw new Error("a corrupt LZW stream");
    const known = code < next;
    // The new entry: the previous code's bytes and the first byte of this code's (or of the
    // previous code's, when this code is the one being defined).
    const head = known ? (first[code] ?? 0) : (first[previous] ?? 0);
    prefix[next] = previous;
    suffix[next] = head;
    first[next] = first[previous] ?? 0;
    lengths[next] = (lengths[previous] ?? 0) + 1;
    next++;
    emit(code);
    previous = code;
    if (next >= (1 << bits) - 1 && bits < 12) bits++;
  }
  return out;
}

/** Undoes horizontal differencing (TIFF Predictor 2) of 8-bit samples, row by row. */
export function undoPredictor(
  data: Uint8Array,
  width: number,
  rows: number,
  samples: number,
): void {
  const stride = width * samples;
  for (let row = 0; row < rows; row++) {
    const start = row * stride;
    for (let i = samples; i < stride; i++) {
      const at = start + i;
      data[at] = ((data[at] ?? 0) + (data[at - samples] ?? 0)) & 0xff;
    }
  }
}

/** Interleaved 8-bit samples (grey, RGB or RGBA) as RGBA pixels. */
export function toRgba(
  data: Uint8Array,
  pixels: number,
  samples: number,
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    const at = i * samples;
    if (samples === 1) {
      const v = data[at] ?? 0;
      out[i * 4] = v;
      out[i * 4 + 1] = v;
      out[i * 4 + 2] = v;
    } else {
      out[i * 4] = data[at] ?? 0;
      out[i * 4 + 1] = data[at + 1] ?? 0;
      out[i * 4 + 2] = data[at + 2] ?? 0;
    }
    out[i * 4 + 3] = samples === 4 ? (data[at + 3] ?? 255) : 255;
  }
  return out;
}
