/**
 * What waits for the user across their projects, for the "Needs you" box on Home: people whose
 * keys wait for an admin, failed jobs of the last week, releases ready to download, items whose
 * readers are done and that wait for a consensus, the user's own drafts, and unfinished setups.
 *
 * One request, `GET /v1/me/needs`, gives the counts from plaintext columns, each where the user's
 * role allows it; nothing is decrypted. Only whether a waiting person needs a human confirmation
 * is decided here, on the verified log, and only in the projects where someone waits.
 */
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, type Schemas, unwrap } from "../api/client.ts";
import type { Project } from "./data.ts";
import { needsSetup } from "./home.ts";
import { keyReviewQuery, memberName } from "./members.ts";

type AnnotationRow = Schemas["AnnotationOut"];
type TaskProgress = Schemas["TaskProgress"];

/** Kinds of items, in the order the box lists them. */
export const NEED_KINDS = [
  "keys",
  "jobs",
  "consensus",
  "release",
  "drafts",
  "queue",
  "setup",
] as const;
export type NeedKind = (typeof NEED_KINDS)[number];

/** One line of the box: what, in which project, how many, and where to act. */
export interface Need {
  readonly kind: NeedKind;
  readonly project: Pick<Project, "id" | "title">;
  readonly count: number;
  /** A release's expiry (the soonest of the project's). */
  readonly expires?: string | null;
  /** Keys: the one person to confirm, by name (or email), when only one waits. */
  readonly name?: string;
  /** The workspace item to open (consensus: the first waiting target; drafts: the first draft's). */
  readonly item?: string;
}

/** How many lines the box shows before "+N more". */
export const NEEDS_SHOWN = 8;
const ROW_PAGE = 1000;
/** Annotation rows read per multi-reader task before giving up on its consensus count. */
const CONSENSUS_ROWS = 5000;
const STALE = 60_000;
/** Waiting members of one project whose keys the box reviews. */
const REVIEWED = 20;

const can = (project: Project, permission: Schemas["Permission"]) =>
  !!project.membership?.permissions.includes(permission);

/** Projects that still need their setup are set up by their admins in the wizard. */
export function canSetUp(project: Project): boolean {
  return needsSetup(project) && can(project, "manifest.edit");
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

/** Every project's counts at once: `GET /v1/me/needs`. */
export const needsQuery = (since: string) =>
  queryOptions({
    queryKey: ["me", "needs", since],
    queryFn: async () => unwrap(await api.GET("/v1/me/needs", { params: { query: { since } } })),
    staleTime: STALE,
  });

const waitingQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "members", "awaiting-key"],
    queryFn: async () =>
      waitingForKey(
        unwrap(
          await api.GET("/v1/projects/{project_id}/members", {
            params: { ...path(projectId), query: { state: "awaiting_key", limit: 100 } },
          }),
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

/**
 * The lines of the box, besides invitations, for `projects` (Home's, or one project's page).
 * With `queue` (a project's own page), also the items left in the member's queue.
 * `loading` while an answer is still awaited; a failed answer leaves its lines out.
 */
export function useNeeds(
  projects: readonly Project[],
  { queue = false }: { readonly queue?: boolean } = {},
): { needs: Need[]; loading: boolean } {
  const since = useMemo(() => weekAgo().instant, []);
  const found = useQuery(needsQuery(since));
  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p] as const)), [projects]);
  const rows = (found.data ?? []).flatMap((row) => {
    const project = byId.get(row.projectId);
    return project ? [{ row, project }] : [];
  });
  // Waiting people: the People page's review of each one's keys (the crypto worker, on the
  // verified log), only where someone waits.
  const waitingIn = rows.filter(({ row }) => (row.awaitingKey ?? 0) > 0);
  const waitingQueries = useQueries({
    queries: waitingIn.map(({ project }) => waitingQuery(project.id)),
  });
  const waitingMembers = waitingIn.flatMap(({ project }, i) =>
    (waitingQueries[i]?.data ?? []).map((member) => ({ project, member })),
  );
  const reviewQueries = useQueries({
    queries: waitingMembers.map(({ project, member }) => keyReviewQuery(project.id, member)),
  });

  const needs: Need[] = [];
  for (const { row, project } of rows) {
    if (row.awaitingKey != null) {
      const confirm = waitingMembers.filter(
        (entry, i) => entry.project === project && reviewQueries[i]?.data?.kind === "confirm",
      );
      const only = confirm.length === 1 ? confirm[0]?.member : undefined;
      const name = only && (memberName(only) ?? only.email);
      needs.push({ kind: "keys", project, count: confirm.length, ...(name && { name }) });
    }
    if (row.failedJobs != null) needs.push({ kind: "jobs", project, count: row.failedJobs });
    if (row.consensus != null) {
      const item = row.consensusItem ?? undefined;
      needs.push({ kind: "consensus", project, count: row.consensus, ...(item && { item }) });
    }
    if (row.readyReleases != null) {
      needs.push({
        kind: "release",
        project,
        count: row.readyReleases,
        expires: row.releaseExpires ?? null,
      });
    }
    if (row.drafts != null) {
      const item = row.draftItem ?? undefined;
      needs.push({ kind: "drafts", project, count: row.drafts, ...(item && { item }) });
    }
    if (queue && row.queue != null) needs.push({ kind: "queue", project, count: row.queue });
  }
  for (const project of projects.filter(canSetUp)) needs.push({ kind: "setup", project, count: 1 });

  const loading =
    found.isPending ||
    [...waitingQueries, ...reviewQueries].some(
      (query) => query.isPending && query.fetchStatus !== "idle",
    );
  return { needs, loading };
}
