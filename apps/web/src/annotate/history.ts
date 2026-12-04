/**
 * An item's history (spec §12): the annotation sessions whose revisions touched its annotations,
 * or that deleted one, newest first. A member previews a session's final state (masks and shapes
 * in the viewer, answers in the panel), restores it (new revisions with that state, sealed and
 * signed here: the server never decrypts; annotations deleted since in another session come back,
 * and restoring never deletes) or deletes a session of theirs that has ended: the server flags it
 * and lists the annotations still at their state from it, each gets a revision with its state
 * from before the session (is deleted, if the session created it, or comes back, if the session
 * deleted it), and a last call deletes the session's masks.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { AnnotationPayload } from "@yggdrasil/specs";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { KEYED, keyWorker } from "../crypto/keys.ts";
import { checkId } from "../data/verify.ts";
import { projectKeysQuery } from "../projects/data.ts";
import {
  type Annotation,
  deleteAnnotation,
  encryptedPayload,
  type OpenedAnnotation,
  patientAnnotationsQuery,
  reviseAnnotation,
} from "./api.ts";

export type SessionHistory = Schemas["SessionHistory"];
export type SessionChange = Schemas["SessionChange"];
export type Revision = Schemas["RevisionOut"];

/** The item the task panel shows: the patient, and the study and series open, if any. */
export interface HistoryItem {
  readonly patientId: string;
  readonly studyId?: string | undefined;
  readonly seriesId?: string | undefined;
}

export const sessionHistoryQuery = (projectId: string, item: HistoryItem, userId?: string) =>
  queryOptions({
    queryKey: [
      ...KEYED,
      projectId,
      "annotation-sessions",
      item.patientId,
      item.studyId ?? "",
      item.seriesId ?? "",
    ],
    queryFn: async (): Promise<SessionHistory[]> =>
      unwrap(
        await api.GET("/v1/projects/{project_id}/annotation-sessions", {
          params: {
            path: { project_id: projectId },
            query: {
              patientId: item.patientId,
              ...(item.studyId && { studyId: item.studyId }),
              ...(item.seriesId && { seriesId: item.seriesId }),
            },
          },
        }),
      ),
    // A session of one's own still open (just left: ending once its saves are in) is read again.
    refetchInterval: (query) =>
      query.state.data?.some((entry) => entry.userId === userId && entry.endedAt === null)
        ? 3_000
        : false,
  });

/** Whether `session` can be deleted now: ended, not deleted yet, and nothing revised since. */
export function deletable(session: SessionHistory): boolean {
  return (
    session.endedAt !== null &&
    session.discardedAt === null &&
    session.changes.every((change) => change.standing !== "superseded")
  );
}

/**
 * Whether restoring `session` would change something: an annotation it left in place is not at
 * its final state (what it deleted is never deleted again by a restore).
 */
export function restorable(session: SessionHistory): boolean {
  return (
    session.discardedAt === null &&
    session.changes.some(
      (change) =>
        !change.deleted &&
        change.last !== null &&
        (change.standing === "reverted" ||
          change.standing === "superseded" ||
          (change.standing === "current" && change.current !== change.last)),
    )
  );
}

/** Region-level annotations last: their shape or mask comes back first. */
const shapesFirst = (row: Annotation) => (row.target.kind === "annotation" ? 1 : 0);

/** An annotation's state at one revision, opened. */
export interface State {
  readonly revision: Revision;
  readonly payload: AnnotationPayload;
}

/** What history reads and writes: the API and the key worker (a fake in tests). */
export interface HistoryIo {
  /** The annotation's row now, tombstones included; null when the server has none. */
  annotation(id: string): Promise<Annotation | null>;
  /** Its revisions, a tombstone's included. */
  revisions(id: string): Promise<Revision[]>;
  /** Opens `revision` of `row` (its payload checked against what it is bound to). */
  open(row: Annotation, revision: Revision): Promise<AnnotationPayload>;
  revise(row: Annotation, state: State, reverts?: string): Promise<void>;
  /** Brings back `row`, deleted in an annotation session, with `state`. */
  undelete(row: Annotation, state: State, reverts?: string): Promise<void>;
  remove(id: string): Promise<void>;
  discard(sessionId: string): Promise<Schemas["DiscardOut"]>;
}

/** Annotation `row` as it was at `revision`: what the worker opens and the viewer shows. */
export function atRevision(row: Annotation, revision: Revision): Annotation {
  return {
    ...row,
    revision: revision.revision,
    task: revision.task,
    provenance: revision.provenance,
    payload: revision.payload,
    assets: revision.assets,
    modified: revision.modified,
  };
}

async function stateAt(io: HistoryIo, row: Annotation, number: number): Promise<State> {
  const revision = (await io.revisions(row.id)).find((each) => each.revision === number);
  if (!revision) throw new Error(`Revision ${number} of ${row.id} is missing.`);
  return { revision, payload: await io.open(row, revision) };
}

/** The final state of `session` of the item's annotations, opened, for the viewer's preview. */
export async function sessionState(
  io: HistoryIo,
  session: SessionHistory,
): Promise<{ readonly row: Annotation; readonly payload: AnnotationPayload }[]> {
  const states = [];
  for (const change of session.changes) {
    // What it deleted is not there at its end.
    if (change.deleted || change.last === null) continue;
    const row = await io.annotation(change.annotationId);
    if (!row) continue;
    const { revision, payload } = await stateAt(io, row, change.last);
    states.push({ row: atRevision(row, revision), payload });
  }
  return states;
}

/**
 * Puts the item's annotations back to their state at the end of `session`: a new revision each
 * where they differ, bringing back those deleted since in another session (shapes before the
 * answers on them). What the session deleted, and what was deleted otherwise, stays as it is.
 * Returns the IDs of those it changed.
 */
export async function restoreSession(io: HistoryIo, session: SessionHistory): Promise<string[]> {
  const rows: {
    readonly row: Annotation;
    readonly last: number;
    readonly change: SessionChange;
  }[] = [];
  for (const change of session.changes) {
    if (change.deleted || change.last === null) continue;
    const row = await io.annotation(change.annotationId);
    if (row) rows.push({ row, last: change.last, change });
  }
  rows.sort((a, b) => shapesFirst(a.row) - shapesFirst(b.row));
  const restored: string[] = [];
  for (const { row, last, change } of rows) {
    if (row.deletedAt !== null) {
      // Deleted in a later session: it comes back; deleted otherwise, it stays deleted.
      if (change.standing !== "superseded") continue;
      await io.undelete(row, await stateAt(io, row, last));
    } else {
      if (change.standing === "current" && row.revision === last) continue;
      await io.revise(row, await stateAt(io, row, last));
    }
    restored.push(row.id);
  }
  return restored;
}

/**
 * Deletes ended session `sessionId` (every item it touched): flags it, puts each annotation still
 * at its state from it back to its state before it (deleting what it created first, so what it
 * deleted finds its place free, and bringing back shapes before the answers on them), and deletes
 * its masks. A retry finishes an interrupted one. Returns the IDs of the annotations it reverted,
 * deleted or brought back.
 */
export async function deleteSession(io: HistoryIo, sessionId: string): Promise<string[]> {
  const flagged = await io.discard(sessionId);
  const steps: {
    readonly row: Annotation;
    readonly before: number | null;
    readonly deleted: boolean;
  }[] = [];
  for (const { annotationId, before, deleted } of flagged.remaining) {
    const row = await io.annotation(annotationId);
    // Already where it should be (a retry): deleted, or back.
    if (!row || (row.deletedAt === null) === deleted) continue;
    steps.push({ row, before, deleted });
  }
  const order = (step: (typeof steps)[number]) =>
    (step.before === null ? 0 : step.deleted ? 2 : 1) * 2 + shapesFirst(step.row);
  steps.sort((a, b) => order(a) - order(b));
  const touched: string[] = [];
  for (const { row, before, deleted } of steps) {
    if (before === null) await io.remove(row.id);
    else if (deleted) await io.undelete(row, await stateAt(io, row, before), sessionId);
    else await io.revise(row, await stateAt(io, row, before), sessionId);
    touched.push(row.id);
  }
  const done = await io.discard(sessionId);
  if (done.remaining.length > 0) throw new Error("The session still has annotations to revert.");
  return touched;
}

/** The API's history IO for `projectId`, writing as the signed-in member. */
export function apiHistoryIo(queryClient: QueryClient, projectId: string): HistoryIo {
  const keys = () => queryClient.ensureQueryData(projectKeysQuery(projectId));
  const write = async (
    row: Annotation,
    { revision, payload }: State,
    reverts: string | undefined,
    undelete: boolean,
  ): Promise<void> => {
    const actor = row.provenance.actor;
    await reviseAnnotation(queryClient, projectId, {
      id: row.id,
      revision: row.revision + 1,
      task: revision.task,
      target: row.target,
      payload,
      status: revision.status === "draft" ? "draft" : "submitted",
      assets: revision.assets,
      derivedFrom: revision.provenance.derivedFrom ?? [],
      ...(revision.provenance.method === "automatic" && { method: "automatic" as const }),
      ...(row.consensus && { consensus: row.consensus }),
      ...(actor.kind === "user" && { author: actor.id }),
      ...(reverts && { reverts }),
      ...(undelete && { undelete }),
    });
  };
  const io: HistoryIo = {
    async annotation(id) {
      const result = await api.GET("/v1/projects/{project_id}/annotations/{annotation_id}", {
        params: { path: { project_id: projectId, annotation_id: id }, query: { deleted: true } },
      });
      if (result.response.status === 404) return null;
      return checkId("annotation", id, unwrap(result));
    },
    async revisions(id) {
      return unwrap(
        await api.GET("/v1/projects/{project_id}/annotations/{annotation_id}/revisions", {
          params: { path: { project_id: projectId, annotation_id: id }, query: { deleted: true } },
        }),
      );
    },
    async open(row, revision) {
      await keys();
      // A past revision, below what this reader has read as current: outside the revision floors.
      const [opened] = await keyWorker().openAnnotationRevisions(projectId, [
        encryptedPayload(atRevision(row, revision)),
      ]);
      if (!opened || "error" in opened) throw new Error(opened?.error ?? "unreadable");
      return opened.payload;
    },
    revise: (row, state, reverts) => write(row, state, reverts, false),
    undelete: (row, state, reverts) => write(row, state, reverts, true),
    remove: (id) => deleteAnnotation(projectId, id),
    async discard(sessionId) {
      return unwrap(
        await api.POST("/v1/projects/{project_id}/annotation-sessions/{session_id}/discard", {
          params: { path: { project_id: projectId, session_id: sessionId } },
        }),
      );
    },
  };
  return io;
}

/** After a restore or a deletion: the item's annotations and history are read again. */
export async function refreshHistory(
  queryClient: QueryClient,
  projectId: string,
  item: HistoryItem,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: patientAnnotationsQuery(projectId, item.patientId).queryKey,
    }),
    queryClient.invalidateQueries({
      queryKey: [...KEYED, projectId, "annotation-sessions"],
    }),
  ]);
}

/** An opened state for the viewer's preview layers. */
export function previewOf(state: {
  readonly row: Annotation;
  readonly payload: AnnotationPayload;
}): OpenedAnnotation {
  return { row: state.row, body: state.payload.body, payload: state.payload };
}

/**
 * A session not ended whose last heartbeat is older than this has no one working in it now (a
 * closed tab, a crash): the server ends it after 30 minutes.
 */
const IDLE_MS = 3 * 60_000;

/** Whether an open session has not been seen for a while. */
export function idle(entry: { lastSeenAt: string; endedAt: string | null }, now = Date.now()) {
  return entry.endedAt === null && now - Date.parse(entry.lastSeenAt) > IDLE_MS;
}
