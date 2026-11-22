/**
 * The statistics page's figures, computed from plain data the page prepared
 * (`input.ts`): the dataset's counts, each task's progress, the agreement between readers and
 * each reader's figures, under the page's filters. Pure and synchronous apart from progress
 * reports, so it runs in the statistics worker (`stats.worker.ts`) and in unit tests alike.
 * Nothing it computes leaves the browser.
 */
import {
  type ExtentKind,
  type ExtentPart,
  type LabelDistance,
  type LabelOverlap,
  majoritySubset,
  majorityVote,
  mean,
  median,
} from "@yggdrasil/plugin-api";
import type { ConsensusRule, Selector } from "@yggdrasil/specs";
import type { CorrectionTask } from "./corrections.ts";
import type { HumanAiTask } from "./humanAi.ts";
import {
  cohenKappa,
  dice,
  fleissKappa,
  icc,
  iccOneWay,
  iou,
  krippendorffAlpha,
  meanOf,
  type Overlap,
  type Rating,
} from "./metrics.ts";
import { shapeOverlap } from "./shapes.ts";

/**
 * How a task's answers are compared: on a scale (`nominal`, `ordinal`, `interval`, `set`), by
 * the host's overlap of shapes (`shape`) or masks (`mask`), by overlap or distance the type
 * computes from bodies or the host from points (`overlap`, `distance`), or not at all.
 */
export type TaskKind =
  | "nominal"
  | "ordinal"
  | "interval"
  | "set"
  | "shape"
  | "mask"
  | "overlap"
  | "distance"
  | "none";

export interface StatsTask {
  readonly id: string;
  readonly level: "patient" | "study" | "series" | "asset" | "region";
  readonly modality?: string;
  readonly readers: number;
  readonly kind: TaskKind;
  /** Category IDs in order (choices, levels, labels); empty for numbers. */
  readonly categories: readonly string[];
  /** The rule a consensus follows when none was recorded (answers only). */
  readonly rule: ConsensusRule;
  /** What its type's extent measures, if it declares one. */
  readonly extent?: ExtentKind;
  /** Whether the task has a correction stage (manifest `correction`). */
  readonly correction?: boolean;
}

/** One reader's annotation (or a consensus), as the statistics need it. */
export interface StatsOpinion {
  readonly id: string;
  readonly task: string;
  readonly target: string;
  /** A user ID, or `processor:` and the processor's manifest ID; empty for a consensus. */
  readonly reader: string;
  readonly consensus: boolean;
  /** Whether a member submitted it or it was accepted (what progress counts). */
  readonly done: boolean;
  readonly site: string;
  readonly series: string | null;
  /** When its current revision was written (ms since the epoch). */
  readonly date: number;
  /** The answer: a category, a number or categories. */
  readonly value?: string | number | readonly string[];
  /** A shape: its label and selector. */
  readonly shape?: { readonly label: string; readonly selector: Selector };
  /** The labels it holds (masks, shapes, types compared from their bodies). */
  readonly labels?: readonly string[];
  /**
   * Its extent, per label where its type has labels (masks: from the voxel counts their bodies
   * hold, else read on request).
   */
  readonly extent?: readonly ExtentPart[];
  /** A mask of a video frame: the frame (from 0). */
  readonly frame?: number;
}

export interface DatasetRows {
  readonly patients: readonly { readonly id: string; readonly site: string }[];
  readonly studies: readonly {
    readonly id: string;
    readonly patient: string;
    readonly site: string;
    readonly timepoint?: string;
  }[];
  readonly series: readonly {
    readonly id: string;
    readonly study: string;
    readonly patient: string;
    readonly site: string;
    readonly modality: string;
    readonly images: number;
    /** Manufacturer and model, from the de-identified header. */
    readonly scanner?: string;
    /** In-plane pixel spacing, millimetres. */
    readonly spacing?: number;
    /** Slice thickness, millimetres. */
    readonly thickness?: number;
  }[];
}

/** The overlap of two masks' label on one target (`b` empty: the recorded consensus). */
export interface MaskOverlap {
  readonly task: string;
  readonly target: string;
  /** Masks of a video frame: the frame (from 0). */
  readonly frame?: number;
  readonly a: string;
  readonly b: string;
  readonly label: string;
  readonly overlap: Overlap;
}

/** A mask's volume of one label (read on request, as comparisons are). */
export interface MaskExtent {
  readonly task: string;
  readonly target: string;
  /** A mask of a video frame: the frame (from 0). */
  readonly frame?: number;
  /** The reader; empty for the recorded consensus. */
  readonly reader: string;
  readonly label: string;
  readonly value: number;
  readonly unit: string;
}

/** Two readers' annotations of one target compared by overlap or distance, per label. */
export interface PairComparison {
  readonly task: string;
  readonly target: string;
  readonly a: string;
  readonly b: string;
  readonly overlaps?: readonly LabelOverlap[];
  readonly distances?: readonly LabelDistance[];
}

export interface StatsInput {
  readonly tasks: readonly StatsTask[];
  readonly opinions: readonly StatsOpinion[];
  readonly dataset: DatasetRows;
  /** Mask comparisons made so far (they need the masks read: on request). */
  readonly masks: readonly MaskOverlap[];
  /** Mask volumes read so far. */
  readonly maskExtents: readonly MaskExtent[];
  /**
   * Pairwise comparisons of tasks compared by overlap or distance (`TaskKind`); a known answer
   * is compared under the reader key `reference` (`REFERENCE`), a second reading under
   * `againKey` of its reader's.
   */
  readonly pairs: readonly PairComparison[];
  /** What the human–AI figures read (known answers, confidence, AI help); absent: none. */
  readonly research?: ResearchInput;
  /**
   * The final corrections of tasks with a correction stage (each place's latest submitted one),
   * as opinions under the reader key `CORRECTION`; absent: none.
   */
  readonly corrections?: readonly StatsOpinion[];
}

/** The reader key a known answer is compared under. */
export const REFERENCE = "reference";

/** The reader key an item's correction is compared under (masks, pairs). */
export const CORRECTION = "correction";

/**
 * The reader key a reader's second reading of a hidden repeat item is compared under (masks,
 * pairs, shapes), against that reader's first reading only.
 */
export const againKey = (reader: string) => `${reader}#2`;

/** A reader's self-rated confidence in one of their readings. */
export interface ConfidenceRating {
  /** The task rated (the confidence task's `confidenceOf`). */
  readonly task: string;
  /** The reading rated (a `StatsOpinion` ID of `task`). */
  readonly reading: string;
  readonly reader: string;
  /** The level chosen (a category of the confidence task) and its rank, 0 the lowest. */
  readonly level: string;
  readonly rank: number;
}

/** A member's reading of a task made from a processor's proposal, and how much it changed. */
export interface Adoption {
  readonly task: string;
  readonly target: string;
  readonly reader: string;
  /** The processor's reader key (`processor:` and its manifest ID). */
  readonly processor: string;
  /** The reading's date (ms), as its opinion's. */
  readonly date: number;
  /** Answers: whether the reading gives the proposal's answer. */
  readonly same?: boolean;
  /** Shapes and types compared by overlap: their Dice (masks: once their masks are read). */
  readonly dice?: number;
  /** A mask of a video frame: the frame (from 0). */
  readonly frame?: number;
}

/** What the human–AI figures read besides the opinions. */
export interface ResearchInput {
  /** Known answers (`row.reference`), as opinions under the reader key `REFERENCE`. */
  readonly references: readonly StatsOpinion[];
  /**
   * Readers' second readings of hidden repeat items (`row.reading` 2), under their readers'
   * keys: compared with the same readers' first readings, never with the others.
   */
  readonly repeats?: readonly StatsOpinion[];
  /** Per rated task, its confidence task's levels in order. */
  readonly levels: readonly { readonly task: string; readonly levels: readonly string[] }[];
  readonly confidence: readonly ConfidenceRating[];
  /** Tasks with randomised AI help: the targets annotated, and whether help was offered. */
  readonly arms: readonly {
    readonly task: string;
    readonly targets: readonly { readonly target: string; readonly offered: boolean }[];
  }[];
  readonly adoptions: readonly Adoption[];
  /**
   * Every live processor proposal, with how many members dismissed it (spec §6; the server's
   * counts, which members who read usage get). Absent when they are not known.
   */
  readonly dismissals?: readonly Dismissal[];
}

/** A processor's proposal, and how many members dismissed it. */
export interface Dismissal {
  readonly task: string;
  readonly target: string;
  /** The processor's reader key (`processor:` and its manifest ID). */
  readonly processor: string;
  readonly readers: number;
}

export interface Filters {
  readonly site?: string;
  /** A modality entry: its series and images, and the tasks bound to it. */
  readonly modality?: string;
  readonly task?: string;
  /** A reader: their own figures, and the pairs they are in. */
  readonly reader?: string;
  /** Annotations written from this day (ms, inclusive)… */
  readonly from?: number;
  /** …up to the end of this one. */
  readonly to?: number;
}

export type Measure =
  | "cohen"
  | "fleiss"
  | "alpha-nominal"
  | "alpha-ordinal"
  | "alpha-interval"
  | "icc1"
  | "icc2"
  | "percent"
  | "dice"
  | "iou"
  | "distance"
  | "mean";

/** One figure and the number of items (or target-label units) it rests on. */
export interface Figure {
  readonly measure: Measure;
  readonly value: number | null;
  readonly items: number;
  /** A distance's unit (`mm`, `px`, `s`, `frames`). */
  readonly unit?: string;
  /**
   * A task's main group figure: its 95% confidence interval, by the percentile bootstrap over
   * the items it rests on (`bootstrapInterval`); absent when it cannot be estimated.
   */
  readonly low?: number;
  readonly high?: number;
}

export interface Count {
  readonly key: string;
  readonly patients: number;
  readonly studies: number;
  readonly series: number;
  readonly images: number;
}

export interface DatasetStats {
  readonly patients: number;
  readonly studies: number;
  readonly series: number;
  readonly images: number;
  readonly bySite: readonly Count[];
  readonly byModality: readonly Count[];
  /** Studies by timepoint (`""`: none). */
  readonly byTimepoint: readonly Count[];
  /** Series by scanner (`""`: not recorded). */
  readonly byScanner: readonly Count[];
  /** Series by in-plane pixel spacing, millimetres to two decimals (`""`: not recorded). */
  readonly bySpacing: readonly Count[];
  /** Series by slice thickness, millimetres to two decimals (`""`: not recorded). */
  readonly byThickness: readonly Count[];
}

/** The extents of one label's annotations, in one unit. */
export interface LabelExtent {
  /** The label; empty when the type's extent has none (a text's characters). */
  readonly label: string;
  readonly unit: string;
  /** Annotations (or their parts with the label) measured. */
  readonly n: number;
  readonly median: number;
  readonly min: number;
  readonly max: number;
}

/** An item readers disagree on, with how much. */
export interface HardExample {
  readonly target: string;
  /** Masks of a video frame: the frame (from 0) the readers disagree on. */
  readonly frame?: number;
  /** Readers who gave an opinion on it. */
  readonly readers: number;
  /**
   * How much they disagree: `answers` 1 − the share of the most given answer (sets: averaged
   * over options), `overlap` 1 − mean Dice, `spread` the largest minus the smallest number,
   * `distance` the mean distance.
   */
  readonly basis: "answers" | "overlap" | "spread" | "distance";
  readonly score: number;
  readonly unit?: string;
  /** Soft labels: the share of readers giving each category (choices, levels, options). */
  readonly soft?: readonly { readonly category: string; readonly share: number }[];
}

/** One site's targets of a task, and how many have an annotation. */
export interface SiteCoverage {
  readonly site: string;
  readonly targets: number;
  readonly annotated: number;
}

export interface ReaderStats {
  readonly reader: string;
  /** Targets the reader gave an opinion on. */
  readonly items: number;
  /** Their answers by category (choices, levels, labels). */
  readonly distribution: Readonly<Record<string, number>>;
  /** Their numbers' median (numbers only). */
  readonly median?: number;
  readonly withConsensus: readonly Figure[];
}

export interface PairStats {
  readonly a: string;
  readonly b: string;
  readonly figures: readonly Figure[];
}

export interface TaskStats {
  readonly task: string;
  readonly kind: TaskKind;
  /** Targets at the task's level in the filtered data; null at the region level. */
  readonly targets: number | null;
  /** Targets with as many done annotations as the task has readers. */
  readonly completed: number;
  readonly opinions: number;
  /** Targets with at least two readers' opinions. */
  readonly shared: number;
  readonly group: readonly Figure[];
  readonly pairs: readonly PairStats[];
  readonly readers: readonly ReaderStats[];
  /** Every reader's answers by category, in category order. */
  readonly distribution: readonly { readonly category: string; readonly count: number }[];
  /** Mask tasks: targets with two or more masks, which a mask comparison reads. */
  readonly maskTargets?: number;
  /** Mask tasks: targets with a mask, whose volumes reading the masks gives. */
  readonly maskCount?: number;
  /** Targets with at least one reader's opinion. */
  readonly annotated: number;
  /** Per label, the targets at least one reader gave it (label prevalence). */
  readonly prevalence: readonly { readonly label: string; readonly targets: number }[];
  /** Per label and unit, the annotations' extents. */
  readonly extents: readonly LabelExtent[];
  /** Items ranked by disagreement, most first (at most `HARD_EXAMPLES`). */
  readonly hard: readonly HardExample[];
  /** Per site, its targets and how many are annotated; none at the region level. */
  readonly coverage: readonly SiteCoverage[];
}

/** How many hard examples a task lists. */
export const HARD_EXAMPLES = 10;

export interface StatsResult {
  readonly dataset: DatasetStats;
  readonly tasks: readonly TaskStats[];
  /** Every reader of the filtered annotations, for the annotator filter. */
  readonly readers: readonly string[];
  /** The human–AI figures per task, where the data has any (`humanAi.ts`). */
  readonly humanAi?: readonly HumanAiTask[];
  /** Readers against the corrections, per task with corrections (`corrections.ts`). */
  readonly corrections?: readonly CorrectionTask[];
}

export type Progress = (done: number, total: number) => void;

const DAY = 86_400_000;

/** The dataset's counts under the site and modality filters. */
export function datasetStats(rows: DatasetRows, filters: Filters): DatasetStats {
  const series = rows.series.filter(
    (row) =>
      (!filters.site || row.site === filters.site) &&
      (!filters.modality || row.modality === filters.modality),
  );
  const withSeries = filters.modality ? new Set(series.map((row) => row.study)) : undefined;
  const studies = rows.studies.filter(
    (row) =>
      (!filters.site || row.site === filters.site) && (!withSeries || withSeries.has(row.id)),
  );
  const withStudies = filters.modality ? new Set(studies.map((row) => row.patient)) : undefined;
  const patients = rows.patients.filter(
    (row) =>
      (!filters.site || row.site === filters.site) && (!withStudies || withStudies.has(row.id)),
  );

  type Tally = { patients: Set<string>; studies: Set<string>; series: number; images: number };
  const tally = (map: Map<string, Tally>, key: string): Tally => {
    let entry = map.get(key);
    if (!entry) {
      entry = { patients: new Set(), studies: new Set(), series: 0, images: 0 };
      map.set(key, entry);
    }
    return entry;
  };
  const bySite = new Map<string, Tally>();
  const byModality = new Map<string, Tally>();
  const byTimepoint = new Map<string, Tally>();
  const byScanner = new Map<string, Tally>();
  const bySpacing = new Map<string, Tally>();
  const byThickness = new Map<string, Tally>();
  const millimetres = (value: number | undefined) =>
    value === undefined ? "" : String(Math.round(value * 100) / 100);
  const timepointOf = new Map(studies.map((row) => [row.id, row.timepoint ?? ""]));
  for (const row of patients) tally(bySite, row.site).patients.add(row.id);
  for (const row of studies) {
    tally(bySite, row.site).studies.add(row.id);
    const t = tally(byTimepoint, row.timepoint ?? "");
    t.studies.add(row.id);
    t.patients.add(row.patient);
  }
  for (const row of series) {
    for (const entry of [
      tally(bySite, row.site),
      tally(byModality, row.modality),
      tally(byTimepoint, timepointOf.get(row.study) ?? ""),
    ]) {
      entry.series += 1;
      entry.images += row.images;
    }
    for (const entry of [
      // A scanner recorded as "0" (some writers' placeholder) is not recorded.
      tally(byScanner, row.scanner === undefined || row.scanner.trim() === "0" ? "" : row.scanner),
      tally(bySpacing, millimetres(row.spacing)),
      tally(byThickness, millimetres(row.thickness)),
    ]) {
      entry.series += 1;
      entry.images += row.images;
      entry.studies.add(row.study);
      entry.patients.add(row.patient);
    }
    const m = tally(byModality, row.modality);
    m.studies.add(row.study);
    m.patients.add(row.patient);
  }
  const counts = (map: Map<string, Tally>): Count[] =>
    [...map].map(([key, t]) => ({
      key,
      patients: t.patients.size,
      studies: t.studies.size,
      series: t.series,
      images: t.images,
    }));
  return {
    patients: patients.length,
    studies: studies.length,
    series: series.length,
    images: series.reduce((sum, row) => sum + row.images, 0),
    bySite: counts(bySite),
    byModality: counts(byModality),
    byTimepoint: counts(byTimepoint),
    byScanner: counts(byScanner),
    bySpacing: counts(bySpacing),
    byThickness: counts(byThickness),
  };
}

/** Targets at a task's level in the filtered dataset; null where the dataset cannot tell. */
function targetsOf(task: StatsTask, rows: DatasetRows, filters: Filters): number | null {
  const site = (row: { site: string }) => !filters.site || row.site === filters.site;
  if (task.level === "region") return null;
  if (task.level === "patient") return rows.patients.filter(site).length;
  if (task.level === "study") return rows.studies.filter(site).length;
  const series = rows.series.filter(
    (row) => site(row) && (!task.modality || row.modality === task.modality),
  );
  if (task.level === "series") return series.length;
  if (task.level === "asset") return series.reduce((sum, row) => sum + row.images, 0);
  return null;
}

/** A consensus value of answers by `rule`, as the types compute it. */
export function consensusValue(
  task: StatsTask,
  values: readonly (string | number | readonly string[])[],
): string | number | readonly string[] | undefined {
  if (values.length === 0) return undefined;
  if (task.kind === "set") return majoritySubset(values as (readonly string[])[]);
  if (task.kind === "interval") {
    const numbers = values as number[];
    if (task.rule === "mean") return mean(numbers);
    if (task.rule === "majority-vote") return majorityVote(numbers);
    return median(numbers);
  }
  if (task.kind === "ordinal" && task.rule === "median") {
    const ranks = values
      .map((value) => task.categories.indexOf(value as string))
      .filter((rank) => rank >= 0)
      .sort((x, y) => x - y);
    const middle = Math.floor(ranks.length / 2);
    const rank = ranks[middle];
    if (rank === undefined || (ranks.length % 2 === 0 && ranks[middle - 1] !== rank)) {
      return undefined;
    }
    return task.categories[rank];
  }
  return majorityVote(values as string[]);
}

/** Units of a categorical comparison: a set answer becomes yes/no per category. */
export function unitsOf(
  task: StatsTask,
  target: string,
  value: string | number | readonly string[],
): [string, Rating][] {
  if (task.kind === "set") {
    const chosen = new Set(value as readonly string[]);
    return task.categories.map((category) => [
      `${target}\u0000${category}`,
      chosen.has(category) ? "yes" : "no",
    ]);
  }
  return [[target, value as Rating]];
}

/**
 * The figures comparing two readers' answers on their shared items (`a` and `b` keyed by unit;
 * a set answer gives a unit per category).
 */
export function answerPair(
  task: StatsTask,
  a: ReadonlyMap<string, Rating>,
  b: ReadonlyMap<string, Rating>,
): Figure[] {
  const left: Rating[] = [];
  const right: Rating[] = [];
  for (const [unit, value] of a) {
    const other = b.get(unit);
    if (other === undefined) continue;
    left.push(value);
    right.push(other);
  }
  const items = left.length;
  if (task.kind === "interval") {
    const rows = left.map((value, i) => [value as number, right[i] as number]);
    return [
      { measure: "icc2", value: icc(rows)?.icc2 ?? null, items },
      {
        measure: "alpha-interval",
        value: krippendorffAlpha(rows, "interval"),
        items,
      },
    ];
  }
  const agreed = left.filter((value, i) => value === right[i]).length;
  const figures: Figure[] = [
    { measure: "cohen", value: cohenKappa(left, right), items },
    { measure: "percent", value: items === 0 ? null : agreed / items, items },
  ];
  if (task.kind === "ordinal") {
    figures.push({
      measure: "alpha-ordinal",
      value: krippendorffAlpha(
        left.map((value, i) => [value, right[i] as Rating]),
        "ordinal",
        task.categories,
      ),
      items,
    });
  }
  return figures;
}

/** The figures of every reader together, from each unit's ratings. */
function answerGroup(task: StatsTask, units: readonly ReadonlyMap<string, Rating>[]): Figure[] {
  const all = units.map((byReader) => [...byReader.values()]);
  const shared = all.filter((values) => values.length >= 2);
  const items = shared.length;
  if (task.kind === "interval") {
    // ICC(2,1) when every shared item has the same readers, else the one-way ICC(1,1).
    const sets = new Set(
      units
        .filter((byReader) => byReader.size >= 2)
        .map((byReader) => [...byReader.keys()].sort().join("\u0000")),
    );
    const complete = sets.size === 1;
    const rows = units
      .filter((byReader) => byReader.size >= 2)
      .map((byReader) =>
        [...byReader.entries()].sort(([x], [y]) => (x < y ? -1 : 1)).map(([, v]) => v as number),
      );
    return [
      complete
        ? { measure: "icc2", value: icc(rows)?.icc2 ?? null, items }
        : { measure: "icc1", value: iccOneWay(rows), items },
      { measure: "alpha-interval", value: krippendorffAlpha(shared, "interval"), items },
    ];
  }
  const figures: Figure[] = [
    { measure: "fleiss", value: fleissKappa(shared), items },
    { measure: "alpha-nominal", value: krippendorffAlpha(shared, "nominal"), items },
  ];
  if (task.kind === "ordinal") {
    figures.push({
      measure: "alpha-ordinal",
      value: krippendorffAlpha(shared, "ordinal", task.categories),
      items,
    });
  }
  return figures;
}

export function overlapFigures(units: readonly Overlap[]): Figure[] {
  const items = units.length;
  return [
    { measure: "dice", value: meanOf(units.map(dice)), items },
    { measure: "iou", value: meanOf(units.map(iou)), items },
  ];
}

/** Resamples a confidence interval draws (fewer for large tasks, never under `MIN_RESAMPLES`). */
const RESAMPLES = 1000;
const MIN_RESAMPLES = 200;
/** Units resampled in all, at most, before the resamples are fewer. */
const RESAMPLE_WORK = 2_000_000;

/** A seeded generator of uniform numbers in [0, 1) (mulberry32), so intervals reproduce. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The `p` quantile of sorted values, linearly interpolated. */
function quantile(sorted: readonly number[], p: number): number {
  const at = (sorted.length - 1) * p;
  const below = Math.floor(at);
  const low = sorted[below] as number;
  const high = sorted[Math.min(below + 1, sorted.length - 1)] as number;
  return low + (high - low) * (at - below);
}

/**
 * A 95% confidence interval of `statistic` by the percentile bootstrap over items: `clusters`
 * holds each item's units (a multiple choice's options, a pair of readers' labels), resampled
 * whole and with replacement, so units of one item stay together. Seeded, so the same data give
 * the same interval. Undefined with fewer than two items, or when most resamples leave the
 * statistic undefined (every resampled answer the same, say).
 */
export function bootstrapInterval<T>(
  clusters: readonly (readonly T[])[],
  statistic: (units: readonly T[]) => number | null,
  seed = 0x5eed,
): { low: number; high: number } | undefined {
  const n = clusters.length;
  if (n < 2) return undefined;
  const units = clusters.reduce((sum, c) => sum + c.length, 0);
  const draws = Math.max(MIN_RESAMPLES, Math.min(RESAMPLES, Math.floor(RESAMPLE_WORK / units)));
  const random = generator(seed);
  const values: number[] = [];
  for (let draw = 0; draw < draws; draw += 1) {
    const sample: T[] = [];
    for (let i = 0; i < n; i += 1) {
      const cluster = clusters[Math.floor(random() * n)] as readonly T[];
      for (const unit of cluster) sample.push(unit);
    }
    const value = statistic(sample);
    if (value !== null && Number.isFinite(value)) values.push(value);
  }
  if (values.length < draws / 2) return undefined;
  values.sort((x, y) => x - y);
  return { low: quantile(values, 0.025), high: quantile(values, 0.975) };
}

/** Units grouped by the item they belong to, in first-seen order. */
function byItem<T>(entries: Iterable<readonly [string, T]>): T[][] {
  const groups = new Map<string, T[]>();
  for (const [item, unit] of entries) {
    const list = groups.get(item);
    if (list) list.push(unit);
    else groups.set(item, [unit]);
  }
  return [...groups.values()];
}

/** `group` with its first figure's interval, when it has a value and one can be estimated. */
function withInterval(
  group: Figure[],
  interval: () => { low: number; high: number } | undefined,
): Figure[] {
  const [first, ...rest] = group;
  if (!first || first.value === null) return group;
  const found = interval();
  return found ? [{ ...first, ...found }, ...rest] : group;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/** Each pair of readers' shape overlaps, per target and label either drew. */
export function shapeOverlaps(
  opinions: readonly StatsOpinion[],
): Map<string, { a: string; b: string; units: Overlap[]; targets: string[] }> {
  // target → label → reader → selectors
  const byTarget = new Map<string, Map<string, Map<string, Selector[]>>>();
  for (const opinion of opinions) {
    if (!opinion.shape || opinion.consensus) continue;
    let labels = byTarget.get(opinion.target);
    if (!labels) {
      labels = new Map();
      byTarget.set(opinion.target, labels);
    }
    let readers = labels.get(opinion.shape.label);
    if (!readers) {
      readers = new Map();
      labels.set(opinion.shape.label, readers);
    }
    const list = readers.get(opinion.reader);
    if (list) list.push(opinion.shape.selector);
    else readers.set(opinion.reader, [opinion.shape.selector]);
  }
  const pairs = new Map<string, { a: string; b: string; units: Overlap[]; targets: string[] }>();
  for (const [target, labels] of byTarget) {
    // Readers who drew anything on the target: a label one drew and the other did not is a miss.
    const present = new Set<string>();
    for (const readers of labels.values()) for (const reader of readers.keys()) present.add(reader);
    const readers = [...present].sort();
    for (const shapes of labels.values()) {
      for (let i = 0; i < readers.length; i += 1) {
        for (let j = i + 1; j < readers.length; j += 1) {
          const a = readers[i] as string;
          const b = readers[j] as string;
          const key = pairKey(a, b);
          let pair = pairs.get(key);
          if (!pair) {
            pair = { a, b, units: [], targets: [] };
            pairs.set(key, pair);
          }
          pair.units.push(shapeOverlap(shapes.get(a) ?? [], shapes.get(b) ?? []));
          pair.targets.push(target);
        }
      }
    }
  }
  return pairs;
}

export function inRange(opinion: StatsOpinion, filters: Filters): boolean {
  if (filters.from !== undefined && opinion.date < filters.from) return false;
  if (filters.to !== undefined && opinion.date >= filters.to + DAY) return false;
  return true;
}

/** One task's figures. `opinions` are the task's, under the site and modality filters. */
export function taskStats(
  task: StatsTask,
  opinions: readonly StatsOpinion[],
  input: StatsInput,
  filters: Filters,
): TaskStats {
  const readings = opinions.filter((o) => !o.consensus && inRange(o, filters));
  const consensus = new Map(opinions.filter((o) => o.consensus).map((o) => [o.target, o] as const));

  // Progress: targets with `readers` done annotations, whatever the date and reader filters.
  const doneBy = new Map<string, Set<string>>();
  for (const o of opinions) {
    if (o.consensus || !o.done) continue;
    let readers = doneBy.get(o.target);
    if (!readers) {
      readers = new Set();
      doneBy.set(o.target, readers);
    }
    readers.add(o.reader);
  }
  const completed = [...doneBy.values()].filter((r) => r.size >= task.readers).length;

  const byTarget = new Map<string, Set<string>>();
  for (const o of readings) {
    let readers = byTarget.get(o.target);
    if (!readers) {
      readers = new Set();
      byTarget.set(o.target, readers);
    }
    readers.add(o.reader);
  }
  const shared = [...byTarget.values()].filter((r) => r.size >= 2).length;
  const readerIds = [...new Set(readings.map((o) => o.reader))].sort();
  const counts = new Map<string, Map<string, number>>();
  const count = (reader: string, category: string) => {
    let map = counts.get(reader);
    if (!map) {
      map = new Map();
      counts.set(reader, map);
    }
    map.set(category, (map.get(category) ?? 0) + 1);
  };

  let group: Figure[] = [];
  let pairs: PairStats[] = [];
  const withConsensus = new Map<string, Figure[]>();
  const medians = new Map<string, number | undefined>();
  // Per target (a video's masks: per frame), the overlap units or distances its pairs of readers
  // give (hard examples).
  const targetOverlaps = new Map<
    string,
    { target: string; frame: number | undefined; units: Overlap[] }
  >();
  const targetDistances = new Map<string, { sum: number; n: number; unit: string }>();
  const addOverlap = (target: string, overlap: Overlap, frame?: number) => {
    const place = `${target}\u0000${frame ?? ""}`;
    const entry = targetOverlaps.get(place);
    if (entry) entry.units.push(overlap);
    else targetOverlaps.set(place, { target, frame, units: [overlap] });
  };
  let hard: HardExample[] = [];

  if (
    task.kind === "nominal" ||
    task.kind === "ordinal" ||
    task.kind === "set" ||
    task.kind === "interval"
  ) {
    // unit → reader → rating, and each reader's ratings by unit.
    const units = new Map<string, Map<string, Rating>>();
    const byReader = new Map<string, Map<string, Rating>>();
    const valuesByTarget = new Map<string, (string | number | readonly string[])[]>();
    for (const o of readings) {
      if (o.value === undefined) continue;
      if (task.kind === "set") for (const c of o.value as readonly string[]) count(o.reader, c);
      else if (task.kind !== "interval") count(o.reader, o.value as string);
      const list = valuesByTarget.get(o.target);
      if (list) list.push(o.value);
      else valuesByTarget.set(o.target, [o.value]);
      for (const [unit, rating] of unitsOf(task, o.target, o.value)) {
        let unitMap = units.get(unit);
        if (!unitMap) {
          unitMap = new Map();
          units.set(unit, unitMap);
        }
        unitMap.set(o.reader, rating);
        let readerMap = byReader.get(o.reader);
        if (!readerMap) {
          readerMap = new Map();
          byReader.set(o.reader, readerMap);
        }
        readerMap.set(unit, rating);
      }
    }
    group = answerGroup(task, [...units.values()]);
    // Items (a multiple choice's options together) with two or more readers, resampled whole.
    const shared = byItem(
      [...units]
        .filter(([, readers]) => readers.size >= 2)
        .map(([unit, readers]) => [unit.split("\u0000")[0] as string, readers] as const),
    );
    group = withInterval(group, () =>
      bootstrapInterval(shared, (sample) => answerGroup(task, sample)[0]?.value ?? null),
    );
    for (let i = 0; i < readerIds.length; i += 1) {
      for (let j = i + 1; j < readerIds.length; j += 1) {
        const a = readerIds[i] as string;
        const b = readerIds[j] as string;
        pairs.push({
          a,
          b,
          figures: answerPair(task, byReader.get(a) ?? new Map(), byReader.get(b) ?? new Map()),
        });
      }
    }
    // The consensus per target: the recorded one, else the rule's on every reader's answer.
    const agreed = new Map<string, Rating>();
    for (const [target, values] of valuesByTarget) {
      const recorded = consensus.get(target)?.value;
      const value = recorded ?? (values.length >= 2 ? consensusValue(task, values) : undefined);
      if (value === undefined) continue;
      for (const [unit, rating] of unitsOf(task, target, value)) agreed.set(unit, rating);
    }
    for (const reader of readerIds) {
      withConsensus.set(reader, answerPair(task, byReader.get(reader) ?? new Map(), agreed));
      if (task.kind === "interval") {
        medians.set(reader, median([...(byReader.get(reader)?.values() ?? [])] as number[]));
      }
    }
    hard = answerDisagreement(task, readings);
  } else if (task.kind === "shape") {
    for (const o of readings) if (o.shape) count(o.reader, o.shape.label);
    const overlaps = shapeOverlaps(readings);
    pairs = [...overlaps.values()].map(({ a, b, units }) => ({
      a,
      b,
      figures: overlapFigures(units),
    }));
    group = overlapFigures([...overlaps.values()].flatMap(({ units }) => units));
    group = withInterval(group, () =>
      bootstrapInterval(
        byItem(
          [...overlaps.values()].flatMap(({ units, targets }) =>
            units.map((unit, i) => [targets[i] as string, unit] as const),
          ),
        ),
        (sample) => overlapFigures(sample)[0]?.value ?? null,
      ),
    );
    for (const { units, targets } of overlaps.values()) {
      units.forEach((unit, i) => {
        addOverlap(targets[i] as string, unit);
      });
    }
  } else if (task.kind === "overlap" || task.kind === "distance") {
    for (const o of readings) for (const label of o.labels ?? []) count(o.reader, label);
    const live = new Set(readings.map((o) => `${o.target}\u0000${o.reader}`));
    const compared = input.pairs.filter(
      (p) =>
        p.task === task.id &&
        live.has(`${p.target}\u0000${p.a}`) &&
        live.has(`${p.target}\u0000${p.b}`),
    );
    const between = new Map<string, { a: string; b: string; list: PairComparison[] }>();
    for (const p of compared) {
      const key = pairKey(p.a, p.b);
      let pair = between.get(key);
      if (!pair) {
        pair = { a: p.a < p.b ? p.a : p.b, b: p.a < p.b ? p.b : p.a, list: [] };
        between.set(key, pair);
      }
      pair.list.push(p);
      for (const overlap of p.overlaps ?? []) {
        if (overlap.a + overlap.b > 0) addOverlap(p.target, overlap);
      }
      for (const d of p.distances ?? []) {
        if (d.distance === null) continue;
        const entry = targetDistances.get(p.target) ?? { sum: 0, n: 0, unit: d.unit };
        entry.sum += d.distance;
        entry.n += 1;
        targetDistances.set(p.target, entry);
      }
    }
    const figuresOf = (list: readonly PairComparison[]) =>
      task.kind === "overlap"
        ? overlapFigures(list.flatMap((p) => (p.overlaps ?? []).filter((o) => o.a + o.b > 0)))
        : distanceFigures(list.flatMap((p) => p.distances ?? []));
    pairs = [...between.values()].map(({ a, b, list }) => ({ a, b, figures: figuresOf(list) }));
    group = figuresOf(compared);
    group = withInterval(group, () =>
      bootstrapInterval(
        byItem(compared.map((p) => [p.target, p] as const)),
        (sample) => figuresOf(sample)[0]?.value ?? null,
      ),
    );
  } else if (task.kind === "mask") {
    for (const o of readings) for (const label of o.labels ?? []) count(o.reader, label);
    const live = new Set(readings.map((o) => `${o.target}\u0000${o.reader}`));
    const has = (target: string, reader: string) =>
      reader === "" ? consensus.has(target) : live.has(`${target}\u0000${reader}`);
    const masks = input.masks.filter(
      (m) => m.task === task.id && has(m.target, m.a) && has(m.target, m.b),
    );
    const between = new Map<string, { a: string; b: string; units: Overlap[] }>();
    for (const m of masks) {
      if (m.b === "") continue;
      const [a, b] = m.a < m.b ? [m.a, m.b] : [m.b, m.a];
      const key = pairKey(a, b);
      let pair = between.get(key);
      if (!pair) {
        pair = { a, b, units: [] };
        between.set(key, pair);
      }
      pair.units.push(m.overlap);
      addOverlap(m.target, m.overlap, m.frame);
    }
    pairs = [...between.values()].map(({ a, b, units }) => ({
      a,
      b,
      figures: overlapFigures(units),
    }));
    group = overlapFigures([...between.values()].flatMap(({ units }) => units));
    group = withInterval(group, () =>
      bootstrapInterval(
        byItem(masks.filter((m) => m.b !== "").map((m) => [m.target, m.overlap] as const)),
        (sample) => overlapFigures(sample)[0]?.value ?? null,
      ),
    );
    for (const reader of readerIds) {
      const units = masks.filter((m) => m.b === "" && m.a === reader).map((m) => m.overlap);
      withConsensus.set(reader, units.length > 0 ? overlapFigures(units) : []);
    }
  }

  const visible = (reader: string) => !filters.reader || reader === filters.reader;
  const readers: ReaderStats[] = readerIds.filter(visible).map((reader) => {
    const m = medians.get(reader);
    return {
      reader,
      items: new Set(readings.filter((o) => o.reader === reader).map((o) => o.target)).size,
      distribution: Object.fromEntries(counts.get(reader) ?? []),
      ...(m !== undefined && { median: m }),
      withConsensus: withConsensus.get(reader) ?? [],
    };
  });
  const totals = new Map<string, number>();
  for (const [reader, map] of counts) {
    if (!visible(reader)) continue;
    for (const [category, n] of map) totals.set(category, (totals.get(category) ?? 0) + n);
  }
  const ordered = [
    ...task.categories,
    ...[...totals.keys()].filter((c) => !task.categories.includes(c)).sort(),
  ];
  const maskTargets =
    task.kind === "mask"
      ? [...byTarget].filter(([target, r]) => r.size + (consensus.has(target) ? 1 : 0) >= 2).length
      : undefined;
  const maskCount = task.kind === "mask" ? byTarget.size : undefined;

  // Hard examples of tasks compared by overlap or distance.
  if (task.kind === "shape" || task.kind === "mask" || task.kind === "overlap") {
    // Readers of a video frame's masks: those who drew a mask of that frame.
    const frameReaders = new Map<string, Set<string>>();
    for (const o of readings) {
      if (o.frame === undefined) continue;
      const place = `${o.target}\u0000${o.frame}`;
      frameReaders.set(place, new Set([...(frameReaders.get(place) ?? []), o.reader]));
    }
    hard = [...targetOverlaps].map(([place, { target, frame, units }]) => ({
      target,
      ...(frame !== undefined && { frame }),
      readers:
        frame === undefined
          ? (byTarget.get(target)?.size ?? 0)
          : (frameReaders.get(place)?.size ?? 0),
      basis: "overlap" as const,
      score: 1 - (meanOf(units.map(dice)) ?? 1),
    }));
  } else if (task.kind === "distance") {
    hard = [...targetDistances].map(([target, { sum, n, unit }]) => ({
      target,
      readers: byTarget.get(target)?.size ?? 0,
      basis: "distance" as const,
      score: sum / n,
      unit,
    }));
  }
  hard = hard
    .filter((example) => example.score > 0)
    .sort(
      (x, y) =>
        y.score - x.score ||
        (x.target < y.target ? -1 : x.target > y.target ? 1 : (x.frame ?? 0) - (y.frame ?? 0)),
    )
    .slice(0, HARD_EXAMPLES);

  // Prevalence: targets any reader gave each label.
  const withLabel = new Map<string, Set<string>>();
  for (const o of readings) {
    for (const label of labelsOf(task, o)) {
      let targets = withLabel.get(label);
      if (!targets) {
        targets = new Set();
        withLabel.set(label, targets);
      }
      targets.add(o.target);
    }
  }
  const prevalenceOrder = [
    ...task.categories.filter((c) => withLabel.has(c)),
    ...[...withLabel.keys()].filter((c) => !task.categories.includes(c)).sort(),
  ];

  // Extents per label and unit: the opinions' own, and masks' volumes read so far.
  const samples = new Map<string, { label: string; unit: string; values: number[] }>();
  const sample = (label: string, unit: string, value: number) => {
    const key = `${label}\u0000${unit}`;
    const entry = samples.get(key);
    if (entry) entry.values.push(value);
    else samples.set(key, { label, unit, values: [value] });
  };
  for (const o of readings)
    for (const part of o.extent ?? []) sample(part.label ?? "", part.unit, part.value);
  if (task.kind === "mask") {
    const live = new Set(readings.map((o) => `${o.target}\u0000${o.reader}`));
    // Masks whose bodies gave their volumes are not counted again once read.
    const measured = new Set(
      readings
        .filter((o) => o.extent !== undefined)
        .map((o) => `${o.target}\u0000${o.reader}\u0000${o.frame ?? ""}`),
    );
    for (const m of input.maskExtents) {
      if (
        m.task === task.id &&
        live.has(`${m.target}\u0000${m.reader}`) &&
        !measured.has(`${m.target}\u0000${m.reader}\u0000${m.frame ?? ""}`)
      ) {
        sample(m.label, m.unit, m.value);
      }
    }
  }
  const extents: LabelExtent[] = [...samples.values()]
    .map(({ label, unit, values }) => {
      const sorted = [...values].sort((x, y) => x - y);
      return {
        label,
        unit,
        n: sorted.length,
        median: median(sorted) ?? 0,
        min: sorted[0] ?? 0,
        max: sorted[sorted.length - 1] ?? 0,
      };
    })
    .sort((x, y) => {
      const rank = (label: string) => {
        const i = task.categories.indexOf(label);
        return i < 0 ? task.categories.length : i;
      };
      return rank(x.label) - rank(y.label) || (x.label < y.label ? -1 : 1);
    });

  // Coverage per site: the site's targets, and those with an opinion.
  const sites = [...new Set(input.dataset.patients.map((p) => p.site))]
    .filter((site) => !filters.site || site === filters.site)
    .sort();
  const annotatedAt = new Map<string, Set<string>>();
  for (const o of readings) {
    let set = annotatedAt.get(o.site);
    if (!set) {
      set = new Set();
      annotatedAt.set(o.site, set);
    }
    set.add(o.target);
  }
  const coverage: SiteCoverage[] = [];
  for (const site of sites) {
    const targets = targetsOf(task, input.dataset, { ...filters, site });
    if (targets === null || targets === 0) continue;
    coverage.push({ site, targets, annotated: annotatedAt.get(site)?.size ?? 0 });
  }

  return {
    task: task.id,
    kind: task.kind,
    targets: targetsOf(task, input.dataset, filters),
    completed,
    opinions: readings.length,
    shared,
    group,
    pairs: pairs.filter(({ a, b }) => visible(a) || visible(b)),
    readers,
    distribution: ordered.map((category) => ({ category, count: totals.get(category) ?? 0 })),
    ...(maskTargets !== undefined && { maskTargets }),
    ...(maskCount !== undefined && { maskCount }),
    annotated: byTarget.size,
    prevalence: prevalenceOrder.map((label) => ({
      label,
      targets: withLabel.get(label)?.size ?? 0,
    })),
    extents,
    hard,
    coverage,
  };
}

/** The labels or categories an opinion gives (none for numbers and free text). */
function labelsOf(task: StatsTask, o: StatsOpinion): readonly string[] {
  if (task.kind === "set" && Array.isArray(o.value)) return o.value as readonly string[];
  if ((task.kind === "nominal" || task.kind === "ordinal") && typeof o.value === "string") {
    return [o.value];
  }
  return o.labels ?? [];
}

/** The mean distance over every label's defined distance, with its unit. */
export function distanceFigures(distances: readonly LabelDistance[]): Figure[] {
  const defined = distances.filter((d) => d.distance !== null);
  const unit = defined[0]?.unit;
  return [
    {
      measure: "distance",
      value: meanOf(defined.map((d) => d.distance)),
      items: defined.length,
      ...(unit !== undefined && { unit }),
    },
  ];
}

/**
 * Items with two or more readers' answers, by how much the answers differ: 1 − the share of the
 * most given answer (sets: averaged over the options, each yes or no), or the spread of numbers;
 * with the share of readers giving each category (soft labels).
 */
function answerDisagreement(task: StatsTask, readings: readonly StatsOpinion[]): HardExample[] {
  const byTarget = new Map<string, Map<string, string | number | readonly string[]>>();
  for (const o of readings) {
    if (o.value === undefined) continue;
    let readers = byTarget.get(o.target);
    if (!readers) {
      readers = new Map();
      byTarget.set(o.target, readers);
    }
    readers.set(o.reader, o.value);
  }
  const out: HardExample[] = [];
  for (const [target, readers] of byTarget) {
    const values = [...readers.values()];
    const n = values.length;
    if (n < 2) continue;
    if (task.kind === "interval") {
      const numbers = values as number[];
      out.push({
        target,
        readers: n,
        basis: "spread",
        score: Math.max(...numbers) - Math.min(...numbers),
      });
      continue;
    }
    const tally = new Map<string, number>();
    for (const value of values) {
      for (const category of task.kind === "set"
        ? (value as readonly string[])
        : [value as string]) {
        tally.set(category, (tally.get(category) ?? 0) + 1);
      }
    }
    const soft = [...tally]
      .map(([category, count]) => ({ category, share: count / n }))
      .sort((x, y) => y.share - x.share);
    const score =
      task.kind === "set"
        ? task.categories.length === 0
          ? 0
          : task.categories.reduce((sum, category) => {
              const yes = (tally.get(category) ?? 0) / n;
              return sum + (1 - Math.max(yes, 1 - yes));
            }, 0) / task.categories.length
        : 1 - Math.max(...tally.values()) / n;
    out.push({ target, readers: n, basis: "answers", score, soft });
  }
  return out;
}

/** Every figure of the page under `filters`; `progress` hears of each task done. */
export function computeStats(
  input: StatsInput,
  filters: Filters,
  progress: Progress = () => undefined,
): StatsResult {
  const seriesModality = new Map(input.dataset.series.map((row) => [row.id, row.modality]));
  const tasks = input.tasks.filter(
    (task) =>
      (!filters.task || task.id === filters.task) &&
      (!filters.modality || task.modality === filters.modality),
  );
  const opinions = input.opinions.filter(
    (o) =>
      (!filters.site || o.site === filters.site) &&
      (!filters.modality ||
        (o.series !== null && seriesModality.get(o.series) === filters.modality)),
  );
  const byTask = new Map<string, StatsOpinion[]>();
  for (const o of opinions) {
    const list = byTask.get(o.task);
    if (list) list.push(o);
    else byTask.set(o.task, [o]);
  }
  const total = tasks.length + 1;
  const dataset = datasetStats(input.dataset, filters);
  progress(1, total);
  const results: TaskStats[] = [];
  for (const task of tasks) {
    results.push(taskStats(task, byTask.get(task.id) ?? [], input, filters));
    progress(results.length + 1, total);
  }
  const readers = [
    ...new Set(opinions.filter((o) => !o.consensus && inRange(o, filters)).map((o) => o.reader)),
  ].sort();
  return { dataset, tasks: results, readers };
}
