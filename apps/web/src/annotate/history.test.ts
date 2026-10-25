import type { AnnotationPayload } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import type { Schemas } from "../api/client.ts";
import type { Annotation } from "./api.ts";
import {
  deletable,
  deleteSession,
  type HistoryIo,
  type Revision,
  restorable,
  restoreSession,
  type SessionChange,
  type SessionHistory,
} from "./history.ts";

const USER = "0192f0c4-0000-7000-8000-000000000001";
const SESSION = "0192f0c4-0000-7000-8000-0000000000aa";

function revision(number: number, choice: string, status = "draft"): Revision {
  return {
    revision: number,
    task: "finding@2",
    status: status as Revision["status"],
    provenance: { actor: { kind: "user", id: USER }, method: "manual" },
    modified: "2026-10-25T10:00:00Z",
    payload: { enc: choice, epoch: 1, keyMode: "derived" },
    assets: [],
  } as Revision;
}

/** Annotations and their revisions in memory; a payload's `enc` is its body's choice. */
class FakeIo implements HistoryIo {
  rows = new Map<string, Annotation>();
  history = new Map<string, Revision[]>();
  writes: string[] = [];
  discards: Schemas["DiscardOut"][] = [];

  add(id: string, choices: string[]): void {
    const revisions = choices.map((choice, i) => revision(i + 1, choice));
    this.history.set(id, revisions);
    this.rows.set(id, {
      id,
      revision: revisions.length,
      deletedAt: null,
      target: { kind: "series", id: "s" },
      provenance: { actor: { kind: "user", id: USER }, method: "manual" },
    } as unknown as Annotation);
  }

  choice(id: string): string | undefined {
    const row = this.rows.get(id);
    return this.history.get(id)?.find((r) => r.revision === row?.revision)?.payload.enc;
  }

  async annotation(id: string) {
    return this.rows.get(id) ?? null;
  }
  async revisions(id: string) {
    return this.history.get(id) ?? [];
  }
  async open(_row: Annotation, at: Revision): Promise<AnnotationPayload> {
    return { body: { choice: at.payload.enc } } as unknown as AnnotationPayload;
  }
  async revise(
    row: Annotation,
    state: { revision: Revision; payload: AnnotationPayload },
    reverts?: string,
  ) {
    const choice = (state.payload.body as unknown as { choice: string }).choice;
    const next = revision(row.revision + 1, choice, state.revision.status);
    this.history.get(row.id)?.push(next);
    this.rows.set(row.id, { ...row, revision: next.revision });
    this.writes.push(`${row.id}@${next.revision}=${choice}${reverts ? ` reverts ${reverts}` : ""}`);
  }
  async remove(id: string) {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, deletedAt: "2026-10-25T11:00:00Z" });
    this.writes.push(`delete ${id}`);
  }
  async discard() {
    const next = this.discards.shift();
    if (!next) throw new Error("no answer");
    return next;
  }
}

function change(id: string, first: number, last: number, current: number): SessionChange {
  return {
    annotationId: id,
    task: "finding",
    targetKind: "series",
    targetId: "s",
    first,
    last,
    current,
    standing: current === last ? "current" : "superseded",
  };
}

function session(changes: SessionChange[], ended = true): SessionHistory {
  return {
    id: SESSION,
    userId: USER,
    startedAt: "2026-10-25T09:00:00Z",
    lastSeenAt: "2026-10-25T10:00:00Z",
    endedAt: ended ? "2026-10-25T10:00:00Z" : null,
    activeSeconds: 600,
    items: 1,
    discardedAt: null,
    changes,
  };
}

const discardOut = (remaining: Schemas["DiscardOut"]["remaining"]): Schemas["DiscardOut"] => ({
  ...session([]),
  discardedAt: "2026-10-25T11:00:00Z",
  remaining,
});

describe("history", () => {
  it("restores a session's final state where the annotation moved on", async () => {
    const io = new FakeIo();
    io.add("a", ["one", "two", "three", "four"]);
    io.add("b", ["x"]);
    const old = session([change("a", 2, 3, 4), change("b", 1, 1, 1)]);
    expect(restorable(old)).toBe(true);
    expect(await restoreSession(io, old)).toEqual(["a"]);
    expect(io.writes).toEqual(["a@5=three"]);
    expect(restorable(session([change("b", 1, 1, 1)]))).toBe(false);
  });

  it("deletes a session: reverts what it changed, deletes what it created", async () => {
    const io = new FakeIo();
    io.add("a", ["one", "two", "three"]);
    io.add("c", ["new"]);
    io.discards = [
      discardOut([
        { annotationId: "a", before: 1 },
        { annotationId: "c", before: null },
      ]),
      discardOut([]),
    ];
    expect(await deleteSession(io, SESSION)).toEqual(["a", "c"]);
    expect(io.writes).toEqual([`a@4=one reverts ${SESSION}`, "delete c"]);
    expect(io.choice("a")).toBe("one");
  });

  it("fails when the server still holds the session's state", async () => {
    const io = new FakeIo();
    io.add("a", ["one", "two"]);
    io.discards = [
      discardOut([{ annotationId: "a", before: 1 }]),
      discardOut([{ annotationId: "a", before: 1 }]),
    ];
    await expect(deleteSession(io, SESSION)).rejects.toThrow();
  });

  it("deletes only ended sessions nothing revised since", () => {
    expect(deletable(session([change("a", 2, 3, 3)]))).toBe(true);
    expect(deletable(session([change("a", 2, 3, 3)], false))).toBe(false);
    expect(deletable(session([change("a", 2, 3, 4)]))).toBe(false);
  });
});
