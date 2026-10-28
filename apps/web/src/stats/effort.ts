/**
 * The statistics page's annotation effort, from the process log (spec §12): the batches of every
 * member's annotation sessions, listed with their ciphertext for admins who export
 * (`GET …/annotation-log/batches`), opened in the crypto worker and checked against the schema,
 * then reduced to one record per item visit (its `summary`: active time and counts by event; with a
 * `full` log, what was done to each task). The figures are computed from those records, on the
 * page, under its filters. Members who annotate but do not export read the batches of their own
 * sessions only (`GET …/annotation-log/mine`), for their own effort: the server never gives anyone
 * else's. Nothing leaves the browser; the decrypted log lives in page memory (the query cache,
 * cleared on Lock) like the annotations.
 */
import { queryOptions } from "@tanstack/react-query";
import { median } from "@yggdrasil/plugin-api";
import {
  type AnnotationLogBatch,
  type AnnotationLogItem,
  type Task,
  validate,
} from "@yggdrasil/specs";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { fromBase64, KEYED, keyWorker } from "../crypto/keys.ts";
import { projectKeysQuery } from "../projects/data.ts";
import type { ResearchInput } from "./compute.ts";

const SCHEMA = "urn:ygg:schema:annotation-log:1";
const DAY = 86_400_000;

/** One stored batch as read: its member, whether its session was deleted, its events. */
export interface LogBatchRead {
  readonly reader: string;
  readonly discarded: boolean;
  readonly document: AnnotationLogBatch;
}

/** What a full log recorded of one task during one item visit. */
export interface TaskWork {
  /** Answers and shapes added, changed or removed (merged changes counted each). */
  readonly edits: number;
  /** Mask strokes, and the voxels they labelled and cleared. */
  readonly strokes: number;
  readonly added: number;
  readonly removed: number;
  /** AI tool requests. */
  readonly assists: number;
  /** The targets the edits and strokes were on (asset-level tasks: the images of the item). */
  readonly targets: readonly string[];
}

/** One item visit of one member's session, from its summary. */
export interface EffortVisit {
  readonly reader: string;
  readonly session: string;
  readonly discarded: boolean;
  /** When the visit closed (ms since the epoch, the member's clock). */
  readonly at: number;
  readonly item: AnnotationLogItem;
  readonly activeMs: number;
  /** Events of the visit by type (`edit`, `stroke`, `undo`, …). */
  readonly counts: Readonly<Record<string, number | undefined>>;
  /** Per task, what was done to it; empty for an `aggregate` log. */
  readonly tasks: Readonly<Record<string, TaskWork>>;
}

export interface LogData {
  readonly visits: readonly EffortVisit[];
  /** Batches read, and those that did not open or validate (left out). */
  readonly batches: number;
  readonly failed: number;
}

const itemKey = (item: AnnotationLogItem | undefined) =>
  item ? `${item.patient}|${item.study ?? ""}|${item.series ?? ""}|${item.reading ?? 1}` : "";

/** The item visits of `batches`, each session's in the order its batches were cut. */
export function visitsOf(batches: readonly LogBatchRead[]): EffortVisit[] {
  const sessions = new Map<string, LogBatchRead[]>();
  for (const batch of batches) {
    const list = sessions.get(batch.document.session) ?? [];
    list.push(batch);
    sessions.set(batch.document.session, list);
  }
  const out: EffortVisit[] = [];
  for (const [session, list] of sessions) {
    list.sort((a, b) => a.document.seq - b.document.seq);
    // item → task → what was done, until the visit's summary.
    const open = new Map<string, Map<string, TaskWork>>();
    for (const { reader, discarded, document } of list) {
      for (const event of document.events) {
        const key = itemKey(event.item);
        if (event.type === "summary") {
          if (!event.item) continue;
          const work = open.get(key);
          open.delete(key);
          out.push({
            reader,
            session,
            discarded,
            at: Date.parse(event.at),
            item: event.item,
            activeMs: event.activeMs ?? 0,
            counts: event.counts ?? {},
            tasks: Object.fromEntries(work ?? []),
          });
          continue;
        }
        const task = event.task;
        if (!task || !event.item) continue;
        if (event.type !== "edit" && event.type !== "stroke" && event.type !== "assist") continue;
        if (event.type === "assist" && event.action !== "request") continue;
        let tasks = open.get(key);
        if (!tasks) {
          tasks = new Map();
          open.set(key, tasks);
        }
        const was = tasks.get(task) ?? {
          edits: 0,
          strokes: 0,
          added: 0,
          removed: 0,
          assists: 0,
          targets: [],
        };
        const target = event.target?.id;
        tasks.set(task, {
          edits: was.edits + (event.type === "edit" ? (event.count ?? 1) : 0),
          strokes: was.strokes + (event.type === "stroke" ? 1 : 0),
          added: was.added + (event.added ?? 0),
          removed: was.removed + (event.removed ?? 0),
          assists: was.assists + (event.type === "assist" ? 1 : 0),
          targets:
            target === undefined || was.targets.includes(target)
              ? was.targets
              : [...was.targets, target],
        });
      }
    }
  }
  return out;
}

/**
 * Reads and opens every batch of the project's process log, or (`own`) of the caller's own
 * sessions.
 */
export async function loadLog(projectId: string, own = false): Promise<LogData> {
  const read: LogBatchRead[] = [];
  let batches = 0;
  let failed = 0;
  let after: string | null = null;
  do {
    const params = { path: { project_id: projectId }, query: { ...(after && { after }) } };
    const page: Schemas["LogBatchesSealedPage"] = unwrap(
      own
        ? await api.GET("/v1/projects/{project_id}/annotation-log/mine", { params })
        : await api.GET("/v1/projects/{project_id}/annotation-log/batches", { params }),
    );
    for (const batch of page.batches) {
      batches += 1;
      try {
        const bytes = await keyWorker().openSmall(
          projectId,
          batch.epoch,
          {
            context: { type: "annotation-log", sessionId: batch.sessionId, seq: batch.seq },
            objectId: batch.id,
          },
          fromBase64(batch.ciphertext),
        );
        const document: unknown = JSON.parse(new TextDecoder().decode(bytes));
        const checked = validate(SCHEMA, document);
        const batchDocument = document as AnnotationLogBatch;
        if (
          !checked.ok ||
          batchDocument.session !== batch.sessionId ||
          batchDocument.seq !== batch.seq
        ) {
          failed += 1;
          continue;
        }
        read.push({ reader: batch.userId, discarded: batch.discarded, document: batchDocument });
      } catch {
        failed += 1;
      }
    }
    after = page.next ?? null;
  } while (after);
  return { visits: visitsOf(read), batches, failed };
}

/** The project's process log as item visits (admins who export). */
export const projectLogQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "annotation-log"],
    queryFn: async ({ client }): Promise<LogData> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      return loadLog(projectId);
    },
    staleTime: 60_000,
  });

/** The caller's own sessions' process log as item visits (members who annotate). */
export const ownLogQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "annotation-log", "mine"],
    queryFn: async ({ client }): Promise<LogData> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      return loadLog(projectId, true);
    },
    staleTime: 60_000,
  });

export interface EffortFilters {
  readonly site?: string;
  readonly modality?: string;
  readonly task?: string;
  readonly reader?: string;
  readonly from?: number;
  readonly to?: number;
}

export interface ReaderEffort {
  readonly reader: string;
  readonly sessions: number;
  readonly visits: number;
  readonly activeMs: number;
  /** Median active time per item visit. */
  readonly median: number | null;
  readonly edits: number;
  readonly strokes: number;
  readonly undo: number;
  readonly redo: number;
  readonly assists: number;
}

export interface TaskEffort {
  readonly task: string;
  /** Members who worked on it. */
  readonly readers: number;
  /** Item visits with work on it, and their median active time. */
  readonly visits: number;
  readonly median: number | null;
  readonly edits: number;
  readonly strokes: number;
  readonly added: number;
  readonly removed: number;
  readonly assists: number;
}

/** Item visits with work on a task whose AI help is randomised, where help was offered or not. */
export interface ArmEffort {
  readonly task: string;
  readonly offered: boolean;
  readonly visits: number;
  readonly median: number | null;
}

/** Item visits of second readings of hidden repeat items (logs since contracts 1.45.0). */
export interface SecondReadingEffort {
  readonly visits: number;
  readonly readers: number;
  readonly activeMs: number;
  readonly median: number | null;
}

export interface EffortStats {
  /** Item visits of first readings: every figure but `second` and the sessions counts them. */
  readonly visits: number;
  readonly sessions: number;
  /** Sessions the member deleted (their work reverted; their log kept). */
  readonly discarded: number;
  readonly activeMs: number;
  readonly median: number | null;
  readonly readers: readonly ReaderEffort[];
  readonly tasks: readonly TaskEffort[];
  readonly arms: readonly ArmEffort[];
  /** Second readings, kept apart from the first readings' figures. */
  readonly second: SecondReadingEffort;
}

export interface EffortContext {
  readonly siteOf: (patient: string) => string | undefined;
  readonly modalityOf: (series: string) => string | undefined;
  /** Each task's level, to find a visit's target for the AI help arms. */
  readonly levels: ReadonlyMap<string, Task["level"]>;
  readonly arms: ResearchInput["arms"];
}

const count = (visit: EffortVisit, type: string) => visit.counts[type] ?? 0;

/** The effort figures of the visits under `filters`. */
export function effortStats(
  visits: readonly EffortVisit[],
  filters: EffortFilters,
  context: EffortContext,
): EffortStats {
  const kept = visits.filter((visit) => {
    if (filters.reader && visit.reader !== filters.reader) return false;
    if (filters.from !== undefined && visit.at < filters.from) return false;
    if (filters.to !== undefined && visit.at >= filters.to + DAY) return false;
    if (filters.site && context.siteOf(visit.item.patient) !== filters.site) return false;
    if (filters.modality) {
      const series = visit.item.series;
      if (!series || context.modalityOf(series) !== filters.modality) return false;
    }
    if (filters.task && !(filters.task in visit.tasks)) return false;
    return true;
  });
  // Second readings of hidden repeat items: apart, so they do not mix with first readings.
  const shown = kept.filter((visit) => visit.item.reading !== 2);
  const again = kept.filter((visit) => visit.item.reading === 2);
  const byReader = new Map<string, EffortVisit[]>();
  for (const visit of shown) {
    const list = byReader.get(visit.reader) ?? [];
    list.push(visit);
    byReader.set(visit.reader, list);
  }
  const sum = (list: readonly EffortVisit[], pick: (visit: EffortVisit) => number) =>
    list.reduce((total, visit) => total + pick(visit), 0);
  const middle = (list: readonly number[]) => median(list) ?? null;
  const readers: ReaderEffort[] = [...byReader]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([reader, list]) => ({
      reader,
      sessions: new Set(list.map((visit) => visit.session)).size,
      visits: list.length,
      activeMs: sum(list, (visit) => visit.activeMs),
      median: middle(list.map((visit) => visit.activeMs)),
      edits: sum(list, (visit) => count(visit, "edit")),
      strokes: sum(list, (visit) => count(visit, "stroke")),
      undo: sum(list, (visit) => count(visit, "undo")),
      redo: sum(list, (visit) => count(visit, "redo")),
      assists: sum(list, (visit) => count(visit, "assist")),
    }));

  const byTask = new Map<string, { visits: EffortVisit[]; work: TaskWork[] }>();
  for (const visit of shown) {
    for (const [task, work] of Object.entries(visit.tasks)) {
      if (filters.task && task !== filters.task) continue;
      const entry = byTask.get(task) ?? { visits: [], work: [] };
      entry.visits.push(visit);
      entry.work.push(work);
      byTask.set(task, entry);
    }
  }
  const total = (list: readonly TaskWork[], pick: (work: TaskWork) => number) =>
    list.reduce((sum, work) => sum + pick(work), 0);
  const tasks: TaskEffort[] = [...byTask]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([task, { visits: list, work }]) => ({
      task,
      readers: new Set(list.map((visit) => visit.reader)).size,
      visits: list.length,
      median: middle(list.map((visit) => visit.activeMs)),
      edits: total(work, (w) => w.edits),
      strokes: total(work, (w) => w.strokes),
      added: total(work, (w) => w.added),
      removed: total(work, (w) => w.removed),
      assists: total(work, (w) => w.assists),
    }));

  const arms: ArmEffort[] = [];
  for (const design of context.arms) {
    if (filters.task && design.task !== filters.task) continue;
    const level = context.levels.get(design.task);
    const offeredOn = new Map(design.targets.map((t) => [t.target, t.offered]));
    const times = new Map<boolean, number[]>([
      [true, []],
      [false, []],
    ]);
    for (const visit of shown) {
      const work = visit.tasks[design.task];
      if (!work) continue;
      let offered: boolean | undefined;
      if (level === "asset") {
        // The images the visit worked on (a full log names them), all in one arm; a visit across
        // both arms counts in neither.
        const arms = new Set(work.targets.map((target) => offeredOn.get(target)));
        offered = arms.size === 1 ? [...arms][0] : undefined;
      } else {
        const target =
          level === "patient"
            ? visit.item.patient
            : level === "study"
              ? visit.item.study
              : level === "series"
                ? visit.item.series
                : undefined;
        offered = target === undefined ? undefined : offeredOn.get(target);
      }
      if (offered !== undefined) times.get(offered)?.push(visit.activeMs);
    }
    for (const offered of [true, false]) {
      const list = times.get(offered) ?? [];
      if (list.length > 0) {
        arms.push({ task: design.task, offered, visits: list.length, median: middle(list) });
      }
    }
  }

  const sessions = new Map(kept.map((visit) => [visit.session, visit.discarded]));
  return {
    visits: shown.length,
    sessions: sessions.size,
    discarded: [...sessions.values()].filter(Boolean).length,
    activeMs: sum(shown, (visit) => visit.activeMs),
    median: middle(shown.map((visit) => visit.activeMs)),
    readers,
    tasks,
    arms,
    second: {
      visits: again.length,
      readers: new Set(again.map((visit) => visit.reader)).size,
      activeMs: sum(again, (visit) => visit.activeMs),
      median: middle(again.map((visit) => visit.activeMs)),
    },
  };
}
