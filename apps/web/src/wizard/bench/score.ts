/**
 * The describe benchmark's scorer (architecture §40): how close a manifest the model drafted is to
 * the expected one. IDs, colours, guides and wording are free; what is scored is what the
 * description asked for:
 *
 * - `modalities`: the modality plugins (F1 over their refs);
 * - `tasks`: the tasks, matched by annotation type, then level and name (F1);
 * - `choices`: per expected task, its labels, options, scale levels or terms, matched by name
 *   (F1, averaged over the expected tasks that have any; a missing task scores 0);
 * - `setup`: per expected task, whether the matched task has the expected level, readers and
 *   correction stage (the share of those that agree; a missing task scores 0);
 * - `form`: the clinical form's fields, matched by type and name (F1).
 *
 * `overall` is their mean when the model's manifest passed the wizard's checks, else 0.
 */

type Json = Record<string, unknown>;

export interface Score {
  readonly valid: boolean;
  readonly modalities: number;
  readonly tasks: number;
  readonly choices: number;
  readonly setup: number;
  readonly form: number;
  readonly overall: number;
}

const ZERO: Score = {
  valid: false,
  modalities: 0,
  tasks: 0,
  choices: 0,
  setup: 0,
  form: 0,
  overall: 0,
};

const object = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Lowercase words without accents or punctuation; `tumour` and `tumor` alike. */
export function words(name: string): string[] {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/our\b/g, "or")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** How alike two names are, 0 to 1: equal, one's words within the other's, or word overlap. */
export function similarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.length === 0 || y.length === 0) return 0;
  if (x.join(" ") === y.join(" ")) return 1;
  const ys = new Set(y);
  const shared = new Set(x.filter((word) => ys.has(word))).size;
  const union = new Set([...x, ...y]).size;
  if (shared === Math.min(new Set(x).size, ys.size)) return 0.9;
  return shared / union;
}

const NAME_MATCH = 0.5;

/** F1 of `matched` pairs between `expected` and `produced` items; 1 when both are empty. */
export function f1(matched: number, expected: number, produced: number): number {
  if (expected === 0 && produced === 0) return 1;
  if (matched === 0) return 0;
  const precision = matched / produced;
  const recall = matched / expected;
  return (2 * precision * recall) / (precision + recall);
}

/** Greedy one-to-one matching by the highest `affinity` above 0. */
function match<A, B>(
  expected: readonly A[],
  produced: readonly B[],
  affinity: (a: A, b: B) => number,
): Map<number, number> {
  const pairs: [number, number, number][] = [];
  expected.forEach((a, i) => {
    produced.forEach((b, j) => {
      const value = affinity(a, b);
      if (value > 0) pairs.push([value, i, j]);
    });
  });
  pairs.sort((p, q) => q[0] - p[0]);
  const result = new Map<number, number>();
  const used = new Set<number>();
  for (const [, i, j] of pairs) {
    if (result.has(i) || used.has(j)) continue;
    result.set(i, j);
    used.add(j);
  }
  return result;
}

function nameScore(expected: readonly string[], produced: readonly string[]): number {
  const pairs = match(expected, produced, (a, b) => {
    const value = similarity(a, b);
    return value >= NAME_MATCH ? value : 0;
  });
  return f1(pairs.size, expected.length, produced.length);
}

/** A task's labels, options, scale levels or terms, by name. */
export function choices(task: Json): string[] {
  const config = object(task.config);
  for (const key of ["labels", "options", "scale", "terms"]) {
    const items = list(config[key]);
    if (items.length > 0) return items.map((item) => text(item.name) || text(item.label));
  }
  return [];
}

function taskAffinity(a: Json, b: Json): number {
  if (text(a.type) !== text(b.type)) return 0;
  return 1 + (a.level === b.level ? 1 : 0) + similarity(text(a.name), text(b.name));
}

function fieldAffinity(a: Json, b: Json): number {
  if (text(a.type) !== text(b.type)) return 0;
  const value = similarity(text(a.name), text(b.name));
  return value >= NAME_MATCH ? value : 0;
}

const mean = (values: readonly number[]) =>
  values.length === 0 ? 1 : values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Scores `produced` (the manifest the model validated, or undefined when it ended without one)
 * against `expected`. `valid`: whether `produced` passed the wizard's checks.
 */
export function score(expected: string, produced: string | undefined, valid: boolean): Score {
  if (produced === undefined) return ZERO;
  let mine: Json;
  try {
    mine = object(JSON.parse(produced));
  } catch {
    return ZERO;
  }
  const want = object(JSON.parse(expected));

  const wantRefs = list(want.modalities).map((m) => text(m.plugin));
  const myRefs = list(mine.modalities).map((m) => text(m.plugin));
  const modalities = f1(
    match(wantRefs, myRefs, (a, b) => (a === b ? 1 : 0)).size,
    wantRefs.length,
    myRefs.length,
  );

  const wantTasks = list(want.tasks);
  const myTasks = list(mine.tasks);
  const taskPairs = match(wantTasks, myTasks, taskAffinity);
  const tasks = f1(taskPairs.size, wantTasks.length, myTasks.length);

  const choiceScores: number[] = [];
  const setupScores: number[] = [];
  wantTasks.forEach((task, i) => {
    const j = taskPairs.get(i);
    const theirs = j === undefined ? undefined : myTasks[j];
    const wanted = choices(task);
    if (wanted.length > 0) choiceScores.push(theirs ? nameScore(wanted, choices(theirs)) : 0);
    if (!theirs) {
      setupScores.push(0);
      return;
    }
    const checks = [
      task.level === theirs.level,
      (task.readers ?? 1) === (theirs.readers ?? 1),
      (task.correction ?? false) === (theirs.correction ?? false),
    ];
    setupScores.push(checks.filter(Boolean).length / checks.length);
  });

  const wantFields = list(object(want.structure).clinicalForm);
  const myFields = list(object(mine.structure).clinicalForm);
  const form = f1(
    match(wantFields, myFields, fieldAffinity).size,
    wantFields.length,
    myFields.length,
  );

  const parts = {
    modalities,
    tasks,
    choices: mean(choiceScores),
    setup: mean(setupScores),
    form,
  };
  return {
    valid,
    ...parts,
    overall: valid ? mean(Object.values(parts)) : 0,
  };
}
