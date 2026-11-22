/**
 * The video player's one controller: whether it plays, at what rate, and which frame it shows.
 * Everything that moves the player goes through it (the play button, the scrubber, the step
 * buttons and keys, the host's seeks), so a jump pauses playback first and lands on its frame:
 * frames are shown one after the other, a seek waits for the frame being decoded, and the
 * playback loop stops before it can show another.
 */

import { frameAt } from "@yggdrasil/viewer-shell";

export { frameAt };

export interface PlaybackOptions {
  /** Shows frame `frame` (from 0) of the video on screen; resolves once it is on screen. */
  readonly show: (frame: number) => Promise<void>;
  /** The frame on screen, from 0. */
  readonly current: () => number;
  /** The clock, in milliseconds. */
  readonly now?: () => number;
  /** Waits for the next frame to paint. */
  readonly tick?: () => Promise<void>;
}

export interface PlaybackState {
  readonly playing: boolean;
  readonly rate: number;
  /** Playing goes on from the first frame after the last. */
  readonly loop: boolean;
}

/** Clips up to this long (seconds: a heart cycle, an echo loop) loop by default. */
export const LOOP_UP_TO = 10;

const nextPaint = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

export class Playback {
  private times: readonly number[] = [];
  private duration = 0;
  private state: PlaybackState = { playing: false, rate: 1, loop: false };
  /** Bumped by every pause, seek and rate change: a playback loop of an older run stops. */
  private run = 0;
  /** The frame being shown, if any: the next one is shown after it. */
  private showing: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly tick: () => Promise<void>;

  constructor(private readonly options: PlaybackOptions) {
    this.now = options.now ?? (() => performance.now());
    this.tick = options.tick ?? nextPaint;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The same object while nothing changed, as `useSyncExternalStore` needs. */
  readonly snapshot = (): PlaybackState => this.state;

  get playing(): boolean {
    return this.state.playing;
  }

  /** The frame on screen, from 0. */
  get frame(): number {
    return this.options.current();
  }

  /** The video on screen: its frames' times and duration in seconds. Another one pauses. */
  load(times: readonly number[], duration: number): void {
    if (times === this.times && duration === this.duration) return;
    this.pause();
    this.times = times;
    this.duration = duration;
    this.set({ loop: duration <= LOOP_UP_TO });
  }

  /** Whether playing goes on from the first frame after the last. */
  setLoop(loop: boolean): void {
    if (loop !== this.state.loop) this.set({ loop });
  }

  play(): void {
    if (this.state.playing || this.times.length < 2) return;
    this.set({ playing: true });
    void this.loop(++this.run);
  }

  pause(): void {
    this.run++;
    if (this.state.playing) this.set({ playing: false });
  }

  toggle(): void {
    if (this.state.playing) this.pause();
    else this.play();
  }

  /** Plays at `rate` times real time, going on from the frame on screen if playing. */
  setRate(rate: number): void {
    if (rate === this.state.rate) return;
    const playing = this.state.playing;
    this.pause();
    this.set({ rate });
    if (playing) this.play();
  }

  /** Pauses, then shows `frame` (clamped to the video); resolves once it is on screen. */
  seek(frame: number): Promise<void> {
    this.pause();
    const last = Math.max(0, this.times.length - 1);
    return this.show(Math.min(Math.max(0, Math.round(frame)), last));
  }

  /** Pauses; resolves once the frame being shown, if any, is on screen. */
  stop(): Promise<void> {
    this.pause();
    return this.showing;
  }

  private set(change: Partial<PlaybackState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  /** Shows `frame` after the frame being shown, so the last one asked for is the one on screen. */
  private show(frame: number): Promise<void> {
    const shown = this.showing.then(() =>
      frame === this.options.current() ? undefined : this.options.show(frame),
    );
    this.showing = shown.catch(() => undefined);
    return shown;
  }

  /** Shows the frame whose time the clock reached, skipping those still decoding. */
  private async loop(run: number): Promise<void> {
    const times = this.times;
    const count = times.length;
    const current = this.options.current();
    const start = current >= count - 1 ? 0 : current;
    let from = times[start] ?? 0;
    const rate = this.state.rate;
    try {
      if (start !== current) await this.show(start);
      let clock = this.now();
      while (run === this.run) {
        const at = from + ((this.now() - clock) / 1000) * rate;
        const next = frameAt(times, at);
        if (next !== this.options.current()) await this.show(next);
        if (run !== this.run) return;
        if (next >= count - 1 && at >= this.duration) {
          if (!this.state.loop) {
            this.pause();
            return;
          }
          // Again from the first frame.
          await this.show(0);
          if (run !== this.run) return;
          from = times[0] ?? 0;
          clock = this.now();
        }
        await this.tick();
      }
    } catch {
      // A frame that would not decode: playback stops there.
      if (run === this.run) this.pause();
    }
  }
}
