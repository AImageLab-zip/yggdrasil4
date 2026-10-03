import { ascii, concat, requireLength } from "./bytes.ts";
import { lib } from "./sodium.ts";
import { uuidToBytes } from "./uuid.ts";

export const KEY_BYTES = 32;

/** Key modes of specs/ygg1 §2, with their header codes. */
export type KeyMode = "derived" | "sealed";

const OBJECT_KEY_LABEL = ascii("YGG1 object-key");

/** Object key in mode `derived`: keyed BLAKE2b of the object ID under the epoch secret (§2.1). */
export function deriveObjectKey(epochSecret: Uint8Array, objectId: string): Uint8Array {
  requireLength(epochSecret, KEY_BYTES, "epoch secret");
  const message = concat(OBJECT_KEY_LABEL, uuidToBytes(objectId));
  return lib().crypto_generichash(KEY_BYTES, message, epochSecret);
}

/** A random 32-byte object key, for key mode `sealed`. */
export function randomObjectKey(): Uint8Array {
  return lib().randombytes_buf(KEY_BYTES);
}
