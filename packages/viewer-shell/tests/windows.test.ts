import { afterEach, describe, expect, test, vi } from "vitest";
import {
  relayAnimationFrames,
  releaseFocus,
  SizeObserver,
  setPopOutWindow,
  windowShown,
} from "../src/windows.ts";

afterEach(() => {
  setPopOutWindow(null);
  vi.unstubAllGlobals();
});

/** A ResizeObserver stand-in that records what it observes. */
class FakeObserver {
  static made: FakeObserver[] = [];
  readonly targets = new Set<Element>();
  connected = true;
  constructor(readonly callback: (entries: ResizeObserverEntry[]) => void) {
    FakeObserver.made.push(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    this.connected = false;
  }
}

/** A window stand-in: its document's visibility, its animation frames, its ResizeObserver. */
function fakeWindow(visible = true) {
  let state: DocumentVisibilityState = visible ? "visible" : "hidden";
  const document = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  Object.defineProperty(document, "visibilityState", { get: () => state });
  const frames = new Map<number, FrameRequestCallback>();
  let next = 1;
  const Observer = class extends FakeObserver {};
  const win = {
    closed: false,
    document,
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = next++;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    ResizeObserver: Observer,
  };
  return {
    win: win as unknown as Window,
    raw: win,
    frames,
    Observer,
    show(shown: boolean) {
      state = shown ? "visible" : "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    },
    /** Runs the frames waiting now. */
    flush() {
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback(16);
    },
  };
}

describe("relayAnimationFrames", () => {
  test("frames stay the page's while it is shown", () => {
    const main = fakeWindow();
    const child = fakeWindow();
    const stop = relayAnimationFrames(main.win, child.win);
    const ran = vi.fn();
    main.win.requestAnimationFrame(ran);
    expect(main.frames.size).toBe(1);
    expect(child.frames.size).toBe(0);
    main.flush();
    expect(ran).toHaveBeenCalledOnce();
    stop();
  });

  test("a hidden page's frames run in the shown window, waiting ones included", () => {
    const main = fakeWindow();
    const child = fakeWindow();
    const own = main.raw.requestAnimationFrame;
    const stop = relayAnimationFrames(main.win, child.win);
    const first = vi.fn();
    main.win.requestAnimationFrame(first);
    // The window covers the page: the frame already requested moves to the window.
    main.show(false);
    expect(main.frames.size).toBe(0);
    expect(child.frames.size).toBe(1);
    const second = vi.fn();
    const id = main.win.requestAnimationFrame(second);
    expect(child.frames.size).toBe(2);
    // A cancel keeps working with the relay's ids.
    main.win.cancelAnimationFrame(id);
    child.flush();
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    // The page shows again: its own frames.
    main.win.requestAnimationFrame(first);
    main.show(true);
    expect(main.frames.size).toBe(1);
    expect(child.frames.size).toBe(0);
    main.flush();
    expect(first).toHaveBeenCalledTimes(2);
    stop();
    expect(main.raw.requestAnimationFrame).toBe(own);
  });

  test("both hidden, or the window closed: the page's", () => {
    const main = fakeWindow(false);
    const child = fakeWindow(false);
    const stop = relayAnimationFrames(main.win, child.win);
    main.win.requestAnimationFrame(() => {});
    expect(main.frames.size).toBe(1);
    child.show(true);
    expect(child.frames.size).toBe(1);
    child.raw.closed = true;
    main.win.requestAnimationFrame(() => {});
    expect(main.frames.size).toBe(1);
    stop();
  });

  test("stopping runs the window's waiting frames on the page, then restores its cancel", () => {
    const main = fakeWindow(false);
    const child = fakeWindow();
    const ownRequest = main.raw.requestAnimationFrame;
    const ownCancel = main.raw.cancelAnimationFrame;
    const stop = relayAnimationFrames(main.win, child.win);
    const ran = vi.fn();
    main.win.requestAnimationFrame(ran);
    expect(child.frames.size).toBe(1);
    // The window closes before its frame: the renderer waiting for it is not left waiting.
    child.raw.closed = true;
    stop();
    expect(main.raw.requestAnimationFrame).toBe(ownRequest);
    expect(main.raw.cancelAnimationFrame).not.toBe(ownCancel);
    expect(main.frames.size).toBe(1);
    main.flush();
    expect(ran).toHaveBeenCalledOnce();
    expect(main.raw.cancelAnimationFrame).toBe(ownCancel);
  });
});

describe("SizeObserver", () => {
  test("observes from the page's realm and from the pop-out window's while it is open", () => {
    vi.stubGlobal("ResizeObserver", FakeObserver);
    FakeObserver.made = [];
    const target = document.createElement("div");
    const seen = vi.fn();
    const sizes = new SizeObserver(seen);
    sizes.observe(target);
    const [page] = FakeObserver.made;
    expect(page?.targets.has(target)).toBe(true);

    const child = fakeWindow();
    setPopOutWindow(child.win);
    const inWindow = FakeObserver.made.find((made) => made instanceof child.Observer);
    expect(inWindow?.targets.has(target)).toBe(true);
    inWindow?.callback([]);
    expect(seen).toHaveBeenCalledOnce();

    setPopOutWindow(null);
    expect(inWindow?.connected).toBe(false);
    expect(page?.connected).toBe(true);
    sizes.unobserve(target);
    expect(page?.connected).toBe(false);
  });
});

describe("windowShown and releaseFocus", () => {
  test("a closed or hidden window is not shown", () => {
    const child = fakeWindow();
    expect(windowShown(child.win)).toBe(true);
    child.show(false);
    expect(windowShown(child.win)).toBe(false);
    expect(windowShown(null)).toBe(false);
  });

  test("releases the focus of the node's own document", () => {
    const input = document.createElement("input");
    const node = document.createElement("div");
    document.body.append(input, node);
    input.focus();
    expect(document.activeElement).toBe(input);
    releaseFocus(node);
    expect(document.activeElement).toBe(document.body);
    input.remove();
    node.remove();
  });
});
