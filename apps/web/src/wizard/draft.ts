/**
 * The setup draft of a project (its manifest and the encrypted-text switch), kept by the crypto worker in its encrypted draft
 * store (specs/ygg1 §10.2): there is no epoch key before the project is keyed, and the draft must
 * survive reloads. It lives under the `KEYED` query prefix, so locking drops it from memory.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { KEYED, keyWorker } from "../crypto/keys.ts";

/** A project's setup draft. */
export interface Draft {
  /** The manifest as exact JSON text. */
  readonly manifest: string;
  /** The encrypted-text switch: names and guidelines are encrypted when published. */
  readonly encryptText: boolean;
}

/** What the draft store holds for a project. */
interface StoredDraft {
  readonly format: 1;
  readonly manifest: string;
  /** Added by WP-16; absent means off. */
  readonly encryptText?: boolean;
}

/** The stored setup draft of `projectId`, or null when there is none. */
export const draftQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "draft"],
    queryFn: async (): Promise<Draft | null> => {
      const stored = await keyWorker().loadDraft("manifest", projectId);
      if (stored === null) return null;
      try {
        const draft = JSON.parse(stored) as StoredDraft;
        if (draft.format !== 1 || typeof draft.manifest !== "string") return null;
        return { manifest: draft.manifest, encryptText: draft.encryptText === true };
      } catch {
        return null;
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Writes of each project's draft, in the order they were made. */
const writes = new Map<string, Promise<void>>();

/** Replaces the draft at once on the page, and in the draft store after earlier writes. */
export function saveDraft(queryClient: QueryClient, projectId: string, draft: Draft) {
  queryClient.setQueryData(draftQuery(projectId).queryKey, draft);
  const stored: StoredDraft = {
    format: 1,
    manifest: draft.manifest,
    ...(draft.encryptText && { encryptText: true }),
  };
  const write = (writes.get(projectId) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => keyWorker().saveDraft("manifest", projectId, JSON.stringify(stored)));
  writes.set(projectId, write);
  return write;
}

/** Forgets the draft: once its manifest is published. */
export async function deleteDraft(queryClient: QueryClient, projectId: string): Promise<void> {
  await writes.get(projectId)?.catch(() => undefined);
  await keyWorker().deleteDraft("manifest", projectId);
  queryClient.setQueryData(draftQuery(projectId).queryKey, null);
}
