/**
 * Helpers for types' extents and pairwise comparisons (1.6.0): what runs of time or frames
 * cover, how two readers' runs overlap, and how far apart their marked positions are. Pure
 * functions over plain numbers, so third-party types use them through `host().api`.
 */
import type { ExtentPart, LabelDistance, LabelOverlap } from "./annotation-type.ts";

/** A labelled run from `start` to `end` (`end` at or after `start`). */
export interface LabelledRange {
  readonly label: string;
  readonly start: number;
  readonly end: number;
}

/** A labelled position on one axis (a frame, a time). */
export interface LabelledPosition {
  readonly label: string;
  readonly at: number;
}

/** `ranges` merged where they touch or overlap, sorted by start. */
function union(ranges: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = [...ranges].sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

const lengthOf = (ranges: readonly (readonly [number, number])[]) =>
  ranges.reduce((sum, [start, end]) => sum + (end - start), 0);

/** Each label's ranges, as half-open spans (`inclusive`: whole units, so `end` + 1). */
function byLabel(
  ranges: readonly LabelledRange[],
  inclusive: boolean,
): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  for (const { label, start, end } of ranges) {
    const span: [number, number] = [start, inclusive ? end + 1 : end];
    const list = out.get(label);
    if (list) list.push(span);
    else out.set(label, [span]);
  }
  for (const [label, list] of out) out.set(label, union(list));
  return out;
}

/**
 * What each label's runs cover, overlaps counted once, in first-seen label order. `inclusive`
 * counts whole units (frames: a run from frame 3 to frame 3 covers one frame).
 */
export function rangeExtents(
  ranges: readonly LabelledRange[],
  unit: string,
  inclusive = false,
): ExtentPart[] {
  return [...byLabel(ranges, inclusive)].map(([label, spans]) => ({
    label,
    value: lengthOf(spans),
    unit,
  }));
}

/**
 * Per label either reader has, what each reader's runs cover and what both cover (temporal
 * IoU and Dice follow). A label one reader lacks covers nothing for them.
 */
export function rangeOverlaps(
  a: readonly LabelledRange[],
  b: readonly LabelledRange[],
  inclusive = false,
): LabelOverlap[] {
  const inA = byLabel(a, inclusive);
  const inB = byLabel(b, inclusive);
  const labels = [...new Set([...inA.keys(), ...inB.keys()])];
  return labels.map((label) => {
    const x = inA.get(label) ?? [];
    const y = inB.get(label) ?? [];
    let both = 0;
    let i = 0;
    let j = 0;
    while (i < x.length && j < y.length) {
      const [xs, xe] = x[i] as [number, number];
      const [ys, ye] = y[j] as [number, number];
      both += Math.max(0, Math.min(xe, ye) - Math.max(xs, ys));
      if (xe < ye) i += 1;
      else j += 1;
    }
    return { label, a: lengthOf(x), b: lengthOf(y), both };
  });
}

/** The distance from `value` to the nearest of `sorted` (ascending, not empty). */
function nearest(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((sorted[middle] as number) < value) low = middle + 1;
    else high = middle;
  }
  const after = sorted[low] as number;
  const before = low > 0 ? (sorted[low - 1] as number) : after;
  return Math.min(Math.abs(after - value), Math.abs(value - before));
}

/**
 * Per label either reader has, the mean distance from each position of either reader to the
 * nearest of the other's (symmetric, so a missed or an extra mark weighs on it); null when
 * only one reader has the label.
 */
export function positionDistances(
  a: readonly LabelledPosition[],
  b: readonly LabelledPosition[],
  unit: string,
): LabelDistance[] {
  const group = (positions: readonly LabelledPosition[]) => {
    const out = new Map<string, number[]>();
    for (const { label, at } of positions) {
      const list = out.get(label);
      if (list) list.push(at);
      else out.set(label, [at]);
    }
    for (const list of out.values()) list.sort((x, y) => x - y);
    return out;
  };
  const inA = group(a);
  const inB = group(b);
  const labels = [...new Set([...inA.keys(), ...inB.keys()])];
  return labels.map((label) => {
    const x = inA.get(label) ?? [];
    const y = inB.get(label) ?? [];
    if (x.length === 0 || y.length === 0) {
      return { label, distance: null, unit, a: x.length, b: y.length };
    }
    let sum = 0;
    for (const value of x) sum += nearest(y, value);
    for (const value of y) sum += nearest(x, value);
    return { label, distance: sum / (x.length + y.length), unit, a: x.length, b: y.length };
  });
}
