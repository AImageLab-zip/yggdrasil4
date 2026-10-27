/**
 * Readers against the corrections, per task with a correction stage (spec §6): how often each
 * item's correction changed its readers' answers, and how each reader agrees with the
 * corrections (answers on their scale, types compared from bodies by overlap or distance, masks
 * by Dice once "Compare masks" read them). A correction is no independent opinion, so the
 * agreement between annotators leaves it out; this is where it counts. Pure, like `compute.ts`.
 */
import {
  CORRECTION,
  type Figure,
  type Filters,
  inRange,
  type StatsInput,
  type StatsOpinion,
} from "./compute.ts";
import { agreedValues, knownFigures, type ReaderFigures, sameValue } from "./humanAi.ts";

export interface CorrectionTask {
  readonly task: string;
  /** Items with a correction. */
  readonly targets: number;
  /** Readings of those items. */
  readonly readings: number;
  /**
   * Answers: of the readings with an answer to compare (`measured`), those the correction
   * changed; `null` for other kinds.
   */
  readonly changed: number | null;
  readonly measured: number;
  /** Each reader against the corrections of the items they read. */
  readonly readers: readonly ReaderFigures[];
  /** Every reader together against the corrections. */
  readonly pooled: readonly Figure[];
}

const ANSWERS = new Set(["nominal", "ordinal", "set", "interval"]);

/** Every task's readers-against-corrections figures under `filters`; tasks with none left out. */
export function correctionStats(input: StatsInput, filters: Filters): CorrectionTask[] {
  const corrections = input.corrections ?? [];
  if (corrections.length === 0) return [];
  const seriesModality = new Map(input.dataset.series.map((row) => [row.id, row.modality]));
  const kept = (o: StatsOpinion) =>
    (!filters.site || o.site === filters.site) &&
    (!filters.modality || (o.series !== null && seriesModality.get(o.series) === filters.modality));
  const out: CorrectionTask[] = [];
  for (const task of input.tasks) {
    if (!task.correction) continue;
    if (filters.task && task.id !== filters.task) continue;
    if (filters.modality && task.modality !== filters.modality) continue;
    const finals = corrections.filter((o) => o.task === task.id && kept(o));
    if (finals.length === 0) continue;
    const corrected = new Set(finals.map((o) => o.target));
    const readings = input.opinions.filter(
      (o) =>
        o.task === task.id &&
        !o.consensus &&
        // Members' readings: processors' proposals are no reading a correction corrects.
        !o.reader.startsWith("processor:") &&
        corrected.has(o.target) &&
        kept(o) &&
        inRange(o, filters) &&
        (!filters.reader || o.reader === filters.reader),
    );
    if (readings.length === 0) continue;
    let changed: number | null = null;
    let measured = 0;
    if (ANSWERS.has(task.kind)) {
      const final = agreedValues(task, finals);
      changed = 0;
      for (const o of readings) {
        const value = final.get(o.target);
        if (o.value === undefined || value === undefined) continue;
        measured += 1;
        if (!sameValue(task, o.target, o.value, value)) changed += 1;
      }
    }
    const { byReader, pooled } = knownFigures(task, readings, finals, input, CORRECTION);
    out.push({
      task: task.id,
      targets: new Set(readings.map((o) => o.target)).size,
      readings: readings.length,
      changed,
      measured,
      readers: [...byReader]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([reader, figures]) => ({ reader, figures })),
      pooled,
    });
  }
  return out;
}
