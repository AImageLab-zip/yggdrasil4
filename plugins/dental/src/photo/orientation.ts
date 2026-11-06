/**
 * Turning a photo upright by its EXIF orientation, and the size of its thumbnail: pure functions
 * the viewer and the ingest worker share.
 */

/** The canvas transform that draws a `width` × `height` image upright for EXIF `orientation`. */
export function orientationTransform(
  orientation: number,
  width: number,
  height: number,
): { matrix: [number, number, number, number, number, number]; width: number; height: number } {
  const turned = orientation >= 5;
  const size = turned ? { width: height, height: width } : { width, height };
  const matrices: Record<number, [number, number, number, number, number, number]> = {
    1: [1, 0, 0, 1, 0, 0],
    2: [-1, 0, 0, 1, width, 0],
    3: [-1, 0, 0, -1, width, height],
    4: [1, 0, 0, -1, 0, height],
    5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, height, 0],
    7: [0, -1, -1, 0, height, width],
    8: [0, -1, 1, 0, 0, width],
  };
  return { matrix: matrices[orientation] ?? [1, 0, 0, 1, 0, 0], ...size };
}

/** The longest side of the picture the pipeline makes for a series' thumbnail. */
export const THUMBNAIL_SIDE = 256;

/** `width` × `height` scaled down so its longest side is at most `side` (never up). */
export function scaledSize(
  width: number,
  height: number,
  side: number = THUMBNAIL_SIDE,
): { width: number; height: number } {
  const scale = Math.min(1, side / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
