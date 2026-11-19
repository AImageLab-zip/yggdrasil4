/**
 * Which lines of a draft differ from the published text, for the manifest panel's highlighting:
 * a longest-common-subsequence diff of the lines between the common start and end. Above
 * `LIMIT` cells of comparison the middle counts as changed as a whole (the panel stays fast on
 * manifests with long guidelines; the review step lists the changes item by item).
 */

const LIMIT = 4_000_000;

export interface LineDiff {
  /** For each line of the new text: true when the old text does not have it there. */
  readonly added: readonly boolean[];
  /** How many lines of the old text the new one no longer has. */
  readonly removed: number;
}

export function lineDiff(before: string, after: string): LineDiff {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const added: boolean[] = b.map(() => false);
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0 || n * m > LIMIT) {
    for (let j = start; j < endB; j++) added[j] = true;
    return { added, removed: n };
  }
  // lengths[i * (m + 1) + j]: the LCS of a[start + i..endA) and b[start + j..endB).
  const width = m + 1;
  const lengths = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lengths[i * width + j] =
        a[start + i] === b[start + j]
          ? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lengths[(i + 1) * width + j] ?? 0, lengths[i * width + j + 1] ?? 0);
    }
  }
  let i = 0;
  let j = 0;
  let removed = 0;
  while (i < n && j < m) {
    if (a[start + i] === b[start + j]) {
      i++;
      j++;
    } else if ((lengths[(i + 1) * width + j] ?? 0) >= (lengths[i * width + j + 1] ?? 0)) {
      removed++;
      i++;
    } else {
      added[start + j] = true;
      j++;
    }
  }
  removed += n - i;
  for (; j < m; j++) added[start + j] = true;
  return { added, removed };
}
