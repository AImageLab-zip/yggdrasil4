/**
 * The reader's annotation sessions on the server (spec §6, §12): one per span of annotation mode.
 * `begin` starts one on entering it, a heartbeat every minute with input keeps it open and
 * reports the active seconds (the page visible, input in the last minute), and `finish` ends it
 * once what is pending has been saved. After 30 minutes without input the next input ends the
 * session and starts another, as the server ends one it has not heard from in that time (a
 * heartbeat it refuses, 409 `session-ended`, starts another too).
 *
 * Revisions name the session (`current`) once the server has it; while it starts, and outside
 * annotation mode, they name none. The process log (`processLog.ts`) hears when a session begins
 * and ends (`listen`), and keeps its batches for the sessions the server has (`known`).
 */
import { uuidv7 } from "@yggdrasil/crypto";
import { usePopOutWindow, windowShown } from "@yggdrasil/viewer-shell";
import { useEffect, useState } from "react";
import { ApiError, api, unwrap } from "../api/client.ts";

/** Input older than this leaves the reader idle: the time stops counting. */
export const ACTIVE_MS = 60_000;
/** Idle this long, the session is over (the server's `IDLE`). */
export const IDLE_MS = 30 * 60_000;
export const TICK_MS = 5_000;
export const HEARTBEAT_MS = 60_000;

export interface RecorderIo {
  start(id: string): Promise<void>;
  /** False when the server says the session has ended. */
  heartbeat(id: string, activeSeconds: number): Promise<boolean>;
  end(id: string, activeSeconds: number, keepalive: boolean): Promise<void>;
  now(): number;
}

/** A session began (entering annotation mode, or after a long break) or is ending. */
export type SessionChange = { readonly kind: "begin" | "end"; readonly id: string };

interface Open {
  readonly id: string;
  /** Resolves with whether the server has it. */
  readonly started: Promise<boolean>;
  confirmed: boolean;
  /** Active milliseconds counted. */
  active: number;
  /** The active seconds the server last heard. */
  reported: number;
}

export class SessionRecorder {
  private open: Open | null = null;
  /** A session ending, which revisions still name until it has. */
  private closing: Open | null = null;
  private lastInput = Number.NEGATIVE_INFINITY;
  private readonly listeners = new Set<(change: SessionChange) => void>();
  /** The sessions the server confirmed, in this page. */
  private readonly confirmed = new Set<string>();

  constructor(private readonly io: RecorderIo) {}

  /** Hears sessions begin and end; returns the unsubscribe. */
  listen(listener: (change: SessionChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The open session's ID, whether or not the server has it yet. */
  openId(): string | undefined {
    return this.open?.id;
  }

  /** Whether the server has session `id` (its start was confirmed in this page). */
  known(id: string): boolean {
    return this.confirmed.has(id);
  }

  private emit(change: SessionChange): void {
    for (const listener of this.listeners) listener(change);
  }

  /** Whether a session is open (annotation mode). */
  get running(): boolean {
    return this.open !== null;
  }

  /** The session revisions name now, once the server has it. */
  current(): string | undefined {
    if (this.open?.confirmed) return this.open.id;
    if (this.closing?.confirmed) return this.closing.id;
    return undefined;
  }

  /** Entering annotation mode. */
  begin(): void {
    if (this.open) return;
    this.lastInput = this.io.now();
    this.start();
  }

  /** Input from the reader (a key, the pointer, the wheel). */
  input(): void {
    const now = this.io.now();
    if (this.open && now - this.lastInput > IDLE_MS) {
      // Back after a long break: that session is over, a new one starts.
      this.emit({ kind: "end", id: this.open.id });
      void this.close(this.open, Promise.resolve(), false);
      this.start();
    }
    this.lastInput = now;
  }

  /** `ms` have passed: counted as active when the page is visible and input is recent. */
  tick(ms: number, visible: boolean): void {
    if (this.open && visible && this.io.now() - this.lastInput < ACTIVE_MS) this.open.active += ms;
  }

  /** The minute's heartbeat: only when there was activity, so an idle session ends. */
  async beat(): Promise<void> {
    const open = this.open;
    if (!open) return;
    if (!open.confirmed) {
      // The start failed (offline): try again.
      if (!(await open.started) && this.open === open) this.restart(open);
      return;
    }
    const seconds = Math.floor(open.active / 1000);
    if (seconds <= open.reported) return;
    try {
      if (await this.io.heartbeat(open.id, seconds)) open.reported = seconds;
      else if (this.open === open) this.start();
    } catch {
      // Offline: the next minute tries again.
    }
  }

  /**
   * Leaving annotation mode: the session ends once `pending` (the saves under way) has settled,
   * revisions naming it until then. `keepalive` when the page goes away.
   */
  finish(pending: Promise<unknown> = Promise.resolve(), keepalive = false): Promise<void> {
    const open = this.open;
    if (!open) return Promise.resolve();
    this.emit({ kind: "end", id: open.id });
    this.open = null;
    return this.close(open, pending, keepalive);
  }

  private start(): void {
    const id = uuidv7();
    const open: Open = {
      id,
      started: this.io.start(id).then(
        () => {
          open.confirmed = true;
          this.confirmed.add(id);
          return true;
        },
        () => false,
      ),
      confirmed: false,
      active: 0,
      reported: 0,
    };
    this.open = open;
    this.emit({ kind: "begin", id });
  }

  private restart(failed: Open): void {
    const active = failed.active;
    this.start();
    if (this.open) this.open.active = active;
  }

  private async close(open: Open, pending: Promise<unknown>, keepalive: boolean): Promise<void> {
    this.closing = open;
    try {
      await pending.catch(() => undefined);
      if (!(await open.started)) return;
      await this.io.end(open.id, Math.floor(open.active / 1000), keepalive);
    } catch {
      // The server ends it when it stops hearing from it.
    } finally {
      if (this.closing === open) this.closing = null;
    }
  }
}

/** The API's annotation-session routes for one project. */
export function apiRecorderIo(projectId: string): RecorderIo {
  const path = { project_id: projectId };
  return {
    async start(id) {
      unwrap(
        await api.POST("/v1/projects/{project_id}/annotation-sessions", {
          params: { path },
          body: { id },
        }),
      );
    },
    async heartbeat(id, activeSeconds) {
      try {
        unwrap(
          await api.POST("/v1/projects/{project_id}/annotation-sessions/{session_id}/heartbeat", {
            params: { path: { ...path, session_id: id } },
            body: { activeSeconds },
          }),
        );
        return true;
      } catch (error) {
        if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
          return false;
        }
        throw error;
      }
    },
    async end(id, activeSeconds, keepalive) {
      unwrap(
        await api.POST("/v1/projects/{project_id}/annotation-sessions/{session_id}/end", {
          params: { path: { ...path, session_id: id } },
          body: { activeSeconds },
          ...(keepalive && { keepalive: true }),
        }),
      );
    },
    now: () => Date.now(),
  };
}

const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel"] as const;

/**
 * Runs `recorder` while `annotating`: starts a session on entering annotation mode, counts the
 * active time and beats; leaving the page ends it (after `pending`, the saves the page starts
 * when it goes). Leaving annotation mode is the page's: `finish` after its leave step.
 */
export function useSessionRecorder(
  recorder: SessionRecorder,
  annotating: boolean,
  pending: () => Promise<unknown>,
): void {
  const [latest] = useState(() => ({ pending }));
  latest.pending = pending;
  // Input in the pop-out window counts as on the page, and the page counts as shown while the
  // window is (it may cover the page).
  const away = usePopOutWindow();
  useEffect(() => {
    if (!annotating) {
      // Left without the page's leave step (the address changed): end it all the same.
      if (recorder.running) void recorder.finish(latest.pending());
      return;
    }
    recorder.begin();
    const input = () => recorder.input();
    const windows = away ? [window, away] : [window];
    for (const target of windows) {
      for (const name of INPUT_EVENTS) target.addEventListener(name, input, { passive: true });
    }
    const tick = setInterval(
      () => recorder.tick(TICK_MS, document.visibilityState === "visible" || windowShown(away)),
      TICK_MS,
    );
    const beat = setInterval(() => void recorder.beat(), HEARTBEAT_MS);
    return () => {
      for (const target of windows) {
        for (const name of INPUT_EVENTS) target.removeEventListener(name, input);
      }
      clearInterval(tick);
      clearInterval(beat);
    };
  }, [recorder, annotating, latest, away]);
  // Leaving the workspace (another page, a Lock).
  useEffect(() => () => void recorder.finish(latest.pending(), true), [recorder, latest]);
}
