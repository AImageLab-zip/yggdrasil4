/**
 * What setting a project up changes on the server: the admin's declarations, the start of the
 * signed log and epoch 1 (specs/ygg1 §12.1, §13.3), and the first manifest version. Records are
 * signed by the crypto worker on the log it verified.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { ApiError, api, type Schemas, unwrap } from "../api/client.ts";
import { fromBase64, KEYED, keyWorker, toBase64 } from "../crypto/keys.ts";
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
 * The server's escrow key for open projects, or null when it takes none (404
 * `open-projects-off`). Only an admin of the project reads it.
 */
export const escrowKeyQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["projects", projectId, "escrow-key"],
    queryFn: async (): Promise<Uint8Array | null> => {
      try {
        const { publicKey } = unwrap(
          await api.GET("/v1/projects/{project_id}/escrow-key", path(projectId)),
        );
        return fromBase64(publicKey);
      } catch (error) {
        if (error instanceof ApiError && error.slug === "open-projects-off") return null;
        throw error;
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

/**
 * Keys the project as its creator: the genesis record if the log has not started, then, for an
 * open project (`open`, not end-to-end encrypted), the `escrow` record naming the server's
 * escrow key, then epoch 1 wrapped to the log's members (the creator, and anyone admitted
 * before) and, in an open project, to that key.
 */
export async function keyProject(
  queryClient: QueryClient,
  projectId: string,
  { open = false }: { open?: boolean } = {},
): Promise<void> {
  const worker = keyWorker();
  let keys = await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
  if (keys.log === null) {
    const genesis = await worker.signGenesis(projectId);
    unwrap(
      await api.POST("/v1/projects/{project_id}/genesis", {
        ...path(projectId),
        body: signed(genesis),
      }),
    );
    keys = await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
  }
  const log = keys.log;
  if (open && !(log && !log.alert && log.open)) {
    const escrow = await queryClient.fetchQuery(escrowKeyQuery(projectId));
    if (!escrow) throw new Error("This server takes no open projects.");
    await onLatestLog(queryClient, projectId, async () => {
      const record = await worker.signEscrow(projectId, escrow);
      unwrap(
        await api.POST("/v1/projects/{project_id}/escrow", {
          ...path(projectId),
          body: signed(record),
        }),
      );
    });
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
          ...(first.escrow && { escrow: toBase64(first.escrow) }),
        },
      }),
    );
  });
  await Promise.all([
    refreshMembers(queryClient, projectId),
    queryClient.invalidateQueries({ queryKey: ["projects", projectId] }),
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
  migration?: Schemas["Migration"],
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
        body: { manifest, record: signed(record), ...(migration && { migration }) },
      }),
    );
  });
  await deleteDraft(queryClient, projectId);
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["projects", projectId] }),
    queryClient.invalidateQueries({ queryKey: projectKeysQuery(projectId).queryKey }),
    // Migrated or archived annotations and answers.
    ...(migration ? [queryClient.invalidateQueries({ queryKey: [...KEYED, projectId] })] : []),
  ]);
}

export { manifestQuery } from "../projects/published.ts";
