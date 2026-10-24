import { uuidv7 } from "@yggdrasil/crypto";
import type { Manifest } from "@yggdrasil/specs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeLabelmapDraft } from "./labelmapDraft.ts";
import {
  AnnotationSession,
  type Backend,
  encodeDraft,
  encodeSketch,
  type ServerAnnotation,
  type SlotInfo,
  slotKey,
} from "./session.ts";
import { DraftSync, type SyncIo, type SyncTasks } from "./sync.ts";

const manifest = {
  manifestVersion: 3,
  tasks: [
    { id: "note", name: "Note", type: "ygg.value.text@1", level: "patient" },
    { id: "outline", name: "Outline", type: "ygg.geometry.polygon@1", level: "series" },
  ],
} as unknown as Manifest;

const tasks: SyncTasks = {
  manifest,
  isShape: (task) => task.id === "outline",
  selectorOf: () => undefined,
};

const patient = (id: string) => ({ kind: "patient" as const, id });

function backend(): Backend & { created: { info: SlotInfo; id: string; body: object }[] } {
  const created: { info: SlotInfo; id: string; body: object }[] = [];
  return {
    created,
    async create(info, id, body, status) {
      created.push({ info, id, body });
      return { id, revision: 1, status, body, updatedAt: new Date().toISOString() };
    },
    async revise() {
      throw new Error("no revise");
    },
    async submit(server) {
      return server;
    },
    async remove() {},
    async fetchMine() {
      return null;
    },
    async saveLocal() {},
    async deleteLocal() {},
  };
}

function io(
  answers: { annotationId: string; text?: string; error?: string }[],
  masks: { annotationId: string; plaintext?: Uint8Array; error?: string }[] = [],
): SyncIo & { deleted: string[] } {
  const deleted: string[] = [];
  return {
    deleted,
    loadAnswers: async () =>
      answers.map(({ annotationId, text, error }) =>
        error ? { annotationId, error } : { annotationId, text: text ?? "" },
      ),
    loadMasks: async () =>
      masks.map(({ annotationId, plaintext, error }) =>
        error
          ? { annotationId, error }
          : { annotationId, plaintext: plaintext ?? new Uint8Array() },
      ),
    deleteAnswer: async (id) => void deleted.push(`answer ${id}`),
    deleteMask: async (id) => void deleted.push(`mask ${id}`),
    fetchMine: async (): Promise<ServerAnnotation | null> => null,
  };
}

const draft = (id: string, task: string, target: string, text: string, savedAt: string) =>
  encodeDraft({ id, taskId: task, target: patient(target), base: 0, body: { text }, savedAt });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("background sync", () => {
  it("sends every answer draft of the project, oldest first, without its item open", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    const [a, b, p1, p2] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    const sync = new DraftSync(
      session,
      io([
        { annotationId: b, text: draft(b, "note", p2, "second", "2026-10-07T10:00:02Z") },
        { annotationId: a, text: draft(a, "note", p1, "first", "2026-10-07T10:00:01Z") },
      ]),
    );
    await sync.run(tasks);
    expect(api.created.map(({ id, info }) => [id, info.taskRef])).toEqual([
      [a, "note@3"],
      [b, "note@3"],
    ]);
    expect(session.get(slotKey("note", p1))).toMatchObject({ dirty: false });
    expect(sync.getSnapshot().problems).toEqual([]);
    session.dispose();
  });

  it("lists drafts that do not open, whose task is gone, and masks waiting for their series", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    const [gone, broken, sketch, mask, p] = [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    const header = {
      task: "outline",
      target: { kind: "series" as const, id: p },
      bases: [null],
      savedAt: "2026-10-07T10:00:00Z",
    };
    const syncIo = io(
      [
        { annotationId: gone, text: draft(gone, "extra", p, "orphaned", "2026-10-07T10:00:00Z") },
        { annotationId: broken, error: "no-epoch-key" },
        {
          annotationId: sketch,
          text: encodeSketch({
            id: sketch,
            taskId: "outline",
            target: { kind: "series" as const, id: p },
            labelId: "lesion",
            geometry: "Polygon",
            points: [[1, 2, 3]],
          }),
        },
      ],
      [{ annotationId: mask, plaintext: encodeLabelmapDraft(header, new Uint8Array([1, 2])) }],
    );
    const sync = new DraftSync(session, syncIo);
    await sync.run(tasks);
    // A shape in progress stays on the device; nothing reaches the server.
    expect(api.created).toEqual([]);
    const problems = sync.getSnapshot().problems;
    expect(problems.map((problem) => [problem.kind, problem.id])).toEqual([
      ["task-removed", gone],
      ["unreadable", broken],
      ["mask", mask],
    ]);
    expect(problems[0]).toMatchObject({ taskId: "extra", text: '{"text":"orphaned"}' });
    await sync.discard(problems[0] as never);
    expect(syncIo.deleted).toEqual([`answer ${gone}`]);
    expect(sync.getSnapshot().problems).toHaveLength(2);
    session.dispose();
  });

  it("merges problems by key: the list holds still across syncs, and discards stay gone", async () => {
    const session = new AnnotationSession(backend());
    const [gone, broken, p] = [uuidv7(), uuidv7(), uuidv7()];
    const syncIo = io([
      { annotationId: gone, text: draft(gone, "extra", p, "orphaned", "2026-10-07T10:00:00Z") },
      { annotationId: broken, error: "no-epoch-key" },
    ]);
    const sync = new DraftSync(session, syncIo);
    await sync.run(tasks);
    const first = sync.getSnapshot().problems;
    expect(first).toHaveLength(2);
    let changes = 0;
    sync.subscribe(() => {
      if (sync.getSnapshot().problems !== first) changes++;
    });
    await sync.run(tasks);
    expect(sync.getSnapshot().problems).toBe(first);
    expect(changes).toBe(0);
    // Discarded while a sync may still read its draft (this device store keeps it).
    await sync.discard(first[0] as never);
    await sync.run(tasks);
    expect(sync.getSnapshot().problems).toEqual([first[1]]);
    expect(sync.getSnapshot().problems[0]).toBe(first[1]);
    session.dispose();
  });

  it("leaves drafts the session already holds to it", async () => {
    const api = backend();
    const session = new AnnotationSession(api);
    const [a, p] = [uuidv7(), uuidv7()];
    const info: SlotInfo = {
      taskId: "note",
      taskRef: "note@3",
      type: "ygg.value.text@1",
      target: patient(p),
    };
    session.load([info], new Map(), []);
    const sync = new DraftSync(
      session,
      io([{ annotationId: a, text: draft(a, "note", p, "x", "2026-10-07T10:00:00Z") }]),
    );
    await sync.run(tasks);
    expect(api.created).toEqual([]);
    session.dispose();
  });
});
