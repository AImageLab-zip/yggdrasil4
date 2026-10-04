/**
 * The workspace's undo stack (spec §12: unlimited undo and redo). A plugin performs a change, then
 * pushes the command that can undo and redo it; the shell's buttons and `mod+z` / `mod+shift+z`
 * walk the stack.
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

  /** Forgets every command, for example when the viewer moves to another item. */
  clear(): void {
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
