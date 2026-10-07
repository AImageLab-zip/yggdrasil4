/**
 * The Basics step's text autosaves (WP-52, CLAUDE.md's autosave invariant: no Save buttons): the
 * title and summary (plaintext project fields) and the protocol and notes (`project-text` under
 * the project key). Each change is kept in the encrypted draft store (specs/ygg1 §10.2) a moment
 * later, then saved to the server a second after typing stops; failed saves are retried while
 * they can succeed. A draft found on the device when the step opens is restored while the server
 * still holds what the edit started from, and saved.
 */

export const BASICS_FIELDS = ["title", "summary", "protocol", "notes"] as const;
export type BasicsField = (typeof BASICS_FIELDS)[number];

export interface FieldState {
  readonly value: string;
  /** The server's version the value was edited from: the text, or the `EncryptedText` ID. */
  readonly base: string;
  readonly dirty: boolean;
  /** The value is kept on this device. */
  readonly local: boolean;
  readonly saving: boolean;
  /** Why the last save failed: `offline`, `title-required` or a problem slug. */
  readonly error?: string;
}

export interface BasicsBackend {
  loadLocal(): Promise<string | null>;
  saveLocal(text: string): Promise<void>;
  deleteLocal(): Promise<void>;
  /** Saves a field; returns the server's new base for it. */
  save(field: BasicsField, value: string): Promise<string>;
  /** Whether a failed save may succeed when tried again. */
  retryable(error: unknown): boolean;
  /** A short code for a failure (`offline`, a problem slug). */
  code(error: unknown): string;
}

export interface BasicsTiming {
  readonly localMs: number;
  readonly serverMs: number;
  readonly retryMs: number;
  readonly maxRetryMs: number;
}

const TIMING: BasicsTiming = { localMs: 250, serverMs: 1000, retryMs: 5000, maxRetryMs: 60_000 };

interface StoredDraft {
  readonly format: 1;
  readonly fields: Partial<Record<BasicsField, { value: string; base: string }>>;
}

function decode(text: string | null): StoredDraft["fields"] {
  if (!text) return {};
  try {
    const stored = JSON.parse(text) as StoredDraft;
    if (stored.format !== 1 || typeof stored.fields !== "object" || !stored.fields) return {};
    const fields: StoredDraft["fields"] = {};
    for (const field of BASICS_FIELDS) {
      const entry = stored.fields[field];
      if (typeof entry?.value === "string" && typeof entry.base === "string") fields[field] = entry;
    }
    return fields;
  } catch {
    return {};
  }
}

/**
 * The draft-store ID of a project's Basics draft: a UUIDv7 derived from the project's (the draft
 * store keys entries by object ID, and the project's own ID keys its manifest draft).
 */
export function basicsDraftId(projectId: string): string {
  const hex = projectId.replace(/-/g, "");
  // The last byte is random bits of a v7 ID: flipping them keeps the version and variant.
  const last = (Number.parseInt(hex.slice(30), 16) ^ 0xb5).toString(16).padStart(2, "0");
  const id = `${hex.slice(0, 30)}${last}`;
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

export class BasicsAutosave {
  private fields = new Map<BasicsField, FieldState>();
  private readonly listeners = new Set<() => void>();
  private kept: StoredDraft["fields"] = {};
  private localTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly serverTimers = new Map<BasicsField, ReturnType<typeof setTimeout>>();
  private readonly retries = new Map<BasicsField, number>();
  private readonly inflight = new Map<BasicsField, Promise<void>>();
  private writing: Promise<void> = Promise.resolve();
  private pendingWrite = false;
  private closed = false;
  private loaded = false;
  /** Server values given before the device draft was read. */
  private readonly early = new Map<BasicsField, [string, string]>();
  /** Settles once the draft kept on the device is read. */
  readonly ready: Promise<void>;
  /** Whether the device store failed (the server saves then carry everything). */
  deviceFailed = false;

  constructor(
    private readonly backend: BasicsBackend,
    private readonly timing: BasicsTiming = TIMING,
  ) {
    this.ready = backend
      .loadLocal()
      .then(
        (text) => {
          this.kept = decode(text);
        },
        () => {},
      )
      .then(() => {
        this.loaded = true;
        for (const [field, [value, base]] of this.early) this.init(field, value, base);
        this.early.clear();
      });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ReadonlyMap<BasicsField, FieldState> => this.fields;

  private set(field: BasicsField, state: FieldState): void {
    this.fields = new Map(this.fields).set(field, state);
    for (const listener of this.listeners) listener();
  }

  private update(field: BasicsField, change: Partial<FieldState>): void {
    const state = this.fields.get(field);
    if (state) this.set(field, { ...state, ...change });
  }

  /**
   * The server's value of a field (and its base). The first time, a draft kept on the device made
   * on that base is restored and saved; later, a field without unsaved work follows the server.
   */
  init(field: BasicsField, value: string, base: string): void {
    if (!this.loaded) {
      this.early.set(field, [value, base]);
      return;
    }
    const state = this.fields.get(field);
    if (state) {
      if (!state.dirty && !state.saving && state.base !== base) {
        this.set(field, { ...state, value, base });
      }
      return;
    }
    const kept = this.kept[field];
    if (kept && kept.base === base && kept.value !== value) {
      this.set(field, { value: kept.value, base, dirty: true, local: true, saving: false });
      this.scheduleServer(field, 0);
      return;
    }
    this.set(field, { value, base, dirty: false, local: false, saving: false });
    if (kept) this.scheduleLocal();
  }

  change(field: BasicsField, value: string): void {
    const state = this.fields.get(field);
    if (!state || state.value === value) return;
    this.set(field, { ...state, value, dirty: true, error: undefined });
    this.retries.delete(field);
    this.scheduleLocal();
    clearTimeout(this.serverTimers.get(field));
    this.serverTimers.delete(field);
    this.scheduleServer(field);
  }

  private scheduleLocal(): void {
    if (this.closed) return;
    clearTimeout(this.localTimer);
    this.localTimer = setTimeout(() => void this.writeLocal(), this.timing.localMs);
  }

  /** Keeps every unsaved field on the device, or deletes the draft once nothing is unsaved. */
  private writeLocal(): Promise<void> {
    clearTimeout(this.localTimer);
    this.localTimer = undefined;
    this.pendingWrite = true;
    this.writing = this.writing
      .then(async () => {
        if (this.closed) return;
        const fields: StoredDraft["fields"] = {};
        for (const field of BASICS_FIELDS) {
          const state = this.fields.get(field);
          // A field not on screen yet (the protocol, while it decrypts) keeps what was kept.
          const kept = state ? undefined : this.kept[field];
          if (kept) fields[field] = kept;
          else if (state?.dirty) fields[field] = { value: state.value, base: state.base };
        }
        try {
          if (Object.keys(fields).length === 0) await this.backend.deleteLocal();
          else await this.backend.saveLocal(JSON.stringify({ format: 1, fields }));
          this.deviceFailed = false;
          this.kept = fields;
          for (const [field, state] of this.fields) {
            const local = fields[field]?.value === state.value;
            if (state.local !== local) this.update(field, { local });
          }
        } catch {
          this.deviceFailed = true;
          for (const field of this.fields.keys()) this.update(field, { local: false });
        }
      })
      .finally(() => {
        this.pendingWrite = false;
      });
    return this.writing;
  }

  private scheduleServer(field: BasicsField, delay = this.timing.serverMs): void {
    if (this.closed || this.serverTimers.has(field)) return;
    this.serverTimers.set(
      field,
      setTimeout(() => {
        this.serverTimers.delete(field);
        void this.saveServer(field);
      }, delay),
    );
  }

  /** Saves a field's unsaved value now. */
  saveServer(field: BasicsField): Promise<void> {
    const running = this.inflight.get(field);
    if (running) return running.then(() => this.saveServer(field));
    const promise = this.write(field).finally(() => this.inflight.delete(field));
    this.inflight.set(field, promise);
    return promise;
  }

  private async write(field: BasicsField): Promise<void> {
    clearTimeout(this.serverTimers.get(field));
    this.serverTimers.delete(field);
    const state = this.fields.get(field);
    if (!state?.dirty || this.closed) return;
    if (field === "title" && state.value.trim() === "") {
      this.update(field, { error: "title-required" });
      return;
    }
    const { value } = state;
    this.update(field, { saving: true });
    try {
      const base = await this.backend.save(field, value);
      this.retries.delete(field);
      const now = this.fields.get(field) ?? state;
      const dirty = now.value !== value;
      this.set(field, { ...now, base, dirty, saving: false, error: undefined });
      this.scheduleLocal();
      if (dirty) this.scheduleServer(field);
    } catch (error) {
      const now = this.fields.get(field) ?? state;
      this.set(field, { ...now, saving: false, error: this.backend.code(error) });
      if (this.backend.retryable(error)) {
        const attempt = (this.retries.get(field) ?? 0) + 1;
        this.retries.set(field, attempt);
        this.scheduleServer(
          field,
          Math.min(this.timing.retryMs * 2 ** (attempt - 1), this.timing.maxRetryMs),
        );
      }
    }
  }

  /** Writes the device draft now (the tab is going away). */
  flushLocal(): void {
    if (this.localTimer !== undefined) void this.writeLocal();
  }

  /** Keeps every unsaved field on the device and waits (the keys are about to lock). */
  async keepLocal(): Promise<boolean> {
    if ([...this.fields.values()].some((state) => state.dirty)) await this.writeLocal();
    else await this.writing;
    return !this.deviceFailed;
  }

  /** Saves every unsaved field now. */
  async flush(): Promise<void> {
    await Promise.all(
      [...this.fields].filter(([, s]) => s.dirty).map(([field]) => this.saveServer(field)),
    );
  }

  /** Retries failed saves now (the connection came back). */
  retryNow(): void {
    for (const [field, state] of this.fields) {
      if (state.dirty && state.error && !state.saving) void this.saveServer(field);
    }
  }

  /** Whether some value is neither on the device nor on the server. */
  unkept(): boolean {
    if (this.localTimer !== undefined || this.pendingWrite) return true;
    return [...this.fields.values()].some((s) => s.dirty && (!s.local || this.deviceFailed));
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.localTimer);
    this.localTimer = undefined;
    for (const timer of this.serverTimers.values()) clearTimeout(timer);
    this.serverTimers.clear();
  }
}
