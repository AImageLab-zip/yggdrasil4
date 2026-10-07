/**
 * Whether this browser keeps drafts (spec §12): annotation drafts and labelmap drafts go to
 * encrypted IndexedDB first. When a write there fails (private mode, a full quota), changes reach
 * the server only, and the reader must be told; the next write that succeeds clears it.
 */
export class DeviceDrafts {
  private failed = false;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** True while the last device write failed. */
  getSnapshot = (): boolean => this.failed;

  /** Records how the last device write went. */
  report(ok: boolean): void {
    if (this.failed === !ok) return;
    this.failed = !ok;
    for (const listener of this.listeners) listener();
  }
}
