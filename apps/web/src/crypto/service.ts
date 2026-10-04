/**
 * The crypto worker's functions. Everything secret — the identity private keys, the bundle key,
 * PRF outputs, device keys — stays in this closure; callers get public keys, bundles (which are
 * ciphertext) and, once, the words of a new recovery code.
 *
 * Bundles go in and out as `StoredBundle`s: the server's `/v1/me/keys` shape with bytes. The
 * page fetches and stores them; slot changes take the latest bundle and return the next one.
 * Later work packages add their key operations (open wraps, derive keys, decrypt) here, behind
 * `requireUnlocked`.
 *
 * Projects (specs/ygg1 §12, §14): the page hands over the project's log, and the service replays
 * it against the trust store (`trust.ts`): the root is pinned on first contact, and a changed
 * root, a fork or a rollback stops the project for good. Epoch keys opened from the caller's wrap
 * stay here; the page gets operations on small objects, never a key.
 */
import {
  addSlot,
  adminSet,
  createKeyBundle,
  decodeRecord,
  deriveObjectKey,
  type EpochKey,
  type EpochWrap,
  epochSecret,
  generateIdentity,
  generateRecoveryCode,
  type Identity,
  type KeyBundle,
  type KeySlot,
  type LogState,
  openEpochChain,
  openSmallObject,
  recordHash,
  replayLog,
  type SignedRecordBytes,
  type SlotKind,
  type SlotSecret,
  type SmallObjectContext,
  sealSmallObject,
  trustStoreKey,
  unlockBundle,
  Ygg1Error,
} from "@yggdrasil/crypto";
import { deleteDeviceKey, generateDeviceKey, getDeviceKey, putDeviceKey } from "./deviceKeys.ts";
import { RpcError } from "./rpc.ts";
import { type LogAlert, type ProjectTrust, type TrustStore, trustStore } from "./trust.ts";

export type { LogAlert } from "./trust.ts";

export interface BundleSlot {
  readonly kind: SlotKind;
  readonly id: string;
  readonly wrapped: Uint8Array;
  /** Raw WebAuthn credential ID of a `passkey-prf` slot. */
  readonly credentialId?: Uint8Array;
}

/** An account's public identity and key bundle, as `/v1/me/keys` stores it. */
export interface StoredBundle {
  readonly userId: string;
  readonly x25519: Uint8Array;
  readonly ed25519: Uint8Array;
  /** The identity secret sealed under the bundle key. */
  readonly sealed: Uint8Array;
  readonly slots: readonly BundleSlot[];
}

export type KeyStatus =
  | { readonly unlocked: false }
  | {
      readonly unlocked: true;
      readonly userId: string;
      readonly x25519: Uint8Array;
      readonly ed25519: Uint8Array;
    };

/** A record of a project's log as `GET …/log` returns it, with bytes. */
export interface LogEntryBytes extends SignedRecordBytes {
  readonly seq: number;
}

/** What the page may know about a project's verified log. */
export type LogStatus =
  | { readonly alert: LogAlert }
  | {
      readonly alert: null;
      /** `seq` of the last verified record. */
      readonly head: number;
      /** The pinned root: hash of the genesis record. */
      readonly root: Uint8Array;
      /** The current epoch; 0 before the project is keyed. */
      readonly epoch: number;
      /** User IDs of the admin set. */
      readonly admins: readonly string[];
    };

/** A small object of a project, under the key derived for `objectId` (key mode `derived`). */
export type ProjectObject = SmallObjectContext;

export type UnlockMethod =
  | { readonly kind: "device" }
  /** The PRF output handed over with `stashPasskeyOutput`. */
  | { readonly kind: "passkey" }
  | { readonly kind: "recovery"; readonly code: string };

/**
 * Failure codes besides the YGG1 ones (`authentication-failed` for a wrong recovery code,
 * `invalid-argument` for words that are not a recovery code, …).
 */
export type KeyErrorCode =
  | "locked"
  | "no-setup"
  | "recovery-required"
  | "no-device-key"
  | "no-passkey-output"
  | "no-matching-slot"
  | "wrong-bundle"
  /** The project's log has not been verified in this worker yet. */
  | "log-unverified"
  /** The project's log raised an alert: key operations stay blocked. */
  | "log-alert"
  /** The log changed while the page fetched it: fetch from `logCursor` again. */
  | "log-stale"
  /** No key of that epoch was opened. */
  | "no-epoch-key";

function keyError(code: KeyErrorCode, message: string): RpcError {
  return new RpcError(code, message, "KeyError");
}

function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  return !!a && !!b && a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function toKeyBundle(bundle: StoredBundle): KeyBundle {
  return {
    userId: bundle.userId,
    publicKeys: { x25519: bundle.x25519, ed25519: bundle.ed25519 },
    sealed: bundle.sealed,
    slots: bundle.slots.map(({ kind, id, wrapped }) => ({ kind, id, wrapped })),
  };
}

function withSlots(bundle: StoredBundle, slots: readonly BundleSlot[]): StoredBundle {
  return { ...bundle, slots };
}

function wipeIdentity(identity: Identity): void {
  identity.x25519.privateKey.fill(0);
  identity.ed25519.privateKey.fill(0);
}

interface Unlocked {
  readonly userId: string;
  readonly identity: Identity;
  readonly bundleKey: Uint8Array;
}

interface PasskeyOutput {
  readonly credentialId: Uint8Array;
  readonly output: Uint8Array;
}

/** A project as this worker knows it: its verified log and the epoch keys opened for it. */
interface ProjectKeys {
  readonly trust: ProjectTrust;
  readonly keys: Map<number, EpochKey>;
  /** Epoch secrets derived so far. */
  readonly secrets: Map<number, Uint8Array>;
}

function wipeProject(project: ProjectKeys): void {
  for (const key of project.keys.values()) key.privateKey.fill(0);
  for (const secret of project.secrets.values()) secret.fill(0);
  project.keys.clear();
  project.secrets.clear();
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function statusOf({ state, alert }: ProjectTrust): LogStatus {
  if (alert) return { alert };
  return {
    alert: null,
    head: state.head.seq,
    root: state.root,
    epoch: state.epoch,
    admins: [...adminSet(state).keys()],
  };
}

/**
 * Continues `state` with `entries`, which start at or before its head (§14.2). Returns the new
 * state, or the alert the entries raise. A first contact (no state) pins the root; its failures
 * throw, since nothing was trusted yet.
 */
async function continueLog(
  projectId: string,
  state: LogState | undefined,
  entries: readonly LogEntryBytes[],
): Promise<LogState | LogAlert> {
  if (!state) return replayLog(projectId, entries);
  const { seq, hash } = state.head;
  const pinned = entries.find((entry) => entry.seq === seq);
  if (!pinned) {
    if (entries.every((entry) => entry.seq < seq)) return "rollback";
    throw keyError("log-stale", "the log was fetched from after the pinned head");
  }
  if (!sameBytes(await recordHash(pinned.record), hash)) return seq === 1 ? "root-changed" : "fork";
  const next = entries.filter((entry) => entry.seq > seq);
  const first = next[0];
  if (!first) return state;
  try {
    const record = decodeRecord(first.record);
    if (record.seq !== seq + 1 || !sameBytes(record.previous, hash)) return "fork";
    return await replayLog(projectId, next, { state });
  } catch (error) {
    if (error instanceof Ygg1Error) return "invalid";
    throw error;
  }
}

interface SetupDraft {
  readonly userId: string;
  readonly identity: Identity;
  readonly recoveryCode: string;
}

export function createKeyService() {
  let unlocked: Unlocked | undefined;
  let passkey: PasskeyOutput | undefined;
  let draft: SetupDraft | undefined;
  let trust: { readonly key: Uint8Array; readonly store: TrustStore } | undefined;
  const projects = new Map<string, ProjectKeys>();

  /** Drops the trust store key and every project's keys: on lock, or for another identity. */
  function forgetProjects(): void {
    for (const project of projects.values()) wipeProject(project);
    projects.clear();
    trust?.key.fill(0);
    trust = undefined;
  }

  /** The trust store of the unlocked identity. */
  async function requireTrust(): Promise<TrustStore> {
    const { identity, userId } = requireUnlocked();
    if (!trust) {
      const key = await trustStoreKey(identity, userId);
      trust = { key, store: trustStore(key, userId) };
    }
    return trust.store;
  }

  /** The project's verified log and keys; refuses projects whose log raised an alert. */
  function requireProject(projectId: string): ProjectKeys {
    requireUnlocked();
    const project = projects.get(projectId);
    if (!project) throw keyError("log-unverified", "the project's log was not verified");
    if (project.trust.alert)
      throw keyError("log-alert", `the project's log: ${project.trust.alert}`);
    return project;
  }

  /** The epoch secret of `epoch`, derived once from its opened key. */
  async function secretOf(projectId: string, project: ProjectKeys, epoch: number) {
    const cached = project.secrets.get(epoch);
    if (cached) return cached;
    const key = project.keys.get(epoch);
    if (!key) throw keyError("no-epoch-key", `no key of epoch ${epoch} was opened`);
    const secret = await epochSecret(projectId, key);
    project.secrets.set(epoch, secret);
    return secret;
  }

  /** Remembers every member key of `state` as seen (§14.3). */
  async function noteSeenKeys(store: TrustStore, state: LogState): Promise<void> {
    const seen = new Map(await store.seenKeys());
    let changed = false;
    for (const [userId, member] of state.members) {
      const keys = hex(new Uint8Array([...member.x25519, ...member.ed25519]));
      const known = seen.get(userId) ?? [];
      if (!known.includes(keys)) {
        seen.set(userId, [...known, keys]);
        changed = true;
      }
    }
    if (changed) await store.saveSeenKeys(seen);
  }

  /** The unlocked identity; with `bundle`, also checks that the bundle is this identity's. */
  function requireUnlocked(bundle?: StoredBundle): Unlocked {
    if (!unlocked) throw keyError("locked", "the keys are locked");
    if (bundle) {
      const { identity, bundleKey, userId } = unlocked;
      const ours =
        bundle.userId === userId &&
        sameBytes(bundle.x25519, identity.x25519.publicKey) &&
        sameBytes(bundle.ed25519, identity.ed25519.publicKey);
      if (!ours) throw keyError("wrong-bundle", "the bundle belongs to another identity");
      // The bundle key must still open it: slots added under another key would be useless.
      openSmallObject(bundleKey, bundle.sealed, { type: "key-bundle", objectId: userId }).fill(0);
    }
    return unlocked;
  }

  function takePasskeyOutput(): PasskeyOutput {
    if (!passkey) throw keyError("no-passkey-output", "no passkey output was handed over");
    const taken = passkey;
    passkey = undefined;
    return taken;
  }

  function passkeySecret({ credentialId, output }: PasskeyOutput): SlotSecret {
    return { kind: "passkey-prf", prfOutput: output, credentialId };
  }

  /** A new device key for `userId`, stored at once; its slot goes into the returned bundle. */
  async function newDeviceSlot(bundleKey: Uint8Array, userId: string): Promise<KeySlot> {
    const key = await generateDeviceKey();
    const slot = await addSlot(bundleKey, { kind: "device", key });
    await putDeviceKey({ userId, slotId: slot.id, key });
    return slot;
  }

  async function open(bundle: StoredBundle, method: UnlockMethod): Promise<Unlocked> {
    const keyBundle = toKeyBundle(bundle);
    const { userId } = bundle;
    if (method.kind === "device") {
      const record = await getDeviceKey(userId);
      if (!record || !bundle.slots.some((s) => s.id === record.slotId && s.kind === "device")) {
        throw keyError("no-device-key", "this browser holds no key for this bundle");
      }
      try {
        const secret = { kind: "device", key: record.key } as const;
        return { userId, ...(await unlockBundle(keyBundle, record.slotId, secret)) };
      } catch (error) {
        // The slot was replaced: the stored key is useless from now on.
        if (error instanceof Ygg1Error) await deleteDeviceKey(userId);
        throw error;
      }
    }
    if (method.kind === "passkey") {
      const output = takePasskeyOutput();
      try {
        const slot = bundle.slots.find(
          (s) => s.kind === "passkey-prf" && sameBytes(s.credentialId, output.credentialId),
        );
        if (!slot) throw keyError("no-matching-slot", "this passkey does not unlock the keys");
        return { userId, ...(await unlockBundle(keyBundle, slot.id, passkeySecret(output))) };
      } finally {
        output.output.fill(0);
      }
    }
    const slots = bundle.slots.filter((s) => s.kind === "recovery");
    if (slots.length === 0) throw keyError("no-matching-slot", "the bundle has no recovery code");
    let failure: unknown;
    for (const slot of slots) {
      try {
        return { userId, ...(await unlockBundle(keyBundle, slot.id, method)) };
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }

  function status(): KeyStatus {
    if (!unlocked) return { unlocked: false };
    const { userId, identity } = unlocked;
    return {
      unlocked: true,
      userId,
      x25519: identity.x25519.publicKey,
      ed25519: identity.ed25519.publicKey,
    };
  }

  return {
    status,

    /** The slot of this browser's device key for `userId`, if it has one. */
    async deviceSlot(userId: string): Promise<string | null> {
      return (await getDeviceKey(userId))?.slotId ?? null;
    },

    /**
     * Hands over a PRF output from a passkey ceremony (transfer the buffer). The next setup,
     * unlock or `addPasskey` consumes it; `lock` drops it.
     */
    stashPasskeyOutput(credentialId: Uint8Array, output: Uint8Array): void {
      passkey?.output.fill(0);
      passkey = { credentialId, output };
    },

    /** The credential ID of the handed-over passkey output, if any. */
    stashedPasskey(): Uint8Array | null {
      return passkey?.credentialId ?? null;
    },

    /**
     * Starts first-time setup: a new identity and recovery code, kept until `finishSetup`. Calling
     * it again for the same account returns the same code.
     */
    startSetup(userId: string): string {
      if (draft?.userId !== userId) {
        if (draft) wipeIdentity(draft.identity);
        draft = { userId, identity: generateIdentity(), recoveryCode: generateRecoveryCode() };
      }
      return draft.recoveryCode;
    },

    /**
     * Creates the key bundle of the setup draft and unlocks it. Its slots: the handed-over passkey
     * output (if any), a device key (`trustDevice`) and the recovery code (`recovery`). The
     * recovery code is mandatory without a passkey.
     */
    async finishSetup(options: { trustDevice: boolean; recovery: boolean }): Promise<StoredBundle> {
      if (!draft) throw keyError("no-setup", "setup has not started");
      const { userId, identity, recoveryCode } = draft;
      if (!passkey && !options.recovery) {
        throw keyError("recovery-required", "without a passkey the recovery code is mandatory");
      }
      const output = passkey ? takePasskeyOutput() : undefined;
      const secrets: SlotSecret[] = [];
      if (output) secrets.push(passkeySecret(output));
      if (options.recovery) secrets.push({ kind: "recovery", code: recoveryCode });
      try {
        const { bundle, bundleKey } = await createKeyBundle(identity, userId, secrets);
        const slots: BundleSlot[] = bundle.slots.map((slot) =>
          slot.kind === "passkey-prf" && output
            ? { ...slot, credentialId: output.credentialId }
            : slot,
        );
        if (options.trustDevice) slots.push(await newDeviceSlot(bundleKey, userId));
        draft = undefined;
        if (unlocked) wipeIdentity(unlocked.identity);
        forgetProjects();
        unlocked = { userId, identity, bundleKey };
        return {
          userId,
          x25519: identity.x25519.publicKey,
          ed25519: identity.ed25519.publicKey,
          sealed: bundle.sealed,
          slots,
        };
      } finally {
        output?.output.fill(0);
      }
    },

    async unlock(bundle: StoredBundle, method: UnlockMethod): Promise<KeyStatus> {
      const opened = await open(bundle, method);
      if (unlocked) wipeIdentity(unlocked.identity);
      forgetProjects();
      unlocked = opened;
      return status();
    },

    /** Adds a device key for this browser, replacing its earlier one. */
    async trustDevice(bundle: StoredBundle): Promise<StoredBundle> {
      const { bundleKey, userId } = requireUnlocked(bundle);
      const previous = await getDeviceKey(userId);
      const slots = bundle.slots.filter((s) => s.id !== previous?.slotId);
      return withSlots(bundle, [...slots, await newDeviceSlot(bundleKey, userId)]);
    },

    /** Adds a slot for the handed-over passkey output, replacing that passkey's earlier slot. */
    async addPasskey(bundle: StoredBundle): Promise<StoredBundle> {
      const { bundleKey } = requireUnlocked(bundle);
      const output = takePasskeyOutput();
      try {
        const slot = await addSlot(bundleKey, passkeySecret(output));
        const slots = bundle.slots.filter(
          (s) => !(s.kind === "passkey-prf" && sameBytes(s.credentialId, output.credentialId)),
        );
        return withSlots(bundle, [...slots, { ...slot, credentialId: output.credentialId }]);
      } finally {
        output.output.fill(0);
      }
    },

    /** A new recovery code replacing the old one; store the bundle once the user has it. */
    async newRecoveryCode(bundle: StoredBundle): Promise<{ code: string; bundle: StoredBundle }> {
      const { bundleKey } = requireUnlocked(bundle);
      const code = generateRecoveryCode();
      const slot = await addSlot(bundleKey, { kind: "recovery", code });
      const slots = bundle.slots.filter((s) => s.kind !== "recovery");
      return { code, bundle: withSlots(bundle, [...slots, slot]) };
    },

    /** Deletes this browser's device key for `userId`. */
    async forgetDevice(userId: string): Promise<void> {
      await deleteDeviceKey(userId);
    },

    /**
     * Where the page fetches the project's log from (`GET …/log?after=`): just before the pinned
     * head, so `syncLog` sees whether the log still holds it. 0 on first contact.
     */
    async logCursor(projectId: string): Promise<number> {
      const stored = await (await requireTrust()).project(projectId);
      return Math.max(0, (stored?.state.head.seq ?? 0) - 1);
    },

    /**
     * Verifies the project's log from `logCursor` on (every page of it, in order) and keeps the
     * new head. An alert is stored and blocks the project's key operations from then on.
     */
    async syncLog(projectId: string, entries: readonly LogEntryBytes[]): Promise<LogStatus> {
      const store = await requireTrust();
      const stored = await store.project(projectId);
      let next: ProjectTrust;
      if (stored?.alert) next = stored;
      else {
        const result = await continueLog(projectId, stored?.state, entries);
        if (typeof result === "string") {
          // `stored` exists: a first contact throws instead of alerting.
          next = { state: (stored as ProjectTrust).state, alert: result };
          await store.saveProject(projectId, next);
        } else {
          next = { state: result, alert: null };
          // Another tab may have stored a later head meanwhile; never move the pin back.
          const latest = await store.project(projectId);
          if (!latest || (!latest.alert && latest.state.head.seq <= result.head.seq)) {
            await store.saveProject(projectId, next);
          }
          await noteSeenKeys(store, result);
        }
      }
      const project = projects.get(projectId);
      if (project && next.alert) wipeProject(project);
      projects.set(projectId, {
        trust: next,
        keys: project?.keys ?? new Map(),
        secrets: project?.secrets ?? new Map(),
      });
      return statusOf(next);
    },

    /**
     * Opens the caller's wrap and its chain (`GET …/wrap`), checking every key against the
     * verified log. Returns the epochs whose keys this worker now holds.
     */
    async openWrap(projectId: string, wrap: EpochWrap): Promise<number[]> {
      const { identity } = requireUnlocked();
      const project = requireProject(projectId);
      const keys = await openEpochChain(
        projectId,
        identity.x25519.privateKey,
        wrap,
        project.trust.state.epochs,
      );
      wipeProject(project);
      for (const [epoch, key] of keys) project.keys.set(epoch, key);
      return [...keys.keys()].sort((a, b) => a - b);
    },

    /** Opens a small object of the project encrypted under `epoch`. */
    async openSmall(
      projectId: string,
      epoch: number,
      object: ProjectObject,
      sealed: Uint8Array,
    ): Promise<Uint8Array> {
      const project = requireProject(projectId);
      const key = deriveObjectKey(await secretOf(projectId, project, epoch), object.objectId);
      try {
        return openSmallObject(key, sealed, object);
      } finally {
        key.fill(0);
      }
    },

    /** Seals a small object of the project under the current epoch. */
    async sealSmall(
      projectId: string,
      object: ProjectObject,
      plaintext: Uint8Array,
    ): Promise<{ epoch: number; sealed: Uint8Array }> {
      const project = requireProject(projectId);
      const { epoch } = project.trust.state;
      const key = deriveObjectKey(await secretOf(projectId, project, epoch), object.objectId);
      try {
        return { epoch, sealed: sealSmallObject(key, plaintext, object) };
      } finally {
        key.fill(0);
      }
    },

    /** Wipes every secret from memory. Device keys stay in IndexedDB. */
    lock(): void {
      forgetProjects();
      if (unlocked) {
        wipeIdentity(unlocked.identity);
        unlocked.bundleKey.fill(0);
      }
      if (draft) wipeIdentity(draft.identity);
      passkey?.output.fill(0);
      unlocked = undefined;
      draft = undefined;
      passkey = undefined;
    },
  };
}

export type KeyService = ReturnType<typeof createKeyService>;
