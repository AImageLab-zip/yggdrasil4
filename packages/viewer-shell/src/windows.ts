/**
 * What the viewers need to keep working in the viewer's pop-out window (`popout.tsx`), an ordinary
 * browser window the user can maximise, put full screen or cover the page with.
 *
 * A window that covers the page's (maximised on the same screen, say) can leave the page hidden:
 * the browser then stops the page's animation frames and its rendering steps. Cornerstone draws on
 * the page's `requestAnimationFrame` and the viewers follow their size with `ResizeObserver`s, so
 * both would stop in the window too. `relayAnimationFrames` moves the page's frames to the window
 * while only the window is shown, and `SizeObserver` observes from the window's realm as well as
 * the page's.
 */

const watchers = new Set<() => void>();
let openWindow: Window | null = null;

/** The open pop-out window, or null. */
export function currentPopOutWindow(): Window | null {
  return openWindow;
}

/** Calls `watcher` whenever the pop-out window opens or closes. Returns the call that stops. */
export function watchPopOutWindow(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

export function setPopOutWindow(next: Window | null): void {
  if (openWindow === next) return;
  openWindow = next;
  for (const watcher of watchers) watcher();
}

/** Whether `view` is open and its document shown (false for none, or a closed window). */
export function windowShown(view: Window | null): boolean {
  try {
    return view !== null && !view.closed && view.document.visibilityState === "visible";
  } catch {
    return false;
  }
}

/** Ids of the relay's own, above the browser's (which count from 1). */
const FIRST_ID = 0x40000000;

/**
 * While the page (`main`) is hidden and `child` is shown, runs the page's animation frames on
 * `child`'s, and back on the page's when it shows again. Frames already requested move with the
 * change: a renderer waiting for its frame does not wait for a page that will not draw. Ids stay
 * those the relay gave, so `cancelAnimationFrame` keeps working. Returns the call that stops:
 * frames still waiting in `child` (closing, perhaps) then run on the page.
 */
export function relayAnimationFrames(main: Window, child: Window): () => void {
  interface Waiting {
    readonly callback: FrameRequestCallback;
    readonly host: Window;
    readonly native: number;
  }
  const ownRequest = main.requestAnimationFrame;
  const ownCancel = main.cancelAnimationFrame;
  const request = (callback: FrameRequestCallback) => ownRequest.call(main, callback);
  const cancel = (id: number) => ownCancel.call(main, id);
  const waiting = new Map<number, Waiting>();
  let next = FIRST_ID;
  let relaying = true;

  const restore = (name: "requestAnimationFrame" | "cancelAnimationFrame") => {
    if (name === "requestAnimationFrame") main.requestAnimationFrame = ownRequest;
    else main.cancelAnimationFrame = ownCancel;
  };
  const hostNow = () => (relaying && !windowShown(main) && windowShown(child) ? child : main);
  const schedule = (id: number, callback: FrameRequestCallback, host: Window) => {
    const run = (time: number) => {
      waiting.delete(id);
      // Stopped and nothing left of the relay's: the page's own cancel again.
      if (!relaying && waiting.size === 0) restore("cancelAnimationFrame");
      callback(time);
    };
    const native = host === main ? request(run) : host.requestAnimationFrame(run);
    waiting.set(id, { callback, host, native });
  };
  const unschedule = ({ host, native }: Waiting) => {
    if (host === main) cancel(native);
    else if (!host.closed) host.cancelAnimationFrame(native);
  };
  const move = () => {
    const host = hostNow();
    for (const [id, entry] of [...waiting]) {
      if (entry.host === host) continue;
      unschedule(entry);
      schedule(id, entry.callback, host);
    }
  };

  main.requestAnimationFrame = (callback: FrameRequestCallback) => {
    const id = next++;
    schedule(id, callback, hostNow());
    return id;
  };
  main.cancelAnimationFrame = (id: number) => {
    const entry = waiting.get(id);
    if (!entry) return cancel(id);
    unschedule(entry);
    waiting.delete(id);
  };
  main.document.addEventListener("visibilitychange", move);
  child.document.addEventListener("visibilitychange", move);
  return () => {
    relaying = false;
    main.document.removeEventListener("visibilitychange", move);
    try {
      child.document.removeEventListener("visibilitychange", move);
    } catch {
      // The window is gone, its listeners with it.
    }
    restore("requestAnimationFrame");
    move();
    if (waiting.size === 0) restore("cancelAnimationFrame");
  };
}

/** A realm's `ResizeObserver` constructor, where it has one. */
function observerOf(view: Window | null): typeof ResizeObserver | undefined {
  try {
    if (!view || view.closed) return undefined;
    return (view as Window & typeof globalThis).ResizeObserver;
  } catch {
    return undefined;
  }
}

/**
 * A `ResizeObserver` that observes from the page's realm and, while a pop-out window is open,
 * from the window's as well: an element in the window keeps being followed while the page is
 * hidden (its own rendering steps stopped). The callback may run once per realm for one change.
 */
export class SizeObserver {
  readonly #callback: (entries: readonly ResizeObserverEntry[]) => void;
  readonly #targets = new Set<Element>();
  readonly #observers = new Map<Window, ResizeObserver>();
  #unwatch: (() => void) | undefined;

  constructor(callback: (entries: readonly ResizeObserverEntry[]) => void) {
    this.#callback = callback;
  }

  observe(target: Element): void {
    this.#targets.add(target);
    for (const observer of this.#observers.values()) observer.observe(target);
    this.#unwatch ??= watchPopOutWindow(() => this.#sync());
    this.#sync();
  }

  unobserve(target: Element): void {
    this.#targets.delete(target);
    for (const observer of this.#observers.values()) observer.unobserve(target);
    if (this.#targets.size === 0) this.disconnect();
  }

  disconnect(): void {
    this.#targets.clear();
    for (const observer of this.#observers.values()) observer.disconnect();
    this.#observers.clear();
    this.#unwatch?.();
    this.#unwatch = undefined;
  }

  /** One observer per realm that can show the targets: the page's, the pop-out window's. */
  #sync(): void {
    const realms = [typeof window === "undefined" ? null : window, openWindow].filter(
      (view): view is Window => observerOf(view) !== undefined,
    );
    for (const [view, observer] of this.#observers) {
      if (realms.includes(view)) continue;
      observer.disconnect();
      this.#observers.delete(view);
    }
    for (const view of realms) {
      const Observer = observerOf(view);
      if (this.#observers.has(view) || !Observer) continue;
      const observer = new Observer((entries) => this.#callback(entries));
      for (const target of this.#targets) observer.observe(target);
      this.#observers.set(view, observer);
    }
  }
}

/**
 * Releases the focus of the document that holds `node` (the page's, or the pop-out window's):
 * pressing the image takes the keys from the control that had them.
 */
export function releaseFocus(node: Node): void {
  const active = node.ownerDocument?.activeElement as (Element & { blur?: () => void }) | null;
  if (active && active !== node.ownerDocument?.body) active.blur?.();
}
