import { queryOptions } from "@tanstack/react-query";
import { api, unwrap } from "./client.ts";

/** Public facts about this instance (`GET /v1/instance`): whether it takes project requests. */
export const instanceQuery = queryOptions({
  queryKey: ["instance"],
  queryFn: async () => unwrap(await api.GET("/v1/instance")),
  staleTime: Number.POSITIVE_INFINITY,
});
