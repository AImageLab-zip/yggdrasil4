/**
 * The member's own work, per worklist row (spec §12): from the server's work status
 * (`GET …/annotations/work`, plaintext columns only, spec §4), what is still to do, what holds a
 * draft and what is done, and which items a split assigns to them; and, for members who record
 * consensuses, which items wait for one (`projects/needs.ts`). Nothing here is decrypted, and
 * nothing names another member's answers.
 */
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, type Schemas, unwrap } from "../api/client.ts";
import type { Project } from "../projects/data.ts";
import {
  type ConsensusState,
  consensusTasks,
  pendingConsensus,
  taskRows,
} from "../projects/needs.ts";
import { progressQuery } from "../projects/progress.ts";

type WorkItem = Schemas["WorkItem"];

/** One worklist item's own status: open work wins over a draft, a draft over done work. */
export type ItemStatus = "todo" | "draft" | "done";

/** A worklist row's work: its own item's and, for a patient or study, that of every item below. */
export interface RowWork {
  /** The row's status: a draft below wins, then open work, then done work. */
  readonly status: ItemStatus | undefined;
  /** The row's own item's status (filters match on it). */
  readonly own: ItemStatus | undefined;
  /** Items at and below the row with work for the member, and how many of them are done. */
  readonly total: number;
  readonly done: number;
  /** A split assigns the member something at or below the row. */
  readonly assigned: boolean;
}

const RANK: Record<ItemStatus, number> = { done: 0, todo: 1, draft: 2 };
const stronger = (a: ItemStatus | undefined, b: ItemStatus | undefined) =>
  a === undefined ? b : b === undefined ? a : RANK[a] >= RANK[b] ? a : b;

/** The worklist item a target lies in: its series, else its study, else its patient. */
export const itemOf = (row: Pick<WorkItem, "patientId" | "studyId" | "seriesId">): string =>
  row.seriesId ?? row.studyId ?? row.patientId;

/**
 * The rows' work from the server's items: each item's status from its targets (a draft wins,
 * then open work, then submitted work), then summed up into its study and patient rows.
 */
export function rowWork(
  items: readonly (Pick<WorkItem, "patientId" | "studyId" | "seriesId" | "status"> & {
    readonly assigned?: boolean;
  })[],
): ReadonlyMap<string, RowWork> {
  type Own = { status: ItemStatus | undefined; assigned: boolean; parents: string[] };
  const own = new Map<string, Own>();
  for (const row of items) {
    const id = itemOf(row);
    const status: ItemStatus | undefined =
      row.status === "submitted" ? "done" : (row.status ?? undefined);
    const held = own.get(id);
    const parents = [row.patientId, row.studyId].filter(
      (parent): parent is string => typeof parent === "string" && parent !== id,
    );
    if (held) {
      // Done only when every target of the item is done.
      held.status =
        held.status === "draft" || status === "draft"
          ? "draft"
          : held.status === "todo" || status === "todo"
            ? "todo"
            : (held.status ?? status);
      held.assigned ||= !!row.assigned;
    } else {
      own.set(id, { status, assigned: !!row.assigned, parents });
    }
  }
  const rows = new Map<string, { -readonly [K in keyof RowWork]: RowWork[K] }>();
  const row = (id: string) => {
    let found = rows.get(id);
    if (!found) {
      found = { status: undefined, own: undefined, total: 0, done: 0, assigned: false };
      rows.set(id, found);
    }
    return found;
  };
  for (const [id, item] of own) {
    for (const target of [id, ...item.parents]) {
      const into = row(target);
      if (target === id) into.own = item.status;
      into.status = stronger(into.status, item.status);
      into.assigned ||= item.assigned;
      if (item.status !== undefined) {
        into.total++;
        if (item.status === "done") into.done++;
      }
    }
  }
  return rows;
}

/** The worklist's status filter. */
export const STATUS_FILTERS = ["todo", "draft", "done", "consensus"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

/** Whether a row's own item matches the filter. */
export function matches(
  filter: StatusFilter,
  work: RowWork | undefined,
  consensus: ConsensusState | undefined,
): boolean {
  switch (filter) {
    case "todo":
      return work?.own === "todo" || work?.own === "draft";
    case "draft":
      return work?.own === "draft";
    case "done":
      return work?.own === "done";
    case "consensus":
      return consensus !== undefined;
  }
}

export const workQuery = (projectId: string) =>
  queryOptions({
    queryKey: [projectId, "annotations", "work"],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/projects/{project_id}/annotations/work", {
          params: { path: { project_id: projectId } },
        }),
      ),
    staleTime: 15_000,
  });

/** The member's work per worklist row; empty for a member who does not annotate. */
export function useRowWork(project: Project, enabled: boolean): ReadonlyMap<string, RowWork> {
  const query = useQuery({ ...workQuery(project.id), enabled });
  return useMemo(() => (query.data ? rowWork(query.data.items) : new Map()), [query.data]);
}

/**
 * The worklist items waiting for a consensus, for members who record one (permission
 * `annotations.consensus`): Home's count of the same tasks' rows, kept per item.
 */
export function useConsensusItems(
  project: Project,
  enabled: boolean,
): ReadonlyMap<string, ConsensusState> {
  const progress = useQuery({ ...progressQuery(project.id), enabled });
  const tasks = enabled && progress.data ? consensusTasks(progress.data.tasks) : [];
  const queries = useQueries({
    queries: tasks.map(({ task, readers }) =>
      queryOptions({
        queryKey: ["projects", project.id, "annotations", "consensus-items", task, readers],
        queryFn: async () => {
          const rows = await taskRows(project.id, task);
          return rows ? pendingConsensus(rows, readers).items : new Map<string, ConsensusState>();
        },
        staleTime: 60_000,
      }),
    ),
  });
  const data = queries.map((query) => query.data);
  return useMemo(() => {
    const merged = new Map<string, ConsensusState>();
    for (const items of data) {
      for (const [id, state] of items ?? []) {
        if (merged.get(id) !== "outdated") merged.set(id, state);
      }
    }
    return merged;
    // The queries' data, one by one.
  }, data);
}
