import type { ScannedSeries } from "@yggdrasil/plugin-api";
import type { FormField } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import { type ListedRow, ProjectIndex } from "../data/projectIndex.ts";
import { registry } from "../plugins.ts";
import {
  addedPatient,
  applyMapping,
  effectiveForm,
  mergeMapping,
  type PlanSeries,
  planFromScan,
  planProblems,
  planSeries,
  unconfirmedSeries,
} from "./plan.ts";

function at<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`no item ${index}`);
  return item;
}

const MODENA = "01928c4e-0000-7000-8000-000000000001";
const BOLOGNA = "01928c4e-0000-7000-8000-000000000002";

function series(
  key: string,
  patient: string | null,
  study: string,
  riskFlags: string[] = [],
): PlanSeries {
  const scanned: ScannedSeries = {
    key,
    patient,
    study,
    modality: "ct",
    entries: ["ct", "mri"],
    sequence: "t1",
    format: "dicom",
    assets: [[0]],
    bytes: 1,
    label: key,
    riskFlags,
  };
  return planSeries("ygg.volume@1", scanned);
}

function indexWith(pseudonym: string, siteId: string, form = {}): ProjectIndex {
  const index = new ProjectIndex();
  const at = "2026-10-04T10:00:00Z";
  const row: ListedRow = {
    id: "p1",
    siteId,
    encMeta: { enc: "", epoch: 1, keyMode: "derived", revision: 0 },
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
    completion: {},
  };
  index.apply(
    "patient",
    [row],
    [{ id: "p1", meta: { kind: "patient", pseudonym, form }, revision: 0 }],
  );
  return index;
}

const age: FormField = {
  id: "age",
  name: "Age",
  type: "ygg.value.number@1",
  required: true,
  config: { minimum: 0, maximum: 120, integer: true },
};

describe("upload plan", () => {
  it("groups series by source patient and study, keeping edits and added patients", () => {
    const scanned = [
      series("a", "MRN-1", "S1"),
      series("b", "MRN-1", "S2"),
      series("c", null, "X"),
    ];
    const first = planFromScan(scanned);
    expect(first.map((p) => [p.key, p.sourceId, p.studies.map((s) => s.key)])).toEqual([
      ["file:MRN-1", "MRN-1", ["S1", "S2"]],
      ["file:", "", ["X"]],
    ]);
    const added = addedPatient(first);
    expect(added.key).toBe("added:1");
    const edited = [
      { ...at(first, 0), pseudonym: "P-1" },
      at(first, 1),
      { ...added, pseudonym: "F-1" },
    ];
    const rescanned = planFromScan([series("a", "MRN-1", "S1")], edited);
    expect(rescanned.map((p) => [p.key, p.pseudonym])).toEqual([
      ["file:MRN-1", "P-1"],
      ["added:1", "F-1"],
    ]);
    expect(addedPatient(rescanned).key).toBe("added:2");
  });

  it("fills pseudonyms from the mapping file and merges it back", () => {
    const plan = planFromScan([series("a", "MRN-1", "S1"), series("b", "MRN-2", "S1")]);
    const mapped = applyMapping(
      [at(plan, 0), { ...at(plan, 1), pseudonym: "typed" }],
      new Map([
        ["MRN-1", "P-1"],
        ["MRN-2", "P-2"],
      ]),
    );
    expect(mapped.map((p) => p.pseudonym)).toEqual(["P-1", "typed"]);
    expect(mergeMapping(new Map([["OLD", "P-0"]]), mapped)).toEqual(
      new Map([
        ["OLD", "P-0"],
        ["MRN-1", "P-1"],
        ["MRN-2", "typed"],
      ]),
    );
  });

  it("reports missing, repeated and foreign pseudonyms and form problems", () => {
    const index = indexWith("B-001", BOLOGNA, { age: { value: 40 } });
    const plan = planFromScan([series("a", "MRN-1", "S1"), series("b", "MRN-2", "S1")]);
    const one = at(plan, 0);
    const two = at(plan, 1);
    const check = (patients: Parameters<typeof planProblems>[0], fields: FormField[] = []) =>
      planProblems(patients, index, MODENA, fields, registry).map((p) => [p.code, p.patient]);
    expect(check([])).toEqual([["empty", undefined]]);
    expect(check([one, { ...two, pseudonym: " " }])).toEqual([
      ["pseudonym-missing", "file:MRN-1"],
      ["pseudonym-missing", "file:MRN-2"],
    ]);
    expect(
      check([
        { ...one, pseudonym: "P" },
        { ...two, pseudonym: "P " },
      ]),
    ).toEqual([
      ["pseudonym-duplicate", "file:MRN-1"],
      ["pseudonym-duplicate", "file:MRN-2"],
    ]);
    expect(check([{ ...one, pseudonym: "B-001" }])).toEqual([
      ["pseudonym-other-site", "file:MRN-1"],
    ]);
    // A required form field: missing for a new patient, stored for an existing one.
    expect(check([{ ...one, pseudonym: "P" }], [age])).toEqual([["form", "file:MRN-1"]]);
    const existing = { ...one, pseudonym: "B-001" };
    expect(effectiveForm(existing, index)).toEqual({ age: { value: 40 } });
    expect(effectiveForm({ ...existing, formEdited: true }, index)).toEqual({});
    expect(planProblems([existing], index, BOLOGNA, [age], registry).map((p) => p.code)).toEqual(
      [],
    );
  });

  it("keeps assignments across rescans and gives new studies the next timepoints", () => {
    const timepoints = ["baseline", "follow-up"];
    const first = planFromScan(
      [series("a", "MRN-1", "S1"), series("b", "MRN-1", "S2", ["photo"])],
      [],
      timepoints,
    );
    const patient = at(first, 0);
    expect(patient.studies.map((study) => study.timepoint)).toEqual(["baseline", "follow-up"]);
    expect(at(at(patient.studies, 0).series, 0)).toMatchObject({
      modality: "ct",
      sequence: "t1",
      excluded: false,
      confirmed: false,
    });
    expect(unconfirmedSeries(first)).toEqual(["ygg.volume@1 b"]);

    const edited = [
      {
        ...patient,
        studies: patient.studies.map((study) => ({
          ...study,
          timepoint: study.key === "S1" ? "follow-up" : undefined,
          series: study.series.map((item) => ({ ...item, modality: "mri", confirmed: true })),
        })),
      },
    ];
    expect(unconfirmedSeries(edited)).toEqual([]);
    const rescanned = planFromScan(
      [
        series("a", "MRN-1", "S1"),
        series("b", "MRN-1", "S2", ["photo"]),
        series("c", "MRN-1", "S3"),
      ],
      edited,
      timepoints,
    );
    const studies = at(rescanned, 0).studies;
    expect(studies.map((study) => study.timepoint)).toEqual(["follow-up", undefined, undefined]);
    expect(studies.flatMap((study) => study.series.map((item) => item.modality))).toEqual([
      "mri",
      "mri",
      "ct",
    ]);
    const excluded = studies.map((study) => ({
      ...study,
      series: study.series.map((item) => ({ ...item, confirmed: false, excluded: true })),
    }));
    expect(unconfirmedSeries([{ ...at(rescanned, 0), studies: excluded }])).toEqual([]);
  });
});
