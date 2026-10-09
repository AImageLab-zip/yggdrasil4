// Regression tests for the internal review's findings M4 and M5 (WP-41): identifying values that
// survived Basic Profile de-identification. Each probe plants recognisable tokens where the review
// found them and asserts that none occurs anywhere in the output file's bytes.
import type { DicomDataset } from "dcmjs";
import { describe, expect, it } from "vitest";
import {
  type DeidChange,
  type DeidSettings,
  deidentifyPart10,
  readPart10,
  SUPPORTED_OPTIONS,
} from "../src/index.ts";
import { part10, uidKey } from "./helpers.ts";

const code = (value: string, meaning: string): DicomDataset => ({
  "00080100": { vr: "SH", Value: [value] },
  "00080102": { vr: "SH", Value: ["99LOCAL"] },
  "00080104": { vr: "LO", Value: [meaning] },
});

/** One item, in implicit VR little endian, holding Patient's Name. */
function unknownItemBytes(name: string): ArrayBuffer {
  const value = new TextEncoder().encode(name.length % 2 ? `${name} ` : name);
  const element = new Uint8Array(8 + value.length);
  const view = new DataView(element.buffer);
  view.setUint16(0, 0x0010, true);
  view.setUint16(2, 0x0010, true);
  view.setUint32(4, value.length, true);
  element.set(value, 8);
  const item = new Uint8Array(8 + element.length);
  const itemView = new DataView(item.buffer);
  itemView.setUint16(0, 0xfffe, true);
  itemView.setUint16(2, 0xe000, true);
  itemView.setUint32(4, element.length, true);
  item.set(element, 8);
  return item.buffer;
}

const BASE: DicomDataset = {
  "00080016": { vr: "UI", Value: ["1.2.840.10008.5.1.4.1.1.7"] },
  "00080018": { vr: "UI", Value: ["1.2.826.0.1.99"] },
  "00080060": { vr: "CS", Value: ["OT"] },
  "00280010": { vr: "US", Value: [2] },
  "00280011": { vr: "US", Value: [2] },
};

/** [probe, attributes planted beside BASE, tokens that must not survive]. */
const PROBES: [string, DicomDataset, string[]][] = [
  [
    "ContentSequence with TextValue and a nested concept name",
    {
      "0040A730": {
        vr: "SQ",
        Value: [
          {
            "0040A040": { vr: "CS", Value: ["TEXT"] },
            "0040A010": { vr: "CS", Value: ["CONTAINS"] },
            "0040A043": { vr: "SQ", Value: [code("RPT01", "Report of Rossi")] },
            "0040A160": { vr: "UT", Value: ["Patient Mario Rossi, born 1970"] },
            "0040A730": {
              vr: "SQ",
              Value: [
                {
                  "0040A040": { vr: "CS", Value: ["PNAME"] },
                  "0040A043": { vr: "SQ", Value: [code("OBS02", "Observer Verdi")] },
                  "0040A123": { vr: "PN", Value: [{ Alphabetic: "Verdi^Giuseppe" }] },
                },
              ],
            },
          },
        ],
      },
    },
    ["Rossi", "Mario", "Verdi", "Giuseppe", "RPT01", "OBS02"],
  ],
  [
    "InstitutionCodeSequence",
    { "00080082": { vr: "SQ", Value: [code("POLI01", "Policlinico Sant'Orsola")] } },
    ["Policlinico", "POLI01", "Orsola"],
  ],
  [
    "OperatorIdentificationSequence with PersonIdentificationCodeSequence",
    {
      "00081072": {
        vr: "SQ",
        Value: [
          {
            "00401101": { vr: "SQ", Value: [code("EMP-777", "OPERATOR_BIANCHI")] },
            "00401102": { vr: "ST", Value: ["Via Emilia 1, Modena"] },
          },
        ],
      },
    },
    ["EMP-777", "BIANCHI", "Emilia"],
  ],
  [
    "GraphicAnnotationSequence, WaveformAnnotationSequence and VerifyingObserverSequence",
    {
      "00700001": {
        vr: "SQ",
        Value: [
          {
            "00700002": { vr: "CS", Value: ["LAYER1"] },
            "00700008": {
              vr: "SQ",
              Value: [{ "00700006": { vr: "ST", Value: ["Text by Dr Neri"] } }],
            },
          },
        ],
      },
      "0040B020": {
        vr: "SQ",
        Value: [{ "00700006": { vr: "ST", Value: ["Waveform note Gialli"] } }],
      },
      "0040A073": {
        vr: "SQ",
        Value: [
          {
            "0040A075": { vr: "PN", Value: [{ Alphabetic: "Bruni^Anna" }] },
            "0040A027": { vr: "LO", Value: ["Ospedale Bruni"] },
            "0040A030": { vr: "DT", Value: ["20240305101500"] },
          },
        ],
      },
    },
    ["Neri", "Gialli", "Bruni", "Anna", "Ospedale", "20240305"],
  ],
  [
    "overlay label and description",
    {
      "60000022": { vr: "LO", Value: ["Overlay of Rossi"] },
      "60001500": { vr: "LO", Value: ["LABEL_ROSSI"] },
      "60020022": { vr: "LO", Value: ["Second overlay Verdi"] },
    },
    ["Rossi", "Verdi"],
  ],
  [
    "an unknown standard tag as UN carrying an item with PatientName",
    { "00EE1000": { vr: "UN", Value: [unknownItemBytes("Rossi^Mario")] } },
    ["Rossi", "Mario"],
  ],
  [
    "group-0002 elements in the data set",
    {
      "00020016": { vr: "AE", Value: ["SRC_ROSSI"] },
      "00020102": { vr: "OB", Value: [new TextEncoder().encode("PRIV_VERDI").buffer] },
      "00041130": { vr: "CS", Value: ["FILESET_NERI"] },
    },
    ["SRC_ROSSI", "PRIV_VERDI", "FILESET_NERI"],
  ],
  [
    "the alternative-calendar dates",
    {
      "00100033": { vr: "LO", Value: ["5730 Tishri ROSSI"] },
      "00100034": { vr: "LO", Value: ["5790 Nisan ROSSI"] },
      "00100035": { vr: "CS", Value: ["HEBREW"] },
    },
    ["Tishri", "Nisan", "ROSSI"],
  ],
  [
    "DocumentAuthorTrial and other unlisted person names",
    {
      "0040A067": { vr: "PN", Value: [{ Alphabetic: "Author^Rossi" }] },
      "00140104": { vr: "PN", Value: [{ Alphabetic: "Reviewer^Verdi" }] },
      "00142006": { vr: "PN", Value: [{ Alphabetic: "Evaluator^Neri" }] },
    },
    ["Rossi", "Verdi", "Neri"],
  ],
  [
    "RequestingPhysicianIdentificationSequence",
    {
      "00321031": {
        vr: "SQ",
        Value: [
          {
            "00401101": { vr: "SQ", Value: [code("DOC-555", "Dottor Verdi")] },
            "00080104": { vr: "LO", Value: ["Requested by Gialli"] },
          },
        ],
      },
    },
    ["DOC-555", "Verdi", "Gialli"],
  ],
  [
    "unlisted dates, date-times and free text",
    {
      "00140102": { vr: "DA", Value: ["19700321"] }, // Secondary Review Date
      "0008041F": { vr: "DT", Value: ["19700321120000"] }, // Study Update DateTime
      "00189908": { vr: "UC", Value: ["Rossi fell from a ladder"] }, // Potential Reasons
      "00287FE0": { vr: "UR", Value: ["https://pacs.example/patient/ROSSI"] },
      "00081190": { vr: "UR", Value: ["https://pacs.example/studies/MRN-4242"] },
    },
    ["19700321", "Rossi", "ROSSI", "MRN-4242"],
  ],
];

const latin1 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("latin1");

/** Options that retain no identity the probes plant (institution or device). */
const OPTION_SETS: (readonly string[])[] = [
  [],
  ["clean-descriptors", "retain-long-modified-dates", "retain-patient-chars"],
  // No planted private attribute is in Table E.3.10-1 (WP-72).
  ["retain-safe-private", "clean-descriptors"],
];

describe.each(OPTION_SETS.map((options) => ({ options, name: options.join(", ") || "none" })))(
  "options: $name",
  ({ options }) => {
    const settings: DeidSettings = { profile: "ps3.15-basic", options, uidKey, pseudonym: "P-1" };

    it.each(PROBES)("removes %s", async (_, dict, tokens) => {
      const { bytes } = await deidentifyPart10(part10({ ...BASE, ...dict }), settings);
      const text = latin1(bytes);
      for (const token of tokens) expect(text, token).not.toContain(token);
      // Still a readable DICOM file that keeps the image attributes.
      const out = readPart10(bytes);
      expect(out.dict["00280010"]?.Value).toEqual([2]);
      expect(out.dict["00080060"]?.Value).toEqual(["OT"]);
    });
  },
);

describe("what de-identification reports for the review screen", () => {
  it("lists removed, emptied and replaced sequences once, not their contents", async () => {
    const dict = Object.assign({}, ...PROBES.map(([, planted]) => planted)) as DicomDataset;
    const { changes } = await deidentifyPart10(part10({ ...BASE, ...dict }), {
      profile: "ps3.15-basic",
      options: [],
      uidKey,
    });
    const at = (path: string) => changes.find((change: DeidChange) => change.path === path);
    expect(at("0040A730")).toEqual({ path: "0040A730", keyword: "ContentSequence", action: "D" });
    expect(at("00080082")?.action).toBe("Z"); // InstitutionCodeSequence
    expect(at("00081072")?.action).toBe("X"); // OperatorIdentificationSequence
    expect(at("0040B020")?.action).toBe("X"); // WaveformAnnotationSequence
    expect(changes.some((change) => change.path.startsWith("0040A730/"))).toBe(false);
    for (const [path, keyword] of [
      ["00321031", "RequestingPhysicianIdentificationSequence"],
      ["00100033", "PatientBirthDateInAlternativeCalendar"],
      ["0040A067", "DocumentAuthorTrial"],
      ["60001500", "OverlayLabel"],
      ["00020016", "SourceApplicationEntityTitle"],
      ["00EE1000", ""],
    ] as const) {
      expect(at(path), path).toEqual({ path, keyword, action: "X" });
    }
  });

  it("keeps every supported option's output free of the planted UN item", async () => {
    const { bytes } = await deidentifyPart10(
      part10({ ...BASE, "00EE1000": { vr: "UN", Value: [unknownItemBytes("Rossi^Mario")] } }),
      { profile: "ps3.15-basic", options: SUPPORTED_OPTIONS, uidKey },
    );
    expect(latin1(bytes)).not.toContain("Rossi");
  });
});
