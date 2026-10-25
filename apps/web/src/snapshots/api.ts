/**
 * Dataset snapshots (spec §14, architecture §33): a frozen release of the project, every
 * object it holds and each annotation at a revision, so that an export of it comes out the same
 * however the annotations change later.
 *
 * Making one: this client works out the objects as an export of the whole project would
 * (`collectInputs`: the verified index's patients, studies and series, their complete source
 * assets, every task's annotations of the chosen statuses with the derived assets their verified
 * payloads name), with the consensus applied when the admin asks (a recorded consensus replaces,
 * on its task and target, the readers' annotations it combines). It seals the name and notes
 * as a `project-text` small object whose ID is the snapshot's, posts the draft and the entries,
 * then signs the snapshot statement (YGG1 1.6 §6.4) over them in the crypto worker and seals it.
 *
 * Reading one: the entries are listed and the statement verified against the verified log before
 * a snapshot is compared or exported, so a server that adds, drops or swaps an entry is caught.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { type SnapshotEntry, statementHash, uuidv7 } from "@yggdrasil/crypto";
import type { ExportSnapshot } from "@yggdrasil/specs";
import { type Annotation, encryptedPayload, taskIdOf } from "../annotate/api.ts";
import { api, type Schemas, unwrap } from "../api/client.ts";
import type { EncryptedPayload, OpenedPayload } from "../crypto/data.ts";
import { fromBase64, KEYED, keyWorker, toBase64 } from "../crypto/keys.ts";
import type { KeyService } from "../crypto/service.ts";
import type { ProjectIndex } from "../data/projectIndex.ts";
import {
  collectInputs,
  type ExportScope,
  type LeftOut,
  type Matched,
  type ScopeWorker,
} from "../export/inputs.ts";
import { type Resolved, resolve } from "../export/selection.ts";
import { openedQuery, projectKeysQuery } from "../projects/data.ts";
import { onLatestLog } from "../projects/members.ts";
import { verifiedTaskTypes } from "../projects/published.ts";

export type SnapshotRow = Schemas["SnapshotOut"];
export type SnapshotEntryRow = Schemas["SnapshotEntryOut"];
export type EntryKind = Schemas["SnapshotEntryKind"];

/** At most this many entries per request (the server's limit). */
const ENTRY_BATCH = 10_000;
const PAGE = 10_000;
const OPEN_BATCH = 200;

const path = (projectId: string) => ({ path: { project_id: projectId } });
const snapshotPath = (projectId: string, snapshotId: string) => ({
  path: { project_id: projectId, snapshot_id: snapshotId },
});

/** The project's snapshots, drafts included, newest first. */
export const snapshotsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "snapshots"],
    queryFn: async () => {
      const items: SnapshotRow[] = [];
      let after: string | undefined;
      do {
        const page = unwrap(
          await api.GET("/v1/projects/{project_id}/snapshots", {
            params: { ...path(projectId), query: { after, limit: 500 } },
          }),
        );
        items.push(...page.items);
        after = page.next ?? undefined;
      } while (after);
      return items;
    },
  });

export async function refreshSnapshots(queryClient: QueryClient, projectId: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["projects", projectId, "snapshots"] }),
    queryClient.invalidateQueries({ queryKey: ["projects", projectId, "audit"] }),
  ]);
}

/** A snapshot's name and notes, as its sealed `project-text` holds them (JSON). */
export interface SnapshotNotes {
  readonly name: string;
  readonly notes: string;
}

export function notesText(notes: SnapshotNotes): string {
  return JSON.stringify({ name: notes.name, notes: notes.notes });
}

/** The name and notes in a sealed text, or null when it is not the snapshot format. */
export function parseNotes(text: string | null): SnapshotNotes | null {
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (typeof value.name !== "string" || typeof value.notes !== "string") return null;
    return { name: value.name, notes: value.notes };
  } catch {
    return null;
  }
}

/** A snapshot's name and notes, opened in the crypto worker. */
export const notesQuery = (projectId: string, row: SnapshotRow) =>
  queryOptions({
    ...openedQuery(projectId, row.notes, "project-text"),
    select: (bytes: Uint8Array) => {
      try {
        return parseNotes(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        return null;
      }
    },
  });

/** Every entry of a snapshot, in object ID order. */
export async function snapshotEntries(
  projectId: string,
  snapshotId: string,
): Promise<SnapshotEntryRow[]> {
  const entries: SnapshotEntryRow[] = [];
  let after: string | undefined;
  do {
    const page = unwrap(
      await api.GET("/v1/projects/{project_id}/snapshots/{snapshot_id}/entries", {
        params: { ...snapshotPath(projectId, snapshotId), query: { after, limit: PAGE } },
      }),
    );
    entries.push(...page.items);
    after = page.next ?? undefined;
  } while (after);
  return entries;
}

/** Entries as a statement encodes them: annotations at their revision, others at 0. */
export function entryList(
  entries: readonly { kind: EntryKind; id: string; revision?: number | null }[],
): SnapshotEntry[] {
  return entries.map((entry) => ({
    kind: entry.kind,
    id: entry.id,
    revision: entry.revision ?? 0,
  }));
}

export type Verification =
  | { readonly status: "verified"; readonly signer: string }
  | { readonly status: "unverified"; readonly reason: string }
  | { readonly status: "draft" };

/** A snapshot checked against its statement and the verified log, with its entries. */
export interface CheckedSnapshot {
  readonly row: SnapshotRow;
  readonly entries: readonly SnapshotEntryRow[];
  readonly verification: Verification;
}

/** Lists a snapshot's entries and verifies its statement over them (YGG1 1.6 §6.4). */
export async function checkSnapshot(
  projectId: string,
  row: SnapshotRow,
  worker: Pick<KeyService, "verifySnapshotStatement"> = keyWorker(),
): Promise<CheckedSnapshot> {
  const entries = await snapshotEntries(projectId, row.id);
  if (row.statement === null) return { row, entries, verification: { status: "draft" } };
  const result = await worker.verifySnapshotStatement(
    projectId,
    {
      statement: fromBase64(row.statement.statement),
      signature: fromBase64(row.statement.signature),
    },
    {
      snapshotId: row.id,
      manifestVersion: row.manifestVersion,
      consensus: row.consensus,
      entries: entryList(entries),
      notes: fromBase64(row.notes.enc),
    },
  );
  const verification: Verification =
    "signer" in result
      ? { status: "verified", signer: result.signer }
      : { status: "unverified", reason: result.error };
  return { row, entries, verification };
}

export const checkedSnapshotQuery = (projectId: string, row: SnapshotRow) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "snapshot", row.id, row.sealed, "checked"],
    queryFn: async ({ client }) => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      return checkSnapshot(projectId, row);
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

/** The tasks a snapshot's annotations answer, as the server names them. */
export function tasksOf(entries: readonly SnapshotEntryRow[]): string[] {
  const tasks = new Set<string>();
  for (const entry of entries) if (entry.task) tasks.add(entry.task);
  return [...tasks].sort();
}

export function countsOf(entries: readonly SnapshotEntryRow[]): Record<EntryKind, number> {
  const counts: Record<EntryKind, number> = {
    patient: 0,
    study: 0,
    series: 0,
    asset: 0,
    annotation: 0,
  };
  for (const entry of entries) counts[entry.kind]++;
  return counts;
}

// --- Comparing --------------------------------------------------------------------------------

export interface KindChange {
  readonly kind: EntryKind;
  readonly before: number;
  readonly after: number;
  readonly added: number;
  readonly removed: number;
  /** Annotations at another revision in the later snapshot. */
  readonly revised: number;
  /** Annotations whose status the later snapshot records differently. */
  readonly restatused: number;
}

export interface TaskChange {
  readonly task: string;
  readonly before: number;
  readonly after: number;
  readonly added: number;
  readonly removed: number;
  readonly revised: number;
}

export interface Comparison {
  readonly kinds: readonly KindChange[];
  readonly tasks: readonly TaskChange[];
}

const KINDS: readonly EntryKind[] = ["patient", "study", "series", "asset", "annotation"];

/** What changed from snapshot `before` to snapshot `after`, per kind and per task. */
export function compareSnapshots(
  before: readonly SnapshotEntryRow[],
  after: readonly SnapshotEntryRow[],
): Comparison {
  const old = new Map(before.map((entry) => [entry.id, entry]));
  const now = new Map(after.map((entry) => [entry.id, entry]));
  const kinds = KINDS.map((kind): KindChange => {
    const was = before.filter((e) => e.kind === kind);
    const is = after.filter((e) => e.kind === kind);
    let revised = 0;
    let restatused = 0;
    for (const entry of is) {
      const previous = old.get(entry.id);
      if (!previous) continue;
      if (previous.revision !== entry.revision) revised++;
      else if (previous.status !== entry.status) restatused++;
    }
    return {
      kind,
      before: was.length,
      after: is.length,
      added: is.filter((e) => !old.has(e.id)).length,
      removed: was.filter((e) => !now.has(e.id)).length,
      revised,
      restatused,
    };
  });
  const tasks = new Map<
    string,
    { before: number; after: number; added: number; removed: number; revised: number }
  >();
  const of = (task: string) => {
    let found = tasks.get(task);
    if (!found) {
      found = { before: 0, after: 0, added: 0, removed: 0, revised: 0 };
      tasks.set(task, found);
    }
    return found;
  };
  for (const entry of before) {
    if (entry.kind !== "annotation") continue;
    const row = of(entry.task ?? "?");
    row.before++;
    if (!now.has(entry.id)) row.removed++;
  }
  for (const entry of after) {
    if (entry.kind !== "annotation") continue;
    const row = of(entry.task ?? "?");
    row.after++;
    const previous = old.get(entry.id);
    if (!previous) row.added++;
    else if (previous.revision !== entry.revision) row.revised++;
  }
  return {
    kinds,
    tasks: [...tasks.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([task, counts]) => ({ task, ...counts })),
  };
}

// --- Making one -------------------------------------------------------------------------------

export interface SnapshotOptions {
  readonly name: string;
  readonly notes: string;
  /**
   * A recorded consensus replaces the readers' annotations it combines, and the latest
   * correction those it corrects.
   */
  readonly consensus: boolean;
}

export type SnapshotPhase = "collect" | "entries" | "seal";

export interface SnapshotProgress {
  readonly phase: SnapshotPhase;
  readonly done: number;
  readonly total: number;
}

/** Every patient, study and series the verified index holds. */
export function everything(index: ProjectIndex): Resolved {
  return resolve(
    index,
    new Set([...index.patients.keys(), ...index.studies.keys(), ...index.series.keys()]),
  );
}

export interface MadeSnapshot {
  readonly row: SnapshotRow;
  readonly scope: ExportScope;
}

/** Works out, posts, signs and seals a snapshot of the whole project. */
export async function createSnapshot(
  queryClient: QueryClient,
  projectId: string,
  manifestVersion: number,
  index: ProjectIndex,
  options: SnapshotOptions,
  progress: (p: SnapshotProgress) => void,
): Promise<MadeSnapshot> {
  progress({ phase: "collect", done: 0, total: 0 });
  const types = await verifiedTaskTypes(queryClient, projectId);
  const scope = await collectInputs(
    projectId,
    everything(index),
    {
      tasks: [...types.keys()].map((task) => ({ task, labels: null })),
      statuses: ["submitted"],
      consensus: options.consensus,
    },
    { types, progress: (done) => progress({ phase: "collect", done, total: 0 }) },
  );
  if (scope.inputs.length === 0) throw new EmptySnapshot();
  const snapshotId = uuidv7();
  const entries = scope.inputs.map((input) => ({
    kind: input.kind,
    id: input.ref.id,
    ...(input.revision !== undefined && { revision: input.revision }),
  }));
  const plaintext = new TextEncoder().encode(notesText(options));
  const draft = await onLatestLog(queryClient, projectId, async () => {
    const { epoch, sealed } = await keyWorker().sealSmall(
      projectId,
      { context: { type: "project-text" }, objectId: snapshotId },
      plaintext,
    );
    return unwrap(
      await api.POST("/v1/projects/{project_id}/snapshots", {
        params: path(projectId),
        body: {
          id: snapshotId,
          manifestVersion,
          consensus: options.consensus,
          notes: { id: snapshotId, epoch, enc: toBase64(sealed) },
        },
      }),
    );
  });
  let done = 0;
  progress({ phase: "entries", done, total: entries.length });
  for (let at = 0; at < entries.length; at += ENTRY_BATCH) {
    const batch = entries.slice(at, at + ENTRY_BATCH);
    unwrap(
      await api.POST("/v1/projects/{project_id}/snapshots/{snapshot_id}/entries", {
        params: snapshotPath(projectId, snapshotId),
        body: { entries: batch },
      }),
    );
    done += batch.length;
    progress({ phase: "entries", done, total: entries.length });
  }
  progress({ phase: "seal", done: 0, total: 1 });
  const row = await onLatestLog(queryClient, projectId, async () => {
    const signed = await keyWorker().signSnapshotStatement(projectId, {
      snapshotId,
      manifestVersion,
      consensus: options.consensus,
      entries: entryList(entries),
      notes: fromBase64(draft.notes.enc),
    });
    return unwrap(
      await api.POST("/v1/projects/{project_id}/snapshots/{snapshot_id}:seal", {
        params: snapshotPath(projectId, snapshotId),
        body: {
          statement: {
            statement: toBase64(signed.statement),
            signature: toBase64(signed.signature),
          },
        },
      }),
    );
  });
  await refreshSnapshots(queryClient, projectId);
  return { row, scope };
}

/** Nothing to freeze: the project holds no object a snapshot would take. */
export class EmptySnapshot extends Error {
  constructor() {
    super("the project holds nothing to snapshot");
    this.name = "EmptySnapshot";
  }
}

export async function deleteSnapshot(
  queryClient: QueryClient,
  projectId: string,
  snapshotId: string,
): Promise<void> {
  unwrap(
    await api.DELETE("/v1/projects/{project_id}/snapshots/{snapshot_id}", {
      params: snapshotPath(projectId, snapshotId),
    }),
  );
  await refreshSnapshots(queryClient, projectId);
}

// --- Exporting one ----------------------------------------------------------------------------

/** The snapshot's statement does not verify: it is not exported. */
export class UnverifiedSnapshot extends Error {
  constructor(readonly reason: string) {
    super(`the snapshot's statement does not verify: ${reason}`);
    this.name = "UnverifiedSnapshot";
  }
}

/** The snapshot's annotations at its revisions, each with the status it had then. */
export async function snapshotAnnotations(
  projectId: string,
  snapshotId: string,
): Promise<Annotation[]> {
  const rows: Annotation[] = [];
  let after: string | undefined;
  do {
    const page = unwrap(
      await api.GET("/v1/projects/{project_id}/snapshots/{snapshot_id}/annotations", {
        params: { ...snapshotPath(projectId, snapshotId), query: { after, limit: 500 } },
      }),
    );
    rows.push(...page.items);
    after = page.next ?? undefined;
  } while (after);
  return rows;
}

/** The crypto worker's calls an export of a snapshot makes. */
export type SnapshotWorker = ScopeWorker & Pick<KeyService, "openAnnotationRevisions">;

/**
 * Opens `items` at the revisions a snapshot froze, results in their order. Members' revisions
 * open by number (`openAnnotationRevisions`): one older than a revision this browser has read
 * as current is no rollback here, and opening it leaves the revision floors as they are. A
 * processor's payload opens as current (`openAnnotations`), as before: only its current one
 * may be granted.
 */
async function openFrozen(
  projectId: string,
  items: readonly EncryptedPayload[],
  worker: Pick<SnapshotWorker, "openAnnotations" | "openAnnotationRevisions">,
): Promise<(OpenedPayload | undefined)[]> {
  const members = items.flatMap((item, i) => (item.writer === "member" ? [i] : []));
  const others = items.flatMap((item, i) => (item.writer === "member" ? [] : [i]));
  const [byNumber, asCurrent] = await Promise.all([
    members.length > 0
      ? worker.openAnnotationRevisions(
          projectId,
          members.map((i) => items[i] as EncryptedPayload),
        )
      : [],
    others.length > 0
      ? worker.openAnnotations(
          projectId,
          others.map((i) => items[i] as EncryptedPayload),
        )
      : [],
  ]);
  const results: (OpenedPayload | undefined)[] = new Array(items.length);
  members.forEach((at, k) => {
    results[at] = byNumber[k];
  });
  others.forEach((at, k) => {
    results[at] = asCurrent[k];
  });
  return results;
}

/**
 * The snapshot's annotations the export takes: those the verified statement names at its
 * revision (the server's listing is checked against the entries), whose `type` is the one the
 * verified manifest gives their task (R1-L8; a task the manifest no longer has is left out), and
 * whose payloads open in the crypto worker at that revision (`openFrozen`).
 */
export async function matchSnapshot(
  projectId: string,
  checked: CheckedSnapshot,
  types: ReadonlyMap<string, string>,
  worker: Pick<SnapshotWorker, "openAnnotations" | "openAnnotationRevisions">,
  listed: (snapshotId: string) => Promise<Annotation[]>,
): Promise<{ matched: Matched[]; leftOut: LeftOut[] }> {
  const named = new Map(
    checked.entries.filter((e) => e.kind === "annotation").map((e) => [e.id, e.revision]),
  );
  const matched: Matched[] = [];
  const leftOut: LeftOut[] = [];
  const rows = (await listed(checked.row.id)).filter((row) => {
    if (named.get(row.id) !== row.revision) {
      leftOut.push({ kind: "annotation", id: row.id, reason: "outside-snapshot" });
      return false;
    }
    if (types.get(taskIdOf(row.task)) !== row.type) {
      leftOut.push({ kind: "annotation", id: row.id, reason: "type-mismatch" });
      return false;
    }
    return true;
  });
  for (let at = 0; at < rows.length; at += OPEN_BATCH) {
    const batch = rows.slice(at, at + OPEN_BATCH);
    const opened = await openFrozen(projectId, batch.map(encryptedPayload), worker);
    batch.forEach((row, i) => {
      const result = opened[i];
      if (!result || "error" in result) {
        leftOut.push({
          kind: "annotation",
          id: row.id,
          reason: result && "error" in result ? result.error : "?",
        });
        return;
      }
      // A member's revision not signed by its writer (YGG1 1.7 §6.5) is not exported.
      if (result.authorship && !result.authorship.verified) {
        leftOut.push({ kind: "annotation", id: row.id, reason: "author-unverified" });
        return;
      }
      matched.push({
        row,
        payload: result.payload,
        ...(result.signer !== undefined && { signer: result.signer }),
      });
    });
  }
  return { matched, leftOut };
}

/**
 * The objects an export of a snapshot takes, each verified as an export of a selection checks
 * them (`collectInputs`), restricted to the snapshot's entries: its patients, studies and series
 * the verified index still holds, its assets, and its annotations at the snapshot's revisions.
 * What the snapshot names but no longer exists (deleted data) is counted in `missing`.
 */
export async function snapshotScope(
  queryClient: QueryClient,
  projectId: string,
  checked: CheckedSnapshot,
  index: ProjectIndex,
  progress?: (done: number) => void,
  worker: SnapshotWorker = keyWorker(),
  listed: (snapshotId: string) => Promise<Annotation[]> = (id) =>
    snapshotAnnotations(projectId, id),
): Promise<ExportScope & { readonly missing: number }> {
  if (checked.verification.status !== "verified") {
    throw new UnverifiedSnapshot(
      checked.verification.status === "unverified" ? checked.verification.reason : "draft",
    );
  }
  const ids = new Set(checked.entries.filter((e) => e.kind !== "asset").map((e) => e.id));
  const assets = new Set(checked.entries.filter((e) => e.kind === "asset").map((e) => e.id));
  const types = await verifiedTaskTypes(queryClient, projectId);
  const scope = await collectInputs(
    projectId,
    resolve(index, ids),
    { tasks: [], statuses: null },
    {
      types,
      worker,
      onlyAssets: assets,
      matched: () => matchSnapshot(projectId, checked, types, worker, listed),
      ...(progress && { progress }),
    },
  );
  const missing = checked.entries.length - scope.inputs.length;
  return { ...scope, missing };
}

/** The parameters' `snapshot` (`ExportSnapshot`) for an export of a verified snapshot. */
export function exportSnapshotOf(checked: CheckedSnapshot, name: string): ExportSnapshot {
  const { row, verification } = checked;
  if (verification.status !== "verified" || row.statement === null || row.sealed === null) {
    throw new UnverifiedSnapshot(
      verification.status === "unverified" ? verification.reason : "draft",
    );
  }
  const hash = statementHash(fromBase64(row.statement.statement));
  return {
    id: row.id,
    name: name.slice(0, 200) || row.id,
    created: row.sealed,
    signer: verification.signer,
    manifestVersion: row.manifestVersion,
    consensus: row.consensus,
    statementSha256: [...hash].map((b) => b.toString(16).padStart(2, "0")).join(""),
  };
}
