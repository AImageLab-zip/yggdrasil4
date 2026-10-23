/**
 * Published manifest versions, checked against the verified log (G2-M7), and what grant scope
 * takes from them. Kept apart from the wizard so that readers need not load its editor.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { RpcError } from "@yggdrasil/plugin-api/rpc";
import type { Manifest } from "@yggdrasil/specs";
import { api, unwrap } from "../api/client.ts";
import { keyWorker } from "../crypto/keys.ts";
import { projectKeysQuery } from "./data.ts";

/**
 * A published manifest version, read only once its exact text (`manifest`) is checked against
 * the project's verified log (G2-M7): the server's `sha256` is not trusted, and a text the log
 * does not record, or an older version, is refused (`manifest-mismatch`).
 */
export const manifestQuery = (projectId: string, version: number) =>
  queryOptions({
    queryKey: ["projects", projectId, "manifests", version],
    queryFn: async ({ client }) => {
      const row = unwrap(
        await api.GET("/v1/projects/{project_id}/manifests/{version}", {
          params: { path: { project_id: projectId, version } },
        }),
      );
      if (typeof row.manifest !== "string") throw new TypeError("a manifest without its text");
      const worker = keyWorker();
      await client.ensureQueryData(projectKeysQuery(projectId));
      let verdict = await worker.checkManifest(projectId, version, row.manifest);
      if (verdict === "log-behind") {
        // Published after the log this page verified: read the log again, once.
        await client.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
        verdict = await worker.checkManifest(projectId, version, row.manifest);
      }
      if (verdict !== "verified") {
        throw new RpcError("manifest-mismatch", "the log has no manifest of this version");
      }
      return row;
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Annotation type refs by task ID, as the verified manifest names them. */
export type TaskTypes = ReadonlyMap<string, string>;

/**
 * The type of each task of the manifest version the verified log records last (review finding
 * R1-L8): an annotation row's `type` column is plaintext, so grant scope checks it against this.
 * A task in use never changes its type (specs/README.md, manifest rule 6), so the latest version
 * names the type of every task an annotation can use. Empty before the first manifest.
 */
export async function verifiedTaskTypes(
  queryClient: QueryClient,
  projectId: string,
): Promise<TaskTypes> {
  const manifest = await verifiedManifest(queryClient, projectId);
  return new Map((manifest.tasks ?? []).map((task) => [task.id, task.type]));
}

/**
 * The manifest version the verified log records last, as published (its exact text, checked by
 * `manifestQuery`); empty before the first manifest. Grant scope reads a processor entry's
 * input bindings from it (contracts 1.34.0), never from the server's word.
 */
export async function verifiedManifest(
  queryClient: QueryClient,
  projectId: string,
): Promise<Partial<Manifest>> {
  const { log } = await queryClient.ensureQueryData(projectKeysQuery(projectId));
  const version = log && log.alert === null ? log.manifestVersion : 0;
  if (version === 0) return {};
  const row = await queryClient.fetchQuery(manifestQuery(projectId, version));
  return JSON.parse(row.manifest ?? "{}") as Partial<Manifest>;
}
