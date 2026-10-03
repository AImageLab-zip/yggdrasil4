/**
 * The crypto worker's functions. Everything secret — the identity private keys, the bundle key,
 * PRF outputs, device keys — stays in this closure; callers get public keys, bundles (which are
 * ciphertext) and, once, the words of a new recovery code.
 *
 * Bundles go in and out as `StoredBundle`s: the server's `/v1/me/keys` shape with bytes. The
 * page fetches and stores them; slot changes take the latest bundle and return the next one.
 * Later work packages add their key operations (open wraps, derive keys, decrypt) here, behind
 * `requireUnlocked`.
 */
import {
  addSlot,
  createKeyBundle,
  generateIdentity,
  generateRecoveryCode,
  type Identity,
  type KeyBundle,
  type KeySlot,
  openSmallObject,
  type SlotKind,
  type SlotSecret,
  unlockBundle,
  Ygg1Error,
} from "@yggdrasil/crypto";
import { deleteDeviceKey, generateDeviceKey, getDeviceKey, putDeviceKey } from "./deviceKeys.ts";
import { RpcError } from "./rpc.ts";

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
  | "wrong-bundle";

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

interface SetupDraft {
  readonly userId: string;
  readonly identity: Identity;
  readonly recoveryCode: string;
}

export function createKeyService() {
  let unlocked: Unlocked | undefined;
  let passkey: PasskeyOutput | undefined;
  let draft: SetupDraft | undefined;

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

    /** Wipes every secret from memory. Device keys stay in IndexedDB. */
    lock(): void {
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
