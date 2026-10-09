/**
 * What this browser verified about a project, on the page: its key-change history, the reset of
 * a log alert after comparing a safety code with an admin (specs/ygg1 §15), and forgetting a
 * project that answers 404. The crypto worker holds the trust store; these only ask it.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { KEYED, keyWorker } from "../crypto/keys.ts";
import { fetchLog, projectKeysQuery } from "./data.ts";

export type ProjectAdmin = Schemas["ProjectAdmin"];

/** The project's active admins with keys, as the server names them (any member may list them). */
export const adminsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "admins"],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/projects/{project_id}/admins", {
          params: { path: { project_id: projectId } },
        }),
      ),
  });

/** The key changes this browser replayed for the project, and its trust resets. */
export const keyHistoryQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "history"],
    queryFn: () => keyWorker().keyHistory(projectId),
  });

/**
 * Resets the project's trust after an alert: the whole log from `seq` 1 goes to the worker with
 * the admin and the safety code the member typed. Then the project's keys load again.
 */
export async function resetTrust(
  queryClient: QueryClient,
  projectId: string,
  admin: ProjectAdmin,
  code: string,
): Promise<void> {
  const entries = await fetchLog(projectId, 0);
  await keyWorker().resetTrust(projectId, entries, {
    userId: admin.keys.userId,
    email: admin.email,
    code,
  });
  await queryClient.resetQueries({ queryKey: [...KEYED, projectId] });
  await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
}

/**
 * Forgets a project that answered 404 (left, removed or deleted): its index cache and the log
 * state this browser replayed, keeping only the pinned root and head. True when something was
 * deleted, for the page to say so.
 */
export const forgetProjectQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "forget"],
    queryFn: () => keyWorker().forgetProject(projectId),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
