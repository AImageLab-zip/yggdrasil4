/**
 * The colours a reader chose for a project's labels, in place of the manifest's: a preference of
 * this device (like the brush), kept in localStorage by project, task and label ID, with no patient
 * data. Other readers keep the manifest's colours; review mode's per-reader colours still win.
 */
import type { ShapeLabel } from "@yggdrasil/plugin-api";
import { useSyncExternalStore } from "react";

/** A project's chosen colours: label ID to `#RRGGBB`, by task ID. */
export type LabelColours = Readonly<Record<string, Readonly<Record<string, string>>>>;

const KEY = "ygg-label-colours";
const COLOUR = /^#[0-9A-F]{6}$/;
const NONE: LabelColours = {};

type Stored = Record<string, Record<string, Record<string, string>>>;

/** What this page keeps when storage refuses a write (private mode): until it is reloaded. */
let unstored: Stored | undefined;

/** Everything stored, or nothing when it is unreadable or storage is refused. */
function read(): Stored {
  if (unstored) return unstored;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return value !== null && typeof value === "object" ? (value as Stored) : {};
  } catch {
    return {};
  }
}

const listeners = new Set<() => void>();
/** Snapshots by project, so a project's object stays the same until its colours change. */
const snapshots = new Map<string, LabelColours>();

function changed() {
  snapshots.clear();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab of this device chose a colour.
  const onStorage = (event: StorageEvent) => event.key === KEY && changed();
  globalThis.addEventListener?.("storage", onStorage);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener?.("storage", onStorage);
  };
}

/** The project's chosen colours, valid ones only. */
export function labelColours(projectId: string): LabelColours {
  const known = snapshots.get(projectId);
  if (known) return known;
  const project = read()[projectId];
  const colours: Record<string, Record<string, string>> = {};
  for (const [taskId, labels] of Object.entries(project ?? {})) {
    if (labels === null || typeof labels !== "object") continue;
    const valid = Object.entries(labels).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && COLOUR.test(entry[1]),
    );
    if (valid.length > 0) colours[taskId] = Object.fromEntries(valid);
  }
  const snapshot = Object.keys(colours).length > 0 ? colours : NONE;
  snapshots.set(projectId, snapshot);
  return snapshot;
}

/** Chooses a label's colour on this device, or goes back to the manifest's (`undefined`). */
export function setLabelColour(
  projectId: string,
  taskId: string,
  labelId: string,
  colour: string | undefined,
): void {
  const stored = read();
  const project = { ...stored[projectId] };
  const task = { ...project[taskId] };
  if (colour === undefined) delete task[labelId];
  else task[labelId] = colour.toUpperCase();
  if (Object.keys(task).length > 0) project[taskId] = task;
  else delete project[taskId];
  if (Object.keys(project).length > 0) stored[projectId] = project;
  else delete stored[projectId];
  try {
    localStorage.setItem(KEY, JSON.stringify(stored));
  } catch {
    unstored = stored;
  }
  changed();
}

/** The project's chosen colours, re-rendering when they change. */
export function useLabelColours(projectId: string): LabelColours {
  return useSyncExternalStore(subscribe, () => labelColours(projectId));
}

/** A task's labels with the colours chosen on this device. */
export function withColours(
  labels: readonly ShapeLabel[],
  chosen: Readonly<Record<string, string>> | undefined,
): readonly ShapeLabel[] {
  if (!chosen) return labels;
  return labels.map((label) => {
    const color = chosen[label.id];
    return color && color !== label.color ? { ...label, color } : label;
  });
}
