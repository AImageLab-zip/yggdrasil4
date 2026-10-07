/**
 * Processor key operations of the crypto worker (spec §8, §10; specs/ygg1 §6.1): the grants a
 * triggering client makes for a job, its sealed parameters, and the job log lines a processor
 * sealed to the epoch key. Keys always come from the verified log, never from the page, so a
 * server cannot slip another processor's key under a grant. Grants are bound to the log's root
 * (`bound-object-key-grant`, YGG1 1.1): a processor shown a forged log cannot open them.
 *
 * Job log lines and failure details are version 2 small objects bound to their job, signed by
 * the job's processor (§6.2, WP-49): a line the server sealed to the epoch key itself, or one of
 * another job, does not open.
 */
import {
  openBoundObject,
  randomObjectKey,
  sealKey,
  sealSmallObject,
  uuidv7,
  Ygg1Error,
} from "@yggdrasil/crypto";
import { type JobLogEntry, validate } from "@yggdrasil/specs";
import type { ObjectKeyOf, ObjectKeyRef, VerifyOutput } from "./data.ts";

const LOG_ENTRY = "urn:ygg:schema:processor:api:job-log-entry:1";

/** An object key sealed to a processor (`KeyGrant` of the job-create request). */
export interface Grant {
  readonly object: string;
  readonly epoch: number;
  readonly key: Uint8Array;
}

/** A job's parameters for its processor (`GrantedPayload`). */
export interface GrantedParameters {
  readonly id: string;
  readonly epoch: number;
  readonly key: Uint8Array;
  readonly ciphertext: Uint8Array;
}

/** A sealed `job-log` small object: a log line, or a failure's details. */
export interface SealedLogEntry {
  /** The object ID bound into the encryption. */
  readonly id: string;
  readonly epoch: number;
  readonly sealedKey: Uint8Array;
  readonly ciphertext: Uint8Array;
  /** The processor's output signature (§6.2); absent on lines written before YGG1 1.1. */
  readonly signature?: Uint8Array | null;
}

/** The job whose log is read, and the processor that runs it (its registration ID). */
export interface LogJob {
  readonly id: string;
  readonly processor: string;
}

export type OpenedLogEntry =
  | { readonly id: string; readonly entry: JobLogEntry }
  | { readonly id: string; readonly error: string };

/** Each object's key sealed to `x25519` for the epoch of the object's key, bound to `root` (§6.1). */
export async function grantKeys(
  x25519: Uint8Array,
  root: Uint8Array,
  objects: readonly ObjectKeyRef[],
  keyOf: ObjectKeyOf,
): Promise<Grant[]> {
  const grants: Grant[] = [];
  for (const ref of objects) {
    const key = await keyOf(ref);
    try {
      const sealed = await sealKey(x25519, key, {
        purpose: "bound-object-key-grant",
        subjectId: ref.id,
        epoch: ref.epoch,
        root,
      });
      grants.push({ object: ref.id, epoch: ref.epoch, key: sealed });
    } finally {
      key.fill(0);
    }
  }
  return grants;
}

/** `plaintext` (the parameters' JSON) under a fresh key granted to `x25519` for `epoch`. */
export async function sealParameters(
  x25519: Uint8Array,
  root: Uint8Array,
  epoch: number,
  plaintext: Uint8Array,
): Promise<GrantedParameters> {
  const id = uuidv7();
  const key = randomObjectKey();
  try {
    return {
      id,
      epoch,
      key: await sealKey(x25519, key, {
        purpose: "bound-object-key-grant",
        subjectId: id,
        epoch,
        root,
      }),
      ciphertext: sealSmallObject(key, plaintext, { type: "job-parameters", objectId: id }),
    };
  } finally {
    key.fill(0);
  }
}

/**
 * Opens and validates job log entries of `job` in project `projectId`: each signed by the job's
 * processor and bound to the job. One that fails comes back with its error code.
 */
export async function openLogEntries(
  projectId: string,
  job: LogJob,
  items: readonly SealedLogEntry[],
  keyOf: ObjectKeyOf,
  verify: VerifyOutput,
): Promise<OpenedLogEntry[]> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const opened: OpenedLogEntry[] = [];
  for (const { id, epoch, sealedKey, ciphertext, signature } of items) {
    let key: Uint8Array | undefined;
    try {
      verify(
        { type: "job-log", objectId: id, epoch, sealedKey, content: ciphertext },
        signature,
        (processorId) => processorId === job.processor,
      );
      key = await keyOf({ id, epoch, keyMode: "sealed", sealedKey });
      const context = { type: "job-log" as const, projectId, jobId: job.id };
      const plaintext = openBoundObject(key, ciphertext, { context, objectId: id });
      let document: unknown;
      try {
        document = JSON.parse(decoder.decode(plaintext));
      } catch {
        opened.push({ id, error: "invalid-entry" });
        continue;
      }
      const result = validate(LOG_ENTRY, document);
      opened.push(result.ok ? { id, entry: result.value } : { id, error: "invalid-entry" });
    } catch (error) {
      if (error instanceof Ygg1Error) opened.push({ id, error: error.code });
      else if (error instanceof Error && "code" in error && typeof error.code === "string") {
        opened.push({ id, error: error.code });
      } else throw error;
    } finally {
      key?.fill(0);
    }
  }
  return opened;
}
