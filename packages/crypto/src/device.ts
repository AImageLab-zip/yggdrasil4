import { concat, requireLength, u8 } from "./bytes.ts";
import { authenticationFailed, invalidArgument, malformed } from "./errors.ts";
import { aadFor, type SmallObjectContext } from "./small.ts";
import { lib } from "./sodium.ts";

// Sealing under a device key (specs/ygg1 §10.3, §11.2): AES-256-GCM with a non-extractable
// WebCrypto key, `u8(1) ‖ iv ‖ ciphertext ‖ tag`, and the small-object AAD of §4.

const VERSION = 1;
const IV_BYTES = 12;
/** Bytes a device-key seal adds to its plaintext: version, IV and tag. */
export const DEVICE_SEAL_OVERHEAD = 1 + IV_BYTES + 16;

export function checkDeviceKey(key: CryptoKey): void {
  const algorithm = key?.algorithm as Partial<AesKeyAlgorithm> | undefined;
  if (algorithm?.name !== "AES-GCM" || algorithm.length !== 256 || key.extractable) {
    throw invalidArgument("device keys are non-extractable AES-GCM-256 keys");
  }
}

/** Seals `plaintext` under a device key. `iv` is for test vectors only. */
export async function sealUnderDeviceKey(
  key: CryptoKey,
  plaintext: Uint8Array,
  context: SmallObjectContext,
  iv?: Uint8Array,
): Promise<Uint8Array> {
  checkDeviceKey(key);
  const nonce = iv ?? lib().randombytes_buf(IV_BYTES);
  requireLength(nonce, IV_BYTES, "IV");
  const params = { name: "AES-GCM", iv: nonce.slice(), additionalData: aadFor(context) };
  const sealed = await crypto.subtle.encrypt(params, key, plaintext.slice());
  return concat(u8(VERSION), nonce, new Uint8Array(sealed));
}

/** Opens what `sealUnderDeviceKey` sealed with the same key and context. */
export async function openUnderDeviceKey(
  key: CryptoKey,
  sealed: Uint8Array,
  context: SmallObjectContext,
): Promise<Uint8Array<ArrayBuffer>> {
  checkDeviceKey(key);
  if (sealed.length < DEVICE_SEAL_OVERHEAD || sealed[0] !== VERSION) {
    throw malformed("bad device-key seal");
  }
  const params = {
    name: "AES-GCM",
    iv: sealed.slice(1, 1 + IV_BYTES),
    additionalData: aadFor(context),
  };
  try {
    return new Uint8Array(await crypto.subtle.decrypt(params, key, sealed.slice(1 + IV_BYTES)));
  } catch {
    throw authenticationFailed("device-key seal failed authentication");
  }
}
