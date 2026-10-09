/**
 * The trust store: what this browser has verified about project logs (specs/ygg1 §14.2, §14.3),
 * kept in the IndexedDB database `ygg-trust` as `trust-store` small objects under the
 * trust-store key (§10.1), so nothing in it is plaintext. Only the crypto worker opens it.
 *
 * Entries, per account:
 * - per project (object ID = project ID): the replayed log state, whose root is the pinned root
 *   and whose head is the pinned head, the alert that stopped the project, if any, the key
 *   changes replayed with their signers and the trust resets made here (`ProjectTrust`); after a
 *   404 only the pinned root and head are left;
 * - across projects (object ID = user ID): the member keys this client has seen.
 *
 * Each entry names, in plaintext, the identity whose trust-store key sealed it (`keyId`, the hex
 * of its Ed25519 public key). An entry of an earlier identity of the account (after an identity
 * reset) is deleted: that identity's trust does not carry over. An entry of this identity that
 * does not open, or one that names no identity, is **unreadable**: a project's raises the alert
 * `unreadable` and a damaged seen-keys entry makes every key wrap wait for a safety code, never
 * a silent first contact (review finding L18).
 */
import { type LogState, openSmallObject, sealSmallObject, Ygg1Error } from "@yggdrasil/crypto";
import { database } from "./idb.ts";

const withStore = database("ygg-trust", "entries", ["userId", "id"]);

const TYPE = "trust-store";

/**
 * Why a project's log can no longer be trusted:
 * - `root-changed`: the genesis record differs from the pinned one;
 * - `fork`: the log no longer contains the pinned head, or new records do not continue it;
 * - `rollback`: the log ends before the pinned head;
 * - `invalid`: new records continue the head but break a signature or replay rule;
 * - `unreadable`: this browser's trust entry for the project exists but does not open (damaged,
 *   or replaced), so what it pinned is unknown.
 */
export type LogAlert = "root-changed" | "fork" | "rollback" | "invalid" | "unreadable";

/** An alert about the log itself, raised while continuing from a pinned state. */
export type PinAlert = Exclude<LogAlert, "unreadable">;

/**
 * A key change the log records (specs/ygg1 §14.3), as this browser replayed it, with the admin
 * who signed it:
 * - `founded`: the genesis record, its signer's keys and the admin role;
 * - `admitted`: a member joined through an invitation, with these keys and role;
 * - `key-changed`: a member's keys were replaced (an identity reset, confirmed by an admin);
 * - `role-changed`, `removed`, `invitation-revoked`;
 * - `epoch`: a new key epoch (a rotation from epoch 2 on);
 * - `processor-registered`, `processor-removed`.
 */
export interface KeyChange {
  readonly seq: number;
  readonly kind:
    | "founded"
    | "admitted"
    | "key-changed"
    | "role-changed"
    | "removed"
    | "invitation-revoked"
    | "epoch"
    | "processor-registered"
    | "processor-removed";
  /** The user, processor or invitation the change is about; null for an epoch. */
  readonly subjectId: string | null;
  readonly role?: string;
  readonly epoch?: number;
  /** Hex of `x25519 ‖ ed25519` of the keys a record binds. */
  readonly keys?: string;
  /** User ID of the admin who signed the record. */
  readonly signer: string;
  /** When the server says it logged the record; the record does not sign it. */
  readonly loggedAt?: string;
}

/** A reset of a project's trust after an alert (`resetTrust`), kept on this device. */
export interface TrustReset {
  /** This device's clock when the member reset. */
  readonly at: string;
  /** The admin whose safety code the member compared, and their email as the server named it. */
  readonly adminId: string;
  readonly adminEmail?: string;
  /** The alert the reset cleared. */
  readonly alert: LogAlert;
  /** The `seq` of the head pinned again. */
  readonly head: number;
}

/**
 * What this browser verified about a project:
 * - `state`: the replayed log state, whose root and head are pinned; null when the entry is
 *   `unreadable`, or when only `pin` is left;
 * - `alert`: what stopped the project, if anything;
 * - `pin`: the root and head kept after the project went away (a 404: left, removed or deleted),
 *   so that coming back is checked against them rather than a first contact;
 * - `history`: the key changes replayed (absent on entries written before WP-74);
 * - `resets`: the resets of this browser's trust after an alert.
 */
export interface ProjectTrust {
  readonly state: LogState | null;
  readonly alert: LogAlert | null;
  readonly pin?: {
    readonly root: Uint8Array;
    readonly head: { readonly seq: number; readonly hash: Uint8Array };
  };
  readonly history?: readonly KeyChange[];
  readonly resets?: readonly TrustReset[];
}

/** Member keys seen in any project: user ID → hex of `x25519 ‖ ed25519`, oldest first. */
export type SeenKeys = ReadonlyMap<string, readonly string[]>;

/** A stored entry that exists but does not open under this identity's trust-store key. */
export const UNREADABLE = "unreadable";

interface StoredEntry {
  readonly userId: string;
  readonly id: string;
  /** The identity that sealed it; absent on entries written before WP-50. */
  readonly keyId?: string;
  readonly enc: Uint8Array;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** JSON that keeps `Map`s and `Uint8Array`s, the shapes `LogState` uses. */
function encode(value: unknown): Uint8Array {
  const json = JSON.stringify(value, (_key, v: unknown) => {
    if (v instanceof Map) return { $map: [...v] };
    if (v instanceof Uint8Array) return { $bytes: toBase64(v) };
    return v;
  });
  return new TextEncoder().encode(json);
}

function decode<T>(bytes: Uint8Array): T {
  return JSON.parse(new TextDecoder().decode(bytes), (_key, v: unknown) => {
    if (v && typeof v === "object") {
      if ("$map" in v) return new Map(v.$map as [unknown, unknown][]);
      if ("$bytes" in v) return fromBase64(v.$bytes as string);
    }
    return v;
  }) as T;
}

/**
 * The trust store of `userId`, opened with its trust-store key, for the identity whose Ed25519
 * public key is `keyId` (hex).
 */
export function trustStore(key: Uint8Array, userId: string, keyId: string) {
  async function read<T>(id: string): Promise<T | typeof UNREADABLE | undefined> {
    const entry = (await withStore("readonly", (s) => s.get([userId, id]))) as
      | StoredEntry
      | undefined;
    if (!entry) return undefined;
    try {
      return decode<T>(openSmallObject(key, entry.enc, { type: TYPE, objectId: id }));
    } catch (error) {
      if (!(error instanceof Ygg1Error)) throw error;
      if (entry.keyId !== undefined && entry.keyId !== keyId) {
        // Sealed by an earlier identity of this account: its trust does not carry over.
        await withStore("readwrite", (s) => s.delete([userId, id]));
        return undefined;
      }
      return UNREADABLE;
    }
  }

  async function write(id: string, value: unknown): Promise<void> {
    const enc = sealSmallObject(key, encode(value), { type: TYPE, objectId: id });
    const entry: StoredEntry = { userId, id, keyId, enc };
    await withStore("readwrite", (s) => s.put(entry));
  }

  return {
    /** The project's trust; an entry that does not open is the `unreadable` alert. */
    project: async (projectId: string): Promise<ProjectTrust | undefined> => {
      const trust = await read<ProjectTrust>(projectId);
      return trust === UNREADABLE ? { state: null, alert: UNREADABLE } : trust;
    },
    saveProject: (projectId: string, trust: ProjectTrust) => write(projectId, trust),
    /** The keys seen across projects, or `unreadable` when that entry does not open. */
    seenKeys: async (): Promise<SeenKeys | typeof UNREADABLE> =>
      (await read<SeenKeys>(userId)) ?? new Map(),
    saveSeenKeys: (keys: SeenKeys) => write(userId, keys),
  };
}

export type TrustStore = ReturnType<typeof trustStore>;
