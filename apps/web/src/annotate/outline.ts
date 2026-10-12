/**
 * The outline of a slice mask (WP-86): what a polygon task keeps of an AI assist proposal. The
 * largest 4-connected region's outer boundary, along the pixels' edges (pixel centres are
 * integers, so the corners lie at half-integers), without repeated or collinear vertices.
 */

type Point = [number, number];

/** The pixels of the largest 4-connected region of `mask` (non-zero inside), or null. */
function largestRegion(mask: Uint8Array, width: number, height: number): Uint8Array | null {
  const label = new Int32Array(width * height);
  let best = 0;
  let bestSize = 0;
  let next = 0;
  const queue = new Int32Array(width * height);
  for (let start = 0; start < width * height; start++) {
    if (!mask[start] || label[start]) continue;
    next++;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    label[start] = next;
    while (head < tail) {
      const n = queue[head++] ?? 0;
      const x = n % width;
      const y = (n - x) / width;
      const visit = (m: number) => {
        if (mask[m] && !label[m]) {
          label[m] = next;
          queue[tail++] = m;
        }
      };
      if (x > 0) visit(n - 1);
      if (x < width - 1) visit(n + 1);
      if (y > 0) visit(n - width);
      if (y < height - 1) visit(n + width);
    }
    if (tail > bestSize) [best, bestSize] = [next, tail];
  }
  if (best === 0) return null;
  const region = new Uint8Array(width * height);
  for (let n = 0; n < region.length; n++) if (label[n] === best) region[n] = 1;
  return region;
}

function area(loop: readonly Point[]): number {
  let sum = 0;
  for (let n = 0; n < loop.length; n++) {
    const [x0, y0] = loop[n] ?? [0, 0];
    const [x1, y1] = loop[(n + 1) % loop.length] ?? [0, 0];
    sum += x0 * y1 - x1 * y0;
  }
  return sum / 2;
}

/** Drops vertices that lie on the line through their neighbours. */
function simplified(loop: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (let n = 0; n < loop.length; n++) {
    const [px, py] = loop[(n + loop.length - 1) % loop.length] ?? [0, 0];
    const [x, y] = loop[n] ?? [0, 0];
    const [nx, ny] = loop[(n + 1) % loop.length] ?? [0, 0];
    if ((x - px) * (ny - y) - (y - py) * (nx - x) !== 0) out.push([x, y]);
  }
  return out;
}

/**
 * The outer boundary of the largest region of a `width`×`height` mask (index `x + width·y`),
 * as pixel coordinates of its corners, not closed; null when the mask is empty.
 */
export function maskOutline(mask: Uint8Array, width: number, height: number): Point[] | null {
  const region = largestRegion(mask, width, height);
  if (!region) return null;
  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && region[x + width * y] === 1;
  // Directed edges between corner points (corner (cx, cy) lies at (cx − ½, cy − ½)), with the
  // region on the same side of every edge, so they chain into loops.
  const edges = new Map<string, Point[]>();
  const add = (from: Point, to: Point) => {
    const key = `${from[0]},${from[1]}`;
    const list = edges.get(key);
    if (list) list.push(to);
    else edges.set(key, [to]);
  };
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!inside(x, y)) continue;
      if (!inside(x, y - 1)) add([x + 1, y], [x, y]);
      if (!inside(x - 1, y)) add([x, y], [x, y + 1]);
      if (!inside(x, y + 1)) add([x, y + 1], [x + 1, y + 1]);
      if (!inside(x + 1, y)) add([x + 1, y + 1], [x + 1, y]);
    }
  }
  for (const list of edges.values()) count += list.length;
  let outer: Point[] | null = null;
  let outerArea = 0;
  while (count > 0) {
    const [startKey, firstTargets] = [...edges].find(([, list]) => list.length > 0) ?? [];
    if (startKey === undefined || !firstTargets) break;
    const start = startKey.split(",").map(Number) as Point;
    const loop: Point[] = [start];
    let at = start;
    for (;;) {
      const key = `${at[0]},${at[1]}`;
      const targets = edges.get(key);
      const to = targets?.pop();
      if (!to) break;
      count--;
      if (to[0] === start[0] && to[1] === start[1]) break;
      loop.push(to);
      at = to;
    }
    const size = Math.abs(area(loop));
    if (size > outerArea) [outer, outerArea] = [loop, size];
  }
  if (!outer) return null;
  return simplified(outer).map(([cx, cy]) => [cx - 0.5, cy - 0.5]);
}
