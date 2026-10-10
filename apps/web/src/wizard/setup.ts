/**
 * What setting a project up changes on the server: the admin's declarations, the start of the
 * signed log and epoch 1 (specs/ygg1 §12.1, §13.3), and the first manifest version. Records are
 * signed by the crypto worker on the log it verified.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { RpcError } from "@yggdrasil/plugin-api/rpc";
import { api, unwrap } from "../api/client.ts";
import { keyWorker, toBase64 } from "../crypto/keys.ts";
import { auditQuery, latestEventQuery, projectKeysQuery } from "../projects/data.ts";
import { ensureDeidSecret } from "../projects/deidSecret.ts";
import { onLatestLog, refreshMembers, signed } from "../projects/members.ts";
import { deleteDraft } from "./draft.ts";
import { sealManifestText } from "./text.ts";

const path = (projectId: string) => ({ params: { path: { project_id: projectId } } });

/** The audit action recording the declarations of spec §7 and §8. */
export const DECLARE = "project.declare" as const;

/** The latest declarations made in the project, from its audit chain (newest first). */
export const declarationsQuery = (projectId: string) => latestEventQuery(projectId, DECLARE);

/** Records the anonymization declaration and the unrecoverable-data acknowledgement. */
export async function declare(queryClient: QueryClient, projectId: string): Promise<void> {
  unwrap(
    await api.POST("/v1/projects/{project_id}/declarations", {
      ...path(projectId),
      body: { anonymization: true, unrecoverableData: true },
    }),
  );
  await queryClient.invalidateQueries({ queryKey: auditQuery(projectId).queryKey });
}

/**
 * Keys the project as its creator: the genesis record if the log has not started, then epoch 1
 * wrapped to the log's members (the creator, and anyone admitted before).
 */
export async function keyProject(queryClient: QueryClient, projectId: string): Promise<void> {
  const worker = keyWorker();
  const keys = await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
  if (keys.log === null) {
    const genesis = await worker.signGenesis(projectId);
    unwrap(
      await api.POST("/v1/projects/{project_id}/genesis", {
        ...path(projectId),
        body: signed(genesis),
      }),
    );
  }
  await onLatestLog(queryClient, projectId, async () => {
    const first = await worker.createFirstEpoch(projectId);
    return unwrap(
      await api.POST("/v1/projects/{project_id}/epochs", {
        ...path(projectId),
        body: {
          record: signed(first.record),
          wraps: first.wraps.map((wrap) => ({
            recipientId: wrap.recipientId,
            key: toBase64(wrap.key),
          })),
        },
      }),
    );
  });
  await Promise.all([
    refreshMembers(queryClient, projectId),
    queryClient.invalidateQueries({ queryKey: auditQuery(projectId).queryKey }),
  ]);
}

/**
 * Publishes `draft` (exact JSON text) with a `manifest` record over its UTF-8 bytes. With
 * `encryptText`, its names and guidelines are first encrypted under the current epoch. Creates
 * the project's `deid-uid` secret first if it has none.
 */
export async function publish(
  queryClient: QueryClient,
  projectId: string,
  draft: string,
  version: number,
  encryptText: boolean,
): Promise<void> {
  // The worker needs the current epoch's key, which a cached read from before keying lacks.
  await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
  // Uploads de-identify with it; creating it now means it exists before any data.
  await ensureDeidSecret(queryClient, projectId);
  const manifest = encryptText ? await sealManifestText(projectId, draft) : draft;
  const bytes = new TextEncoder().encode(manifest);
  const sha256 = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  await onLatestLog(queryClient, projectId, async () => {
    const record = await keyWorker().signLogRecord(projectId, {
      type: "manifest",
      version,
      sha256,
    });
    return unwrap(
      await api.POST("/v1/projects/{project_id}/manifests", {
        ...path(projectId),
        body: { manifest, record: signed(record) },
      }),
    );
  });
  await deleteDraft(queryClient, projectId);
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["projects", projectId] }),
    queryClient.invalidateQueries({ queryKey: projectKeysQuery(projectId).queryKey }),
  ]);
}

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
