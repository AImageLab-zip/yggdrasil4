/**
 * Labelmap drafts on the device (specs/ygg1 §10.5): a mask not uploaded yet, kept in the
 * IndexedDB database `ygg-labelmap-drafts` as a `labelmap-draft` small object under the object
 * key of the asset it will be uploaded as (derived from the epoch secret of the epoch it was
 * saved under). One entry per annotation: a newer draft replaces the older one. Only the crypto
 * worker opens the database; the page gets the draft's plaintext back. Entries carry no
 * plaintext but their account, project, annotation and asset IDs and the epoch.
 */
import { openSmallObject, sealSmallObject } from "@yggdrasil/crypto";
import { database } from "./idb.ts";

const withStore = database("ygg-labelmap-drafts", "entries", [
  "userId",
  "projectId",
  "annotationId",
]);

export const LABELMAP_DRAFT = "labelmap-draft";

interface StoredDraft {
  readonly userId: string;
  readonly projectId: string;
  readonly annotationId: string;
  readonly assetId: string;
  readonly epoch: number;
  readonly enc: Uint8Array;
}

/** A kept draft, opened, or why it could not be: a YGG1 code or `no-epoch-key`. */
export type OpenedLabelmapDraft =
  | {
      readonly annotationId: string;
      readonly assetId: string;
      readonly plaintext: Uint8Array<ArrayBuffer>;
    }
  | { readonly annotationId: string; readonly assetId: string; readonly error: string };

/** The derived key of asset `assetId` under `epoch`; the caller wipes it. */
export type AssetKeyOf = (assetId: string, epoch: number) => Promise<Uint8Array>;

/** The labelmap drafts of `userId` in one project. */
export function labelmapDrafts(userId: string, projectId: string, keyOf: AssetKeyOf) {
  // Arrays sort after strings, so this spans every [userId, projectId, annotationId].
  const range = () => IDBKeyRange.bound([userId, projectId], [userId, projectId, []]);

  return {
    /** Keeps `plaintext` as annotation `annotationId`'s draft, sealed under asset `assetId`'s key. */
    async write(
      annotationId: string,
      assetId: string,
      epoch: number,
      plaintext: Uint8Array,
    ): Promise<void> {
      const key = await keyOf(assetId, epoch);
      try {
        const enc = sealSmallObject(key, plaintext, { type: LABELMAP_DRAFT, objectId: assetId });
        const entry: StoredDraft = { userId, projectId, annotationId, assetId, epoch, enc };
        await withStore("readwrite", (s) => s.put(entry));
      } finally {
        key.fill(0);
      }
    },

    /** Every draft kept for the project; one that cannot be opened comes back with its error. */
    async readAll(): Promise<OpenedLabelmapDraft[]> {
      const entries = (await withStore("readonly", (s) => s.getAll(range()))) as StoredDraft[];
      const opened: OpenedLabelmapDraft[] = [];
      for (const { annotationId, assetId, epoch, enc } of entries) {
        let key: Uint8Array | undefined;
        try {
          key = await keyOf(assetId, epoch);
          const plaintext = openSmallObject(key, enc, { type: LABELMAP_DRAFT, objectId: assetId });
          opened.push({ annotationId, assetId, plaintext: new Uint8Array(plaintext) });
          plaintext.fill(0);
        } catch (error) {
          opened.push({ annotationId, assetId, error: codeOf(error) });
        } finally {
          key?.fill(0);
        }
      }
      return opened;
    },

    /**
     * Deletes annotation `annotationId`'s draft; with `assetId`, only while the draft kept is
     * still that asset's (a newer one written meanwhile stays).
     */
    async remove(annotationId: string, assetId?: string): Promise<void> {
      const id = [userId, projectId, annotationId];
      await withStore("readwrite", (s) => {
        const read = s.get(id);
        // In the same transaction, so a draft written meanwhile cannot be the one deleted.
        read.addEventListener("success", () => {
          const entry = read.result as StoredDraft | undefined;
          if (entry && (assetId === undefined || entry.assetId === assetId)) s.delete(id);
        });
        return read;
      });
    },
  };
}

function codeOf(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  if (error instanceof TypeError) return "malformed";
  throw error;
}
