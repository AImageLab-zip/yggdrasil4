/**
 * Processor proposals a reader dismissed: hidden from their task panel on this device, a
 * preference like the label colours, kept in localStorage as annotation IDs only (no patient
 * data). The proposal itself stays on the server for everyone else and for the statistics.
 */
import { useSyncExternalStore } from "react";

const KEY = "ygg-dismissed-proposals";
/** The most IDs kept: the oldest go first. */
const LIMIT = 1000;

/** What this page keeps when storage refuses a write (private mode): until it is reloaded. */
let unstored: string[] | undefined;
let snapshot: ReadonlySet<string> | undefined;
const listeners = new Set<() => void>();

function read(): string[] {
  if (unstored) return unstored;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function changed() {
  snapshot = undefined;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab of this device dismissed one.
  const onStorage = (event: StorageEvent) => event.key === KEY && changed();
  globalThis.addEventListener?.("storage", onStorage);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener?.("storage", onStorage);
  };
}

/** The proposals dismissed on this device. */
export function dismissedProposals(): ReadonlySet<string> {
  snapshot ??= new Set(read());
  return snapshot;
}

/** Dismisses proposal `id` on this device, or brings it back (`dismissed` false). */
export function setDismissed(id: string, dismissed: boolean): void {
  const ids = read().filter((other) => other !== id);
  if (dismissed) ids.push(id);
  const kept = ids.slice(-LIMIT);
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
    unstored = undefined;
  } catch {
    unstored = kept;
  }
  changed();
}

export function useDismissedProposals(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, dismissedProposals, dismissedProposals);
}
