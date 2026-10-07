/**
 * The project's `deid-uid` secret (architecture §3): 32 random bytes that key the UID mapping
 * and patients' date shifts, so every uploader de-identifies a patient alike. An admin's app
 * creates it when the manifest is published (or, for a project published before that, at the
 * first upload by an admin); uploaders read it.
 */
import type { QueryClient } from "@tanstack/react-query";
import { uuidv7 } from "@yggdrasil/crypto";
import { api, unwrap } from "../api/client.ts";
import { keyWorker, toBase64 } from "../crypto/keys.ts";
import { openedQuery, projectKeysQuery, secretsQuery } from "./data.ts";

export const DEID_SECRET = "deid-uid";

/** The secret's bytes, or null while the project has none. */
export async function deidSecret(
  queryClient: QueryClient,
  projectId: string,
): Promise<Uint8Array | null> {
  const secrets = await queryClient.fetchQuery(secretsQuery(projectId));
  const found = secrets.find((secret) => secret.name === DEID_SECRET);
  if (!found) return null;
  return queryClient.fetchQuery(openedQuery(projectId, found.value, "project-secret"));
}

/**
 * The secret, created first if the project has none (it needs `manifest.edit`). The project's
 * keys must be open. Creating twice at once would leave the last writer's: only admins create
 * it, once, before data exists.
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
  unwrap(
    await api.PUT("/v1/projects/{project_id}/secrets/{name}", {
      params: { path: { project_id: projectId, name: DEID_SECRET } },
      body: { id, epoch, enc: toBase64(sealed) },
    }),
  );
  await queryClient.invalidateQueries({ queryKey: secretsQuery(projectId).queryKey });
  return value;
}
