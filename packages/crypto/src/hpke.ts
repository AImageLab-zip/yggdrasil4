import { Chacha20Poly1305 } from "@hpke/chacha20poly1305";
import { CipherSuite, HkdfSha256 } from "@hpke/core";
import { DhkemX25519HkdfSha256 } from "@hpke/dhkem-x25519";
import { ascii, concat, isUint, requireLength, sha256, u8, u32be } from "./bytes.ts";
import { authenticationFailed, invalidArgument, malformed } from "./errors.ts";
import { KEY_BYTES } from "./keys.ts";
import { lib } from "./sodium.ts";
import { uuidToBytes } from "./uuid.ts";

// HPKE key sealing of specs/ygg1 §6: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, ChaCha20-Poly1305,
// base mode, single-shot, empty AAD, wire format enc ‖ ct.

export const PUBLIC_KEY_BYTES = 32;
export const ENC_BYTES = 32;
export const SEALED_KEY_BYTES = ENC_BYTES + KEY_BYTES + 16;

const PURPOSE = /^[a-z0-9-]{1,32}$/;
export const ROOT_BYTES = 32;

/**
 * Purposes whose `info` ends with the project's log root (§6.1): those of YGG1 1.1 and the
 * export grant of 1.2, which adds the export ID after the root.
 */
export const BOUND_PURPOSES: readonly string[] = [
  "bound-object-key-grant",
  "bound-epoch-key",
  "export-key-grant",
];
/** Purposes whose `info` ends with the root and an export ID (§6.1, YGG1 1.2). */
export const EXPORT_PURPOSES: readonly string[] = ["export-key-grant"];

/** The YGG1 suite. Exported for the RFC 9180 tests. */
export const suite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Chacha20Poly1305(),
});

export interface SealContext {
  /** Why the key is sealed, for example `object-key` (§6.1). */
  readonly purpose: string;
  /** ID of what the sealed key belongs to. */
  readonly subjectId: string;
  readonly epoch: number;
  /**
   * The project's log root (§14.1): required for the bound purposes, which append it to `info`,
   * and refused for every other purpose.
   */
  readonly root?: Uint8Array;
  /**
   * The export the key is granted for (YGG1 1.2): required for `export-key-grant`, which appends
   * it to `info` after the root, and refused for every other purpose.
   */
  readonly exportId?: string;
}

/** Key ID of an X25519 public key: its SHA-256. */
export function keyId(publicKey: Uint8Array): Promise<Uint8Array> {
  requireLength(publicKey, PUBLIC_KEY_BYTES, "public key");
  return sha256(publicKey);
}

/** The HPKE `info` binding a sealed key to its context and recipient (§6.1). */
export async function hpkeInfo(
  recipientPublicKey: Uint8Array,
  context: SealContext,
): Promise<Uint8Array> {
  const { purpose, subjectId, epoch, root, exportId } = context;
  if (typeof purpose !== "string" || !PURPOSE.test(purpose)) throw invalidArgument("bad purpose");
  if (!isUint(epoch, 0xffff_ffff) || epoch < 1) throw invalidArgument("epoch out of range");
  const bound = BOUND_PURPOSES.includes(purpose);
  if (bound) requireLength(root ?? new Uint8Array(), ROOT_BYTES, "log root");
  else if (root !== undefined) throw invalidArgument(`purpose ${purpose} binds no root`);
  const forExport = EXPORT_PURPOSES.includes(purpose);
  if (forExport && exportId === undefined)
    throw invalidArgument(`purpose ${purpose} needs an export`);
  if (!forExport && exportId !== undefined) {
    throw invalidArgument(`purpose ${purpose} binds no export`);
  }
  return concat(
    ascii("YGG1"),
    u8(purpose.length),
    ascii(purpose),
    uuidToBytes(subjectId),
    u32be(epoch),
    await keyId(recipientPublicKey),
    bound && root ? root : new Uint8Array(),
    forExport && exportId !== undefined ? uuidToBytes(exportId) : new Uint8Array(),
  );
}

/** X25519 public key of a private key. */
export function publicKeyOf(privateKey: Uint8Array): Uint8Array {
  requireLength(privateKey, KEY_BYTES, "private key");
  return lib().crypto_scalarmult_base(privateKey);
}

/**
 * `sealKey` with a fixed ephemeral key, derived from `ephemeralIkm` as in RFC 9180 DeriveKeyPair.
 * For test vectors only.
 */
export async function sealKeyWithEphemeral(
  recipientPublicKey: Uint8Array,
  key: Uint8Array,
  context: SealContext,
  ephemeralIkm: Uint8Array | undefined,
): Promise<Uint8Array> {
  requireLength(key, KEY_BYTES, "key");
  const info = await hpkeInfo(recipientPublicKey, context);
  let recipient: CryptoKey;
  try {
    recipient = await suite.kem.deserializePublicKey(recipientPublicKey.slice());
  } catch {
    throw invalidArgument("bad recipient public key");
  }
  const { enc, ct } = await suite.seal(
    { recipientPublicKey: recipient, info, ...(ephemeralIkm ? { ekm: ephemeralIkm.slice() } : {}) },
    key.slice(),
  );
  return concat(new Uint8Array(enc), new Uint8Array(ct));
}

/** HPKE-seals a 32-byte key to an X25519 public key, bound to `context`. */
export function sealKey(
  recipientPublicKey: Uint8Array,
  key: Uint8Array,
  context: SealContext,
): Promise<Uint8Array> {
  return sealKeyWithEphemeral(recipientPublicKey, key, context, undefined);
}

/** Opens a key sealed by `sealKey`; the context must match exactly. */
export async function openKey(
  recipientPrivateKey: Uint8Array,
  sealed: Uint8Array,
  context: SealContext,
): Promise<Uint8Array> {
  const info = await hpkeInfo(publicKeyOf(recipientPrivateKey), context);
  if (sealed.length !== SEALED_KEY_BYTES) throw malformed("wrong sealed-key length");
  const recipientKey = await suite.kem.deserializePrivateKey(recipientPrivateKey.slice());
  let opened: ArrayBuffer;
  try {
    opened = await suite.open(
      { recipientKey, enc: sealed.slice(0, ENC_BYTES), info },
      sealed.slice(ENC_BYTES),
    );
  } catch {
    throw authenticationFailed("sealed key failed authentication");
  }
  if (opened.byteLength !== KEY_BYTES) throw malformed("sealed key is not 32 bytes");
  return new Uint8Array(opened);
}
