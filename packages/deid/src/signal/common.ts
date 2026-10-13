// What the signal formats share (WP-91).
import { DeidError } from "../errors.ts";

/** A file that is not a valid file of its format. */
export const invalidSignal = (message: string) => new DeidError("format", message);

/**
 * A valid recording in a form this app does not read (EDF+D, WFDB multi-segment records or
 * compressed formats, DICOM waveforms in µ-law): refused at ingest with a message to convert it,
 * never converted in the browser.
 */
export class UnsupportedSignal extends DeidError {
  constructor(message: string) {
    super("format", message);
    this.name = "UnsupportedSignal";
  }
}

/** One channel's samples over a stretch of the recording, as physical values (NaN: no sample). */
export interface SignalWindow {
  /** Seconds from the recording's first sample to `values[0]`. */
  readonly start: number;
  /** Samples per second. */
  readonly rate: number;
  readonly values: Float32Array;
}

/** A recording's channels, which are never none. */
export function channelList<T>(channels: T[]): [T, ...T[]] {
  if (channels.length === 0) throw invalidSignal("The recording has no channels");
  return channels as [T, ...T[]];
}
