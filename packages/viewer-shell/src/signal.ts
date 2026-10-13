/**
 * Recordings in the workspace (WP-91): what the waveform viewer draws and marks, and what the
 * host asks of it. The host lists the open series' signal tasks with the reader's marks (each
 * task's answer); the viewer reports its cursor and selection (the task panel's signal fields mark
 * them) and hands back a task's marks when the reader adds, moves or removes one.
 */
import { createContext, useContext } from "react";

/** An interval (`end` > `start`, or equal) or an event (`end` = `start`), in seconds. */
export interface SignalMark {
  readonly label: string;
  readonly start: number;
  readonly end: number;
  /** Zero-based channels; every channel when absent. */
  readonly channels?: readonly number[];
}

export interface SignalTaskLayer {
  readonly taskId: string;
  readonly name: string;
  /** `interval` marks time ranges, `event` single times. */
  readonly kind: "interval" | "event";
  readonly labels: readonly {
    readonly id: string;
    readonly name: string;
    readonly color: string;
  }[];
  /** The reader's marks: their answer. */
  readonly marks: readonly SignalMark[];
  /** The reader may change the marks (an open slot they may write). */
  readonly editable: boolean;
}

/** The viewer's cursor and selection on a series. */
export interface SignalCursor {
  readonly seriesId: string;
  readonly time: number;
  readonly selection?: readonly [number, number];
  readonly duration: number;
  readonly channels: readonly string[];
}

export interface SignalLayer {
  /** The open series' signal tasks; none outside a workspace. */
  readonly tasks: readonly SignalTaskLayer[];
  /** A time the host asks the series' viewer to show; a new request has a new `nonce`. */
  readonly seek?: { readonly seriesId: string; readonly time: number; readonly nonce: number };
  /** The reader changed a task's marks in the viewer. */
  onChange?(taskId: string, marks: readonly SignalMark[]): void;
  /** The viewer's cursor or selection moved. */
  onCursor?(cursor: SignalCursor | null): void;
}

export const SignalLayerContext = createContext<SignalLayer | null>(null);

/** The workspace's signal state, or null where nothing provides it. */
export function useSignalLayer(): SignalLayer | null {
  return useContext(SignalLayerContext);
}
