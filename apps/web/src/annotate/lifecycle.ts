/**
 * The workspace's autosave around the page's life and the keys' (WP-51, CLAUDE.md's autosave
 * invariant): annotation work goes to its encrypted device drafts when the tab is hidden or goes
 * away and, while the worker can still seal it, before the keys lock (Lock, sign-out, an ended
 * session, a Lock in another tab). The tab asks before closing while some work is in neither a
 * device draft nor the server.
 */
import { useEffect } from "react";
import { beforeLock, onLock } from "../crypto/keys.ts";
import type { LabelmapStore } from "./labelmaps.ts";
import type { AnnotationSession } from "./session.ts";

export function useAutosaveLifecycle(session: AnnotationSession, store: LabelmapStore): void {
  useEffect(() => {
    const keep = () => {
      session.flushLocal();
      void store.keepLocal();
    };
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") return;
      // A hidden tab may be killed without `pagehide` (mobile): the device first, then the
      // server with requests that outlive the page.
      keep();
      void session.flush({ keepalive: true });
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!session.unkept() && !store.unkept()) return;
      keep();
      event.preventDefault();
    };
    const stopBefore = beforeLock(async () => {
      const [answers, masks] = await Promise.all([session.keepLocal(), store.keepLocal()]);
      // This browser keeps no drafts: the server is the only place left while the keys last.
      if (!answers || !masks) await Promise.all([session.flush(), store.flush()]);
    });
    // The work is on the device now; its plaintext goes with the keys.
    const stopLock = onLock(() => {
      session.close();
      store.clear();
    });
    window.addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      stopBefore();
      stopLock();
      window.removeEventListener("pagehide", keep);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [session, store]);
}
