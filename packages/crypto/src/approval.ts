import { ascii, concat, readU32be, requireLength, sha256, u8 } from "./bytes.ts";
import { authenticationFailed } from "./errors.ts";
import { openKey, PUBLIC_KEY_BYTES, type SealContext, sealKeyWithEphemeral } from "./hpke.ts";
import { KEY_BYTES } from "./keys.ts";
import { uuidToBytes } from "./uuid.ts";

// Device approval (specs/ygg1 §11.6, version 1.4): a trusted device hands the bundle key to a new
// device of the same account through the server, which sees ciphertext only. The new device
// commits to its ephemeral X25519 key before the trusted device sends its nonce, and reveals the
// key after; both show a 6-digit code over the key and the nonce, which the person compares.

const LABEL = ascii("YGG1-APPROVE");
const COMMIT = 1;
const CODE = 2;
/** Bytes of the trusted device's nonce. */
export const APPROVAL_NONCE_BYTES = 32;
export const APPROVAL_PURPOSE = "device-approval";
const APPROVAL_EPOCH = 1;

function sealContext(requestId: string): SealContext {
  return { purpose: APPROVAL_PURPOSE, subjectId: requestId, epoch: APPROVAL_EPOCH };
}

/** The new device's commitment to its ephemeral public key, sent with its request. */
export function approvalCommitment(
  userId: string,
  requestId: string,
  publicKey: Uint8Array,
): Promise<Uint8Array> {
  requireLength(publicKey, PUBLIC_KEY_BYTES, "public key");
  return sha256(concat(LABEL, u8(COMMIT), uuidToBytes(userId), uuidToBytes(requestId), publicKey));
}

/** Checks a revealed public key against the commitment received before the nonce was sent. */
export async function checkApprovalCommitment(
  userId: string,
  requestId: string,
  publicKey: Uint8Array,
  commitment: Uint8Array,
): Promise<void> {
  requireLength(commitment, 32, "commitment");
  const expected = await approvalCommitment(userId, requestId, publicKey);
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= (expected[i] ?? 0) ^ (commitment[i] ?? 0);
  if (diff !== 0) throw authenticationFailed("the public key does not match its commitment");
}

/** The 6-digit verification code both devices show (leading zeros kept). */
export async function approvalCode(
  userId: string,
  requestId: string,
  publicKey: Uint8Array,
  nonce: Uint8Array,
): Promise<string> {
  requireLength(publicKey, PUBLIC_KEY_BYTES, "public key");
  requireLength(nonce, APPROVAL_NONCE_BYTES, "nonce");
  const digest = await sha256(
    concat(LABEL, u8(CODE), uuidToBytes(userId), uuidToBytes(requestId), publicKey, nonce),
  );
  return String(readU32be(digest, 0) % 1_000_000).padStart(6, "0");
}

/**
 * The trusted device seals the bundle key to the new device's ephemeral key. `ephemeralIkm` is
 * for test vectors only.
 */
export function sealApproval(
  publicKey: Uint8Array,
  bundleKey: Uint8Array,
  requestId: string,
  ephemeralIkm?: Uint8Array,
): Promise<Uint8Array> {
  requireLength(bundleKey, KEY_BYTES, "bundle key");
  return sealKeyWithEphemeral(publicKey, bundleKey, sealContext(requestId), ephemeralIkm);
}

/** The new device opens the bundle key with its ephemeral private key. */
export function openApproval(
  privateKey: Uint8Array,
  sealed: Uint8Array,
  requestId: string,
): Promise<Uint8Array> {
  return openKey(privateKey, sealed, sealContext(requestId));
}
