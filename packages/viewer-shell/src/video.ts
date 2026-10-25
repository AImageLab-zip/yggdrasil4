/**
 * Videos in the workspace: where the player is, and what the host asks of it. The player
 * reports the frame on screen (the task panel's temporal fields mark it); the host names the
 * annotation frame rate the player steps by and asks it to show a frame (an interval's start).
 */
import { createContext, useContext } from "react";

export { timecode } from "@yggdrasil/plugin-api";

/** The frame a video player shows. */
export interface VideoPosition {
  readonly seriesId: string;
  readonly assetId: string;
  /** From 0, in presentation order. */
  readonly frame: number;
  /** The frame's presentation time in seconds from the first frame. */
  readonly time: number;
  /** Every frame's presentation time, in order (the video's frame count is their number). */
  readonly times: readonly number[];
}

export interface VideoLayer {
  /**
   * The annotation frame rate the player steps by (frames per second), a task's `frameRate`: the
   * armed tool's task's, else that of the open series' first task with one. Every frame when absent.
   */
  readonly frameRate?: number;
  /** A frame the host asks the open series' player to show; a new request has a new `nonce`. */
  readonly seek?: { readonly seriesId: string; readonly frame: number; readonly nonce: number };
  /** The player of the open series shows another frame. */
  onFrame?(position: VideoPosition): void;
  /**
   * The frame is held (annotation mode, spec §12): the player pauses and does not play. Stepping
   * and the workspace's jumps still move it, paused.
   */
  readonly locked?: boolean;
}

export const VideoLayerContext = createContext<VideoLayer | null>(null);

/** The workspace's video state, or null where nothing provides it. */
export function useVideoLayer(): VideoLayer | null {
  return useContext(VideoLayerContext);
}

/**
 * The frames annotated at `rate` frames per second (a task's `frameRate`, `specs/manifest/v1`):
 * frame k of them is the first frame whose presentation time is at or after k / `rate` seconds,
 * `times` being the frames' times in order. Every frame when `rate` is absent.
 */
export function annotationFrames(times: readonly number[], rate?: number): number[] {
  if (!(rate && rate > 0)) return times.map((_, frame) => frame);
  const frames: number[] = [];
  let frame = 0;
  // A microsecond of slack: times are kept to the microsecond.
  for (let k = 0; frame < times.length; k++) {
    const at = k / rate - 1e-6;
    while (frame < times.length && (times[frame] ?? 0) < at) frame++;
    if (frame >= times.length) break;
    if (frames.at(-1) !== frame) frames.push(frame);
  }
  return frames;
}
