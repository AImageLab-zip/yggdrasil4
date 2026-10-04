// Conformance with Table E.1-1: a synthetic dataset holds every listed attribute, at the top level
// and inside an item of an unlisted sequence, and each must come out as its action requires
// under every option set.
import { type DicomDataset, type DicomElement, data } from "dcmjs";
import { describe, expect, it } from "vitest";
import { shiftDA, shiftDT } from "../src/dates.ts";
import {
  actionFor,
  type DeidOption,
  deidentify,
  remapUid,
  ruleFor,
  SUPPORTED_OPTIONS,
} from "../src/index.ts";
import { EXACT_RULES, firstVr, sample, UNLISTED_SEQUENCE, uidKey } from "./helpers.ts";

/** Attributes the profile writes itself after applying the table. */
const WRITTEN = new Set(["00100010", "00100020", "00120062", "00120063", "00120064", "00280303"]);
const TEXT = new Set(["AE", "CS", "LO", "LT", "PN", "SH", "ST", "UC", "UR", "UT"]);
const SHIFT = -400;

function syntheticDataset(): DicomDataset {
  const listed = Object.fromEntries(EXACT_RULES.map((rule) => [rule.tag, sample(rule)]));
  return {
    ...listed,
    "00090010": { vr: "LO", Value: ["ACME 1.0"] }, // private creator
    "00091010": { vr: "LO", Value: ["private value"] },
    "50000010": { vr: "US", Value: [2] }, // curve data (retired repeating group)
    "60003000": { vr: "OB", Value: [new Uint8Array(8).buffer] }, // overlay data
    "60024000": { vr: "LT", Value: ["overlay comment"] },
    "00280010": { vr: "US", Value: [64] }, // Rows: unlisted, kept
    [UNLISTED_SEQUENCE]: { vr: "SQ", Value: [{ ...listed }] },
  };
}

const optionSets: (readonly DeidOption[])[] = [
  [],
  ...SUPPORTED_OPTIONS.map((option) => [option]),
  SUPPORTED_OPTIONS,
];

describe.each(optionSets.map((options) => ({ options, name: options.join(", ") || "none" })))(
  "options: $name",
  ({ options }) => {
    it("applies Table E.1-1 to every listed attribute", async () => {
      const input = new data.DicomDict({});
      input.dict = syntheticDataset();
      const { dataset } = await deidentify(input, {
        profile: "ps3.15-basic",
        options,
        uidKey,
        dateShiftDays: SHIFT,
      });
      const nested = (dataset.dict[UNLISTED_SEQUENCE]?.Value ?? [])[0] as DicomDataset;
      expect(nested).toBeDefined();
      for (const [level, out] of [
        ["top", dataset.dict],
        ["nested", nested],
      ] as const) {
        for (const rule of EXACT_RULES) {
          if (level === "top" && WRITTEN.has(rule.tag)) continue;
          const where = `${level} ${rule.keyword} (${rule.tag})`;
          await expectAction(rule.tag, out[rule.tag], options, where);
        }
      }
      for (const tag of ["00090010", "00091010", "50000010", "60003000", "60024000"]) {
        expect(dataset.dict[tag], tag).toBeUndefined();
      }
      expect(dataset.dict["00280010"]?.Value).toEqual([64]);
    });
  },
);

async function expectAction(
  tag: string,
  out: DicomElement | undefined,
  options: readonly DeidOption[],
  where: string,
): Promise<void> {
  const rule = ruleFor(tag);
  if (!rule) throw new Error(`${tag} is not listed`);
  const original = sample(rule);
  const vr = firstVr(rule);
  let action = actionFor(rule, options);
  if (
    action === "C" &&
    !(vr === "SQ" || vr === "TM" || vr === "DA" || vr === "DT" || TEXT.has(vr))
  ) {
    action = actionFor(rule, []); // binary values cannot be cleaned: the Basic action applies
  }
  if (action === "X") {
    expect(out, where).toBeUndefined();
    return;
  }
  expect(out, where).toBeDefined();
  if (vr === "SQ") {
    const items = (out?.Value ?? []) as DicomDataset[];
    if (action === "Z") expect(items, where).toEqual([]);
    else {
      // The item is de-identified: Patient's Name emptied, unlisted Code Value kept.
      expect(items[0]?.["00100010"]?.Value, where).toEqual([]);
      expect(items[0]?.["00080100"]?.Value, where).toEqual(["CODE"]);
    }
    return;
  }
  // Vitest finds any two ArrayBuffers equal: compare their bytes.
  const bytes = (values: unknown[] | undefined) =>
    values?.map((v) => (v instanceof ArrayBuffer ? [...new Uint8Array(v)] : v));
  const value = bytes(out?.Value);
  switch (action) {
    case "Z":
      expect(value, where).toEqual([]);
      break;
    case "K":
      expect(value, where).toEqual(bytes(original.Value));
      break;
    case "D":
    case "U":
      if (vr === "UI") {
        expect(value, where).toEqual([await remapUid(uidKey, original.Value?.[0] as string)]);
      } else {
        expect(value?.length, where).toBe(1);
        expect(value, where).not.toEqual(bytes(original.Value));
      }
      break;
    case "C": {
      const text = original.Value?.[0] as string;
      if (vr === "DA") expect(value, where).toEqual([shiftDA(text, SHIFT)]);
      else if (vr === "DT") expect(value, where).toEqual([shiftDT(text, SHIFT)]);
      // Times stay, and these sample texts hold no word of a removed value.
      else expect(value, where).toEqual(original.Value);
      break;
    }
  }
}

describe("rules", () => {
  // Spot checks against the standard, independent of the generated table's format.
  const cases: [string, readonly DeidOption[], string][] = [
    ["PatientName", [], "Z"],
    ["PatientID", [], "D"],
    ["PatientBirthDate", [], "Z"],
    ["PatientBirthDate", ["retain-long-modified-dates"], "Z"],
    ["PatientSex", [], "Z"],
    ["PatientSex", ["retain-patient-chars"], "K"],
    ["PatientAge", [], "X"],
    ["PatientAge", ["retain-patient-chars"], "K"],
    ["PatientWeight", ["retain-patient-chars"], "K"],
    ["StudyInstanceUID", SUPPORTED_OPTIONS, "U"],
    ["SOPInstanceUID", [], "U"],
    ["StudyDate", [], "Z"],
    ["StudyDate", ["retain-long-modified-dates"], "C"],
    ["StudyTime", ["retain-long-modified-dates"], "C"],
    ["AccessionNumber", SUPPORTED_OPTIONS, "Z"],
    ["InstitutionName", [], "D"],
    ["InstitutionName", ["retain-institution-id"], "K"],
    ["StationName", ["retain-device-id"], "K"],
    ["DeviceSerialNumber", [], "D"],
    ["StudyDescription", [], "X"],
    ["StudyDescription", ["clean-descriptors"], "C"],
    ["ProtocolName", [], "D"],
    ["ReferringPhysicianName", SUPPORTED_OPTIONS, "Z"],
    ["OperatorsName", SUPPORTED_OPTIONS, "D"],
    ["CalibrationDate", ["retain-device-id", "retain-long-modified-dates"], "K"],
    ["Allergies", ["retain-patient-chars", "clean-descriptors"], "C"],
    ["ContentSequence", [], "D"],
    ["ReferencedImageSequence", [], "U"],
  ];
  const byKeyword = new Map(EXACT_RULES.map((rule) => [rule.keyword, rule]));

  it.each(cases)("%s with [%s] → %s", (keyword, options, expected) => {
    const rule = byKeyword.get(keyword);
    expect(rule).toBeDefined();
    if (rule) expect(actionFor(rule, options)).toBe(expected);
  });

  it("covers private attributes and repeating groups", () => {
    expect(ruleFor("00091010")?.basic).toBe("X");
    expect(ruleFor("7FE10010")?.basic).toBe("X");
    expect(ruleFor("60003000")?.keyword).toBe("OverlayData");
    expect(ruleFor("601E4000")?.keyword).toBe("OverlayComments");
    expect(ruleFor("50020010")?.keyword).toBe("CurveData");
    expect(ruleFor("00280010")).toBeUndefined();
    expect(ruleFor(UNLISTED_SEQUENCE)).toBeUndefined();
  });

  it("lists every attribute of the 2026c table once", () => {
    expect(EXACT_RULES.length).toBeGreaterThan(600);
    expect(new Set(EXACT_RULES.map((rule) => rule.tag)).size).toBe(EXACT_RULES.length);
  });
});
