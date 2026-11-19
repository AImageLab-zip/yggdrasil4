/** The Releases page's views: new releases and their list, the snapshots, the archive. */
export const RELEASE_VIEWS = ["releases", "snapshots", "archive"] as const;
export type ReleaseView = (typeof RELEASE_VIEWS)[number];

/** The Releases page's place in the URL: the view, and a snapshot a new release starts from. */
export interface ReleasesSearch {
  /** Absent for the default view, `releases`. */
  readonly view?: Exclude<ReleaseView, "releases">;
  readonly snapshot?: string;
}

/** The route's search parameters: anything else, or malformed, is dropped. */
export function parseReleasesSearch(search: Record<string, unknown>): ReleasesSearch {
  const view = RELEASE_VIEWS.find((v) => v !== "releases" && v === search.view);
  const snapshot =
    typeof search.snapshot === "string" && search.snapshot.length <= 64
      ? search.snapshot
      : undefined;
  return {
    ...(view && view !== "releases" && { view }),
    ...(snapshot && { snapshot }),
  };
}
