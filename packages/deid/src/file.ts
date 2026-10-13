// What the non-DICOM formats return, and the random file names that replace original ones.

/**
 * A header field, chunk or segment that was removed (X), emptied (Z) or replaced with a fixed
 * value (D), for the review screen (spec §7 step 5). `field` is the format's own name for it,
 * never its value.
 */
export interface FieldChange {
  readonly field: string;
  readonly action: "X" | "Z" | "D";
}

export interface FileDeidResult {
  /** A new file; the input is not changed. */
  readonly bytes: Uint8Array;
  /** Risks left in the pixels: `photo` for photos and other camera or screen images. */
  readonly riskFlags: string[];
  readonly changes: FieldChange[];
}

export interface ImageDeidResult extends FileDeidResult {
  /**
   * The EXIF orientation (1–8) read before the metadata was removed, for viewers to apply; the
   * pixels are stored as captured.
   */
  readonly orientation?: number;
  /**
   * The image's size in pixels, from its header (PNG IHDR, JPEG start of frame, the HEIC primary
   * image's size, crop and rotation).
   */
  readonly width?: number;
  readonly height?: number;
}

/** Extensions kept on random names, longest first; a detached NRRD header becomes `.nrrd`. */
const EXTENSIONS: readonly (readonly [string, string])[] = [
  ["nii.gz", "nii.gz"],
  ["jpeg", "jpeg"],
  ["heic", "heic"],
  ["heif", "heic"],
  ["webm", "webm"],
  ["nhdr", "nrrd"],
  ["nrrd", "nrrd"],
  ["dcm", "dcm"],
  ["nii", "nii"],
  ["png", "png"],
  ["jpg", "jpg"],
  ["mp4", "mp4"],
  ["m4v", "mp4"],
  ["mov", "mov"],
  ["mkv", "mkv"],
  ["stl", "stl"],
  ["ply", "ply"],
  ["obj", "obj"],
];

/**
 * A random file name for a file of the given original name, keeping only a known extension.
 * Original names often hold patient names (spec §7), so nothing else of them survives.
 */
export function randomFileName(original: string): string {
  const lower = original.toLowerCase();
  const extension = EXTENSIONS.find(([from]) => lower.endsWith(`.${from}`))?.[1];
  return extension ? `${crypto.randomUUID()}.${extension}` : crypto.randomUUID();
}
