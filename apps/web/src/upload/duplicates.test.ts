// @vitest-environment node
import type { ScannedSeries } from "@yggdrasil/plugin-api";
import { describe, expect, it } from "vitest";
import { type ListedRow, ProjectIndex } from "../data/projectIndex.ts";
import { findDuplicates, leaveOutCopies } from "./duplicates.ts";
import { type PlanPatient, planFromScan, planSeries } from "./plan.ts";

const SITE = "01928c4e-0000-7000-8000-000000000001";
const AT = "2026-11-19T10:00:00Z";

function row(id: string, extra: Record<string, unknown>): ListedRow {
  return {
    id,
    siteId: SITE,
    encMeta: { enc: "", epoch: 1, keyMode: "derived", revision: 0 },
    createdAt: AT,
    updatedAt: AT,
    deletedAt: null,
    ...extra,
  } as unknown as ListedRow;
}

/** A project holding patient MODENA-0003 with one CT series of `count` instances. */
function stored(count: number): ProjectIndex {
  const index = new ProjectIndex();
  index.apply(
    "patient",
    [row("p1", { completion: {} })],
    [{ id: "p1", meta: { kind: "patient", pseudonym: "MODENA-0003", form: {} }, revision: 0 }],
  );
  index.apply(
    "study",
    [row("st1", { patientId: "p1", ordinal: 1 })],
    [{ id: "st1", meta: { kind: "study" }, revision: 0 }],
  );
  index.apply(
    "series",
    [
      row("se1", {
        studyId: "st1",
        modality: "ct",
        plugin: "ygg.volume@1",
        assetCount: count,
        totalBytes: 1,
        deidReceipt: null,
      }),
    ],
    [{ id: "se1", meta: { kind: "series" }, revision: 0 } as never],
  );
  return index;
}

function plan(format: string, count: number, pseudonym: string): PlanPatient[] {
  const scanned: ScannedSeries = {
    key: "s",
    patient: "MRN-1",
    study: "st",
    modality: "ct",
    entries: ["ct"],
    format,
    assets: Array.from({ length: count }, (_, i) => [i]),
    bytes: 1,
    label: "CT",
    riskFlags: [],
  };
  return planFromScan([planSeries("ygg.volume@1", scanned)]).map((patient) => ({
    ...patient,
    pseudonym,
  }));
}

const sources = (uids: (string | null)[]) => ({
  identify: async () => uids,
  storedUids: async () => ["2.25.1", "2.25.2"],
});

describe("duplicate uploads", () => {
  it("find stored DICOM instances under a new pseudonym, and leave the copy out", async () => {
    const patients = plan("dicom", 2, "MODENA-0011");
    const found = await findDuplicates(patients, stored(2), sources(["2.25.1", "2.25.2"]));
    expect([...found.values()]).toEqual([
      { pseudonym: "MODENA-0003", samePatient: false, exact: true },
    ]);
    const after = leaveOutCopies(patients, found);
    expect(after[0]?.studies[0]?.series[0]?.excluded).toBe(true);
  });

  it("call a resume into the same patient a resume, and keep it in", async () => {
    const patients = plan("dicom", 3, "MODENA-0003");
    const found = await findDuplicates(patients, stored(2), sources(["2.25.1", "2.25.9", null]));
    expect([...found.values()]).toEqual([
      { pseudonym: "MODENA-0003", samePatient: true, exact: true },
    ]);
    expect(leaveOutCopies(patients, found)[0]?.studies[0]?.series[0]?.excluded).toBe(false);
  });

  it("ignore other instances, and report similar series of other formats", async () => {
    expect(
      (await findDuplicates(plan("dicom", 2, "X-1"), stored(2), sources(["2.25.7"]))).size,
    ).toBe(0);
    const similar = await findDuplicates(plan("png", 2, "MODENA-0003"), stored(2), sources([]));
    expect([...similar.values()]).toEqual([
      { pseudonym: "MODENA-0003", samePatient: true, exact: false },
    ]);
    expect((await findDuplicates(plan("png", 2, "MODENA-0099"), stored(2), sources([]))).size).toBe(
      0,
    );
  });
});
