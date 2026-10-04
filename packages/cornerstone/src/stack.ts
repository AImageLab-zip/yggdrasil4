/**
 * Pure helpers of the stack viewer: the order of a series' images, the patient-orientation
 * letters at the canvas edges, the presentation an EXIF orientation asks for, the scale bar's
 * length and the window presets. No Cornerstone import, so they run in unit tests.
 */
import type { ViewerAsset } from "@yggdrasil/plugin-api";

export type Vec3 = readonly [number, number, number];

/** One image of a stack: an asset, and a frame (1-based) of a multi-frame DICOM instance. */
export interface StackImage {
  readonly assetId: string;
  readonly frame?: number;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * The images of a series in display order. DICOM instances are sorted by their position along
 * the slice normal (`specs/geometry/volume-v1.md` §3), then by Instance Number; other assets keep
 * the upload order. Multi-frame instances contribute one image per frame.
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
    const frames = asset.meta.dicom?.frames ?? 1;
    if (frames <= 1) return [{ assetId: asset.id }];
    return Array.from({ length: frames }, (_, i) => ({ assetId: asset.id, frame: i + 1 }));
  });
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
