import { ascii, concat, isUint, readU16be, readU32be, sha256, u8, u16be, u32be } from "./bytes.ts";
import { authenticationFailed, invalidArgument, malformed } from "./errors.ts";
import { sign, verifySignature } from "./identity.ts";
import { KEY_BYTES } from "./keys.ts";
import { bytesToUuid, uuidToBytes } from "./uuid.ts";

// Signed records of the project log (specs/ygg1 §13).

export type ProcessorAccess = "per-job" | "full-project";

/** The type-specific fields of a record (§13.3). */
export type RecordBody =
  | { readonly type: "genesis"; readonly x25519: Uint8Array; readonly ed25519: Uint8Array }
  | {
      readonly type: "invitation";
      readonly invitationId: string;
      readonly email: string;
      readonly role: string;
    }
  | {
      readonly type: "member-key";
      readonly userId: string;
      /** `null` for a confirmed key change of a member. */
      readonly invitationId: string | null;
      readonly x25519: Uint8Array;
      readonly ed25519: Uint8Array;
    }
  | { readonly type: "role-change"; readonly userId: string; readonly role: string }
  | { readonly type: "removal"; readonly subjectId: string }
  | { readonly type: "epoch"; readonly epoch: number; readonly publicKey: Uint8Array }
  | { readonly type: "manifest"; readonly version: number; readonly sha256: Uint8Array }
  /** YGG1 1.14: publishes a version of the project's pipeline document. */
  | { readonly type: "pipeline"; readonly version: number; readonly sha256: Uint8Array }
  /** YGG1 1.10: the project is open (not end-to-end encrypted); the server's escrow key. */
  | { readonly type: "escrow"; readonly x25519: Uint8Array }
  /**
   * YGG1 1.11: in an open project, the server's Ed25519 key that may sign `escrow-admission`
   * records. An admin signs it.
   */
  | { readonly type: "escrow-signer"; readonly ed25519: Uint8Array }
  /**
   * YGG1 1.11: in an open project, the server admits an invitee: the record's signer is the
   * project ID and its signing key the log's escrow signer.
   */
  | {
      readonly type: "escrow-admission";
      readonly userId: string;
      readonly invitationId: string;
      readonly x25519: Uint8Array;
      readonly ed25519: Uint8Array;
    }
  | {
      readonly type: "processor";
      readonly processorId: string;
      readonly entryId: string;
      readonly descriptorSha256: Uint8Array;
      readonly x25519: Uint8Array;
      readonly ed25519: Uint8Array;
      readonly access: ProcessorAccess;
    };

export type RecordType = RecordBody["type"];

export interface RecordHeader {
  readonly projectId: string;
  readonly seq: number;
  /** Hash of the record at `seq - 1`; 32 zero bytes for `seq` 1. */
  readonly previous: Uint8Array;
  /** User ID of the signer; the project ID for an `escrow-admission` (YGG1 1.11). */
  readonly signer: string;
}

export type LogRecord = RecordHeader & RecordBody;

/** The exact record bytes and their Ed25519 signature, as the server stores them. */
export interface SignedRecordBytes {
  readonly record: Uint8Array;
  readonly signature: Uint8Array;
}

type Kind = "id" | "id?" | "key" | "hash" | "u32" | "role" | "local-id" | "email" | "access";

const FIELDS: { readonly [T in RecordType]: readonly (readonly [string, Kind])[] } = {
  genesis: [
    ["x25519", "key"],
    ["ed25519", "key"],
  ],
  invitation: [
    ["invitationId", "id"],
    ["email", "email"],
    ["role", "role"],
  ],
  "member-key": [
    ["userId", "id"],
    ["invitationId", "id?"],
    ["x25519", "key"],
    ["ed25519", "key"],
  ],
  "role-change": [
    ["userId", "id"],
    ["role", "role"],
  ],
  removal: [["subjectId", "id"]],
  epoch: [
    ["epoch", "u32"],
    ["publicKey", "key"],
  ],
  manifest: [
    ["version", "u32"],
    ["sha256", "hash"],
  ],
  pipeline: [
    ["version", "u32"],
    ["sha256", "hash"],
  ],
  escrow: [["x25519", "key"]],
  "escrow-signer": [["ed25519", "key"]],
  "escrow-admission": [
    ["userId", "id"],
    ["invitationId", "id"],
    ["x25519", "key"],
    ["ed25519", "key"],
  ],
  processor: [
    ["processorId", "id"],
    ["entryId", "local-id"],
    ["descriptorSha256", "hash"],
    ["x25519", "key"],
    ["ed25519", "key"],
    ["access", "access"],
  ],
};

const MAGIC = ascii("YGG1-REC");
const VERSION = 1;
const HASH_BYTES = 32;
const ROLE = /^[a-z0-9-]{1,32}$/;
const LOCAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ACCESS = new Set(["per-job", "full-project"]);
const MAX_EMAIL_BYTES = 254;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function isRecordType(type: unknown): type is RecordType {
  return typeof type === "string" && Object.hasOwn(FIELDS, type);
}

function encodeValue(kind: Kind, value: unknown, name: string): Uint8Array {
  const bad = () => invalidArgument(`bad record field ${name}`);
  switch (kind) {
    case "id":
      return uuidToBytes(value as string);
    case "id?":
      return value === null ? new Uint8Array() : uuidToBytes(value as string);
    case "key":
    case "hash": {
      const length = kind === "key" ? KEY_BYTES : HASH_BYTES;
      if (!(value instanceof Uint8Array) || value.length !== length) throw bad();
      return value;
    }
    case "u32":
      if (typeof value !== "number" || !isUint(value, 0xffff_ffff) || value < 1) throw bad();
      return u32be(value);
    case "role":
    case "local-id":
    case "access": {
      const ok =
        typeof value === "string" &&
        (kind === "role"
          ? ROLE.test(value)
          : kind === "local-id"
            ? LOCAL_ID.test(value)
            : ACCESS.has(value));
      if (!ok) throw bad();
      return ascii(value);
    }
    case "email": {
      if (typeof value !== "string" || !value.isWellFormed()) throw bad();
      const bytes = ascii(value);
      if (bytes.length < 1 || bytes.length > MAX_EMAIL_BYTES) throw bad();
      return bytes;
    }
  }
}

function decodeValue(kind: Kind, bytes: Uint8Array, name: string): unknown {
  const bad = () => malformed(`bad record field ${name}`);
  switch (kind) {
    case "id":
      return bytesToUuid(bytes);
    case "id?":
      return bytes.length === 0 ? null : bytesToUuid(bytes);
    case "key":
    case "hash":
      if (bytes.length !== (kind === "key" ? KEY_BYTES : HASH_BYTES)) throw bad();
      return bytes.slice();
    case "u32": {
      if (bytes.length !== 4) throw bad();
      const value = readU32be(bytes, 0);
      if (value < 1) throw bad();
      return value;
    }
    case "role":
    case "local-id":
    case "access":
    case "email": {
      if (kind === "email" && (bytes.length < 1 || bytes.length > MAX_EMAIL_BYTES)) throw bad();
      let text: string;
      try {
        text = utf8.decode(bytes);
      } catch {
        throw bad();
      }
      const ok =
        kind === "email" ||
        (kind === "role"
          ? ROLE.test(text)
          : kind === "local-id"
            ? LOCAL_ID.test(text)
            : ACCESS.has(text));
      if (!ok) throw bad();
      return text;
    }
  }
}

/** The canonical bytes of a record (§13.1). */
export function encodeRecord(record: LogRecord): Uint8Array {
  const { type, projectId, seq, previous, signer } = record;
  if (!isRecordType(type)) throw invalidArgument("unknown record type");
  if (!isUint(seq, 0xffff_ffff) || seq < 1) throw invalidArgument("seq out of range");
  if (!(previous instanceof Uint8Array) || previous.length !== HASH_BYTES) {
    throw invalidArgument("previous must be 32 bytes");
  }
  const fields = FIELDS[type].map(([name, kind]) => {
    const value = encodeValue(kind, (record as unknown as Record<string, unknown>)[name], name);
    return concat(u16be(value.length), value);
  });
  return concat(
    MAGIC,
    u8(VERSION),
    u8(type.length),
    ascii(type),
    uuidToBytes(projectId),
    u32be(seq),
    previous,
    uuidToBytes(signer),
    ...fields,
  );
}

/** Parses record bytes; anything but a canonical record is `malformed`. Does not verify. */
export function decodeRecord(bytes: Uint8Array): LogRecord {
  let offset = 0;
  const take = (length: number): Uint8Array => {
    if (offset + length > bytes.length) throw malformed("record too short");
    offset += length;
    return bytes.subarray(offset - length, offset);
  };
  if (!(bytes instanceof Uint8Array)) throw malformed("record must be bytes");
  const magic = take(MAGIC.length);
  if (!magic.every((b, i) => b === MAGIC[i])) throw malformed("bad record magic");
  if (take(1)[0] !== VERSION) throw malformed("unsupported record version");
  const typeBytes = take(take(1)[0] ?? 0);
  const type = String.fromCharCode(...typeBytes);
  if (!isRecordType(type)) throw malformed("unknown record type");
  const projectId = bytesToUuid(take(16));
  const seq = readU32be(take(4), 0);
  if (seq < 1) throw malformed("seq out of range");
  const previous = take(HASH_BYTES).slice();
  const signer = bytesToUuid(take(16));
  const record: Record<string, unknown> = { type, projectId, seq, previous, signer };
  for (const [name, kind] of FIELDS[type]) {
    const length = readU16be(take(2), 0);
    record[name] = decodeValue(kind, take(length), name);
  }
  if (offset !== bytes.length) throw malformed("trailing bytes after the record");
  return record as unknown as LogRecord;
}

/** The record hash `H(record)` that links the next record (§13.2). */
export function recordHash(record: Uint8Array): Promise<Uint8Array> {
  return sha256(record);
}

/** Encodes and signs a record with the signer's Ed25519 seed. */
export function signRecord(signingKey: Uint8Array, record: LogRecord): SignedRecordBytes {
  const bytes = encodeRecord(record);
  return { record: bytes, signature: sign(signingKey, bytes) };
}

/** Decodes a record and verifies its signature against the signer's Ed25519 public key. */
export function verifyRecord(
  record: Uint8Array,
  signature: Uint8Array,
  signerPublicKey: Uint8Array,
): LogRecord {
  const decoded = decodeRecord(record);
  if (!verifySignature(signerPublicKey, record, signature)) {
    throw authenticationFailed("bad record signature");
  }
  return decoded;
}
