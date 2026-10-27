/**
 * Process log batches kept on the device (spec §12): a batch of the reader's process log, once
 * sealed for the server (YGG1 1.9 `annotation-log`, bound to the project, the session and the
 * batch's place), waits in the IndexedDB database `ygg-process-log` until the server has it, so
 * a page closed before then sends it on the next open. Entries hold the sealed batch only, with
 * their account, project, session and batch IDs, the batch's place and the epoch: nothing here
 * is plaintext. Only the crypto worker opens the database.
 */
import { database } from "./idb.ts";

const withStore = database("ygg-process-log", "entries", ["userId", "projectId", "id"]);

/** A sealed batch as the server takes it (`PUT …/annotation-sessions/{session}/log/{seq}`). */
export interface KeptLogBatch {
  readonly id: string;
  readonly session: string;
  readonly seq: number;
  readonly epoch: number;
  readonly sealed: Uint8Array;
}

interface StoredLogBatch extends KeptLogBatch {
  readonly userId: string;
  readonly projectId: string;
}

/** The kept batches of `userId` in one project. */
export function logBatches(userId: string, projectId: string) {
  // Arrays sort after strings, so this spans every [userId, projectId, id].
  const range = () => IDBKeyRange.bound([userId, projectId], [userId, projectId, []]);
  return {
    async keep(batch: KeptLogBatch): Promise<void> {
      const { id, session, seq, epoch, sealed } = batch;
      const entry: StoredLogBatch = { userId, projectId, id, session, seq, epoch, sealed };
      await withStore("readwrite", (s) => s.put(entry));
    },

    /** Every batch kept for the project, oldest first (batch IDs are UUIDv7). */
    async readAll(): Promise<KeptLogBatch[]> {
      const entries = (await withStore("readonly", (s) => s.getAll(range()))) as StoredLogBatch[];
      return entries.map(({ id, session, seq, epoch, sealed }) => ({
        id,
        session,
        seq,
        epoch,
        sealed,
      }));
    },

    async remove(id: string): Promise<void> {
      await withStore("readwrite", (s) => s.delete([userId, projectId, id]));
    },
  };
}
