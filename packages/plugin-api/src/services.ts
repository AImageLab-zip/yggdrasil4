/**
 * What the host offers a type's input beyond its value: attachments store and fetch
 * encrypted files, temporal and signal types follow the player or the waveform viewer. The task
 * panel provides them through `AnnotationServicesContext`; elsewhere (the wizard's preview, a
 * conflict's saved version) there are none, and inputs show their value without them.
 */
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";

/**
 * An annotation a relation may link: one the reader may see on the target's patient.
 *
 * @deprecated Relations were withdrawn (16 October 2026): the host no longer lists linkable
 * annotations. Kept so plugins built against 1.x still compile.
 */
export interface LinkableAnnotation {
  readonly id: string;
  /** Its task's ID, for a relation task that links only some tasks' annotations. */
  readonly taskId: string;
  /** What readers call it ("Lesions: Tumour 2"), already resolved for display. */
  readonly label: string;
  /** Where it lies ("Baseline › CT"), already resolved for display. */
  readonly description?: string;
}

/** A file stored as an encrypted derived asset: what an attachment's body records of it. */
export interface StoredFile {
  readonly asset: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
}

/** Where the open series' video player is. */
export interface MediaPosition {
  /** The frame on screen, from 0 in presentation order. */
  readonly frame: number;
  /** Its presentation time in seconds from the first frame. */
  readonly time: number;
  /** Every frame's presentation time, in order: their number is the video's frame count. */
  readonly times: readonly number[];
}

/**
 * The open series' video player, for temporal types (intervals, frame tags): the frame on screen,
 * kept current as it plays (`useMediaPosition`), and a way to show another.
 *
 * @deprecated Since 1.7.0 the host offers one time-axis service for videos and recordings
 * (`AnnotationServices.timeAxis`); it still provides this one for plugins built against 1.6.
 */
export interface MediaServices {
  subscribe(listener: () => void): () => void;
  /** The player's position, or null when no video of the field's series is on screen. */
  position(): MediaPosition | null;
  /** Shows frame `frame` in the player. */
  seek(frame: number): void;
}

const noMedia = {
  subscribe: () => () => undefined,
  position: () => null,
};

/** The player's position, kept current; null without a player. */
export function useMediaPosition(media: MediaServices | undefined): MediaPosition | null {
  const source = media ?? noMedia;
  return useSyncExternalStore(source.subscribe, source.position, source.position);
}

/** Where the open series' waveform viewer is. */
export interface SignalPosition {
  /** The cursor, in seconds from the recording's first sample. */
  readonly time: number;
  /** The range the reader selected (start ≤ end, seconds), if any. */
  readonly selection?: readonly [number, number];
  /** The recording's length in seconds. */
  readonly duration: number;
  /** The channels' labels, in the recording's order. */
  readonly channels: readonly string[];
}

/**
 * The open series' waveform viewer, for signal types (intervals, events): its cursor and
 * selection, kept current (`useSignalPosition`), and a way to show another time.
 *
 * @deprecated Since 1.7.0 the host offers one time-axis service for videos and recordings
 * (`AnnotationServices.timeAxis`); it still provides this one for plugins built against 1.6.
 */
export interface SignalServices {
  subscribe(listener: () => void): () => void;
  /** The viewer's position, or null when no recording of the field's series is on screen. */
  position(): SignalPosition | null;
  /** Shows `time` (seconds) in the viewer, its cursor moved there. */
  seek(time: number): void;
}

/** The waveform viewer's position, kept current; null without one. */
export function useSignalPosition(signal: SignalServices | undefined): SignalPosition | null {
  const source = signal ?? noMedia;
  return useSyncExternalStore(source.subscribe, source.position, source.position);
}

/**
 * Where the open series' time axis is (since 1.7.0): a video player's frame, or a waveform
 * viewer's cursor. Times are seconds from the first frame or sample.
 */
export interface TimeAxisPosition {
  /** `video` for a video or cine loop (frames), `signal` for a recording (continuous time). */
  readonly kind: "video" | "signal";
  /** The position: the frame's presentation time, or the cursor. */
  readonly time: number;
  /** The axis's length in seconds. */
  readonly duration: number;
  /** On a video, the frame on screen, from 0 in presentation order. */
  readonly frame?: number;
  /** On a video, every frame's presentation time, in order (their number is the frame count). */
  readonly times?: readonly number[];
  /** On a recording, the range the reader selected (start ≤ end, seconds), if any. */
  readonly selection?: readonly [number, number];
  /** On a recording, the channels' labels in the recording's order. */
  readonly channels?: readonly string[];
}

/**
 * The open series' time axis (since 1.7.0), one service for videos and recordings: the position,
 * kept current as a video plays or the cursor moves (`useTimeAxisPosition`), and a way to show
 * another time or frame. It replaces `media` and `signal`.
 */
export interface TimeAxisServices {
  subscribe(listener: () => void): () => void;
  /** The position, or null when no video or recording of the field's series is on screen. */
  position(): TimeAxisPosition | null;
  /** Shows a time (seconds; a video shows the last frame at or before it) or a video's frame. */
  seek(to: { readonly time: number } | { readonly frame: number }): void;
}

/** The time axis's position, kept current; null without a player or viewer. */
export function useTimeAxisPosition(axis: TimeAxisServices | undefined): TimeAxisPosition | null {
  const source = axis ?? noMedia;
  return useSyncExternalStore(source.subscribe, source.position, source.position);
}

export interface AnnotationServices {
  /**
   * The annotations relations may link on the field's target.
   *
   * @deprecated Relations were withdrawn (16 October 2026): the host no longer provides it.
   */
  readonly linkable?: readonly LinkableAnnotation[];
  /**
   * Encrypts `file` on this device and stores it as a derived asset filed under the field's
   * target; resolves to what the body records. Rejects with an `Error` whose message is a
   * problem slug (`too-large`, `offline`, …) when it could not.
   */
  readonly attach?: (file: File) => Promise<StoredFile>;
  /** Decrypts a stored file and saves it on the reader's device (never in browser storage). */
  readonly download?: (file: StoredFile) => Promise<void>;
  /**
   * The open series' video player, for temporal types.
   *
   * @deprecated Since 1.7.0: `timeAxis`.
   */
  readonly media?: MediaServices;
  /**
   * The open series' waveform viewer, for signal types.
   *
   * @deprecated Since 1.7.0: `timeAxis`.
   */
  readonly signal?: SignalServices;
  /** The open series' time axis (since 1.7.0): a video player or a waveform viewer. */
  readonly timeAxis?: TimeAxisServices;
}

export const AnnotationServicesContext = createContext<AnnotationServices>({});

/** A 1.6 host's video player as a time axis. */
function mediaAxis(media: MediaServices): TimeAxisServices {
  let from: MediaPosition | null = null;
  let last: TimeAxisPosition | null = null;
  return {
    subscribe: media.subscribe,
    position: () => {
      const next = media.position();
      if (next !== from) {
        from = next;
        last = next && {
          kind: "video",
          time: next.time,
          frame: next.frame,
          times: next.times,
          duration: next.times.at(-1) ?? 0,
        };
      }
      return last;
    },
    seek: (to) => {
      if ("frame" in to) media.seek(to.frame);
      else {
        const times = media.position()?.times ?? [];
        let frame = 0;
        while (frame + 1 < times.length && (times[frame + 1] ?? 0) <= to.time + 1e-9) frame++;
        media.seek(frame);
      }
    },
  };
}

/** A 1.6 host's waveform viewer as a time axis. */
function signalAxis(signal: SignalServices): TimeAxisServices {
  let from: SignalPosition | null = null;
  let last: TimeAxisPosition | null = null;
  return {
    subscribe: signal.subscribe,
    position: () => {
      const next = signal.position();
      if (next !== from) {
        from = next;
        last = next && { kind: "signal", ...next };
      }
      return last;
    },
    seek: (to) => {
      if ("time" in to) signal.seek(to.time);
    },
  };
}

/**
 * The open series' time axis (since 1.7.0): the host's `timeAxis`, or, from a host that offers
 * only the older services, its video player or waveform viewer as one.
 */
export function useTimeAxis(): TimeAxisServices | undefined {
  const { timeAxis, media, signal } = useContext(AnnotationServicesContext);
  return useMemo(
    () => timeAxis ?? (media ? mediaAxis(media) : signal ? signalAxis(signal) : undefined),
    [timeAxis, media, signal],
  );
}

/** The host's services for the input being rendered (none outside a task panel). */
export function useAnnotationServices(): AnnotationServices {
  return useContext(AnnotationServicesContext);
}

/**
 * A typed position on a time axis: a frame number (from 1, as players show them: `125`), a
 * timecode (`1:02.5`, `1:02:03.250`) or seconds (`62.5s`). Null when it is none of these.
 */
export function parseTimePosition(
  text: string,
): { readonly frame: number } | { readonly time: number } | null {
  const value = text.trim();
  if (/^\d+$/.test(value)) {
    const frame = Number(value);
    return frame >= 1 ? { frame: frame - 1 } : null;
  }
  const seconds = /^(\d+(?:\.\d+)?)\s*s$/i.exec(value);
  if (seconds) return { time: Number(seconds[1]) };
  const code = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(value);
  if (!code) return null;
  const [hours, minutes, secs] = [Number(code[1] ?? 0), Number(code[2]), Number(code[3])];
  if (secs >= 60 || (code[1] !== undefined && minutes >= 60)) return null;
  return { time: hours * 3600 + minutes * 60 + secs };
}

/** `m:ss.mmm` (or `h:mm:ss.mmm`) for a time in seconds. */
export function timecode(seconds: number): string {
  const millis = Math.round(Math.max(0, seconds) * 1000);
  const hours = Math.floor(millis / 3_600_000);
  const minutes = Math.floor(millis / 60_000) % 60;
  const secs = Math.floor(millis / 1000) % 60;
  const rest = String(millis % 1000).padStart(3, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${ss}.${rest}`
    : `${minutes}:${ss}.${rest}`;
}
