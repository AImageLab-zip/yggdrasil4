/**
 * Where the open series' video player is (WP-87), kept outside React state: a playing video moves
 * every frame, and only the temporal fields that show the position re-render.
 */
import type { MediaPosition, MediaServices } from "@yggdrasil/plugin-api";
import type { Manifest } from "@yggdrasil/specs";
import { annotationFrames, type VideoPosition } from "@yggdrasil/viewer-shell";

export class PlayerPosition {
  private current: (MediaPosition & { readonly seriesId: string }) | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The position on series `seriesId`, or null. */
  at(seriesId: string | undefined): MediaPosition | null {
    return this.current && this.current.seriesId === seriesId ? this.current : null;
  }

  set(position: VideoPosition | null): void {
    const previous = this.current;
    if (
      previous &&
      position &&
      previous.seriesId === position.seriesId &&
      previous.frame === position.frame &&
      previous.times === position.times
    ) {
      return;
    }
    this.current = position && {
      seriesId: position.seriesId,
      frame: position.frame,
      time: position.time,
      times: position.times,
    };
    for (const listener of this.listeners) listener();
  }

  /** The player as temporal fields see it: the position on `seriesId`, and seeking there. */
  services(seriesId: string | undefined, seek: (frame: number) => void): MediaServices {
    let last: MediaPosition | null = null;
    return {
      subscribe: this.subscribe,
      position: () => {
        const next = this.at(seriesId);
        // The same object while nothing changed, as `useSyncExternalStore` needs.
        if (next !== last) last = next;
        return last;
      },
      seek,
    };
  }
}

/**
 * The annotation frame rate the player steps by: the armed tool's task's, else that of the first
 * task of the open series' entry that has one; every frame when none has.
 */
export function annotationFrameRate(
  manifest: Manifest | undefined,
  modality: string | undefined,
  armedTaskId: string | undefined,
): number | undefined {
  const tasks = manifest?.tasks ?? [];
  const armed = tasks.find((task) => task.id === armedTaskId);
  if (armed?.frameRate !== undefined) return armed.frameRate;
  return tasks.find(
    (task) =>
      (task.level === "series" || task.level === "asset") &&
      task.modality === modality &&
      task.frameRate !== undefined,
  )?.frameRate;
}

const annotated = new WeakMap<readonly number[], Map<number, ReadonlySet<number>>>();

/**
 * The annotated frame the player is on at the annotation frame rate `rate` (every frame without
 * one), or null: not on such a frame, or no video open. Masks of video frames (WP-87) are
 * painted there.
 */
export function annotatedFrame(
  position: MediaPosition | null,
  rate: number | undefined,
): number | null {
  if (!position) return null;
  if (rate === undefined) return position.frame;
  let byRate = annotated.get(position.times);
  if (!byRate) {
    byRate = new Map();
    annotated.set(position.times, byRate);
  }
  let frames = byRate.get(rate);
  if (!frames) {
    frames = new Set(annotationFrames(position.times, rate));
    byRate.set(rate, frames);
  }
  return frames.has(position.frame) ? position.frame : null;
}
