import { ascii, concat, equalBytes, hkdf, requireLength, sha256 } from "./bytes.ts";
import { invalidArgument, malformed } from "./errors.ts";
import { KEY_BYTES } from "./keys.ts";
import { lib } from "./sodium.ts";
import { uuidToBytes } from "./uuid.ts";

// Identity keys (specs/ygg1 §10) and safety codes (§15).

export const IDENTITY_SECRET_BYTES = 2 * KEY_BYTES;
export const SIGNATURE_BYTES = 64;

export interface KeyPair {
  readonly publicKey: Uint8Array;
  /** For Ed25519, the 32-byte seed. */
  readonly privateKey: Uint8Array;
}

/** The public half of an identity. */
export interface IdentityPublicKeys {
  readonly x25519: Uint8Array;
  readonly ed25519: Uint8Array;
}

export interface Identity {
  /** Receives HPKE wraps. */
  readonly x25519: KeyPair;
  /** Signs log records. */
  readonly ed25519: KeyPair;
}

/** A new identity from the CSPRNG. */
export function generateIdentity(): Identity {
  return identityFromSecret(lib().randombytes_buf(IDENTITY_SECRET_BYTES));
}

/** The identity of a 64-byte identity secret: X25519 private key ‖ Ed25519 seed. */
export function identityFromSecret(secret: Uint8Array): Identity {
  if (secret.length !== IDENTITY_SECRET_BYTES) throw malformed("identity secret must be 64 bytes");
  const x25519 = secret.slice(0, KEY_BYTES);
  const seed = secret.slice(KEY_BYTES);
  return {
    x25519: { publicKey: lib().crypto_scalarmult_base(x25519), privateKey: x25519 },
    ed25519: { publicKey: lib().crypto_sign_seed_keypair(seed).publicKey, privateKey: seed },
  };
}

export function identitySecret(identity: Identity): Uint8Array {
  requireLength(identity.x25519.privateKey, KEY_BYTES, "X25519 private key");
  requireLength(identity.ed25519.privateKey, KEY_BYTES, "Ed25519 seed");
  return concat(identity.x25519.privateKey, identity.ed25519.privateKey);
}

export function publicKeysOf(identity: Identity): IdentityPublicKeys {
  return { x25519: identity.x25519.publicKey, ed25519: identity.ed25519.publicKey };
}

export function samePublicKeys(a: IdentityPublicKeys, b: IdentityPublicKeys): boolean {
  return equalBytes(a.x25519, b.x25519) && equalBytes(a.ed25519, b.ed25519);
}

const TRUST_STORE_LABEL = ascii("YGG1 trust-store");
const DRAFT_STORE_LABEL = ascii("YGG1 draft-store");

/** HKDF of the identity secret for one of a client's local stores (§10.1, §10.2). */
async function localStoreKey(
  identity: Identity,
  label: Uint8Array,
  userId: string,
): Promise<Uint8Array> {
  const secret = identitySecret(identity);
  try {
    return await hkdf(secret, new Uint8Array(), concat(label, uuidToBytes(userId)));
  } finally {
    secret.fill(0);
  }
}

/** The key of a client's local trust state (§10.1), for `trust-store` small objects. */
export function trustStoreKey(identity: Identity, userId: string): Promise<Uint8Array> {
  return localStoreKey(identity, TRUST_STORE_LABEL, userId);
}

/** The key of a client's local drafts (§10.2), for `draft-store` small objects. */
export function draftStoreKey(identity: Identity, userId: string): Promise<Uint8Array> {
  return localStoreKey(identity, DRAFT_STORE_LABEL, userId);
}

/** Ed25519 signature with a 32-byte seed. */
export function sign(seed: Uint8Array, message: Uint8Array): Uint8Array {
  requireLength(seed, KEY_BYTES, "Ed25519 seed");
  return lib().crypto_sign_detached(message, lib().crypto_sign_seed_keypair(seed).privateKey);
}

export function verifySignature(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  if (signature.length !== SIGNATURE_BYTES || publicKey.length !== KEY_BYTES) return false;
  try {
    return lib().crypto_sign_verify_detached(signature, message, publicKey);
  } catch {
    return false;
  }
}

const SAFETY_LABEL = ascii("YGG1 safety-code");
const PROJECT_SAFETY_LABEL = ascii("YGG1 project-safety-code");

function encodePublic(keys: IdentityPublicKeys): Uint8Array {
  requireLength(keys.x25519, KEY_BYTES, "X25519 public key");
  requireLength(keys.ed25519, KEY_BYTES, "Ed25519 public key");
  return concat(keys.x25519, keys.ed25519);
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function digits(digest: Uint8Array): string {
  const groups: string[] = [];
  for (let i = 0; i < 6; i++) {
    let value = 0;
    for (const byte of digest.subarray(5 * i, 5 * i + 5)) value = value * 256 + byte;
    groups.push(String(value % 100_000).padStart(5, "0"));
  }
  return groups.join(" ");
}

function orderedPair(a: IdentityPublicKeys, b: IdentityPublicKeys): Uint8Array {
  const [first, second] = [encodePublic(a), encodePublic(b)].sort(compareBytes);
  if (!first || !second) throw invalidArgument("two identities are needed");
  return concat(first, second);
}

/**
 * The 30-digit safety code of two public identities (§15); symmetric in its arguments. It says
 * nothing about a project's history: within a project, use `projectSafetyCode`.
 */
export async function safetyCode(a: IdentityPublicKeys, b: IdentityPublicKeys): Promise<string> {
  return digits(await sha256(concat(SAFETY_LABEL, orderedPair(a, b))));
}

/**
 * The project safety code of two members (§15.1, YGG1 1.2): the identities and the project's log
 * root (§14.1) as each side's client replayed it, so a forged history of the project that lists
 * the real members' real keys gives another code. Symmetric in the identities.
 */
export async function projectSafetyCode(
  root: Uint8Array,
  a: IdentityPublicKeys,
  b: IdentityPublicKeys,
): Promise<string> {
  requireLength(root, 32, "log root");
  return digits(await sha256(concat(PROJECT_SAFETY_LABEL, root, orderedPair(a, b))));
}
