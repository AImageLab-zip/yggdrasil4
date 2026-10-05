/**
 * The superadmin console's data (spec §13, WP-32): plaintext usage, health and audit chains from
 * `/v1/admin/…`, and the actions on a project. Nothing here touches keys; the console works
 * without them.
 */
import { infiniteQueryOptions, type QueryClient, queryOptions } from "@tanstack/react-query";
import { ApiError, api, type Schemas, unwrap } from "../api/client.ts";

export type AdminProject = Schemas["AdminProject"];
export type AdminProjectDetail = Schemas["AdminProjectDetail"];
export type ChainEvent = Schemas["ChainEventOut"];
export type InstanceHealth = Schemas["InstanceHealth"];
export type ProjectStatus = Schemas["ProjectStatus"];
export type Quotas = Schemas["Quotas"];

const PAGE = 1000;
const AUDIT_PAGE = 100;

/** Every project with its usage; the table sorts and filters them in the page. */
export const adminProjectsQuery = queryOptions({
  queryKey: ["admin", "projects"],
  queryFn: async (): Promise<AdminProject[]> => {
    const all: AdminProject[] = [];
    for (let after: string | undefined; ; ) {
      const page = unwrap(
        await api.GET("/v1/admin/projects", {
          params: { query: { limit: PAGE, ...(after && { after }) } },
        }),
      );
      all.push(...page);
      if (page.length < PAGE) return all;
      after = page[page.length - 1]?.id;
    }
  },
});

export function adminProjectQuery(projectId: string, days: number) {
  return queryOptions({
    queryKey: ["admin", "projects", projectId, { days }],
    queryFn: async () =>
      unwrap(
        await api.GET("/v1/admin/projects/{project_id}", {
          params: { path: { project_id: projectId }, query: { days } },
        }),
      ),
  });
}

export const healthQuery = queryOptions({
  queryKey: ["admin", "health"],
  queryFn: async () => unwrap(await api.GET("/v1/admin/health")),
  refetchInterval: 30_000,
});

/** Chains list newest first; the next page holds the events before the last one shown. */
function olderThan(page: ChainEvent[]): number | undefined {
  const last = page[page.length - 1];
  return page.length < AUDIT_PAGE || !last || last.seq <= 1 ? undefined : last.seq;
}

/** The instance chain, newest first, a page at a time. */
export const instanceAuditQuery = infiniteQueryOptions({
  queryKey: ["admin", "audit", "instance"],
  queryFn: async ({ pageParam }: { pageParam: number | undefined }) =>
    unwrap(
      await api.GET("/v1/admin/audit", {
        params: {
          query: { order: "desc", limit: AUDIT_PAGE, ...(pageParam && { before: pageParam }) },
        },
      }),
    ),
  initialPageParam: undefined as number | undefined,
  getNextPageParam: olderThan,
});

/** A project's chain without encrypted reasons (also for deleted projects), newest first. */
export function projectAuditQuery(projectId: string) {
  return infiniteQueryOptions({
    queryKey: ["admin", "audit", "project", projectId],
    queryFn: async ({ pageParam }: { pageParam: number | undefined }) =>
      unwrap(
        await api.GET("/v1/admin/projects/{project_id}/audit", {
          params: {
            path: { project_id: projectId },
            query: { order: "desc", limit: AUDIT_PAGE, ...(pageParam && { before: pageParam }) },
          },
        }),
      ),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: olderThan,
  });
}

/**
 * The email of an audit actor. Actors are users or processors; a processor (or a deleted account)
 * is not a user, so it resolves to null and the page shows its ID.
 */
export function actorQuery(actorId: string) {
  return queryOptions({
    queryKey: ["admin", "actor", actorId],
    queryFn: async (): Promise<string | null> => {
      const result = await api.GET("/v1/admin/users/{user_id}", {
        params: { path: { user_id: actorId } },
      });
      if (result.response.status === 404) return null;
      return unwrap(result).email;
    },
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** The status changes a superadmin may make from `project`'s status (`ygg_api.instance.actions`). */
export type StatusAction = "read-only" | "active" | "archived" | "suspended" | "resume";

export function statusActions(
  project: Pick<AdminProject, "status" | "resumeStatus">,
): StatusAction[] {
  switch (project.status) {
    case "shell":
    case "keyed":
      return ["archived", "suspended"];
    case "active":
      return ["read-only", "archived", "suspended"];
    case "read-only":
      return ["active", "archived", "suspended"];
    case "archived":
      return ["read-only", "suspended"];
    case "suspended":
      return project.resumeStatus ? ["resume"] : [];
  }
}

/** Every console query: an action changes usage, the project's detail and both audit chains. */
function refresh(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ["admin"] });
}

export async function setStatus(
  queryClient: QueryClient,
  project: Pick<AdminProject, "id" | "resumeStatus">,
  action: StatusAction,
): Promise<void> {
  const status = action === "resume" ? project.resumeStatus : action;
  if (!status) throw new Error("This project has no status to resume.");
  unwrap(
    await api.POST("/v1/admin/projects/{project_id}/status", {
      params: { path: { project_id: project.id } },
      body: { status },
    }),
  );
  await refresh(queryClient);
}

export async function updateQuotas(
  queryClient: QueryClient,
  projectId: string,
  quotas: Quotas,
): Promise<void> {
  unwrap(
    await api.PATCH("/v1/admin/projects/{project_id}/quotas", {
      params: { path: { project_id: projectId } },
      body: quotas,
    }),
  );
  await refresh(queryClient);
}

/** Crypto-shreds the project; `confirm` is the slug the superadmin typed. */
export async function deleteProject(
  queryClient: QueryClient,
  projectId: string,
  confirm: string,
): Promise<void> {
  unwrap(
    await api.DELETE("/v1/admin/projects/{project_id}", {
      params: { path: { project_id: projectId }, query: { confirm } },
    }),
  );
  queryClient.setQueryData(adminProjectsQuery.queryKey, (projects) =>
    projects?.filter((project) => project.id !== projectId),
  );
  queryClient.removeQueries({ queryKey: ["admin", "projects", projectId] });
  await queryClient.invalidateQueries({ queryKey: adminProjectsQuery.queryKey });
}

/**
 * Downloads a chain's NDJSON export (the instance chain without `projectId`). It holds
 * plaintext audit metadata and no patient data, so it goes through a Blob URL like a manifest
 * export (architecture §4.7).
 */
export async function downloadAuditExport(projectId?: string): Promise<void> {
  const result = await api.GET("/v1/admin/audit/export", {
    params: { query: projectId ? { project: projectId } : {} },
    parseAs: "blob",
  });
  if (!result.response.ok) throw new ApiError(result.response, undefined);
  const disposition = result.response.headers.get("Content-Disposition") ?? "";
  const name =
    /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? `audit-${projectId ?? "instance"}.ndjson`;
  const url = URL.createObjectURL(result.data as Blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
