import type { DeidPixelCheck, DeidReceipt } from "@yggdrasil/specs";
import { type DeidOption, PROFILE, SUPPORTED_OPTIONS } from "./dicom.ts";
import { DeidError } from "./errors.ts";
import { STANDARD } from "./generated/rules.ts";
import { TOOL } from "./tool.ts";

/**
 * The version of this library's implementation of its profiles. Increase it when the same input,
 * profile, options and standard edition give a different result in any format (2: sequences
 * replaced as a whole and unlisted identifying attributes removed; 3: NRRD headers and text data
 * written again, JPEG and PNG allowlists tightened, Clean Descriptors matching more; 4: NRRD hex
 * data written as raw bytes, NIfTI pairs and multi-file NRRD joined; 5: the text of sequences an
 * option cleans is cleaned rather than removed, and free text that stays is always listed for
 * review; 6: a DICOM file's Extended Offset Table removed, since the writer lays its fragments out
 * anew; 7: the coded channel sources and sensitivity units of DICOM waveforms kept; 8: a decimal
 * or integer string kept from a private value read as UN written as the text it was, and attribute
 * tags read as UN kept).
 */
export const PROFILE_VERSION = 8;

/**
 * The receipt of a series de-identified with {@link deidentify} (`specs/deid/receipt-v1`), with
 * the risk flags of all its files.
 */
export function dicomReceipt(options: readonly string[], riskFlags: Iterable<string>): DeidReceipt {
  const supported: readonly string[] = SUPPORTED_OPTIONS;
  for (const option of options) {
    if (!supported.includes(option)) throw new DeidError("option", `Unsupported option ${option}`);
  }
  return {
    profile: { id: PROFILE, version: PROFILE_VERSION },
    options: SUPPORTED_OPTIONS.filter((option: DeidOption) => options.includes(option)),
    tool: { ...TOOL },
    standard: { name: "DICOM", edition: STANDARD.edition },
    riskFlags: [...new Set(riskFlags)].sort(),
  };
}

/**
 * The profiles that de-identify NIfTI, NRRD, JPEG and PNG: the modality's DICOM profile
 * (`ps3.15-basic`) also covers the other formats of its modality, and `strip-metadata` is for
 * images only. Their header clean-up has no options.
 */
export const FILE_PROFILES = [PROFILE, "strip-metadata"] as const;

/**
 * The receipt of a NIfTI, NRRD, JPEG or PNG series (`specs/deid/receipt-v1`), with the risk flags
 * of all its files. It names no format: the receipt is plaintext, the MIME type encrypted (spec §4).
 */
export function fileReceipt(profile: string, riskFlags: Iterable<string>): DeidReceipt {
  const profiles: readonly string[] = FILE_PROFILES;
  if (!profiles.includes(profile)) {
    throw new DeidError("profile", `Unsupported profile ${profile}`);
  }
  return {
    profile: { id: profile, version: PROFILE_VERSION },
    options: [],
    tool: { ...TOOL },
    riskFlags: [...new Set(riskFlags)].sort(),
  };
}

/** Where an uploader confirmed a flagged series' pixels (receipt 1.1's `pixelCheck.client`). */
export type PixelCheckClient = DeidPixelCheck["client"];

/**
 * `receipt` as uploaded (receipt 1.1): with the uploader's pixel confirmation when the series has
 * risk flags and `confirmed`, without one otherwise. A series with risk flags is uploaded only once
 * confirmed (spec §7 step 4), so a flagged receipt without it predates 1.1. `attested` (receipt
 * 1.2, the upload page only): confirmed with the upload's other flagged series, without its own
 * pixel preview.
 */
export function withPixelCheck(
  receipt: DeidReceipt,
  client: PixelCheckClient,
  confirmed: boolean,
  attested = false,
): DeidReceipt {
  const { pixelCheck: _, ...rest } = receipt;
  if (!confirmed || rest.riskFlags.length === 0) return rest;
  return {
    ...rest,
    pixelCheck: attested && client === "web" ? { client, attested: true } : { client },
  };
}
