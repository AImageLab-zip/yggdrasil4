/**
 * The pop-out window (spec §12): the task panel and the tool palette move to a Document
 * Picture-in-Picture window that floats above the page, so the viewer keeps the whole browser
 * window (a second screen, a tablet beside the scanner console); or the viewer and the tool palette
 * do, like a video's picture-in-picture, and the page keeps the worklist and the task panel. Where
 * the API is missing the Pop out buttons are hidden.
 *
 * The zones stay in this page's React tree: each renders through a portal into a container node
 * the shell made once, and only that node moves between the page and the window. Nothing is
 * remounted (answers being typed, open sections, scroll position stay), nothing is serialized, and
 * the window holds what the page holds: DOM in memory, never a Blob or a URL. Lock and sign-out
 * close it (`closePopOut`), and so does leaving the workspace.
 */
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { UNSAFE_PortalProvider } from "react-aria";
import { createPortal } from "react-dom";

/** The Document Picture-in-Picture API (Chromium 116+), absent from TypeScript's DOM library. */
interface DocumentPictureInPicture extends EventTarget {
  readonly window: Window | null;
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
}

function api(): DocumentPictureInPicture | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { documentPictureInPicture?: DocumentPictureInPicture })
    .documentPictureInPicture;
}

/** Whether this browser can open a pop-out window. */
export function canPopOut(): boolean {
  return api() !== undefined;
}

/** Closes the pop-out window, if one is open (Lock, sign-out). */
export function closePopOut(): void {
  api()?.window?.close();
}

/** The attributes of `<html>` the styles depend on: theme, language, direction. */
const ROOT_ATTRIBUTES = ["class", "lang", "dir", "data-theme", "style"];

/**
 * Keeps `target`'s stylesheets and root attributes those of `source` (the development server
 * adds and replaces style elements as files change). Returns the function that stops.
 */
function mirrorStyles(source: Document, target: Document): () => void {
  let copies: Node[] = [];
  const copyHead = () => {
    for (const node of copies) target.head.removeChild(node);
    copies = [...source.querySelectorAll('style, link[rel="stylesheet"]')].map((node) =>
      target.head.appendChild(target.importNode(node, true)),
    );
  };
  const copyRoot = () => {
    for (const name of ROOT_ATTRIBUTES) {
      const value = source.documentElement.getAttribute(name);
      if (value === null) target.documentElement.removeAttribute(name);
      else target.documentElement.setAttribute(name, value);
    }
  };
  copyHead();
  copyRoot();
  const head = new MutationObserver(copyHead);
  head.observe(source.head, { childList: true, subtree: true, characterData: true });
  const root = new MutationObserver(copyRoot);
  root.observe(source.documentElement, { attributes: true, attributeFilter: ROOT_ATTRIBUTES });
  return () => {
    head.disconnect();
    root.disconnect();
  };
}

const watchers = new Set<() => void>();
let openWindow: Window | null = null;

function setOpenWindow(next: Window | null): void {
  if (openWindow === next) return;
  openWindow = next;
  for (const watcher of watchers) watcher();
}

/**
 * The open pop-out window, or null, kept current: what listens on the page's window for the
 * user's input (the process log, the session's active time) listens on this one too.
 */
export function usePopOutWindow(): Window | null {
  return useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    () => openWindow,
    () => null,
  );
}

/**
 * The events Cornerstone's tools follow on the page's `document` once a drag or a key starts on a
 * viewport (`mouseDownListener`, `touchStartListener`, `keyDownListener`): while the viewer is in
 * the pop-out window they happen in the window's document instead.
 */
const FOLLOWED = ["mousemove", "mouseup", "touchmove", "touchend", "touchcancel", "keyup"] as const;

/**
 * Dispatches again on `to` (the page's document) the events of `from` (the window's) that the
 * viewers' tools follow there. Coordinates stay right: the tools measure them against the
 * viewport's element, which is in the window. Returns the function that stops.
 */
export function forwardFollowedEvents(from: Document, to: Document): () => void {
  const view = to.defaultView;
  if (!view) return () => {};
  const forward = (event: Event) => {
    try {
      if (event.type.startsWith("mouse")) {
        to.dispatchEvent(new view.MouseEvent(event.type, event as MouseEvent));
      } else if (event.type.startsWith("touch")) {
        const touch = event as TouchEvent;
        to.dispatchEvent(
          new view.TouchEvent(event.type, {
            bubbles: true,
            cancelable: true,
            touches: [...touch.touches],
            targetTouches: [...touch.targetTouches],
            changedTouches: [...touch.changedTouches],
            altKey: touch.altKey,
            ctrlKey: touch.ctrlKey,
            metaKey: touch.metaKey,
            shiftKey: touch.shiftKey,
          }),
        );
      } else {
        to.dispatchEvent(new view.KeyboardEvent(event.type, event as KeyboardEvent));
      }
    } catch {
      // A browser without touch events: nothing follows them.
    }
  };
  for (const type of FOLLOWED) from.addEventListener(type, forward, { passive: true });
  return () => {
    for (const type of FOLLOWED) from.removeEventListener(type, forward);
  };
}

export interface PopOut {
  /** The open window, or null. */
  readonly window: Window | null;
  /** Opens the window (it needs the user's gesture: call it from a press). */
  readonly open: (size: { width: number; height: number }, title: string) => Promise<void>;
  readonly close: () => void;
}

/** The shell's pop-out window: one at a time, closed when the shell unmounts. */
export function usePopOut(): PopOut {
  const [popOut, setPopOut] = useState<Window | null>(null);
  const close = useCallback(() => setPopOut(null), []);
  useEffect(() => {
    if (!popOut) return;
    const stop = mirrorStyles(document, popOut.document);
    setOpenWindow(popOut);
    // The user closed it (or a Lock did): the zones go back to the page.
    const closed = () => setPopOut(null);
    popOut.addEventListener("pagehide", closed);
    return () => {
      stop();
      setOpenWindow(null);
      popOut.removeEventListener("pagehide", closed);
      popOut.close();
    };
  }, [popOut]);
  return {
    window: popOut,
    open: async ({ width, height }, title) => {
      const pip = api();
      if (!pip) return;
      const opened = await pip.requestWindow({ width, height });
      opened.document.title = title;
      opened.document.body.className = "bg-surface text-fg";
      setPopOut(opened);
    },
    close,
  };
}

/**
 * A zone's container node, made once for the shell's lifetime: what portals into it survives
 * moving between the page and the pop-out window.
 */
export function useZoneNode(className: string): HTMLDivElement {
  const [node] = useState(() => document.createElement("div"));
  node.className = className;
  return node;
}

/**
 * Holds `node` where this placeholder is rendered (the page, or the pop-out window). The node
 * moves in as the placeholder is attached, before the effects of what renders into it: a viewer
 * measures and enables its element in a document, never in a detached node.
 */
export function ZoneSlot({
  node,
  className,
  ...rest
}: { node: HTMLElement; className?: string } & Record<`data-${string}`, string | undefined>) {
  const hold = useCallback(
    (slot: HTMLDivElement | null) => {
      if (slot && node.parentNode !== slot) slot.appendChild(node);
    },
    [node],
  );
  return <div ref={hold} className={className} {...rest} />;
}

/**
 * Renders `children` into `node`, with React Aria's overlays (popovers, menus, tooltips) in the
 * document that holds it: the page's body, or the pop-out window's.
 */
export function Zone({
  node,
  popOut,
  host,
  children,
}: {
  node: HTMLElement;
  popOut: Window | null;
  /** Where the page's overlays go (the workspace's dark theme), else the page's body. */
  host?: HTMLElement | null;
  children: ReactNode;
}) {
  return createPortal(
    <UNSAFE_PortalProvider getContainer={() => popOut?.document.body ?? host ?? document.body}>
      {children}
    </UNSAFE_PortalProvider>,
    node,
  );
}

/**
 * The pop-out window's layout: the tool palette above the task panel, or above the viewer (on the
 * dark canvas, as on the page).
 */
export function PopOutWindow({
  popOut,
  toolbar,
  content,
  kind,
  label,
}: {
  popOut: Window;
  toolbar: HTMLElement;
  /** The task panel's zone node, or the viewer's. */
  content: HTMLElement;
  kind: "tasks" | "viewer";
  label: string;
}) {
  const Content = kind === "viewer" ? "main" : "section";
  // The window is the workspace's reading room too: dark, its overlays included.
  useEffect(() => {
    popOut.document.body.setAttribute("data-theme", "dark");
  }, [popOut]);
  return createPortal(
    <div
      data-theme="dark"
      className="flex h-dvh flex-col bg-canvas text-fg"
      data-guide="pop-out-window"
      data-pop-out={kind}
    >
      <div className="shrink-0 bg-surface">
        <ZoneSlot node={toolbar} />
      </div>
      <Content
        aria-label={label}
        {...(kind === "viewer" && { "data-theme": "dark" })}
        className={
          kind === "viewer"
            ? "relative flex min-h-0 flex-1 flex-col bg-bark-950"
            : "min-h-0 flex-1 overflow-y-auto"
        }
      >
        <ZoneSlot node={content} className={kind === "viewer" ? "contents" : undefined} />
      </Content>
    </div>,
    popOut.document.body,
  );
}
