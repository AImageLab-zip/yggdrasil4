/**
 * Per-key updates of a map held in React state, applied together at most every `ms`: a review or
 * upload of thousands of series reports each one, and a new map and render per report made the
 * page quadratic in the series count (owner, 27 Nov 2026).
 */
export function batchedMap<K, V>(
  apply: (update: (previous: ReadonlyMap<K, V>) => ReadonlyMap<K, V>) => void,
  ms = 200,
): { set: (key: K, value: V) => void; flush: () => void } {
  let pending = new Map<K, V>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (pending.size === 0) return;
    const batch = pending;
    pending = new Map();
    apply((previous) => {
      const next = new Map(previous);
      for (const [key, value] of batch) next.set(key, value);
      return next;
    });
  };
  return {
    set: (key, value) => {
      pending.set(key, value);
      timer ??= setTimeout(flush, ms);
    },
    flush,
  };
}
