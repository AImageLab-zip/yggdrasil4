import { describe, expect, it } from "vitest";
import { ProjectIndex } from "../data/projectIndex.ts";
import { bulkJobs } from "./bulk.ts";

const base = { createdAt: "", updatedAt: "", revision: 1 };

function index(): ProjectIndex {
  const built = new ProjectIndex();
  const patients: [string, string, string][] = [
    ["p2", "CASE-2", "site-a"],
    ["p1", "CASE-1", "site-a"],
    ["p3", "CASE-3", "site-b"],
    ["p4", "CASE-4", "site-a"],
  ];
  for (const [id, pseudonym, siteId] of patients) {
    built.patients.set(id, {
      ...base,
      id,
      siteId,
      completion: {},
      meta: { kind: "patient", pseudonym },
    });
    built.studies.set(`${id}-t`, {
      ...base,
      id: `${id}-t`,
      siteId,
      patientId: id,
      ordinal: 0,
      meta: { kind: "study" },
    });
  }
  const series: [string, string, string][] = [
    ["s1a", "p1-t", "ygg.volume@1"],
    ["s1b", "p1-t", "ygg.volume@1"],
    ["s2", "p2-t", "ygg.volume@1"],
    ["s3", "p3-t", "ygg.volume@1"],
    // CASE-4 holds only a picture: a volume processor has nothing to run on there.
    ["s4", "p4-t", "ygg.image2d@1"],
  ];
  for (const [id, studyId, plugin] of series) {
    const study = built.studies.get(studyId);
    built.series.set(id, {
      ...base,
      id,
      siteId: study?.siteId ?? "",
      studyId,
      modality: "ct",
      plugin,
      assetCount: 1,
      totalBytes: 1,
      deidReceipt: {} as never,
      meta: { kind: "series" },
    });
  }
  return built;
}

const level = (value: "patient" | "study" | "series") => ({
  inputs: { level: value, modalities: ["ygg.volume@1"] as [string, ...string[]] },
});

describe("bulkJobs", () => {
  it("lists each patient with a series of the processor's modalities once, by site", () => {
    expect(bulkJobs(index(), level("patient"))).toEqual([
      [
        { kind: "patient", id: "p1" },
        { kind: "patient", id: "p2" },
      ],
      [{ kind: "patient", id: "p3" }],
    ]);
  });

  it("lists series at the series level and splits jobs at the size given", () => {
    expect(bulkJobs(index(), level("series"), 2)).toEqual([
      [
        { kind: "series", id: "s1a" },
        { kind: "series", id: "s1b" },
      ],
      [{ kind: "series", id: "s2" }],
      [{ kind: "series", id: "s3" }],
    ]);
    expect(bulkJobs(index(), level("study")).flat()).toHaveLength(3);
  });
});
