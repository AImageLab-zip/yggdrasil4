import { invalidArgument, malformed } from "./errors.ts";

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A new UUIDv7 (RFC 9562 §5.7) in canonical lowercase form. */
export function uuidv7(now: number = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let ms = now;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
  return format(bytes);
}

function format(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isUuidv7(id: string): boolean {
  return UUIDV7.test(id);
}

/** The 16 bytes of a canonical lowercase UUIDv7; anything else is `invalid-argument`. */
export function uuidToBytes(id: string): Uint8Array<ArrayBuffer> {
  if (typeof id !== "string" || !UUIDV7.test(id)) {
    throw invalidArgument("object IDs must be canonical lowercase UUIDv7");
  }
  const hex = id.replaceAll("-", "");
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  }
  return out;
}

/** The canonical string of 16 ID bytes; anything but a UUIDv7 is `malformed`. */
export function bytesToUuid(bytes: Uint8Array): string {
  if (bytes.length !== 16) throw malformed("IDs are 16 bytes");
  const id = format(bytes);
  if (!UUIDV7.test(id)) throw malformed("not a UUIDv7");
  return id;
}
