// What happens to standard attributes that neither Table E.1-1 nor the supplementary rules list
// (WP-41, internal review M5). PS3.15 warns that the table "may not be sufficient": new, retired
// and unknown attributes can identify too. So an unlisted attribute stays only when its VR cannot
// carry a name, a date or free text, or when rendering needs it (TECHNICAL_TEXT).
import type { OptionColumn } from "./generated/rules.ts";

/**
 * Unlisted LO and SH attributes that are kept, with the reason. They name equipment and image
 * encodings, never a person, a place or a date.
 */
export const TECHNICAL_TEXT: ReadonlyMap<string, string> = new Map([
  ["00080070", "Manufacturer: the series' acquisition summary; the vendor, not the device"],
  ["00081090", "Manufacturer's Model Name: the series' acquisition summary"],
  ["00181210", "Convolution Kernel: the series' acquisition summary; a reconstruction setting"],
  ["00209056", "Stack ID: orders the frames of enhanced multi-frame images"],
  ["00281054", "Rescale Type: the unit of rescaled pixel values (such as HU), for the viewers"],
]);

/** VRs whose unlisted attributes are removed: names, free text, addresses and URLs. */
const REMOVED_VRS = new Set(["AE", "LT", "PN", "ST", "UC", "UR", "UT"]);

/** A time of day (PS3.5 TM, or the older form with colons); anything else may hide a date. */
const TIME = /^(?:[01]\d|2[0-3])(?::?[0-5]\d(?::?(?:[0-5]\d|60)(?:\.\d{1,6})?)?)?$/;

/** Coded text: code values, scheme designators and versions, meanings, long and URN codes. */
const CODED_TEXT_VRS = new Set(["LO", "SH", "UC", "UR"]);

/**
 * The action for an unlisted attribute: K keeps it (a sequence is walked, its items de-identified),
 * X removes it, C shifts its dates (with Retain Longitudinal Modified Dates). Inside a sequence an
 * enabled option retains (`retained`), such as Institution Code Sequence with Retain Institution
 * Identity, its codes stay: they are the identity the option keeps.
 */
export function unlistedAction(
  tag: string,
  vr: string,
  values: readonly string[],
  options: readonly OptionColumn[],
  retained = false,
): "K" | "X" | "C" {
  if (retained && CODED_TEXT_VRS.has(vr)) return "K";
  // An unknown attribute's value cannot be read, so it cannot be checked: UN goes.
  if (vr === "UN" || REMOVED_VRS.has(vr)) return "X";
  if (vr === "LO" || vr === "SH") return TECHNICAL_TEXT.has(tag) ? "K" : "X";
  if (vr === "DA" || vr === "DT") return options.includes("retain-long-modified-dates") ? "C" : "X";
  if (vr === "TM") {
    return values.every((value) => value.trim() === "" || TIME.test(value.trim())) ? "K" : "X";
  }
  return "K";
}

/** Groups of the command set (0000), file meta information (0002) and directories (0004). */
export const NOT_IN_DATA_SETS = new Set(["0000", "0002", "0004"]);
