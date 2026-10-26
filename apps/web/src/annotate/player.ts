/**
 * Where the open series' video player is, kept outside React state: a playing video moves
 * every frame, and only the temporal fields that show the position re-render.
 */
import type {
  MediaPosition,
  MediaServices,
  SignalServices,
  TimeAxisPosition,
  TimeAxisServices,
} from "@yggdrasil/plugin-api";
import type { Manifest } from "@yggdrasil/specs";
import { annotationFrames, frameAt, type VideoPosition } from "@yggdrasil/viewer-shell";

type Current = MediaPosition & {
  readonly seriesId: string;
  readonly assetId: string;
  readonly duration: number;
};

export class PlayerPosition {
  private current: Current | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The position on series `seriesId`, or null. */
  at(seriesId: string | undefined): Current | null {
    return this.current && this.current.seriesId === seriesId ? this.current : null;
  }

  /** The video asset the player of series `seriesId` shows, if any. */
  assetOn(seriesId: string | undefined): string | null {
    return this.at(seriesId)?.assetId ?? null;
  }

  set(position: VideoPosition | null): void {
    const previous = this.current;
    if (
      previous &&
      position &&
      previous.seriesId === position.seriesId &&
      previous.assetId === position.assetId &&
      previous.frame === position.frame &&
      previous.times === position.times &&
      previous.duration === position.duration
    ) {
      return;
    }
    this.current = position && {
      seriesId: position.seriesId,
      assetId: position.assetId,
      frame: position.frame,
      time: position.time,
      times: position.times,
      duration: position.duration,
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
 * The open series' time axis, one service for its video player and its waveform viewer
 * (`AnnotationServices.timeAxis`): the player's frame when a video of the series is on screen,
 * else the viewer's cursor. A time asked of a video shows the frame shown then.
 */
export function timeAxisServices(
  player: PlayerPosition,
  seriesId: string | undefined,
  seekFrame: (frame: number) => void,
  signal: SignalServices,
): TimeAxisServices {
  let video: Current | null = null;
  let cursor: ReturnType<SignalServices["position"]> = null;
  let last: TimeAxisPosition | null = null;
  return {
    subscribe: (listener) => {
      const stopPlayer = player.subscribe(listener);
      const stopSignal = signal.subscribe(listener);
      return () => {
        stopPlayer();
        stopSignal();
      };
    },
    position: () => {
      const nextVideo = player.at(seriesId);
      const nextCursor = nextVideo ? null : signal.position();
      // The same object while nothing changed, as `useSyncExternalStore` needs.
      if (nextVideo === video && nextCursor === cursor) return last;
      video = nextVideo;
      cursor = nextCursor;
      last = nextVideo
        ? {
            kind: "video",
            time: nextVideo.time,
            frame: nextVideo.frame,
            times: nextVideo.times,
            duration: nextVideo.duration,
          }
        : nextCursor && { kind: "signal", ...nextCursor };
      return last;
    },
    seek: (to) => {
      const onVideo = player.at(seriesId);
      if ("frame" in to) seekFrame(to.frame);
      else if (onVideo) seekFrame(frameAt(onVideo.times, to.time));
      else signal.seek(to.time);
    },
  };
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
 * one), or null: not on such a frame, or no video open. Masks of video frames are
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
