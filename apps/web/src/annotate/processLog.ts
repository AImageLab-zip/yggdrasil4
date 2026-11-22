/**
 * The process log (spec §12, `settings.processLog`): what the reader does while annotating,
 * recorded in this browser and stored on the server in encrypted batches per annotation session
 * (`urn:ygg:schema:annotation-log:1`; YGG1 1.9 `annotation-log` small objects, bound to the
 * session and the batch's place). IDs, counts and times only: never answers, text or image
 * content.
 *
 * The workspace records through {@link logProcess} (edits, strokes, undo, tools, guidelines, AI
 * tools) and {@link useProcessLog} (items, active and idle time, navigation, the device). Events
 * go to the session open in annotation mode, and nowhere outside it. A batch is cut every two
 * minutes, at 500 events and when the session ends, then sealed, kept on the device
 * (`crypto/logBatches.ts`, ciphertext only) and stored; one the server cannot take yet is tried
 * again, and a page closed meanwhile sends it on the next open ({@link sendKept}). Events not
 * cut into a batch yet live in memory only (the log is a research record, not the reader's
 * work). `aggregate` keeps only the device and a summary per item visit; `off` records nothing.
 */

import { uuidv7 } from "@yggdrasil/crypto";
import type {
  AnnotationLogBatch,
  AnnotationLogEvent,
  AnnotationLogItem,
  ManifestSettings,
} from "@yggdrasil/specs";
import { validate } from "@yggdrasil/specs";
import { usePopOutWindow, windowShown } from "@yggdrasil/viewer-shell";
import { useEffect, useState } from "react";
import { ApiError, api, unwrap } from "../api/client.ts";
import { errorCode } from "../crypto/data.ts";
import { beforeLock, keyWorker, toBase64 } from "../crypto/keys.ts";
import type { KeptLogBatch } from "../crypto/service.ts";
import { ACTIVE_MS, type SessionRecorder, TICK_MS } from "./recorder.ts";

export type LogLevel = NonNullable<ManifestSettings["processLog"]>;
/** An event as recorded: its time is added. */
export type LogInput = Omit<AnnotationLogEvent, "at">;

const SCHEMA = "urn:ygg:schema:annotation-log:1";
/** A batch is cut this often while a session is open. */
export const FLUSH_MS = 120_000;
/** A batch is cut once this many events wait. */
export const BATCH_EVENTS = 500;
/** Events kept for a session the server does not have yet, at most. */
const HELD_EVENTS = 10_000;
/** Navigation of one kind in one viewport within this time is one event. */
const NAVIGATE_MS = 1000;
/** Changes of one annotation within this time are one event. */
const EDIT_MS = 2000;
/** Navigation is the reader's when input came this recently (not a fit on loading). */
const NAVIGATION_INPUT_MS = 1000;

export type StoreResult = "stored" | "retry" | "drop" | "off";

/** Where a video player is: the series, the video and the frame shown. */
export interface FramePosition {
  readonly seriesId: string;
  readonly assetId: string;
  readonly frame: number;
}

export interface LogIo {
  /** Seals and stores batch `seq` of `session`'s log, under the client-chosen batch ID. */
  store(batch: QueuedBatch): Promise<StoreResult>;
  /**
   * Seals the batch and keeps it on the device until it is stored, before any is sent: a page
   * closed while the server cannot take it sends it on the next open.
   */
  keep?(batch: QueuedBatch): Promise<void>;
  now(): number;
}

export interface QueuedBatch {
  readonly id: string;
  readonly session: string;
  readonly seq: number;
  readonly document: AnnotationLogBatch;
}

interface Visit {
  readonly item: AnnotationLogItem;
  activeMs: number;
  readonly counts: Map<string, number>;
}

/** What may merge with the latest event: its kind and key, and when it came. */
interface Merging {
  readonly session: string;
  readonly key: string;
  readonly event: AnnotationLogEvent;
  readonly first: number;
  last: number;
}

const WORD = /[^a-z0-9._:-]+/g;

/** A free word (a tool, a mode, a viewport ID) as the schema's `word`, or undefined. */
export function word(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const cleaned = text
    .toLowerCase()
    .replace(WORD, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 64);
  return cleaned || undefined;
}

export class ProcessLog {
  private level: LogLevel = "full";
  private session: string | undefined;
  /** Events not cut into a batch yet, by session. */
  private readonly waiting = new Map<string, AnnotationLogEvent[]>();
  private readonly seqs = new Map<string, number>();
  private queue: QueuedBatch[] = [];
  /** Batches kept on the device (`LogIo.keep`). */
  private readonly kept = new Set<string>();
  private storing: Promise<void> | null = null;
  private again = false;
  private visit: Visit | null = null;
  private merging: Merging | null = null;
  private lastInput = Number.NEGATIVE_INFINITY;
  private activeState: "active" | "idle" | null = null;
  /** When the pointer went down, for a stroke's duration. */
  private pointerDown: number | null = null;

  constructor(
    private readonly io: LogIo,
    /** Whether the server has a session (its start was confirmed). */
    private readonly known: (session: string) => boolean,
    /** The device's description, recorded once per session. */
    private readonly device: () => LogInput | null = () => null,
  ) {}

  setLevel(level: LogLevel): void {
    this.level = level;
    if (level === "off") {
      this.waiting.clear();
      this.queue = [];
    }
  }

  /** A session began (annotation mode): events go to it. */
  begin(session: string): void {
    this.session = session;
    this.activeState = null;
    const device = this.device();
    if (device) this.record(device);
    if (this.visit) this.record({ type: "item-open", item: this.visit.item });
  }

  /** The session is ending: the item visit closes in it, and its batch is cut and stored. */
  end(session: string): void {
    if (this.session !== session) return;
    const item = this.visit?.item;
    this.closeVisit();
    this.session = undefined;
    this.merging = null;
    this.cut(session);
    void this.store();
    // Back in a new session (after a long break) the same item is open again.
    if (item) this.visit = { item, activeMs: 0, counts: new Map() };
  }

  /** The item open, or none. */
  setItem(item: AnnotationLogItem | undefined): void {
    const same =
      this.visit !== null &&
      item !== undefined &&
      this.visit.item.patient === item.patient &&
      this.visit.item.study === item.study &&
      this.visit.item.series === item.series &&
      this.visit.item.reading === item.reading;
    if (same) return;
    this.closeVisit();
    this.visit = item ? { item, activeMs: 0, counts: new Map() } : null;
    if (item) this.record({ type: "item-open", item });
  }

  /** Input from the reader: active again at once after an idle spell. */
  input(kind?: "pointerdown" | "pointerup"): void {
    const now = this.io.now();
    this.lastInput = now;
    if (kind === "pointerdown") this.pointerDown = now;
    if (kind === "pointerup") this.pointerDown = null;
    if (this.activeState === "idle") this.state("active", "input");
  }

  /** `ms` have passed: the visit's active time grows while the page is visible with input. */
  tick(ms: number, visible: boolean): void {
    if (!this.session) return;
    const active = visible && this.io.now() - this.lastInput < ACTIVE_MS;
    if (active && this.visit) this.visit.activeMs += ms;
    if (active) this.state("active", "visible");
    else this.state("idle", visible ? "no-input" : "hidden");
  }

  /** How long the pointer has been down (a stroke's duration), if it is. */
  strokeMs(): number | undefined {
    return this.pointerDown === null ? undefined : this.io.now() - this.pointerDown;
  }

  /**
   * The video player shows another frame: a step or a jump of the reader's (annotation mode
   * holds the frame, so it does not play) when it is the same video.
   */
  frame(previous: FramePosition | null, next: FramePosition): void {
    if (!previous || previous.seriesId !== next.seriesId || previous.assetId !== next.assetId) {
      return;
    }
    if (previous.frame !== next.frame) this.navigate("frame", undefined);
  }

  /** Navigation reported by a viewer: counted only when it follows the reader's input. */
  navigate(what: NonNullable<AnnotationLogEvent["what"]>, viewport: string | undefined): void {
    if (this.io.now() - this.lastInput > NAVIGATION_INPUT_MS) return;
    const id = word(viewport);
    this.record({ type: "navigate", what, ...(id && { viewport: id }), count: 1 });
  }

  /** Records an event in the open session (none outside annotation mode). */
  record(input: LogInput): void {
    const session = this.session;
    if (!session || this.level === "off") return;
    const now = this.io.now();
    const count = input.count ?? 1;
    if (this.visit && input.type !== "item-open" && input.type !== "summary") {
      const counts = this.visit.counts;
      counts.set(input.type, (counts.get(input.type) ?? 0) + count);
    }
    if (this.level === "aggregate" && input.type !== "device" && input.type !== "summary") return;
    const key = mergeKey(input);
    const merging = this.merging;
    const window = input.type === "navigate" ? NAVIGATE_MS : EDIT_MS;
    if (
      key !== undefined &&
      merging?.session === session &&
      merging.key === key &&
      now - merging.last <= window &&
      this.waiting.get(session)?.at(-1) === merging.event
    ) {
      const event = merging.event as { count?: number; durationMs?: number };
      event.count = (event.count ?? 1) + count;
      event.durationMs = now - merging.first;
      merging.last = now;
      return;
    }
    const item = this.visit?.item;
    const event: AnnotationLogEvent = {
      at: new Date(now).toISOString(),
      ...(item && input.type !== "device" && { item }),
      ...input,
    };
    const events = this.waiting.get(session) ?? [];
    events.push(event);
    this.waiting.set(session, events);
    this.merging = key === undefined ? null : { session, key, event, first: now, last: now };
    if (events.length >= BATCH_EVENTS) {
      this.cut(session);
      void this.store();
    }
  }

  /** Cuts a batch of what waits, for every session, and stores what the server can take. */
  flush(): Promise<void> {
    for (const session of [...this.waiting.keys()]) this.cut(session);
    return this.store();
  }

  /** The session events go to, if one is open. */
  current(): string | undefined {
    return this.session;
  }

  /** Batches waiting to be stored (tests). */
  pending(): readonly QueuedBatch[] {
    return this.queue;
  }

  private state(next: "active" | "idle", reason: NonNullable<AnnotationLogEvent["reason"]>): void {
    if (this.activeState === next) return;
    const first = this.activeState === null;
    this.activeState = next;
    // The first state of a session is active by entering it: nothing to record.
    if (first && next === "active") return;
    this.record({ type: next, reason });
  }

  private closeVisit(): void {
    const visit = this.visit;
    if (!visit) return;
    this.visit = null;
    if (!this.session) return;
    const activeMs = Math.round(visit.activeMs);
    this.record({ type: "item-close", item: visit.item, activeMs });
    this.record({
      type: "summary",
      item: visit.item,
      activeMs,
      counts: Object.fromEntries([...visit.counts].filter(([type]) => word(type) === type)),
    });
  }

  private cut(session: string): void {
    let events = this.waiting.get(session);
    if (!events || events.length === 0) return;
    if (!this.known(session) && session !== this.session) {
      // A session the server never had (its start failed, another began): its events go to
      // the open one, or wait for one.
      if (this.session && this.session !== session) {
        this.waiting.delete(session);
        const open = this.waiting.get(this.session) ?? [];
        this.waiting.set(this.session, [...events, ...open].slice(-HELD_EVENTS));
        return;
      }
      if (events.length > HELD_EVENTS) this.waiting.set(session, events.slice(-HELD_EVENTS));
      return;
    }
    this.waiting.delete(session);
    if (this.merging?.session === session) this.merging = null;
    while (events.length > 0) {
      const chunk = valid(session, this.level, events.slice(0, BATCH_EVENTS));
      events = events.slice(BATCH_EVENTS);
      if (chunk.length === 0) continue;
      const seq = this.seqs.get(session) ?? 0;
      this.seqs.set(session, seq + 1);
      this.queue.push({
        id: uuidv7(),
        session,
        seq,
        document: {
          session,
          seq,
          level: this.level === "off" ? "full" : this.level,
          events: chunk,
        },
      });
    }
  }

  private store(): Promise<void> {
    // Batches cut while a pass runs get one more pass, which the caller waits for too.
    if (this.storing) {
      this.again = true;
      return this.storing;
    }
    const run = async () => {
      // Every batch on the device first, so none waits only in memory while another is sent.
      const keep = this.io.keep?.bind(this.io);
      if (keep) {
        for (const batch of [...this.queue]) {
          if (!this.known(batch.session) || this.kept.has(batch.id)) continue;
          try {
            await keep(batch);
            this.kept.add(batch.id);
          } catch {
            // Locked, or no device storage (private mode, a full quota): in memory only.
          }
        }
      }
      for (const batch of [...this.queue]) {
        if (!this.known(batch.session)) continue;
        let result: StoreResult;
        try {
          result = await this.io.store(batch);
        } catch {
          result = "retry";
        }
        if (result === "off") {
          this.setLevel("off");
          return;
        }
        if (result === "retry") return;
        this.queue = this.queue.filter((queued) => queued !== batch);
        this.kept.delete(batch.id);
      }
    };
    const passes = async () => {
      do {
        this.again = false;
        await run();
      } while (this.again && this.level !== "off");
    };
    this.storing = passes().finally(() => {
      this.storing = null;
    });
    return this.storing;
  }
}

function mergeKey(input: LogInput): string | undefined {
  if (input.type === "navigate") return `navigate ${input.what} ${String(input.viewport)}`;
  if (input.type === "edit" && input.action === "change") return `edit ${input.annotation}`;
  return undefined;
}

/** `events` as a valid batch: an event the schema refuses is left out (never the batch). */
function valid(
  session: string,
  level: LogLevel,
  events: AnnotationLogEvent[],
): AnnotationLogEvent[] {
  const batch = (list: AnnotationLogEvent[]) => ({
    session,
    seq: 0,
    level: level === "aggregate" ? "aggregate" : "full",
    events: list,
  });
  if (validate(SCHEMA, batch(events)).ok) return events;
  return events.filter((event) => validate(SCHEMA, batch([event])).ok);
}

/** A batch's place in its session's log: what its seal is bound to. */
function logObject(batch: { readonly id: string; readonly session: string; readonly seq: number }) {
  return {
    context: { type: "annotation-log", sessionId: batch.session, seq: batch.seq },
    objectId: batch.id,
  } as const;
}

/** What storing a sealed batch came to; `stale` asks for it to be sealed under the new epoch. */
export type PutResult = StoreResult | "stale";

/** Stores a sealed batch with the API (idempotent: the same batch again is stored). */
export async function putLogBatch(projectId: string, batch: KeptLogBatch): Promise<PutResult> {
  try {
    unwrap(
      await api.PUT("/v1/projects/{project_id}/annotation-sessions/{session_id}/log/{seq}", {
        params: {
          path: { project_id: projectId, session_id: batch.session, seq: batch.seq },
        },
        body: { id: batch.id, epoch: batch.epoch, ciphertext: toBase64(batch.sealed) },
      }),
    );
    return "stored";
  } catch (error) {
    if (!(error instanceof ApiError)) return "retry";
    if (error.slug === "process-log-off") return "off";
    if (error.slug === "stale-epoch") return "stale";
    // The server or the connection: later.
    if (error.status === 429 || error.status >= 500 || error.status === 0) return "retry";
    return "drop";
  }
}

/**
 * The API's process log route for one project: batches are sealed in the crypto worker once,
 * kept on the device as sealed (`keepLogBatch`) and sent as they were, so a batch sent again
 * is the same batch; after a new epoch, sealed again.
 */
export function apiLogIo(projectId: string): LogIo {
  const sealed = new Map<string, Promise<KeptLogBatch>>();
  const sealedOf = (batch: QueuedBatch): Promise<KeptLogBatch> => {
    let found = sealed.get(batch.id);
    if (!found) {
      found = (async () => {
        const plaintext = new TextEncoder().encode(JSON.stringify(batch.document));
        const { epoch, sealed: bytes } = await keyWorker().sealSmall(
          projectId,
          logObject(batch),
          plaintext,
        );
        const kept = { id: batch.id, session: batch.session, seq: batch.seq, epoch, sealed: bytes };
        // Kept on the device before it is sent; without device storage, in memory only.
        await keyWorker()
          .keepLogBatch(projectId, kept)
          .catch(() => undefined);
        return kept;
      })();
      sealed.set(batch.id, found);
      found.catch(() => sealed.delete(batch.id));
    }
    return found;
  };
  const forget = (id: string) => {
    sealed.delete(id);
    void keyWorker()
      .forgetLogBatch(projectId, id)
      .catch(() => undefined);
  };
  return {
    async keep(batch) {
      await sealedOf(batch);
    },
    async store(batch) {
      const result = await putLogBatch(projectId, await sealedOf(batch));
      if (result === "stale") {
        // A newer epoch: sealed again next time.
        sealed.delete(batch.id);
        return "retry";
      }
      if (result !== "retry") forget(batch.id);
      return result;
    },
    now: () => Date.now(),
  };
}

export interface KeptIo {
  list(): Promise<readonly KeptLogBatch[]>;
  put(batch: KeptLogBatch): Promise<PutResult>;
  /**
   * The batch sealed under the current epoch, kept in place of the one given; null when it does
   * not open (its epoch's key is not held, it was altered).
   */
  reseal(batch: KeptLogBatch): Promise<KeptLogBatch | null>;
  forget(id: string): Promise<void>;
}

/**
 * Sends the batches a page kept on the device and could not store (spec §12), oldest first:
 * each one stored, refused for good or of a project that turned the log off is forgotten; one
 * sealed under an older epoch is sealed again; one the server cannot take now stays, with the
 * rest, for the next open.
 */
export async function sendKept(io: KeptIo): Promise<void> {
  let kept: readonly KeptLogBatch[];
  try {
    kept = await io.list();
  } catch {
    return;
  }
  for (const batch of kept) {
    let result: PutResult;
    try {
      result = await io.put(batch);
      if (result === "stale") {
        const resealed = await io.reseal(batch);
        // One that no longer opens can never be sent.
        result = resealed ? await io.put(resealed) : "drop";
      }
    } catch {
      // Locked meanwhile: the next open.
      return;
    }
    if (result === "retry" || result === "stale") return;
    await io.forget(batch.id).catch(() => undefined);
  }
}

/** Why a kept batch does not open, for good: other failures (locked) are tried again later. */
const UNOPENED = new Set(["no-epoch-key", "authentication-failed", "malformed", "rejected"]);

/** The kept batches of one project, with the API and the crypto worker. */
export function apiKeptIo(projectId: string): KeptIo {
  return {
    list: () => keyWorker().keptLogBatches(projectId),
    put: (batch) => putLogBatch(projectId, batch),
    async reseal(batch) {
      const object = logObject(batch);
      let plaintext: Uint8Array;
      try {
        plaintext = await keyWorker().openSmall(projectId, batch.epoch, object, batch.sealed);
      } catch (error) {
        if (UNOPENED.has(errorCode(error))) return null;
        throw error;
      }
      try {
        const { epoch, sealed } = await keyWorker().sealSmall(projectId, object, plaintext);
        const resealed = { ...batch, epoch, sealed };
        await keyWorker().keepLogBatch(projectId, resealed);
        return resealed;
      } finally {
        plaintext.fill(0);
      }
    },
    forget: (id) => keyWorker().forgetLogBatch(projectId, id),
  };
}

/** The device, coarsely: pointer accuracy, hover, screen and window sizes. */
export function deviceEvent(): LogInput {
  const media = (query: string) => window.matchMedia?.(query).matches ?? false;
  const input = media("(pointer: fine)") ? "fine" : media("(pointer: coarse)") ? "coarse" : "none";
  const size = (width: number, height: number) => ({
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
  });
  return {
    type: "device",
    input,
    hover: media("(hover: hover)"),
    screen: size(window.screen?.width ?? 0, window.screen?.height ?? 0),
    viewport: size(window.innerWidth, window.innerHeight),
    pixelRatio: Math.min(16, Math.max(0.1, window.devicePixelRatio || 1)),
  };
}

let active: ProcessLog | null = null;

/** The open video's player shows another frame (`ProcessLog.frame`). */
export function logFrame(previous: FramePosition | null, next: FramePosition): void {
  active?.frame(previous, next);
}

/** Records an event in the workspace's process log, if one is running (annotation mode). */
export function logProcess(input: LogInput): void {
  active?.record(input);
}

/** How long the reader's pointer has been down, for a stroke's duration. */
export function strokeMs(): number | undefined {
  return active?.strokeMs();
}

type Vec = readonly [number, number, number];
interface Camera {
  readonly parallelScale?: number;
  readonly focalPoint?: Vec;
  readonly viewPlaneNormal?: Vec;
  readonly viewUp?: Vec;
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));
const sameVec = (a?: Vec, b?: Vec) =>
  a !== undefined && b !== undefined && a.every((value, i) => near(value, b[i] ?? 0));

/** What a viewer's camera change was: zoom, rotation, a slice through the volume, or a pan. */
export function cameraChange(
  previous: Camera | undefined,
  camera: Camera | undefined,
): "zoom" | "rotate" | "slice" | "pan" | undefined {
  if (!previous || !camera) return undefined;
  if (
    previous.parallelScale !== undefined &&
    camera.parallelScale !== undefined &&
    !near(previous.parallelScale, camera.parallelScale)
  ) {
    return "zoom";
  }
  if (
    !sameVec(previous.viewPlaneNormal, camera.viewPlaneNormal) ||
    !sameVec(previous.viewUp, camera.viewUp)
  ) {
    return "rotate";
  }
  const from = previous.focalPoint;
  const to = camera.focalPoint;
  const normal = camera.viewPlaneNormal;
  if (!from || !to || !normal) return undefined;
  const [dx, dy, dz] = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const along = dx * normal[0] + dy * normal[1] + dz * normal[2];
  const total = Math.hypot(dx, dy, dz);
  const inPlane = Math.sqrt(Math.max(0, total * total - along * along));
  if (Math.abs(along) > 1e-3 && Math.abs(along) >= inPlane) return "slice";
  if (inPlane > 1e-3) return "pan";
  return undefined;
}

const INPUT_EVENTS = ["pointermove", "keydown", "wheel"] as const;
const CAMERA = "CORNERSTONE_CAMERA_MODIFIED";
const VOI = "CORNERSTONE_VOI_MODIFIED";
const STACK_IMAGE = "CORNERSTONE_STACK_NEW_IMAGE";

interface ViewerDetail {
  readonly viewportId?: string;
  readonly previousCamera?: Camera;
  readonly camera?: Camera;
}

/**
 * Runs the project's process log in the workspace: begins and ends with the recorder's
 * sessions, follows the item open, the reader's input, the page's visibility and the viewers'
 * navigation (Cornerstone's viewport events, heard on their way down), and stores batches.
 */
export function useProcessLog({
  projectId,
  recorder,
  level,
  annotating,
  item,
}: {
  readonly projectId: string;
  readonly recorder: SessionRecorder;
  readonly level: LogLevel;
  readonly annotating: boolean;
  readonly item: AnnotationLogItem | undefined;
}): ProcessLog {
  const [log] = useState(
    () => new ProcessLog(apiLogIo(projectId), (id) => recorder.known(id), deviceEvent),
  );
  log.setLevel(level);
  // Called before the recorder's hook, so this hears the session it begins; one already open
  // (a remount) is joined.
  useEffect(() => {
    active = log;
    const stop = recorder.listen((change) => {
      if (change.kind === "begin") log.begin(change.id);
      else log.end(change.id);
    });
    const open = recorder.openId();
    if (open && log.current() !== open) log.begin(open);
    // Batches a page closed before the server had them: sent now.
    void sendKept(apiKeptIo(projectId));
    // Locking: what waits is cut, kept on the device and sent while the keys can still seal it.
    const stopBeforeLock = beforeLock(() => log.flush());
    return () => {
      stopBeforeLock();
      const current = log.current();
      if (current) log.end(current);
      stop();
      if (active === log) active = null;
      void log.flush();
    };
  }, [log, recorder, projectId]);
  const patient = item?.patient;
  const study = item?.study;
  const series = item?.series;
  const reading = item?.reading;
  useEffect(() => {
    log.setItem(
      patient
        ? {
            patient,
            ...(study && { study }),
            ...(series && { series }),
            ...(reading && { reading }),
          }
        : undefined,
    );
  }, [log, patient, study, series, reading]);
  // Work done in the pop-out window (the viewer's events bubble to its window) counts too, and
  // the page counts as shown while the window is (it may cover the page).
  const away = usePopOutWindow();
  useEffect(() => {
    if (!annotating) return;
    const input = () => log.input();
    const down = () => log.input("pointerdown");
    const up = () => log.input("pointerup");
    const shown = () => document.visibilityState === "visible" || windowShown(away);
    const visibility = () => {
      log.tick(0, shown());
      if (!shown()) void log.flush();
    };
    const camera = (event: Event) => {
      const detail = (event as CustomEvent<ViewerDetail>).detail;
      const what = cameraChange(detail?.previousCamera, detail?.camera);
      if (what) log.navigate(what, detail?.viewportId);
    };
    const voi = (event: Event) =>
      log.navigate("window", (event as CustomEvent<ViewerDetail>).detail?.viewportId);
    const image = (event: Event) =>
      log.navigate("slice", (event as CustomEvent<ViewerDetail>).detail?.viewportId);
    const windows = away ? [window, away] : [window];
    for (const target of windows) {
      for (const name of INPUT_EVENTS) target.addEventListener(name, input, { passive: true });
      target.addEventListener("pointerdown", down, { passive: true, capture: true });
      target.addEventListener("pointerup", up, { passive: true, capture: true });
      target.addEventListener(CAMERA, camera, { capture: true });
      target.addEventListener(VOI, voi, { capture: true });
      target.addEventListener(STACK_IMAGE, image, { capture: true });
    }
    document.addEventListener("visibilitychange", visibility);
    away?.document.addEventListener("visibilitychange", visibility);
    const tick = setInterval(() => log.tick(TICK_MS, shown()), TICK_MS);
    const flush = setInterval(() => void log.flush(), FLUSH_MS);
    return () => {
      for (const target of windows) {
        for (const name of INPUT_EVENTS) target.removeEventListener(name, input);
        target.removeEventListener("pointerdown", down, { capture: true });
        target.removeEventListener("pointerup", up, { capture: true });
        target.removeEventListener(CAMERA, camera, { capture: true });
        target.removeEventListener(VOI, voi, { capture: true });
        target.removeEventListener(STACK_IMAGE, image, { capture: true });
      }
      document.removeEventListener("visibilitychange", visibility);
      try {
        away?.document.removeEventListener("visibilitychange", visibility);
      } catch {
        // The window is gone, its listeners with it.
      }
      clearInterval(tick);
      clearInterval(flush);
    };
  }, [log, annotating, away]);
  return log;
}

/** A mask edit's extent: voxels it labelled and cleared, and the first and last slice (k). */
export function strokeExtent(
  diff: {
    readonly indices: ArrayLike<number>;
    readonly before: ArrayLike<number>;
    readonly after: ArrayLike<number>;
  },
  dimensions: readonly number[],
): { added: number; removed: number; slices?: [number, number] } {
  const plane = Math.max(1, (dimensions[0] ?? 1) * (dimensions[1] ?? 1));
  let added = 0;
  let removed = 0;
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (let n = 0; n < diff.indices.length; n++) {
    const before = diff.before[n] ?? 0;
    const after = diff.after[n] ?? 0;
    if (before === 0 && after !== 0) added++;
    else if (before !== 0 && after === 0) removed++;
    const k = Math.floor((diff.indices[n] ?? 0) / plane);
    if (k < first) first = k;
    if (k > last) last = k;
  }
  return { added, removed, ...(first <= last && { slices: [first, last] }) };
}
