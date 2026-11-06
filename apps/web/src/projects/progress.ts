/**
 * Annotation progress on the project's home (spec §12): the server's counts per task of the
 * current manifest (`GET …/annotations/progress`, plaintext columns only), within the reader's
 * site scope, named from the decrypted manifest.
 */
import { queryOptions } from "@tanstack/react-query";
import type { Manifest } from "@yggdrasil/specs";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { taskName } from "../processors/stacking.tsx";

export type TaskProgress = Schemas["TaskProgress"];

export const progressQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "annotations", "progress"],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/projects/{project_id}/annotations/progress", {
          params: { path: { project_id: projectId } },
        }),
      ),
    staleTime: 15_000,
  });

/** One task's line: done of total, or done alone when the total is no denominator. */
export interface ProgressRow {
  readonly id: string;
  readonly name: string;
  readonly done: number;
  /** Null for a task whose targets only clients can count (a show-if task) or the server cannot place. */
  readonly total: number | null;
}

/**
 * The rows the home shows: the required tasks, in manifest order (every task when none is
 * required). A show-if task applies to the targets whose answers say so, which only clients
 * can read, so its count of targets is no denominator.
 */
export function progressRows(
  tasks: readonly TaskProgress[],
  manifest: Pick<Manifest, "tasks"> | undefined,
): ProgressRow[] {
  const required = tasks.filter((task) => task.required);
  const shown = required.length > 0 ? required : tasks;
  return shown.map((entry) => {
    const task = manifest?.tasks?.find((t) => t.id === entry.task);
    return {
      id: entry.task,
      name: taskName(manifest, entry.task),
      done: entry.completed,
      total: task?.showIf ? null : entry.targets,
    };
  });
}
