/**
 * Progress per reader on the project's overview and its statistics page: each member's and
 * processor's live annotations per task and status, when they last wrote one, and members' time in
 * annotation sessions. The server computes them from plaintext columns (`GET …/annotations/
 * activity`, specs 1.67.0: task, status, author, times), so nothing is listed, opened or
 * decrypted here. Admins get every reader, anyone else their own row (`ownOnly`); consensus
 * results, known answers and imported datasets are no reader's work and are left out of the rows.
 */
import { queryOptions } from "@tanstack/react-query";
import { api, type Schemas, unwrap } from "../api/client.ts";

export type Activity = Schemas["AnnotationActivity"];
type ReaderRow = Schemas["ReaderActivity"];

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
  /** The latest save of the reader's annotations, or of their sessions. */
  readonly lastActive: string;
  /** Members: the active time their annotation sessions counted. */
  readonly activeSeconds: number;
  readonly sessions: number;
  /** Members: the items their sessions touched. */
  readonly items: number;
}

/** The overview's rows, from the server's readers: members and processors, as it orders them. */
export function readerProgress(readers: readonly ReaderRow[]): ReaderProgress[] {
  return readers.flatMap((row) =>
    row.kind === "dataset" || !row.lastActive
      ? []
      : [
          {
            kind: row.kind,
            id: row.id,
            tasks: new Map(
              row.tasks.map((t) => [
                t.task,
                { submitted: t.submitted, draft: t.draft, proposal: t.proposal },
              ]),
            ),
            total: { submitted: row.submitted, draft: row.draft, proposal: row.proposal },
            lastActive: row.lastActive,
            activeSeconds: row.activeSeconds,
            sessions: row.sessions,
            items: row.items,
          },
        ],
  );
}

export const activityQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "annotations", "activity"],
    queryFn: async (): Promise<Activity> =>
      unwrap(
        await api.GET("/v1/projects/{project_id}/annotations/activity", {
          params: { path: { project_id: projectId } },
        }),
      ),
    staleTime: 60_000,
  });

export const readerProgressQuery = (projectId: string) =>
  queryOptions({
    ...activityQuery(projectId),
    select: (activity: Activity) => readerProgress(activity.readers),
  });
