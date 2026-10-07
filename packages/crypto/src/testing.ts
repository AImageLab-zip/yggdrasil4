import { SMALL_NONCE_BYTES, type SmallObjectContext, sealSmallObjectWithNonce } from "./small.ts";
import { lib } from "./sodium.ts";

// For tests only (`@yggdrasil/crypto/testing`): never imported by application code.

/**
 * A version 1 small object of any type, the context-bound ones included, as clients wrote them
 * before YGG1 1.1. Tests use it to check that readers refuse such objects; `sealSmallObject`
 * refuses the context-bound types.
 */
export function sealLegacySmallObject(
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
