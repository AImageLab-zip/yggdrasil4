/**
 * Labels drawn on shapes (spec §6, §12; specs 1.69.0 `labelsOnShapes`, on unless a task turns them
 * off since 1.70.0): a closed shape's label at its centre, as a short text. The task's config sets
 * the default for every reader; each reader
 * may turn them on or off for themselves, a preference of this browser (never data: no patient's
 * text is stored), remembered across reloads and projects.
 */
import type { Task } from "@yggdrasil/specs";
import { useSyncExternalStore } from "react";

/** The shape types whose shapes enclose an area, where a label sits inside. */
const CLOSED_TYPES: ReadonlySet<string> = new Set([
  "ygg.geometry.polygon",
  "ygg.geometry.freehand",
  "ygg.geometry.box",
  "ygg.geometry.ellipse",
  "ygg.geometry.oriented-box",
]);

/** Whether `task`'s shapes are closed, so their labels may show on them. */
export function closedShapeTask(task: Task): boolean {
  return CLOSED_TYPES.has(task.type.split("@")[0] ?? "");
}

/** The task's own default: on for closed shapes, unless its config's `labelsOnShapes` is false. */
export function labelsOnShapesByDefault(task: Task): boolean {
  return (
    closedShapeTask(task) &&
    (task.config as { labelsOnShapes?: unknown } | undefined)?.labelsOnShapes !== false
  );
}

/** Whether `task`'s shapes show their labels: the reader's choice, else the task's default. */
export function showsLabelsOnShapes(task: Task, reader: boolean | null): boolean {
  return closedShapeTask(task) && (reader ?? labelsOnShapesByDefault(task));
}

/** A code-like ID: one to four digits or capital letters (FDI "11", vertebra "L1", "T12"). */
const CODE = /^[0-9A-Z][0-9A-Z.]{0,3}$/;
/** The longest text drawn on a shape. */
const MAX_LENGTH = 16;

/**
 * The text drawn on a shape of label `id` named `name`, so it fits inside the shape:
 * 1. a code-like ID (one to four digits or capital letters) as it is: "11" for "Tooth 11";
 * 2. else the name, when at most 16 characters;
 * 3. else the ID, when at most 16 characters and shorter than the name;
 * 4. else the name cut to 16 characters, ending in "…".
 */
export function shapeCaption(id: string, name: string): string {
  if (CODE.test(id)) return id;
  if (name.length <= MAX_LENGTH) return name;
  if (id.length <= MAX_LENGTH && id.length < name.length) return id;
  return `${name.slice(0, MAX_LENGTH - 1)}…`;
}

const KEY = "ygg-labels-on-shapes";
const listeners = new Set<() => void>();

function read(): boolean | null {
  try {
    const value = localStorage.getItem(KEY);
    return value === "on" ? true : value === "off" ? false : null;
  } catch {
    return null;
  }
}

let choice = read();

/** The reader's choice: true (shown), false (hidden) or null (each task's default). */
export function readerLabelsOnShapes(): boolean | null {
  return choice;
}

/** Sets the reader's choice (null: back to each task's default). */
export function setReaderLabelsOnShapes(next: boolean | null): void {
  if (next === choice) return;
  choice = next;
  try {
    if (next === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next ? "on" : "off");
  } catch {
    // Storage refused (a private window): the choice lasts for this page's life.
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The reader's choice, kept current. */
export function useReaderLabelsOnShapes(): boolean | null {
  return useSyncExternalStore(subscribe, readerLabelsOnShapes, readerLabelsOnShapes);
}
