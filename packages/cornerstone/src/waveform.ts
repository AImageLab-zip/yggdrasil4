/**
 * The waveform viewer's geometry and display filters (WP-91), apart from React and the canvas so
 * they are unit-tested: where a time lies on screen at a paper speed, how a channel's values map
 * to its lane at a gain, how many samples a pixel column draws, which mark lies under the pointer,
 * and biquad filters (high-pass, low-pass, notch) applied for display only.
 */
import type { SignalWindow } from "@yggdrasil/deid/signal";

/** CSS pixels per millimetre (96 per inch), the scale paper speeds and gains are given in. */
export const PX_PER_MM = 96 / 25.4;

/** Paper speeds offered, in millimetres per second (25 is the ECG standard). */
export const SPEEDS = [5, 10, 25, 50, 100] as const;
/** Gains offered for voltage channels, in millimetres per millivolt (10 is the ECG standard). */
export const GAINS = [0.5, 1, 2.5, 5, 10, 20, 40] as const;

/** Seconds a CSS pixel covers at `speed` millimetres per second. */
export const secondsPerPixel = (speed: number) => 1 / (speed * PX_PER_MM);

/** A channel's values in millivolts per unit, for the units voltages come in; undefined otherwise. */
export function millivoltsPer(unit: string): number | undefined {
  switch (unit.trim().replace(/µ/g, "u")) {
    case "nV":
      return 1e-6;
    case "uV":
      return 1e-3;
    case "mV":
      return 1;
    case "V":
      return 1e3;
    default:
      return undefined;
  }
}

export interface Lane {
  readonly top: number;
  readonly height: number;
  /** The baseline (zero) in CSS pixels from the canvas' top. */
  readonly middle: number;
}

/** Channel lanes stacked down a canvas `height` pixels tall, `min` pixels at the least. */
export function lanes(count: number, height: number, min = 36): { lanes: Lane[]; height: number } {
  const each = Math.max(min, height / Math.max(1, count));
  return {
    lanes: Array.from({ length: count }, (_, i) => ({
      top: i * each,
      height: each,
      middle: i * each + each / 2,
    })),
    height: each * count,
  };
}

/**
 * The CSS pixels per unit of a channel: voltages at `gain` millimetres per millivolt; other units
 * scaled so the window's range fills most of the lane, `gain` / 10 times that.
 */
export function pixelsPerUnit(
  unit: string,
  gain: number,
  lane: Lane,
  range: readonly [number, number] | undefined,
): number {
  const mv = millivoltsPer(unit);
  if (mv !== undefined) return gain * PX_PER_MM * mv;
  const span = range ? Math.max(range[1] - range[0], 1e-9) : 1;
  return ((lane.height * 0.8) / span) * (gain / 10);
}

/** The smallest and largest finite values, or undefined for none. */
export function valueRange(values: Float32Array): [number, number] | undefined {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min <= max ? [min, max] : undefined;
}

/** The middle of a range, which a lane's baseline shows for non-voltage channels. */
export const centreOf = (range: readonly [number, number] | undefined) =>
  range ? (range[0] + range[1]) / 2 : 0;

/**
 * Per pixel column from `x0` (seconds `start` at x = 0, `spp` seconds a pixel), the smallest and
 * largest sample within it, NaN where it holds none; for drawing many samples a pixel.
 */
export function columns(
  window: SignalWindow,
  start: number,
  spp: number,
  width: number,
): { min: Float32Array; max: Float32Array } {
  const min = new Float32Array(width).fill(Number.NaN);
  const max = new Float32Array(width).fill(Number.NaN);
  const { values, rate } = window;
  for (let x = 0; x < width; x++) {
    const from = Math.max(0, Math.floor((start + x * spp - window.start) * rate));
    const to = Math.min(values.length, Math.floor((start + (x + 1) * spp - window.start) * rate));
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (let i = from; i < to; i++) {
      const value = values[i] ?? Number.NaN;
      if (!Number.isFinite(value)) continue;
      if (value < low) low = value;
      if (value > high) high = value;
    }
    if (low <= high) {
      min[x] = low;
      max[x] = high;
    }
  }
  return { min, max };
}

/** A mark as the viewer hit-tests it. */
export interface Placed {
  readonly start: number;
  readonly end: number;
  readonly channels?: readonly number[];
}

export type Hit = { readonly index: number; readonly part: "start" | "end" | "body" };

/**
 * The mark under the pointer at `time` on channel `channel`, `slack` seconds about: an event
 * (`start`), an interval's start or end edge, or inside an interval (`body`). Events and edges come
 * first; the nearest wins.
 */
export function hitMark(
  marks: readonly Placed[],
  time: number,
  channel: number | undefined,
  slack: number,
): Hit | undefined {
  let best: { hit: Hit; distance: number } | undefined;
  const consider = (hit: Hit, distance: number) => {
    if (distance <= slack && (!best || distance < best.distance)) best = { hit, distance };
  };
  marks.forEach((mark, index) => {
    if (mark.channels && (channel === undefined || !mark.channels.includes(channel))) return;
    if (mark.start === mark.end) {
      consider({ index, part: "start" }, Math.abs(time - mark.start));
      return;
    }
    consider({ index, part: "start" }, Math.abs(time - mark.start));
    consider({ index, part: "end" }, Math.abs(time - mark.end));
  });
  if (best) return best.hit;
  const inside = marks.findIndex(
    (mark) =>
      mark.start < mark.end &&
      time > mark.start &&
      time < mark.end &&
      !(mark.channels && (channel === undefined || !mark.channels.includes(channel))),
  );
  return inside >= 0 ? { index: inside, part: "body" } : undefined;
}

/** Display filters the reader may turn on. */
export interface Filters {
  /** High-pass corner in hertz (baseline wander), or 0 for none. */
  readonly highPass: number;
  /** Low-pass corner in hertz (muscle noise), or 0 for none. */
  readonly lowPass: number;
  /** Mains notch in hertz (50 or 60), or 0 for none. */
  readonly notch: number;
}

export const NO_FILTERS: Filters = { highPass: 0, lowPass: 0, notch: 0 };

interface Biquad {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
}

/** RBJ cookbook biquads (Q = 1/√2, the notch's Q = 30), normalized by a0. */
function biquad(kind: "high" | "low" | "notch", frequency: number, rate: number): Biquad {
  const w = (2 * Math.PI * frequency) / rate;
  const cos = Math.cos(w);
  const q = kind === "notch" ? 30 : Math.SQRT1_2;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  let b: [number, number, number];
  switch (kind) {
    case "high":
      b = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
      break;
    case "low":
      b = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
      break;
    case "notch":
      b = [1, -2 * cos, 1];
      break;
  }
  return { b0: b[0] / a0, b1: b[1] / a0, b2: b[2] / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

/**
 * A window filtered for display: each filter on, below the Nyquist frequency, run forward over
 * the samples (missing ones held at the last value). The stored recording never changes.
 */
export function filtered(window: SignalWindow, filters: Filters): SignalWindow {
  const nyquist = window.rate / 2;
  const stages: Biquad[] = [];
  if (filters.highPass > 0 && filters.highPass < nyquist) {
    stages.push(biquad("high", filters.highPass, window.rate));
  }
  if (filters.lowPass > 0 && filters.lowPass < nyquist) {
    stages.push(biquad("low", filters.lowPass, window.rate));
  }
  if (filters.notch > 0 && filters.notch < nyquist) {
    stages.push(biquad("notch", filters.notch, window.rate));
  }
  if (stages.length === 0) return window;
  let values = Float32Array.from(window.values);
  for (const { b0, b1, b2, a1, a2 } of stages) {
    const out = new Float32Array(values.length);
    // Start at rest on the first value, so a high-pass does not ring from a step at zero.
    const first = values.find((value) => Number.isFinite(value)) ?? 0;
    const settled = (b0 + b1 + b2) / (1 + a1 + a2);
    let x1 = first;
    let x2 = first;
    let y1 = Number.isFinite(settled) ? first * settled : 0;
    let y2 = y1;
    for (let i = 0; i < values.length; i++) {
      const raw = values[i] ?? Number.NaN;
      const x = Number.isFinite(raw) ? raw : x1;
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      out[i] = Number.isFinite(raw) ? y : Number.NaN;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
    }
    values = out;
  }
  return { start: window.start, rate: window.rate, values };
}

/** Grid steps in seconds for the time axis: the smallest at least `min` pixels apart. */
export function timeStep(spp: number, min = 60): number {
  for (const step of [0.04, 0.2, 0.5, 1, 2, 5, 10, 30, 60, 300, 600, 1800, 3600]) {
    if (step / spp >= min) return step;
  }
  return 3600;
}
