/**
 * The statistics page's human–AI figures, per task, computed in the statistics worker from what
 * the page prepared (`input.ts`): how much members changed the AI proposals they took, how each
 * processor agrees with the human readers, how every reader agrees with the known answers, the
 * readings with and without randomised AI help, and agreement by self-rated confidence. Each part
 * is there only when its data exists. Pure, like `compute.ts`.
 */
import {
  againKey,
  answerPair,
  consensusValue,
  distanceFigures,
  type Figure,
  type Filters,
  inRange,
  type MaskOverlap,
  overlapFigures,
  type PairComparison,
  REFERENCE,
  type ResearchInput,
  type StatsInput,
  type StatsOpinion,
  type StatsTask,
  shapeOverlaps,
  taskStats,
  unitsOf,
} from "./compute.ts";
import { dice, type Overlap, type Rating } from "./metrics.ts";

/** Readings made from a processor's proposal, and how much they changed it. */
export interface AdoptionStats {
  readonly readings: number;
  /** Readings that kept the proposal as it was (the same answer, or Dice 1). */
  readonly unchanged: number;
  /** Readings whose change could be measured (answers, shapes, types compared by overlap). */
  readonly measured: number;
  /** Mean Dice of the readings with their proposals (shapes, types compared by overlap). */
  readonly dice: number | null;
}

export interface ReaderFigures {
  readonly reader: string;
  readonly figures: readonly Figure[];
}

/** The readings of a task's items where AI help was offered, or withheld. */
export interface ArmStats {
  readonly offered: boolean;
  /** Items of the arm with a reading. */
  readonly targets: number;
  readonly readings: number;
  /** The agreement between annotators on the arm's items (the task's group figures). */
  readonly group: readonly Figure[];
  /** Every reader together against the known answers of the arm's items. */
  readonly known: readonly Figure[];
}

/** The readings rated at one confidence level, and how often they matched. */
export interface ConfidenceLevel {
  readonly level: string;
  readonly readings: number;
  /** Answers: the share of readings giving the consensus answer. */
  readonly consensus?: Figure;
  /** Answers: the share of readings giving the known answer. */
  readonly known?: Figure;
}

/** The task's processor proposals that members dismissed (spec §6). */
export interface DismissalStats {
  readonly proposals: number;
  /** Proposals at least one member dismissed. */
  readonly dismissed: number;
  /** Dismissals in all: a proposal two members dismissed counts twice. */
  readonly readers: number;
}

export interface HumanAiTask {
  readonly task: string;
  readonly adoption?: AdoptionStats;
  readonly dismissal?: DismissalStats;
  /** Each processor against the human readers (their consensus, or pooled pairs). */
  readonly processors: readonly ReaderFigures[];
  /** Each reader, processors included, against the known answers. */
  readonly known: readonly ReaderFigures[];
  /** Items with a known answer. */
  readonly knownTargets: number;
  /** Each reader's second readings of hidden repeat items against their first readings. */
  readonly repeat: readonly ReaderFigures[];
  /** Items read a second time. */
  readonly repeatTargets: number;
  /** With and without AI help, for a task whose help is randomised. */
  readonly arms: readonly ArmStats[];
  /** Per confidence level, in the scale's order, for a task whose readers rate it. */
  readonly confidence: readonly ConfidenceLevel[];
}

type Value = string | number | readonly string[];
const ANSWERS = new Set(["nominal", "ordinal", "set", "interval"]);
const isProcessor = (reader: string) => reader.startsWith("processor:");
const isHuman = (reader: string) => reader !== REFERENCE && reader !== "" && !isProcessor(reader);
const key = (target: string, reader: string) => `${target}\u0000${reader}`;

/** Units (`unitsOf`) of every value, by target: one reader's answers, or one per target. */
function unitMap(task: StatsTask, values: Iterable<readonly [string, Value]>): Map<string, Rating> {
  const map = new Map<string, Rating>();
  for (const [target, value] of values) {
    for (const [unit, rating] of unitsOf(task, target, value)) map.set(unit, rating);
  }
  return map;
}

/** Per target, the value `rule` gives over `opinions`' values (one value: itself). */
export function agreedValues(
  task: StatsTask,
  opinions: readonly StatsOpinion[],
): Map<string, Value> {
  const byTarget = new Map<string, Value[]>();
  for (const o of opinions) {
    if (o.value === undefined) continue;
    const list = byTarget.get(o.target);
    if (list) list.push(o.value);
    else byTarget.set(o.target, [o.value]);
  }
  const out = new Map<string, Value>();
  for (const [target, values] of byTarget) {
    const value = consensusValue(task, values);
    if (value !== undefined) out.set(target, value);
  }
  return out;
}

export const sameValue = (task: StatsTask, target: string, a: Value, b: Value): boolean => {
  const x = unitsOf(task, target, a);
  const y = new Map(unitsOf(task, target, b));
  return x.length === y.size && x.every(([unit, rating]) => y.get(unit) === rating);
};

/** The comparisons of a task compared from bodies between live readers (or a known answer). */
function livePairs(
  task: StatsTask,
  pairs: readonly PairComparison[],
  live: ReadonlySet<string>,
): PairComparison[] {
  return pairs.filter(
    (p) => p.task === task.id && live.has(key(p.target, p.a)) && live.has(key(p.target, p.b)),
  );
}

/** The figures of pooled comparisons: overlaps or distances, as the task compares. */
function comparedFigures(task: StatsTask, list: readonly PairComparison[]): Figure[] {
  return task.kind === "overlap"
    ? overlapFigures(list.flatMap((p) => (p.overlaps ?? []).filter((o) => o.a + o.b > 0)))
    : distanceFigures(list.flatMap((p) => p.distances ?? []));
}

/**
 * Each reader against the known answers (or, with `against`, other opinions under that reader
 * key: the corrections), and every reader pooled: answers against the rule's value over a
 * target's known answers, shapes and types compared from bodies by their overlap or distance,
 * masks by the comparisons read so far (their voxels are read on request).
 */
export function knownFigures(
  task: StatsTask,
  readings: readonly StatsOpinion[],
  references: readonly StatsOpinion[],
  input: StatsInput,
  against: string = REFERENCE,
): { byReader: Map<string, Figure[]>; pooled: Figure[] } {
  const byReader = new Map<string, Figure[]>();
  if (references.length === 0 || readings.length === 0) return { byReader, pooled: [] };
  const readers = [...new Set(readings.map((o) => o.reader))].sort();
  if (ANSWERS.has(task.kind)) {
    const reference = unitMap(task, agreedValues(task, references));
    const allReader = new Map<string, Rating>();
    const allKnown = new Map<string, Rating>();
    for (const reader of readers) {
      const own = unitMap(
        task,
        readings.flatMap((o) =>
          o.reader === reader && o.value !== undefined ? [[o.target, o.value] as const] : [],
        ),
      );
      const figures = answerPair(task, own, reference);
      if ((figures[0]?.items ?? 0) > 0) byReader.set(reader, figures);
      for (const [unit, rating] of own) {
        const answer = reference.get(unit);
        if (answer === undefined) continue;
        allReader.set(key(unit, reader), rating);
        allKnown.set(key(unit, reader), answer);
      }
    }
    return { byReader, pooled: answerPair(task, allReader, allKnown) };
  }
  if (task.kind === "shape") {
    const units = new Map<string, Overlap[]>();
    for (const { a, b, units: found } of shapeOverlaps([...readings, ...references]).values()) {
      if (a !== against && b !== against) continue;
      const reader = a === against ? b : a;
      units.set(reader, [...(units.get(reader) ?? []), ...found]);
    }
    for (const [reader, found] of units) byReader.set(reader, overlapFigures(found));
    return { byReader, pooled: overlapFigures([...units.values()].flat()) };
  }
  if (task.kind === "overlap" || task.kind === "distance") {
    const live = new Set([...readings, ...references].map((o) => key(o.target, o.reader)));
    const compared = livePairs(task, input.pairs, live).filter(
      (p) => p.a === against || p.b === against,
    );
    const lists = new Map<string, PairComparison[]>();
    for (const p of compared) {
      const reader = p.a === against ? p.b : p.a;
      lists.set(reader, [...(lists.get(reader) ?? []), p]);
    }
    for (const [reader, list] of lists) byReader.set(reader, comparedFigures(task, list));
    return { byReader, pooled: lists.size > 0 ? comparedFigures(task, compared) : [] };
  }
  if (task.kind === "mask") {
    const live = new Set([...readings, ...references].map((o) => key(o.target, o.reader)));
    const units = new Map<string, Overlap[]>();
    for (const m of input.masks) {
      if (m.task !== task.id || (m.a !== against && m.b !== against)) continue;
      if (!live.has(key(m.target, m.a)) || !live.has(key(m.target, m.b))) continue;
      const reader = m.a === against ? m.b : m.a;
      units.set(reader, [...(units.get(reader) ?? []), m.overlap]);
    }
    for (const [reader, found] of units) byReader.set(reader, overlapFigures(found));
    return { byReader, pooled: units.size > 0 ? overlapFigures([...units.values()].flat()) : [] };
  }
  return { byReader, pooled: [] };
}

/**
 * Each reader against themselves: their second readings of hidden repeat items against their
 * first readings of the same items. Answers by agreement, shapes by their matching overlap,
 * types compared from bodies by overlap or distance, masks by Dice once Compare masks has read
 * them (the second reading under `againKey` of its reader's).
 */
function repeatFigures(
  task: StatsTask,
  readings: readonly StatsOpinion[],
  repeats: readonly StatsOpinion[],
  input: StatsInput,
): ReaderFigures[] {
  if (repeats.length === 0) return [];
  const readers = [...new Set(repeats.map((o) => o.reader))].sort();
  const kept = (figures: Figure[]) => (figures[0]?.items ?? 0) > 0;
  if (ANSWERS.has(task.kind)) {
    const answers = (list: readonly StatsOpinion[], reader: string) =>
      unitMap(
        task,
        list.flatMap((o) =>
          o.reader === reader && o.value !== undefined ? [[o.target, o.value] as const] : [],
        ),
      );
    return readers.flatMap((reader) => {
      const figures = answerPair(task, answers(readings, reader), answers(repeats, reader));
      return kept(figures) ? [{ reader, figures }] : [];
    });
  }
  // The first readings of the items each reader read again, and the second under `againKey`.
  const again = new Set(repeats.map((o) => key(o.target, o.reader)));
  const firsts = readings.filter((o) => again.has(key(o.target, o.reader)));
  const seconds = repeats.map((o) => ({ ...o, reader: againKey(o.reader) }));
  const live = new Set([...firsts, ...seconds].map((o) => key(o.target, o.reader)));
  const own = (reader: string, a: string, b: string) =>
    (a === reader && b === againKey(reader)) || (b === reader && a === againKey(reader));
  return readers.flatMap((reader) => {
    let figures: Figure[] = [];
    if (task.kind === "shape") {
      const units = [...shapeOverlaps([...firsts, ...seconds]).values()]
        .filter(({ a, b }) => own(reader, a, b))
        .flatMap(({ units: found }) => found);
      figures = units.length > 0 ? overlapFigures(units) : [];
    } else if (task.kind === "overlap" || task.kind === "distance") {
      const list = livePairs(task, input.pairs, live).filter((p) => own(reader, p.a, p.b));
      figures = list.length > 0 ? comparedFigures(task, list) : [];
    } else if (task.kind === "mask") {
      const units = input.masks
        .filter(
          (m) =>
            m.task === task.id &&
            own(reader, m.a, m.b) &&
            live.has(key(m.target, m.a)) &&
            live.has(key(m.target, m.b)),
        )
        .map((m) => m.overlap);
      figures = units.length > 0 ? overlapFigures(units) : [];
    }
    return kept(figures) ? [{ reader, figures }] : [];
  });
}

/** Each processor against the human readers of the same items. */
function processorFigures(
  task: StatsTask,
  readings: readonly StatsOpinion[],
  consensus: readonly StatsOpinion[],
  input: StatsInput,
): ReaderFigures[] {
  const processors = [...new Set(readings.map((o) => o.reader).filter(isProcessor))].sort();
  const humans = readings.filter((o) => isHuman(o.reader));
  if (processors.length === 0 || humans.length === 0) return [];
  const out: ReaderFigures[] = [];
  if (ANSWERS.has(task.kind)) {
    // The recorded consensus where there is one, else the rule over the humans' answers.
    const agreed = agreedValues(task, humans);
    for (const o of consensus) if (o.value !== undefined) agreed.set(o.target, o.value);
    const human = unitMap(task, agreed);
    for (const processor of processors) {
      const own = unitMap(
        task,
        readings.flatMap((o) =>
          o.reader === processor && o.value !== undefined ? [[o.target, o.value] as const] : [],
        ),
      );
      const figures = answerPair(task, own, human);
      if ((figures[0]?.items ?? 0) > 0) out.push({ reader: processor, figures });
    }
    return out;
  }
  if (task.kind === "shape") {
    const units = new Map<string, Overlap[]>();
    for (const { a, b, units: found } of shapeOverlaps(readings).values()) {
      const processor = isProcessor(a) && isHuman(b) ? a : isProcessor(b) && isHuman(a) ? b : null;
      if (processor) units.set(processor, [...(units.get(processor) ?? []), ...found]);
    }
    for (const processor of processors) {
      const found = units.get(processor);
      if (found && found.length > 0)
        out.push({ reader: processor, figures: overlapFigures(found) });
    }
    return out;
  }
  if (task.kind === "overlap" || task.kind === "distance") {
    const live = new Set(readings.map((o) => key(o.target, o.reader)));
    const compared = livePairs(task, input.pairs, live);
    for (const processor of processors) {
      const list = compared.filter(
        (p) => (p.a === processor && isHuman(p.b)) || (p.b === processor && isHuman(p.a)),
      );
      if (list.length > 0) out.push({ reader: processor, figures: comparedFigures(task, list) });
    }
    return out;
  }
  if (task.kind === "mask") {
    const live = new Set(readings.map((o) => key(o.target, o.reader)));
    for (const processor of processors) {
      const units = input.masks
        .filter(
          (m) =>
            m.task === task.id &&
            m.b !== "" &&
            live.has(key(m.target, m.a)) &&
            live.has(key(m.target, m.b)) &&
            ((m.a === processor && isHuman(m.b)) || (m.b === processor && isHuman(m.a))),
        )
        .map((m) => m.overlap);
      if (units.length > 0) out.push({ reader: processor, figures: overlapFigures(units) });
    }
  }
  return out;
}

/**
 * A mask reading's Dice with the proposal it was made from, once "Compare masks" read both: their
 * overlaps over every label pooled.
 */
function maskDice(
  adoption: ResearchInput["adoptions"][number],
  masks: readonly MaskOverlap[],
): number | undefined {
  const sum = { a: 0, b: 0, both: 0 };
  let found = false;
  for (const m of masks) {
    if (m.task !== adoption.task || m.target !== adoption.target || m.frame !== adoption.frame) {
      continue;
    }
    const forward = m.a === adoption.reader && m.b === adoption.processor;
    const backward = m.a === adoption.processor && m.b === adoption.reader;
    if (!forward && !backward) continue;
    found = true;
    sum.a += forward ? m.overlap.a : m.overlap.b;
    sum.b += forward ? m.overlap.b : m.overlap.a;
    sum.both += m.overlap.both;
  }
  return found ? (dice(sum) ?? undefined) : undefined;
}

function adoptionStats(
  task: StatsTask,
  found: readonly ResearchInput["adoptions"][number][],
  masks: readonly MaskOverlap[],
): AdoptionStats | undefined {
  if (found.length === 0) return undefined;
  const adoptions =
    task.kind === "mask"
      ? found.map((a) => {
          const measured = a.dice ?? maskDice(a, masks);
          return measured === undefined ? a : { ...a, dice: measured };
        })
      : found;
  const measured = adoptions.filter((a) => a.same !== undefined || a.dice !== undefined);
  const dices = adoptions.flatMap((a) => (a.dice === undefined ? [] : [a.dice]));
  return {
    readings: adoptions.length,
    unchanged: measured.filter((a) => a.same === true || (a.dice ?? 0) >= 0.999).length,
    measured: measured.length,
    dice: dices.length === 0 ? null : dices.reduce((sum, d) => sum + d, 0) / dices.length,
  };
}

/** The share of `matches` that are true, as a figure. */
const share = (matches: readonly boolean[]): Figure => ({
  measure: "percent",
  value: matches.length === 0 ? null : matches.filter(Boolean).length / matches.length,
  items: matches.length,
});

function confidenceLevels(
  task: StatsTask,
  research: ResearchInput,
  readings: readonly StatsOpinion[],
  consensus: readonly StatsOpinion[],
  references: readonly StatsOpinion[],
  filters: Filters,
): ConfidenceLevel[] {
  const levels = research.levels.find((l) => l.task === task.id)?.levels;
  if (!levels) return [];
  const byId = new Map(readings.map((o) => [o.id, o]));
  const ratings = research.confidence.filter(
    (r) =>
      r.task === task.id && byId.has(r.reading) && (!filters.reader || r.reader === filters.reader),
  );
  if (ratings.length === 0) return [];
  const categorical = task.kind === "nominal" || task.kind === "ordinal" || task.kind === "set";
  // The consensus per target, as the readers' figures take it: recorded, else the rule over two
  // or more readers' answers.
  const agreed = new Map<string, Value>();
  if (categorical) {
    const byTarget = new Map<string, Value[]>();
    for (const o of readings) {
      if (o.value === undefined) continue;
      byTarget.set(o.target, [...(byTarget.get(o.target) ?? []), o.value]);
    }
    for (const [target, values] of byTarget) {
      const value = values.length >= 2 ? consensusValue(task, values) : undefined;
      if (value !== undefined) agreed.set(target, value);
    }
    for (const o of consensus) if (o.value !== undefined) agreed.set(o.target, o.value);
  }
  const known = categorical ? agreedValues(task, references) : new Map<string, Value>();
  return levels.flatMap((level) => {
    const rated = ratings
      .filter((r) => r.level === level)
      .map((r) => byId.get(r.reading) as StatsOpinion);
    if (rated.length === 0) return [];
    const against = (values: ReadonlyMap<string, Value>) =>
      share(
        rated.flatMap((o) => {
          const other = values.get(o.target);
          return o.value === undefined || other === undefined
            ? []
            : [sameValue(task, o.target, o.value, other)];
        }),
      );
    const withConsensus = categorical ? against(agreed) : undefined;
    const withKnown = categorical && known.size > 0 ? against(known) : undefined;
    return [
      {
        level,
        readings: rated.length,
        ...(withConsensus && withConsensus.items > 0 && { consensus: withConsensus }),
        ...(withKnown && withKnown.items > 0 && { known: withKnown }),
      },
    ];
  });
}

/** Every task's human–AI figures under `filters`; tasks with none are left out. */
export function humanAiStats(input: StatsInput, filters: Filters): HumanAiTask[] {
  const research = input.research;
  if (!research) return [];
  const seriesModality = new Map(input.dataset.series.map((row) => [row.id, row.modality]));
  const kept = (o: StatsOpinion) =>
    (!filters.site || o.site === filters.site) &&
    (!filters.modality || (o.series !== null && seriesModality.get(o.series) === filters.modality));
  const out: HumanAiTask[] = [];
  for (const task of input.tasks) {
    if (filters.task && task.id !== filters.task) continue;
    if (filters.modality && task.modality !== filters.modality) continue;
    const opinions = input.opinions.filter((o) => o.task === task.id && kept(o));
    const readings = opinions.filter((o) => !o.consensus && inRange(o, filters));
    const consensus = opinions.filter((o) => o.consensus);
    const references = research.references.filter((o) => o.task === task.id && kept(o));
    const visible = (reader: string) => !filters.reader || reader === filters.reader;

    const read = new Set(readings.map((o) => key(o.target, o.reader)));
    const adoption = adoptionStats(
      task,
      research.adoptions.filter(
        (a) =>
          a.task === task.id &&
          visible(a.reader) &&
          read.has(key(a.target, a.reader)) &&
          (filters.from === undefined || a.date >= filters.from) &&
          (filters.to === undefined || a.date < filters.to + 86_400_000),
      ),
      input.masks,
    );
    const proposals = (research.dismissals ?? []).filter((d) => d.task === task.id);
    const dismissal: DismissalStats | undefined =
      proposals.length === 0 || !proposals.some((d) => d.readers > 0)
        ? undefined
        : {
            proposals: proposals.length,
            dismissed: proposals.filter((d) => d.readers > 0).length,
            readers: proposals.reduce((sum, d) => sum + d.readers, 0),
          };
    const processors = processorFigures(task, readings, consensus, input).filter(
      ({ reader }) => visible(reader) || (filters.reader !== undefined && isHuman(filters.reader)),
    );
    const known = knownFigures(task, readings, references, input);
    const knownRows = [...known.byReader]
      .filter(([reader]) => visible(reader))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([reader, figures]) => ({ reader, figures }));

    const arms: ArmStats[] = [];
    const { reader: _, ...everyReader } = filters;
    const design = research.arms.find((a) => a.task === task.id);
    if (design) {
      for (const offered of [true, false]) {
        const targets = new Set(
          design.targets.filter((t) => t.offered === offered).map((t) => t.target),
        );
        const armOpinions = opinions.filter((o) => targets.has(o.target));
        const armReadings = armOpinions.filter((o) => !o.consensus && inRange(o, filters));
        if (armReadings.length === 0) continue;
        const armReferences = references.filter((o) => targets.has(o.target));
        arms.push({
          offered,
          targets: new Set(armReadings.map((o) => o.target)).size,
          readings: armReadings.length,
          group: taskStats(task, armOpinions, input, everyReader).group,
          known: knownFigures(task, armReadings, armReferences, input).pooled,
        });
      }
    }
    const confidence = confidenceLevels(task, research, readings, consensus, references, filters);
    const knownTargets = new Set(references.map((o) => o.target)).size;
    const repeats = (research.repeats ?? []).filter(
      (o) => o.task === task.id && kept(o) && inRange(o, filters) && visible(o.reader),
    );
    const repeat = repeatFigures(task, readings, repeats, input);
    const repeatTargets = new Set(repeats.map((o) => o.target)).size;
    if (
      adoption ||
      dismissal ||
      processors.length > 0 ||
      knownRows.length > 0 ||
      arms.length > 0 ||
      confidence.length > 0 ||
      repeat.length > 0
    ) {
      out.push({
        task: task.id,
        ...(adoption && { adoption }),
        ...(dismissal && { dismissal }),
        processors,
        known: knownRows,
        knownTargets,
        repeat,
        repeatTargets,
        arms,
        confidence,
      });
    }
  }
  return out;
}
