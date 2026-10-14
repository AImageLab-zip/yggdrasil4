import type { ScannedSeries } from "@yggdrasil/plugin-api";
import { describe, expect, it } from "vitest";
import {
  canMerge,
  mergeInPatient,
  mergeSeries,
  regroup,
  splitChoices,
  splitInStudy,
  splitSeries,
} from "./grouping.ts";
import { type PlanSeries, planFromScan, planSeries } from "./plan.ts";

function series(key: string, files: number[], extra: Partial<ScannedSeries> = {}): PlanSeries {
  const scanned: ScannedSeries = {
    key,
    patient: "MRN-1",
    study: "S1",
    modality: "mri",
    entries: ["mri", "ct"],
    format: "dicom",
    assets: files.map((file) => [file]),
    bytes: files.length * 10,
    label: key.toUpperCase(),
    riskFlags: [],
    ...extra,
  };
  return planSeries("ygg.volume@1", scanned);
}

const echoes = series("e", [0, 1, 2, 3], {
  sequence: "t2",
  attributes: {
    EchoNumbers: ["1", "1", "2", "2"],
    SeriesNumber: ["4", "4", "4", "4"],
  },
});

describe("merging series", () => {
  it("needs the same plugin, format, patient and a shared entry", () => {
    const a = series("a", [0, 1]);
    expect(canMerge(a, series("b", [2]))).toBe(true);
    expect(canMerge(a, a)).toBe(false);
    expect(canMerge(a, series("b", [2], { format: "nifti" }))).toBe(false);
    // Across the patient's studies (WP-106), never across patients.
    expect(canMerge(a, series("b", [2], { study: "S2" }))).toBe(true);
    expect(canMerge(a, series("b", [2], { patient: "MRN-2" }))).toBe(false);
    expect(canMerge(a, series("b", [2], { entries: ["xray"] }))).toBe(false);
    expect(canMerge(a, { ...series("b", [2]), plugin: "ygg.image2d@1" })).toBe(false);
  });

  it("joins the assets, entries, flags and attributes, to be confirmed again", () => {
    const a = { ...series("a", [0, 1], { sequence: "t1" }), sequence: "t1", confirmed: true };
    const b = series("b", [2], {
      entries: ["mri"],
      riskFlags: ["burned-in-annotation"],
      attributes: { SeriesNumber: ["7"] },
    });
    const merged = mergeSeries(a, b);
    expect(merged).toMatchObject({
      key: `${a.key}+${b.key}`,
      modality: "mri",
      sequence: "t1",
      confirmed: false,
      excluded: false,
      regrouped: true,
    });
    expect(merged.scanned).toMatchObject({
      assets: [[0], [1], [2]],
      entries: ["mri"],
      bytes: 30,
      riskFlags: ["burned-in-annotation"],
      attributes: { SeriesNumber: ["", "", "7"] },
    });
    // The merge can be split again by what told the series apart.
    expect(splitChoices(merged)).toEqual([
      { kind: "file" },
      { kind: "attribute", name: "SeriesNumber" },
    ]);
  });

  it("merges within a study, where the first series was", () => {
    const [patient] = planFromScan([series("a", [0]), series("b", [1]), series("c", [2])]);
    const study = patient?.studies[0];
    if (!patient || !study) throw new Error("no study");
    const [first, second, third] = study.series;
    if (!first || !second || !third) throw new Error("no series");
    const merged = mergeInPatient(patient, third.key, first.key);
    expect(merged.studies[0]?.series.map(({ scanned }) => scanned.assets)).toEqual([
      [[1]],
      [[2], [0]],
    ]);
  });

  it("merges across a patient's studies into the first one's study, which a study left empty leaves (WP-106)", () => {
    const [patient] = planFromScan([
      series("a", [0]),
      series("b", [1], { study: "S2" }),
      series("c", [2], { study: "S2" }),
    ]);
    if (!patient) throw new Error("no patient");
    expect(patient.studies.map(({ key }) => key)).toHaveLength(2);
    const [s1, s2] = patient.studies;
    const a = s1?.series[0];
    const [b, c] = s2?.series ?? [];
    if (!a || !b || !c) throw new Error("no series");
    const once = mergeInPatient(patient, a.key, b.key);
    expect(once.studies.map((study) => study.series.map(({ scanned }) => scanned.assets))).toEqual([
      [[[0], [1]]],
      [[[2]]],
    ]);
    const twice = mergeInPatient(once, once.studies[0]?.series[0]?.key ?? "", c.key);
    expect(twice.studies).toHaveLength(1);
    expect(twice.studies[0]?.series[0]?.scanned.assets).toEqual([[0], [1], [2]]);
    expect(twice.studies[0]?.series[0]?.scanned.study).toBe(a.scanned.study);
  });
});

describe("splitting series", () => {
  it("offers the file and the attributes whose values differ", () => {
    expect(splitChoices(echoes)).toEqual([
      { kind: "file" },
      { kind: "attribute", name: "EchoNumbers" },
    ]);
    expect(splitChoices(series("one", [0]))).toEqual([]);
  });

  it("splits by an attribute, keeping the assignment", () => {
    const parts = splitSeries(
      { ...echoes, sequence: "t2" },
      { kind: "attribute", name: "EchoNumbers" },
    );
    expect(parts.map(({ scanned }) => scanned.assets)).toEqual([
      [[0], [1]],
      [[2], [3]],
    ]);
    expect(parts.map(({ scanned }) => scanned.label)).toEqual([
      "E · EchoNumbers 1",
      "E · EchoNumbers 2",
    ]);
    expect(parts.map(({ sequence, regrouped }) => [sequence, regrouped])).toEqual([
      ["t2", true],
      ["t2", true],
    ]);
    expect(parts[1]?.scanned.attributes).toEqual({
      EchoNumbers: ["2", "2"],
      SeriesNumber: ["4", "4"],
    });
    expect(parts[0]?.scanned.bytes).toBe(20);
    expect(new Set(parts.map(({ key }) => key)).size).toBe(2);
  });

  it("splits into one series per file", () => {
    const [patient] = planFromScan([echoes]);
    const study = patient?.studies[0];
    if (!study) throw new Error("no study");
    const split = splitInStudy(study, echoes.key, { kind: "file" });
    expect(split.series.map(({ scanned }) => scanned.assets)).toEqual([[[0]], [[1]], [[2]], [[3]]]);
  });
});

describe("rescans", () => {
  it("apply merges and splits again to the assets found again", () => {
    const a = series("a", [0, 1]);
    const b = series("b", [2]);
    const before = planFromScan([a, b]);
    const patient = before[0];
    if (!patient) throw new Error("no patient");
    const edited = [mergeInPatient(patient, a.key, b.key)];
    // More files: a new series, and a new instance of series a.
    const rescanned = planFromScan(
      [series("a", [0, 1, 3]), series("b", [2]), series("c", [4])],
      edited,
    );
    const assets = rescanned[0]?.studies[0]?.series.map(({ scanned }) => scanned.assets);
    expect(assets).toEqual([[[3]], [[0], [1], [2]], [[4]]]);
    expect(rescanned[0]?.studies[0]?.series[1]?.regrouped).toBe(true);
  });

  it("drop a regrouping whose files are gone", () => {
    const parts = splitSeries(echoes, { kind: "file" });
    const previous = planFromScan(parts);
    expect(regroup([series("x", [7])], previous).map(({ key }) => key)).toEqual(["ygg.volume@1 x"]);
  });
});
