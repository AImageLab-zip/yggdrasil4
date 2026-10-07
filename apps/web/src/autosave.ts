/**
 * Autosave around the page's life and the keys' (WP-51, WP-52; CLAUDE.md's autosave invariant):
 * whatever keeps work in progress (a `Keeper`: the annotation session, the labelmap store, review
 * drafts, the wizard's text) writes its encrypted device drafts when the tab is hidden or goes
 * away and, while the worker can still seal them, before the keys lock (Lock, sign-out, an ended
 * session, a Lock in another tab); it then closes, and the next one resumes from the device. The
 * tab asks before closing while some work is in neither a device draft nor the server, and saves
 * waiting for a retry go out at once when the connection comes back.
 */
import { useEffect, useRef } from "react";
import { beforeLock, onLock } from "./crypto/keys.ts";

export interface Keeper {
  /** Writes pending device drafts now, without waiting (the tab is going away). */
  flushLocal(): void;
  /** Writes pending device drafts and waits; false when the device store failed. */
  keepLocal(): Promise<unknown>;
  /** Whether some work is in neither a device draft nor the server. */
  unkept(): boolean;
  /** The keys locked: no timer or write any more. */
  close(): void;
  /** Saves everything to the server now (`keepalive` when the page is being hidden). */
  flush?(options?: { keepalive?: boolean }): Promise<void>;
  /** Retries failed saves now (the connection came back). */
  retryNow?(): void;
}

/**
 * Ties `keepers` to the page's and the keys' life while mounted; `onOnline` runs too when the
 * browser comes back online.
 */
export function useAutosave(keepers: readonly Keeper[], onOnline?: () => void): void {
  const online = useRef(onOnline);
  online.current = onOnline;
  useEffect(() => {
    const keep = () => {
      for (const keeper of keepers) keeper.flushLocal();
    };
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") return;
      // A hidden tab may be killed without `pagehide` (mobile): the device first, then the
      // server with requests that outlive the page.
      keep();
      for (const keeper of keepers) void keeper.flush?.({ keepalive: true }).catch(() => {});
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!keepers.some((keeper) => keeper.unkept())) return;
      keep();
      event.preventDefault();
    };
    const onOnlineEvent = () => {
      for (const keeper of keepers) keeper.retryNow?.();
      online.current?.();
    };
    const stopBefore = beforeLock(async () => {
      const kept = await Promise.all(keepers.map((keeper) => keeper.keepLocal()));
      // This browser keeps no drafts: the server is the only place left while the keys last.
      if (kept.some((ok) => ok === false)) {
        await Promise.all(keepers.map((keeper) => keeper.flush?.().catch(() => {})));
      }
    });
    // The work is on the device now; its plaintext goes with the keys.
    const stopLock = onLock(() => {
      for (const keeper of keepers) keeper.close();
    });
    window.addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("online", onOnlineEvent);
    return () => {
      stopBefore();
      stopLock();
      window.removeEventListener("pagehide", keep);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("online", onOnlineEvent);
    };
  }, keepers);
}
