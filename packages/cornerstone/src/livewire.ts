/**
 * The magnetic stroke of the polygon redraw (a live wire, as Photoshop's magnetic lasso): the
 * cheapest 8-connected path through the image's pixels between the last anchor and the pointer,
 * where crossing a pixel costs less the stronger the image's edge there (Sobel gradient magnitude).
 *
 * The edge cost is computed once per image (and window, for grey images), off the main thread
 * (`edges.worker.ts`, `edgeSource.ts`), and kept as one byte per pixel: 12 MB for a 4000×3000
 * photo. Searches stay in a box around the anchor and the pointer, bounded in size.
 */

/** One byte per pixel: low on strong edges, high elsewhere. */
export interface EdgeCost {
  readonly width: number;
  readonly height: number;
  readonly cost: Uint8Array;
}

/** A pixel's column and row. */
export type Pixel = readonly [number, number];

/** How the values of a grey image are shown: its window, in modality values. */
export interface GreyWindow {
  readonly lower: number;
  readonly upper: number;
  /** Stored values to modality values (none when the pixels are scaled already). */
  readonly slope: number;
  readonly intercept: number;
}

/**
 * The image as shown, one byte per pixel: a colour image's luma (Rec. 601) of its own RGB values;
 * a grey image's modality values through its window (`window`; its range when none).
 */
export function lumaOf(
  data: ArrayLike<number>,
  width: number,
  height: number,
  window?: GreyWindow,
): Uint8Array {
  const count = width * height;
  const samples = Math.max(1, Math.round(data.length / Math.max(count, 1)));
  const out = new Uint8Array(count);
  if (samples >= 3) {
    for (let i = 0; i < count; i++) {
      const at = i * samples;
      out[i] = 0.299 * (data[at] ?? 0) + 0.587 * (data[at + 1] ?? 0) + 0.114 * (data[at + 2] ?? 0);
    }
    return out;
  }
  let lower = window?.lower;
  let upper = window?.upper;
  const slope = window?.slope ?? 1;
  const intercept = window?.intercept ?? 0;
  if (lower === undefined || upper === undefined || !(upper > lower)) {
    lower = Number.POSITIVE_INFINITY;
    upper = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < count; i++) {
      const value = (data[i] ?? 0) * slope + intercept;
      if (value < lower) lower = value;
      if (value > upper) upper = value;
    }
    if (!(upper > lower)) return out;
  }
  const scale = 255 / (upper - lower);
  for (let i = 0; i < count; i++) {
    const value = ((data[i] ?? 0) * slope + intercept - lower) * scale;
    out[i] = value <= 0 ? 0 : value >= 255 ? 255 : value;
  }
  return out;
}

/** The Sobel gradient magnitude at pixel `i` (not on the border) of a `width`-wide image. */
function sobel(luma: Uint8Array, i: number, width: number): number {
  const a = luma[i - width - 1] ?? 0;
  const b = luma[i - width] ?? 0;
  const c = luma[i - width + 1] ?? 0;
  const d = luma[i - 1] ?? 0;
  const f = luma[i + 1] ?? 0;
  const g = luma[i + width - 1] ?? 0;
  const h = luma[i + width] ?? 0;
  const k = luma[i + width + 1] ?? 0;
  const gx = c + 2 * f + k - a - 2 * d - g;
  const gy = g + 2 * h + k - a - 2 * b - c;
  return Math.sqrt(gx * gx + gy * gy);
}

/**
 * The edge cost of an image shown as `luma`: 255 × (1 − G / max G)², G the Sobel gradient
 * magnitude, so following an edge is cheap. Two passes (the maximum, then the cost) keep the
 * memory to the result's byte per pixel. The border costs the most.
 */
export function edgeCost(luma: Uint8Array, width: number, height: number): EdgeCost {
  const cost = new Uint8Array(width * height).fill(255);
  let max = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const g = sobel(luma, y * width + x, width);
      if (g > max) max = g;
    }
  }
  if (max > 0) {
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        const r = 1 - sobel(luma, i, width) / max;
        cost[i] = Math.round(255 * r * r);
      }
    }
  }
  return { width, height, cost };
}

/** What a step onto a pixel of cost `c` costs: never nothing, so paths stay short on an edge. */
const stepCost = (c: number) => 0.03 + c / 255;

/** The largest box (in pixels) one search covers; a longer jump goes straight. */
export const MAX_WIRE_PIXELS = 512 * 512;

/** A binary min-heap of node indices by distance, on typed arrays. */
class Heap {
  private keys = new Float64Array(1024);
  private values = new Int32Array(1024);
  size = 0;

  push(key: number, value: number): void {
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      this.keys = keys;
      const values = new Int32Array(this.size * 2);
      values.set(this.values);
      this.values = values;
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((this.keys[parent] ?? 0) <= key) break;
      this.keys[i] = this.keys[parent] ?? 0;
      this.values[i] = this.values[parent] ?? 0;
      i = parent;
    }
    this.keys[i] = key;
    this.values[i] = value;
  }

  pop(): number {
    const top = this.values[0] ?? 0;
    const last = --this.size;
    const key = this.keys[last] ?? 0;
    const value = this.values[last] ?? 0;
    let i = 0;
    for (;;) {
      const left = 2 * i + 1;
      if (left >= last) break;
      const right = left + 1;
      const child = right < last && (this.keys[right] ?? 0) < (this.keys[left] ?? 0) ? right : left;
      if ((this.keys[child] ?? 0) >= key) break;
      this.keys[i] = this.keys[child] ?? 0;
      this.values[i] = this.values[child] ?? 0;
      i = child;
    }
    this.keys[i] = key;
    this.values[i] = value;
    return top;
  }
}

const clampPixel = (map: EdgeCost, [x, y]: Pixel): Pixel => [
  Math.min(map.width - 1, Math.max(0, Math.round(x))),
  Math.min(map.height - 1, Math.max(0, Math.round(y))),
];

/**
 * The cheapest 8-connected path from pixel `from` to pixel `to` (both included) in the box around
 * them grown by `margin` pixels (Dijkstra), or null when that box exceeds `MAX_WIRE_PIXELS`.
 */
export function liveWire(map: EdgeCost, from: Pixel, to: Pixel, margin: number): Pixel[] | null {
  const { width, height, cost } = map;
  const [ax, ay] = clampPixel(map, from);
  const [bx, by] = clampPixel(map, to);
  const x0 = Math.max(0, Math.min(ax, bx) - margin);
  const y0 = Math.max(0, Math.min(ay, by) - margin);
  const x1 = Math.min(width - 1, Math.max(ax, bx) + margin);
  const y1 = Math.min(height - 1, Math.max(ay, by) + margin);
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  if (bw * bh > MAX_WIRE_PIXELS) return null;
  const id = (x: number, y: number) => (y - y0) * bw + (x - x0);
  const dist = new Float64Array(bw * bh).fill(Number.POSITIVE_INFINITY);
  const previous = new Int32Array(bw * bh).fill(-1);
  const done = new Uint8Array(bw * bh);
  const heap = new Heap();
  const source = id(ax, ay);
  const target = id(bx, by);
  dist[source] = 0;
  heap.push(0, source);
  while (heap.size > 0) {
    const u = heap.pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === target) break;
    const ux = (u % bw) + x0;
    const uy = Math.floor(u / bw) + y0;
    const du = dist[u] ?? 0;
    for (let dy = -1; dy <= 1; dy++) {
      const vy = uy + dy;
      if (vy < y0 || vy > y1) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const vx = ux + dx;
        if (vx < x0 || vx > x1) continue;
        const v = id(vx, vy);
        if (done[v]) continue;
        const next = du + stepCost(cost[vy * width + vx] ?? 255) * (dx && dy ? Math.SQRT2 : 1);
        if (next < (dist[v] ?? 0)) {
          dist[v] = next;
          previous[v] = u;
          heap.push(next, v);
        }
      }
    }
  }
  const path: Pixel[] = [];
  for (let v = target; v !== -1; v = previous[v] ?? -1) {
    path.push([(v % bw) + x0, Math.floor(v / bw) + y0]);
  }
  return path.reverse();
}

/** How a magnetic stroke searches and drops anchors, in image pixels. */
export interface WireOptions {
  /** How far around the anchor and the pointer a search looks. */
  readonly margin: number;
  /** Once the live part is longer than this many pixels, its start is fixed… */
  readonly anchorAfter: number;
  /** …up to this many pixels, where an anchor goes. */
  readonly keep: number;
}

/**
 * The live-wire options for a view showing `scale` screen pixels per image pixel: the search
 * reaches about 28 screen pixels around the stroke, and an anchor drops about every 45 screen
 * pixels once the live part is 70 long (the agreed sketch's values), within bounds in image
 * pixels so that zoomed far in or out the search stays useful and quick.
 */
export function wireOptions(scale: number): WireOptions {
  const s = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const anchorAfter = Math.round(Math.min(400, Math.max(16, 70 / s)));
  return {
    margin: Math.round(Math.min(64, Math.max(4, 28 / s))),
    anchorAfter,
    keep: Math.max(2, Math.round((anchorAfter * 45) / 70)),
  };
}

/**
 * A magnetic stroke in progress: the path fixed so far (from the start through every anchor) and
 * the live path from the last anchor to the pointer. Anchors drop by themselves as the path grows.
 */
export class Wire {
  /** The fixed path, from the start to the last anchor (included). */
  private readonly fixed: Pixel[];
  /** The anchors: the start, then each one dropped. */
  readonly anchors: Pixel[];
  private live: Pixel[] = [];

  constructor(
    private readonly map: EdgeCost,
    start: Pixel,
    private readonly options: WireOptions,
  ) {
    const first = clampPixel(map, start);
    this.fixed = [first];
    this.anchors = [first];
  }

  /** Follows the pointer to pixel `to`; the whole path after it. */
  extend(to: Pixel): Pixel[] {
    const from = this.fixed[this.fixed.length - 1] as Pixel;
    const live = liveWire(this.map, from, to, this.options.margin);
    if (!live) {
      // Too far for one search (a jump): straight there, and an anchor.
      const end = clampPixel(this.map, to);
      this.fixed.push(end);
      this.anchors.push(end);
      this.live = [];
      return this.path();
    }
    if (live.length > this.options.anchorAfter) {
      const cut = live.slice(1, this.options.keep + 1);
      this.fixed.push(...cut);
      this.anchors.push(cut[cut.length - 1] as Pixel);
      this.live = live.slice(this.options.keep + 1);
    } else {
      this.live = live.slice(1);
    }
    return this.path();
  }

  /** The fixed path and the live one. */
  path(): Pixel[] {
    return [...this.fixed, ...this.live];
  }
}
