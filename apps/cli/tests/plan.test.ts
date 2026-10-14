import type { ScannedSeries } from "@yggdrasil/plugin-api";
import { describe, expect, it } from "vitest";
import type { HostSeries } from "../src/ingest.ts";
import { buildPlan, type PlanOptions } from "../src/plan.ts";
import { ProjectIndex } from "../src/project.ts";

function series(
  patient: string | null,
  study: string,
  key: string,
  extra: Partial<ScannedSeries> = {},
): HostSeries {
  return {
    key: `ygg.volume@1 ${key}`,
    plugin: "ygg.volume@1",
    scanned: {
      key,
      patient,
      study,
      modality: "ct",
      entries: ["ct"],
      format: "dicom",
      assets: [[0], [1]],
      bytes: 2048,
      label: key,
      riskFlags: [],
      ...extra,
    },
  };
}

const options = (extra: Partial<PlanOptions> = {}): PlanOptions => ({
  mapping: new Map([["MRN-1", "P-001"]]),
  flagged: "stop",
  timepoints: ["baseline", "follow-up"],
  dicom: true,
  siteId: "site-a",
  ...extra,
});

function indexWith(
  patients: { id: string; pseudonym: string; siteId: string; timepoints?: string[] }[],
): ProjectIndex {
  const index = new ProjectIndex();
  for (const patient of patients) {
    index.patients.set(patient.id, {
      id: patient.id,
      siteId: patient.siteId,
      meta: { kind: "patient", pseudonym: patient.pseudonym, form: {} },
      revision: 0,
      completion: {},
    });
    (patient.timepoints ?? []).forEach((timepoint, i) => {
      const id = `${patient.id}-s${i}`;
      index.studies.set(id, {
        id,
        patientId: patient.id,
        ordinal: i + 1,
        meta: { kind: "study", timepoint },
      });
    });
  }
  return index;
}

describe("buildPlan", () => {
  it("groups series by patient and study and takes pseudonyms from the mapping file", () => {
    const plan = buildPlan(
      [series("MRN-1", "S1", "a"), series("MRN-1", "S1", "b"), series("MRN-1", "S2", "c")],
      new ProjectIndex(),
      options(),
    );
    expect(plan.problems).toEqual([]);
    expect(plan.patients).toHaveLength(1);
    const [patient] = plan.patients;
    expect(patient?.pseudonym).toBe("P-001");
    expect(patient?.sourceId).toBe("MRN-1");
    expect(patient?.studies.map((s) => [s.key, s.timepoint, s.series.length])).toEqual([
      ["S1", "baseline", 2],
      ["S2", "follow-up", 1],
    ]);
  });

  it("refuses patients the mapping file lacks, unless pseudonyms are assigned", () => {
    const index = indexWith([{ id: "p1", pseudonym: "NEW-0001", siteId: "site-a" }]);
    const found = [series("MRN-1", "S1", "a"), series("MRN-2", "S1", "b")];
    expect(buildPlan(found, index, options()).problems).toEqual([
      { code: "pseudonym-missing", sourceId: "MRN-2" },
    ]);
    const plan = buildPlan(found, index, options({ assign: "NEW-" }));
    expect(plan.problems).toEqual([]);
    // NEW-0001 is taken in the project already.
    expect([...plan.assigned]).toEqual([["MRN-2", "NEW-0002"]]);
    expect(plan.patients.map((p) => p.pseudonym)).toEqual(["P-001", "NEW-0002"]);
  });

  it("continues timepoints after the patient's stored studies", () => {
    const index = indexWith([
      { id: "p1", pseudonym: "P-001", siteId: "site-a", timepoints: ["baseline"] },
    ]);
    const plan = buildPlan([series("MRN-1", "S9", "a")], index, options());
    expect(plan.patients[0]?.studies[0]?.timepoint).toBe("follow-up");
  });

  it("refuses pseudonyms of another site, duplicates and values DICOM cannot hold", () => {
    const index = indexWith([{ id: "p1", pseudonym: "P-001", siteId: "site-b" }]);
    expect(buildPlan([series("MRN-1", "S1", "a")], index, options()).problems).toEqual([
      { code: "pseudonym-other-site", pseudonym: "P-001" },
    ]);
    const mapping = new Map([
      ["MRN-1", "P-001"],
      ["MRN-2", "P-001"],
      ["MRN-3", "A^B"],
    ]);
    const problems = buildPlan(
      [series("MRN-1", "S", "a"), series("MRN-2", "S", "b"), series("MRN-3", "S", "c")],
      new ProjectIndex(),
      options({ mapping }),
    ).problems;
    expect(problems).toEqual([
      { code: "pseudonym-duplicate", pseudonym: "P-001" },
      { code: "pseudonym-duplicate", pseudonym: "P-001" },
      { code: "pseudonym-dicom", pseudonym: "A^B" },
    ]);
  });

  it("stops on series with pixel risk flags unless told to include or skip them", () => {
    const found = [
      series("MRN-1", "S1", "plain"),
      series("MRN-1", "S1", "burned", { riskFlags: ["burned-in-annotation"] }),
    ];
    const stopped = buildPlan(found, new ProjectIndex(), options());
    expect(stopped.problems.map((p) => p.code)).toEqual(["flagged"]);
    const included = buildPlan(found, new ProjectIndex(), options({ flagged: "include" }));
    expect(included.problems).toEqual([]);
    expect(included.patients[0]?.studies[0]?.series).toHaveLength(2);
    const skipped = buildPlan(found, new ProjectIndex(), options({ flagged: "skip" }));
    expect(skipped.problems).toEqual([]);
    expect(skipped.skipped.map((s) => s.scanned.key)).toEqual(["burned"]);
    expect(skipped.patients[0]?.studies[0]?.series.map((s) => s.scanned.key)).toEqual(["plain"]);
  });
});
