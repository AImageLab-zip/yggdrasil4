import { openBoundObject, type SessionSender, sealBoundObject } from "./bound.ts";
import { ascii, concat, hkdf, requireLength } from "./bytes.ts";
import { KEY_BYTES } from "./keys.ts";
import { uuidToBytes } from "./uuid.ts";

// Messages of an interactive session (specs/ygg1 §4.4, YGG1 1.5; WP-86): a processor job kept
// open while a member works, whose messages both ways are context-bound small objects under a key
// derived from the job's parameters' key.

const SESSION_KEY_LABEL = ascii("YGG1 session-key");

/**
 * The session key of job `jobId`: HKDF-SHA256 of the key of the job's parameters (the
 * `bound-job-parameters` object its statement names), with an empty salt and the info
 * `"YGG1 session-key" ‖ jobId`. Only the members (who derive the parameters' key from the epoch
 * secret) and the processor (to which it is granted) hold it.
 */
export async function sessionKey(
  parametersKey: Uint8Array,
  jobId: string,
): Promise<Uint8Array<ArrayBuffer>> {
  requireLength(parametersKey, KEY_BYTES, "parameters key");
  return hkdf(parametersKey, new Uint8Array(), concat(SESSION_KEY_LABEL, uuidToBytes(jobId)));
}

/** Where a session message belongs: its job, who sent it and its place in the sender's order. */
export interface SessionMessageRef {
  readonly projectId: string;
  readonly jobId: string;
  readonly sender: SessionSender;
  /** 0 for the sender's first message, then one more for each. */
  readonly seq: number;
}

const refOf = ({ projectId, jobId, sender, seq }: SessionMessageRef) => ({
  context: { type: "session-message", projectId, jobId, sender, seq } as const,
  objectId: jobId,
  revision: 0,
});

/** Seals message number `seq` of `sender` in the session of `jobId` (a `session-message`). */
export function sealSessionMessage(
  key: Uint8Array,
  plaintext: Uint8Array,
  ref: SessionMessageRef,
): Uint8Array {
  return sealBoundObject(key, plaintext, refOf(ref));
}

/**
 * Opens message number `seq` of `sender`: a message the server dropped, repeated, reordered,
 * moved to another job or reflected to its sender fails authentication.
 */
export function openSessionMessage(
  key: Uint8Array,
  sealed: Uint8Array,
  ref: SessionMessageRef,
): Uint8Array {
  return openBoundObject(key, sealed, refOf(ref));
}
