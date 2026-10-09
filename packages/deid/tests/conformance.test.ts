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
  RULES,
  remapUid,
  ruleFor,
  SUPPLEMENTARY_RULES,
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
      for (const tag of ["00090010", "00091010", "50000010", "60003000"]) {
        expect(dataset.dict[tag], tag).toBeUndefined();
      }
      // Clean Graphics keeps overlay comments, cleaned; the overlay's bitmap cannot be cleaned.
      expect(dataset.dict["60024000"]?.Value).toEqual(
        options.includes("clean-graphics") ? ["overlay comment"] : undefined,
      );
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
    else if (action === "D") {
      // One item of dummy values in the first item's shape.
      expect(items, where).toEqual([
        {
          "00100010": { vr: "PN", Value: [{ Alphabetic: "ANONYMIZED" }] },
          "00280002": { vr: "US", Value: [0] },
        },
      ]);
    } else {
      // The item is de-identified: Patient's Name emptied, unlisted Samples per Pixel kept.
      expect(items[0]?.["00100010"]?.Value, where).toEqual([]);
      expect(items[0]?.["00280002"]?.Value, where).toEqual([3]);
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
    // Composite codes on sequences: Z when offered, else X (WP-41, internal review M4).
    ["InstitutionCodeSequence", [], "Z"],
    ["InstitutionCodeSequence", ["retain-institution-id"], "K"],
    ["ReferencedStudySequence", [], "Z"],
    ["OperatorIdentificationSequence", [], "X"],
    ["WaveformAnnotationSequence", [], "X"],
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

describe("attributes no rule lists (WP-41)", () => {
  const settings = (options: readonly DeidOption[]) => ({
    profile: "ps3.15-basic",
    options,
    uidKey,
    dateShiftDays: SHIFT,
  });
  const unlisted: DicomDataset = {
    "00080070": { vr: "LO", Value: ["ACME"] }, // Manufacturer: technical, kept
    "00281054": { vr: "LO", Value: ["HU"] }, // Rescale Type: technical, kept
    "00280004": { vr: "CS", Value: ["MONOCHROME2"] },
    "00280030": { vr: "DS", Value: [0.5, 0.5] },
    "00189004": { vr: "CS", Value: ["PRODUCT"] }, // Content Qualification
    "00189073": { vr: "FD", Value: [2.5] }, // Acquisition Duration
    "00080016": { vr: "UI", Value: ["1.2.840.10008.5.1.4.1.1.2"] }, // SOP Class UID: kept
    "0008041F": { vr: "DT", Value: ["20200102101010"] }, // Study Update DateTime
    "00140102": { vr: "DA", Value: ["20200102"] }, // Secondary Review Date
    "00080401": { vr: "LT", Value: ["free text"] }, // Inventory Purpose
    "00140103": { vr: "TM", Value: ["19700101"] }, // Secondary Review Time, holding a date
    "00143077": { vr: "TM", Value: ["12:30:00"] }, // Time of Gain Calibration, older form: kept
    "00180024": { vr: "SH", Value: ["SITE A"] }, // Sequence Name
  };

  it("keeps technical values and removes names, dates and free text", async () => {
    const input = new data.DicomDict({});
    input.dict = { ...unlisted, [UNLISTED_SEQUENCE]: { vr: "SQ", Value: [unlisted] } };
    const { dataset, changes } = await deidentify(input, settings([]));
    const nested = (dataset.dict[UNLISTED_SEQUENCE]?.Value ?? [])[0] as DicomDataset;
    for (const out of [dataset.dict, nested]) {
      for (const tag of ["00080070", "00281054", "00280004", "00280030", "00189004", "00189073"]) {
        expect(out[tag]?.Value, tag).toEqual(unlisted[tag]?.Value);
      }
      expect(out["00080016"]?.Value).toEqual(unlisted["00080016"]?.Value);
      expect(out["00143077"]?.Value).toEqual(["12:30:00"]);
      for (const tag of ["0008041F", "00140102", "00080401", "00140103", "00180024"]) {
        expect(out[tag], tag).toBeUndefined();
      }
    }
    expect(changes).toContainEqual({
      path: "00140102",
      keyword: "SecondaryReviewDate",
      action: "X",
    });
    expect(changes).toContainEqual({
      path: `${UNLISTED_SEQUENCE}/0/00080401`,
      keyword: "InventoryPurpose",
      action: "X",
    });
  });

  it("shifts unlisted dates with Retain Longitudinal Modified Dates", async () => {
    const input = new data.DicomDict({});
    input.dict = { ...unlisted, "00080416": { vr: "DT", Value: ["not a date"] } };
    const { dataset } = await deidentify(input, settings(["retain-long-modified-dates"]));
    expect(dataset.dict["00140102"]?.Value).toEqual([shiftDA("20200102", SHIFT)]);
    expect(dataset.dict["0008041F"]?.Value).toEqual([shiftDT("20200102101010", SHIFT)]);
    expect(dataset.dict["00080416"]).toBeUndefined(); // Expiration DateTime: cannot be shifted
  });

  it("lists the supplementary rules with their keywords", () => {
    for (const [tag, keyword] of [
      ["00100033", "PatientBirthDateInAlternativeCalendar"],
      ["00100034", "PatientDeathDateInAlternativeCalendar"],
      ["0040A067", "DocumentAuthorTrial"],
      ["00321031", "RequestingPhysicianIdentificationSequence"],
      ["60001500", "OverlayLabel"],
      ["601E0022", "OverlayDescription"],
    ]) {
      expect(ruleFor(tag as string)?.keyword, tag).toBe(keyword);
      expect(ruleFor(tag as string)?.basic, tag).toBe("X");
    }
    for (const rule of SUPPLEMENTARY_RULES) {
      expect(
        RULES.some((listed) => listed.tag === rule.tag),
        rule.tag,
      ).toBe(false);
      expect(rule.reason, rule.tag).not.toBe("");
    }
  });
});

describe("sequences an option retains", () => {
  it("keep their codes, while the Basic Profile empties them", async () => {
    const institution = {
      vr: "SQ",
      Value: [
        {
          "00080100": { vr: "SH", Value: ["POLI01"] },
          "00080102": { vr: "SH", Value: ["99LOCAL"] },
          "00080104": { vr: "LO", Value: ["Policlinico"] },
          "00100010": { vr: "PN", Value: [{ Alphabetic: "Rossi^Mario" }] },
        },
      ],
    };
    const run = async (options: readonly DeidOption[]) => {
      const input = new data.DicomDict({});
      input.dict = { "00080082": institution };
      const { dataset } = await deidentify(input, { profile: "ps3.15-basic", options, uidKey });
      return dataset.dict["00080082"]?.Value as DicomDataset[];
    };
    expect(await run([])).toEqual([]);
    const [item] = await run(["retain-institution-id"]);
    expect(item?.["00080104"]?.Value).toEqual(["Policlinico"]);
    expect(item?.["00080100"]?.Value).toEqual(["POLI01"]);
    expect(item?.["00100010"]?.Value).toEqual([]); // the rules still apply inside
  });
});
