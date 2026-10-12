// What a video player needs of a container's video track: the decoder configuration and every
// sample's place, in decode order, with the presentation order and times of the frames.
import { invalid } from "./source.ts";

/** One coded sample (a frame) of the track, in decode order. */
export interface VideoSample {
  /** Byte offset of the sample in the file. */
  readonly offset: number;
  readonly size: number;
  /** A key frame (sync sample): decoding can start here. */
  readonly key: boolean;
  /** The sample's frame number (presentation order, from 0). */
  readonly frame: number;
}

export interface VideoTrack {
  readonly container: "mp4" | "webm";
  /** The WebCodecs codec string. */
  readonly codec: string;
  /** The codec configuration record a decoder takes as `description` (avcC, hvcC), if any. */
  readonly description?: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** Every sample in decode order. */
  readonly samples: readonly VideoSample[];
  /** For each frame (presentation order), the index of its sample in `samples`. */
  readonly decodeIndex: readonly number[];
  /** Each frame's presentation time in seconds from the first frame. */
  readonly times: readonly number[];
  /** From the start of the first frame to the end of the last, in seconds. */
  readonly duration: number;
}

/** Most samples a track may have: ten hours at 60 frames per second. */
export const MAX_SAMPLES = 2_160_000;

/** A coded sample before frames are numbered: its presentation time in track units. */
export interface RawSample {
  readonly offset: number;
  readonly size: number;
  readonly key: boolean;
  readonly pts: number;
}

/**
 * Numbers the frames by presentation time (ties in decode order) and lays out the track; `scale`
 * is seconds per time unit and `lastDuration` the duration of the last frame in those units.
 */
export function layOut(
  base: Pick<VideoTrack, "container" | "codec" | "description" | "width" | "height">,
  raw: readonly RawSample[],
  scale: number,
  lastDuration: number,
): VideoTrack {
  if (raw.length === 0) throw invalid("a video track without frames");
  if (raw.length > MAX_SAMPLES) throw invalid("a video track with too many frames");
  if (!raw[0]?.key) throw invalid("a video track that does not start with a key frame");
  const order = raw.map((_, index) => index);
  order.sort((a, b) => (raw[a]?.pts ?? 0) - (raw[b]?.pts ?? 0) || a - b);
  const frameOf = new Array<number>(raw.length);
  for (const [frame, index] of order.entries()) frameOf[index] = frame;
  const first = raw[order[0] ?? 0]?.pts ?? 0;
  const last = raw[order.at(-1) ?? 0]?.pts ?? 0;
  const times = order.map((index) => round(((raw[index]?.pts ?? 0) - first) * scale));
  const duration = round((last - first + Math.max(lastDuration, 0)) * scale);
  if (!(duration > 0)) throw invalid("a video track of no duration");
  return {
    ...base,
    samples: raw.map(({ offset, size, key }, index) => ({
      offset,
      size,
      key,
      frame: frameOf[index] ?? 0,
    })),
    decodeIndex: order,
    times,
    duration,
  };
}

/** Times kept to the microsecond, so they read the same however they were computed. */
const round = (seconds: number) => Math.round(seconds * 1e6) / 1e6;

/** The most frequent of the gaps between successive presentation times (0 for one frame). */
export function typicalGap(sorted: readonly number[]): number {
  const counts = new Map<number, number>();
  for (let i = 1; i < sorted.length; i++) {
    const gap = (sorted[i] ?? 0) - (sorted[i - 1] ?? 0);
    if (gap > 0) counts.set(gap, (counts.get(gap) ?? 0) + 1);
  }
  let best = 0;
  let most = 0;
  for (const [gap, count] of counts) {
    if (count > most || (count === most && gap < best)) [best, most] = [gap, count];
  }
  return best;
}
