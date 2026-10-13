export type DeidErrorCode =
  /** The profile is not one this library implements. */
  | "profile"
  /** An option is not one this library implements for the profile. */
  | "option"
  /** The UID secret is too short. */
  | "uid-key"
  /** The date shift is not a non-zero whole number of days within 100 years. */
  | "date-shift"
  /** The pseudonym cannot be a DICOM patient name and ID. */
  | "pseudonym"
  /** The file is not a valid file of its format, or uses a form this library does not support. */
  | "format"
  /**
   * Pixel masks cannot be applied without encoding the pixels again (compressed pixels, JPEG,
   * HEIC, video) or to this pixel layout (WP-93); or the masks are invalid.
   */
  | "mask";

export class DeidError extends Error {
  readonly code: DeidErrorCode;

  constructor(code: DeidErrorCode, message: string) {
    super(message);
    this.name = "DeidError";
    this.code = code;
  }
}
