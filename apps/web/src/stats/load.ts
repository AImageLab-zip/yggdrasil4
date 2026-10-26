/**
 * Every annotation of the project the caller may see, opened page by page in the crypto worker
 * with progress, for the statistics page. They live in page memory (the query cache, cleared on
 * Lock like every keyed query), never anywhere else.
 */
import { queryOptions } from "@tanstack/react-query";
import { type OpenedAnnotation, openAnnotations } from "../annotate/api.ts";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { KEYED, keyWorker } from "../crypto/keys.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { verifiedTaskTypes } from "../projects/published.ts";
import {
  checkedSnapshotQuery,
  matchSnapshot,
  type SnapshotRow,
  snapshotAnnotations,
  UnverifiedSnapshot,
} from "../snapshots/api.ts";

const PAGE = 500;

/** Called after each page with the annotations opened so far. */
export type LoadProgress = (opened: number) => void;

const listeners = new Map<string, Set<LoadProgress>>();

/** Hears of a project's annotation loading while it runs. Returns the unsubscribe function. */
export function onLoadProgress(projectId: string, listener: LoadProgress): () => void {
  let set = listeners.get(projectId);
  if (!set) {
    set = new Set();
    listeners.set(projectId, set);
  }
  set.add(listener);
  return () => set.delete(listener);
}

export async function loadAnnotations(projectId: string): Promise<OpenedAnnotation[]> {
  const opened: OpenedAnnotation[] = [];
  let cursor: string | null = null;
  do {
    const page: Schemas["AnnotationPage"] = unwrap(
      await api.GET("/v1/projects/{project_id}/annotations", {
        params: {
          path: { project_id: projectId },
          query: { limit: PAGE, ...(cursor && { cursor }) },
        },
      }),
    );
    opened.push(...(await openAnnotations(projectId, page.items)));
    for (const listener of listeners.get(projectId) ?? []) listener(opened.length);
    cursor = page.next;
  } while (cursor);
  return opened;
}

/** The project's annotations, opened (the statistics page's). */
export const projectAnnotationsQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "annotations", "all"],
    queryFn: async ({ client }): Promise<OpenedAnnotation[]> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      return loadAnnotations(projectId);
    },
    staleTime: 60_000,
  });

/** A sealed snapshot's annotations, opened at its revisions, and the objects it names. */
export interface SnapshotData {
  readonly annotations: OpenedAnnotation[];
  /** The patients, studies, series and assets the snapshot names. */
  readonly objects: ReadonlySet<string>;
  /** Annotations the snapshot names that were left out (they did not open or verify). */
  readonly leftOut: number;
  /** Whether a recorded consensus replaced the readers' annotations it combines. */
  readonly consensus: boolean;
  readonly sealed: string;
}

/**
 * A snapshot as the statistics read it: its statement verified against the verified log
 * (an unverified snapshot is refused, as for an export), its annotations opened at the revisions
 * it froze, each with the status it had then. An annotation deleted since is live here: the
 * snapshot holds it as it was.
 */
export const snapshotStatsQuery = (projectId: string, row: SnapshotRow) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "snapshot", row.id, row.sealed, "statistics"],
    queryFn: async ({ client }): Promise<SnapshotData> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      const checked = await client.fetchQuery(checkedSnapshotQuery(projectId, row));
      if (checked.verification.status !== "verified") {
        throw new UnverifiedSnapshot(
          checked.verification.status === "unverified" ? checked.verification.reason : "draft",
        );
      }
      const types = await verifiedTaskTypes(client, projectId);
      const { matched, leftOut } = await matchSnapshot(
        projectId,
        checked,
        types,
        keyWorker(),
        (id) => snapshotAnnotations(projectId, id),
      );
      return {
        annotations: matched.map(({ row: annotation, payload, signer }) => ({
          row: { ...annotation, deletedAt: null },
          payload,
          body: payload.body,
          ...(signer !== undefined && { signer }),
        })),
        objects: new Set(checked.entries.filter((e) => e.kind !== "annotation").map((e) => e.id)),
        leftOut: leftOut.length,
        consensus: row.consensus,
        sealed: row.sealed ?? row.created,
      };
    },
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
