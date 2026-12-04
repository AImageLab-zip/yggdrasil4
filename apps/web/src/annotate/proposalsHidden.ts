/**
 * The reader's "Hide processor proposals" choice (spec §6): every processor proposal leaves the
 * task panel (one line with their count stays, to show them again) and their masks leave the
 * viewer. A preference of this device, not data: it is remembered across reloads and projects.
 * Dismissed proposals keep their own place, whatever this says.
 */
import { useSyncExternalStore } from "react";

const KEY = "ygg-proposals-hidden";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

let hidden = read();

/** Whether the reader hid every processor proposal. */
export function proposalsHidden(): boolean {
  return hidden;
}

export function setProposalsHidden(next: boolean): void {
  if (next === hidden) return;
  hidden = next;
  try {
    if (next) localStorage.setItem(KEY, "1");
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
export function useProposalsHidden(): boolean {
  return useSyncExternalStore(subscribe, proposalsHidden, proposalsHidden);
}
