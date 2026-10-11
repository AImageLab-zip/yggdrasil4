/**
 * The statistics page's figures (WP-82), computed from plain data the page prepared
 * (`input.ts`): the dataset's counts, each task's progress, the agreement between readers and
 * each reader's figures, under the page's filters. Pure and synchronous apart from progress
 * reports, so it runs in the statistics worker (`stats.worker.ts`) and in unit tests alike.
 * Nothing it computes leaves the browser.
 */
import { majoritySubset, majorityVote, mean, median } from "@yggdrasil/plugin-api";
import type { ConsensusRule, Selector } from "@yggdrasil/specs";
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

/** How a task's answers are compared. */
export type TaskKind = "nominal" | "ordinal" | "interval" | "set" | "shape" | "mask" | "none";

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
  /** A mask: the labels it holds. */
  readonly labels?: readonly string[];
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
  }[];
}

/** The overlap of two masks' label on one target (`b` empty: the recorded consensus). */
export interface MaskOverlap {
  readonly task: string;
  readonly target: string;
  readonly a: string;
  readonly b: string;
  readonly label: string;
  readonly overlap: Overlap;
}

export interface StatsInput {
  readonly tasks: readonly StatsTask[];
  readonly opinions: readonly StatsOpinion[];
  readonly dataset: DatasetRows;
  /** Mask comparisons made so far (they need the masks read: on request). */
  readonly masks: readonly MaskOverlap[];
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
  | "mean";

/** One figure and the number of items (or target-label units) it rests on. */
export interface Figure {
  readonly measure: Measure;
  readonly value: number | null;
  readonly items: number;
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
}

export interface StatsResult {
  readonly dataset: DatasetStats;
  readonly tasks: readonly TaskStats[];
  /** Every reader of the filtered annotations, for the annotator filter. */
  readonly readers: readonly string[];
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
  };
}

/** Targets at a task's level in the filtered dataset; null where the dataset cannot tell. */
function targetsOf(task: StatsTask, rows: DatasetRows, filters: Filters): number | null {
  const site = (row: { site: string }) => !filters.site || row.site === filters.site;
  if (task.level === "patient") return rows.patients.filter(site).length;
  if (task.level === "study") return rows.studies.filter(site).length;
  const series = rows.series.filter(
    (row) => site(row) && (!task.modality || row.modality === task.modality),
  );
  if (task.level === "series") return series.length;
  if (task.level === "asset") return series.reduce((sum, row) => sum + row.images, 0);
  return null;
}

/** A consensus value of answers by `rule`, as the types compute it (WP-81). */
function consensusValue(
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
function unitsOf(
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
function answerPair(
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
function answerGroup(task: StatsTask, units: ReadonlyMap<string, Map<string, Rating>>): Figure[] {
  const all = [...units.values()].map((byReader) => [...byReader.values()]);
  const shared = all.filter((values) => values.length >= 2);
  const items = shared.length;
  if (task.kind === "interval") {
    // ICC(2,1) when every shared item has the same readers, else the one-way ICC(1,1).
    const sets = new Set(
      [...units.values()]
        .filter((byReader) => byReader.size >= 2)
        .map((byReader) => [...byReader.keys()].sort().join("\u0000")),
    );
    const complete = sets.size === 1;
    const rows = [...units.values()]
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

function overlapFigures(units: readonly Overlap[]): Figure[] {
  const items = units.length;
  return [
    { measure: "dice", value: meanOf(units.map(dice)), items },
    { measure: "iou", value: meanOf(units.map(iou)), items },
  ];
}

const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/** Each pair of readers' shape overlaps, per target and label either drew. */
function shapeOverlaps(
  opinions: readonly StatsOpinion[],
): Map<string, { a: string; b: string; units: Overlap[] }> {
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
  const pairs = new Map<string, { a: string; b: string; units: Overlap[] }>();
  for (const labels of byTarget.values()) {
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
            pair = { a, b, units: [] };
            pairs.set(key, pair);
          }
          pair.units.push(shapeOverlap(shapes.get(a) ?? [], shapes.get(b) ?? []));
        }
      }
    }
  }
  return pairs;
}

function inRange(opinion: StatsOpinion, filters: Filters): boolean {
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
    group = answerGroup(task, units);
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
  } else if (task.kind === "shape") {
    for (const o of readings) if (o.shape) count(o.reader, o.shape.label);
    const overlaps = shapeOverlaps(readings);
    pairs = [...overlaps.values()].map(({ a, b, units }) => ({
      a,
      b,
      figures: overlapFigures(units),
    }));
    group = overlapFigures([...overlaps.values()].flatMap(({ units }) => units));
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
    }
    pairs = [...between.values()].map(({ a, b, units }) => ({
      a,
      b,
      figures: overlapFigures(units),
    }));
    group = overlapFigures([...between.values()].flatMap(({ units }) => units));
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
  };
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
