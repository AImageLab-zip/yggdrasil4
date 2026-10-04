/**
 * The index cache (specs/ygg1 §10.3): per account and project, the page's decrypted project index
 * sealed under this browser's device key, in the IndexedDB database `ygg-index`. Only the crypto
 * worker opens it, and only on a trusted device (one with a device key).
 */
import { database } from "./idb.ts";

const withStore = database("ygg-index", "entries", ["userId", "projectId"]);

interface IndexEntry {
  readonly userId: string;
  readonly projectId: string;
  readonly sealed: Uint8Array;
}

export async function getIndexEntry(
  userId: string,
  projectId: string,
): Promise<Uint8Array | undefined> {
  const entry = (await withStore("readonly", (store) => store.get([userId, projectId]))) as
    | IndexEntry
    | undefined;
  return entry?.sealed;
}

export async function putIndexEntry(
  userId: string,
  projectId: string,
  sealed: Uint8Array,
): Promise<void> {
  await withStore("readwrite", (store) => store.put({ userId, projectId, sealed }));
}

/** Deletes one project's entry, or every entry of the account. */
export async function deleteIndexEntries(userId: string, projectId?: string): Promise<void> {
  const keys = projectId
    ? IDBKeyRange.only([userId, projectId])
    : // Arrays sort after strings, so this spans every [userId, projectId].
      IDBKeyRange.bound([userId], [userId, []]);
  await withStore("readwrite", (store) => store.delete(keys));
}
