/**
 * The project's `deid-uid` secret (architecture §3): 32 random bytes that key the UID mapping
 * and patients' date shifts, so every uploader de-identifies a patient alike. An admin's app
 * creates it when the manifest is published (or, for a project published before that, at the
 * first upload by an admin); uploaders read it.
 */
import type { QueryClient } from "@tanstack/react-query";
import { uuidv7 } from "@yggdrasil/crypto";
import { ApiError, api, unwrap } from "../api/client.ts";
import { keyWorker, toBase64 } from "../crypto/keys.ts";
import { openedQuery, projectKeysQuery, secretsQuery } from "./data.ts";

export const DEID_SECRET = "deid-uid";

/** The secret's bytes, or null while the project has none. */
export async function deidSecret(
  queryClient: QueryClient,
  projectId: string,
  { fresh = false } = {},
): Promise<Uint8Array | null> {
  const secrets = await queryClient.fetchQuery({
    ...secretsQuery(projectId),
    ...(fresh ? { staleTime: 0 } : {}),
  });
  const found = secrets.find((secret) => secret.name === DEID_SECRET);
  if (!found) return null;
  return queryClient.fetchQuery(openedQuery(projectId, found.value, "project-secret"));
}

/**
 * The secret, created first if the project has none (it needs `manifest.edit`). The project's
 * keys must be open. Creation is create-only (`POST`): when another admin created it meanwhile,
 * the server answers 409 `secret-exists` and this returns the stored secret instead, so every
 * uploader derives UIDs and date shifts from the same one (WP-53).
 */
export async function ensureDeidSecret(
  queryClient: QueryClient,
  projectId: string,
): Promise<Uint8Array> {
  const known = await deidSecret(queryClient, projectId);
  if (known) return known;
  await queryClient.ensureQueryData(projectKeysQuery(projectId));
  const value = crypto.getRandomValues(new Uint8Array(32));
  const id = uuidv7();
  const { epoch, sealed } = await keyWorker().sealSmall(
    projectId,
    { context: { type: "project-secret" }, objectId: id },
    value,
  );
  try {
    unwrap(
      await api.POST("/v1/projects/{project_id}/secrets/{name}", {
        params: { path: { project_id: projectId, name: DEID_SECRET } },
        body: { id, epoch, enc: toBase64(sealed) },
      }),
    );
  } catch (error) {
    if (!(error instanceof ApiError && error.slug === "secret-exists")) throw error;
    value.fill(0);
    const stored = await deidSecret(queryClient, projectId, { fresh: true });
    if (!stored) throw error;
    return stored;
  } finally {
    await queryClient.invalidateQueries({ queryKey: secretsQuery(projectId).queryKey });
  }
  return value;
}
