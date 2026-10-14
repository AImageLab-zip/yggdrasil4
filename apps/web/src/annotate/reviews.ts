/**
 * Verdicts in progress (spec §6 review, CLAUDE.md's autosave invariant): the reason a reviewer
 * types is kept on the device (a `review-draft`, specs/ygg1 §10.6) a moment after each keystroke,
 * so it survives Cancel, a reload, a closed tab and the keys locking. A confirmed verdict is kept
 * there too before it is sent; one that cannot be sent now (offline, an ended session, a server
 * error) stays queued and is retried with back-off, and after a reload or a new sign-in it is
 * sent from the device. A verdict the server refuses for good (the annotation changed since) is
 * dropped from the queue with its reason kept and the refusal shown.
 *
 * Like the annotation session, the store is the workspace page's, not the dialog's.
 */

import { isTransient } from "@yggdrasil/upload/retry";
import { ApiError } from "../api/client.ts";

export type Verdict = "accepted" | "rejected";

/** A verdict confirmed and waiting to be sent. */
export interface QueuedVerdict {
  readonly verdict: Verdict;
  /** The annotation revision it was given on. */
  readonly revision: number;
}

export interface ReviewState {
  readonly annotationId: string;
  /** The reason typed so far. */
  readonly reason: string;
  readonly queued?: QueuedVerdict;
  readonly sending: boolean;
  /** Why the last send failed: `offline`, or a problem slug. */
  readonly error?: string;
  /** The last failure will not go away by retrying (the queue was dropped). */
  readonly refused?: boolean;
}

/** What the store needs from the API and the crypto worker. */
export interface ReviewBackend {
  send(annotationId: string, queued: QueuedVerdict, reason: string): Promise<void>;
  saveLocal(annotationId: string, text: string): Promise<void>;
  /** Every review draft of the project; one that does not open comes back with its error. */
  loadLocal(): Promise<
    readonly ({ annotationId: string; text: string } | { annotationId: string; error: string })[]
  >;
  deleteLocal(annotationId: string): Promise<void>;
}

export interface ReviewTiming {
  /** Delay from a keystroke to the device draft. */
  readonly localMs: number;
  readonly retryMs: number;
  readonly maxRetryMs: number;
}

const TIMING: ReviewTiming = { localMs: 250, retryMs: 5000, maxRetryMs: 60_000 };
const FORMAT = 1;

export function encodeReview(state: Pick<ReviewState, "reason" | "queued">): string {
  return JSON.stringify({
    v: FORMAT,
    reason: state.reason,
    ...(state.queued && { queued: state.queued }),
    savedAt: new Date().toISOString(),
  });
}

export function decodeReview(text: string): Pick<ReviewState, "reason" | "queued"> | null {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (value.v !== FORMAT || typeof value.reason !== "string") return null;
    const queued = value.queued as Partial<QueuedVerdict> | undefined;
    const valid =
      queued &&
      (queued.verdict === "accepted" || queued.verdict === "rejected") &&
      Number.isInteger(queued.revision);
    return {
      reason: value.reason,
      ...(valid && {
        queued: { verdict: queued.verdict, revision: queued.revision } as QueuedVerdict,
      }),
    };
  } catch {
    return null;
  }
}

/** Whether a failed send may succeed later: no answer, 401, 408, 429 or a 5xx. */
export function retryable(error: unknown): boolean {
  if (isTransient(error)) return true;
  if (error instanceof ApiError) return error.status === 401;
  // A failure of our own (sealing while the keys lock): try again.
  return true;
}

function codeOf(error: unknown): string {
  if (isTransient(error)) return "offline";
  if (error instanceof ApiError) return error.slug || `http-${error.status}`;
  return "error";
}

export class ReviewDrafts {
  private states = new Map<string, ReviewState>();
  private readonly listeners = new Set<() => void>();
  private readonly localTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly retries = new Map<string, number>();
  /** Device writes per annotation, one at a time. */
  private readonly writes = new Map<string, Promise<void>>();
  private closed = false;
  /** Called after a verdict reached the server (the page refreshes its lists). */
  onSent: (annotationId: string) => void = () => {};
  /** Settles once the drafts kept on the device are read. */
  readonly ready: Promise<void>;
  /** Drafts kept on the device that do not open (listed with the other unsaved drafts). */
  unreadable: readonly { annotationId: string; error: string }[] = [];

  constructor(
    private readonly backend: ReviewBackend,
    private readonly timing: ReviewTiming = TIMING,
  ) {
    this.ready = backend.loadLocal().then(
      (entries) => {
        const unreadable: { annotationId: string; error: string }[] = [];
        for (const entry of entries) {
          if ("error" in entry) {
            unreadable.push(entry);
            continue;
          }
          const decoded = decodeReview(entry.text);
          if (!decoded || this.states.has(entry.annotationId)) continue;
          this.states.set(entry.annotationId, {
            annotationId: entry.annotationId,
            ...decoded,
            sending: false,
          });
        }
        this.unreadable = unreadable;
        this.notify();
        for (const state of this.states.values()) {
          if (state.queued) void this.send(state.annotationId);
        }
      },
      () => {},
    );
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ReadonlyMap<string, ReviewState> => this.states;

  get(annotationId: string): ReviewState | undefined {
    return this.states.get(annotationId);
  }

  private notify(): void {
    this.states = new Map(this.states);
    for (const listener of this.listeners) listener();
  }

  private put(state: ReviewState): void {
    this.states.set(state.annotationId, state);
    this.notify();
  }

  /** The reviewer typed `reason` for annotation `annotationId`. */
  setReason(annotationId: string, reason: string): void {
    const state = this.states.get(annotationId);
    if (state?.reason === reason) return;
    this.put({
      annotationId,
      sending: false,
      ...state,
      reason,
    });
    this.scheduleLocal(annotationId);
  }

  private scheduleLocal(annotationId: string): void {
    if (this.closed) return;
    clearTimeout(this.localTimers.get(annotationId));
    this.localTimers.set(
      annotationId,
      setTimeout(() => void this.writeLocal(annotationId), this.timing.localMs),
    );
  }

  /** Keeps the annotation's draft on the device, or deletes it once nothing is left to keep. */
  private writeLocal(annotationId: string): Promise<void> {
    clearTimeout(this.localTimers.get(annotationId));
    this.localTimers.delete(annotationId);
    const write = (this.writes.get(annotationId) ?? Promise.resolve())
      .then(async () => {
        if (this.closed) return;
        const state = this.states.get(annotationId);
        if (!state || (!state.queued && state.reason.trim() === "")) {
          await this.backend.deleteLocal(annotationId);
        } else {
          await this.backend.saveLocal(annotationId, encodeReview(state));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (this.writes.get(annotationId) === write) this.writes.delete(annotationId);
      });
    this.writes.set(annotationId, write);
    return write;
  }

  /**
   * Gives verdict `verdict` on revision `revision`: kept on the device first, then sent. Resolves
   * "sent", or "queued" when it could not be sent now and will be retried; throws when the server
   * refused it for good (the reason is kept).
   */
  async confirm(
    annotationId: string,
    verdict: Verdict,
    revision: number,
  ): Promise<"sent" | "queued"> {
    const state = this.states.get(annotationId);
    this.put({
      annotationId,
      reason: state?.reason ?? "",
      queued: { verdict, revision },
      sending: false,
    });
    await this.writeLocal(annotationId);
    return this.send(annotationId, true);
  }

  private async send(annotationId: string, rethrow = false): Promise<"sent" | "queued"> {
    clearTimeout(this.retryTimers.get(annotationId));
    this.retryTimers.delete(annotationId);
    const state = this.states.get(annotationId);
    if (!state?.queued || state.sending || this.closed) return "queued";
    this.put({ ...state, sending: true, error: undefined, refused: undefined });
    try {
      await this.backend.send(annotationId, state.queued, state.reason.trim());
    } catch (error) {
      const now = this.states.get(annotationId) ?? state;
      if (retryable(error)) {
        const attempt = (this.retries.get(annotationId) ?? 0) + 1;
        this.retries.set(annotationId, attempt);
        this.put({ ...now, sending: false, error: codeOf(error) });
        if (!this.closed) {
          const delay = Math.min(this.timing.retryMs * 2 ** (attempt - 1), this.timing.maxRetryMs);
          this.retryTimers.set(
            annotationId,
            setTimeout(() => void this.send(annotationId), delay),
          );
        }
        return "queued";
      }
      // Refused for good: the verdict leaves the queue; the reason stays for another try.
      this.retries.delete(annotationId);
      this.put({
        annotationId,
        reason: now.reason,
        sending: false,
        error: codeOf(error),
        refused: true,
      });
      await this.writeLocal(annotationId);
      if (rethrow) throw error;
      return "queued";
    }
    this.retries.delete(annotationId);
    this.states.delete(annotationId);
    this.notify();
    await this.writeLocal(annotationId);
    this.onSent(annotationId);
    return "sent";
  }

  /** Sends every queued verdict now (the connection came back). */
  retryNow(): void {
    for (const state of this.states.values()) {
      if (state.queued && !state.sending) void this.send(state.annotationId);
    }
  }

  /** Forgets the draft of `annotationId`: its reason and any verdict waiting. */
  discard(annotationId: string): void {
    clearTimeout(this.retryTimers.get(annotationId));
    this.retryTimers.delete(annotationId);
    this.states.delete(annotationId);
    this.notify();
    void this.writeLocal(annotationId);
  }

  /** Forgets a draft that does not open. */
  async discardUnreadable(annotationId: string): Promise<void> {
    await this.backend.deleteLocal(annotationId).catch(() => {});
    this.unreadable = this.unreadable.filter((entry) => entry.annotationId !== annotationId);
    this.notify();
  }

  /** Writes every pending device draft now (the tab is going away). */
  flushLocal(): void {
    for (const annotationId of [...this.localTimers.keys()]) void this.writeLocal(annotationId);
  }

  /** Writes every pending device draft and waits (the keys are about to lock). */
  async keepLocal(): Promise<void> {
    this.flushLocal();
    await Promise.all([...this.writes.values()]);
  }

  /** Whether some reason is not on the device yet. */
  unkept(): boolean {
    return this.localTimers.size > 0 || this.writes.size > 0;
  }

  /** The keys locked: no timer or write any more; the next store resumes from the device. */
  close(): void {
    this.closed = true;
    for (const timer of [...this.localTimers.values(), ...this.retryTimers.values()]) {
      clearTimeout(timer);
    }
    this.localTimers.clear();
    this.retryTimers.clear();
  }
}

/** A store that keeps nothing and sends nothing, for components' tests. */
export function testReviews(): ReviewDrafts {
  return new ReviewDrafts({
    send: async () => {},
    saveLocal: async () => {},
    loadLocal: async () => [],
    deleteLocal: async () => {},
  });
}
