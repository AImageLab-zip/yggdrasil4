import { queryOptions, useQuery } from "@tanstack/react-query";
import { api, unwrap } from "./client.ts";

/**
 * Public facts about this instance (`GET /v1/instance`): whether it takes project requests, its
 * legal texts and the institution that runs it.
 */
export const instanceQuery = queryOptions({
  queryKey: ["instance"],
  queryFn: async () => unwrap(await api.GET("/v1/instance")),
  staleTime: Number.POSITIVE_INFINITY,
});

/**
 * The institution that runs this installation (`YGG_INSTITUTION_NAME`, WP-79), or null when it
 * names none: then the app names no institution, never AImageLab (the software's developer).
 */
export function useInstitution(): string | null {
  const { data } = useQuery(instanceQuery);
  return data?.institutionName ?? null;
}
