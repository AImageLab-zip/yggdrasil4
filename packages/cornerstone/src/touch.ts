/**
 * Touch and stylus on a viewport (spec §12, tablets). Cornerstone's tools listen to touch events
 * of their own (`touchstart` on the viewport, then `touchmove` and `touchend` on the document), so
 * taking a pointer from them is not enough: while a drawing or painting tool is armed, a single
 * finger's touch events stop at the viewport and only the tool sees the finger, through its
 * pointer events. Two or more fingers go on to Cornerstone, which pans and zooms with them (the
 * viewers bind its Zoom tool, with panning, to two touch points), and the tool drops what the
 * first finger began. A pen's pressure scales the brush.
 */
import { useEffect, useRef } from "react";

/**
 * While `claims()` holds, single-finger touch events on `element` stop there, before
 * Cornerstone's listeners see them; touches of two fingers or more, and every `touchend`, go on.
 */
export function useTouchGuard(element: HTMLElement, claims: () => boolean): void {
  const current = useRef(claims);
  current.current = claims;
  useEffect(() => {
    const guard = (event: TouchEvent) => {
      if (event.touches.length < 2 && current.current()) event.stopImmediatePropagation();
    };
    const options = { capture: true, passive: true } as const;
    element.addEventListener("touchstart", guard, options);
    element.addEventListener("touchmove", guard, options);
    return () => {
      element.removeEventListener("touchstart", guard, options);
      element.removeEventListener("touchmove", guard, options);
    };
  }, [element]);
}

/** A light pen stroke paints at least this share of the brush's set diameter. */
export const MIN_PRESSURE_SCALE = 0.2;

/** What a pointer event says about pressure. */
export interface PressurePoint {
  readonly pointerType: string;
  /** 0 to 1; Pointer Events report 0.5 throughout while a device without pressure is pressed. */
  readonly pressure: number;
}

/**
 * The share of the brush's set diameter one pointer paints with, through one stroke. A pen that
 * reports pressure paints from `MIN_PRESSURE_SCALE` (the lightest touch) up to the set diameter
 * (full pressure), linearly; a mouse, a finger, and a pen that does not report pressure paint at
 * the set diameter. A pen is taken to report pressure once one of its events in the stroke reads
 * other than 0.5 (Pointer Events' value for "pressed, pressure unknown"), so a pen without it is
 * never painted at half size, and one with it is never painted at full size when it is not.
 */
export class StrokePressure {
  private reports = false;

  scale(point: PressurePoint): number {
    if (point.pointerType !== "pen" || !Number.isFinite(point.pressure)) return 1;
    if (point.pressure !== 0.5 && point.pressure > 0) this.reports = true;
    if (!this.reports) return 1;
    const pressure = Math.min(1, Math.max(0, point.pressure));
    return MIN_PRESSURE_SCALE + (1 - MIN_PRESSURE_SCALE) * pressure;
  }
}
