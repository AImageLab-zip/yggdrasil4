// Writes the deterministic test vectors of YGG1 1.1 to specs/ygg1/vectors (specs/ygg1 §9.1):
// context-bound small objects, bound grants and wraps, key modes, output signatures and log
// anchors. Runs after gen-key-vectors.ts, whose signed log the signatures and anchors reuse.
// Run through `make gen`; CI fails if the committed vectors drift.

import { readFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { buildHeader } from "../src/asset.ts";
import {
  type BoundRef,
  boundAad,
  encodeBoundContext,
  sealBoundObjectWithNonce,
} from "../src/bound.ts";
import { hpkeInfo, publicKeyOf, type SealContext, sealKeyWithEphemeral } from "../src/hpke.ts";
import { identityFromSecret } from "../src/identity.ts";
import { deriveObjectKey } from "../src/keys.ts";
import { replayLog } from "../src/log.ts";
import {
  checkKeyMode,
  type ObjectKind,
  type Output,
  outputMessage,
  signOutput,
} from "../src/output.ts";
import { NO_PARAMETERS_HASH, parametersHash } from "../src/parameters.ts";
import { type LogRecord, type RecordBody, recordHash, signRecord } from "../src/record.ts";
import { sealSmallObjectWithNonce } from "../src/small.ts";
import { ready } from "../src/sodium.ts";
import { fromHex, type Mutation, seeded, toHex, write } from "./vector-util.ts";

await ready();

const project = "0190f8a5-3000-7000-8000-000000000001";
const ids = {
  patient: "0190f8a6-1000-7000-8000-000000000001",
  study: "0190f8a6-1000-7000-8000-000000000002",
  series: "0190f8a6-1000-7000-8000-000000000003",
  asset: "0190f8a6-1000-7000-8000-000000000004",
  annotation: "0190f8a6-2000-7000-8000-000000000001",
  region: "0190f8a6-2000-7000-8000-000000000002",
  text: "0190f8a6-3000-7000-8000-000000000001",
  job: "0190f8a6-4000-7000-8000-000000000001",
  logLine: "0190f8a6-4000-7000-8000-000000000002",
  jobParameters: "0190f8a6-4000-7000-8000-000000000003",
  export: "0190f8a6-5000-7000-8000-000000000001",
  exportParameters: "0190f8a6-5000-7000-8000-000000000002",
  other: "0190f8a6-ffff-7000-8000-000000000001",
  otherProject: "0190f8a6-ffff-7000-8000-000000000002",
};
const epochSecret = seeded("v1.1 epoch secret", 32);

function splice(offset: number, deleteCount: number, insert: Uint8Array): Mutation {
  return { op: "splice", offset, deleteCount, insert: toHex(insert) };
}
function flipBit(bytes: Uint8Array, offset: number): Mutation {
  return splice(offset, 1, Uint8Array.of((bytes[offset] ?? 0) ^ 1));
}

// Context-bound small objects (§4.1).

const bound: Record<string, unknown>[] = [];
const boundSealed = new Map<string, Uint8Array>();
function boundObject(
  name: string,
  ref: Required<BoundRef>,
  text: string,
  extra: Record<string, unknown> = {},
): void {
  const key = deriveObjectKey(epochSecret, ref.objectId);
  const nonce = seeded(`bound nonce ${name}`, 24);
  const plaintext = new TextEncoder().encode(text);
  const sealed = sealBoundObjectWithNonce(key, plaintext, ref, nonce);
  boundSealed.set(name, sealed);
  bound.push({
    name,
    key: toHex(key),
    type: ref.context.type,
    objectId: ref.objectId,
    revision: ref.revision,
    context: ref.context,
    ...extra,
    contextBytes: toHex(encodeBoundContext(ref.context)),
    aad: toHex(boundAad(ref)),
    nonce: toHex(nonce),
    plaintext: toHex(plaintext),
    sealed: toHex(sealed),
  });
}
const meta = (kind: "patient" | "study" | "series" | "asset", parentId: string | null) =>
  ({ type: "entity-meta", projectId: project, kind, parentId }) as const;

boundObject(
  "patient",
  { context: meta("patient", null), objectId: ids.patient, revision: 0 },
  '{"kind":"patient","pseudonym":"P-0001"}',
);
boundObject(
  "study",
  { context: meta("study", ids.patient), objectId: ids.study, revision: 3 },
  '{"kind":"study","timepoint":"baseline"}',
  { minRevision: 3 },
);
boundObject(
  "series",
  { context: meta("series", ids.study), objectId: ids.series, revision: 1 },
  '{"kind":"series","sequence":"t1"}',
);
boundObject(
  "asset",
  { context: meta("asset", ids.series), objectId: ids.asset, revision: 0 },
  '{"kind":"asset","format":"dicom"}',
);
boundObject(
  "annotation-payload",
  {
    context: {
      type: "annotation-payload",
      projectId: project,
      targetKind: "series",
      targetId: ids.series,
      task: "tumor-seg@3",
    },
    objectId: ids.annotation,
    revision: 2,
  },
  '{"body":{"value":"glioma"}}',
);
boundObject(
  "annotation-payload-region",
  {
    context: {
      type: "annotation-payload",
      projectId: project,
      targetKind: "annotation",
      targetId: ids.annotation,
      task: "Region.grade_2@12",
    },
    objectId: ids.region,
    revision: 1,
  },
  '{"body":{"level":"g2"}}',
);
for (const type of [
  "manifest-text",
  "audit-reason",
  "project-secret",
  "project-text",
  "export-parameters",
  "export-link",
] as const) {
  boundObject(
    type,
    { context: { type, projectId: project }, objectId: ids.text, revision: 0 },
    `${type} text`,
  );
}
boundObject(
  "job-log",
  {
    context: { type: "job-log", projectId: project, jobId: ids.job },
    objectId: ids.logLine,
    revision: 0,
  },
  '{"level":"info","message":"started"}',
);

// YGG1 1.2: job and export parameters bound to their job and export (§4.1, §4.2).
boundObject(
  "bound-job-parameters",
  {
    context: { type: "bound-job-parameters", projectId: project, jobId: ids.job },
    objectId: ids.jobParameters,
    revision: 0,
  },
  '{"threshold":0.5}',
);
boundObject(
  "bound-export-parameters",
  {
    context: {
      type: "bound-export-parameters",
      projectId: project,
      exportId: ids.export,
      destination: "worker",
    },
    objectId: ids.exportParameters,
    revision: 0,
  },
  '{"formats":["ygg-native"]}',
);

const study = boundSealed.get("study") ?? new Uint8Array();
const v1Study = sealSmallObjectWithNonce(
  deriveObjectKey(epochSecret, ids.study),
  new TextEncoder().encode('{"kind":"study","timepoint":"baseline"}'),
  { type: "entity-meta", objectId: ids.study, revision: 3 },
  seeded("bound nonce study", 24),
);
const v1JobParameters = sealSmallObjectWithNonce(
  deriveObjectKey(epochSecret, ids.jobParameters),
  new TextEncoder().encode('{"threshold":0.5}'),
  { type: "job-parameters", objectId: ids.jobParameters },
  seeded("bound nonce bound-job-parameters", 24),
);
const otherKey = toHex(seeded("v1.1 other key", 32));
write("small-objects-v2.json", {
  description:
    'YGG1 1.1 and 1.2 context-bound small objects (specs/ygg1 §4.1, §9.1). A negative vector opens `sealed` of `base` after `mutations`, with `context` merged over the base context and optional `objectId`, `revision`, `key`, `minRevision` or `sealed` overrides; `reader` "version-1" opens it with the version 1 reader of §4 instead, with the base\'s type, ID and revision.',
  positive: bound,
  negative: [
    {
      name: "study-moved-to-another-patient",
      base: "study",
      mutations: [],
      context: { parentId: ids.other },
      error: "authentication-failed",
    },
    {
      name: "series-moved-to-another-study",
      base: "series",
      mutations: [],
      context: { parentId: ids.other },
      error: "authentication-failed",
    },
    {
      name: "asset-moved-to-another-series",
      base: "asset",
      mutations: [],
      context: { parentId: ids.other },
      error: "authentication-failed",
    },
    {
      name: "entity-of-another-project",
      base: "patient",
      mutations: [],
      context: { projectId: ids.otherProject },
      error: "authentication-failed",
    },
    {
      name: "study-read-as-series",
      base: "study",
      mutations: [],
      context: { kind: "series" },
      error: "authentication-failed",
    },
    {
      name: "other-row",
      base: "series",
      mutations: [],
      objectId: ids.other,
      error: "authentication-failed",
    },
    {
      name: "revision-relabelled",
      base: "study",
      mutations: [],
      revision: 4,
      error: "authentication-failed",
    },
    { name: "revision-rollback", base: "study", mutations: [], minRevision: 4, error: "rejected" },
    {
      name: "annotation-retargeted",
      base: "annotation-payload",
      mutations: [],
      context: { targetId: ids.other },
      error: "authentication-failed",
    },
    {
      name: "annotation-target-kind",
      base: "annotation-payload",
      mutations: [],
      context: { targetKind: "study" },
      error: "authentication-failed",
    },
    {
      name: "annotation-other-task",
      base: "annotation-payload",
      mutations: [],
      context: { task: "tumor-seg@4" },
      error: "authentication-failed",
    },
    {
      name: "annotation-older-revision",
      base: "annotation-payload",
      mutations: [],
      revision: 1,
      error: "authentication-failed",
    },
    {
      name: "job-log-of-another-job",
      base: "job-log",
      mutations: [],
      context: { jobId: ids.other },
      error: "authentication-failed",
    },
    {
      name: "job-parameters-of-another-job",
      base: "bound-job-parameters",
      mutations: [],
      context: { jobId: ids.other },
      error: "authentication-failed",
    },
    {
      name: "job-parameters-read-as-job-log",
      base: "bound-job-parameters",
      mutations: [],
      context: { type: "job-log" },
      error: "authentication-failed",
    },
    {
      name: "job-parameters-version-1",
      base: "bound-job-parameters",
      mutations: [],
      sealed: toHex(v1JobParameters),
      error: "malformed",
    },
    {
      name: "export-parameters-of-another-export",
      base: "bound-export-parameters",
      mutations: [],
      context: { exportId: ids.other },
      error: "authentication-failed",
    },
    {
      name: "export-parameters-to-another-destination",
      base: "bound-export-parameters",
      mutations: [],
      context: { destination: "host" },
      error: "authentication-failed",
    },
    {
      name: "export-parameters-read-as-unbound",
      base: "bound-export-parameters",
      mutations: [],
      context: { type: "export-parameters" },
      error: "authentication-failed",
    },
    {
      name: "export-parameters-bad-destination",
      base: "bound-export-parameters",
      mutations: [],
      context: { destination: "Host" },
      error: "invalid-argument",
    },
    {
      name: "project-text-of-another-project",
      base: "project-text",
      mutations: [],
      context: { projectId: ids.otherProject },
      error: "authentication-failed",
    },
    {
      name: "manifest-text-read-as-project-text",
      base: "manifest-text",
      mutations: [],
      context: { type: "project-text" },
      error: "authentication-failed",
    },
    {
      name: "wrong-key",
      base: "patient",
      mutations: [],
      key: otherKey,
      error: "authentication-failed",
    },
    {
      name: "flipped-ciphertext-bit",
      base: "study",
      mutations: [flipBit(study, 30)],
      error: "authentication-failed",
    },
    {
      name: "version-1-object",
      base: "study",
      mutations: [],
      sealed: toHex(v1Study),
      error: "malformed",
    },
    {
      name: "version-byte-1",
      base: "study",
      mutations: [splice(0, 1, Uint8Array.of(1))],
      error: "malformed",
    },
    {
      name: "unknown-version",
      base: "study",
      mutations: [splice(0, 1, Uint8Array.of(3))],
      error: "malformed",
    },
    {
      name: "truncated",
      base: "study",
      mutations: [{ op: "truncate", length: 40 }],
      error: "malformed",
    },
    {
      name: "read-by-version-1-reader",
      base: "study",
      mutations: [],
      reader: "version-1",
      error: "malformed",
    },
    {
      name: "patient-with-a-parent",
      base: "patient",
      mutations: [],
      context: { parentId: ids.other },
      error: "invalid-argument",
    },
    {
      name: "study-without-a-parent",
      base: "study",
      mutations: [],
      context: { parentId: null },
      error: "invalid-argument",
    },
    {
      name: "bad-task-ref",
      base: "annotation-payload",
      mutations: [],
      context: { task: "tumor-seg" },
      error: "invalid-argument",
    },
    {
      name: "unbound-type",
      base: "patient",
      mutations: [],
      context: { type: "key-bundle" },
      error: "invalid-argument",
    },
  ],
});

// Bound grants and processor wraps (§6.1).

const log = JSON.parse(
  readFileSync(new URL("../../../specs/ygg1/vectors/keys-log.json", import.meta.url), "utf8"),
) as {
  projectId: string;
  processor: { processorId: string; x25519: string; ed25519: string };
  people: Record<string, { userId: string; ed25519: string }>;
  bobAfterReset: { ed25519: string };
  entries: { record: string; signature: string }[];
  state: { root: string };
};
const entries = log.entries.map((e) => ({
  record: fromHex(e.record),
  signature: fromHex(e.signature),
}));
const state = await replayLog(log.projectId, entries);
const root = state.root;
if (toHex(root) !== log.state.root) throw new Error("keys-log.json does not replay");
const identity = (name: string) => identityFromSecret(seeded(`identity ${name}`, 64));
const processorKeys = identity("processor");
if (toHex(processorKeys.ed25519.publicKey) !== log.processor.ed25519) {
  throw new Error("not the log's processor");
}
const otherRoot = seeded("v1.1 another root", 32);

// The recipients of hpke.json: the same public test keys, not new ones.
const grantRecipient = seeded("processor private key", 32);
const grants: Record<string, unknown>[] = [];
async function grant(name: string, context: SealContext, key: Uint8Array): Promise<Uint8Array> {
  const recipientPublic = publicKeyOf(grantRecipient);
  const ephemeralIkm = seeded(`ephemeral v1.1 ${name}`, 32);
  const sealed = await sealKeyWithEphemeral(recipientPublic, key, context, ephemeralIkm);
  grants.push({
    name,
    recipientPrivateKey: toHex(grantRecipient),
    recipientPublicKey: toHex(recipientPublic),
    ephemeralIkm: toHex(ephemeralIkm),
    purpose: context.purpose,
    subjectId: context.subjectId,
    epoch: context.epoch,
    root: toHex(context.root ?? new Uint8Array()),
    ...(context.exportId === undefined ? {} : { exportId: context.exportId }),
    info: toHex(await hpkeInfo(recipientPublic, context)),
    key: toHex(key),
    sealed: toHex(sealed),
  });
  return sealed;
}
const grantSealed = await grant(
  "bound-object-key-grant",
  { purpose: "bound-object-key-grant", subjectId: ids.series, epoch: 3, root },
  deriveObjectKey(epochSecret, ids.series),
);
await grant(
  "bound-epoch-key",
  { purpose: "bound-epoch-key", subjectId: project, epoch: 3, root },
  seeded("log epoch 3", 32),
);
const exportGrantSealed = await grant(
  "export-key-grant",
  { purpose: "export-key-grant", subjectId: ids.asset, epoch: 3, root, exportId: ids.export },
  deriveObjectKey(epochSecret, ids.asset),
);
write("hpke-bound.json", {
  description:
    "YGG1 1.1 bound grants and processor wraps, and the export grant of 1.2 (specs/ygg1 §6.1, §9.1): `info` ends with the project's log `root` (that of keys-log.json), and for `export-key-grant` then with `exportId`. The recipients are those of hpke.json. Negative vectors open `sealed` of `base` after `mutations`, with overrides; a `root` or `exportId` of null opens without one.",
  positive: grants,
  negative: [
    {
      name: "another-root",
      base: "bound-object-key-grant",
      mutations: [],
      root: toHex(otherRoot),
      error: "authentication-failed",
    },
    {
      name: "epoch-key-another-root",
      base: "bound-epoch-key",
      mutations: [],
      root: toHex(otherRoot),
      error: "authentication-failed",
    },
    {
      name: "opened-as-unbound-grant",
      base: "bound-object-key-grant",
      mutations: [],
      purpose: "object-key-grant",
      root: null,
      error: "authentication-failed",
    },
    {
      name: "opened-as-member-wrap",
      base: "bound-epoch-key",
      mutations: [],
      purpose: "epoch-key",
      root: null,
      error: "authentication-failed",
    },
    {
      name: "without-root",
      base: "bound-object-key-grant",
      mutations: [],
      root: null,
      error: "invalid-argument",
    },
    {
      name: "short-root",
      base: "bound-object-key-grant",
      mutations: [],
      root: toHex(root.subarray(0, 31)),
      error: "invalid-argument",
    },
    {
      name: "root-on-unbound-purpose",
      base: "bound-object-key-grant",
      mutations: [],
      purpose: "object-key-grant",
      error: "invalid-argument",
    },
    {
      name: "another-subject",
      base: "bound-object-key-grant",
      mutations: [],
      subjectId: ids.other,
      error: "authentication-failed",
    },
    {
      name: "another-recipient",
      base: "bound-object-key-grant",
      mutations: [],
      recipientPrivateKey: toHex(seeded("stranger private key", 32)),
      error: "authentication-failed",
    },
    {
      name: "export-grant-of-another-export",
      base: "export-key-grant",
      mutations: [],
      exportId: ids.other,
      error: "authentication-failed",
    },
    {
      name: "export-grant-another-root",
      base: "export-key-grant",
      mutations: [],
      root: toHex(otherRoot),
      error: "authentication-failed",
    },
    {
      name: "export-grant-opened-as-job-grant",
      base: "export-key-grant",
      mutations: [],
      purpose: "bound-object-key-grant",
      exportId: null,
      error: "authentication-failed",
    },
    {
      name: "job-grant-opened-as-export-grant",
      base: "bound-object-key-grant",
      mutations: [],
      purpose: "export-key-grant",
      exportId: ids.export,
      error: "authentication-failed",
    },
    {
      name: "export-grant-without-export",
      base: "export-key-grant",
      mutations: [],
      exportId: null,
      error: "invalid-argument",
    },
    {
      name: "export-on-a-job-grant",
      base: "bound-object-key-grant",
      mutations: [],
      exportId: ids.export,
      error: "invalid-argument",
    },
    {
      name: "export-grant-flipped-bit",
      base: "export-key-grant",
      mutations: [flipBit(exportGrantSealed, 60)],
      error: "authentication-failed",
    },
    {
      name: "flipped-bit",
      base: "bound-object-key-grant",
      mutations: [flipBit(grantSealed, 50)],
      error: "authentication-failed",
    },
  ],
});

// Key modes by writer (§2.3).

const kinds: ObjectKind[] = [
  "patient",
  "study",
  "series",
  "asset",
  "annotation",
  "job-log",
  "manifest-text",
  "audit-reason",
  "project-secret",
  "project-text",
  "export-parameters",
  "bound-export-parameters",
  "export-link",
];
const modes: Record<string, unknown>[] = [];
for (const kind of kinds) {
  for (const writer of ["member", "processor"] as const) {
    for (const keyMode of ["derived", "sealed"] as const) {
      let error: string | null = null;
      try {
        checkKeyMode(kind, writer, keyMode);
      } catch (e) {
        error = (e as { code: string }).code;
      }
      modes.push({ kind, writer, keyMode, error });
    }
  }
}
modes.push({
  kind: "entity-meta",
  writer: "member",
  keyMode: "derived",
  error: "invalid-argument",
});
modes.push({ kind: "asset", writer: "server", keyMode: "derived", error: "invalid-argument" });
modes.push({ kind: "asset", writer: "member", keyMode: "random", error: "invalid-argument" });
write("key-modes.json", {
  description:
    "YGG1 1.1 key modes by writer (specs/ygg1 §2.3, §9.1): every object kind, writer and key mode, with the error a reader raises (null when the combination is valid).",
  cases: modes,
});

// Processor output signatures (§6.2).

const epoch3Public = publicKeyOf(seeded("log epoch 3", 32));
async function sealedKeyFor(objectId: string): Promise<Uint8Array> {
  return sealKeyWithEphemeral(
    epoch3Public,
    seeded(`v1.1 output key ${objectId}`, 32),
    { purpose: "object-key", subjectId: objectId, epoch: 3 },
    seeded(`ephemeral v1.1 output ${objectId}`, 32),
  );
}
const outputs: Record<string, unknown>[] = [];
async function output(
  name: string,
  fields: Omit<Output, "root" | "processorId" | "sealedKey" | "epoch">,
): Promise<void> {
  const full: Output = {
    ...fields,
    root,
    processorId: log.processor.processorId,
    epoch: 3,
    sealedKey: await sealedKeyFor(fields.objectId),
  };
  outputs.push({
    name,
    type: full.type,
    objectId: full.objectId,
    revision: full.revision ?? 0,
    epoch: full.epoch,
    sealedKey: toHex(full.sealedKey),
    content: toHex(full.content),
    message: toHex(outputMessage(full)),
    signature: toHex(signOutput(processorKeys.ed25519.privateKey, full)),
  });
}
const outputAsset = "0190f8a6-5000-7000-8000-000000000001";
const outputAnnotation = "0190f8a6-5000-7000-8000-000000000002";
await output("asset", {
  type: "asset",
  objectId: outputAsset,
  content: buildHeader("sealed", 3, 70_000, seeded("v1.1 output prefix", 15)),
});
await output("annotation-payload", {
  type: "annotation-payload",
  objectId: outputAnnotation,
  revision: 1,
  content: seeded("v1.1 output payload", 120),
});
await output("job-log", {
  type: "job-log",
  objectId: "0190f8a6-5000-7000-8000-000000000003",
  content: seeded("v1.1 output log line", 75),
});
const alice = identity("alice");
const forgedAsset: Output = {
  root,
  processorId: log.processor.processorId,
  type: "asset",
  objectId: outputAsset,
  epoch: 3,
  sealedKey: await sealedKeyFor(outputAsset),
  content: buildHeader("sealed", 3, 70_000, seeded("v1.1 output prefix", 15)),
};
const otherSealedKey = await sealKeyWithEphemeral(
  epoch3Public,
  seeded("v1.1 operator key", 32),
  { purpose: "object-key", subjectId: outputAsset, epoch: 3 },
  seeded("ephemeral v1.1 operator", 32),
);
const assetSignature = fromHex(String(outputs[0]?.signature));
write("output-signatures.json", {
  description:
    "YGG1 1.1 processor output signatures (specs/ygg1 §6.2, §9.1). The signer is keys-log.json's processor, the root that of keys-log.json, and a reader verifies against the state keys-log.json's entries replay to. A negative vector verifies `base` with overrides (`root` replaces the state's root) and expects `error`.",
  processorId: log.processor.processorId,
  processorSeed: toHex(processorKeys.ed25519.privateKey),
  processorPublicKey: toHex(processorKeys.ed25519.publicKey),
  root: toHex(root),
  positive: outputs,
  negative: [
    {
      name: "signed-by-another-key",
      base: "asset",
      signature: toHex(signOutput(alice.ed25519.privateKey, forgedAsset)),
      error: "authentication-failed",
    },
    {
      name: "another-sealed-key",
      base: "asset",
      sealedKey: toHex(otherSealedKey),
      error: "authentication-failed",
    },
    { name: "another-object", base: "asset", objectId: ids.other, error: "authentication-failed" },
    {
      name: "another-revision",
      base: "annotation-payload",
      revision: 2,
      error: "authentication-failed",
    },
    { name: "another-epoch", base: "asset", epoch: 2, error: "authentication-failed" },
    {
      name: "another-content",
      base: "annotation-payload",
      content: toHex(seeded("v1.1 operator payload", 120)),
      error: "authentication-failed",
    },
    {
      name: "another-type",
      base: "job-log",
      type: "annotation-payload",
      error: "authentication-failed",
    },
    { name: "another-root", base: "asset", root: toHex(otherRoot), error: "authentication-failed" },
    { name: "another-processor", base: "asset", processorId: ids.other, error: "rejected" },
    {
      name: "flipped-signature-bit",
      base: "asset",
      signature: toHex(Uint8Array.from(assetSignature, (b, i) => (i === 10 ? b ^ 1 : b))),
      error: "authentication-failed",
    },
    {
      name: "short-sealed-key",
      base: "asset",
      sealedKey: toHex(otherSealedKey.subarray(0, 79)),
      error: "invalid-argument",
    },
  ],
});

// Trust anchors of a processor's first replay (§14.2).

const mallory = identity("mallory");
const malloryId = "0190f8a6-6000-7000-8000-00000000bad1";
const aliceId = log.people.alice?.userId ?? "";
const forged: { record: Uint8Array; signature: Uint8Array }[] = [];
async function forge(body: RecordBody) {
  const last = forged.at(-1);
  const signed = signRecord(mallory.ed25519.privateKey, {
    projectId: project,
    seq: forged.length + 1,
    previous: last ? await recordHash(last.record) : new Uint8Array(32),
    signer: malloryId,
    ...body,
  } as LogRecord);
  forged.push(signed);
}
// The operator's own history: its genesis, the real admin's public keys made an admin, the
// processor registered with its real public keys, and an epoch key of its own.
await forge({
  type: "genesis",
  x25519: mallory.x25519.publicKey,
  ed25519: mallory.ed25519.publicKey,
});
await forge({
  type: "invitation",
  invitationId: "0190f8a6-6000-7000-8000-000000000001",
  email: "alice@example.org",
  role: "admin",
});
await forge({
  type: "member-key",
  userId: aliceId,
  invitationId: "0190f8a6-6000-7000-8000-000000000001",
  x25519: alice.x25519.publicKey,
  ed25519: alice.ed25519.publicKey,
});
await forge({
  type: "processor",
  processorId: log.processor.processorId,
  entryId: "totalseg",
  descriptorSha256: seeded("v1.1 descriptor", 32),
  x25519: processorKeys.x25519.publicKey,
  ed25519: processorKeys.ed25519.publicKey,
  access: "full-project",
});
await forge({ type: "epoch", epoch: 1, publicKey: publicKeyOf(seeded("v1.1 operator epoch", 32)) });
const forgedState = await replayLog(project, forged);
const forgedHex = forged.map((e) => ({ record: toHex(e.record), signature: toHex(e.signature) }));
const bob = log.people.bob?.ed25519 ?? "";
write("log-anchors.json", {
  description:
    "YGG1 1.1 trust anchors of a processor's first replay (specs/ygg1 §14.2, §9.1). A vector replays from seq 1 either the first `prefix` entries of keys-log.json or its own `entries` (an operator's forged history of the same project ID), against a `root` anchor and/or an `anchorSigner` (an admin's Ed25519 key). A positive vector expects the replayed `root`; a negative one `error`.",
  forgedEntries: forgedHex,
  positive: [
    { name: "root", prefix: entries.length, root: toHex(root), expectRoot: toHex(root) },
    {
      name: "creator-key",
      prefix: entries.length,
      anchorSigner: log.people.alice?.ed25519,
      expectRoot: toHex(root),
    },
    { name: "later-admin-key", prefix: entries.length, anchorSigner: bob, expectRoot: toHex(root) },
    {
      name: "admin-key-after-reset",
      prefix: entries.length,
      anchorSigner: log.bobAfterReset.ed25519,
      expectRoot: toHex(root),
    },
    {
      name: "forged-history-without-anchor",
      entries: "forged",
      expectRoot: toHex(forgedState.root),
    },
  ],
  negative: [
    { name: "another-root", prefix: entries.length, root: toHex(otherRoot), error: "rejected" },
    {
      name: "key-that-never-signed",
      prefix: entries.length,
      anchorSigner: log.people.carol?.ed25519,
      error: "rejected",
    },
    {
      name: "processor-key",
      prefix: entries.length,
      anchorSigner: log.processor.ed25519,
      error: "rejected",
    },
    { name: "admin-before-signing", prefix: 6, anchorSigner: bob, error: "rejected" },
    { name: "forged-history-real-root", entries: "forged", root: toHex(root), error: "rejected" },
    {
      name: "forged-history-real-admin-key",
      entries: "forged",
      anchorSigner: log.people.alice?.ed25519,
      error: "rejected",
    },
    {
      name: "short-anchor-key",
      prefix: entries.length,
      anchorSigner: toHex(root.subarray(0, 31)),
      error: "invalid-argument",
    },
  ],
});

// Job parameters' hash (§4.2; review finding L20): HMAC under the parameters' derived key.
const parameterIds = [
  "0190f8a6-4000-7000-8000-000000000003",
  "0190f8a6-4000-7000-8000-000000000004",
  "0190f8a6-4000-7000-8000-000000000005",
];
const parameterTexts = ['{"threshold":300}', "{}", '{"organs":["liver","spleen"],"fast":true}'];
write("parameters-hash.json", {
  description:
    'YGG1 1.1 job parameters (specs/ygg1 §4.2, §9.1): `key` is the `job-parameters` object key derived from `epochSecret` and `parametersId`; `parametersHash` is HMAC-SHA256(key, "YGG1 parameters-hash" ‖ plaintext). `sha256` is the plain SHA-256 of the plaintext that processors stated before 1.1, which a reader MUST NOT accept. `noParameters` is the hash of a job without parameters.',
  epochSecret: toHex(epochSecret),
  noParameters: NO_PARAMETERS_HASH,
  positive: parameterIds.map((parametersId, i) => {
    const plaintext = new TextEncoder().encode(parameterTexts[i]);
    const key = deriveObjectKey(epochSecret, parametersId);
    return {
      name: `parameters-${i}`,
      parametersId,
      key: toHex(key),
      plaintext: toHex(plaintext),
      parametersHash: parametersHash(key, plaintext),
      sha256: toHex(sha256(plaintext)),
    };
  }),
});
