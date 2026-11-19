/**
 * Progress per reader on the project's overview: each member's and processor's live annotations
 * per task and status, and when they last wrote one, counted from the annotations list's
 * plaintext columns (spec §4: task, status, author, times). Nothing is decrypted. The list holds
 * what the caller may see, so admins get every reader; consensus results and known answers are
 * no reader's work and are left out.
 */
import { queryOptions } from "@tanstack/react-query";
import { api, type Schemas, unwrap } from "../api/client.ts";

type AnnotationRow = Schemas["AnnotationOut"];

const PAGE = 1000;

/** A reader's live annotations of one task, by status. */
export interface ReaderTask {
  submitted: number;
  draft: number;
  proposal: number;
}

/** One reader's row: who (a user or a processor), per task, in total, and when last active. */
export interface ReaderProgress {
  readonly kind: "user" | "processor";
  readonly id: string;
  readonly tasks: Map<string, ReaderTask>;
  readonly total: ReaderTask;
  /** The newest `updatedAt` of the reader's annotations. */
  lastActive: string;
}

/** The task ID of a `task@version` reference. */
const taskOf = (ref: string) => ref.split("@")[0] ?? ref;

/** The readers' rows, most submitted first, from annotation rows. Pure. */
export function readerProgress(
  rows: readonly Pick<
    AnnotationRow,
    "task" | "status" | "provenance" | "updatedAt" | "consensus" | "reference" | "deletedAt"
  >[],
): ReaderProgress[] {
  const readers = new Map<string, ReaderProgress>();
  for (const row of rows) {
    if (row.consensus || row.reference || row.deletedAt) continue;
    const { actor } = row.provenance;
    const key = `${actor.kind}:${actor.id}`;
    let reader = readers.get(key);
    if (!reader) {
      reader = {
        kind: actor.kind,
        id: actor.id,
        tasks: new Map(),
        total: { submitted: 0, draft: 0, proposal: 0 },
        lastActive: row.updatedAt,
      };
      readers.set(key, reader);
    }
    const task = taskOf(row.task);
    let counts = reader.tasks.get(task);
    if (!counts) {
      counts = { submitted: 0, draft: 0, proposal: 0 };
      reader.tasks.set(task, counts);
    }
    counts[row.status] += 1;
    reader.total[row.status] += 1;
    if (row.updatedAt > reader.lastActive) reader.lastActive = row.updatedAt;
  }
  return [...readers.values()].sort(
    (a, b) =>
      b.total.submitted - a.total.submitted ||
      b.total.draft - a.total.draft ||
      b.lastActive.localeCompare(a.lastActive),
  );
}

/** Every live annotation row the caller may see, page by page, without opening any. */
async function listRows(projectId: string): Promise<AnnotationRow[]> {
  const rows: AnnotationRow[] = [];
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
    rows.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return rows;
}

export const readerProgressQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "annotations", "readers"],
    queryFn: async () => readerProgress(await listRows(projectId)),
    staleTime: 60_000,
  });
