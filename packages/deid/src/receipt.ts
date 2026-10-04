import type { DeidReceipt } from "@yggdrasil/specs";
import { type DeidOption, PROFILE, SUPPORTED_OPTIONS } from "./dicom.ts";
import { DeidError } from "./errors.ts";
import { STANDARD } from "./generated/rules.ts";
import { TOOL } from "./tool.ts";

/**
 * The version of this library's implementation of the profile. Increase it when the same input,
 * options and standard edition give a different result.
 */
export const PROFILE_VERSION = 1;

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
