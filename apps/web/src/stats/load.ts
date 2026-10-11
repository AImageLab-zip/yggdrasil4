/**
 * Every annotation of the project the caller may see, opened page by page in the crypto worker
 * with progress, for the statistics page. They live in page memory (the query cache, cleared on
 * Lock like every keyed query), never anywhere else.
 */
import { queryOptions } from "@tanstack/react-query";
import { type OpenedAnnotation, openAnnotations } from "../annotate/api.ts";
import { api, type Schemas, unwrap } from "../api/client.ts";
import { KEYED } from "../crypto/keys.ts";
import { projectKeysQuery } from "../projects/data.ts";

const PAGE = 500;

/** Called after each page with the annotations opened so far. */
export type LoadProgress = (opened: number) => void;

const listeners = new Map<string, Set<LoadProgress>>();

/** Hears of a project's annotation loading while it runs. Returns the unsubscribe function. */
export function onLoadProgress(projectId: string, listener: LoadProgress): () => void {
  let set = listeners.get(projectId);
  if (!set) {
    set = new Set();
    listeners.set(projectId, set);
  }
  set.add(listener);
  return () => set.delete(listener);
}

export async function loadAnnotations(projectId: string): Promise<OpenedAnnotation[]> {
  const opened: OpenedAnnotation[] = [];
  let cursor: string | null = null;
  do {
    const page: Schemas["AnnotationPage"] = unwrap(
      await api.GET("/v1/projects/{project_id}/annotations", {
        params: {
          path: { project_id: projectId },
          query: { limit: PAGE, ...(cursor && { cursor }) },
        },
      }),
    );
    opened.push(...(await openAnnotations(projectId, page.items)));
    for (const listener of listeners.get(projectId) ?? []) listener(opened.length);
    cursor = page.next;
  } while (cursor);
  return opened;
}

/** The project's annotations, opened (the statistics page's). */
export const projectAnnotationsQuery = (projectId: string) =>
  queryOptions({
    queryKey: [...KEYED, projectId, "annotations", "all"],
    queryFn: async ({ client }): Promise<OpenedAnnotation[]> => {
      await client.ensureQueryData(projectKeysQuery(projectId));
      return loadAnnotations(projectId);
    },
    staleTime: 60_000,
  });
