import type { Condition, Scalar, Target } from "@yggdrasil/specs";
import type { ConditionValue, TaskLevel } from "./annotation-type.ts";

/** The IDs of a target and its ancestors. A region-level target is an annotation. */
export interface TargetPath {
  readonly patient?: string;
  readonly study?: string;
  readonly series?: string;
  readonly asset?: string;
  readonly annotation?: string;
}

/** A task, or a clinical form field (form fields have no level: they are patient-level). */
export interface ShowIfItem {
  readonly id: string;
  readonly level?: TaskLevel;
  readonly required?: boolean;
  readonly showIf?: Condition;
}

/**
 * The current reader's answer to item `id` on exactly `target`, as the type's `conditionValue`
 * gives it, or `undefined` when unanswered. With several readers, each reader's own answers count.
 */
export type AnswerLookup = (id: string, target: Target) => ConditionValue | undefined;

const KINDS = ["patient", "study", "series", "asset", "annotation"] as const;
const kindOf = (level: TaskLevel = "patient") => (level === "region" ? "annotation" : level);

/** True when `condition` holds; `eq` and `in` are false when the referenced item is unanswered. */
export function evaluateCondition(
  condition: Condition,
  value: (ref: string) => ConditionValue | undefined,
): boolean {
  const matches = (wanted: readonly Scalar[]) => {
    const answer = value((condition as { ref: string }).ref);
    if (answer === undefined) return false;
    // A multiple choice matches when its selection contains a wanted option.
    return typeof answer === "object"
      ? answer.some((id) => wanted.includes(id))
      : wanted.includes(answer);
  };
  switch (condition.op) {
    case "eq":
      return matches([condition.value]);
    case "in":
      return matches(condition.values);
    case "and":
      return condition.args.every((arg) => evaluateCondition(arg, value));
    case "or":
      return condition.args.some((arg) => evaluateCondition(arg, value));
    case "not":
      return !evaluateCondition(condition.arg, value);
  }
}

/**
 * Show-if over one list (the tasks, or the fields of one form; `specs/README.md`, Show-if
 * conditions). A reference reads the referenced item on the same target, or on the target's
 * nearest ancestor at that item's level. A hidden item is not required, and counts as unanswered
 * for the conditions of others, so hiding cascades.
 */
export class ShowIf {
  readonly #items: ReadonlyMap<string, ShowIfItem>;
  readonly #answer: AnswerLookup;

  constructor(items: readonly ShowIfItem[], answer: AnswerLookup) {
    this.#items = new Map(items.map((item) => [item.id, item]));
    this.#answer = answer;
  }

  /** Whether item `id` is shown on the target `path` leads to (its own level picks the target). */
  visible(id: string, path: TargetPath): boolean {
    return this.#visible(id, path, new Set());
  }

  /** Whether item `id` must be answered there: required and shown. */
  required(id: string, path: TargetPath): boolean {
    return (this.#items.get(id)?.required ?? false) && this.visible(id, path);
  }

  #visible(id: string, path: TargetPath, visiting: Set<string>): boolean {
    const item = this.#items.get(id);
    const at = item && scope(path, item.level);
    if (!at) return false;
    if (!item.showIf) return true;
    // Manifests are checked for cycles; this guard only keeps a bad one from recursing forever.
    if (visiting.has(id)) return false;
    visiting.add(id);
    const shown = evaluateCondition(item.showIf, (ref) => {
      const referenced = this.#items.get(ref);
      const target = referenced && scope(at, referenced.level);
      if (!target || !this.#visible(ref, target, visiting)) return undefined;
      const kind = kindOf(referenced.level);
      return this.#answer(ref, { kind, id: target[kind] as string });
    });
    visiting.delete(id);
    return shown;
  }
}

/** `path` cut down to the target of `level`, or `undefined` if the path does not reach it. */
function scope(path: TargetPath, level: TaskLevel | undefined): TargetPath | undefined {
  const kind = kindOf(level);
  if (path[kind] === undefined) return undefined;
  const depth = KINDS.indexOf(kind);
  return Object.fromEntries(
    KINDS.slice(0, depth + 1).flatMap((k) => (path[k] ? [[k, path[k]]] : [])),
  );
}
