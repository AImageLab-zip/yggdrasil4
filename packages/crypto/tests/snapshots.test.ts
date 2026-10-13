import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "vitest";
import { fromHex, toHex } from "../scripts/vector-util.ts";
import {
  decodeSnapshotStatement,
  encodeSnapshotStatement,
  entriesDigest,
  type LogState,
  ready,
  replayLog,
  type SnapshotEntry,
  type SnapshotStatement,
  signSnapshotStatement,
  verifySnapshotStatement,
  Ygg1Error,
} from "../src/index.ts";

// The signed snapshot statements of YGG1 1.6 (specs/ygg1 §6.4, vectors snapshot-statements.json),
// checked by both reference implementations.

function load<T>(name: string): T {
  return JSON.parse(
    readFileSync(new URL(`../../../specs/ygg1/vectors/${name}`, import.meta.url), "utf8"),
  ) as T;
}

interface HexDigest {
  count: number;
  sha256: string;
}
interface Fields {
  snapshotId: string;
  signer: string;
  manifestVersion: number;
  consensus: boolean;
  entries: HexDigest;
  notes: string;
}
interface Positive {
  name: string;
  seed: string;
  fields: Fields;
  statement: string;
  signature: string;
}
interface Negative {
  name: string;
  base: string;
  expected?: Partial<Fields>;
  root?: string;
  statement?: string;
  signature?: string;
  error: string;
}
const v = load<{
  root: string;
  notesCiphertext: string;
  entries: SnapshotEntry[];
  entriesDigest: HexDigest;
  positive: Positive[];
  negative: Negative[];
  invalid: {
    statement: { name: string; fields: Partial<Fields> }[];
    entries: { name: string; entries: SnapshotEntry[] }[];
  };
}>("snapshot-statements.json");
const log = load<{ projectId: string; entries: { record: string; signature: string }[] }>(
  "keys-log.json",
);

const statementOf = (f: Fields): SnapshotStatement => ({
  root: fromHex(v.root),
  snapshotId: f.snapshotId,
  signer: f.signer,
  manifestVersion: f.manifestVersion,
  consensus: f.consensus,
  entries: { count: f.entries.count, sha256: fromHex(f.entries.sha256) },
  notes: fromHex(f.notes),
});

function byName<T extends { name: string }>(list: T[], name: string): T {
  const found = list.find((x) => x.name === name);
  if (!found) throw new Error(`no vector ${name}`);
  return found;
}

async function errorCode(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof Ygg1Error) return error.code;
    throw error;
  }
  return "no error";
}

let state: LogState;
beforeAll(async () => {
  await ready();
  state = await replayLog(
    log.projectId,
    log.entries.map((e) => ({ record: fromHex(e.record), signature: fromHex(e.signature) })),
  );
});

describe("snapshot statements (§6.4)", () => {
  test("the entries digest is the listed entries', in any order", () => {
    for (const entries of [v.entries, [...v.entries].reverse()]) {
      const digest = entriesDigest(entries);
      expect({ count: digest.count, sha256: toHex(digest.sha256) }).toEqual(v.entriesDigest);
    }
  });

  test.each(v.positive)("$name encodes, signs and verifies", (p) => {
    const fields = statementOf(p.fields);
    expect(toHex(encodeSnapshotStatement(fields))).toBe(p.statement);
    const signed = signSnapshotStatement(fromHex(p.seed), fields);
    expect(toHex(signed.signature)).toBe(p.signature);
    expect(toHex(encodeSnapshotStatement(decodeSnapshotStatement(fromHex(p.statement))))).toBe(
      p.statement,
    );
    const { root: _, signer: __, ...expected } = fields;
    const verified = verifySnapshotStatement(
      state,
      { statement: fromHex(p.statement), signature: fromHex(p.signature) },
      expected,
    );
    expect(verified.signer).toBe(p.fields.signer);
  });

  test.each(v.negative)("$name fails with $error", async (n) => {
    const base = byName(v.positive, n.base);
    const { root: _, signer: __, ...expected } = statementOf({ ...base.fields, ...n.expected });
    const s = n.root ? { ...state, root: fromHex(n.root) } : state;
    const signed = {
      statement: fromHex(n.statement ?? base.statement),
      signature: fromHex(n.signature ?? base.signature),
    };
    expect(await errorCode(() => verifySnapshotStatement(s, signed, expected))).toBe(n.error);
  });

  test.each(v.invalid.statement)("an encoder refuses $name", async (n) => {
    const base = v.positive[0] as Positive;
    const fields = statementOf({ ...base.fields, ...n.fields });
    expect(await errorCode(() => encodeSnapshotStatement(fields))).toBe("invalid-argument");
  });

  test.each(v.invalid.entries)("the entries digest refuses $name", async (n) => {
    expect(await errorCode(() => entriesDigest(n.entries))).toBe("invalid-argument");
  });
});
