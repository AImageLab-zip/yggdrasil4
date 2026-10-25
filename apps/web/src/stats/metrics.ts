/**
 * Inter-reader agreement measures, computed in the browser on decrypted answers. Each
 * returns null when the measure is undefined for its data (too few items, or no variation to
 * agree beyond chance on), never a misleading number.
 *
 * References:
 * - Cohen's kappa: Cohen, Educ. Psychol. Meas. 20 (1960).
 * - Fleiss' kappa: Fleiss, Psychol. Bull. 76 (1971); items with differing reader counts use each
 *   item's own count in its agreement (with equal counts this is Fleiss' formula).
 * - Krippendorff's alpha: Krippendorff, "Computing Krippendorff's alpha-reliability" (2011),
 *   with missing values; nominal, ordinal and interval differences.
 * - ICC: Shrout and Fleiss, Psychol. Bull. 86 (1979), ICC(1,1), ICC(2,1) and ICC(3,1); the
 *   one-way ICC(1,1) of items with differing reader counts uses the average group size k0.
 * - Dice and IoU (Jaccard) of two sets of pixels or voxels.
 */

/** A value a reader gave: a category ID, or a number on an interval scale. */
export type Rating = string | number;

/**
 * Cohen's kappa of two readers' categories on the same items (`a[i]` and `b[i]` rate item i).
 * Null for fewer than two items, or when chance agreement is total (both gave one category only).
 */
export function cohenKappa(a: readonly Rating[], b: readonly Rating[]): number | null {
  if (a.length !== b.length) throw new RangeError("The readers rate different item counts");
  const n = a.length;
  if (n < 2) return null;
  const left = new Map<Rating, number>();
  const right = new Map<Rating, number>();
  let agreed = 0;
  for (let i = 0; i < n; i += 1) {
    const x = a[i] as Rating;
    const y = b[i] as Rating;
    if (x === y) agreed += 1;
    left.set(x, (left.get(x) ?? 0) + 1);
    right.set(y, (right.get(y) ?? 0) + 1);
  }
  const observed = agreed / n;
  let chance = 0;
  for (const [category, count] of left) chance += (count / n) * ((right.get(category) ?? 0) / n);
  if (chance >= 1) return null;
  return (observed - chance) / (1 - chance);
}

/**
 * Fleiss' kappa of items each rated by at least two readers (`items[i]`: the categories item i
 * was given, one per reader). Items rated fewer than twice are left out. Null for fewer than two
 * items or a single category throughout.
 */
export function fleissKappa(items: readonly (readonly Rating[])[]): number | null {
  const rated = items.filter((ratings) => ratings.length >= 2);
  if (rated.length < 2) return null;
  const totals = new Map<Rating, number>();
  let ratings = 0;
  let agreement = 0;
  for (const item of rated) {
    const counts = new Map<Rating, number>();
    for (const rating of item) counts.set(rating, (counts.get(rating) ?? 0) + 1);
    const n = item.length;
    let pairs = 0;
    for (const [category, count] of counts) {
      pairs += count * (count - 1);
      totals.set(category, (totals.get(category) ?? 0) + count);
    }
    agreement += pairs / (n * (n - 1));
    ratings += n;
  }
  const observed = agreement / rated.length;
  let chance = 0;
  for (const count of totals.values()) chance += (count / ratings) ** 2;
  if (chance >= 1) return null;
  return (observed - chance) / (1 - chance);
}

export type AlphaLevel = "nominal" | "ordinal" | "interval";

/**
 * Krippendorff's alpha of `units` (each: the values the readers gave it; missing readings are
 * simply absent). Units with fewer than two values are not pairable and left out. `order` ranks
 * the categories of an ordinal scale (values not in it are left out). Null with fewer than two
 * pairable values or no expected disagreement.
 */
export function krippendorffAlpha(
  units: readonly (readonly Rating[])[],
  level: AlphaLevel,
  order?: readonly string[],
): number | null {
  const pairable = units
    .map((values) =>
      level === "ordinal" && order ? values.filter((v) => order.includes(String(v))) : values,
    )
    .filter((values) => values.length >= 2);
  const n = pairable.reduce((sum, values) => sum + values.length, 0);
  if (n < 2) return null;
  if (level === "interval")
    return intervalAlpha(
      pairable.map((values) => values.map(Number)),
      n,
    );

  // Coincidences o[c][k] and marginals n[c] over the values present.
  const categories =
    level === "ordinal" && order ? [...order] : [...new Set(pairable.flat().map(String))].sort();
  const index = new Map(categories.map((category, i) => [category, i]));
  const size = categories.length;
  const coincidence = new Float64Array(size * size);
  for (const values of pairable) {
    const m = values.length;
    const counts = new Float64Array(size);
    for (const value of values) {
      const at = index.get(String(value)) as number;
      counts[at] = (counts[at] ?? 0) + 1;
    }
    for (let c = 0; c < size; c += 1) {
      const nc = counts[c] as number;
      if (nc === 0) continue;
      for (let k = 0; k < size; k += 1) {
        const nk = counts[k] as number;
        const pairs = c === k ? nc * (nc - 1) : nc * nk;
        if (pairs > 0)
          coincidence[c * size + k] = (coincidence[c * size + k] ?? 0) + pairs / (m - 1);
      }
    }
  }
  const marginal = new Float64Array(size);
  for (let c = 0; c < size; c += 1) {
    let total = 0;
    for (let k = 0; k < size; k += 1) total += coincidence[c * size + k] as number;
    marginal[c] = total;
  }
  const delta = (c: number, k: number): number => {
    if (c === k) return 0;
    if (level === "nominal") return 1;
    // Ordinal: the marginals between the two ranks, halving the ends.
    const [low, high] = c < k ? [c, k] : [k, c];
    let sum = 0;
    for (let g = low; g <= high; g += 1) sum += marginal[g] as number;
    sum -= ((marginal[low] as number) + (marginal[high] as number)) / 2;
    return sum * sum;
  };
  let observed = 0;
  let expected = 0;
  for (let c = 0; c < size; c += 1) {
    for (let k = 0; k < size; k += 1) {
      if (c === k) continue;
      const d = delta(c, k);
      observed += (coincidence[c * size + k] as number) * d;
      expected += (marginal[c] as number) * (marginal[k] as number) * d;
    }
  }
  if (expected === 0) return null;
  return 1 - ((n - 1) * observed) / expected;
}

/** Interval alpha in closed form: squared differences within units against all pairs. */
function intervalAlpha(units: readonly (readonly number[])[], n: number): number | null {
  let within = 0;
  let sum = 0;
  let squares = 0;
  for (const values of units) {
    const m = values.length;
    let unitSum = 0;
    let unitSquares = 0;
    for (const value of values) {
      unitSum += value;
      unitSquares += value * value;
    }
    // Σ_{i≠j} (v_i − v_j)² = 2 (m Σv² − (Σv)²).
    within += (2 * (m * unitSquares - unitSum * unitSum)) / (m - 1);
    sum += unitSum;
    squares += unitSquares;
  }
  const observed = within / n;
  const expected = (2 * (n * squares - sum * sum)) / (n * (n - 1));
  if (expected <= 0) return null;
  return 1 - observed / expected;
}

export interface Icc {
  /** One-way random effects, single rater: ICC(1,1). */
  readonly icc1: number;
  /** Two-way random effects, absolute agreement, single rater: ICC(2,1). */
  readonly icc2: number;
  /** Two-way mixed effects, consistency, single rater: ICC(3,1). */
  readonly icc3: number;
}

/**
 * The intraclass correlations of a complete table: `rows[i][j]` is reader j's number for item i,
 * every item rated by the same k ≥ 2 readers. Null for fewer than two items or no variance.
 */
export function icc(rows: readonly (readonly number[])[]): Icc | null {
  const n = rows.length;
  const k = rows[0]?.length ?? 0;
  if (n < 2 || k < 2) return null;
  if (rows.some((row) => row.length !== k)) throw new RangeError("The table is not complete");
  let grand = 0;
  for (const row of rows) for (const value of row) grand += value;
  grand /= n * k;
  let ssRows = 0;
  let ssTotal = 0;
  const columns = new Float64Array(k);
  for (const row of rows) {
    let rowSum = 0;
    row.forEach((value, j) => {
      rowSum += value;
      columns[j] = (columns[j] ?? 0) + value;
      ssTotal += (value - grand) ** 2;
    });
    ssRows += k * (rowSum / k - grand) ** 2;
  }
  let ssColumns = 0;
  for (const total of columns) ssColumns += n * (total / n - grand) ** 2;
  const msRows = ssRows / (n - 1);
  const msColumns = ssColumns / (k - 1);
  const msError = (ssTotal - ssRows - ssColumns) / ((n - 1) * (k - 1));
  const msWithin = (ssTotal - ssRows) / (n * (k - 1));
  const den1 = msRows + (k - 1) * msWithin;
  const den2 = msRows + (k - 1) * msError + (k * (msColumns - msError)) / n;
  const den3 = msRows + (k - 1) * msError;
  if (den1 === 0 || den2 === 0 || den3 === 0) return null;
  return {
    icc1: (msRows - msWithin) / den1,
    icc2: (msRows - msError) / den2,
    icc3: (msRows - msError) / den3,
  };
}

/**
 * The one-way ICC(1,1) of items rated by differing numbers of readers (each item: its values;
 * items rated fewer than twice are left out), with the average group size k0. Equals `icc().icc1`
 * on a complete table. Null for fewer than two items or no variance.
 */
export function iccOneWay(items: readonly (readonly number[])[]): number | null {
  const groups = items.filter((values) => values.length >= 2);
  const a = groups.length;
  if (a < 2) return null;
  let total = 0;
  let count = 0;
  let sizes = 0;
  for (const values of groups) {
    for (const value of values) total += value;
    count += values.length;
    sizes += values.length ** 2;
  }
  const grand = total / count;
  let between = 0;
  let within = 0;
  for (const values of groups) {
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    between += values.length * (mean - grand) ** 2;
    for (const value of values) within += (value - mean) ** 2;
  }
  const msBetween = between / (a - 1);
  const msWithin = within / (count - a);
  const k0 = (count - sizes / count) / (a - 1);
  const den = msBetween + (k0 - 1) * msWithin;
  if (den === 0 || !Number.isFinite(den)) return null;
  return (msBetween - msWithin) / den;
}

/** An overlap: the sizes of two regions and of their intersection (pixels, voxels or areas). */
export interface Overlap {
  readonly a: number;
  readonly b: number;
  readonly both: number;
}

/** Dice coefficient 2|A∩B| / (|A| + |B|); null when both are empty. */
export function dice({ a, b, both }: Overlap): number | null {
  return a + b === 0 ? null : (2 * both) / (a + b);
}

/** IoU (Jaccard) |A∩B| / |A∪B|; null when both are empty. */
export function iou({ a, b, both }: Overlap): number | null {
  const union = a + b - both;
  return union === 0 ? null : both / union;
}

/** The mean of the defined values; null when none is. */
export function meanOf(values: readonly (number | null)[]): number | null {
  const defined = values.filter((value): value is number => value !== null);
  return defined.length === 0 ? null : defined.reduce((s, v) => s + v, 0) / defined.length;
}

/**
 * For each label value 1…`labels`, the voxels of it in `a`, in `b` and in both. Labels neither
 * mask holds come back as zeros.
 */
export function labelOverlaps(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  labels: number,
): Overlap[] {
  if (a.length !== b.length) throw new RangeError("Masks differ in size");
  const inA = new Float64Array(labels + 1);
  const inB = new Float64Array(labels + 1);
  const both = new Float64Array(labels + 1);
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] as number;
    const y = b[i] as number;
    if (x !== 0 && x <= labels) inA[x] = (inA[x] ?? 0) + 1;
    if (y !== 0 && y <= labels) inB[y] = (inB[y] ?? 0) + 1;
    if (x !== 0 && x === y && x <= labels) both[x] = (both[x] ?? 0) + 1;
  }
  return Array.from({ length: labels }, (_, i) => ({
    a: inA[i + 1] as number,
    b: inB[i + 1] as number,
    both: both[i + 1] as number,
  }));
}

/** For each label value 1…`labels`, the voxels of it in `mask`. */
export function labelCounts(mask: ArrayLike<number>, labels: number): number[] {
  const counts = new Float64Array(labels + 1);
  for (let i = 0; i < mask.length; i += 1) {
    const x = mask[i] as number;
    if (x !== 0 && x <= labels) counts[x] = (counts[x] ?? 0) + 1;
  }
  return Array.from(counts.subarray(1));
}
