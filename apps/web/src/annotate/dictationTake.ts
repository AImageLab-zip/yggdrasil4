/**
 * One take of dictation (spec §6, §12): what the reader says between pressing Dictate and pressing
 * it again, as the processor's utterances (`specs/processor/api-v1.md` §6.3). Pure: the hook
 * (`dictation.ts`) feeds it the microphone's chunks and the processor's messages, sends what it
 * returns and inserts the finished texts.
 *
 * - **Nothing said before the processor is ready is lost:** the microphone opens with the
 *   session, and chunks captured while the session starts are held and sent, in order, once it
 *   is ready.
 * - **Long takes:** an utterance is at most `MAX_UTTERANCE_SECONDS`. Past `rollAfter` seconds the
 *   take ends the utterance at the next quiet chunk (a pause), and at `rollBy` seconds whatever is
 *   said, and goes on with the next utterance, so the reader may talk for as long as they like.
 * - **In order:** each utterance's final text is handed out once every earlier one has its own,
 *   so the answer grows in the order things were said.
 */
import { MAX_UTTERANCE_SECONDS, SAMPLE_RATE } from "./pcm.ts";

/** A message the take wants sent to the processor. */
export type TakeMessage =
  | {
      readonly type: "audio";
      readonly utterance: number;
      readonly chunk: number;
      readonly samples: Int16Array;
    }
  | { readonly type: "end"; readonly utterance: number };

/** An utterance's final text, with its samples when the task keeps voices. */
export interface FinishedUtterance {
  readonly utterance: number;
  readonly text: string;
  /** The utterance's samples (16 kHz), only on a task that keeps voices. */
  readonly samples: readonly Int16Array[] | null;
  readonly seconds: number;
  /** The take's first text: joined to the answer as a new paragraph, the next ones as a sentence. */
  readonly first: boolean;
}

export interface TakeOptions {
  /** The number of the take's first utterance (a session numbers its utterances from 1). */
  readonly utterance: number;
  /** Keep each utterance's samples for its recording. */
  readonly keepAudio: boolean;
  /** Seconds after which an utterance ends at the next pause. */
  readonly rollAfter?: number;
  /** Seconds at which an utterance ends whatever is said (below the protocol's limit). */
  readonly rollBy?: number;
}

/** Below this RMS (of full scale) a chunk is a pause. */
const QUIET_RMS = 0.02;

/** Whether a chunk is quiet enough to end an utterance in. */
export function quiet(samples: Int16Array): boolean {
  if (samples.length === 0) return true;
  let sum = 0;
  for (const sample of samples) sum += (sample / 0x8000) ** 2;
  return Math.sqrt(sum / samples.length) < QUIET_RMS;
}

interface Utterance {
  readonly number: number;
  samples: number;
  chunks: number;
  held: Int16Array[];
  partial: string;
  /** Its final text came (or it failed): no more partials. */
  final: string | null;
  ended: boolean;
}

export class DictationTake {
  private readonly keepAudio: boolean;
  private readonly rollAfter: number;
  private readonly rollBy: number;
  private readonly utterances: Utterance[] = [];
  /** Messages held until the session is ready. */
  private pending: TakeMessage[] = [];
  private isReady = false;
  private stopped = false;
  private total = 0;
  private handedOut = 0;

  constructor({
    utterance,
    keepAudio,
    rollAfter = MAX_UTTERANCE_SECONDS - 60,
    rollBy = MAX_UTTERANCE_SECONDS - 5,
  }: TakeOptions) {
    this.keepAudio = keepAudio;
    this.rollAfter = rollAfter * SAMPLE_RATE;
    this.rollBy = rollBy * SAMPLE_RATE;
    this.utterances.push(this.next(utterance));
  }

  private next(number: number): Utterance {
    return { number, samples: 0, chunks: 0, held: [], partial: "", final: null, ended: false };
  }

  private get current(): Utterance {
    return this.utterances[this.utterances.length - 1] as Utterance;
  }

  /** The number the session's next take starts at. */
  get nextUtterance(): number {
    return this.current.number + 1;
  }

  /** Seconds captured in the whole take. */
  get seconds(): number {
    return this.total / SAMPLE_RATE;
  }

  /** What the processor heard so far of the utterances without a final text, in order. */
  get partial(): string {
    return this.utterances
      .filter((u) => u.final === null && u.partial !== "")
      .map((u) => u.partial)
      .join(" ");
  }

  /** Some text of the take went into the answer: what follows joins it as a sentence. */
  get opened(): boolean {
    return this.utterances.slice(0, this.handedOut).some((u) => (u.final ?? "") !== "");
  }

  /** The reader stopped and every utterance has its final text. */
  get done(): boolean {
    return this.stopped && this.utterances.every((u) => u.final !== null);
  }

  get ready(): boolean {
    return this.isReady;
  }

  private out(messages: TakeMessage[]): TakeMessage[] {
    if (this.isReady) return messages;
    this.pending.push(...messages);
    return [];
  }

  /** A chunk from the microphone: the messages to send now (none while the session starts). */
  capture(samples: Int16Array): TakeMessage[] {
    if (this.stopped) return [];
    const messages: TakeMessage[] = [];
    let at = this.current;
    // A long utterance ends at a pause, or just before the protocol's limit, and the take goes on.
    if (
      at.samples >= this.rollBy ||
      (at.samples >= this.rollAfter && quiet(samples)) ||
      at.samples + samples.length > MAX_UTTERANCE_SECONDS * SAMPLE_RATE
    ) {
      at.ended = true;
      messages.push({ type: "end", utterance: at.number });
      at = this.next(at.number + 1);
      this.utterances.push(at);
    }
    at.samples += samples.length;
    this.total += samples.length;
    if (this.keepAudio) at.held.push(samples);
    messages.push({ type: "audio", utterance: at.number, chunk: at.chunks++, samples });
    return this.out(messages);
  }

  /** The session is ready: what was held, to send now. */
  setReady(): TakeMessage[] {
    this.isReady = true;
    const held = this.pending;
    this.pending = [];
    return held;
  }

  /** The reader pressed Dictate again: ends the current utterance (sent once ready). */
  stop(): TakeMessage[] {
    if (this.stopped) return [];
    this.stopped = true;
    const at = this.current;
    // An utterance with no audio has nothing to finish: it is done, with no text.
    if (at.samples === 0) {
      at.final = "";
      at.ended = true;
      return [];
    }
    at.ended = true;
    return this.out([{ type: "end", utterance: at.number }]);
  }

  /** Text heard so far of an utterance of the take. */
  heard(utterance: number, text: string): void {
    const at = this.utterances.find((u) => u.number === utterance);
    if (at && at.final === null) at.partial = text;
  }

  /** An utterance's final text: the finished utterances that can now go into the answer. */
  finish(utterance: number, text: string): FinishedUtterance[] {
    const at = this.utterances.find((u) => u.number === utterance);
    if (!at || at.final !== null) return [];
    at.final = text.trim();
    at.partial = "";
    const out: FinishedUtterance[] = [];
    while (this.handedOut < this.utterances.length) {
      const next = this.utterances[this.handedOut] as Utterance;
      if (next.final === null) break;
      this.handedOut++;
      if (next.final !== "") {
        out.push({
          utterance: next.number,
          text: next.final,
          samples: this.keepAudio ? next.held : null,
          seconds: next.samples / SAMPLE_RATE,
          first: !this.utterances.slice(0, this.handedOut - 1).some((u) => u.final),
        });
      }
      next.held = [];
    }
    return out;
  }

  /** Whether `utterance` is one of the take's. */
  owns(utterance: number): boolean {
    return this.utterances.some((u) => u.number === utterance);
  }
}

/**
 * `addition` appended to the answer `before`: as it is when the answer is empty or ends in white
 * space, else after `separator` (a new line for a new take on a multiline answer, a space
 * otherwise).
 */
export function joinText(before: string, addition: string, separator: string): string {
  if (addition === "") return before;
  if (before === "" || /\s$/.test(before)) return `${before}${addition}`;
  return `${before}${separator}${addition}`;
}

/** Seconds as `m:ss` (or `h:mm:ss`), for the take's timer. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const s = whole % 60;
  const m = Math.floor(whole / 60) % 60;
  const h = Math.floor(whole / 3600);
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
