/**
 * Background sync of the device drafts (CLAUDE.md's autosave invariant). After the keys
 * unlock (the workspace mounts) and when the browser comes back online, every annotation draft
 * kept on this device for the project reaches the server, oldest first, whether or not its item
 * is open: the draft becomes a slot of the annotation session, which saves it (or finds the
 * conflict) as it saves answers on screen. Nothing is dropped unseen; the sync lists, with their
 * reason, the drafts it cannot send:
 *
 * - drafts that do not open (`unreadable`: the key of their epoch is not held, or they fail to
 *   authenticate);
 * - drafts whose task is no longer in the published manifest (`task-removed`);
 * - labelmap drafts of series not open (`mask`): a mask is uploaded from the series' own
 *   geometry, so it waits for its series to open (the labelmap store restores it then).
 *
 * Drafts the server refuses for good, and drafts that met a newer version, stay slots of the
 * session (`stuck` or in conflict), which the task panel lists with these.
 */
import type { Manifest, Selector, Task } from "@yggdrasil/specs";
import type { Target } from "./api.ts";
import { decodeLabelmapDraft } from "./labelmapDraft.ts";
import {
  type AnnotationSession,
  decodeEntry,
  keyOfSlot,
  type LocalDraft,
  type ServerAnnotation,
  type SlotInfo,
  sameValue,
} from "./session.ts";

export type DraftProblem =
  | {
      readonly kind: "unreadable";
      /** Which store holds it: answers and shapes, or masks. */
      readonly store: "answer" | "mask";
      readonly id: string;
      readonly code: string;
    }
  | {
      readonly kind: "task-removed" | "mask";
      readonly store: "answer" | "mask";
      readonly id: string;
      readonly taskId: string;
      readonly target: Target;
      readonly savedAt: string;
      /** What the draft holds, as text the reader may copy (answers and shapes). */
      readonly text?: string;
    };

/** A problem's identity while it is listed: its store and draft. */
export const problemKey = (problem: DraftProblem): string => `${problem.store}|${problem.id}`;

/**
 * The problems a sync found, merged into those listed by key: a problem listed already keeps its
 * entry (the list does not flicker as syncs run), and the listed array itself is kept when
 * nothing changed.
 */
export function mergeProblems(
  listed: readonly DraftProblem[],
  found: readonly DraftProblem[],
): readonly DraftProblem[] {
  const before = new Map(listed.map((problem) => [problemKey(problem), problem]));
  const merged = found.map((problem) => {
    const kept = before.get(problemKey(problem));
    return kept && sameValue(kept, problem) ? kept : problem;
  });
  const same = merged.length === listed.length && merged.every((p, i) => p === listed[i]);
  return same ? listed : merged;
}

/** What the sync reads and deletes on the device, and reads from the server. */
export interface SyncIo {
  loadAnswers(): Promise<
    readonly ({ annotationId: string; text: string } | { annotationId: string; error: string })[]
  >;
  loadMasks(): Promise<
    readonly (
      | { annotationId: string; plaintext: Uint8Array }
      | { annotationId: string; error: string }
    )[]
  >;
  deleteAnswer(id: string): Promise<void>;
  deleteMask(id: string): Promise<void>;
  /** The reader's annotation of a slot on the server now, or null. */
  fetchMine(info: SlotInfo, id: string): Promise<ServerAnnotation | null>;
}

/** How the manifest on screen classifies tasks. */
export interface SyncTasks {
  readonly manifest: Manifest;
  readonly isShape: (task: Task) => boolean;
  /** The selector of a labelmap task's payloads (of video frame `frame` for a frame's mask). */
  readonly selectorOf: (task: Task, frame?: number) => Selector | undefined;
}

export interface SyncSnapshot {
  readonly running: boolean;
  readonly problems: readonly DraftProblem[];
}

/** The slot a draft kept on the device belongs to, under the manifest on screen. */
export function slotOfDraft(tasks: SyncTasks, draft: LocalDraft): SlotInfo | null {
  const task = tasks.manifest.tasks.find(({ id }) => id === draft.taskId);
  if (!task) return null;
  const selector = tasks.selectorOf(task, draft.frame);
  return {
    taskId: task.id,
    taskRef: `${task.id}@${tasks.manifest.manifestVersion}`,
    type: task.type,
    target: draft.target,
    ...(tasks.isShape(task) && { shape: draft.id }),
    ...(selector && { selector }),
    ...(draft.frame !== undefined && { frame: draft.frame }),
    ...(draft.reading === 2 && { reading: 2 }),
  };
}

export class DraftSync {
  private snapshot: SyncSnapshot = { running: false, problems: [] };
  private readonly listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private again = false;
  private closed = false;
  /** Problems discarded while a sync may still have read their draft: not listed again. */
  private readonly discarded = new Set<string>();

  constructor(
    private readonly session: AnnotationSession,
    private readonly io: SyncIo,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): SyncSnapshot => this.snapshot;

  private set(change: Partial<SyncSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) listener();
  }

  /** Runs a sync, or one more after the one running. */
  run(tasks: SyncTasks): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.set({ running: true });
    this.running = this.sync(tasks)
      .catch(() => {})
      .finally(() => {
        this.running = null;
        this.set({ running: false });
        if (this.again) {
          this.again = false;
          void this.run(tasks);
        }
      });
    return this.running;
  }

  private async sync(tasks: SyncTasks): Promise<void> {
    const problems: DraftProblem[] = [];
    const pending: { info: SlotInfo; draft: LocalDraft }[] = [];
    const known = (id: string) => tasks.manifest.tasks.some((task) => task.id === id);
    for (const entry of await this.io.loadAnswers()) {
      if ("error" in entry) {
        problems.push({
          kind: "unreadable",
          store: "answer",
          id: entry.annotationId,
          code: entry.error,
        });
        continue;
      }
      const decoded = decodeEntry(entry.annotationId, entry.text);
      if (!decoded) {
        problems.push({
          kind: "unreadable",
          store: "answer",
          id: entry.annotationId,
          code: "malformed",
        });
        continue;
      }
      const { taskId, target, savedAt } =
        decoded.kind === "answer" ? decoded.draft : decoded.sketch;
      if (!known(taskId)) {
        const text =
          decoded.kind === "answer"
            ? JSON.stringify(decoded.draft.body ?? null)
            : JSON.stringify(decoded.sketch.points);
        problems.push({
          kind: "task-removed",
          store: "answer",
          id: entry.annotationId,
          taskId,
          target,
          savedAt: savedAt ?? "",
          text,
        });
        continue;
      }
      // Shapes in progress stay on the device until the reader finishes them.
      if (decoded.kind !== "answer") continue;
      const info = slotOfDraft(tasks, decoded.draft);
      if (!info || this.session.holds(keyOfSlot(info), decoded.draft.id)) continue;
      pending.push({ info, draft: decoded.draft });
    }
    for (const entry of await this.io.loadMasks().catch(() => [])) {
      if ("error" in entry) {
        problems.push({
          kind: "unreadable",
          store: "mask",
          id: entry.annotationId,
          code: entry.error,
        });
        continue;
      }
      const decoded = decodeLabelmapDraft(entry.plaintext);
      entry.plaintext.fill(0);
      if (!decoded) {
        problems.push({
          kind: "unreadable",
          store: "mask",
          id: entry.annotationId,
          code: "malformed",
        });
        continue;
      }
      const { task, target, savedAt } = decoded.header;
      decoded.mask.fill(0);
      problems.push({
        kind: known(task) ? "mask" : "task-removed",
        store: "mask",
        id: entry.annotationId,
        taskId: task,
        target,
        savedAt,
      });
    }
    this.list(problems);
    // Oldest first, one at a time, as the session saves them.
    pending.sort((a, b) => a.draft.savedAt.localeCompare(b.draft.savedAt));
    for (const { info, draft } of pending) {
      if (this.closed) return;
      const key = keyOfSlot(info);
      if (this.session.holds(key, draft.id)) continue;
      // Without the server's version the session cannot tell a recovery from a conflict: an
      // offline browser waits for the next sync (the `online` event).
      const server = await this.io.fetchMine(info, draft.id);
      if (this.session.holds(key, draft.id)) continue;
      this.session.load([info], new Map(server ? [[key, server]] : []), [draft]);
      await this.session.saveServer(key);
    }
  }

  /** Lists what a sync found, by key (`mergeProblems`), leaving out drafts discarded meanwhile. */
  private list(found: readonly DraftProblem[]): void {
    const keys = new Set(found.map(problemKey));
    // A discarded draft no sync finds any more is gone for good.
    for (const key of this.discarded) if (!keys.has(key)) this.discarded.delete(key);
    const problems = mergeProblems(
      this.snapshot.problems,
      found.filter((problem) => !this.discarded.has(problemKey(problem))),
    );
    if (problems !== this.snapshot.problems) this.set({ problems });
  }

  /** Forgets a listed draft: deletes it from the device. */
  async discard(problem: DraftProblem): Promise<void> {
    const key = problemKey(problem);
    this.discarded.add(key);
    try {
      if (problem.store === "answer") await this.io.deleteAnswer(problem.id);
      else if (problem.store === "mask") await this.io.deleteMask(problem.id);
    } catch (error) {
      this.discarded.delete(key);
      throw error;
    }
    this.set({ problems: this.snapshot.problems.filter((p) => problemKey(p) !== key) });
  }

  // As a keeper of the page's autosave (`../autosave.ts`): it keeps nothing of its own.
  flushLocal(): void {}
  keepLocal(): Promise<void> {
    return Promise.resolve();
  }
  unkept(): boolean {
    return false;
  }
  close(): void {
    this.closed = true;
  }
}
