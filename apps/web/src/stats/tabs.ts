/** The statistics' tabs, in their order; the first is the default. */
export const STATS_TABS = ["dataset", "labels", "agreement", "effort", "methods"] as const;
export type StatsTab = (typeof STATS_TABS)[number];

/** The Statistics route's search: the tab, when not the default one. */
export function parseStatsSearch(search: Record<string, unknown>): { tab?: StatsTab } {
  const tab = STATS_TABS.find((t) => t !== "dataset" && t === search.tab);
  return tab ? { tab } : {};
}
