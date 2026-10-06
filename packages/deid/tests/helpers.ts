import { type DicomDataset, type DicomDict, type DicomElement, data } from "dcmjs";
import { type AnnexERule, importUidKey, RULES } from "../src/index.ts";

export const SECRET = new Uint8Array(32).map((_, i) => i * 7 + 1);
export const uidKey = await importUidKey(SECRET);

/**
 * The listed attributes with one tag, except repeating groups, private attributes and the command,
 * file meta and directory groups (0000, 0002, 0004), which never stay in a data set.
 */
export const EXACT_RULES = RULES.filter(
  (rule) => /^[0-9A-F]{8}$/.test(rule.tag) && !/^000[024]/.test(rule.tag),
);

/** An unlisted sequence, kept with its items de-identified. */
export const UNLISTED_SEQUENCE = "00082218"; // Anatomic Region Sequence

export const firstVr = (rule: AnnexERule) => rule.vr.split(" or ")[0] || "OB";

/** A recognisable value of the attribute's VR, unique to its tag. */
export function sample(rule: AnnexERule): DicomElement {
  const vr = firstVr(rule);
  const n = Number.parseInt(rule.tag, 16) % 100_000;
  switch (vr) {
    case "SQ":
      return {
        vr,
        Value: [
          {
            "00280002": { vr: "US", Value: [3] }, // Samples per Pixel: unlisted, kept
            "00100010": { vr: "PN", Value: [{ Alphabetic: "Nested^Name" }] }, // Z
          },
        ],
      };
    case "PN":
      return { vr, Value: [{ Alphabetic: `Family${n}^Given${n}` }] };
    case "DA":
      return { vr, Value: ["20200102"] };
    case "DT":
      return { vr, Value: ["20200102101010.5+0100"] };
    case "TM":
      return { vr, Value: ["101010"] };
    case "UI":
      return { vr, Value: [`1.2.826.0.1.${n}`] };
    case "AS":
      return { vr, Value: ["045Y"] };
    case "OB":
    case "OW":
    case "UN":
      return { vr, Value: [new Uint8Array([1, 2, 3, 4]).buffer] };
    case "DS":
    case "IS":
    case "US":
    case "SS":
    case "UL":
    case "SL":
    case "FL":
    case "FD":
      return { vr, Value: [7] };
    default:
      // Letters only: Clean Descriptors also matches runs of digits inside words.
      return {
        vr,
        Value: [`T${[...rule.tag].map((c) => "GHIJKLMNOPABCDEF"[parseInt(c, 16)]).join("")}`],
      };
  }
}

export function part10(dict: DicomDataset, syntax = "1.2.840.10008.1.2.1"): ArrayBuffer {
  const dicom = new data.DicomDict({
    "00020001": { vr: "OB", Value: [new Uint8Array([0, 1]).buffer] },
    "00020002": { vr: "UI", Value: ["1.2.840.10008.5.1.4.1.1.7"] },
    "00020003": { vr: "UI", Value: ["1.2.826.0.1.99"] },
    "00020010": { vr: "UI", Value: [syntax] },
  });
  dicom.dict = dict;
  return dicom.write();
}

export function dicomDict(dict: DicomDataset): DicomDict {
  return data.DicomMessage.readFile(part10(dict));
}
