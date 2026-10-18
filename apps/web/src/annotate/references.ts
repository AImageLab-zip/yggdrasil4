/**
 * The task panel's services for attachments (WP-84, `useAnnotationServices` in
 * `@yggdrasil/plugin-api`): the storage of attached files as encrypted derived assets filed under
 * their target (a series, or a study or patient: architecture §22).
 */
import type { QueryClient } from "@tanstack/react-query";
import { mediaTypeOf, safeFileName } from "@yggdrasil/annotation-references";
import { uuidv7 } from "@yggdrasil/crypto";
import type { StoredFile } from "@yggdrasil/plugin-api";
import type { AssetMeta } from "@yggdrasil/specs";
import { isTransient } from "@yggdrasil/upload/retry";
import { ApiError } from "../api/client.ts";
import { assetLoader } from "../data/assets.ts";
import { saveToDevice } from "../data/save.ts";
import { fetchRow } from "../data/verify.ts";
import { projectKeysQuery } from "../projects/data.ts";
import { uploadAssets } from "../upload/client.ts";
import { type AssetParent, sealAssetSource } from "../upload/sealing.ts";
import { isProblem } from "./api.ts";

/** The largest file a reader attaches: it is held whole in memory while it is encrypted. */
export const MAX_ATTACHMENT_BYTES = 200 * 1000 * 1000;

/** Why storing or fetching a file failed, as a problem slug for the reader. */
function slugOf(error: unknown): string {
  if (error instanceof ApiError) return error.slug || `http-${error.status}`;
  if (isTransient(error)) return "offline";
  return error instanceof Error && error.message ? error.message : "error";
}

/**
 * Encrypts `file` on this device and stores it as a derived asset filed under `parent`; returns
 * what the attachment's body records. A key epoch that changed meanwhile is fetched and the file
 * sealed again under a new asset ID.
 */
export async function attachFile(
  queryClient: QueryClient,
  projectId: string,
  parent: AssetParent,
  file: File,
): Promise<StoredFile> {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error("too-large");
  const mediaType = mediaTypeOf(file);
  let plaintext: Uint8Array<ArrayBuffer>;
  try {
    plaintext = new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    throw new Error(slugOf(error));
  }
  const asset = await storeBytes(queryClient, projectId, parent, plaintext, mediaType);
  return { asset, name: safeFileName(file.name), mediaType, size: file.size };
}

/**
 * Encrypts `plaintext` on this device and stores it as a derived asset (format `attachment`)
 * filed under `parent`; returns its ID. Attachments (WP-84) and dictation recordings (WP-92)
 * are stored so. A key epoch that changed meanwhile is fetched and the bytes sealed again under
 * a new asset ID. Errors are problem slugs for the reader.
 */
export async function storeBytes(
  queryClient: QueryClient,
  projectId: string,
  parent: AssetParent,
  plaintext: Uint8Array<ArrayBuffer>,
  mediaType: string,
): Promise<string> {
  const meta: AssetMeta = { kind: "asset", format: "attachment", mediaType };
  try {
    const attempt = async (id: string) => {
      // The worker takes the buffer it seals: keep this one for a second attempt.
      const source = await sealAssetSource(projectId, parent, plaintext.slice(), meta, id);
      await uploadAssets(projectId, [{ ...source, slot: { ...source.slot, role: "derived" } }]);
      return id;
    };
    try {
      return await attempt(uuidv7());
    } catch (error) {
      if (!isProblem(error, "stale-epoch")) throw error;
      await queryClient.fetchQuery({ ...projectKeysQuery(projectId), staleTime: 0 });
      return await attempt(uuidv7());
    }
  } catch (error) {
    throw new Error(slugOf(error));
  }
}

/**
 * Decrypts an attached file (the asset its body names, never another row the server answers
 * with: `fetchRow`) and saves it on the reader's device.
 */
export async function downloadFile(projectId: string, file: StoredFile): Promise<void> {
  try {
    const row = await fetchRow(projectId, "asset", file.asset);
    const plaintext = await assetLoader(projectId).read(row);
    await saveToDevice(plaintext, file.name, file.mediaType);
  } catch (error) {
    throw new Error(slugOf(error));
  }
}
