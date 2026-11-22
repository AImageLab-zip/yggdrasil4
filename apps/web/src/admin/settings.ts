/**
 * This superadmin's console settings and unread requests, apart from the console's data so that
 * the navigation rail polls them without loading the console.
 */
import { queryOptions } from "@tanstack/react-query";
import { api, unwrap } from "../api/client.ts";

/** Whether this superadmin gets request notices, and their unread requests; polled for the nav. */
export const consoleSettingsQuery = queryOptions({
  queryKey: ["admin", "me"],
  queryFn: async () => unwrap(await api.GET("/v1/admin/me")),
  refetchInterval: 60_000,
});
