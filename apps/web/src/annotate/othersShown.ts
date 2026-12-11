/**
 * Whose work the reader is looking at, on a task that derives from any annotation (`derive:
 * "any"`, spec §6): the eye of an author's row in "Others' work" draws that member's submitted
 * shapes of the image on the viewer, read-only, until pressed again. Per image and author, for
 * the page's life: another image starts with none shown, and nothing is stored.
 */
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let shown: ReadonlySet<string> = new Set();

/** The key of one author's work on one target. */
export const shownKey = (targetId: string, authorId: string) => `${targetId}|${authorId}`;

/** Shows (or hides) `authorId`'s work on `targetId`. */
export function setOthersShown(targetId: string, authorId: string, on: boolean): void {
  const key = shownKey(targetId, authorId);
  if (shown.has(key) === on) return;
  const next = new Set(shown);
  if (on) next.add(key);
  else next.delete(key);
  shown = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const snapshot = () => shown;

/** The authors' work shown, as `shownKey`s, kept current. */
export function useOthersShown(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
