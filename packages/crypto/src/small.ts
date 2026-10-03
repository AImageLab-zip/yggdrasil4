import { ascii, concat, isUint, requireLength, u8, u32be } from "./bytes.ts";
import { authenticationFailed, invalidArgument, malformed } from "./errors.ts";
import { KEY_BYTES } from "./keys.ts";
import { lib } from "./sodium.ts";
import { uuidToBytes } from "./uuid.ts";

// Small objects of specs/ygg1 §4.

export const SMALL_OBJECT_VERSION = 1;
export const SMALL_NONCE_BYTES = 24;
export const SMALL_OVERHEAD = 1 + SMALL_NONCE_BYTES + 16;

const TYPE = /^[a-z0-9-]{1,32}$/;

export interface SmallObjectContext {
  /** What the object holds, for example `entity-meta` or `annotation-payload` (§4). */
  readonly type: string;
  readonly objectId: string;
  /** The annotation revision for annotation payloads; 0 (the default) otherwise. */
  readonly revision?: number;
}

export function aadFor(context: SmallObjectContext): Uint8Array {
  const { type, objectId, revision = 0 } = context;
  if (typeof type !== "string" || !TYPE.test(type)) throw invalidArgument("bad object type");
  if (!isUint(revision, 0xffff_ffff)) throw invalidArgument("revision out of range");
  return concat(
    ascii("YGG1"),
    u8(type.length),
    ascii(type),
    uuidToBytes(objectId),
    u32be(revision),
  );
}

/** Small-object sealing with a caller-chosen nonce. For test vectors only: never reuse a nonce. */
export function sealSmallObjectWithNonce(
  key: Uint8Array,
  plaintext: Uint8Array,
  context: SmallObjectContext,
  nonce: Uint8Array,
): Uint8Array {
  requireLength(key, KEY_BYTES, "key");
  requireLength(nonce, SMALL_NONCE_BYTES, "nonce");
  const aad = aadFor(context);
  const sealed = lib().crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, aad, null, nonce, key);
  return concat(u8(SMALL_OBJECT_VERSION), nonce, sealed);
}

export function sealSmallObject(
  key: Uint8Array,
  plaintext: Uint8Array,
  context: SmallObjectContext,
): Uint8Array {
  return sealSmallObjectWithNonce(
    key,
    plaintext,
    context,
    lib().randombytes_buf(SMALL_NONCE_BYTES),
  );
}

export function openSmallObject(
  key: Uint8Array,
  sealed: Uint8Array,
  context: SmallObjectContext,
): Uint8Array {
  requireLength(key, KEY_BYTES, "key");
  const aad = aadFor(context);
  if (sealed.length < SMALL_OVERHEAD) throw malformed("small object too short");
  if (sealed[0] !== SMALL_OBJECT_VERSION)
    throw malformed(`unsupported small-object version ${sealed[0]}`);
  const nonce = sealed.subarray(1, 1 + SMALL_NONCE_BYTES);
  try {
    return lib().crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      sealed.subarray(1 + SMALL_NONCE_BYTES),
      aad,
      nonce,
      key,
    );
  } catch {
    throw authenticationFailed("small object failed authentication");
  }
}
