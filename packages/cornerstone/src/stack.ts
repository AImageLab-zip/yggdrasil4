/**
 * Pure helpers of the stack viewer: the order of a series' images, the patient-orientation
 * letters at the canvas edges, the presentation an EXIF orientation asks for, the scale bar's
 * length and the window presets. No Cornerstone import, so they run in unit tests.
 */
import type { ViewerAsset } from "@yggdrasil/plugin-api";
import { add, cross, dot, scaled, sub, type Vec3 } from "./geometry.ts";

export type { Vec3 };

/**
 * One image of a stack: an asset, and a frame (1-based) of a multi-frame DICOM instance or of a
 * video.
 */
export interface StackImage {
  readonly assetId: string;
  readonly frame?: number;
}

/**
 * The images of a series in display order. DICOM instances are sorted by their position along
 * the slice normal (`specs/geometry/volume-v1.md` §3), then by Instance Number; other assets keep
 * the upload order. Multi-frame instances and videos contribute one image per frame.
 */
export function stackImages(assets: readonly ViewerAsset[]): StackImage[] {
  const keyed = assets.map((asset, index) => {
    const dicom = asset.meta.dicom;
    const position = dicom?.imagePositionPatient;
    const iop = dicom?.imageOrientationPatient;
    const along =
      position && iop
        ? dot(position, cross([iop[0], iop[1], iop[2]], [iop[3], iop[4], iop[5]]))
        : undefined;
    return { asset, index, along, instance: dicom?.instanceNumber };
  });
  keyed.sort(
    (a, b) => compare(a.along, b.along) || compare(a.instance, b.instance) || a.index - b.index,
  );
  return keyed.flatMap(({ asset }) => {
    // A video's frames, and a multi-frame instance's.
    const frames = asset.meta.video?.frames ?? asset.meta.dicom?.frames ?? 1;
    if (frames <= 1) return [{ assetId: asset.id }];
    const images = Array.from({ length: frames }, (_, i) => ({ assetId: asset.id, frame: i + 1 }));
    // An enhanced multi-frame instance's frames by their position along the normal.
    const positions = asset.meta.dicom?.framePositions;
    const iop = asset.meta.dicom?.imageOrientationPatient;
    if (!positions || !iop || positions.length !== frames) return images;
    const normal = cross([iop[0], iop[1], iop[2]], [iop[3], iop[4], iop[5]]);
    const along = positions.map((p) => dot([p[0] ?? 0, p[1] ?? 0, p[2] ?? 0], normal));
    return images.sort(
      (a, b) => compare(along[a.frame - 1], along[b.frame - 1]) || a.frame - b.frame,
    );
  });
}

/**
 * A cine loop's timing: each frame's presentation time in seconds from the first, the
 * loop's duration, and whether the file states it (a video's track, or a DICOM instance's Frame
 * Time, Frame Time Vector or rate). Untimed frames are spaced at {@link ASSUMED_FRAME_RATE}.
 */
export interface Cine {
  readonly times: readonly number[];
  readonly duration: number;
  readonly timed: boolean;
}

/** Frames per second assumed for a multi-frame instance that states no timing. */
export const ASSUMED_FRAME_RATE = 30;

/**
 * The timing of a DICOM instance's frames (`entity-meta-v1` `frameTime`, `frameTimeVector`): a
 * vector of one value per frame places them (its first value, the time before frame 0, is
 * ignored), else the nominal frame time; a still has one frame at 0.
 */
export function dicomCine(
  dicom: { frames?: number; frameTime?: number; frameTimeVector?: readonly number[] } | undefined,
): Cine {
  const frames = Math.max(1, dicom?.frames ?? 1);
  const vector = dicom?.frameTimeVector;
  const nominal = dicom?.frameTime;
  if (vector && vector.length === frames && frames > 1) {
    const times: number[] = [0];
    for (let k = 1; k < frames; k++) times.push((times[k - 1] ?? 0) + (vector[k] ?? 0) / 1000);
    const step = nominal ?? vector[frames - 1] ?? 0;
    return { times, duration: (times[frames - 1] ?? 0) + step / 1000, timed: true };
  }
  const timed = frames > 1 && nominal !== undefined && nominal > 0;
  const step = timed ? (nominal as number) / 1000 : 1 / ASSUMED_FRAME_RATE;
  const times = Array.from({ length: frames }, (_, k) => k * step);
  return { times, duration: frames * step, timed };
}

/**
 * Whether a DICOM instance's frames are a clip to play (an ultrasound or angiography loop) rather
 * than slices: several frames that the instance does not place in space. A clip without a stated
 * timing plays at {@link ASSUMED_FRAME_RATE}.
 */
export function isClip(
  dicom: { frames?: number; framePositions?: readonly unknown[] } | undefined,
): boolean {
  return (dicom?.frames ?? 1) > 1 && !dicom?.framePositions?.length;
}

/** Ascending, with missing values last. */
function compare(a: number | undefined, b: number | undefined): number {
  if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? 1 : -1;
  return a - b;
}

/**
 * The patient direction an LPS vector points to, as DICOM letters (R/L, A/P, H/F rendered as
 * S/I), strongest first; components below `minimum` are left out.
 */
export function orientationLabel(vector: Vec3, minimum = 0.25): string {
  const letters: [number, string][] = [
    [vector[0], vector[0] < 0 ? "R" : "L"],
    [vector[1], vector[1] < 0 ? "A" : "P"],
    [vector[2], vector[2] < 0 ? "I" : "S"],
  ];
  return letters
    .filter(([value]) => Math.abs(value) >= minimum)
    .sort(([a], [b]) => Math.abs(b) - Math.abs(a))
    .map(([, letter]) => letter)
    .join("");
}

/** The letters at the four canvas edges, from the camera's up vector and view-plane normal. */
export function edgeLabels(viewUp: Vec3, viewPlaneNormal: Vec3) {
  // The normal points from the focal point towards the camera, so right = up × normal.
  const right = cross(viewUp, viewPlaneNormal);
  const flip = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  return {
    top: orientationLabel(viewUp),
    bottom: orientationLabel(flip(viewUp)),
    left: orientationLabel(flip(right)),
    right: orientationLabel(right),
  };
}

const OPPOSITE: Readonly<Record<string, string>> = {
  A: "P",
  P: "A",
  R: "L",
  L: "R",
  H: "F",
  F: "H",
};

/** DICOM's patient letters as the viewers draw them: head and feet are S and I. */
const shown = (letters: string) => letters.replaceAll("H", "S").replaceAll("F", "I");

/**
 * The letters at the four canvas edges of a projection image without Image Orientation
 * (Patient), from its Patient Orientation (0020,0020): `rows` is the direction towards the last
 * column, `columns` towards the last row. Each edge takes the image axis its screen direction
 * runs along most, so the camera's turns and flips (EXIF, a reset) are followed. `rowAxis` and
 * `columnAxis` are the world directions of the image's rows and columns (the image data's
 * direction), `viewUp` and `viewPlaneNormal` the camera's.
 */
export function patientOrientationEdges(
  [rows, columns]: readonly [string, string],
  rowAxis: Vec3,
  columnAxis: Vec3,
  viewUp: Vec3,
  viewPlaneNormal: Vec3,
) {
  const opposite = (letters: string) => [...letters].map((c) => OPPOSITE[c] ?? c).join("");
  const right = cross(viewUp, viewPlaneNormal);
  const label = (screen: Vec3) => {
    const alongRows = dot(screen, rowAxis);
    const alongColumns = dot(screen, columnAxis);
    const letters =
      Math.abs(alongRows) >= Math.abs(alongColumns)
        ? alongRows >= 0
          ? rows
          : opposite(rows)
        : alongColumns >= 0
          ? columns
          : opposite(columns);
    return shown(letters);
  };
  const flip = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  return {
    top: label(viewUp),
    bottom: label(flip(viewUp)),
    left: label(flip(right)),
    right: label(right),
  };
}

/** Where an image of a stack lies in patient space: its centre and its plane's normal. */
export interface StackPlane {
  readonly centre: Vec3;
  readonly normal: Vec3;
}

/**
 * The plane of each image of {@link stackImages}, from the asset metadata (position, orientation,
 * spacing, size; a multi-frame instance's frame positions); null when an image has none, so the
 * stack has no geometry and linked navigation goes by index.
 */
export function stackPlanes(
  assets: readonly ViewerAsset[],
  images: readonly StackImage[],
): StackPlane[] | null {
  const byId = new Map(assets.map((asset) => [asset.id, asset.meta.dicom] as const));
  const planes: StackPlane[] = [];
  for (const { assetId, frame } of images) {
    const dicom = byId.get(assetId);
    const iop = dicom?.imageOrientationPatient;
    const position = dicom?.framePositions
      ? dicom.framePositions[(frame ?? 1) - 1]
      : frame === undefined || (dicom?.frames ?? 1) <= 1
        ? dicom?.imagePositionPatient
        : undefined;
    if (!dicom || !iop || !position) return null;
    const row: Vec3 = [iop[0], iop[1], iop[2]];
    const column: Vec3 = [iop[3], iop[4], iop[5]];
    const [rowSpacing = 1, columnSpacing = 1] = dicom.pixelSpacing ?? [];
    const centre = add(
      add(position as Vec3, scaled(row, (((dicom.columns ?? 1) - 1) / 2) * columnSpacing)),
      scaled(column, (((dicom.rows ?? 1) - 1) / 2) * rowSpacing),
    );
    planes.push({ centre, normal: cross(row, column) });
  }
  return planes;
}

/** The image of a stack whose plane is nearest to a patient point (measured along its normal). */
export function nearestImage(planes: readonly StackPlane[], point: Vec3): number {
  let best = 0;
  let distance = Number.POSITIVE_INFINITY;
  for (const [index, { centre, normal }] of planes.entries()) {
    const d = Math.abs(dot(sub(point, centre), normal));
    if (d < distance - 1e-6) {
      best = index;
      distance = d;
    }
  }
  return best;
}

/** A place in a stack as a fraction (0 first, 1 last), for linked navigation by index. */
export const stackFraction = (index: number, count: number) =>
  count > 1 ? index / (count - 1) : 0;

/** The image of a stack of `count` at a fraction of its length. */
export const imageAtFraction = (fraction: number, count: number) =>
  Math.min(count - 1, Math.max(0, Math.round(fraction * (count - 1))));

export interface Presentation {
  /** Degrees, applied after the flip. */
  readonly rotation: number;
  readonly flipHorizontal: boolean;
}

/**
 * How to show an image stored with an EXIF orientation (1–8; TIFF 6.0): the stored pixels stay
 * the image's coordinates (selectors address them), the camera turns.
 */
export function exifPresentation(orientation = 1): Presentation {
  switch (orientation) {
    case 2:
      return { rotation: 0, flipHorizontal: true };
    case 3:
      return { rotation: 180, flipHorizontal: false };
    case 4:
      return { rotation: 180, flipHorizontal: true };
    case 5:
      return { rotation: 270, flipHorizontal: true };
    case 6:
      return { rotation: 90, flipHorizontal: false };
    case 7:
      return { rotation: 90, flipHorizontal: true };
    case 8:
      return { rotation: 270, flipHorizontal: false };
    default:
      return { rotation: 0, flipHorizontal: false };
  }
}

/**
 * A scale bar of a round length (1, 2 or 5 × 10ⁿ mm) no longer than `maxPixels` on screen, or
 * undefined when even 0.1 mm does not fit.
 */
export function scaleBar(mmPerPixel: number, maxPixels: number) {
  if (!(mmPerPixel > 0) || !(maxPixels > 0)) return undefined;
  const longest = mmPerPixel * maxPixels;
  let best: number | undefined;
  for (let exponent = -1; exponent <= 4; exponent++) {
    for (const step of [1, 2, 5]) {
      const mm = step * 10 ** exponent;
      if (mm <= longest) best = mm;
    }
  }
  return best === undefined ? undefined : { mm: best, pixels: best / mmPerPixel };
}

/**
 * The zoom as the corner text shows it, in percent: 100 is one image pixel (the smaller side of
 * a voxel) per CSS pixel, as "Actual size" shows it. Rounded to whole percent; undefined without
 * a size to compare.
 */
export function zoomPercent(pixelMm: number, mmPerPixel: number): number | undefined {
  if (!(pixelMm > 0) || !(mmPerPixel > 0)) return undefined;
  return Math.max(1, Math.round((pixelMm / mmPerPixel) * 100));
}

/**
 * The distance between neighbouring slices along a view's normal, in millimetres (Cornerstone's
 * spacing in the normal direction): a volume's `direction` (3x3, row by row) and `spacing`.
 * Rounded to two decimals; undefined for a degenerate normal.
 */
export function sliceThickness(
  direction: ArrayLike<number>,
  spacing: ArrayLike<number>,
  normal: readonly number[],
): number | undefined {
  const [x = 0, y = 0, z = 0] = normal;
  if (!(Math.hypot(x, y, z) > 0)) return undefined;
  let sum = 0;
  for (let axis = 0; axis < 3; axis++) {
    const along =
      (direction[axis * 3] ?? 0) * x +
      (direction[axis * 3 + 1] ?? 0) * y +
      (direction[axis * 3 + 2] ?? 0) * z;
    sum += (along * (spacing[axis] ?? 0)) ** 2;
  }
  const mm = Math.sqrt(sum) / Math.hypot(x, y, z);
  return mm > 0 ? Math.round(mm * 100) / 100 : undefined;
}

export interface WindowPreset {
  readonly id: string;
  /** Window centre and width, in modality units (Hounsfield units for CT). */
  readonly center: number;
  readonly width: number;
}

/** CT window presets (soft tissue, lung, bone, brain); other modalities have none. */
export function windowPresets(modality: string | undefined): readonly WindowPreset[] {
  if (modality !== "CT") return [];
  return [
    { id: "soft-tissue", center: 40, width: 400 },
    { id: "lung", center: -600, width: 1500 },
    { id: "bone", center: 400, width: 1800 },
    { id: "brain", center: 40, width: 80 },
  ];
}

/**
 * Whether a zoom level shows image pixels big enough that the viewer samples them by nearest
 * neighbour (spec §12): from two screen pixels per image pixel on.
 */
export const NEAREST_FROM = 2;
