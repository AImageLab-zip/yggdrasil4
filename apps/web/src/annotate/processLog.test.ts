import { validate } from "@yggdrasil/specs";
import { describe, expect, it } from "vitest";
import {
  BATCH_EVENTS,
  cameraChange,
  type LogIo,
  ProcessLog,
  type QueuedBatch,
  type StoreResult,
  strokeExtent,
  word,
} from "./processLog.ts";
import { ACTIVE_MS } from "./recorder.ts";

const SESSION = "0190f8a6-6000-7000-8000-000000000001";
const OTHER = "0190f8a6-6000-7000-8000-000000000002";
const PATIENT = "0190f8a6-1000-7000-8000-000000000001";
const SECOND = "0190f8a6-1000-7000-8000-000000000002";
const ANNOTATION = "0190f8a6-2000-7000-8000-000000000001";

function fakeIo(result: StoreResult = "stored") {
  const stored: QueuedBatch[] = [];
  const state = { now: 1_000_000, result };
  const io: LogIo = {
    async store(batch) {
      if (state.result === "stored") stored.push(batch);
      return state.result;
    },
    now: () => state.now,
  };
  return { io, stored, state };
}

const types = (batch: QueuedBatch | undefined) => batch?.document.events.map((e) => e.type);

describe("ProcessLog", () => {
  it("records a session's items, input and edits, and summarises each item visit", async () => {
    const { io, stored, state } = fakeIo();
    const known = new Set([SESSION]);
    const log = new ProcessLog(
      io,
      (id) => known.has(id),
      () => ({ type: "device", input: "fine" }),
    );
    log.record({ type: "undo" }); // Outside annotation mode: nothing.
    log.setItem({ patient: PATIENT });
    log.begin(SESSION);
    log.input();
    log.tick(5_000, true);
    log.navigate("slice", "CT_AXIAL");
    state.now += 100;
    log.navigate("slice", "CT_AXIAL");
    const edit = {
      type: "edit",
      task: "grade",
      annotation: ANNOTATION,
      target: { kind: "patient", id: PATIENT },
      action: "change",
    } as const;
    log.record(edit);
    log.record(edit);
    state.now += ACTIVE_MS + 1;
    log.tick(5_000, true);
    log.end(SESSION);
    await log.flush();

    expect(stored).toHaveLength(1);
    const [batch] = stored;
    expect(batch?.seq).toBe(0);
    expect(types(batch)).toEqual([
      "device",
      "item-open",
      "navigate",
      "edit",
      "idle",
      "item-close",
      "summary",
    ]);
    const events = batch?.document.events ?? [];
    expect(events[2]).toMatchObject({ what: "slice", viewport: "ct_axial", count: 2 });
    expect(events[2]?.durationMs).toBe(100);
    expect(events[3]).toMatchObject({ count: 2, item: { patient: PATIENT } });
    expect(events[4]).toMatchObject({ reason: "no-input" });
    expect(events.at(-1)).toMatchObject({
      activeMs: 5_000,
      counts: { navigate: 2, edit: 2, idle: 1 },
    });
    expect(validate("urn:ygg:schema:annotation-log:1", batch?.document).ok).toBe(true);
  });

  it("keeps only the device and summaries at the aggregate level, nothing when off", async () => {
    const { io, stored } = fakeIo();
    const log = new ProcessLog(
      io,
      () => true,
      () => ({ type: "device", input: "coarse" }),
    );
    log.setLevel("aggregate");
    log.setItem({ patient: PATIENT });
    log.begin(SESSION);
    log.record({ type: "undo" });
    log.setItem({ patient: SECOND });
    log.end(SESSION);
    await log.flush();
    expect(types(stored[0])).toEqual(["device", "summary", "summary"]);
    expect(stored[0]?.document.level).toBe("aggregate");

    log.setLevel("off");
    log.begin(OTHER);
    log.record({ type: "undo" });
    await log.flush();
    expect(stored).toHaveLength(1);
  });

  it("cuts batches as events pile up, and stores them once the server has the session", async () => {
    const { io, stored, state } = fakeIo("retry");
    const known = new Set<string>();
    const log = new ProcessLog(io, (id) => known.has(id));
    log.begin(SESSION);
    for (let n = 0; n < BATCH_EVENTS + 1; n++) log.record({ type: "undo" });
    await log.flush();
    // Cut, but not stored while the server does not have the session.
    expect(log.pending().map((batch) => batch.seq)).toEqual([0, 1]);
    known.add(SESSION);
    await log.flush();
    expect(log.pending()).toHaveLength(2);
    // The server refused for now: kept, then stored in order.
    state.result = "stored";
    await log.flush();
    expect(stored.map((batch) => [batch.seq, batch.document.events.length])).toEqual([
      [0, BATCH_EVENTS],
      [1, 1],
    ]);
  });

  it("moves the events of a session that never started to the next one", async () => {
    const { io, stored } = fakeIo();
    const known = new Set([OTHER]);
    const log = new ProcessLog(io, (id) => known.has(id));
    log.begin(SESSION);
    log.record({ type: "undo" });
    log.begin(OTHER); // The start failed; the recorder tried again under a new ID.
    log.record({ type: "redo" });
    await log.flush();
    expect(stored.map((batch) => [batch.session, types(batch)])).toEqual([
      [OTHER, ["undo", "redo"]],
    ]);
  });

  it("stops when the project turns the log off, and drops events the schema refuses", async () => {
    const { io, stored, state } = fakeIo();
    const log = new ProcessLog(io, () => true);
    log.begin(SESSION);
    log.record({ type: "tool", tool: "Not A Word!" });
    log.record({ type: "undo" });
    await log.flush();
    expect(types(stored[0])).toEqual(["undo"]);
    state.result = "off";
    log.record({ type: "redo" });
    await log.flush();
    log.record({ type: "redo" });
    await log.flush();
    expect(log.pending()).toHaveLength(0);
    expect(stored).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("tells zoom, rotation, slices and pans apart", () => {
    const base = {
      parallelScale: 100,
      focalPoint: [0, 0, 0],
      viewPlaneNormal: [0, 0, 1],
      viewUp: [0, 1, 0],
    } as const;
    expect(cameraChange(base, { ...base, parallelScale: 80 })).toBe("zoom");
    expect(cameraChange(base, { ...base, viewUp: [1, 0, 0] })).toBe("rotate");
    expect(cameraChange(base, { ...base, focalPoint: [0, 0, 2] })).toBe("slice");
    expect(cameraChange(base, { ...base, focalPoint: [5, 1, 0] })).toBe("pan");
    expect(cameraChange(base, base)).toBeUndefined();
    expect(cameraChange(undefined, base)).toBeUndefined();
  });

  it("measures a mask edit", () => {
    const diff = {
      indices: [3, 20, 21, 45],
      before: [0, 1, 2, 0],
      after: [1, 0, 1, 0],
    };
    // 4 × 4 slices: indices 3 (k 0), 20 and 21 (k 1), 45 (k 2).
    expect(strokeExtent(diff, [4, 4, 3])).toEqual({ added: 1, removed: 1, slices: [0, 2] });
  });

  it("makes words", () => {
    expect(word("CT_AXIAL")).toBe("ct_axial");
    expect(word("  viewport #2")).toBe("viewport-2");
    expect(word("")).toBeUndefined();
  });
});
