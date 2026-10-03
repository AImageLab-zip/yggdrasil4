import { generateMnemonic, mnemonicToEntropy } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { ascii, concat, hkdf, requireLength, u8 } from "./bytes.ts";
import { authenticationFailed, invalidArgument, malformed } from "./errors.ts";
import {
  type Identity,
  type IdentityPublicKeys,
  identityFromSecret,
  identitySecret,
  publicKeysOf,
  samePublicKeys,
} from "./identity.ts";
import { KEY_BYTES } from "./keys.ts";
import { aadFor, openSmallObject, SMALL_NONCE_BYTES, sealSmallObjectWithNonce } from "./small.ts";
import { lib } from "./sodium.ts";
import { uuidToBytes, uuidv7 } from "./uuid.ts";

// Key bundles and their unlock slots (specs/ygg1 §11).

export type SlotKind = "recovery" | "passkey-prf" | "device";

/** What unlocks a slot. */
export type SlotSecret =
  | { readonly kind: "recovery"; readonly code: string }
  | {
      readonly kind: "passkey-prf";
      /** The 32-byte WebAuthn PRF output for the input `PRF_INPUT`. */
      readonly prfOutput: Uint8Array;
      readonly credentialId: Uint8Array;
    }
  | {
      readonly kind: "device";
      /** A non-extractable AES-GCM-256 key; creating and storing it is the caller's job. */
      readonly key: CryptoKey;
    };

export interface KeySlot {
  readonly kind: SlotKind;
  readonly id: string;
  readonly wrapped: Uint8Array;
}

export interface KeyBundle {
  readonly userId: string;
  readonly publicKeys: IdentityPublicKeys;
  /** The identity secret as a `key-bundle` small object under the bundle key. */
  readonly sealed: Uint8Array;
  readonly slots: readonly KeySlot[];
}

export interface UnlockedBundle {
  readonly identity: Identity;
  /** Needed to add slots; keep it with the identity. */
  readonly bundleKey: Uint8Array;
}

/** The first WebAuthn PRF input (`prf.eval.first`) for passkey slots. */
export const PRF_INPUT = ascii("YGG1 passkey-prf");

const DEVICE_SLOT_VERSION = 1;
const IV_BYTES = 12;
const DEVICE_SLOT_BYTES = 1 + IV_BYTES + KEY_BYTES + 16;
const RECOVERY_WORDS = 24;

/** A new 24-word recovery code (BIP39, English). */
export function generateRecoveryCode(): string {
  return generateMnemonic(wordlist, 256);
}

/** The 32 bytes of entropy of a recovery code; anything but 24 valid words is `invalid-argument`. */
export function recoveryEntropy(code: string): Uint8Array {
  const words = typeof code === "string" ? code.trim().toLowerCase().split(/\s+/) : [];
  if (words.length !== RECOVERY_WORDS) throw invalidArgument("a recovery code has 24 words");
  try {
    return mnemonicToEntropy(words.join(" "), wordlist);
  } catch {
    throw invalidArgument("not a valid recovery code");
  }
}

/** Slot key of a recovery or passkey slot (§11.3). */
export function slotKey(
  secret: Exclude<SlotSecret, { kind: "device" }>,
  slotId: string,
): Promise<Uint8Array> {
  const id = uuidToBytes(slotId);
  if (secret.kind === "recovery") {
    return hkdf(
      recoveryEntropy(secret.code),
      new Uint8Array(),
      concat(ascii("YGG1 key-slot recovery"), id),
    );
  }
  requireLength(secret.prfOutput, KEY_BYTES, "PRF output");
  const { credentialId } = secret;
  if (
    !(credentialId instanceof Uint8Array) ||
    credentialId.length < 1 ||
    credentialId.length > 1023
  ) {
    throw invalidArgument("credential IDs are 1 to 1023 bytes");
  }
  return hkdf(secret.prfOutput, credentialId, concat(ascii("YGG1 key-slot passkey-prf"), id));
}

function slotContext(kind: SlotKind, slotId: string) {
  return { type: `key-slot-${kind}`, objectId: slotId };
}

function checkDeviceKey(key: CryptoKey): void {
  const algorithm = key?.algorithm as Partial<AesKeyAlgorithm> | undefined;
  if (algorithm?.name !== "AES-GCM" || algorithm.length !== 256 || key.extractable) {
    throw invalidArgument("device keys are non-extractable AES-GCM-256 keys");
  }
}

/**
 * Wraps the bundle key in a slot. `nonce` (24 bytes, or the 12-byte IV of a device slot) is for
 * test vectors only.
 */
export async function wrapSlot(
  bundleKey: Uint8Array,
  slotId: string,
  secret: SlotSecret,
  nonce?: Uint8Array,
): Promise<KeySlot> {
  requireLength(bundleKey, KEY_BYTES, "bundle key");
  const context = slotContext(secret.kind, slotId);
  if (secret.kind === "device") {
    checkDeviceKey(secret.key);
    const iv = nonce ?? lib().randombytes_buf(IV_BYTES);
    requireLength(iv, IV_BYTES, "IV");
    const params = { name: "AES-GCM", iv: iv.slice(), additionalData: aadFor(context) };
    const sealed = await crypto.subtle.encrypt(params, secret.key, bundleKey.slice());
    return {
      kind: "device",
      id: slotId,
      wrapped: concat(u8(DEVICE_SLOT_VERSION), iv, new Uint8Array(sealed)),
    };
  }
  const key = await slotKey(secret, slotId);
  const wrapped = sealSmallObjectWithNonce(
    key,
    bundleKey,
    context,
    nonce ?? lib().randombytes_buf(SMALL_NONCE_BYTES),
  );
  return { kind: secret.kind, id: slotId, wrapped };
}

async function openSlot(slot: KeySlot, secret: SlotSecret): Promise<Uint8Array> {
  if (slot.kind !== secret.kind) throw invalidArgument(`slot ${slot.id} is a ${slot.kind} slot`);
  const context = slotContext(slot.kind, slot.id);
  let bundleKey: Uint8Array;
  if (secret.kind === "device") {
    checkDeviceKey(secret.key);
    const { wrapped } = slot;
    if (wrapped.length !== DEVICE_SLOT_BYTES || wrapped[0] !== DEVICE_SLOT_VERSION) {
      throw malformed("bad device slot");
    }
    const params = {
      name: "AES-GCM",
      iv: wrapped.slice(1, 1 + IV_BYTES),
      additionalData: aadFor(context),
    };
    try {
      bundleKey = new Uint8Array(
        await crypto.subtle.decrypt(params, secret.key, wrapped.slice(1 + IV_BYTES)),
      );
    } catch {
      throw authenticationFailed("device slot failed authentication");
    }
  } else {
    bundleKey = openSmallObject(await slotKey(secret, slot.id), slot.wrapped, context);
  }
  if (bundleKey.length !== KEY_BYTES) throw malformed("a slot holds a 32-byte bundle key");
  return bundleKey;
}

/** Seals an identity under a bundle key. `nonce` is for test vectors only. */
export function sealBundle(
  bundleKey: Uint8Array,
  identity: Identity,
  userId: string,
  nonce: Uint8Array = lib().randombytes_buf(SMALL_NONCE_BYTES),
): Uint8Array {
  return sealSmallObjectWithNonce(
    bundleKey,
    identitySecret(identity),
    { type: "key-bundle", objectId: userId },
    nonce,
  );
}

/** A key bundle for `identity`, unlocked by one slot per secret (at least one). */
export async function createKeyBundle(
  identity: Identity,
  userId: string,
  secrets: readonly SlotSecret[],
): Promise<{ bundle: KeyBundle; bundleKey: Uint8Array }> {
  if (secrets.length === 0) throw invalidArgument("a key bundle needs at least one slot");
  const bundleKey = lib().randombytes_buf(KEY_BYTES);
  const sealed = sealBundle(bundleKey, identity, userId);
  const slots: KeySlot[] = [];
  for (const secret of secrets) slots.push(await addSlot(bundleKey, secret));
  return { bundle: { userId, publicKeys: publicKeysOf(identity), sealed, slots }, bundleKey };
}

/** A new slot for an unlocked bundle; append it to the bundle's slots. */
export function addSlot(bundleKey: Uint8Array, secret: SlotSecret): Promise<KeySlot> {
  return wrapSlot(bundleKey, uuidv7(), secret);
}

/** The bundle without slot `slotId`. The last slot cannot be removed. */
export function removeSlot(bundle: KeyBundle, slotId: string): KeyBundle {
  const slots = bundle.slots.filter((slot) => slot.id !== slotId);
  if (slots.length === bundle.slots.length) throw invalidArgument(`no slot ${slotId}`);
  if (slots.length === 0) throw invalidArgument("the last slot cannot be removed");
  return { ...bundle, slots };
}

/** Opens a bundle through slot `slotId`. */
export async function unlockBundle(
  bundle: KeyBundle,
  slotId: string,
  secret: SlotSecret,
): Promise<UnlockedBundle> {
  const slot = bundle.slots.find((s) => s.id === slotId);
  if (!slot) throw invalidArgument(`no slot ${slotId}`);
  const bundleKey = await openSlot(slot, secret);
  const plaintext = openSmallObject(bundleKey, bundle.sealed, {
    type: "key-bundle",
    objectId: bundle.userId,
  });
  const identity = identityFromSecret(plaintext);
  if (!samePublicKeys(publicKeysOf(identity), bundle.publicKeys)) {
    throw authenticationFailed("the bundle does not hold the published identity");
  }
  return { identity, bundleKey };
}
