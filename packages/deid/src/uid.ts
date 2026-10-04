import { DeidError } from "./errors.ts";

/**
 * Imports the project's UID mapping secret (the `deid-uid` project secret, 32 random bytes) as an
 * HMAC-SHA256 key for {@link remapUid}.
 */
export async function importUidKey(secret: Uint8Array): Promise<CryptoKey> {
  if (secret.length < 32) throw new DeidError("uid-key", "The UID secret has fewer than 32 bytes");
  return crypto.subtle.importKey(
    "raw",
    new Uint8Array(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

/**
 * The new UID of `uid`: `2.25.` and the decimal value of the first 128 bits of
 * HMAC-SHA256(key, uid). The same key maps a UID to the same new UID on every upload. Padding
 * (trailing NULs and spaces) is not part of the UID; an empty UID stays empty.
 */
export async function remapUid(key: CryptoKey, uid: string): Promise<string> {
  const original = uid.replace(/^ +|[\0 ]+$/g, "");
  if (original === "") return "";
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(original)),
  );
  let value = 0n;
  for (const byte of mac.subarray(0, 16)) value = (value << 8n) | BigInt(byte);
  return `2.25.${value}`;
}
