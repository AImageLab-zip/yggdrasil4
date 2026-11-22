import { ctSeries } from "@yggdrasil/scripts/synthetic";
import { type DicomDataset, data } from "dcmjs";
import { describe, expect, it } from "vitest";
import {
  type DeidError,
  type DeidSettings,
  deidentify,
  deidentifyPart10,
  dicomRiskFlags,
  readPart10,
  remapUid,
  SUPPORTED_OPTIONS,
} from "../src/index.ts";
import { dicomDict, part10, uidKey } from "./helpers.ts";

const basic: DeidSettings = { profile: "ps3.15-basic", options: [], uidKey };
const read = (bytes: ArrayBuffer) => data.DicomMessage.readFile(bytes);
const first = (dict: DicomDataset, tag: string) => dict[tag]?.Value?.[0];

describe("readPart10", () => {
  const ct = ctSeries("SEED-001", { slices: 1 });

  it("stops before the pixel data when asked for the header", () => {
    const file = ct.files[0] as Uint8Array;
    const header = readPart10(file, true);
    expect(first(header.dict, "0020000E")).toBe(ct.seriesUid);
    expect(header.dict["7FE00010"]).toBeUndefined();
    expect(readPart10(file).dict["7FE00010"]).toBeDefined();
    // Read before de-identification: Patient Identity Removed is not a pixel risk.
    expect(dicomRiskFlags(header.dict)).toEqual([]);
  });

  it("refuses other files with a format error", () => {
    expect(() => readPart10(new TextEncoder().encode("not DICOM"))).toThrow(
      expect.objectContaining({ code: "format" }),
    );
  });
});

describe("deidentifyPart10", () => {
  const ct = ctSeries("SEED-001", { slices: 3 });

  it("remaps UIDs consistently across a series and keeps the pixels", async () => {
    const outputs = await Promise.all(
      ct.files.map((file) => deidentifyPart10(file, { ...basic, pseudonym: "P-001" })),
    );
    const files = outputs.map(({ bytes }) => read(bytes));
    const original = read(ct.files[0]?.slice().buffer as ArrayBuffer);
    const study = await remapUid(uidKey, ct.studyUid);
    for (const file of files) {
      expect(first(file.dict, "0020000D")).toBe(study);
      expect(first(file.dict, "0020000E")).toBe(await remapUid(uidKey, ct.seriesUid));
      expect(first(file.meta, "00020003")).toBe(first(file.dict, "00080018"));
      expect(first(file.dict, "00100010")).toEqual({ Alphabetic: "P-001" });
      expect(first(file.dict, "00100020")).toBe("P-001");
      expect(first(file.dict, "00120062")).toBe("YES");
      expect(first(file.dict, "00280303")).toBe("REMOVED");
      expect(first(file.dict, "0008103E")).toBeUndefined(); // Series Description: X
    }
    expect(new Set(files.map((file) => first(file.dict, "00080018"))).size).toBe(3);
    expect(first(files[0]?.dict ?? {}, "00080018")).not.toBe(first(original.dict, "00080018"));
    const pixels = (file: typeof original) =>
      new Uint8Array(file.dict["7FE00010"]?.Value?.[0] as ArrayBuffer);
    expect(pixels(files[0] ?? original)).toEqual(pixels(original));
    expect(outputs[0]?.dateShiftDays).toBeUndefined();
  });

  it("gives the same bytes when the same file is uploaded again", async () => {
    const file = ct.files[1] as Uint8Array;
    const [a, b] = await Promise.all([
      deidentifyPart10(file, basic),
      deidentifyPart10(file, basic),
    ]);
    expect(new Uint8Array(a?.bytes ?? new ArrayBuffer(0))).toEqual(
      new Uint8Array(b?.bytes ?? new ArrayBuffer(0)),
    );
  });

  it("keeps compressed (encapsulated) pixel data", async () => {
    // A fake codec: the frame's bytes are what matters, not their compression.
    const encoding = {
      transferSyntax: "1.2.840.10008.1.2.4.80", // JPEG-LS lossless
      encode: (pixels: Uint8Array) => pixels.slice(0, 64),
    };
    const [file] = ctSeries("SEED-002", { slices: 1, encoding }).files;
    const { bytes } = await deidentifyPart10(file as Uint8Array, basic);
    const before = read((file as Uint8Array).slice().buffer);
    const after = read(bytes);
    expect(first(after.meta, "00020010")).toBe("1.2.840.10008.1.2.4.80");
    const frames = (dicom: typeof after) =>
      (dicom.dict["7FE00010"]?.Value ?? []).map((frame) => [
        ...new Uint8Array(frame as ArrayBuffer),
      ]);
    expect(frames(after)).toEqual(frames(before));
    expect(frames(after).flat().length).toBe(64);
  });

  it("names the profile and options in the De-identification Method Code Sequence", async () => {
    const { bytes } = await deidentifyPart10(ct.files[0] as Uint8Array, {
      ...basic,
      options: SUPPORTED_OPTIONS,
    });
    const codes = ((read(bytes).dict["00120064"]?.Value ?? []) as DicomDataset[]).map((item) =>
      first(item, "00080100"),
    );
    expect(codes).toEqual([
      "113100",
      "113111",
      "113107",
      "113108",
      "113109",
      "113112",
      "113105",
      "113104",
      "113103",
    ]);
  });
});

describe("deidentify", () => {
  it("shifts the patient's dates and returns the shift", async () => {
    const options = ["retain-long-modified-dates"];
    const dict = {
      "00080020": { vr: "DA", Value: ["20200301"] }, // Study Date
      "00080030": { vr: "TM", Value: ["101010"] }, // Study Time
      "00100030": { vr: "DA", Value: ["19700101"] }, // Patient's Birth Date: Z
    };
    const firstFile = await deidentify(dicomDict(dict), { ...basic, options });
    const shift = firstFile.dateShiftDays as number;
    expect(shift).toBeLessThan(0);
    const second = await deidentify(dicomDict(dict), { ...basic, options, dateShiftDays: shift });
    expect(second.dateShiftDays).toBe(shift);
    expect(second.dataset.dict).toEqual(firstFile.dataset.dict);

    const fixed = await deidentify(dicomDict(dict), { ...basic, options, dateShiftDays: -1 });
    expect(first(fixed.dataset.dict, "00080020")).toBe("20200229");
    expect(first(fixed.dataset.dict, "00080030")).toBe("101010");
    expect(fixed.dataset.dict["00100030"]?.Value).toEqual([]);
    expect(first(fixed.dataset.dict, "00280303")).toBe("MODIFIED");
    expect(fixed.changes).toContainEqual({ path: "00080020", keyword: "StudyDate", action: "C" });
  });

  it("scrubs the removed names, IDs and institutions from cleaned descriptions", async () => {
    const dict = {
      "00100010": { vr: "PN", Value: [{ Alphabetic: "Doe^John" }] },
      "00100020": { vr: "LO", Value: ["AB123456"] },
      "00080080": { vr: "LO", Value: ["Modena Hospital"] },
      "00081030": { vr: "LO", Value: ["CT head for John Doe AB123456 at Modena"] },
    };
    const { dataset, changes } = await deidentify(dicomDict(dict), {
      ...basic,
      options: ["clean-descriptors"],
    });
    expect(first(dataset.dict, "00081030")).toBe("CT head for X X X at X");
    expect(changes).toContainEqual({
      path: "00081030",
      keyword: "StudyDescription",
      action: "C",
      value: "CT head for X X X at X",
    });
    const removed = await deidentify(dicomDict(dict), basic);
    expect(removed.dataset.dict["00081030"]).toBeUndefined();
  });

  it("walks sequences and removes private attributes at every level", async () => {
    const dict: DicomDataset = {
      "00081140": {
        vr: "SQ",
        Value: [
          {
            "00081150": { vr: "UI", Value: ["1.2.840.10008.3.1.2.3.1"] },
            "00081155": { vr: "UI", Value: ["1.2.3.4"] },
            "00090010": { vr: "LO", Value: ["ACME"] },
            "00091001": { vr: "LO", Value: ["secret"] },
          },
        ],
      },
    };
    const { dataset, changes } = await deidentify(dicomDict(dict), basic);
    const [item] = (dataset.dict["00081140"]?.Value ?? []) as DicomDataset[];
    expect(first(item ?? {}, "00081150")).toBe("1.2.840.10008.3.1.2.3.1");
    expect(first(item ?? {}, "00081155")).toBe(await remapUid(uidKey, "1.2.3.4"));
    expect(Object.keys(item ?? {})).toEqual(["00081150", "00081155"]);
    expect(changes.map((change) => change.path)).toEqual([
      "00081140/0/00081155",
      "00081140/0/00090010",
      "00081140/0/00091001",
    ]);
  });

  it("de-identifies listed attributes that dcmjs reads as UN (implicit VR)", async () => {
    const implicit = part10(
      {
        "0040B034": { vr: "DT", Value: ["20200301101010"] }, // Annotation DateTime, unknown to dcmjs
        "00100012": { vr: "LT", Value: ["Johnny"] }, // Name to Use: X
      },
      "1.2.840.10008.1.2",
    );
    const input = read(implicit);
    expect(input.dict["0040B034"]?.vr).toBe("UN");
    const { dataset } = await deidentify(input, {
      ...basic,
      options: ["retain-long-modified-dates"],
      dateShiftDays: -1,
    });
    expect(dataset.dict["0040B034"]).toEqual({ vr: "DT", Value: ["20200229101010"] });
    expect(dataset.dict["00100012"]).toBeUndefined();
  });

  it("reports burned-in annotation and recognizable features", async () => {
    const dict = {
      "00280301": { vr: "CS", Value: ["YES"] },
      "00280302": { vr: "CS", Value: ["YES"] },
    };
    expect((await deidentify(dicomDict(dict), basic)).riskFlags).toEqual([
      "burned-in-annotation",
      "recognizable-visual-features",
    ]);
    const none = { "00280301": { vr: "CS", Value: ["NO"] } };
    expect((await deidentify(dicomDict(none), basic)).riskFlags).toEqual([]);
  });

  it("reports modalities and SOP classes known for burned-in text or faces", async () => {
    const flags = async (modality: string, sopClass = "1.2.840.10008.5.1.4.1.1.2") =>
      (
        await deidentify(
          dicomDict({
            "00080016": { vr: "UI", Value: [sopClass] },
            "00080060": { vr: "CS", Value: [modality] },
          }),
          basic,
        )
      ).riskFlags;
    expect(await flags("CT")).toEqual([]);
    expect(await flags("US")).toEqual(["ultrasound"]);
    expect(await flags("OT", "1.2.840.10008.5.1.4.1.1.7")).toEqual(["secondary-capture"]);
    expect(await flags("CT", "1.2.840.10008.5.1.4.1.1.7.4")).toEqual(["secondary-capture"]);
    expect(await flags("OT", "1.2.840.10008.5.1.4.1.1.3.1")).toEqual([
      "secondary-capture",
      "ultrasound",
    ]);
    expect(await flags("XC", "1.2.840.10008.5.1.4.1.1.77.1.4")).toEqual(["photo"]);
    expect(await flags("CT", "1.2.840.10008.5.1.4.1.1.77")).toEqual([]);
    expect(await flags("DX")).toEqual(["radiograph"]);
    expect(await flags("CR")).toEqual(["radiograph"]);
    expect(await flags("MG")).toEqual(["radiograph"]);
  });

  it("does not change its input", async () => {
    const input = dicomDict({
      "00100010": { vr: "PN", Value: [{ Alphabetic: "Doe^John" }] },
      "00081110": { vr: "SQ", Value: [{ "00081155": { vr: "UI", Value: ["1.2.3.4"] } }] },
    });
    const before = JSON.stringify(input);
    await deidentify(input, { ...basic, pseudonym: "P" });
    expect(JSON.stringify(input)).toBe(before);
  });

  it("rejects what it does not implement", async () => {
    const input = dicomDict({});
    const code = (settings: DeidSettings) =>
      deidentify(input, settings).then(
        () => undefined,
        (error: DeidError) => error.code,
      );
    expect(await code({ ...basic, profile: "strip-metadata" })).toBe("profile");
    expect(await code({ ...basic, options: ["retain-uids"] })).toBe("option");
    const dates = { ...basic, options: ["retain-long-modified-dates"] };
    expect(await code({ ...dates, dateShiftDays: 0 })).toBe("date-shift");
    expect(await code({ ...dates, dateShiftDays: 1.5 })).toBe("date-shift");
    expect(await code({ ...basic, pseudonym: "A^B" })).toBe("pseudonym");
    expect(await code({ ...basic, pseudonym: "x".repeat(65) })).toBe("pseudonym");
  });
});
