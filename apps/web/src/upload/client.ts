/**
 * The web app's upload client (architecture §8): `@yggdrasil/upload`'s transfer (slot → PUT or
 * parts → complete) through this app's API client. The upload orchestrator, labelmap saving,
 * attachments and example images use it.
 */
import {
  type UploadSource as SharedSource,
  type TransferApi,
  transferAssets,
  type UploadOptions,
} from "@yggdrasil/upload/transfer";
import { api, type Schemas, unwrap } from "../api/client.ts";

export type { UploadOptions } from "@yggdrasil/upload/transfer";

/** One asset to upload: its slot request (`AssetIn`) and its container bytes on demand. */
export type UploadSource = SharedSource<Schemas["AssetIn"]>;

function transferApi(projectId: string): TransferApi<Schemas["AssetIn"]> {
  const path = { project_id: projectId };
  return {
    slots: async (assets, signal) =>
      unwrap(
        await api.POST("/v1/projects/{project_id}/assets", {
          params: { path },
          body: { assets: [...assets] },
          signal,
        }),
      ).slots,
    complete: async (id, signal) =>
      unwrap(
        await api.POST("/v1/projects/{project_id}/assets/{asset_id}/complete", {
          params: { path: { ...path, asset_id: id } },
          signal,
        }),
      ),
  };
}

/**
 * Uploads `sources` and completes each. Resolves once every asset is complete on the server;
 * rejects with the first failure that retries could not overcome (an `ApiError` such as
 * `quota-exceeded` or `stale-epoch`, a `TransferError`, or the signal's abort).
 */
export function uploadAssets(
  projectId: string,
  sources: readonly UploadSource[],
  options: UploadOptions = {},
): Promise<void> {
  return transferAssets(transferApi(projectId), sources, options);
}
