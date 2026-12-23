import { malformed } from "./errors.ts";
import { openKey } from "./hpke.ts";
import { IDENTITY_SECRET_BYTES, type Identity, identityFromSecret } from "./identity.ts";
import { KEY_BYTES } from "./keys.ts";

// The identity a server holds for a member of a server-encrypted project (specs/ygg1 §10.7).

/** The two halves as the server hands them out, each HPKE-sealed to a key made for the answer. */
export interface SealedMemberIdentity {
  /** The project's epoch when it answered, which both seals bind. */
  readonly epoch: number;
  /** The X25519 private key, purpose `member-encryption-key`. */
  readonly x25519: Uint8Array;
  /** The Ed25519 seed, purpose `member-signing-key`. */
  readonly ed25519: Uint8Array;
}

/** Opens a member's identity in project `projectId` with the private key it was asked for with. */
export async function openMemberIdentity(
  recipientPrivateKey: Uint8Array,
  projectId: string,
  sealed: SealedMemberIdentity,
): Promise<Identity> {
  const context = { subjectId: projectId, epoch: sealed.epoch };
  const secret = new Uint8Array(IDENTITY_SECRET_BYTES);
  try {
    for (const [half, purpose, offset] of [
      [sealed.x25519, "member-encryption-key", 0],
      [sealed.ed25519, "member-signing-key", KEY_BYTES],
    ] as const) {
      const key = await openKey(recipientPrivateKey, half, { ...context, purpose });
      if (key.length !== KEY_BYTES) throw malformed("a member's key must be 32 bytes");
      secret.set(key, offset);
      key.fill(0);
    }
    return identityFromSecret(secret);
  } finally {
    secret.fill(0);
  }
}
