/**
 * Annotation drafts on the device (specs/ygg1 §10.4): work in progress on an annotation, kept in
 * the IndexedDB database `ygg-annotation-drafts` as `annotation-draft` small objects under the
 * annotation's own object key (derived from the epoch secret of the epoch it was saved under).
 * Review drafts (§10.6, WP-52) are kept the same way in `ygg-review-drafts`, as `review-draft`
 * small objects under the reviewed annotation's key. Only the crypto worker opens the databases;
 * the page gets the draft text back. Entries carry no plaintext but their account, project and
 * annotation IDs and the epoch.
 */
import { openSmallObject, sealSmallObject } from "@yggdrasil/crypto";
import { database } from "./idb.ts";

export const ANNOTATION_DRAFT = "annotation-draft";
export const REVIEW_DRAFT = "review-draft";

const KEY_PATH = ["userId", "projectId", "annotationId"];
const stores = {
  [ANNOTATION_DRAFT]: database("ygg-annotation-drafts", "entries", KEY_PATH),
  [REVIEW_DRAFT]: database("ygg-review-drafts", "entries", KEY_PATH),
};

interface StoredDraft {
  readonly userId: string;
  readonly projectId: string;
  readonly annotationId: string;
  readonly epoch: number;
  readonly enc: Uint8Array;
}

/** A kept draft, opened, or why it could not be: a YGG1 code or `no-epoch-key`. */
export type OpenedDraft =
  | { readonly annotationId: string; readonly text: string }
  | { readonly annotationId: string; readonly error: string };

/** The derived key of annotation `annotationId` under `epoch`; the caller wipes it. */
export type DraftKeyOf = (annotationId: string, epoch: number) => Promise<Uint8Array>;

/** The annotation drafts of `userId` in one project. */
export function annotationDrafts(userId: string, projectId: string, keyOf: DraftKeyOf) {
  return textDrafts(ANNOTATION_DRAFT, userId, projectId, keyOf);
}

/** The review drafts of `userId` in one project (specs/ygg1 §10.6). */
export function reviewDrafts(userId: string, projectId: string, keyOf: DraftKeyOf) {
  return textDrafts(REVIEW_DRAFT, userId, projectId, keyOf);
}

/** Text drafts of one small-object type, one per annotation, in that type's database. */
function textDrafts(
  type: typeof ANNOTATION_DRAFT | typeof REVIEW_DRAFT,
  userId: string,
  projectId: string,
  keyOf: DraftKeyOf,
) {
  const withStore = stores[type];
  // Arrays sort after strings, so this spans every [userId, projectId, annotationId].
  const range = () => IDBKeyRange.bound([userId, projectId], [userId, projectId, []]);

  return {
    /** Keeps `text` as the draft of `annotationId`, sealed under the key of `epoch`. */
    async write(annotationId: string, epoch: number, text: string): Promise<void> {
      const key = await keyOf(annotationId, epoch);
      const plaintext = new TextEncoder().encode(text);
      try {
        const enc = sealSmallObject(key, plaintext, {
          type,
          objectId: annotationId,
        });
        const entry: StoredDraft = { userId, projectId, annotationId, epoch, enc };
        await withStore("readwrite", (s) => s.put(entry));
      } finally {
        key.fill(0);
        plaintext.fill(0);
      }
    },

    /** Every draft kept for the project; one that cannot be opened comes back with its error. */
    async readAll(): Promise<OpenedDraft[]> {
      const entries = (await withStore("readonly", (s) => s.getAll(range()))) as StoredDraft[];
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const opened: OpenedDraft[] = [];
      for (const { annotationId, epoch, enc } of entries) {
        let key: Uint8Array | undefined;
        try {
          key = await keyOf(annotationId, epoch);
          const plaintext = openSmallObject(key, enc, {
            type,
            objectId: annotationId,
          });
          opened.push({ annotationId, text: decoder.decode(plaintext) });
          plaintext.fill(0);
        } catch (error) {
          opened.push({ annotationId, error: codeOf(error) });
        } finally {
          key?.fill(0);
        }
      }
      return opened;
    },

    async remove(annotationId: string): Promise<void> {
      await withStore("readwrite", (s) => s.delete([userId, projectId, annotationId]));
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
