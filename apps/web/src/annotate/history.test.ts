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
  type State,
  sessionState,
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

  add(id: string, choices: string[], { deleted = false, region = false } = {}): void {
    const revisions = choices.map((choice, i) => revision(i + 1, choice));
    this.history.set(id, revisions);
    this.rows.set(id, {
      id,
      revision: revisions.length,
      deletedAt: deleted ? "2026-10-25T10:30:00Z" : null,
      target: region ? { kind: "annotation", id: "a" } : { kind: "series", id: "s" },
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
  async revise(row: Annotation, state: State, reverts?: string) {
    this.write(row, state, reverts, "");
  }
  async undelete(row: Annotation, state: State, reverts?: string) {
    this.write(row, state, reverts, "undelete ");
  }
  private write(row: Annotation, state: State, reverts: string | undefined, what: string) {
    const choice = (state.payload.body as unknown as { choice: string }).choice;
    const next = revision(row.revision + 1, choice, state.revision.status);
    this.history.get(row.id)?.push(next);
    this.rows.set(row.id, { ...row, revision: next.revision, deletedAt: null });
    this.writes.push(
      `${what}${row.id}@${next.revision}=${choice}${reverts ? ` reverts ${reverts}` : ""}`,
    );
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

function change(
  id: string,
  first: number,
  last: number,
  current: number,
  extra: Partial<SessionChange> = {},
): SessionChange {
  return {
    annotationId: id,
    task: "finding",
    targetKind: "series",
    targetId: "s",
    first,
    last,
    before: first > 1 ? first - 1 : null,
    deleted: false,
    current,
    standing: current === last ? "current" : "superseded",
    ...extra,
  };
}

/** A session's deletion of an annotation at revision `at`, which it did not revise. */
function deletion(id: string, at: number, current: number): SessionChange {
  return {
    ...change(id, 0, 0, current),
    first: null,
    last: null,
    before: at,
    deleted: true,
    standing: current === at ? "current" : "superseded",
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
        { annotationId: "a", before: 1, deleted: false },
        { annotationId: "c", before: null, deleted: false },
      ]),
      discardOut([]),
    ];
    expect(await deleteSession(io, SESSION)).toEqual(["c", "a"]);
    expect(io.writes).toEqual(["delete c", `a@4=one reverts ${SESSION}`]);
    expect(io.choice("a")).toBe("one");
  });

  it("fails when the server still holds the session's state", async () => {
    const io = new FakeIo();
    io.add("a", ["one", "two"]);
    io.discards = [
      discardOut([{ annotationId: "a", before: 1, deleted: false }]),
      discardOut([{ annotationId: "a", before: 1, deleted: false }]),
    ];
    await expect(deleteSession(io, SESSION)).rejects.toThrow();
  });

  it("deletes a session: what it created goes first, what it deleted comes back, shapes first", async () => {
    const io = new FakeIo();
    io.add("answer", ["a", "b"], { deleted: true, region: true });
    io.add("shape", ["s1", "s2"], { deleted: true });
    io.add("newer", ["n"]);
    io.add("kept", ["k1", "k2"]);
    io.discards = [
      discardOut([
        { annotationId: "answer", before: 2, deleted: true },
        { annotationId: "kept", before: 1, deleted: false },
        { annotationId: "newer", before: null, deleted: false },
        { annotationId: "shape", before: 1, deleted: true },
      ]),
      discardOut([]),
    ];
    expect(await deleteSession(io, SESSION)).toEqual(["newer", "kept", "shape", "answer"]);
    expect(io.writes).toEqual([
      "delete newer",
      `kept@3=k1 reverts ${SESSION}`,
      `undelete shape@3=s1 reverts ${SESSION}`,
      `undelete answer@3=b reverts ${SESSION}`,
    ]);
  });

  it("restores what a later session deleted, never deletes, and previews the rest", async () => {
    const io = new FakeIo();
    io.add("gone", ["g1", "g2"], { deleted: true });
    io.add("otherwise", ["o1"], { deleted: true });
    io.add("mine", ["m1"], { deleted: true });
    const old = session([
      change("gone", 1, 2, 2, { standing: "superseded" }),
      change("otherwise", 1, 1, 1, { standing: "deleted" }),
      deletion("mine", 1, 1),
    ]);
    expect(restorable(old)).toBe(true);
    expect(restorable(session([deletion("mine", 1, 1)]))).toBe(false);
    const preview = await sessionState(io, old);
    expect(preview.map(({ row }) => row.id)).toEqual(["gone", "otherwise"]);
    expect(await restoreSession(io, old)).toEqual(["gone"]);
    expect(io.writes).toEqual(["undelete gone@3=g2"]);
  });

  it("deletes only ended sessions nothing revised since", () => {
    expect(deletable(session([change("a", 2, 3, 3)]))).toBe(true);
    expect(deletable(session([change("a", 2, 3, 3)], false))).toBe(false);
    expect(deletable(session([change("a", 2, 3, 4)]))).toBe(false);
  });
});

describe("idle sessions", () => {
  it("calls an open session idle once its last heartbeat is a few minutes old", async () => {
    const { idle } = await import("./HistorySection.tsx");
    const now = Date.parse("2026-11-20T12:00:00Z");
    expect(idle({ endedAt: null, lastSeenAt: "2026-11-20T11:59:00Z" }, now)).toBe(false);
    expect(idle({ endedAt: null, lastSeenAt: "2026-11-20T11:50:00Z" }, now)).toBe(true);
    expect(idle({ endedAt: "2026-11-20T11:55:00Z", lastSeenAt: "2026-11-20T11:50:00Z" }, now)).toBe(
      false,
    );
  });
});
