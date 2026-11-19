/** The People page's tabs, kept in the URL as `view` (the people table when absent). */
export const PEOPLE_VIEWS = ["people", "readers", "requests", "history"] as const;

export type PeopleView = (typeof PEOPLE_VIEWS)[number];

export function parsePeopleSearch(search: Record<string, unknown>): { view?: PeopleView } {
  const view = PEOPLE_VIEWS.find((v) => v === search.view);
  return view && view !== "people" ? { view } : {};
}
