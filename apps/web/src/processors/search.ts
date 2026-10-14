/** The jobs list's filters, kept in the URL so a filtered list can be reloaded or linked (WP-107). */
export interface JobsSearch {
  readonly status?: string;
  readonly processor?: string;
  readonly from?: string;
  readonly to?: string;
}

const text = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 64 ? value : undefined;
const day = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;

/** The route's search parameters: anything else, or malformed, is dropped. */
export function parseJobsSearch(search: Record<string, unknown>): JobsSearch {
  const status = text(search.status);
  const processor = text(search.processor);
  const from = day(search.from);
  const to = day(search.to);
  return {
    ...(status && { status }),
    ...(processor && { processor }),
    ...(from && { from }),
    ...(to && { to }),
  };
}
