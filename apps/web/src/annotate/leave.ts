/**
 * What leaving annotation mode, or the item on screen while annotating, does besides saving
 * (spec §6, §12): in a project with explicit submission, each section on screen submits the
 * reader's answers. Sections add their hook while mounted; the workspace runs them all.
 */
export class LeaveHooks {
  private readonly hooks = new Set<() => void>();

  /** Adds `hook`; returns the function that removes it. */
  add(hook: () => void): () => void {
    this.hooks.add(hook);
    return () => this.hooks.delete(hook);
  }

  /** Runs every hook (they start their work and return). */
  run(): void {
    for (const hook of this.hooks) hook();
  }
}
