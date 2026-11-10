/**
 * The volume rendering's look (spec §12): the scan in grey, as the slices show it, and the shown
 * labelmaps as surfaces in their labels' colours (`surfaces.ts`). Pure code: the viewer turns the
 * ramp into vtk transfer functions.
 */

/** A window of image values, as Cornerstone's `voiRange`. */
export interface ValueWindow {
  readonly lower: number;
  readonly upper: number;
}

/** How opaque the brightest values of the window are, per unit distance. */
export const SCAN_OPACITY = 0.35;
/** The distance, in millimetres, over which the scan reaches its ramp's opacity. */
export const SCAN_UNIT_DISTANCE = 25;

export interface GreyRamp {
  /** `[value, grey]` points, grey from 0 (black) to 1 (white). */
  readonly grey: readonly (readonly [number, number])[];
  /** `[value, opacity]` points. */
  readonly opacity: readonly (readonly [number, number])[];
}

/**
 * The scan's transfer functions for window `window`: black at its lower bound to white at its
 * upper one, as the slices map the same window, with no colour. Values below the window's centre
 * are clear and the opacity rises to `SCAN_OPACITY` at its upper bound, so the dense structures the
 * window shows bright are seen through what surrounds them (air, soft tissue under a bone window).
 * Values outside the window take the nearest bound's (the functions clamp).
 */
export function greyRamp(window: ValueWindow, opacity = SCAN_OPACITY): GreyRamp {
  const lower = Number.isFinite(window.lower) ? window.lower : 0;
  const upper = Number.isFinite(window.upper) && window.upper > lower ? window.upper : lower + 1;
  const centre = (lower + upper) / 2;
  return {
    grey: [
      [lower, 0],
      [upper, 1],
    ],
    opacity: [
      [lower, 0],
      [centre, 0],
      [upper, Math.min(1, Math.max(0, opacity))],
    ],
  };
}

/**
 * How opaque one label's surface is drawn: the layer's opacity (0 hides every mask), the label's
 * own share of it (0 hides the label), a reader's own masks fully and others' a little less. A shown label is never fainter than `MIN_SURFACE`: a surface needs to be seen
 * where the planes let the image show through.
 */
export function surfaceOpacity(layer: number, share = 1, own = true): number {
  const clamp = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  const shown = clamp(layer) * clamp(share);
  if (shown === 0) return 0;
  return Math.max(MIN_SURFACE, Math.min(1, (shown * (own ? 1 : OTHERS_SURFACE)) / SURFACE_FULL));
}

/** The faintest a shown label's surface is drawn. */
export const MIN_SURFACE = 0.6;
/** The layer's opacity at and above which a reader's own surfaces are fully opaque. */
export const SURFACE_FULL = 0.35;
/** Others' surfaces (a proposal, another reader's mask) against a reader's own. */
export const OTHERS_SURFACE = 0.9;

/** How the surfaces are lit: bright on every side, with a little shine to read their shape. */
export const SURFACE_LIGHT = { ambient: 0.45, diffuse: 0.75, specular: 0.2, specularPower: 20 };

/** `#RRGGBB` as red, green and blue from 0 to 1. */
export function rgbOf(color: string): [number, number, number] {
  const value = Number.parseInt(color.slice(1, 7), 16);
  if (!/^#[0-9a-fA-F]{6}/.test(color) || !Number.isFinite(value)) return [0.6, 0.6, 0.6];
  return [((value >> 16) & 0xff) / 255, ((value >> 8) & 0xff) / 255, (value & 0xff) / 255];
}
