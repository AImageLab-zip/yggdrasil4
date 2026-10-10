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
  NO_PARAMETERS_HASH,
  openBoundObject,
  openSmallObject,
  parametersHash,
  sealBoundObject,
  sealKey,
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
  /**
   * The SHA-256 of the job's (or export's) statement (YGG1 1.3 §6.3), which its processor's
   * version 2 signatures bind; null for one created before 1.3.
   */
  readonly statementHash?: Uint8Array | null;
}

export type OpenedLogEntry =
  | { readonly id: string; readonly entry: JobLogEntry }
  | { readonly id: string; readonly error: string };

/**
 * Each object's key sealed to `x25519` for the epoch of the object's key, bound to `root` (§6.1):
 * for a job (`bound-object-key-grant`), or, with `exportId`, for that export only
 * (`export-key-grant`, YGG1 1.2; review finding G2-H2).
 */
export async function grantKeys(
  x25519: Uint8Array,
  root: Uint8Array,
  objects: readonly ObjectKeyRef[],
  keyOf: ObjectKeyOf,
  exportId?: string,
): Promise<Grant[]> {
  const grants: Grant[] = [];
  for (const ref of objects) {
    const key = await keyOf(ref);
    try {
      const sealed = await sealKey(
        x25519,
        key,
        exportId === undefined
          ? { purpose: "bound-object-key-grant", subjectId: ref.id, epoch: ref.epoch, root }
          : { purpose: "export-key-grant", subjectId: ref.id, epoch: ref.epoch, root, exportId },
      );
      grants.push({ object: ref.id, epoch: ref.epoch, key: sealed });
    } finally {
      key.fill(0);
    }
  }
  return grants;
}

/** What a job's or an export's parameters are bound to (YGG1 1.2 §4.2, §4.3). */
export type ParametersOf =
  | { readonly projectId: string; readonly jobId: string }
  | { readonly projectId: string; readonly exportId: string; readonly destination: string };

/**
 * `plaintext` (the parameters' JSON) under its object key, derived from the epoch secret like
 * every member-written object (`keyOf`, YGG1 §4.2), and that key granted to `x25519` for `epoch`.
 * Every member can therefore open the parameters and check a result's `parametersHash`.
 *
 * The parameters are bound to what they are for (YGG1 1.2): a job's to its ID
 * (`bound-job-parameters`, G2-L3), an export's to its ID and destination
 * (`bound-export-parameters`, granted with `export-key-grant`, G2-H2). Both IDs are chosen by
 * the client before it seals.
 */
export async function sealParameters(
  x25519: Uint8Array,
  root: Uint8Array,
  epoch: number,
  of: ParametersOf,
  plaintext: Uint8Array,
  keyOf: ObjectKeyOf,
): Promise<GrantedParameters> {
  const id = uuidv7();
  const key = await keyOf({ id, epoch, keyMode: "derived" });
  try {
    const forExport = "exportId" in of;
    return {
      id,
      epoch,
      key: await sealKey(
        x25519,
        key,
        forExport
          ? { purpose: "export-key-grant", subjectId: id, epoch, root, exportId: of.exportId }
          : { purpose: "bound-object-key-grant", subjectId: id, epoch, root },
      ),
      ciphertext: sealBoundObject(key, plaintext, {
        context: forExport
          ? {
              type: "bound-export-parameters",
              projectId: of.projectId,
              exportId: of.exportId,
              destination: of.destination,
            }
          : { type: "bound-job-parameters", projectId: of.projectId, jobId: of.jobId },
        objectId: id,
      }),
    };
  } finally {
    key.fill(0);
  }
}

/** A job's stored parameters as a member reads them (`GrantedPayload` without its grant). */
export interface StoredParameters {
  readonly id: string;
  readonly epoch: number;
  readonly ciphertext: Uint8Array;
}

/** A job's parameters, opened, and the `parametersHash` its results must state. */
export interface OpenedParameters {
  /** The parameters' JSON text; empty for a job without parameters. */
  readonly text: string;
  readonly parametersHash: string;
  /**
   * Whether the parameters are bound to this job (`bound-job-parameters`, YGG1 1.2). False for
   * a `job-parameters` object of a job created before 1.2, which the server could have taken
   * from another job (review finding G2-L3); true for a job without parameters.
   */
  readonly bound: boolean;
}

/** The plaintext of a job's parameters: bound to `jobId`, else (before 1.2) a version 1 object. */
function openJobParameters(
  key: Uint8Array,
  projectId: string,
  jobId: string,
  parameters: StoredParameters,
): { plaintext: Uint8Array; bound: boolean } {
  try {
    const context = { type: "bound-job-parameters" as const, projectId, jobId };
    const plaintext = openBoundObject(key, parameters.ciphertext, {
      context,
      objectId: parameters.id,
    });
    return { plaintext, bound: true };
  } catch (error) {
    // Parameters of another job fail authentication; only a version 1 object is malformed here.
    if (!(error instanceof Ygg1Error) || error.code !== "malformed") throw error;
    const plaintext = openSmallObject(key, parameters.ciphertext, {
      type: "job-parameters",
      objectId: parameters.id,
    });
    return { plaintext, bound: false };
  }
}

/**
 * Opens job `jobId`'s parameters under their derived key and computes their `parametersHash`
 * (HMAC-SHA256 under that key, YGG1 §4.2; review finding L20). `null` is a job without
 * parameters. Since YGG1 1.2 they are bound to the job: another job's do not open
 * (`authentication-failed`); a version 1 `job-parameters` object (a job created before 1.2)
 * opens with `bound: false`. Parameters sealed under a random key (before WP-50) cannot be
 * opened by members: `authentication-failed`.
 */
export async function openParameters(
  projectId: string,
  jobId: string,
  parameters: StoredParameters | null,
  keyOf: ObjectKeyOf,
): Promise<OpenedParameters> {
  if (parameters === null) {
    return { text: "", parametersHash: NO_PARAMETERS_HASH, bound: true };
  }
  const key = await keyOf({ id: parameters.id, epoch: parameters.epoch, keyMode: "derived" });
  try {
    const { plaintext, bound } = openJobParameters(key, projectId, jobId, parameters);
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
      return { text, parametersHash: parametersHash(key, plaintext), bound };
    } finally {
      plaintext.fill(0);
    }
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
      const output = {
        type: "job-log" as const,
        objectId: id,
        epoch,
        sealedKey,
        content: ciphertext,
      };
      const ofJob = (processorId: string) => processorId === job.processor;
      try {
        // Version 2: bound to the job's statement (YGG1 1.3 §6.2).
        verify({ ...output, statementHash: job.statementHash ?? null }, signature, ofJob);
      } catch (error) {
        // The hash comes from the job, not the line's row: a version 1 signature is what a
        // processor writes before 1.3, and for the failure of a job it refused before its
        // statement verified. It binds no statement, which is all it then claims.
        if (!job.statementHash || !(error instanceof Ygg1Error)) throw error;
        if (error.code !== "authentication-failed") throw error;
        verify(output, signature, ofJob);
      }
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
