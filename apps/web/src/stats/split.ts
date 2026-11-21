/**
 * A leakage-safe split of the dataset for deep learning: whole patients go to training,
 * validation or test, so no patient's studies, series or images are on both sides, and each site
 * is split in the same shares (stratified by site). The split follows from the seed alone, so the
 * same seed gives the same split on any device. Nothing is stored or sent: the page shows the
 * counts, and the member may save the assignment as a CSV file on their device.
 */

import { formulaLike } from "@yggdrasil/upload/mapping";

export type Split = "train" | "validation" | "test";

export const SPLITS: readonly Split[] = ["train", "validation", "test"];

/** A number in [0, 1) from `text` (FNV-1a, 32 bits): stable across devices. */
export function unitHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0x1_0000_0000;
}

/**
 * How many of `n` each share gets: the shares' proportions of `n`, rounded by largest remainder
 * so that they sum to `n`.
 */
export function apportion(n: number, shares: readonly number[]): number[] {
  const total = shares.reduce((sum, share) => sum + Math.max(0, share), 0);
  if (total === 0 || n === 0) return shares.map(() => 0);
  const exact = shares.map((share) => (Math.max(0, share) / total) * n);
  const counts = exact.map(Math.floor);
  let left = n - counts.reduce((sum, count) => sum + count, 0);
  const order = exact
    .map((value, i) => [value - Math.floor(value), i] as const)
    .sort((x, y) => y[0] - x[0] || x[1] - y[1]);
  for (const [, i] of order) {
    if (left === 0) break;
    counts[i] = (counts[i] ?? 0) + 1;
    left -= 1;
  }
  return counts;
}

/**
 * Each patient's split: within each site, patients in the order of their seeded hash, the
 * first share to training, the next to validation, the rest to test.
 */
export function splitPatients(
  patients: readonly { readonly id: string; readonly site: string }[],
  shares: readonly [number, number, number],
  seed: string,
): Map<string, Split> {
  const bySite = new Map<string, string[]>();
  for (const { id, site } of patients) {
    const list = bySite.get(site);
    if (list) list.push(id);
    else bySite.set(site, [id]);
  }
  const out = new Map<string, Split>();
  for (const ids of bySite.values()) {
    const ordered = ids
      .map((id) => [unitHash(`${seed}\u0000${id}`), id] as const)
      .sort((x, y) => x[0] - y[0] || (x[1] < y[1] ? -1 : 1));
    const counts = apportion(ordered.length, shares);
    let index = 0;
    SPLITS.forEach((split, s) => {
      for (let k = 0; k < (counts[s] ?? 0); k += 1) {
        const entry = ordered[index];
        if (entry) out.set(entry[1], split);
        index += 1;
      }
    });
  }
  return out;
}

/**
 * A CSV field, quoted when it holds a comma, a quote or a line break. A formula-like value (or one
 * already starting with the apostrophe) gets an apostrophe in front, so a spreadsheet opens it as
 * text, as the mapping file and the export's tables do.
 */
export function csvField(value: string): string {
  const text = formulaLike(value) || value.startsWith("'") ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
