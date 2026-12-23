/**
 * The trust store: what this browser has verified about project logs (specs/ygg1 §14.2, §14.3),
 * kept in the IndexedDB database `ygg-trust` as `trust-store` small objects under the
 * trust-store key (§10.1), so nothing in it is plaintext. Only the crypto worker opens it.
 *
 * Entries, per account, of two kinds kept apart by their storage key (YGG1 1.3 §10.1, review
 * finding R1-I2: project IDs are the server's, so one can equal the user's ID):
 * - `project:<project ID>` (object ID = project ID): the replayed log state, whose root is the
 *   pinned root and whose head is the pinned head, the alert that stopped the project, if any,
 *   the key changes replayed with their signers and the trust resets made here
 *   (`ProjectTrust`); after a 404 only the pinned root and head are left;
 * - `seen-keys` (object ID = user ID): the member keys this client has seen, by account and by
 *   signed invitation email (`SeenKeys`).
 * A reader checks that what it opened is of the kind it asked for: anything else is unreadable.
 * Entries of the earlier layout (stored under the bare project or user ID) are moved on first
 * use (`migrate`).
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
 * - `processor-registered`, `processor-removed`;
 * - `opened`: the project was made open, not end-to-end encrypted, with the server's escrow key
 *   (YGG1 1.10);
 * - `server-signer`: an admin let the server admit the open project's invitees, with its key
 *   (YGG1 1.11).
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
    | "processor-removed"
    | "opened"
    | "server-signer";
  /** The user, processor or invitation the change is about; null for an epoch. */
  readonly subjectId: string | null;
  readonly role?: string;
  readonly epoch?: number;
  /** Hex of `x25519 ‖ ed25519` of the keys a record binds. */
  readonly keys?: string;
  /**
   * For `admitted`, the email of the signed invitation the member joined through (review finding
   * R1-L5); absent on entries replayed before it was kept, which are replayed again.
   */
  readonly email?: string;
  /** User ID of the admin who signed the record; the project ID for `byServer`. */
  readonly signer: string;
  /** The server signed it: an admission in an open project (YGG1 1.11). */
  readonly byServer?: true;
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
 * - `history`: the key changes replayed (absent on entries older clients wrote);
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

/**
 * Member keys seen in any project's replayed history (hex of `x25519 ‖ ed25519`, oldest first):
 * by account (user ID, which the server mints) and by the signed invitation email the keys were
 * admitted under (lower-cased; review finding R1-L5), so a known person under a new account ID
 * is still known.
 */
export interface SeenKeys {
  readonly byUser: ReadonlyMap<string, readonly string[]>;
  readonly byEmail: ReadonlyMap<string, readonly string[]>;
}

export const NO_SEEN_KEYS: SeenKeys = { byUser: new Map(), byEmail: new Map() };

/** The storage key of a project's entry (§10.1: kinds kept apart where they are stored). */
export function projectEntryId(projectId: string): string {
  return `project:${projectId}`;
}

/** The storage key of the seen-keys entry. */
export const SEEN_KEYS_ENTRY = "seen-keys";

/** A stored entry that exists but does not open under this identity's trust-store key. */
export const UNREADABLE = "unreadable";

interface StoredEntry {
  readonly userId: string;
  readonly id: string;
  /** The identity that sealed it; absent on entries older clients wrote. */
  readonly keyId?: string;
  /**
   * A project's entry: whether the history pinned in it is a server-encrypted project's. In
   * plaintext, so that it can be told while the account's keys are locked; absent on entries from
   * before the server held identities, and while the project has no key.
   */
  readonly open?: boolean;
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
 * What this browser keeps about the project in the account's own trust store, read without its key:
 * `e2e` or `open` as the verified history said, `unknown` for an entry that does not say; undefined
 * when there is none.
 */
export async function keptKind(
  userId: string,
  projectId: string,
): Promise<"e2e" | "open" | "unknown" | undefined> {
  const id = projectEntryId(projectId);
  const entry = (await withStore("readonly", (s) => s.get([userId, id]))) as
    | StoredEntry
    | undefined;
  if (!entry) return undefined;
  if (entry.open === undefined) return "unknown";
  return entry.open ? "open" : "e2e";
}

/**
 * The storage prefix of what is kept under an identity the server holds (`takeIdentity`): apart from
 * the account's own entries, which it can neither read nor replace.
 */
export const HELD = "held:";

/**
 * The trust store of `userId`, opened with its trust-store key, for the identity whose Ed25519
 * public key is `keyId` (hex); under `prefix`, one of an identity the server holds.
 */
export function trustStore(key: Uint8Array, userId: string, keyId: string, prefix = "") {
  // The earlier layout is the account's: nothing under a prefix was ever kept that way.
  let migrated: Promise<void> | undefined = prefix ? Promise.resolve() : undefined;

  /**
   * Moves the entries of the earlier layout (storage key = object ID, review finding R1-I2) to
   * the storage key of their kind, once per store. A project's entry moves as it is; the entry
   * under the user's own ID is opened to tell the seen keys from a project of that ID.
   */
  function migrate(): Promise<void> {
    migrated ??= (async () => {
      const range = IDBKeyRange.bound([userId], [userId, []]);
      const entries = (await withStore("readonly", (s) => s.getAll(range))) as StoredEntry[];
      for (const entry of entries) {
        if (entry.id.includes(":") || entry.id === SEEN_KEYS_ENTRY) continue;
        let target = projectEntryId(entry.id);
        if (entry.id === userId) {
          try {
            const value = decode<unknown>(
              openSmallObject(key, entry.enc, { type: TYPE, objectId: entry.id }),
            );
            if (!isProjectTrust(value)) target = SEEN_KEYS_ENTRY;
          } catch (error) {
            if (!(error instanceof Ygg1Error)) throw error;
            // Unknown kind: as seen keys it fails closed (every wrap waits for a safety code).
            target = SEEN_KEYS_ENTRY;
          }
        }
        const moved: StoredEntry = { ...entry, id: target };
        await withStore("readwrite", (s) => s.add(moved)).catch(() => undefined);
        await withStore("readwrite", (s) => s.delete([userId, entry.id]));
      }
    })();
    return migrated;
  }

  async function read<T>(
    id: string,
    objectId: string,
    ofKind: (value: unknown) => value is T,
  ): Promise<T | typeof UNREADABLE | undefined> {
    await migrate();
    const entry = (await withStore("readonly", (s) => s.get([userId, prefix + id]))) as
      | StoredEntry
      | undefined;
    if (!entry) return undefined;
    try {
      const value = decode<unknown>(openSmallObject(key, entry.enc, { type: TYPE, objectId }));
      // An entry of another kind is not this one's (§10.1): unreadable, never reinterpreted.
      return ofKind(value) ? value : UNREADABLE;
    } catch (error) {
      if (!(error instanceof Ygg1Error)) throw error;
      if (entry.keyId !== undefined && entry.keyId !== keyId) {
        // Sealed by an earlier identity of this account: its trust does not carry over.
        await withStore("readwrite", (s) => s.delete([userId, prefix + id]));
        return undefined;
      }
      return UNREADABLE;
    }
  }

  async function write(id: string, objectId: string, value: unknown): Promise<void> {
    await migrate();
    const enc = sealSmallObject(key, encode(value), { type: TYPE, objectId });
    // An entry left with its pin alone (the project went away) still says which kind it was.
    const open = isProjectTrust(value)
      ? (kindOf(value) ??
        (
          (await withStore("readonly", (s) => s.get([userId, prefix + id]))) as
            | StoredEntry
            | undefined
        )?.open)
      : undefined;
    const entry: StoredEntry = {
      userId,
      id: prefix + id,
      keyId,
      enc,
      ...(open === undefined ? {} : { open }),
    };
    await withStore("readwrite", (s) => s.put(entry));
  }

  return {
    /** The project's trust; an entry that does not open is the `unreadable` alert. */
    project: async (projectId: string): Promise<ProjectTrust | undefined> => {
      const trust = await read(projectEntryId(projectId), projectId, isProjectTrust);
      return trust === UNREADABLE ? { state: null, alert: UNREADABLE } : trust;
    },
    saveProject: (projectId: string, trust: ProjectTrust) =>
      write(projectEntryId(projectId), projectId, trust),
    /** The keys seen across projects, or `unreadable` when that entry does not open. */
    seenKeys: async (): Promise<SeenKeys | typeof UNREADABLE> => {
      const seen = await read(SEEN_KEYS_ENTRY, userId, isSeenKeys);
      if (seen === undefined) return NO_SEEN_KEYS;
      if (seen === UNREADABLE) return seen;
      if ("byUser" in seen) return { byUser: seen.byUser, byEmail: seen.byEmail };
      return { byUser: seen, byEmail: new Map() };
    },
    saveSeenKeys: (keys: SeenKeys) =>
      write(SEEN_KEYS_ENTRY, userId, { kind: SEEN_KEYS_ENTRY, ...keys }),
  };
}

/** Whether a pinned history is a server-encrypted project's; undefined before it has a key. */
function kindOf({ state }: ProjectTrust): boolean | undefined {
  if (!state) return undefined;
  if (state.escrow) return true;
  return state.epoch > 0 ? false : undefined;
}

/** A project's trust as `saveProject` writes it: never a `Map`, always with `alert`. */
function isProjectTrust(value: unknown): value is ProjectTrust {
  return (
    typeof value === "object" &&
    value !== null &&
    !(value instanceof Map) &&
    "alert" in value &&
    !("kind" in value)
  );
}

/**
 * Seen keys as `saveSeenKeys` writes them, or as a bare `Map` by account (the layout before
 * review finding R1-L5, which kept no emails).
 */
function isSeenKeys(value: unknown): value is SeenKeys | ReadonlyMap<string, readonly string[]> {
  if (value instanceof Map) return true;
  if (typeof value !== "object" || value === null) return false;
  const { kind, byUser, byEmail } = value as Record<string, unknown>;
  return kind === SEEN_KEYS_ENTRY && byUser instanceof Map && byEmail instanceof Map;
}

export type TrustStore = ReturnType<typeof trustStore>;
