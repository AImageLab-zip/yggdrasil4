/**
 * The manifest draft of a project being set up, kept by the crypto worker in its encrypted draft
 * store (specs/ygg1 §10.2): there is no epoch key before the project is keyed, and the draft must
 * survive reloads. It lives under the `KEYED` query prefix, so locking drops it from memory.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { KEYED, keyWorker } from "../crypto/keys.ts";

/** What the draft store holds for a project. */
interface StoredDraft {
  readonly format: 1;
  /** The manifest as exact JSON text. */
  readonly manifest: string;
}

/** The stored manifest draft of `projectId`, or null when there is none. */
export const draftQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "draft"],
    queryFn: async (): Promise<string | null> => {
      const stored = await keyWorker().loadDraft(projectId);
      if (stored === null) return null;
      try {
        const draft = JSON.parse(stored) as StoredDraft;
        return draft.format === 1 && typeof draft.manifest === "string" ? draft.manifest : null;
      } catch {
        return null;
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Writes of each project's draft, in the order they were made. */
const writes = new Map<string, Promise<void>>();

/** Replaces the draft at once on the page, and in the draft store after earlier writes. */
export function saveDraft(queryClient: QueryClient, projectId: string, manifest: string) {
  queryClient.setQueryData(draftQuery(projectId).queryKey, manifest);
  const stored: StoredDraft = { format: 1, manifest };
  const write = (writes.get(projectId) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => keyWorker().saveDraft(projectId, JSON.stringify(stored)));
  writes.set(projectId, write);
  return write;
}

/** Forgets the draft: once its manifest is published. */
export async function deleteDraft(queryClient: QueryClient, projectId: string): Promise<void> {
  await writes.get(projectId)?.catch(() => undefined);
  await keyWorker().deleteDraft(projectId);
  queryClient.setQueryData(draftQuery(projectId).queryKey, null);
}
