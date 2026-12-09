/**
 * The order the workspace shows a study's series in: by their modality entry's `sequences`, as the
 * manifest lists them (T1, T1c, T2, FLAIR), then the series of no listed sequence in the order
 * they came (the index's).
 */
import type { ManifestModality } from "@yggdrasil/specs";
import type { SeriesEntry } from "../data/projectIndex.ts";

/**
 * `series` with each entry's series in that entry's sequence order, stable otherwise; series of
 * different entries keep the places they had (only an entry's own series trade places).
 */
export function inSequenceOrder<T extends Pick<SeriesEntry, "modality" | "meta">>(
  series: readonly T[],
  entries: ReadonlyMap<string, ManifestModality>,
): T[] {
  const rank = (item: T) => {
    const sequences = entries.get(item.modality)?.sequences ?? [];
    const at = sequences.findIndex(({ id }) => id === item.meta.sequence);
    return at === -1 ? sequences.length : at;
  };
  const byEntry = new Map<string, T[]>();
  for (const item of series)
    byEntry.set(item.modality, [...(byEntry.get(item.modality) ?? []), item]);
  for (const [modality, list] of byEntry) {
    byEntry.set(
      modality,
      list
        .map((item, index) => ({ item, index, rank: rank(item) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(({ item }) => item),
    );
  }
  const taken = new Map<string, number>();
  return series.map((item) => {
    const at = taken.get(item.modality) ?? 0;
    taken.set(item.modality, at + 1);
    return byEntry.get(item.modality)?.[at] ?? item;
  });
}
