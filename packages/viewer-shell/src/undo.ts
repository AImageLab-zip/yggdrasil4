/**
 * The workspace's undo stack (spec §12: unlimited undo and redo). A plugin performs a change, then
 * pushes the command that can undo and redo it; the shell's buttons and `mod+z` / `mod+shift+z`
 * walk the stack. A stack can keep one history per scope (`use`): the images of a series each have
 * their own, so undo on an image reverts that image's changes.
 */

export interface UndoCommand {
  /** What the change was, for the undo and redo buttons (localized by the plugin). */
  readonly label: string;
  readonly undo: () => void;
  readonly redo: () => void;
  /**
   * Commands with the same `merge` key pushed within {@link MERGE_MS} of each other are one entry
   * (a run of arrow-key nudges): undo reverts the run, redo applies its end again.
   */
  readonly merge?: string;
}

/** How close together commands with the same `merge` key must come to be one entry. */
export const MERGE_MS = 1000;

export interface UndoState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** The label of the command `undo()` would revert. */
  readonly undoLabel?: string;
  /** The label of the command `redo()` would apply again. */
  readonly redoLabel?: string;
}

export class UndoStack {
  private readonly done: UndoCommand[] = [];
  private readonly undone: UndoCommand[] = [];
  private state: UndoState = { canUndo: false, canRedo: false };
  private readonly listeners = new Set<() => void>();
  private readonly steps = new Set<(step: "undo" | "redo") => void>();
  /** The histories of the scopes not in use. */
  private readonly others = new Map<string, { done: UndoCommand[]; undone: UndoCommand[] }>();
  private scope = "";
  /** When the latest command was pushed (for `merge`). */
  private pushedAt = Number.NEGATIVE_INFINITY;

  /**
   * Records a change that has already been made. Anything that was undone can no longer be redone.
   * A command that `merge`s with the latest one replaces it, keeping the latest one's `undo`.
   */
  push(command: UndoCommand): void {
    const now = Date.now();
    const last = this.done.at(-1);
    const merges =
      command.merge !== undefined &&
      last?.merge === command.merge &&
      this.undone.length === 0 &&
      now - this.pushedAt <= MERGE_MS;
    this.pushedAt = now;
    if (merges && last) {
      this.done[this.done.length - 1] = { ...command, undo: last.undo };
      this.changed();
      return;
    }
    this.done.push(command);
    this.undone.length = 0;
    this.changed();
  }

  /**
   * The command `undo()` would revert, so that a change can tell whether it is still the latest
   * (AI assist replaces its own latest result in place).
   */
  latest(): UndoCommand | undefined {
    return this.done.at(-1);
  }

  /** Hears each undo and redo that changed something (the process log); returns the unsubscribe. */
  onStep(listener: (step: "undo" | "redo") => void): () => void {
    this.steps.add(listener);
    return () => this.steps.delete(listener);
  }

  /**
   * Reverts the latest change and returns it, or undefined when there is none. If its `undo`
   * throws, the stack is left as it was and the error propagates.
   */
  undo(): UndoCommand | undefined {
    const command = this.done.at(-1);
    if (!command) return undefined;
    command.undo();
    this.pushedAt = Number.NEGATIVE_INFINITY;
    this.done.pop();
    this.undone.push(command);
    this.changed();
    for (const listener of this.steps) listener("undo");
    return command;
  }

  /** Applies the latest undone change again; the same rules as `undo`. */
  redo(): UndoCommand | undefined {
    const command = this.undone.at(-1);
    if (!command) return undefined;
    command.redo();
    this.pushedAt = Number.NEGATIVE_INFINITY;
    this.undone.pop();
    this.done.push(command);
    this.changed();
    for (const listener of this.steps) listener("redo");
    return command;
  }

  /**
   * Switches to the history of `scope` (for example the image on screen): the current one is kept
   * for when its scope is used again, until `clear()`.
   */
  use(scope: string): void {
    if (scope === this.scope) return;
    this.pushedAt = Number.NEGATIVE_INFINITY;
    this.others.set(this.scope, { done: [...this.done], undone: [...this.undone] });
    const next = this.others.get(scope);
    this.others.delete(scope);
    this.done.length = 0;
    this.undone.length = 0;
    this.done.push(...(next?.done ?? []));
    this.undone.push(...(next?.undone ?? []));
    this.scope = scope;
    this.changed();
  }

  /** Forgets every command of every scope, for example when the viewer moves to another item. */
  clear(): void {
    this.others.clear();
    if (this.done.length === 0 && this.undone.length === 0) return;
    this.done.length = 0;
    this.undone.length = 0;
    this.changed();
  }

  /** The current state; a new object after every change (`useSyncExternalStore`). */
  getState(): UndoState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.state = {
      canUndo: this.done.length > 0,
      canRedo: this.undone.length > 0,
      undoLabel: this.done.at(-1)?.label,
      redoLabel: this.undone.at(-1)?.label,
    };
    for (const listener of this.listeners) listener();
  }
}
