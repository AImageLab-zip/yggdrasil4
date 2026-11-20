/** The Processors page's views: the pipeline graph, the jobs list, the registrations. */
export const PROCESSOR_VIEWS = ["pipeline", "jobs", "connections"] as const;
export type ProcessorView = (typeof PROCESSOR_VIEWS)[number];

/**
 * The Processors page's place, kept in the URL so it can be reloaded or linked: the view, the
 * pipeline's selected node, and the jobs list's filters.
 */
export interface JobsSearch {
  readonly view?: ProcessorView;
  /** The pipeline's selected node (`pipeline.ts`'s node IDs). */
  readonly node?: string;
  readonly status?: string;
  readonly processor?: string;
  readonly from?: string;
  readonly to?: string;
  /** The job whose details are open in the jobs list. */
  readonly job?: string;
}

const text = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 64 ? value : undefined;
const day = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;

/** The route's search parameters: anything else, or malformed, is dropped. */
export function parseJobsSearch(search: Record<string, unknown>): JobsSearch {
  const view = PROCESSOR_VIEWS.find((v) => v === search.view);
  const node =
    typeof search.node === "string" && search.node.length > 0 && search.node.length <= 160
      ? search.node
      : undefined;
  const status = text(search.status);
  const processor = text(search.processor);
  const from = day(search.from);
  const to = day(search.to);
  const job = text(search.job);
  return {
    ...(view && { view }),
    ...(node && { node }),
    ...(status && { status }),
    ...(processor && { processor }),
    ...(from && { from }),
    ...(to && { to }),
    ...(job && { job }),
  };
}
