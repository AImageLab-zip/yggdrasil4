import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client.ts";
import type { WorkingState } from "./labelmaps.ts";
import type { SlotState } from "./session.ts";
import { type SyncInput, summarize, transientKind } from "./syncState.ts";

const slot = (state: Partial<SlotState>): SlotState => ({
  info: {
    taskId: "note",
    taskRef: "note@1",
    type: "ygg.value.text@1",
    target: { kind: "patient", id: "p" },
  },
  id: "a",
  value: "x",
  server: null,
  dirty: false,
  local: false,
  saving: false,
  ...state,
});
const mask = (state: Partial<WorkingState>): WorkingState => ({
  dirty: false,
  saving: false,
  local: false,
  ...state,
});
const input = (part: Partial<SyncInput>): SyncInput => ({
  slots: [],
  masks: [],
  problems: 0,
  online: true,
  running: false,
  ...part,
});

describe("summarize", () => {
  it("tells a failing server from a lost connection", () => {
    expect(transientKind(new TypeError("Failed to fetch"))).toBe("offline");
    expect(transientKind(new ApiError(new Response(null, { status: 503 }), null))).toBe("server");
    const failing = slot({ dirty: true, error: "server" });
    expect(summarize(input({ slots: [failing] })).kind).toBe("server");
    expect(summarize(input({ masks: [mask({ dirty: true, error: "server" })] })).kind).toBe(
      "server",
    );
    // No network says more than a failing server.
    expect(summarize(input({ slots: [failing], online: false })).kind).toBe("offline");
  });

  it("is synced with nothing pending", () => {
    expect(summarize(input({ slots: [slot({})], masks: [mask({})] })).kind).toBe("synced");
  });

  it("is syncing while an answer, a mask or the background sync is on its way", () => {
    expect(summarize(input({ slots: [slot({ dirty: true })] })).kind).toBe("syncing");
    expect(summarize(input({ slots: [slot({ saving: true })] })).kind).toBe("syncing");
    expect(summarize(input({ masks: [mask({ dirty: true })] })).kind).toBe("syncing");
    // A mask waiting for its slot's first save is pending, not failed.
    expect(summarize(input({ masks: [mask({ dirty: true, error: "no-slot" })] })).kind).toBe(
      "syncing",
    );
    expect(summarize(input({ running: true })).kind).toBe("syncing");
  });

  it("is offline when the browser is, or a save could not reach the server", () => {
    expect(summarize(input({ online: false })).kind).toBe("offline");
    expect(summarize(input({ slots: [slot({ dirty: true, error: "offline" })] })).kind).toBe(
      "offline",
    );
    expect(summarize(input({ masks: [mask({ dirty: true, error: "offline" })] })).kind).toBe(
      "offline",
    );
  });

  it("is a problem on a listed draft, a conflict or a failing save, worst first", () => {
    const offline = { online: false };
    expect(summarize(input({ ...offline, problems: 1 })).kind).toBe("problem");
    const conflict = slot({ conflict: { reason: "changed", server: null } });
    expect(summarize(input({ ...offline, slots: [conflict] }))).toEqual({
      kind: "problem",
      errors: [],
      conflicts: 1,
    });
    const failing = [
      slot({ dirty: true, error: "http-500" }),
      slot({ dirty: true, error: "http-500" }),
    ];
    expect(summarize(input({ slots: failing, masks: [mask({ error: "too-large" })] }))).toEqual({
      kind: "problem",
      errors: ["http-500", "too-large"],
      conflicts: 0,
    });
  });

  it("leaves refusals to the list of drafts", () => {
    // A refused answer is listed (problems), not counted again as a failing save.
    const refused = slot({ dirty: true, error: "invalid-body", stuck: true });
    expect(summarize(input({ slots: [refused], problems: 1 })).errors).toEqual([]);
  });
});
