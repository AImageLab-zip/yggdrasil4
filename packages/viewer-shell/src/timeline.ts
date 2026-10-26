/**
 * Phases on the viewers' timeline: what the video player's and the waveform viewer's timeline
 * draws and edits. The host lists the open item's phase tasks (`ygg.temporal.phases@1`) with the
 * reader's markers (each task's answer); the timeline shows a track per label, and hands back a
 * task's markers when the reader moves, relabels or removes one.
 */
import { createContext, useContext } from "react";

/** A marker: where a phase of `label` starts, in seconds, and on a video its frame. */
export interface PhaseMark {
  readonly label: string;
  readonly time: number;
  readonly frame?: number;
}

export interface PhaseTask {
  readonly taskId: string;
  readonly name: string;
  readonly labels: readonly {
    readonly id: string;
    readonly name: string;
    readonly color: string;
  }[];
  /** The reader's markers, in order of time: their answer. */
  readonly markers: readonly PhaseMark[];
  /** The reader may change the markers (annotation mode, an open slot they may write). */
  readonly editable: boolean;
}

/** The time axis the markers lie on: its length, and a video's frame count. */
export interface PhaseAxis {
  readonly duration: number;
  readonly frames?: number;
}

export interface TimelineLayer {
  /** The series whose timeline this is. */
  readonly seriesId: string;
  /** The open item's phase tasks on that series; none outside a workspace. */
  readonly tasks: readonly PhaseTask[];
  /** The reader changed a task's markers on the timeline. */
  onChange?(taskId: string, markers: readonly PhaseMark[], axis: PhaseAxis): void;
}

export const TimelineLayerContext = createContext<TimelineLayer | null>(null);

/** The workspace's phase tasks, or null where nothing provides them. */
export function useTimelineLayer(): TimelineLayer | null {
  return useContext(TimelineLayerContext);
}
