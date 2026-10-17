import { queryOptions, useQuery } from "@tanstack/react-query";
import { useIntl } from "react-intl";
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

/**
 * A page of the documentation on the instance's landing site (`YGG_SITE_URL`), in Italian when
 * the app is, or null when the instance has no site. `page` is the path under `docs/`.
 */
export function useDocsLink(page: string): string | null {
  const { data } = useQuery(instanceQuery);
  const { locale } = useIntl();
  if (!data?.siteUrl) return null;
  return `${data.siteUrl}${locale.startsWith("it") ? "/it" : ""}/docs/${page}`;
}
