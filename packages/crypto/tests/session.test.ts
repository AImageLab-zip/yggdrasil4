import { readFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { beforeAll, describe, expect, test } from "vitest";
import { fromHex, seeded, toHex } from "../scripts/vector-util.ts";
import { sealBoundObjectWithNonce } from "../src/bound.ts";
import {
  boundAad,
  deriveObjectKey,
  encodeBoundContext,
  openSessionMessage,
  ready,
  type SessionSender,
  sealSessionMessage,
  sessionKey,
  uuidv7,
  Ygg1Error,
} from "../src/index.ts";

// YGG1 1.5 session messages (specs/ygg1 §4.4, §9.2).

interface Positive {
  name: string;
  sender: SessionSender;
  seq: number;
  contextBytes: string;
  aad: string;
  nonce: string;
  plaintext: string;
  sealed: string;
}
interface Negative {
  name: string;
  base: string;
  sender?: SessionSender;
  seq?: number;
  jobId?: string;
  key?: "parameters";
  error: string;
}
const vectors = JSON.parse(
  readFileSync(
    new URL("../../../specs/ygg1/vectors/session-messages.json", import.meta.url),
    "utf8",
  ),
) as {
  projectId: string;
  jobId: string;
  parametersId: string;
  epochSecretLabel: string;
  parametersKeySha256: string;
  sessionKeySha256: string;
  positive: Positive[];
  negative: Negative[];
  invalid: { name: string; sender: string; seq: number }[];
};

let parametersKey: Uint8Array;
let sessionKeyBytes: Uint8Array;

beforeAll(async () => {
  await ready();
  parametersKey = deriveObjectKey(seeded(vectors.epochSecretLabel, 32), vectors.parametersId);
  sessionKeyBytes = await sessionKey(parametersKey, vectors.jobId);
});

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof Ygg1Error) return error.code;
    throw error;
  }
  return "no error";
}

describe("session messages", () => {
  test("the session key derives from the parameters' key and the job", async () => {
    expect(toHex(sha256(parametersKey))).toBe(vectors.parametersKeySha256);
    expect(toHex(sha256(sessionKeyBytes))).toBe(vectors.sessionKeySha256);
    const other = await sessionKey(parametersKey, uuidv7());
    expect(toHex(sha256(other))).not.toBe(vectors.sessionKeySha256);
  });

  test.each(vectors.positive)("$name", (v) => {
    const { projectId, jobId } = vectors;
    const context = {
      type: "session-message" as const,
      projectId,
      jobId,
      sender: v.sender,
      seq: v.seq,
    };
    const ref = { context, objectId: jobId, revision: 0 } as const;
    expect(toHex(encodeBoundContext(context))).toBe(v.contextBytes);
    expect(toHex(boundAad(ref))).toBe(v.aad);
    const key = sessionKeyBytes;
    expect(toHex(sealBoundObjectWithNonce(key, fromHex(v.plaintext), ref, fromHex(v.nonce)))).toBe(
      v.sealed,
    );
    const opened = openSessionMessage(key, fromHex(v.sealed), {
      projectId,
      jobId,
      sender: v.sender,
      seq: v.seq,
    });
    expect(toHex(opened)).toBe(v.plaintext);
  });

  test.each(vectors.negative)("$name", (n) => {
    const base = vectors.positive.find((v) => v.name === n.base);
    if (!base) throw new Error(`no base ${n.base}`);
    const key = n.key === "parameters" ? parametersKey : sessionKeyBytes;
    const code = codeOf(() =>
      openSessionMessage(key, fromHex(base.sealed), {
        projectId: vectors.projectId,
        jobId: n.jobId ?? vectors.jobId,
        sender: n.sender ?? base.sender,
        seq: n.seq ?? base.seq,
      }),
    );
    expect(code).toBe(n.error);
  });

  test.each(vectors.invalid)("an encoder refuses $name", (n) => {
    const code = codeOf(() =>
      sealSessionMessage(sessionKeyBytes, new Uint8Array(1), {
        projectId: vectors.projectId,
        jobId: vectors.jobId,
        sender: n.sender as SessionSender,
        seq: n.seq,
      }),
    );
    expect(code).toBe("invalid-argument");
  });

  test("a sealed message round-trips", async () => {
    const key = await sessionKey(new Uint8Array(32).fill(7), vectors.jobId);
    const ref = {
      projectId: vectors.projectId,
      jobId: vectors.jobId,
      sender: "processor",
      seq: 3,
    } as const;
    const sealed = sealSessionMessage(key, new TextEncoder().encode("mask"), ref);
    expect(new TextDecoder().decode(openSessionMessage(key, sealed, ref))).toBe("mask");
  });
});
