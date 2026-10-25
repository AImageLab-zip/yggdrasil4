import { describe, expect, test, vi } from "vitest";
import {
  eventKeys,
  MERGE_MS,
  normalizeKeys,
  parseKeys,
  ShortcutConflictError,
  ShortcutRegistry,
  UndoStack,
} from "../src/index.ts";

function key(init: KeyboardEventInit & { key: string }, target?: EventTarget): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  if (target) Object.defineProperty(event, "target", { value: target });
  return event;
}

const noop = () => undefined;

describe("parseKeys", () => {
  test("canonicalizes case and modifier order", () => {
    expect(normalizeKeys("Shift+Mod+Z")).toBe("mod+shift+z");
    expect(normalizeKeys("ALT+mod+1")).toBe("mod+alt+1");
    expect(normalizeKeys("?")).toBe("?");
    expect(normalizeKeys("Escape")).toBe("escape");
    expect(normalizeKeys("+")).toBe("+");
    expect(normalizeKeys("mod++")).toBe("mod++");
    expect(parseKeys("mod+shift+arrowup")).toEqual({
      modifiers: ["mod", "shift"],
      key: "arrowup",
    });
  });

  test("rejects malformed keys", () => {
    expect(() => parseKeys("ctrl+z")).toThrow(/modifier ctrl/);
    expect(() => parseKeys("mod+mod+z")).toThrow(/repeated/);
    expect(() => parseKeys("mod+zz")).toThrow(/not a key/);
    expect(() => parseKeys("shift+/")).toThrow(/shifted character/);
    expect(() => parseKeys("a+")).toThrow();
  });
});

describe("eventKeys", () => {
  test("maps mod to Ctrl, or to ⌘ on Apple platforms", () => {
    expect(eventKeys(key({ key: "z", ctrlKey: true }), false)).toBe("mod+z");
    expect(eventKeys(key({ key: "z", metaKey: true }), true)).toBe("mod+z");
    // The other platform's modifier is never a shortcut.
    expect(eventKeys(key({ key: "z", metaKey: true }), false)).toBeNull();
    expect(eventKeys(key({ key: "z", ctrlKey: true }), true)).toBeNull();
  });

  test("keeps shift with letters and drops it from shifted characters", () => {
    expect(eventKeys(key({ key: "Z", ctrlKey: true, shiftKey: true }), false)).toBe("mod+shift+z");
    expect(eventKeys(key({ key: "?", shiftKey: true }), false)).toBe("?");
    expect(eventKeys(key({ key: " " }), false)).toBe("space");
    expect(eventKeys(key({ key: "Shift", shiftKey: true }), false)).toBeNull();
  });

  test("reads the physical key under Alt", () => {
    expect(eventKeys(key({ key: "¡", code: "Digit1", altKey: true }), true)).toBe("alt+1");
    expect(eventKeys(key({ key: "å", code: "KeyA", altKey: true }), true)).toBe("alt+a");
  });
});

describe("ShortcutRegistry", () => {
  test("detects conflicts on canonical keys and on IDs", () => {
    const registry = new ShortcutRegistry(false);
    registry.register({ id: "shell.undo", keys: "mod+z", label: "Undo", group: "G", run: noop });
    let conflict: unknown;
    try {
      registry.register({ id: "tool.zoom", keys: "Mod+Z", label: "Zoom", group: "G", run: noop });
    } catch (error) {
      conflict = error;
    }
    expect(conflict).toBeInstanceOf(ShortcutConflictError);
    expect(conflict).toMatchObject({
      keys: "mod+z",
      existing: "shell.undo",
      incoming: "tool.zoom",
    });
    expect(() =>
      registry.register({ id: "shell.undo", keys: "u", label: "Undo", group: "G", run: noop }),
    ).toThrow(ShortcutConflictError);
    // Nothing was added by the failed registrations.
    expect(registry.list().map((s) => s.id)).toEqual(["shell.undo"]);
  });

  test("unregistering frees the keys and notifies subscribers", () => {
    const registry = new ShortcutRegistry(false);
    const listener = vi.fn();
    registry.subscribe(listener);
    const remove = registry.register({ id: "a", keys: "b", label: "B", group: "G", run: noop });
    expect(registry.get("B")?.id).toBe("a");
    remove();
    remove();
    expect(registry.list()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(2);
    registry.register({ id: "c", keys: "b", label: "B", group: "G", run: noop });
    expect(registry.get("b")?.id).toBe("c");
  });

  test("runs the matching shortcut and prevents the default action", () => {
    const registry = new ShortcutRegistry(false);
    const run = vi.fn();
    registry.register({ id: "focus", keys: "f", label: "Focus", group: "G", run });
    const event = key({ key: "f" }, document.body);
    expect(registry.handle(event)).toBe(true);
    expect(run).toHaveBeenCalledWith(event);
    expect(event.defaultPrevented).toBe(true);
    expect(registry.handle(key({ key: "g" }, document.body))).toBe(false);
    expect(registry.handle(key({ key: "F", shiftKey: true }, document.body))).toBe(false);
  });

  test("leaves text entry, dialogs and handled events alone", () => {
    const registry = new ShortcutRegistry(false);
    const run = vi.fn();
    registry.register({ id: "focus", keys: "f", label: "Focus", group: "G", run });
    const input = document.createElement("input");
    const checkbox = Object.assign(document.createElement("input"), { type: "checkbox" });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const inDialog = dialog.appendChild(document.createElement("button"));
    const handled = key({ key: "f" }, document.body);
    handled.preventDefault();
    expect(registry.handle(key({ key: "f" }, input))).toBe(false);
    expect(registry.handle(key({ key: "f" }, document.createElement("textarea")))).toBe(false);
    expect(registry.handle(key({ key: "f" }, inDialog))).toBe(false);
    expect(registry.handle(handled)).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(registry.handle(key({ key: "f" }, checkbox))).toBe(true);
  });

  test("a fallback runs when nothing else has its keys or the other had nothing to do", () => {
    const registry = new ShortcutRegistry(false);
    const leave = vi.fn();
    let selected = true;
    const cancel = vi.fn(() => {
      if (!selected) return false;
      selected = false;
    });
    registry.register({
      id: "leave",
      keys: "escape",
      label: "Leave",
      group: "G",
      run: leave,
      fallback: true,
    });
    expect(() =>
      registry.register({
        id: "other",
        keys: "escape",
        label: "O",
        group: "G",
        run: noop,
        fallback: true,
      }),
    ).toThrow(ShortcutConflictError);
    expect(registry.handle(key({ key: "Escape" }, document.body))).toBe(true);
    expect(leave).toHaveBeenCalledTimes(1);
    // A shortcut on the same keys goes first; the fallback when it had nothing to do.
    registry.register({ id: "cancel", keys: "escape", label: "Cancel", group: "G", run: cancel });
    expect(registry.list().map(({ id }) => id)).toEqual(["cancel", "leave"]);
    expect(registry.handle(key({ key: "Escape" }, document.body))).toBe(true);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(registry.handle(key({ key: "Escape" }, document.body))).toBe(true);
    expect(leave).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});

describe("UndoStack", () => {
  test("undoes and redoes in order; a new change drops what was undone", () => {
    const stack = new UndoStack();
    let value = 0;
    const set = (to: number, label: string) => {
      const from = value;
      value = to;
      stack.push({ label, undo: () => (value = from), redo: () => (value = to) });
    };
    expect(stack.getState()).toEqual({ canUndo: false, canRedo: false });
    set(1, "one");
    set(2, "two");
    expect(stack.getState()).toMatchObject({ canUndo: true, undoLabel: "two" });
    expect(stack.undo()?.label).toBe("two");
    expect(value).toBe(1);
    expect(stack.getState()).toMatchObject({ undoLabel: "one", redoLabel: "two" });
    expect(stack.redo()?.label).toBe("two");
    expect(value).toBe(2);
    stack.undo();
    set(3, "three");
    expect(stack.getState()).toMatchObject({ canRedo: false, undoLabel: "three" });
    expect(stack.redo()).toBeUndefined();
    stack.undo();
    stack.undo();
    expect(value).toBe(0);
    expect(stack.undo()).toBeUndefined();
  });

  test("a failing undo leaves the stack unchanged", () => {
    const stack = new UndoStack();
    stack.push({
      label: "broken",
      undo: () => {
        throw new Error("no");
      },
      redo: noop,
    });
    const before = stack.getState();
    expect(() => stack.undo()).toThrow("no");
    expect(stack.getState()).toBe(before);
  });

  test("latest is the command undo would revert", () => {
    const stack = new UndoStack();
    expect(stack.latest()).toBeUndefined();
    const a = { label: "a", undo: noop, redo: noop };
    const b = { label: "b", undo: noop, redo: noop };
    stack.push(a);
    stack.push(b);
    expect(stack.latest()).toBe(b);
    stack.undo();
    expect(stack.latest()).toBe(a);
  });

  test("clear forgets everything and notifies once", () => {
    const stack = new UndoStack();
    const listener = vi.fn();
    stack.push({ label: "a", undo: noop, redo: noop });
    stack.subscribe(listener);
    stack.clear();
    stack.clear();
    expect(listener).toHaveBeenCalledOnce();
    expect(stack.getState()).toEqual({
      canUndo: false,
      canRedo: false,
      undoLabel: undefined,
      redoLabel: undefined,
    });
  });

  test("merges a run of commands with the same merge key into one entry", () => {
    vi.useFakeTimers();
    try {
      const stack = new UndoStack();
      let value = 0;
      const step = (by: number, merge = "nudge:a") => {
        const from = value;
        value += by;
        const to = value;
        stack.push({
          label: "move",
          merge,
          undo: () => {
            value = from;
          },
          redo: () => {
            value = to;
          },
        });
      };
      step(1);
      vi.advanceTimersByTime(200);
      step(1);
      vi.advanceTimersByTime(200);
      step(1);
      // Another shape's nudges, then a pause: separate entries.
      step(5, "nudge:b");
      vi.advanceTimersByTime(MERGE_MS + 1);
      step(5, "nudge:b");
      expect(value).toBe(13);
      stack.undo();
      expect(value).toBe(8);
      stack.undo();
      expect(value).toBe(3);
      stack.undo();
      expect(value).toBe(0);
      expect(stack.getState().canUndo).toBe(false);
      stack.redo();
      expect(value).toBe(3);
      // After an undo or redo, a nudge starts a new entry.
      step(1);
      stack.undo();
      expect(value).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test("keeps one history per scope until cleared", () => {
    const stack = new UndoStack();
    stack.use("a");
    stack.push({ label: "on a", undo: noop, redo: noop });
    stack.use("b");
    expect(stack.getState()).toMatchObject({ canUndo: false, canRedo: false });
    stack.push({ label: "on b", undo: noop, redo: noop });
    stack.undo();
    stack.use("a");
    expect(stack.getState()).toMatchObject({ undoLabel: "on a", canRedo: false });
    stack.use("b");
    expect(stack.getState()).toMatchObject({ canUndo: false, redoLabel: "on b" });
    stack.clear();
    stack.use("a");
    expect(stack.getState()).toMatchObject({ canUndo: false, canRedo: false });
  });
});
