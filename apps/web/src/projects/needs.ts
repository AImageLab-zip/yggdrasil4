/**
 * What waits for the user across their projects, for the "Needs you" box on Home: people whose
 * keys wait for an admin, failed jobs of the last week, releases ready to download, items whose
 * readers are done and that wait for a consensus, the user's own drafts, and unfinished setups.
 *
 * Everything is read from plaintext columns and counts the API already serves; nothing is
 * decrypted. Only projects where the user holds the permission are asked, at most
 * {@link NEEDS_PROJECTS} of them (the most recently changed), a few requests at a time.
 */
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { meQuery } from "../auth/session.ts";
import type { Project } from "./data.ts";
import { hasData, needsSetup } from "./home.ts";
import { keyReviewQuery } from "./members.ts";
import { progressQuery } from "./progress.ts";

type AnnotationRow = Schemas["AnnotationOut"];
type TaskProgress = Schemas["TaskProgress"];

/** Kinds of items, in the order the box lists them. */
export const NEED_KINDS = ["keys", "jobs", "consensus", "release", "drafts", "setup"] as const;
export type NeedKind = (typeof NEED_KINDS)[number];

/** One line of the box: what, in which project, how many, and where to act. */
export interface Need {
  readonly kind: NeedKind;
  readonly project: Pick<Project, "id" | "title">;
  readonly count: number;
  /** A release's expiry (the soonest of the project's). */
  readonly expires?: string | null;
  /** The workspace item to open (consensus: the first waiting target; drafts: the first draft's). */
  readonly item?: string;
}

/** How many projects the box asks the server about. */
export const NEEDS_PROJECTS = 25;
/** How many lines the box shows before "+N more". */
export const NEEDS_SHOWN = 8;
/** Requests the box keeps in flight at once. */
const CONCURRENT = 4;
/** Annotation rows read per multi-reader task before giving up on its consensus count. */
const CONSENSUS_ROWS = 5000;
const ROW_PAGE = 1000;
const STALE = 60_000;
/** Waiting members of one project whose keys the box reviews. */
const REVIEWED = 20;

let running = 0;
const waiting: (() => void)[] = [];

/** Runs `task` once fewer than {@link CONCURRENT} others run. */
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (running < CONCURRENT) running++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

const can = (project: Project, permission: Schemas["Permission"]) =>
  !!project.membership?.permissions.includes(permission);

/** Projects that still need their setup are set up by their admins in the wizard. */
export function canSetUp(project: Project): boolean {
  return needsSetup(project) && can(project, "manifest.edit");
}

/** The projects asked about: members' ones, most recently changed first, at most `limit`. */
export function needsProjects(projects: readonly Project[], limit = NEEDS_PROJECTS): Project[] {
  return projects
    .filter((project) => project.membership && project.status !== "suspended")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

/** Midnight a week ago, local time, as an instant; and its calendar day for the jobs filter. */
export function weekAgo(now = new Date()): { instant: string; day: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7);
  const day = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
  return { instant: start.toISOString(), day };
}

/**
 * Members whose keys are set up and wait for an admin's app to share the project key, at most
 * {@link REVIEWED} of them. The admin's app shares by itself where its policy allows
 * (`AutoAdmit`): only those whose review asks for a confirmation need the admin.
 */
export function waitingForKey<T extends Pick<Schemas["MemberOut"], "state" | "keys">>(
  members: readonly T[],
): T[] {
  return members
    .filter((member) => member.state === "awaiting_key" && !!member.keys)
    .slice(0, REVIEWED);
}

/** Ready releases nobody downloaded yet that have not expired, and the soonest expiry. */
export function readyReleases(
  rows: readonly Pick<Schemas["ExportOut"], "status" | "downloads" | "expires">[],
  now = Date.now(),
): { count: number; expires: string | null } {
  const ready = rows.filter(
    (row) =>
      row.status === "ready" &&
      row.downloads === 0 &&
      (row.expires === null || Date.parse(row.expires) > now),
  );
  const expiries = ready.flatMap((row) => (row.expires ? [row.expires] : [])).sort();
  return { count: ready.length, expires: expiries[0] ?? null };
}

/** The user's own drafts across the tasks. */
export function draftsOf(tasks: readonly Pick<TaskProgress, "mine">[]): number {
  return tasks.reduce((sum, task) => sum + task.mine.draft, 0);
}

/** The tasks where the user holds drafts, those with most drafts first. */
export function draftTasks(tasks: readonly Pick<TaskProgress, "task" | "mine">[]): string[] {
  return tasks
    .filter((task) => task.mine.draft > 0)
    .sort((a, b) => b.mine.draft - a.mine.draft)
    .map((task) => task.task);
}

/** The target of the user's first live draft among annotation rows. */
export function firstDraft(
  rows: readonly Pick<AnnotationRow, "target" | "status" | "provenance" | "deletedAt">[],
  userId: string,
): AnnotationRow["target"] | undefined {
  return rows.find(
    (row) =>
      !row.deletedAt &&
      row.status === "draft" &&
      row.provenance.actor.kind === "user" &&
      row.provenance.actor.id === userId,
  )?.target;
}

/** Multi-reader tasks with completed targets: the ones that may wait for a consensus. */
export function consensusTasks(
  tasks: readonly Pick<TaskProgress, "task" | "readers" | "completed">[],
): { task: string; readers: number }[] {
  return tasks
    .filter((task) => task.readers > 1 && task.completed > 0)
    .map(({ task, readers }) => ({ task, readers }));
}

/** What an item waits for from whoever records consensuses. */
export type ConsensusState = "waiting" | "outdated";

/** Statuses of the annotations a consensus combines (as `annotate/consensus.ts` has them). */
const OPINION = new Set<AnnotationRow["status"]>(["submitted", "proposal"]);

/**
 * Targets (per video frame) of one task waiting for a consensus, from the annotations list's
 * plaintext columns: at least `readers` readers' submitted annotations and no live consensus yet
 * (`waiting`), or a live consensus that no longer names the opinions as they are (`outdated`: an
 * opinion added, removed or revised since, as the consensus card's `upToDate` says). Returns the
 * waiting count and the first waiting target, as Home shows them, and every worklist item (the
 * target's series, else its study, else its patient) with its state, outdated winning.
 * Corrections, known answers and second readings of a repeat are no opinions.
 */
export function pendingConsensus(
  rows: readonly Pick<
    AnnotationRow,
    | "id"
    | "target"
    | "frame"
    | "status"
    | "provenance"
    | "consensus"
    | "correction"
    | "reference"
    | "reading"
    | "deletedAt"
    | "modified"
    | "patientId"
    | "studyId"
    | "seriesId"
  >[],
  readers: number,
): {
  count: number;
  first?: AnnotationRow["target"];
  items: ReadonlyMap<string, ConsensusState>;
} {
  type Entry = {
    target: AnnotationRow["target"];
    item: string;
    readers: Set<string>;
    opinions: { id: string; modified: string }[];
  };
  const entries = new Map<string, Entry>();
  const recorded = new Map<string, { inputs: readonly string[]; modified: string }>();
  for (const row of rows) {
    if (row.deletedAt) continue;
    const key = `${row.target.id}|${row.frame ?? ""}`;
    if (row.consensus) {
      recorded.set(key, { inputs: row.provenance.derivedFrom ?? [], modified: row.modified });
      continue;
    }
    if (row.correction || row.reference || row.reading === 2 || !OPINION.has(row.status)) continue;
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        target: row.target,
        item: row.seriesId ?? row.studyId ?? row.patientId,
        readers: new Set(),
        opinions: [],
      };
      entries.set(key, entry);
    }
    entry.opinions.push({ id: row.id, modified: row.modified });
    if (row.status !== "submitted") continue;
    const { actor } = row.provenance;
    entry.readers.add(`${actor.kind}:${actor.id}`);
  }
  let count = 0;
  let first: AnnotationRow["target"] | undefined;
  const items = new Map<string, ConsensusState>();
  for (const [key, entry] of entries) {
    const consensus = recorded.get(key);
    if (consensus) {
      const inputs = new Set(consensus.inputs);
      const upToDate =
        inputs.size === entry.opinions.length &&
        entry.opinions.every(
          ({ id, modified }) => inputs.has(id) && modified <= consensus.modified,
        );
      if (!upToDate) items.set(entry.item, "outdated");
      continue;
    }
    if (entry.readers.size < readers) continue;
    count++;
    first ??= entry.target;
    if (items.get(entry.item) !== "outdated") items.set(entry.item, "waiting");
  }
  return first ? { count, first, items } : { count, items };
}

/** The lines in the box's order: by kind, then by project title. */
export function sortNeeds(needs: readonly Need[], locale: string): Need[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  return needs
    .filter((need) => need.count > 0)
    .sort(
      (a, b) =>
        NEED_KINDS.indexOf(a.kind) - NEED_KINDS.indexOf(b.kind) ||
        collator.compare(a.project.title, b.project.title),
    );
}

// --- Queries ---------------------------------------------------------------------------------

const path = (projectId: string) => ({ path: { project_id: projectId } });

const waitingQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "members", "awaiting-key"],
    queryFn: () =>
      limited(async () =>
        waitingForKey(
          unwrap(
            await api.GET("/v1/projects/{project_id}/members", {
              params: { ...path(projectId), query: { state: "awaiting_key", limit: 100 } },
            }),
          ),
        ),
      ),
    staleTime: STALE,
  });

const failedJobsQuery = (projectId: string, since: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "jobs", "failed-since", since],
    queryFn: () =>
      limited(
        async () =>
          unwrap(
            await api.GET("/v1/projects/{project_id}/jobs", {
              params: {
                ...path(projectId),
                query: { status: ["failed"], createdFrom: since, limit: 100 },
              },
            }),
          ).items.length,
      ),
    staleTime: STALE,
  });

const readyQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "exports", "ready"],
    queryFn: () =>
      limited(async () =>
        readyReleases(
          unwrap(
            await api.GET("/v1/projects/{project_id}/exports", {
              params: { ...path(projectId), query: { status: "ready", limit: 50 } },
            }),
          ).items,
        ),
      ),
    staleTime: STALE,
  });

/** A task's annotation rows, up to {@link CONSENSUS_ROWS}; null past that (too many to count). */
export async function taskRows(projectId: string, task: string): Promise<AnnotationRow[] | null> {
  const rows: AnnotationRow[] = [];
  let cursor: string | null = null;
  do {
    if (rows.length >= CONSENSUS_ROWS) return null;
    const page: Schemas["AnnotationPage"] = unwrap(
      await api.GET("/v1/projects/{project_id}/annotations", {
        params: {
          ...path(projectId),
          query: { task, limit: ROW_PAGE, ...(cursor && { cursor }) },
        },
      }),
    );
    rows.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return rows;
}

const consensusQuery = (projectId: string, tasks: readonly { task: string; readers: number }[]) =>
  queryOptions({
    queryKey: ["projects", projectId, "annotations", "consensus-waiting", tasks],
    queryFn: async () => {
      let count = 0;
      let first: AnnotationRow["target"] | undefined;
      for (const { task, readers } of tasks) {
        const rows = await limited(() => taskRows(projectId, task));
        if (!rows) continue;
        const pending = pendingConsensus(rows, readers);
        count += pending.count;
        first ??= pending.first;
      }
      return { count, first: first ?? null };
    },
    staleTime: STALE,
  });

/** Where the user's first draft is, to open it: the first draft-holding task's rows, paged. */
const draftQuery = (projectId: string, tasks: readonly string[], userId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "annotations", "first-draft", tasks, userId],
    queryFn: async () => {
      for (const task of tasks) {
        const rows = await limited(() => taskRows(projectId, task));
        const target = rows && firstDraft(rows, userId);
        if (target) return target;
      }
      return null;
    },
    staleTime: STALE,
  });

/** The workspace item a target opens, when it is one the worklist shows. */
const itemOf = (target: AnnotationRow["target"] | null | undefined) =>
  target && (target.kind === "patient" || target.kind === "study" || target.kind === "series")
    ? target.id
    : undefined;

/**
 * The lines of the box, besides invitations: each kind asked only of the projects whose
 * permissions allow it. `loading` while any answer is still awaited; failed answers are left out.
 */
export function useNeeds(projects: readonly Project[]): {
  needs: Need[];
  loading: boolean;
  /** How many projects were asked, when fewer than the member's: the most recent ones. */
  scannedOf: { scanned: number; total: number } | null;
} {
  const scanned = useMemo(() => needsProjects(projects), [projects]);
  const total = useMemo(() => needsProjects(projects, Number.POSITIVE_INFINITY).length, [projects]);
  const since = useMemo(() => weekAgo().instant, []);
  const active = scanned.filter((project) => project.status === "active");
  const admins = scanned.filter(
    (project) => can(project, "members.manage") && can(project, "usage.read"),
  );
  const withJobs = scanned.filter(
    (project) => hasData(project) && can(project, "processors.manage"),
  );
  const exporters = scanned.filter((project) => hasData(project) && can(project, "data.export"));
  const readers = scanned.filter((project) => hasData(project) && can(project, "data.read"));

  const waitingQueries = useQueries({ queries: admins.map((p) => waitingQuery(p.id)) });
  // The People page's review of each waiting key (the crypto worker, on the verified log).
  const waitingMembers = admins.flatMap((project, i) =>
    (waitingQueries[i]?.data ?? []).map((member) => ({ project, member })),
  );
  const reviewQueries = useQueries({
    queries: waitingMembers.map(({ project, member }) => keyReviewQuery(project.id, member)),
  });
  const jobQueries = useQueries({ queries: withJobs.map((p) => failedJobsQuery(p.id, since)) });
  const readyQueries = useQueries({ queries: exporters.map((p) => readyQuery(p.id)) });
  // Shared with the projects table's progress column.
  const progressQueries = useQueries({ queries: readers.map((p) => progressQuery(p.id)) });
  const progressOf = new Map(readers.map((p, i) => [p.id, progressQueries[i]?.data] as const));
  const adjudicated = active.flatMap((project) => {
    const tasks = progressOf.get(project.id);
    if (!can(project, "annotations.consensus") || !tasks) return [];
    const multi = consensusTasks(tasks.tasks);
    return multi.length > 0 ? [{ project, tasks: multi }] : [];
  });
  const consensusQueries = useQueries({
    queries: adjudicated.map(({ project, tasks }) => consensusQuery(project.id, tasks)),
  });
  // Where "Continue" opens: the first of the user's drafts, only where they hold some.
  const me = useQuery(meQuery);
  const drafting = readers.flatMap((project) => {
    const tasks = progressOf.get(project.id);
    if (!can(project, "annotations.write") || !tasks || !me.data) return [];
    const held = draftTasks(tasks.tasks);
    return held.length > 0 ? [{ project, tasks: held }] : [];
  });
  const draftQueries = useQueries({
    queries: drafting.map(({ project, tasks }) => draftQuery(project.id, tasks, me.data?.id ?? "")),
  });

  const needs: Need[] = [];
  for (const project of admins) {
    const count = waitingMembers.filter(
      (entry, i) => entry.project === project && reviewQueries[i]?.data?.kind === "confirm",
    ).length;
    needs.push({ kind: "keys", project, count });
  }
  withJobs.forEach((project, i) => {
    needs.push({ kind: "jobs", project, count: jobQueries[i]?.data ?? 0 });
  });
  adjudicated.forEach(({ project }, i) => {
    const data = consensusQueries[i]?.data;
    const item = itemOf(data?.first);
    needs.push({ kind: "consensus", project, count: data?.count ?? 0, ...(item && { item }) });
  });
  exporters.forEach((project, i) => {
    const data = readyQueries[i]?.data;
    needs.push({ kind: "release", project, count: data?.count ?? 0, expires: data?.expires });
  });
  for (const project of readers) {
    const progress = progressOf.get(project.id);
    if (!can(project, "annotations.write") || !progress) continue;
    const index = drafting.findIndex((entry) => entry.project === project);
    const item = index < 0 ? undefined : itemOf(draftQueries[index]?.data);
    needs.push({ kind: "drafts", project, count: draftsOf(progress.tasks), ...(item && { item }) });
  }
  for (const project of projects.filter(canSetUp)) needs.push({ kind: "setup", project, count: 1 });

  const loading = [
    ...waitingQueries,
    ...reviewQueries,
    ...jobQueries,
    ...readyQueries,
    ...progressQueries,
    ...consensusQueries,
  ].some((query) => query.isPending && query.fetchStatus !== "idle");
  const scannedOf = total > scanned.length ? { scanned: scanned.length, total } : null;
  return { needs, loading, scannedOf };
}
