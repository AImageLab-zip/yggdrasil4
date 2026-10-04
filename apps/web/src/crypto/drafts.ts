/**
 * The draft store: drafts that exist before any epoch key does, such as the manifest draft of a
 * project being set up, kept in the IndexedDB database `ygg-drafts` as `draft-store` small objects
 * under the draft-store key (specs/ygg1 §10.2). Only the crypto worker opens it; the page gets the
 * draft text back.
 */
import { openSmallObject, sealSmallObject, Ygg1Error } from "@yggdrasil/crypto";
import { database } from "./idb.ts";

const withStore = database("ygg-drafts", "entries", ["userId", "id"]);

const TYPE = "draft-store";

interface StoredEntry {
  readonly userId: string;
  readonly id: string;
  readonly enc: Uint8Array;
}

/** The drafts of `userId`, opened with its draft-store key. Entries are keyed by what they draft. */
export function draftStore(key: Uint8Array, userId: string) {
  return {
    async read(id: string): Promise<string | null> {
      const entry = (await withStore("readonly", (s) => s.get([userId, id]))) as
        | StoredEntry
        | undefined;
      if (!entry) return null;
      try {
        return new TextDecoder().decode(
          openSmallObject(key, entry.enc, { type: TYPE, objectId: id }),
        );
      } catch (error) {
        // Written under an earlier identity of this account: there is no draft for this one.
        if (error instanceof Ygg1Error) return null;
        throw error;
      }
    },

    async write(id: string, text: string): Promise<void> {
      const plaintext = new TextEncoder().encode(text);
      const enc = sealSmallObject(key, plaintext, { type: TYPE, objectId: id });
      plaintext.fill(0);
      const entry: StoredEntry = { userId, id, enc };
      await withStore("readwrite", (s) => s.put(entry));
    },

    async remove(id: string): Promise<void> {
      await withStore("readwrite", (s) => s.delete([userId, id]));
    },
  };
}

export type DraftStore = ReturnType<typeof draftStore>;
