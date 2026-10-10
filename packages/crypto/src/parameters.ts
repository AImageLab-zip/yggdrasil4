import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ascii, concat, requireLength } from "./bytes.ts";
import { KEY_BYTES } from "./keys.ts";

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// The parameters hash of a processor job (specs/ygg1 §4.2, YGG1 1.1; review finding L20).

const DOMAIN = ascii("YGG1 parameters-hash");

/**
 * `parametersHash` of a job's parameters: HMAC-SHA256 under the parameters' object key (of a
 * `bound-job-parameters` object since YGG1 1.2, `job-parameters` before) of the domain and the
 * exact plaintext, as lowercase hex. A plain SHA-256 would let the operator,
 * who stores the hash in plaintext, try every likely parameter set.
 */
export function parametersHash(key: Uint8Array, plaintext: Uint8Array): string {
  requireLength(key, KEY_BYTES, "key");
  return hex(hmac(sha256, key, concat(DOMAIN, plaintext)));
}

/** `parametersHash` of a job without parameters: the SHA-256 of the empty string. */
export const NO_PARAMETERS_HASH = hex(sha256(new Uint8Array()));
