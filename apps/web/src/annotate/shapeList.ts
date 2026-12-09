/**
 * Whether the task panel lists every shape of a task (spec §12): collapsed by default, since an
 * image may hold dozens (a photograph's teeth); the selected shape and any in conflict are listed
 * either way. A layout preference of this browser, never data, remembered across reloads and
 * projects.
 */
import { useSyncExternalStore } from "react";

const KEY = "ygg-shape-list";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "open";
  } catch {
    return false;
  }
}

let open = read();

/** Whether the reader expanded the shape lists. */
export function shapeListOpen(): boolean {
  return open;
}

export function setShapeListOpen(next: boolean): void {
  if (next === open) return;
  open = next;
  try {
    if (next) localStorage.setItem(KEY, "open");
    else localStorage.removeItem(KEY);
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

/** The choice, kept current. */
export function useShapeListOpen(): boolean {
  return useSyncExternalStore(subscribe, shapeListOpen, shapeListOpen);
}
