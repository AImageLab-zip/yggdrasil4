import { describe, expect, it } from "vitest";
import type { OpenedRow } from "../crypto/service.ts";
import { assetGeometry, chunkRange } from "./assets.ts";
import { type ListedRow, ProjectIndex } from "./projectIndex.ts";

const encMeta = { enc: "", epoch: 1, keyMode: "derived" as const, revision: 0 };
const site = "01928c4e-0000-7000-8000-000000000001";

function patient(id: string, updatedAt: string, deletedAt: string | null = null): ListedRow {
  return { id, siteId: site, encMeta, createdAt: updatedAt, updatedAt, deletedAt, completion: {} };
}

function study(id: string, patientId: string, ordinal: number, updatedAt: string): ListedRow {
  return {
    id,
    siteId: site,
    encMeta,
    createdAt: updatedAt,
    updatedAt,
    deletedAt: null,
    patientId,
    ordinal,
  };
}

const named = (id: string, pseudonym: string, form = {}): OpenedRow => ({
  id,
  meta: { kind: "patient", pseudonym, form },
  revision: 0,
});

describe("ProjectIndex", () => {
  it("applies rows, tombstones and unreadable rows", () => {
    const index = new ProjectIndex();
    index.apply(
      "patient",
      [patient("a", "2026-10-04T10:00:00Z"), patient("b", "2026-10-04T10:01:00Z")],
      [named("a", "MO-001", { sex: { choice: "F" } }), { id: "b", error: "authentication-failed" }],
    );
    expect([...index.patients.keys()]).toEqual(["a"]);
    expect(index.unreadable.get("b")?.error).toBe("authentication-failed");
    expect(index.since("patient")).toBe("2026-10-04T10:00:00.000Z");
    expect(index.since("study")).toBeUndefined();

    // Re-listed by the margin: same version, skipped; a tombstone removes the row.
    expect(index.holds("patient", patient("a", "2026-10-04T10:00:00Z"))).toBe(true);
    expect(index.holds("patient", patient("a", "2026-10-04T10:02:00Z"))).toBe(false);
    index.apply("patient", [patient("b", "2026-10-04T10:03:00Z", "2026-10-04T10:03:00Z")], []);
    expect(index.unreadable.size).toBe(0);
    expect(index.since("patient")).toBe("2026-10-04T10:02:00.000Z");
  });

  it("clears everything, so the next sync starts over", () => {
    const index = new ProjectIndex();
    index.apply(
      "patient",
      [patient("a", "2026-10-04T10:00:00Z"), patient("b", "2026-10-04T10:01:00Z")],
      [named("a", "MO-001"), { id: "b", error: "authentication-failed" }],
    );
    index.apply(
      "study",
      [study("s", "a", 0, "2026-10-04T10:02:00Z")],
      [{ id: "s", meta: { kind: "study" }, revision: 0 }],
    );
    index.clear();
    expect(index.patients.size + index.studies.size + index.unreadable.size).toBe(0);
    expect(index.since("patient")).toBeUndefined();
    expect(index.since("study")).toBeUndefined();
    expect(index.studiesOf("a")).toEqual([]);
  });

  it("searches pseudonyms and form fields, and walks studies", () => {
    const index = new ProjectIndex();
    index.apply(
      "patient",
      [patient("a", "2026-10-04T10:00:00Z"), patient("b", "2026-10-04T10:00:00Z")],
      [named("a", "MO-002", { age: { value: 54 } }), named("b", "BO-001", { age: { value: 70 } })],
    );
    index.apply(
      "study",
      [study("s2", "a", 1, "2026-10-04T10:00:00Z"), study("s1", "a", 0, "2026-10-04T10:00:00Z")],
      [
        { id: "s2", meta: { kind: "study", label: "follow-up" }, revision: 0 },
        { id: "s1", meta: { kind: "study", label: "baseline" }, revision: 0 },
      ],
    );
    const old = (v: Readonly<Record<string, unknown>> | undefined) => Number(v?.value) > 60;
    expect(index.searchPatients().map((p) => p.meta.pseudonym)).toEqual(["BO-001", "MO-002"]);
    expect(index.searchPatients({ text: "mo" }).map((p) => p.id)).toEqual(["a"]);
    expect(index.searchPatients({ form: { age: old } }).map((p) => p.id)).toEqual(["b"]);
    expect(index.searchPatients({ form: { missing: (v) => v === undefined } })).toHaveLength(2);
    expect(index.studiesOf("a").map((s) => s.meta.label)).toEqual(["baseline", "follow-up"]);

    const copy = ProjectIndex.deserialize(index.serialize());
    expect(copy?.studiesOf("a").map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(copy?.since("patient")).toBe(index.since("patient"));
    expect(ProjectIndex.deserialize(new TextEncoder().encode('{"version":0}'))).toBeNull();
  });
});

describe("assetGeometry", () => {
  it("derives chunk counts and spans from the container size", () => {
    const chunk = 65536;
    expect(assetGeometry({ size: 37 + 16, chunkSize: chunk })).toEqual({
      chunkSize: chunk,
      chunkCount: 1,
      plaintextLength: 0,
    });
    const exact = assetGeometry({ size: 37 + 2 * (chunk + 16), chunkSize: chunk });
    expect(exact).toMatchObject({ chunkCount: 2, plaintextLength: 2 * chunk });
    const short = assetGeometry({ size: 37 + 2 * (chunk + 16) + 116, chunkSize: chunk });
    expect(short).toMatchObject({ chunkCount: 3, plaintextLength: 2 * chunk + 100 });
    expect(chunkRange(short, 2)).toEqual({
      start: 37 + 2 * (chunk + 16),
      end: short.plaintextLength + 37 + 48,
    });
    expect(() => assetGeometry({ size: 40, chunkSize: chunk })).toThrow();
  });
});
