/**
 * The worklist's status filters, on their own so the router reads them without loading the
 * worklist's data module (audit X-49).
 */
export const STATUS_FILTERS = ["todo", "draft", "done", "others", "nobody", "consensus"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];
