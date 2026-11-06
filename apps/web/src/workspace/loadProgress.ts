/**
 * The bytes a series' viewer has read (downloaded and decrypted) of the series, for the loading
 * tree's bar (`LoadProgressContext` of `@yggdrasil/ui`). Counts what reads return, capped at the
 * series' plaintext size; listeners hear at most once per frame.
 */
import type { LoadProgress, LoadProgressSource } from "@yggdrasil/ui";

export interface LoadCounter extends LoadProgressSource {
  /** Counts `bytes` more read. */
  add(bytes: number): void;
}

const nextFrame = (run: () => void): void => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else setTimeout(run, 16);
};

export function loadCounter(
  total: number,
  describe: (progress: LoadProgress) => string,
): LoadCounter {
  const listeners = new Set<() => void>();
  let current: LoadProgress | undefined = total > 0 ? { loaded: 0, total } : undefined;
  let loaded = 0;
  let pending = false;
  const publish = () => {
    pending = false;
    current = { loaded: Math.min(loaded, total), total };
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => current,
    describe,
    add(bytes) {
      if (total <= 0 || loaded >= total) return;
      loaded += bytes;
      if (!pending) {
        pending = true;
        nextFrame(publish);
      }
    },
  };
}
