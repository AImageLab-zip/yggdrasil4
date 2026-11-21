import type { Types } from "@cornerstonejs/core";
import { describe, expect, it } from "vitest";
import { applyCamera, type CameraViewport, roundedCamera, shownCamera } from "../src/camera.ts";

/** A viewport of `mm` world units per CSS pixel at zoom 1, panned in canvas pixels. */
function fake(mm: number): CameraViewport & { zoom: number; pan: Types.Point2 } {
  return {
    zoom: 1,
    pan: [0, 0],
    getZoom() {
      return this.zoom;
    },
    setZoom(zoom) {
      this.zoom = zoom;
    },
    getPan() {
      return this.pan;
    },
    setPan(pan) {
      this.pan = pan;
    },
    canvasToWorld([x, y]) {
      return [(x * mm) / this.zoom, (y * mm) / this.zoom, 7];
    },
  };
}

describe("the zoom and pan in the address", () => {
  it("leaves a fitted, centred view out and rounds the rest", () => {
    expect(roundedCamera(1.001, [0.04, -0.04])).toEqual({});
    expect(roundedCamera(2.3456, [12.345, -0.06])).toEqual({ zoom: 2.35, pan: [12.3, -0.1] });
    expect(shownCamera(fake(0.5))).toEqual({});
  });

  it("gives the same view back on a view of another size", () => {
    const shown = fake(0.5);
    shown.zoom = 2;
    shown.pan = [40, -20];
    const kept = shownCamera(shown);
    // 40 canvas pixels at 0.25 mm each.
    expect(kept).toEqual({ zoom: 2, pan: [10, -5] });
    // A larger view: fewer millimetres per pixel, so more pixels for the same pan.
    const other = fake(0.25);
    applyCamera(other, kept);
    expect(other.zoom).toBe(2);
    expect(other.pan).toEqual([80, -40]);
    expect(shownCamera(other)).toEqual(kept);
  });
});
