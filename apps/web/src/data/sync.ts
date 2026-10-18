/**
 * Filling the project index (architecture §5): list each kind's rows changed since the newest one
 * seen (minus a minute), hand their `enc_meta` to the crypto worker with the parent their columns
 * name and the highest revision verified before, and apply the plaintext. On a
 * trusted device the index is kept sealed in the worker's index cache between visits.
 */
import { queryOptions } from "@tanstack/react-query";
import { transfer } from "@yggdrasil/plugin-api/rpc";
import { ApiError, api, unwrap } from "../api/client.ts";
import { KEYED, keyWorker } from "../crypto/keys.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { writtenByOf } from "./derived.ts";
import { type IndexedKind, type ListedRow, ProjectIndex } from "./projectIndex.ts";

const PAGE = 1000;
const KINDS: readonly IndexedKind[] = ["patient", "study", "series"];

/** One page of a kind's rows in `(updatedAt, id)` order, tombstones included with `since`. */
async function listPage(
  projectId: string,
  kind: IndexedKind,
  since: string | undefined,
  cursor: string | undefined,
): Promise<{ items: ListedRow[]; next: string | null }> {
  const params = {
    path: { project_id: projectId },
    query: { updatedSince: since, cursor, limit: PAGE },
  };
  if (kind === "patient") {
    return unwrap(await api.GET("/v1/projects/{project_id}/patients", { params }));
  }
  if (kind === "study") {
    return unwrap(await api.GET("/v1/projects/{project_id}/studies", { params }));
  }
  return unwrap(await api.GET("/v1/projects/{project_id}/series", { params }));
}

/** The parent a row's plaintext column names, which its metadata must be bound to (YGG1 1.1). */
function parentOf(row: ListedRow): string | null {
  if ("patientId" in row) return row.patientId;
  if ("studyId" in row) return row.studyId;
  return null;
}

/**
 * Brings `index` up to date, in place. Returns whether anything changed. An index last synced
 * before the server's sync horizon (it deletes tombstones after a while) is rebuilt from scratch,
 * keeping its revision floors (G2-M4): a server answering `sync-expired` cannot roll a row back.
 */
export async function syncIndex(projectId: string, index: ProjectIndex): Promise<boolean> {
  try {
    return await syncKinds(projectId, index);
  } catch (error) {
    if (!(error instanceof ApiError && error.slug === "sync-expired")) throw error;
    index.clear();
    await syncKinds(projectId, index);
    return true;
  }
}

async function syncKinds(projectId: string, index: ProjectIndex): Promise<boolean> {
  const worker = keyWorker();
  let changed = false;
  for (const kind of KINDS) {
    const since = index.since(kind);
    let cursor: string | undefined;
    do {
      const page = await listPage(projectId, kind, since, cursor);
      const rows = page.items.filter((row) => !index.holds(kind, row));
      const live = rows
        .filter((row) => !row.deletedAt)
        .map((row) => ({
          id: row.id,
          parentId: parentOf(row),
          encMeta: row.encMeta,
          minRevision: index.minRevision(row.id),
          writtenBy: writtenByOf(row),
        }));
      const opened = live.length > 0 ? await worker.openRows(projectId, kind, live) : [];
      index.apply(kind, rows, opened);
      changed ||= rows.length > 0;
      cursor = page.next ?? undefined;
    } while (cursor);
  }
  return changed;
}

/** The index kept on this device (its snapshot and deltas), or an empty one. */
async function cachedIndex(projectId: string): Promise<ProjectIndex> {
  const kept = await keyWorker().loadIndex(projectId);
  if (!kept) return new ProjectIndex();
  return ProjectIndex.fromKept(kept.snapshot, kept.deltas) ?? new ProjectIndex();
}

/**
 * Keeps `index` on this device after a sync changed it: what changed as a delta on the kept
 * snapshot, or a whole snapshot when the worker asks for one. A failed write drops the cache, so
 * a later delta never lands on a snapshot that missed changes.
 */
export async function keepIndex(projectId: string, index: ProjectIndex): Promise<void> {
  const worker = keyWorker();
  try {
    const delta = index.takeDelta();
    if (delta) {
      const written = await worker.saveIndexDelta(projectId, transfer(delta, [delta.buffer]));
      if (written !== "snapshot") return;
    }
    const bytes = index.serialize();
    await worker.saveIndex(projectId, transfer(bytes, [bytes.buffer]));
    index.markKept();
  } catch (error) {
    await worker.dropIndex(projectId).catch(() => undefined);
    throw error;
  }
}

/**
 * The project's decrypted index. Each fetch continues from the previous index (or the cached one)
 * and syncs a copy, so the index on screen never changes under a render.
 */
export const projectIndexQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "index"],
    queryFn: async ({ client, queryKey }): Promise<ProjectIndex> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      const previous = client.getQueryData<ProjectIndex>(queryKey);
      const index = previous ? previous.clone() : await cachedIndex(projectId);
      const changed = await syncIndex(projectId, index);
      if (changed) await keepIndex(projectId, index);
      return index;
    },
    structuralSharing: false,
    staleTime: 30_000,
  });
