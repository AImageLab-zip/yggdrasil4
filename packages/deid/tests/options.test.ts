// Conformance of the options WP-72 adds: Retain Safe Private (PS3.15 Table E.3.10-1), Clean
// Structured Content and Clean Graphics. Each case checks what the option keeps and what it still
// removes, and that without it the WP-41 behaviour stands (sequences replaced, private removed).
import { type DicomDataset, type DicomElement, data } from "dcmjs";
import { describe, expect, it } from "vitest";
import {
  type DeidChange,
  deidentify,
  deidentifyPart10,
  dicomReceipt,
  readPart10,
  remapUid,
  SAFE_PRIVATE,
} from "../src/index.ts";
import { part10, uidKey } from "./helpers.ts";

const BASE: DicomDataset = {
  "00080016": { vr: "UI", Value: ["1.2.840.10008.5.1.4.1.1.7"] },
  "00080018": { vr: "UI", Value: ["1.2.826.0.1.99"] },
  "00080060": { vr: "CS", Value: ["OT"] },
  "00100010": { vr: "PN", Value: [{ Alphabetic: "Rossi^Mario" }] },
  "00100020": { vr: "LO", Value: ["MRN4471"] },
  "00280010": { vr: "US", Value: [2] },
  "00280011": { vr: "US", Value: [2] },
};

const run = async (dict: DicomDataset, options: readonly string[]) => {
  const input = new data.DicomDict({});
  input.dict = { ...BASE, ...dict };
  return deidentify(input, { profile: "ps3.15-basic", options, uidKey, pseudonym: "P-1" });
};
const items = (element: DicomElement | undefined) => (element?.Value ?? []) as DicomDataset[];
const latin1 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("latin1");
const code = (value: string, scheme: string, meaning: string): DicomDataset => ({
  "00080100": { vr: "SH", Value: [value] },
  "00080102": { vr: "SH", Value: [scheme] },
  "00080104": { vr: "LO", Value: [meaning] },
});

describe("the generated Table E.3.10-1", () => {
  it("lists private attributes by group, creator and element, without opaque values", () => {
    expect(SAFE_PRIVATE.length).toBeGreaterThan(400);
    for (const row of SAFE_PRIVATE) {
      expect(Number.parseInt(row.group, 16) % 2, row.group).toBe(1);
      expect(row.element).toMatch(/^[0-9A-F]{2}$/);
      expect(["OB", "OW", "UN", ""]).not.toContain(row.vr);
    }
    expect(SAFE_PRIVATE).toContainEqual(
      expect.objectContaining({
        group: "7053",
        creator: "Philips PET Private Group",
        element: "00",
      }),
    );
  });
});

describe("Retain Safe Private", () => {
  const PRIVATE: DicomDataset = {
    // A block reserved for a creator Table E.3.10-1 lists.
    "70530010": { vr: "LO", Value: ["Philips PET Private Group"] },
    "70531000": { vr: "DS", Value: [0.00123] }, // SUV Factor: safe
    "70531009": { vr: "DS", Value: [1.5] }, // Activity Concentration Factor: safe
    "70531001": { vr: "LO", Value: ["Rossi unlisted"] }, // not listed: removed
    // The same elements in a block of another creator: removed with its creator.
    "70530011": { vr: "LO", Value: ["ACME ROSSI"] },
    "70531100": { vr: "DS", Value: [9.9] },
    // A listed element with a VR other than the table's: removed.
    "00190010": { vr: "LO", Value: ["GEMS_ACQU_01"] },
    "00191023": { vr: "LO", Value: ["Rossi table speed"] }, // listed as DS
    "0019109E": { vr: "LO", Value: ["FSE Rossi"] }, // Internal Pulse Sequence Name: cleaned
    // A listed UID: replaced like every UID.
    "00990010": { vr: "LO", Value: ["NQHeader"] },
    "00991002": { vr: "UI", Value: ["1.2.826.0.1.77"] }, // Analyzed Series UID
    // A listed sequence: walked, its attributes handled on their own merits.
    "20010010": { vr: "LO", Value: ["Philips Imaging DD 001"] },
    "2001105F": {
      vr: "SQ",
      Value: [
        {
          "00100010": { vr: "PN", Value: [{ Alphabetic: "Verdi^Anna" }] }, // Z
          "00280002": { vr: "US", Value: [1] }, // unlisted, kept
          "20010010": { vr: "LO", Value: ["Philips Imaging DD 001"] },
          "20011060": { vr: "SL", Value: [7] }, // MR Series Nr Of Stacks: kept
          "20011099": { vr: "LT", Value: ["Neri notes"] }, // not listed: removed
        },
      ],
    },
    "2001107D": { vr: "OW", Value: [new Uint8Array(4).buffer] }, // listed OW/OB: left out
  };

  it("keeps only listed attributes of their creator's block, with the listed VR", async () => {
    const { dataset, changes } = await run(PRIVATE, ["retain-safe-private"]);
    const out = dataset.dict;
    expect(out["70530010"]?.Value).toEqual(["Philips PET Private Group"]);
    expect(out["70531000"]?.Value).toEqual([0.00123]);
    expect(out["70531009"]?.Value).toEqual([1.5]);
    for (const tag of ["70531001", "70530011", "70531100", "00191023", "2001107D"]) {
      expect(out[tag], tag).toBeUndefined();
      expect(changes).toContainEqual({ path: tag, keyword: "", action: "X" });
    }
    // Text is cleaned like C: the removed patient's name goes.
    expect(out["0019109E"]?.Value).toEqual(["FSE X"]);
    expect(out["00190010"]?.Value).toEqual(["GEMS_ACQU_01"]);
    expect(out["00991002"]?.Value).toEqual([await remapUid(uidKey, "1.2.826.0.1.77")]);
    const [item] = items(out["2001105F"]);
    expect(item?.["00100010"]?.Value).toEqual([]);
    expect(item?.["00280002"]?.Value).toEqual([1]);
    expect(item?.["20011099"]).toBeUndefined();
  });

  it("removes every private attribute without the option", async () => {
    const { dataset } = await run(PRIVATE, []);
    expect(Object.keys(dataset.dict).filter((tag) => /^[0-9A-F]{3}[13579BDF]/.test(tag))).toEqual(
      [],
    );
  });

  it("reads safe values of implicit VR files as the listed VR", async () => {
    const bytes = part10(
      {
        ...BASE,
        "70530010": { vr: "LO", Value: ["Philips PET Private Group"] },
        "70531000": { vr: "DS", Value: ["0.50"] },
        "00190010": { vr: "LO", Value: ["GEMS_ACQU_01"] },
        "0019109E": { vr: "LO", Value: ["Rossi"] },
        "20010010": { vr: "LO", Value: ["Philips Imaging DD 001"] },
        "2001101B": { vr: "FL", Value: [2.5] }, // MR Series Prepulse Delay
        "20011060": { vr: "SL", Value: [-3] },
        "200110D0": { vr: "AT", Value: [0x00540080] }, // Frame Index Pointer
      },
      "1.2.840.10008.1.2",
    );
    const read = readPart10(bytes);
    expect(read.dict["70531000"]?.vr).toBe("UN");
    const result = await deidentifyPart10(bytes, {
      profile: "ps3.15-basic",
      options: ["retain-safe-private"],
      uidKey,
    });
    // The output keeps the implicit VR transfer syntax: check the data set it was written from.
    const out = result.dataset.dict;
    // A decimal string keeps its text (WP-106), checked as a number.
    expect(out["70531000"]?.Value).toEqual(["0.50"]);
    expect(latin1(result.bytes)).toContain("0.50");
    expect(out["2001101B"]?.Value).toEqual([2.5]);
    expect(out["20011060"]?.Value).toEqual([-3]);
    // An attribute tag read as UN is kept as the tag (WP-106).
    expect(out["200110D0"]).toEqual({ vr: "AT", Value: [0x00540080] });
    expect(out["0019109E"]?.Value).toEqual(["X"]);
    expect(latin1(result.bytes)).not.toContain("Rossi");
  });

  it("is recorded in the receipt and the method code sequence", async () => {
    const { dataset } = await run({}, ["retain-safe-private"]);
    const codes = items(dataset.dict["00120064"]).map((item) => item["00080100"]?.Value?.[0]);
    expect(codes).toEqual(["113100", "113111"]);
    expect(dicomReceipt(["retain-safe-private"], []).options).toEqual(["retain-safe-private"]);
  });
});

describe("Clean Structured Content", () => {
  const CONTENT: DicomDataset = {
    "0040A730": {
      vr: "SQ",
      Value: [
        {
          "0040A010": { vr: "CS", Value: ["CONTAINS"] },
          "0040A040": { vr: "CS", Value: ["TEXT"] },
          "0040A043": { vr: "SQ", Value: [code("121071", "DCM", "Finding")] },
          "0040A160": { vr: "UT", Value: ["Mass seen; Rossi informed (MRN4471)"] },
        },
        {
          "0040A010": { vr: "CS", Value: ["CONTAINS"] },
          "0040A040": { vr: "CS", Value: ["NUM"] },
          "0040A043": { vr: "SQ", Value: [code("410668003", "SCT", "Length")] },
          "0040A300": {
            vr: "SQ",
            Value: [
              {
                "004008EA": { vr: "SQ", Value: [code("mm", "UCUM", "millimeter")] },
                "0040A30A": { vr: "DS", Value: [12.5] },
              },
            ],
          },
        },
        {
          "0040A040": { vr: "CS", Value: ["PNAME"] },
          "0040A123": { vr: "PN", Value: [{ Alphabetic: "Verdi^Giuseppe" }] }, // D
        },
        {
          "0040A040": { vr: "CS", Value: ["CONTAINER"] },
          "0040A050": { vr: "CS", Value: ["SEPARATE"] },
          "0040A730": {
            vr: "SQ",
            Value: [
              {
                "0040A040": { vr: "CS", Value: ["CODE"] },
                "0040A168": { vr: "SQ", Value: [code("T-04000", "SRT", "Breast of Rossi")] },
              },
            ],
          },
        },
      ],
    },
    "00400555": {
      // Acquisition Context Sequence: X/Z in the Basic Profile.
      vr: "SQ",
      Value: [
        {
          "0040A040": { vr: "CS", Value: ["NUM"] },
          "0040A043": { vr: "SQ", Value: [code("122130", "DCM", "Dose Image")] },
          "0040A30A": { vr: "DS", Value: [3] },
        },
      ],
    },
  };

  it("keeps coded and numeric content and cleans its text", async () => {
    const { dataset, changes } = await run(CONTENT, ["clean-structured-content"]);
    const [text, num, pname, container] = items(dataset.dict["0040A730"]);
    expect(text?.["0040A040"]?.Value).toEqual(["TEXT"]);
    expect(items(text?.["0040A043"])[0]).toEqual(code("121071", "DCM", "Finding"));
    expect(text?.["0040A160"]?.Value).toEqual(["Mass seen; X informed (X)"]);
    const [measured] = items(num?.["0040A300"]);
    expect(measured?.["0040A30A"]?.Value).toEqual([12.5]);
    expect(items(measured?.["004008EA"])[0]).toEqual(code("mm", "UCUM", "millimeter"));
    // Listed attributes keep their actions: the person name is replaced.
    expect(pname?.["0040A123"]?.Value).toEqual([{ Alphabetic: "ANONYMIZED" }]);
    const [nested] = items(container?.["0040A730"]);
    expect(items(nested?.["0040A168"])[0]?.["00080104"]?.Value).toEqual(["Breast of X"]);
    const [context] = items(dataset.dict["00400555"]);
    expect(context?.["0040A30A"]?.Value).toEqual([3]);
    // The review screen lists the cleaned text.
    expect(changes).toContainEqual<DeidChange>({
      path: "0040A730/0/0040A160",
      keyword: "TextValue",
      action: "C",
      value: "Mass seen; X informed (X)",
    });
  });

  it("lists free text that stays for review, even when nothing was scrubbed", async () => {
    const { changes } = await run(
      {
        "0040A730": {
          vr: "SQ",
          Value: [{ "0040A160": { vr: "UT", Value: ["Seen by Dr Bianchi"] } }],
        },
      },
      ["clean-structured-content"],
    );
    expect(changes).toContainEqual<DeidChange>({
      path: "0040A730/0/0040A160",
      keyword: "TextValue",
      action: "C",
      value: "Seen by Dr Bianchi",
    });
  });

  it("replaces the content without the option", async () => {
    const { dataset } = await run(CONTENT, []);
    const [dummy] = items(dataset.dict["0040A730"]);
    expect(items(dataset.dict["0040A730"])).toHaveLength(1);
    expect(dummy?.["0040A160"]?.Value).toEqual(["ANONYMIZED"]);
    expect(items(dataset.dict["00400555"])).toEqual([]);
  });
});

describe("Clean Graphics", () => {
  const GRAPHICS: DicomDataset = {
    "00700001": {
      vr: "SQ",
      Value: [
        {
          "00700002": { vr: "CS", Value: ["LAYER1"] },
          "00700008": {
            vr: "SQ",
            Value: [
              {
                "00700003": { vr: "CS", Value: ["PIXEL"] },
                "00700006": { vr: "ST", Value: ["Lesion of Rossi"] },
                "00700010": { vr: "FL", Value: [1, 1] },
                "00700011": { vr: "FL", Value: [10, 4] },
              },
            ],
          },
          "00700009": {
            vr: "SQ",
            Value: [
              {
                "00700005": { vr: "CS", Value: ["PIXEL"] },
                "00700020": { vr: "US", Value: [2] },
                "00700021": { vr: "US", Value: [2] },
                "00700022": { vr: "FL", Value: [1, 1, 5, 5] },
                "00700023": { vr: "CS", Value: ["POLYLINE"] },
              },
            ],
          },
        },
      ],
    },
    "60000010": { vr: "US", Value: [2] },
    "60000011": { vr: "US", Value: [2] },
    "60000022": { vr: "LO", Value: ["Overlay of Rossi"] },
    "60001500": { vr: "LO", Value: ["ROI MRN4471"] },
    "60003000": { vr: "OW", Value: [new Uint8Array(2).buffer] },
    "60004000": { vr: "LT", Value: ["Drawn for Mario"] },
  };

  it("cleans the text of graphic annotations and overlays and keeps their geometry", async () => {
    const { dataset } = await run(GRAPHICS, ["clean-graphics"]);
    const [annotation] = items(dataset.dict["00700001"]);
    expect(annotation?.["00700002"]?.Value).toEqual(["LAYER1"]);
    const [textObject] = items(annotation?.["00700008"]);
    expect(textObject?.["00700006"]?.Value).toEqual(["Lesion of X"]);
    expect(textObject?.["00700011"]?.Value).toEqual([10, 4]);
    const [graphic] = items(annotation?.["00700009"]);
    expect(graphic?.["00700022"]?.Value).toEqual([1, 1, 5, 5]);
    expect(graphic?.["00700023"]?.Value).toEqual(["POLYLINE"]);
    expect(dataset.dict["60000022"]?.Value).toEqual(["Overlay of X"]);
    expect(dataset.dict["60001500"]?.Value).toEqual(["ROI X"]);
    expect(dataset.dict["60004000"]?.Value).toEqual(["Drawn for X"]);
    expect(dataset.dict["60000010"]?.Value).toEqual([2]);
    // An overlay's bitmap may show text that cannot be found without reading pixels: it goes.
    expect(dataset.dict["60003000"]).toBeUndefined();
  });

  it("replaces graphics and removes overlay text without the option", async () => {
    const { dataset } = await run(GRAPHICS, []);
    const [dummy] = items(dataset.dict["00700001"]);
    const [textObject] = items(dummy?.["00700008"]);
    expect(textObject?.["00700006"]?.Value).toEqual(["ANONYMIZED"]);
    for (const tag of ["60000022", "60001500", "60003000", "60004000"]) {
      expect(dataset.dict[tag], tag).toBeUndefined();
    }
  });
});

describe("cleaned code sequences (Clean Descriptors, WP-41 follow-up)", () => {
  it("keeps a diagnosis's codes, cleaned, instead of emptying its item", async () => {
    const { dataset } = await run(
      { "00081084": { vr: "SQ", Value: [code("C50.9", "I10", "Neoplasm, Rossi family")] } },
      ["clean-descriptors"],
    );
    expect(items(dataset.dict["00081084"])[0]).toEqual(code("C50.9", "I10", "Neoplasm, X family"));
  });
});
