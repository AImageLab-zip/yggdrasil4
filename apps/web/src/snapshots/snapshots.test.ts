import { ready, uuidv7 } from "@yggdrasil/crypto";
import { validate } from "@yggdrasil/specs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Annotation } from "../annotate/api.ts";
import { applyConsensus } from "../export/inputs.ts";
import {
  type CheckedSnapshot,
  compareSnapshots,
  countsOf,
  entryList,
  exportSnapshotOf,
  notesText,
  parseNotes,
  type SnapshotEntryRow,
  type SnapshotRow,
  tasksOf,
  UnverifiedSnapshot,
} from "./api.ts";
import { decodeSnapshotForm, EMPTY_SNAPSHOT_FORM } from "./form.ts";

beforeAll(ready);

const id = () => uuidv7();

function entry(
  kind: SnapshotEntryRow["kind"],
  objectId: string,
  revision: number | null = null,
  task: string | null = null,
  status: SnapshotEntryRow["status"] = null,
): SnapshotEntryRow {
  return { kind, id: objectId, revision, status, task };
}

describe("applying the consensus", () => {
  const row = (
    rowId: string,
    target: string,
    consensus?: string,
    frame?: number,
    task = "grade@2",
  ) =>
    ({
      id: rowId,
      task,
      target: { kind: "series", id: target },
      ...(consensus && { consensus }),
      ...(frame !== undefined && { frame }),
    }) as unknown as Annotation;

  it("keeps the consensus where there is one, every opinion elsewhere", () => {
    const rows = [
      row("a1", "s1"),
      row("a2", "s1"),
      row("c1", "s1", "majority-vote"),
      row("a3", "s2"),
      row("a4", "s2"),
      row("b1", "s1", undefined, undefined, "other@2"),
    ];
    expect(applyConsensus(rows).map((r) => r.id)).toEqual(["c1", "a3", "a4", "b1"]);
  });

  it("decides per video frame", () => {
    const rows = [
      row("f0", "v", undefined, 0),
      row("f1", "v", undefined, 1),
      row("c", "v", "staple", 1),
    ];
    expect(applyConsensus(rows).map((r) => r.id)).toEqual(["f0", "c"]);
  });
});

describe("the entries a statement signs", () => {
  it("are those the server lists, annotations at their revision, others at 0", () => {
    const [p, a] = [id(), id()];
    expect(
      entryList([entry("patient", p), entry("annotation", a, 3, "grade", "accepted")]),
    ).toEqual([
      { kind: "patient", id: p, revision: 0 },
      { kind: "annotation", id: a, revision: 3 },
    ]);
  });
});

describe("comparing two snapshots", () => {
  it("counts what was added, removed, revised and restatused, by kind and task", () => {
    const [p1, p2, a1, a2, a3, a4] = [id(), id(), id(), id(), id(), id()];
    const before = [
      entry("patient", p1),
      entry("annotation", a1, 1, "grade", "submitted"),
      entry("annotation", a2, 1, "grade", "submitted"),
      entry("annotation", a3, 2, "mask", "accepted"),
    ];
    const after = [
      entry("patient", p1),
      entry("patient", p2),
      entry("annotation", a1, 2, "grade", "submitted"),
      entry("annotation", a3, 2, "mask", "rejected"),
      entry("annotation", a4, 1, "mask", "submitted"),
    ];
    const { kinds, tasks } = compareSnapshots(before, after);
    const by = Object.fromEntries(kinds.map((k) => [k.kind, k]));
    expect(by.patient).toMatchObject({ before: 1, after: 2, added: 1, removed: 0 });
    expect(by.annotation).toMatchObject({
      before: 3,
      after: 3,
      added: 1,
      removed: 1,
      revised: 1,
      restatused: 1,
    });
    expect(tasks).toEqual([
      { task: "grade", before: 2, after: 1, added: 0, removed: 1, revised: 1 },
      { task: "mask", before: 1, after: 2, added: 1, removed: 0, revised: 0 },
    ]);
    expect(countsOf(after)).toEqual({ patient: 2, study: 0, series: 0, asset: 0, annotation: 3 });
    expect(tasksOf(after)).toEqual(["grade", "mask"]);
  });
});

describe("names, notes and the form", () => {
  it("round-trips the sealed name and notes", () => {
    expect(parseNotes(notesText({ name: "v1.0", notes: "First release" }))).toEqual({
      name: "v1.0",
      notes: "First release",
    });
    expect(parseNotes("not json")).toBeNull();
    expect(parseNotes(JSON.stringify({ name: 1 }))).toBeNull();
    expect(parseNotes(null)).toBeNull();
  });

  it("reads a stored form leniently", () => {
    expect(decodeSnapshotForm(null)).toBeNull();
    expect(decodeSnapshotForm("{")).toBeNull();
    expect(decodeSnapshotForm(JSON.stringify({ v: 2 }))).toBeNull();
    expect(decodeSnapshotForm(JSON.stringify({ v: 1, name: "v2", consensus: false }))).toEqual({
      ...EMPTY_SNAPSHOT_FORM,
      name: "v2",
      consensus: false,
    });
  });
});

describe("an export of a snapshot", () => {
  const row: SnapshotRow = {
    id: id(),
    createdBy: id(),
    created: "2026-10-13T09:00:00Z",
    sealed: "2026-10-13T09:01:00Z",
    manifestVersion: 3,
    consensus: true,
    notes: { id: id(), epoch: 1, enc: "AA==" },
    entries: 1,
    counts: { patient: 1, study: 0, series: 0, asset: 0, annotation: 0 },
    statement: { statement: "AQID", signature: "AA==" },
  };

  it("names the verified snapshot in valid parameters", () => {
    const signer = id();
    const checked: CheckedSnapshot = {
      row,
      entries: [entry("patient", id())],
      verification: { status: "verified", signer },
    };
    const snapshot = exportSnapshotOf(checked, "v1.0");
    expect(snapshot).toMatchObject({ id: row.id, name: "v1.0", signer, consensus: true });
    expect(snapshot.statementSha256).toBe(
      "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
    );
    const valid = validate("urn:ygg:schema:export:parameters:1", {
      formats: ["ygg-native"],
      snapshot,
    });
    expect(valid.ok).toBe(true);
  });

  it("refuses one whose statement does not verify", () => {
    const checked: CheckedSnapshot = {
      row,
      entries: [],
      verification: { status: "unverified", reason: "rejected" },
    };
    expect(() => exportSnapshotOf(checked, "v1.0")).toThrow(UnverifiedSnapshot);
  });
});
