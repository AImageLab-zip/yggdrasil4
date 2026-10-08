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
}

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
  /** The histories of the scopes not in use. */
  private readonly others = new Map<string, { done: UndoCommand[]; undone: UndoCommand[] }>();
  private scope = "";

  /** Records a change that has already been made. Anything that was undone can no longer be redone. */
  push(command: UndoCommand): void {
    this.done.push(command);
    this.undone.length = 0;
    this.changed();
  }

  /**
   * Reverts the latest change and returns it, or undefined when there is none. If its `undo`
   * throws, the stack is left as it was and the error propagates.
   */
  undo(): UndoCommand | undefined {
    const command = this.done.at(-1);
    if (!command) return undefined;
    command.undo();
    this.done.pop();
    this.undone.push(command);
    this.changed();
    return command;
  }

  /** Applies the latest undone change again; the same rules as `undo`. */
  redo(): UndoCommand | undefined {
    const command = this.undone.at(-1);
    if (!command) return undefined;
    command.redo();
    this.undone.pop();
    this.done.push(command);
    this.changed();
    return command;
  }

  /**
   * Switches to the history of `scope` (for example the image on screen): the current one is kept
   * for when its scope is used again, until `clear()`.
   */
  use(scope: string): void {
    if (scope === this.scope) return;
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
