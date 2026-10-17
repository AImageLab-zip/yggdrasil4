/**
 * The video player's controls (WP-87): play and pause at a chosen rate, step between the frames a
 * task annotates (its annotation frame rate, `annotationFrames`), and a scrubber marking them. The
 * stack viewer shows the frames; this bar only moves it.
 */
import { Menu, MenuItem, MenuTrigger } from "@yggdrasil/ui";
import { annotationFrames, timecode, useShortcut } from "@yggdrasil/viewer-shell";
import { Gauge, Pause, Play, StepBack, StepForward } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button as RACButton, Slider, SliderThumb, SliderTrack } from "react-aria-components";
import { defineMessage, defineMessages, useIntl } from "react-intl";

const messages = defineMessages({
  group: { id: "video.group", defaultMessage: "Video player" },
  play: { id: "video.play", defaultMessage: "Play" },
  pause: { id: "video.pause", defaultMessage: "Pause" },
  previous: { id: "video.previous", defaultMessage: "Previous annotation frame" },
  next: { id: "video.next", defaultMessage: "Next annotation frame" },
  rate: { id: "video.rate", defaultMessage: "Playback rate" },
  position: { id: "video.position", defaultMessage: "Position in the video" },
});
const where = defineMessage<{ time: string; duration: string; frame: number; frames: number }>({
  id: "video.where",
  defaultMessage: "{time} / {duration} · frame {frame} of {frames}",
});
const annotated = defineMessage<{ rate: number }>({
  id: "video.annotated",
  defaultMessage: "Annotating {rate} {rate, plural, one {frame} other {frames}} per second",
});
const rateName = defineMessage<{ rate: number }>({
  id: "video.rateValue",
  defaultMessage: "{rate}×",
});

const RATES = [0.25, 0.5, 1, 2, 4] as const;
/** Annotated frames marked on the scrubber up to this many (beyond, the marks would merge). */
const MAX_MARKS = 600;

export interface VideoBarProps {
  /** Each frame's presentation time in seconds. */
  readonly times: readonly number[];
  readonly duration: number;
  /** The frame on screen. */
  readonly frame: number;
  /** Shows a frame; resolves once it is on screen. */
  readonly go: (frame: number) => Promise<void>;
  /** The annotation frame rate the step buttons and keys follow; every frame when absent. */
  readonly frameRate?: number;
  /** The viewer is the active cell: the bar shows and takes its keys. */
  readonly controls: boolean;
  /** The arrow keys are free (no shape is being edited with them). */
  readonly keys: boolean;
}

/** The last frame shown at or before `time`. */
function frameAt(times: readonly number[], time: number): number {
  let [low, high] = [0, times.length - 1];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((times[middle] ?? 0) <= time + 1e-9) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function VideoBar({ times, duration, frame, go, frameRate, controls, keys }: VideoBarProps) {
  const intl = useIntl();
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const goRef = useRef(go);
  goRef.current = go;
  const marks = useMemo(() => annotationFrames(times, frameRate), [times, frameRate]);
  const count = times.length;

  // Playback: the frame whose time the clock reached, skipping those still decoding.
  useEffect(() => {
    if (!playing) return;
    let stopped = false;
    const start = frameRef.current >= count - 1 ? 0 : frameRef.current;
    const from = times[start] ?? 0;
    const clock = performance.now();
    void (async () => {
      if (start !== frameRef.current) await goRef.current(start);
      while (!stopped) {
        const at = from + ((performance.now() - clock) / 1000) * rate;
        const next = frameAt(times, at);
        if (next !== frameRef.current) await goRef.current(next);
        if (next >= count - 1 && at >= duration) {
          setPlaying(false);
          return;
        }
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    })();
    return () => {
      stopped = true;
    };
  }, [playing, rate, times, count, duration]);

  const step = (direction: 1 | -1) => {
    setPlaying(false);
    const current = frameRef.current;
    const target =
      direction > 0
        ? marks.find((mark) => mark > current)
        : marks.findLast((mark) => mark < current);
    if (target !== undefined) void go(target);
  };

  const group = intl.formatMessage(messages.group);
  const playLabel = intl.formatMessage(playing ? messages.pause : messages.play);
  useShortcut(
    controls
      ? {
          id: "video.play",
          keys: "space",
          label: intl.formatMessage(messages.play),
          group,
          run: () => setPlaying((value) => !value),
        }
      : null,
  );
  useShortcut(
    controls && keys
      ? {
          id: "video.previous",
          keys: "arrowleft",
          label: intl.formatMessage(messages.previous),
          group,
          run: () => step(-1),
        }
      : null,
  );
  useShortcut(
    controls && keys
      ? {
          id: "video.next",
          keys: "arrowright",
          label: intl.formatMessage(messages.next),
          group,
          run: () => step(1),
        }
      : null,
  );

  if (!controls) return null;
  const button =
    "inline-flex size-8 shrink-0 items-center justify-center rounded-control text-white outline-none hover:bg-white/15 focus-visible:focus-ring";
  const time = times[frame] ?? 0;
  return (
    <fieldset
      className="absolute inset-x-0 bottom-0 z-10 m-0 flex min-w-0 flex-col gap-1 border-0 bg-black/70 px-2 pt-1 pb-1.5 text-white"
      data-guide="video-bar"
      aria-label={group}
    >
      <Slider
        aria-label={intl.formatMessage(messages.position)}
        minValue={0}
        maxValue={Math.max(0, count - 1)}
        value={frame}
        onChange={(value) => {
          setPlaying(false);
          void go(Array.isArray(value) ? (value[0] ?? 0) : value);
        }}
        className="w-full"
        data-guide="video-scrubber"
      >
        <SliderTrack className="relative h-5 w-full">
          <div
            aria-hidden
            className="absolute top-1/2 h-0.5 w-full -translate-y-1/2 rounded-full bg-white/30"
          />
          {frameRate && marks.length <= MAX_MARKS && count > 1 && (
            <div aria-hidden className="absolute inset-0" data-guide="video-marks">
              {marks.map((mark) => (
                <span
                  key={mark}
                  className="absolute top-1/2 h-2.5 w-px -translate-y-1/2 bg-amber-300/80"
                  style={{ left: `${(mark / (count - 1)) * 100}%` }}
                />
              ))}
            </div>
          )}
          <SliderThumb className="top-1/2 size-3.5 rounded-full border-2 border-white bg-ash-600 outline-none data-focus-visible:focus-ring" />
        </SliderTrack>
      </Slider>
      <div className="flex items-center gap-1">
        <RACButton
          aria-label={playLabel}
          className={button}
          onPress={() => setPlaying((value) => !value)}
          data-guide="video-play"
        >
          {playing ? (
            <Pause aria-hidden className="size-4" />
          ) : (
            <Play aria-hidden className="size-4" />
          )}
        </RACButton>
        <RACButton
          aria-label={intl.formatMessage(messages.previous)}
          className={button}
          onPress={() => step(-1)}
          data-guide="video-previous"
        >
          <StepBack aria-hidden className="size-4" />
        </RACButton>
        <RACButton
          aria-label={intl.formatMessage(messages.next)}
          className={button}
          onPress={() => step(1)}
          data-guide="video-next"
        >
          <StepForward aria-hidden className="size-4" />
        </RACButton>
        <MenuTrigger>
          <RACButton
            aria-label={intl.formatMessage(messages.rate)}
            className={`${button} w-auto gap-1 px-2 font-mono text-xs`}
            data-guide="video-rate"
          >
            <Gauge aria-hidden className="size-4" />
            {intl.formatMessage(rateName, { rate })}
          </RACButton>
          <Menu
            aria-label={intl.formatMessage(messages.rate)}
            onAction={(key) => setRate(Number(key))}
          >
            {RATES.map((value) => (
              <MenuItem key={value} id={String(value)}>
                {intl.formatMessage(rateName, { rate: value })}
              </MenuItem>
            ))}
          </Menu>
        </MenuTrigger>
        <p className="ms-1 min-w-0 truncate font-mono text-xs" data-guide="video-time">
          {intl.formatMessage(where, {
            time: timecode(time),
            duration: timecode(duration),
            frame: frame + 1,
            frames: count,
          })}
        </p>
        {frameRate && (
          <p className="ms-auto truncate text-xs text-white/80" data-guide="video-rate-note">
            {intl.formatMessage(annotated, { rate: frameRate })}
          </p>
        )}
      </div>
    </fieldset>
  );
}
