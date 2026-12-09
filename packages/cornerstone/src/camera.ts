/**
 * A view's zoom and pan as the workspace's address keeps them (`ViewerView.zoom`, `pan`):
 * the zoom relative to the fitted image, the pan as the view's offset from its fitted centre in
 * world units along the canvas' axes, so both mean the same on a view of another size. Rounded
 * for short addresses: the zoom to a hundredth, the pan to a tenth.
 */
import type { Types } from "@cornerstonejs/core";

/** What the zoom and pan need of a Cornerstone viewport (stack and volume viewports have it). */
export interface CameraViewport {
  getZoom(): number;
  setZoom(zoom: number): void;
  getPan(): Types.Point2;
  setPan(pan: Types.Point2): void;
  canvasToWorld(point: Types.Point2): Types.Point3;
}

export interface ShownCamera {
  readonly zoom?: number;
  readonly pan?: readonly [number, number];
}

const hundredths = (value: number) => Math.round(value * 100) / 100;
const tenths = (value: number) => Math.round(value * 10) / 10;

/** World units per CSS pixel of the canvas. */
function worldPerPixel(viewport: CameraViewport): number {
  const [a, b] = [viewport.canvasToWorld([0, 0]), viewport.canvasToWorld([1, 0])];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * The zoom and pan rounded as the address keeps them: none of either while the image is fitted
 * and centred (to that rounding).
 */
export function roundedCamera(zoom: number, pan: readonly [number, number]): ShownCamera {
  const z = hundredths(zoom);
  // `+ 0` turns a rounded -0 into 0.
  const [x, y] = [tenths(pan[0]) + 0, tenths(pan[1]) + 0];
  return {
    ...(Number.isFinite(z) && z > 0 && z !== 1 && { zoom: z }),
    ...(Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0) && { pan: [x, y] }),
  };
}

/** The viewport's zoom and pan, rounded as the address keeps them. */
export function shownCamera(viewport: CameraViewport): ShownCamera {
  const unit = worldPerPixel(viewport);
  const [px = 0, py = 0] = viewport.getPan();
  return roundedCamera(viewport.getZoom(), unit > 0 ? [px * unit, py * unit] : [0, 0]);
}

/** Zooms and pans a fitted viewport as `camera` says (the caller renders). */
export function applyCamera(viewport: CameraViewport, camera: ShownCamera): void {
  const { zoom, pan } = camera;
  if (zoom !== undefined && Number.isFinite(zoom) && zoom > 0) viewport.setZoom(zoom);
  if (!pan) return;
  // After the zoom: the pan in canvas pixels depends on it.
  const unit = worldPerPixel(viewport);
  if (unit > 0 && pan.every(Number.isFinite)) viewport.setPan([pan[0] / unit, pan[1] / unit]);
}

/**
 * Mirrors `viewport` horizontally, or back. Not with `setViewPresentation`: Cornerstone's
 * `flip`, which it calls with the wanted state, toggles on `true` and ignores `false`, so it
 * never undoes a mirror. The camera's `flipHorizontal` is set from the state it reports.
 */
export function setMirrored(
  viewport: {
    getCamera(): { flipHorizontal?: boolean };
    setCamera(camera: { flipHorizontal: boolean }): void;
  },
  mirrored: boolean,
): void {
  if ((viewport.getCamera().flipHorizontal ?? false) !== mirrored) {
    viewport.setCamera({ flipHorizontal: mirrored });
  }
}

/** Whether `viewport` shows its image mirrored. */
export const isMirrored = (viewport: { getCamera(): { flipHorizontal?: boolean } }): boolean =>
  viewport.getCamera().flipHorizontal ?? false;
