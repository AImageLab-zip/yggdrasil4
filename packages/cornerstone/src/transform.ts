/**
 * Display transforms of pictures (WP-85, Yggdrasil 3 parity P7): crop, mirror and rotation, kept
 * in the series' metadata (`entity-meta-v1` `transforms`) and applied by turning the camera, never
 * the pixels. Shapes and masks stay in the stored image's pixel coordinates, so they follow.
 *
 * The transform acts on the image as displayed upright (its EXIF orientation applied): `mirror`
 * flips it left to right, `rotation` turns it clockwise about its centre onto the smallest
 * axis-aligned canvas that holds it, and `crop` keeps a rectangle of that canvas (pixels from its
 * top-left corner, `x` right and `y` down). Pixel edges are at whole numbers there; the stored
 * image's pixel coordinates (`PixelFrame`) put pixel centres at whole numbers, hence the half
 * pixel below.
 */
import type { PictureTransform } from "@yggdrasil/viewer-shell";
import type { Vec3 } from "./geometry.ts";
import type { PixelFrame, Vec2 } from "./shapes.ts";

/** A 2×2 matrix, row by row: `[a, b, c, d]` maps `[x, y]` to `[a x + b y, c x + d y]`. */
export type Mat2 = readonly [number, number, number, number];

const mul = ([a, b, c, d]: Mat2, [e, f, g, h]: Mat2): Mat2 => [
  a * e + b * g,
  a * f + b * h,
  c * e + d * g,
  c * f + d * h,
];
const apply = ([a, b, c, d]: Mat2, [x, y]: Vec2): Vec2 => [a * x + b * y, c * x + d * y];
/** The inverse of a rotation or reflection: its transpose. */
const transpose = ([a, b, c, d]: Mat2): Mat2 => [a, c, b, d];

/**
 * The EXIF orientation (1–8) as the map from the stored image to the upright one, in screen
 * coordinates (`y` down): 6 turns it 90° clockwise, 2 mirrors it, 5 transposes it.
 */
export function exifMatrix(orientation = 1): Mat2 {
  switch (orientation) {
    case 2:
      return [-1, 0, 0, 1];
    case 3:
      return [-1, 0, 0, -1];
    case 4:
      return [1, 0, 0, -1];
    case 5:
      return [0, 1, 1, 0];
    case 6:
      return [0, -1, 1, 0];
    case 7:
      return [0, -1, -1, 0];
    case 8:
      return [0, 1, -1, 0];
    default:
      return [1, 0, 0, 1];
  }
}

/** A clockwise turn on screen (`y` down) by `degrees`, exact at quarter turns. */
export function rotationMatrix(degrees: number): Mat2 {
  const turn = ((degrees % 360) + 360) % 360;
  const exact: Record<number, readonly [number, number]> = {
    0: [1, 0],
    90: [0, 1],
    180: [-1, 0],
    270: [0, -1],
  };
  const [cos, sin] = exact[turn] ?? [
    Math.cos((turn * Math.PI) / 180),
    Math.sin((turn * Math.PI) / 180),
  ];
  return [cos, -sin, sin, cos];
}

/** The part of a transform that turns or flips: rotation · mirror · EXIF. */
export function transformMatrix(transform: PictureTransform | undefined, orientation = 1): Mat2 {
  const mirror: Mat2 = transform?.mirror ? [-1, 0, 0, 1] : [1, 0, 0, 1];
  return mul(rotationMatrix(transform?.rotation ?? 0), mul(mirror, exifMatrix(orientation)));
}

/** A transform's map between the stored image and its canvas, both ways. */
export interface DisplayMap {
  /** Rotation and flips, from the stored image's axes to the canvas'. */
  readonly matrix: Mat2;
  /** The canvas' width and height (pixels): the turned image's bounding box. */
  readonly canvas: Vec2;
  /** What is shown: the crop, else the whole canvas. */
  readonly shown: { readonly x: number; readonly y: number; width: number; height: number };
  /** A stored image pixel position (centres at whole numbers) to canvas coordinates. */
  toCanvas(pixel: Vec2): Vec2;
  /** Canvas coordinates to the stored image's pixel position. */
  fromCanvas(point: Vec2): Vec2;
}

/** The map of `transform` on an image of `size` (columns, rows) with EXIF `orientation`. */
export function displayMap(
  transform: PictureTransform | undefined,
  size: Vec2,
  orientation = 1,
): DisplayMap {
  const matrix = transformMatrix(transform, orientation);
  const inverse = transpose(matrix);
  const [w, h] = size;
  const [a, b, c, d] = matrix;
  const canvas: Vec2 = [
    clean(Math.abs(a) * w + Math.abs(b) * h),
    clean(Math.abs(c) * w + Math.abs(d) * h),
  ];
  const crop = transform?.crop;
  return {
    matrix,
    canvas,
    shown: crop
      ? { x: crop.x, y: crop.y, width: crop.width, height: crop.height }
      : { x: 0, y: 0, width: canvas[0], height: canvas[1] },
    toCanvas: ([x, y]) => {
      const [u, v] = apply(matrix, [x + 0.5 - w / 2, y + 0.5 - h / 2]);
      return [u + canvas[0] / 2, v + canvas[1] / 2];
    },
    fromCanvas: ([u, v]) => {
      const [x, y] = apply(inverse, [u - canvas[0] / 2, v - canvas[1] / 2]);
      return [x + w / 2 - 0.5, y + h / 2 - 0.5];
    },
  };
}

/** Rounds away float noise (a quarter turn's cosine) without moving real values. */
function clean(value: number): number {
  return Math.round(value * 1e9) / 1e9;
}

/** The corners of the shown rectangle, clockwise from top-left, in stored pixel positions. */
export function shownCorners(map: DisplayMap): Vec2[] {
  const { x, y, width, height } = map.shown;
  return (
    [
      [x, y],
      [x + width, y],
      [x + width, y + height],
      [x, y + height],
    ] as const
  ).map((corner) => map.fromCanvas(corner));
}

/** A camera that shows a transform's rectangle, fitted to the viewport. */
export interface FittedCamera {
  readonly viewUp: Vec3;
  readonly viewPlaneNormal: Vec3;
  readonly focalPoint: Vec3;
  /** Half the viewport's height in world units. */
  readonly parallelScale: number;
}

/**
 * The camera that shows `map`'s rectangle (the crop, or the whole turned image) upright and
 * whole in a viewport of `aspect` (width / height): the screen's right and down are the canvas'
 * `x` and `y`, carried to the world through the image's pixel frame.
 */
export function fittedCamera(map: DisplayMap, pixels: PixelFrame, aspect: number): FittedCamera {
  const inverse = transpose(map.matrix);
  const origin = pixels.toWorld([0, 0]);
  const along = (step: Vec2): Vec3 => {
    const [x, y] = apply(inverse, step);
    const [wx, wy, wz] = pixels.toWorld([x, y]);
    return [wx - origin[0], wy - origin[1], wz - origin[2]];
  };
  const rightStep = along([1, 0]);
  const downStep = along([0, 1]);
  const right = unit(rightStep);
  const up = unit([-downStep[0], -downStep[1], -downStep[2]]);
  const { x, y, width, height } = map.shown;
  const centre = map.fromCanvas([x + width / 2, y + height / 2]);
  const halfHeight = (height * length(downStep)) / 2;
  const halfWidth = (width * length(rightStep)) / 2;
  return {
    viewUp: up,
    // The screen's right is up × normal for a VTK camera; so the normal is right × up.
    viewPlaneNormal: cross(right, up),
    focalPoint: pixels.toWorld(centre),
    parallelScale: Math.max(halfHeight, halfWidth / (aspect > 0 ? aspect : 1)),
  };
}

/** Whether a transform changes nothing (no turn, flip or crop). */
export function isIdentity(transform: PictureTransform | undefined): boolean {
  return !transform?.mirror && !(transform?.rotation ?? 0) && !transform?.crop;
}

/** The rotation in [0, 360), rounded to a thousandth of a degree. */
export function normalRotation(degrees: number): number {
  const turn = Math.round((((degrees % 360) + 360) % 360) * 1000) / 1000;
  return turn >= 360 ? 0 : turn;
}

/**
 * The transform after a further turn of `degrees` clockwise on screen. A crop is dropped: it was
 * a rectangle of the old canvas.
 */
export function turned(transform: PictureTransform | undefined, degrees: number): PictureTransform {
  return compact({
    mirror: transform?.mirror,
    rotation: normalRotation((transform?.rotation ?? 0) + degrees),
  });
}

/**
 * The transform after mirroring what is on screen, left to right (`horizontal`) or top to
 * bottom: the mirror toggles and the turn reverses (a top-to-bottom mirror is a left-to-right one
 * and a half turn). A crop is dropped.
 */
export function mirrored(
  transform: PictureTransform | undefined,
  axis: "horizontal" | "vertical",
): PictureTransform {
  const rotation = transform?.rotation ?? 0;
  return compact({
    mirror: !transform?.mirror,
    rotation: normalRotation(axis === "horizontal" ? -rotation : 180 - rotation),
  });
}

/** The transform with its turn set to `degrees` (a crop is dropped). */
export function withRotation(
  transform: PictureTransform | undefined,
  degrees: number,
): PictureTransform {
  return compact({ mirror: transform?.mirror, rotation: normalRotation(degrees) });
}

/**
 * The transform cropped to the rectangle between two canvas points, clamped to the canvas and
 * rounded to tenths of a pixel; unchanged when that rectangle is empty.
 */
export function cropped(
  transform: PictureTransform | undefined,
  map: DisplayMap,
  from: Vec2,
  to: Vec2,
): PictureTransform | undefined {
  const [cw, ch] = map.canvas;
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
  const tenth = (v: number) => Math.round(v * 10) / 10;
  const x0 = tenth(clamp(Math.min(from[0], to[0]), cw));
  const x1 = tenth(clamp(Math.max(from[0], to[0]), cw));
  const y0 = tenth(clamp(Math.min(from[1], to[1]), ch));
  const y1 = tenth(clamp(Math.max(from[1], to[1]), ch));
  if (x1 - x0 < 1 || y1 - y0 < 1) return undefined;
  return compact({
    ...transform,
    crop: { x: x0, y: y0, width: tenth(x1 - x0), height: tenth(y1 - y0) },
  });
}

/** The transform without its crop. */
export function uncropped(transform: PictureTransform | undefined): PictureTransform {
  return compact({ mirror: transform?.mirror, rotation: transform?.rotation });
}

/** Leaves out members at their defaults. */
function compact(transform: PictureTransform): PictureTransform {
  return {
    ...(transform.mirror && { mirror: true }),
    ...(transform.rotation && { rotation: transform.rotation }),
    ...(transform.crop && { crop: transform.crop }),
  };
}

function length([x, y, z]: Vec3): number {
  return Math.hypot(x, y, z);
}

function unit(v: Vec3): Vec3 {
  const n = length(v) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
