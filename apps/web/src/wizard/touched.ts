/**
 * What the admin has touched in the manifest draft, so that the steps show a problem only once
 * its field or item was edited or left (or once the admin reached Review), never on a list they
 * just opened or an item they just added.
 *
 * A touch is a JSON pointer. A deep touch (an edited value, a left item) shows the problems at
 * the pointer and inside what it points at; a shallow one (a list an item was removed from)
 * shows only the problems of that list itself, such as "add at least one".
 */
import type { DraftProblem } from "./manifest.ts";

/** Touched pointers; `true` for deep touches. */
export type Touched = ReadonlyMap<string, boolean>;

export const NOTHING_TOUCHED: Touched = new Map();

function segment(key: string | number): string {
  return String(key).replaceAll("~", "~0").replaceAll("/", "~1");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The touches of an edit from `before` to `after` (manifest texts): every value that existed
 * before and changed, deeply; lists and objects that lost members, shallowly. Values the edit
 * added (a new item, a new member) are not touched: they show their problems once edited or left.
 */
export function editTouches(before: string, after: string): Map<string, boolean> {
  const touches = new Map<string, boolean>();
  const walk = (a: unknown, b: unknown, pointer: string): void => {
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        walk(a[i], b[i], `${pointer}/${i}`);
      }
      if (b.length < a.length) touches.set(pointer, touches.get(pointer) ?? false);
      return;
    }
    if (isObject(a) && isObject(b)) {
      let lost = false;
      for (const [key, value] of Object.entries(a)) {
        if (key in b) walk(value, b[key], `${pointer}/${segment(key)}`);
        else lost = true;
      }
      if (lost) touches.set(pointer, touches.get(pointer) ?? false);
      return;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) touches.set(pointer, true);
  };
  const a = parse(before);
  const b = parse(after);
  // A draft that was not JSON, or became so, is touched as a whole.
  if (a === undefined || b === undefined) touches.set("", true);
  else walk(a, b, "");
  return touches;
}

/** `touched` with `more` added; a deep touch wins over a shallow one. */
export function addTouches(touched: Touched, more: ReadonlyMap<string, boolean>): Touched {
  let changed = false;
  const next = new Map(touched);
  for (const [pointer, deep] of more) {
    const was = next.get(pointer);
    if (was === true || was === deep) continue;
    next.set(pointer, deep);
    changed = true;
  }
  return changed ? next : touched;
}

/** Whether `problem` concerns something touched. */
export function isTouched(touched: Touched, problem: DraftProblem): boolean {
  for (const [pointer, deep] of touched) {
    if (problem.pointer === pointer) return true;
    if (deep && (pointer === "" || problem.pointer.startsWith(`${pointer}/`))) return true;
  }
  return false;
}

/** The problems a step shows: all of them once `all`, else those of touched fields and items. */
export function shownProblems(
  problems: readonly DraftProblem[],
  touched: Touched,
  all: boolean,
): readonly DraftProblem[] {
  if (all) return problems;
  // Refusals of an attempt to publish are always shown: the admin asked for them.
  return problems.filter(
    (p) => p.source === "server" || p.source === "uses" || isTouched(touched, p),
  );
}

/**
 * What focus left, for a `blur` event inside the step: each element with a `data-pointer` around
 * the element that lost focus that the newly focused one is outside of. Leaving an item touches
 * it deeply; leaving a list whose items have cards of their own (`data-pointer-deep="false"`)
 * touches only the list.
 */
export function leftPointers(
  target: EventTarget | null,
  next: EventTarget | null,
): Map<string, boolean> {
  const left = new Map<string, boolean>();
  let node = target instanceof Element ? target.closest("[data-pointer]") : null;
  while (node) {
    if (!(next instanceof Node && node.contains(next))) {
      const pointer = node.getAttribute("data-pointer");
      if (pointer !== null) left.set(pointer, node.getAttribute("data-pointer-deep") !== "false");
    }
    node = node.parentElement?.closest("[data-pointer]") ?? null;
  }
  return left;
}
