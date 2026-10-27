/**
 * The pop-out window (spec §12): the task panel and the tool palette move to a Document
 * Picture-in-Picture window that floats above the page, so the viewer keeps the whole browser
 * window (a second screen, a tablet beside the scanner console). Where the API is missing the
 * Pop out button is hidden.
 *
 * The zones stay in this page's React tree: each renders through a portal into a container node
 * the shell made once, and only that node moves between the page and the window. Nothing is
 * remounted (answers being typed, open sections, scroll position stay), nothing is serialized, and
 * the window holds what the page holds: DOM in memory, never a Blob or a URL. Lock and sign-out
 * close it (`closePopOut`), and so does leaving the workspace.
 */
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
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
  useEffect(() => {
    if (!popOut) return;
    const stop = mirrorStyles(document, popOut.document);
    // The user closed it (or a Lock did): the zones go back to the page.
    const closed = () => setPopOut(null);
    popOut.addEventListener("pagehide", closed);
    return () => {
      stop();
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
    close: () => setPopOut(null),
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

/** Holds `node` where this placeholder is rendered (the page, or the pop-out window). */
export function ZoneSlot({
  node,
  className,
  ...rest
}: { node: HTMLElement; className?: string } & Record<`data-${string}`, string | undefined>) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (slot && node.parentNode !== slot) slot.appendChild(node);
  }, [slot, node]);
  return <div ref={setSlot} className={className} {...rest} />;
}

/**
 * Renders `children` into `node`, with React Aria's overlays (popovers, menus, tooltips) in the
 * document that holds it: the page's body, or the pop-out window's.
 */
export function Zone({
  node,
  popOut,
  children,
}: {
  node: HTMLElement;
  popOut: Window | null;
  children: ReactNode;
}) {
  return createPortal(
    <UNSAFE_PortalProvider getContainer={() => popOut?.document.body ?? document.body}>
      {children}
    </UNSAFE_PortalProvider>,
    node,
  );
}

/** The pop-out window's layout: the tool palette above the task panel. */
export function PopOutWindow({
  popOut,
  toolbar,
  tasks,
  label,
}: {
  popOut: Window;
  toolbar: HTMLElement;
  tasks: HTMLElement;
  label: string;
}) {
  return createPortal(
    <div className="flex h-dvh flex-col bg-surface text-fg" data-guide="pop-out-window">
      <div data-theme="dark" className="shrink-0 bg-bark-950">
        <ZoneSlot node={toolbar} />
      </div>
      <section aria-label={label} className="min-h-0 flex-1 overflow-y-auto">
        <ZoneSlot node={tasks} />
      </section>
    </div>,
    popOut.document.body,
  );
}
