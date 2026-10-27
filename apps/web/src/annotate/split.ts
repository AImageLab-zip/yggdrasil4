/**
 * Item split previews (manifest `split`, spec §6): what share of the items each annotator of a
 * split task reads, and which agreement statistics the design allows. The server computes the
 * split itself (`/projects/{id}/splits`); this is the wizard's expectation of it.
 */
import type { Task } from "@yggdrasil/specs";

export type Split = NonNullable<Task["split"]>;
export type SplitDesign = Split["design"];

export const SPLIT_DESIGNS: readonly SplitDesign[] = ["everyone", "balanced", "overlap", "site"];

/** An annotator of the task's pool, with their site scope (null: every site). */
export interface PoolMember {
  readonly userId: string;
  readonly siteId: string | null;
}

/** Agreement statistics (architecture §20) a design gives data for. */
export type SplitStatistic =
  | "cohen"
  | "fleiss"
  | "krippendorff"
  | "icc-two-way"
  | "icc-one-way"
  | "pairwise";

export interface SplitPreview {
  /** Per annotator: the share (0 to 1) of the items they read; for `site`, of their site's. */
  readonly shares: ReadonlyMap<string, number>;
  /**
   * Per annotator, with the split's `correctors`: the share of the items they correct (empty
   * without assigned correctors).
   */
  readonly correctorShares: ReadonlyMap<string, number>;
  /** The share of the items read by two readers or more. */
  readonly multiRead: number;
  /** The statistics the design allows, once the readers submitted. */
  readonly statistics: readonly SplitStatistic[];
}

/** How many readers an item takes among ``available`` annotators. */
function readersPerItem(split: Split, readers: number, available: number): number {
  switch (split.design) {
    case "everyone":
      return available;
    case "overlap":
      return Math.min(2, available);
    default:
      return Math.min(readers, available);
  }
}

/** The groups of annotators that share items: every annotator, or per site for `site`. */
function groups(split: Split, pool: readonly PoolMember[]): PoolMember[][] {
  if (split.design !== "site") return [[...pool]];
  const bySite = new Map<string | null, PoolMember[]>();
  for (const member of pool) {
    const group = bySite.get(member.siteId) ?? [];
    group.push(member);
    bySite.set(member.siteId, group);
  }
  return [...bySite.values()];
}

export function splitPreview(
  split: Split,
  readers: number,
  pool: readonly PoolMember[],
): SplitPreview {
  const shares = new Map<string, number>();
  const correctorShares = new Map<string, number>();
  const correctors = split.design === "everyone" ? 0 : (split.correctors ?? 0);
  let multiRead = 0;
  let mostReaders = 0;
  let allRead = pool.length > 0;
  for (const group of groups(split, pool)) {
    const size = group.length;
    const most = readersPerItem(split, readers, size);
    mostReaders = Math.max(mostReaders, most);
    if (most < size) allRead = false;
    let perItem = most;
    if (split.design === "overlap") {
      const doubled = most >= 2 ? (split.overlap ?? 0) / 100 : 0;
      perItem = 1 + doubled;
      multiRead = Math.max(multiRead, doubled);
      if (doubled < 1) allRead = false;
    } else if (most >= 2) {
      multiRead = 1;
    }
    for (const member of group) shares.set(member.userId, size > 0 ? perItem / size : 0);
    if (correctors > 0 && size > 0) {
      // Correctors come from the annotators who do not read the item.
      const doubled = split.design === "overlap" && most >= 2 ? (split.overlap ?? 0) / 100 : 0;
      const perItemCorrectors =
        split.design === "overlap"
          ? doubled * Math.min(correctors, size - most) +
            (1 - doubled) * Math.min(correctors, size - Math.min(1, most))
          : Math.min(correctors, size - most);
      for (const member of group) correctorShares.set(member.userId, perItemCorrectors / size);
    }
  }
  const statistics: SplitStatistic[] = [];
  if (mostReaders >= 2) {
    // Every annotator on every item: the same raters throughout, a two-way design.
    statistics.push("cohen", "fleiss", "krippendorff", allRead ? "icc-two-way" : "icc-one-way");
    statistics.push("pairwise");
  }
  return { shares, correctorShares, multiRead, statistics };
}
