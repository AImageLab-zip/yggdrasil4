import { describe, expect, it } from "vitest";
import type { Schemas } from "../api/client.ts";
import { readerProgress } from "./readers.ts";

type Row = Schemas["ReaderActivity"];

const reader = (row: Partial<Row> & Pick<Row, "kind" | "id">): Row => ({
  tasks: [],
  draft: 0,
  submitted: 0,
  proposal: 0,
  lastActive: "2026-11-01T10:00:00Z",
  activeSeconds: 0,
  sessions: 0,
  items: 0,
  ...row,
});

describe("readerProgress", () => {
  it("keeps the server's members and processors in its order, by task", () => {
    const rows = readerProgress([
      reader({
        kind: "user",
        id: "b",
        submitted: 2,
        tasks: [{ task: "grade", submitted: 2, draft: 0, proposal: 0, lastActive: null }],
        activeSeconds: 3600,
        sessions: 2,
      }),
      reader({ kind: "user", id: "a", submitted: 1, draft: 1 }),
      reader({ kind: "processor", id: "p", proposal: 1 }),
      reader({ kind: "dataset", id: "Ground truth", submitted: 5 }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["b", "a", "p"]);
    expect(rows[0]?.tasks.get("grade")).toEqual({ submitted: 2, draft: 0, proposal: 0 });
    expect(rows[0]).toMatchObject({ activeSeconds: 3600, sessions: 2 });
    expect(rows[1]?.total).toEqual({ submitted: 1, draft: 1, proposal: 0 });
    expect(rows[2]).toMatchObject({ kind: "processor", total: { proposal: 1 } });
  });

  it("leaves out a member with only a session and nothing saved yet", () => {
    expect(readerProgress([reader({ kind: "user", id: "a", lastActive: null })])).toEqual([]);
  });
});
