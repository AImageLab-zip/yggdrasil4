/**
 * The workspace's autosave around the page's life and the keys' (WP-51, WP-52; `../autosave.ts`):
 * the annotation session (answers, shapes, shapes in progress), the labelmap store and the review
 * drafts keep their work on the device when the tab is hidden or goes away and before the keys
 * lock; saves waiting for a retry, and the background sync, run again when the connection comes
 * back.
 */
import { type Keeper, useAutosave } from "../autosave.ts";
import type { LabelmapStore } from "./labelmaps.ts";
import type { ReviewDrafts } from "./reviews.ts";
import type { AnnotationSession } from "./session.ts";
import type { DraftSync } from "./sync.ts";

/** The labelmap store as a keeper: masks are uploaded, never sent `keepalive`. */
function maskKeeper(store: LabelmapStore): Keeper {
  return {
    flushLocal: () => void store.keepLocal(),
    keepLocal: () => store.keepLocal(),
    unkept: () => store.unkept(),
    close: () => store.clear(),
    flush: (options) => (options?.keepalive ? Promise.resolve() : store.flush()),
  };
}

export function useAutosaveLifecycle(
  session: AnnotationSession,
  store: LabelmapStore,
  reviews: ReviewDrafts,
  sync: DraftSync,
  onOnline?: () => void,
): void {
  const [masks] = useMaskKeeper(store);
  useAutosave([session, masks, reviews, sync], onOnline);
}

const keepers = new WeakMap<LabelmapStore, Keeper>();

/** One keeper per store, so the hook's dependencies stay put. */
function useMaskKeeper(store: LabelmapStore): [Keeper] {
  let keeper = keepers.get(store);
  if (!keeper) {
    keeper = maskKeeper(store);
    keepers.set(store, keeper);
  }
  return [keeper];
}
