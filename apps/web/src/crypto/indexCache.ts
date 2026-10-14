/**
 * The index cache (specs/ygg1 §10.3): per account and project, the page's decrypted project index
 * sealed under this browser's device key, in the IndexedDB database `ygg-index`. Only the crypto
 * worker opens it, and only on a trusted device (one with a device key).
 *
 * A project's cache is a **generation**: a full snapshot (part 0) and the deltas written after it
 * (parts 1, 2, …), each sealed on its own, so a sync that changes one row writes one small part
 * instead of the whole index (WP-74). Each part carries its generation and number in the clear,
 * for the checks below, and again inside the sealed plaintext, which is what a reader trusts.
 * A new snapshot starts a new generation and deletes the parts of the old one.
 */
import { request } from "./idb.ts";

const NAME = "ygg-index";
/** 2 since WP-74: parts keyed by `[userId, projectId, part]` (version 1 kept one entry). */
const VERSION = 2;
const STORE = "parts";

export interface IndexPart {
  readonly userId: string;
  readonly projectId: string;
  /** 0 for the snapshot, then 1, 2, … for the deltas written on top of it. */
  readonly part: number;
  /** Random hex naming the snapshot the part belongs to. */
  readonly generation: string;
  readonly sealed: Uint8Array;
}

function open(): Promise<IDBDatabase> {
  const req = indexedDB.open(NAME, VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    // A cache: entries of the first layout are dropped and rebuilt by the next sync.
    for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name);
    db.createObjectStore(STORE, { keyPath: ["userId", "projectId", "part"] });
  };
  return request(req);
}

/** Runs `run` in one transaction over the parts and resolves once it commits. */
async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const db = await open();
  try {
    const tx = db.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    const [result] = await Promise.all([run(tx.objectStore(STORE)), done]);
    return result;
  } finally {
    db.close();
  }
}

/** Every part of one project, or of every project of the account. */
function rangeOf(userId: string, projectId?: string): IDBKeyRange {
  // Arrays sort after numbers and strings, so `[…, []]` closes each range.
  return projectId
    ? IDBKeyRange.bound([userId, projectId], [userId, projectId, []])
    : IDBKeyRange.bound([userId], [userId, []]);
}

/** A project's parts in order, or none. */
export function getIndexParts(userId: string, projectId: string): Promise<IndexPart[]> {
  return transaction("readonly", async (store) => {
    const parts = await request(store.getAll(rangeOf(userId, projectId)));
    return parts as IndexPart[];
  });
}

/** Replaces a project's parts with a new snapshot. */
export function putIndexSnapshot(snapshot: IndexPart): Promise<void> {
  return transaction("readwrite", async (store) => {
    await request(store.delete(rangeOf(snapshot.userId, snapshot.projectId)));
    await request(store.put(snapshot));
  });
}

/**
 * Adds a delta, only while the snapshot of its generation is still the project's and no other
 * tab wrote that part first. Returns whether it was added.
 */
export function addIndexDelta(delta: IndexPart): Promise<boolean> {
  return transaction("readwrite", async (store) => {
    const base = (await request(store.get([delta.userId, delta.projectId, 0]))) as
      | IndexPart
      | undefined;
    if (base?.generation !== delta.generation) return false;
    const taken = await request(store.count([delta.userId, delta.projectId, delta.part]));
    if (taken > 0) return false;
    await request(store.add(delta));
    return true;
  });
}

/** Deletes one project's parts, or every part of the account. Returns how many there were. */
export function deleteIndexEntries(userId: string, projectId?: string): Promise<number> {
  return transaction("readwrite", async (store) => {
    const range = rangeOf(userId, projectId);
    const count = await request(store.count(range));
    await request(store.delete(range));
    return count;
  });
}

/** The projects of the account whose index this browser keeps (a snapshot part). */
export function cachedProjectIds(userId: string): Promise<string[]> {
  return transaction("readonly", async (store) => {
    const keys = (await request(store.getAllKeys(rangeOf(userId)))) as unknown as [
      string,
      string,
      number,
    ][];
    return [...new Set(keys.filter(([, , part]) => part === 0).map(([, projectId]) => projectId))];
  });
}
