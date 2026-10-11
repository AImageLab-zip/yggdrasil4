/**
 * Consensus rules (spec §6, WP-81): how several readers' annotations of one task and target
 * combine into a derived answer. The readers' annotations are kept; a consensus is stored as an
 * annotation of its own that names them. Everything here runs in the browser on decrypted data:
 * the server never sees answers.
 *
 * - `majority-vote`: the value most readers gave; a tie gives no answer.
 * - `median` and `mean`: of numbers (the median of an even count is the mean of the middle two).
 * - `staple`: masks, by STAPLE (Warfield, Zou and Wells, IEEE TMI 2004), one label at a time.
 * - `adjudicator`: a reviewer picks one annotation; nothing to compute.
 */
import type { ConsensusRule } from "@yggdrasil/specs";

export type { ConsensusRule } from "@yggdrasil/specs";

/** Every rule, in the order a picker lists them. */
export const CONSENSUS_RULES: readonly ConsensusRule[] = [
  "majority-vote",
  "median",
  "mean",
  "staple",
  "adjudicator",
];

/** Whether `rule` names a consensus rule (a type's `aggregation` may be `none`). */
export function isConsensusRule(rule: string | undefined): rule is ConsensusRule {
  return CONSENSUS_RULES.includes(rule as ConsensusRule);
}

/**
 * The value most of `values` share, compared by `key` (JSON text by default); undefined for no
 * values or a tie between the most frequent ones.
 */
export function majorityVote<T>(
  values: readonly T[],
  key: (value: T) => string = (value) => JSON.stringify(value),
): T | undefined {
  const counts = new Map<string, { value: T; count: number }>();
  for (const value of values) {
    const k = key(value);
    const found = counts.get(k);
    if (found) found.count += 1;
    else counts.set(k, { value, count: 1 });
  }
  let best: { value: T; count: number } | undefined;
  let tied = false;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) {
      best = entry;
      tied = false;
    } else if (entry.count === best.count) {
      tied = true;
    }
  }
  return best && !tied ? best.value : undefined;
}

/** The items each chosen by more than half of `sets` (a multiple choice's options), in first-seen order. */
export function majoritySubset<T>(sets: readonly (readonly T[])[]): T[] {
  const counts = new Map<T, number>();
  for (const set of sets) {
    for (const item of new Set(set)) counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return [...counts].filter(([, count]) => count * 2 > sets.length).map(([item]) => item);
}

/** The median of `values`; undefined for none. */
export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

/** The arithmetic mean of `values`; undefined for none. */
export function mean(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** A label value of a mask (0 is background). */
type Mask = ArrayLike<number>;

function checkMasks(masks: readonly Mask[]): number {
  const first = masks[0];
  if (!first) throw new RangeError("No masks to combine");
  for (const mask of masks) {
    if (mask.length !== first.length) throw new RangeError("Masks differ in size");
  }
  return first.length;
}

/**
 * Voxel-wise majority vote of label masks: each voxel takes the label (including background, 0)
 * most masks give it; a tie gives background.
 */
export function majorityMask(masks: readonly Mask[]): Uint16Array {
  const length = checkMasks(masks);
  const out = new Uint16Array(length);
  const counts = new Map<number, number>();
  for (let i = 0; i < length; i += 1) {
    counts.clear();
    for (const mask of masks) {
      const value = mask[i] as number;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    let best = 0;
    let bestCount = -1;
    let tied = false;
    for (const [value, count] of counts) {
      if (count > bestCount) {
        best = value;
        bestCount = count;
        tied = false;
      } else if (count === bestCount) {
        tied = true;
      }
    }
    out[i] = tied ? 0 : best;
  }
  return out;
}

export interface StapleResult {
  /** Each voxel's probability of being in the true segmentation. */
  readonly probability: Float32Array;
  /** Each rater's estimated sensitivity (true positive rate). */
  readonly sensitivity: readonly number[];
  /** Each rater's estimated specificity (true negative rate). */
  readonly specificity: readonly number[];
  readonly iterations: number;
}

export interface StapleOptions {
  /** Stops once no sensitivity or specificity moves by more than this. */
  readonly tolerance?: number;
  readonly maxIterations?: number;
  /** The prior probability of foreground; the raters' mean foreground fraction by default. */
  readonly prior?: number;
}

/**
 * STAPLE of binary decisions (`raters[j][i]` true when rater j puts voxel i in the structure):
 * expectation-maximization of each rater's sensitivity and specificity and of the voxels' true
 * segmentation, from initial sensitivities and specificities of 0.99. Only voxels some rater
 * marked and some did not carry information; the others are settled in closed form.
 */
export function staple(
  raters: readonly ArrayLike<boolean | number>[],
  options: StapleOptions = {},
): StapleResult {
  const length = checkMasks(raters as readonly Mask[]);
  const n = raters.length;
  const tolerance = options.tolerance ?? 1e-6;
  const maxIterations = options.maxIterations ?? 100;
  let marked = 0;
  for (const rater of raters) {
    for (let i = 0; i < length; i += 1) if (rater[i]) marked += 1;
  }
  const prior = options.prior ?? Math.min(Math.max(marked / (n * length || 1), 1e-6), 1 - 1e-6);
  const p = new Array<number>(n).fill(0.99);
  const q = new Array<number>(n).fill(0.99);
  const w = new Float32Array(length);
  let iterations = 0;
  for (; iterations < maxIterations; iterations += 1) {
    // E-step: the probability each voxel is foreground, given the raters' decisions.
    for (let i = 0; i < length; i += 1) {
      let a = prior;
      let b = 1 - prior;
      for (let j = 0; j < n; j += 1) {
        if ((raters[j] as ArrayLike<boolean | number>)[i]) {
          a *= p[j] as number;
          b *= 1 - (q[j] as number);
        } else {
          a *= 1 - (p[j] as number);
          b *= q[j] as number;
        }
      }
      w[i] = a + b > 0 ? a / (a + b) : 0;
    }
    // M-step: each rater's sensitivity and specificity, given the voxels' probabilities.
    let moved = 0;
    let foreground = 0;
    for (let i = 0; i < length; i += 1) foreground += w[i] as number;
    const background = length - foreground;
    for (let j = 0; j < n; j += 1) {
      const rater = raters[j] as ArrayLike<boolean | number>;
      let tp = 0;
      let tn = 0;
      for (let i = 0; i < length; i += 1) {
        if (rater[i]) tp += w[i] as number;
        else tn += 1 - (w[i] as number);
      }
      const sensitivity = foreground > 0 ? tp / foreground : (p[j] as number);
      const specificity = background > 0 ? tn / background : (q[j] as number);
      moved = Math.max(
        moved,
        Math.abs(sensitivity - (p[j] as number)),
        Math.abs(specificity - (q[j] as number)),
      );
      p[j] = sensitivity;
      q[j] = specificity;
    }
    if (moved <= tolerance) {
      iterations += 1;
      break;
    }
  }
  return { probability: w, sensitivity: p, specificity: q, iterations };
}

/**
 * STAPLE of label masks, one label at a time: each voxel takes the label whose STAPLE
 * probability is highest, if that probability is at least one half, else background (0).
 * `labels` are the label values to combine (every non-zero value the masks hold by default).
 */
export function stapleMask(
  masks: readonly Mask[],
  labels?: readonly number[],
  options?: StapleOptions,
): Uint16Array {
  const length = checkMasks(masks);
  let values = labels;
  if (!values) {
    const seen = new Set<number>();
    for (const mask of masks) for (let i = 0; i < length; i += 1) seen.add(mask[i] as number);
    seen.delete(0);
    values = [...seen].sort((a, b) => a - b);
  }
  const out = new Uint16Array(length);
  const best = new Float32Array(length);
  for (const value of values) {
    const raters = masks.map((mask) => {
      const binary = new Uint8Array(length);
      for (let i = 0; i < length; i += 1) binary[i] = mask[i] === value ? 1 : 0;
      return binary;
    });
    const { probability } = staple(raters, options);
    for (let i = 0; i < length; i += 1) {
      const pi = probability[i] as number;
      if (pi >= 0.5 && pi > (best[i] as number)) {
        best[i] = pi;
        out[i] = value;
      }
    }
  }
  return out;
}
