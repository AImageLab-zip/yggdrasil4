/**
 * What the host offers a type's input beyond its value (WP-84): attachments store and fetch
 * encrypted files, temporal and signal types follow the player or the waveform viewer. The task
 * panel provides them through `AnnotationServicesContext`; elsewhere (the wizard's preview, a
 * conflict's saved version) there are none, and inputs show their value without them.
 */
import { createContext, useContext, useSyncExternalStore } from "react";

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

/** Where the open series' video player is (WP-87). */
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

/** Where the open series' waveform viewer is (WP-91). */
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
  /** The open series' video player (WP-87), for temporal types. */
  readonly media?: MediaServices;
  /** The open series' waveform viewer (WP-91), for signal types. */
  readonly signal?: SignalServices;
}

export const AnnotationServicesContext = createContext<AnnotationServices>({});

/** The host's services for the input being rendered (none outside a task panel). */
export function useAnnotationServices(): AnnotationServices {
  return useContext(AnnotationServicesContext);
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
