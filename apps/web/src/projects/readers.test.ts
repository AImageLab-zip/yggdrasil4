import { describe, expect, it } from "vitest";
import { readerProgress } from "./readers.ts";

const row = (
  actor: { kind: "user" | "processor"; id: string },
  task: string,
  status: "draft" | "submitted" | "proposal",
  updatedAt: string,
  extra: { consensus?: object; reference?: boolean; deletedAt?: string } = {},
) =>
  ({
    task,
    status,
    updatedAt,
    provenance: { actor, method: "manual" },
    consensus: extra.consensus ?? null,
    reference: extra.reference ?? false,
    deletedAt: extra.deletedAt ?? null,
  }) as unknown as Parameters<typeof readerProgress>[0][number];

describe("readerProgress", () => {
  it("counts each reader's annotations per task and status, most submitted first", () => {
    const a = { kind: "user" as const, id: "a" };
    const b = { kind: "user" as const, id: "b" };
    const p = { kind: "processor" as const, id: "p" };
    const rows = readerProgress([
      row(a, "grade@1", "submitted", "2026-11-01T10:00:00Z"),
      row(a, "grade@2", "draft", "2026-11-03T10:00:00Z"),
      row(b, "grade@2", "submitted", "2026-11-02T10:00:00Z"),
      row(b, "lesion@2", "submitted", "2026-11-01T10:00:00Z"),
      row(p, "lesion@2", "proposal", "2026-11-04T10:00:00Z"),
      row(a, "grade@2", "submitted", "2026-11-05T10:00:00Z", { consensus: {} }),
      row(a, "grade@2", "submitted", "2026-11-05T10:00:00Z", { reference: true }),
      row(b, "grade@2", "submitted", "2026-11-06T10:00:00Z", { deletedAt: "2026-11-06T10:00:00Z" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["b", "a", "p"]);
    expect(rows[0]?.total).toEqual({ submitted: 2, draft: 0, proposal: 0 });
    expect(rows[1]?.tasks.get("grade")).toEqual({ submitted: 1, draft: 1, proposal: 0 });
    expect(rows[1]?.lastActive).toBe("2026-11-03T10:00:00Z");
    expect(rows[2]).toMatchObject({ kind: "processor", total: { proposal: 1 } });
  });
});
