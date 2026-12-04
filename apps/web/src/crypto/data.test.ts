// @vitest-environment node
import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import {
  type BoundContext,
  createProjectEpoch,
  deriveObjectKey,
  type EpochKey,
  encryptAsset,
  epochSecret,
  openSmallObject,
  randomObjectKey,
  ready,
  rotateEpoch,
  sealBoundObject,
  sealKey,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import { sealLegacySmallObject } from "@yggdrasil/crypto/testing";
import type { Remote } from "@yggdrasil/plugin-api/rpc";
import { beforeAll, describe, expect, it } from "vitest";
import { type ListedRow, ProjectIndex } from "../data/projectIndex.ts";
import type { EncryptedPayload } from "./data.ts";
import type { EncryptedRow, KeyService, ObjectKeyRef, RowKind, StoredBundle } from "./service.ts";
import {
  member,
  ProjectLog,
  person,
  rejection,
  reload,
  sync,
  TestProcessor,
  worker,
} from "./testing.ts";

// Rows and asset chunks decrypted in the worker, the index cache, and the index's speed.

beforeAll(ready);

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const fromBase64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

interface Keyed {
  readonly keys: Remote<KeyService>;
  readonly projectId: string;
  readonly epoch: EpochKey;
  readonly secret: Uint8Array;
  readonly log: ProjectLog;
  readonly bundle: StoredBundle;
}

/** A member's worker holding epoch 1 of a new project. */
async function keyedProject(trustDevice = true): Promise<Keyed> {
  const keys = worker();
  const userId = uuidv7();
  const bundle = await keys.setUp(userId);
  // An untrusted device: the key setup made is forgotten at once.
  if (!trustDevice) await keys.forgetDevice(userId);
  const log = await ProjectLog.create(person());
  await log.admit(bundle);
  const epoch = createProjectEpoch();
  await log.publishEpoch(epoch);
  await sync(keys, log);
  const key = await wrapEpochKeyFor(log.projectId, epoch, bundle.x25519);
  await keys.openWrap(log.projectId, { epoch: 1, key, chain: [] });
  const secret = await epochSecret(log.projectId, epoch);
  return { keys, projectId: log.projectId, epoch, secret, log, bundle };
}

/** A processor the project's admin registered, which the worker has read from the log. */
async function processorOf(project: Keyed, entryId = "threshold"): Promise<TestProcessor> {
  const processor = await TestProcessor.register(project.log, { entryId });
  await sync(project.keys, project.log);
  return processor;
}

const encoder = new TextEncoder();
/** A member's payload without a signature (written before YGG1 1.7, or stripped). */
const UNSIGNED = { verified: false, reason: "unsigned" };

/** Metadata as a member writes it (YGG1 1.1): bound to the project, kind, parent and revision. */
function row(
  project: Keyed,
  meta: { kind: RowKind } & Record<string, unknown>,
  { id = uuidv7(), parentId = null as string | null, revision = 0 } = {},
): EncryptedRow {
  const context = { type: "entity-meta", projectId: project.projectId, kind: meta.kind, parentId };
  const enc = sealBoundObject(
    deriveObjectKey(project.secret, id),
    encoder.encode(JSON.stringify(meta)),
    { context: context as BoundContext, objectId: id, revision },
  );
  return { id, parentId, encMeta: { enc: toBase64(enc), epoch: 1, keyMode: "derived", revision } };
}

describe("rows", () => {
  it("opens members' metadata and reports bad rows one by one", async () => {
    const project = await keyedProject();
    const patient = { kind: "patient", pseudonym: "P-1", form: { age: { value: 54 } } } as const;
    const good = row(project, patient);
    const rewritten = row(project, patient, { revision: 3 });

    // A study listed as a patient (no parent column): its metadata is bound to another kind.
    const study = { ...row(project, { kind: "study", label: "baseline" }, { parentId: good.id }) };
    const asPatient = { ...study, parentId: null };
    const invalid = row(project, { kind: "patient" } as never);
    const notJson = (() => {
      const id = uuidv7();
      const context = { type: "entity-meta", projectId: project.projectId, kind: "patient" };
      const bytes = sealBoundObject(deriveObjectKey(project.secret, id), new Uint8Array([0xff]), {
        context: { ...context, parentId: null } as BoundContext,
        objectId: id,
      });
      return {
        id,
        parentId: null,
        encMeta: { enc: toBase64(bytes), epoch: 1, keyMode: "derived" as const, revision: 0 },
      };
    })();
    // The server moves a row's metadata onto another row: the object ID no longer matches.
    const moved = { ...good, id: uuidv7() };
    const future = { ...row(project, patient), encMeta: { ...good.encMeta, epoch: 2 } };
    // Version 1 metadata (before YGG1 1.1) no longer opens.
    const legacyId = uuidv7();
    const legacy: EncryptedRow = {
      id: legacyId,
      parentId: null,
      encMeta: {
        enc: toBase64(
          sealLegacySmallObject(
            deriveObjectKey(project.secret, legacyId),
            encoder.encode(JSON.stringify(patient)),
            { type: "entity-meta", objectId: legacyId },
          ),
        ),
        epoch: 1,
        keyMode: "derived",
        revision: 0,
      },
    };

    const opened = await project.keys.openRows(project.projectId, "patient", [
      good,
      rewritten,
      asPatient,
      invalid,
      notJson,
      moved,
      future,
      legacy,
    ]);
    expect(opened).toEqual([
      { id: good.id, meta: patient, revision: 0 },
      { id: rewritten.id, meta: patient, revision: 3 },
      { id: study.id, error: "authentication-failed" },
      { id: invalid.id, error: "invalid-meta" },
      { id: notJson.id, error: "invalid-meta" },
      { id: moved.id, error: "authentication-failed" },
      { id: future.id, error: "no-epoch-key" },
      { id: legacy.id, error: "malformed" },
    ]);
  });

  it("refuses a member-written row sealed with only the epoch public key (M2)", async () => {
    // Once this row opened as valid: anyone holding `pk_e` (the operator) could write a
    // patient's metadata. Members derive their keys, so `sealed` is refused for member kinds.
    const project = await keyedProject();
    const patient = { kind: "patient", pseudonym: "P-forged", form: {} } as const;
    const id = uuidv7();
    const key = randomObjectKey();
    const sealedKey = await sealKey(project.epoch.publicKey, key, {
      purpose: "object-key",
      subjectId: id,
      epoch: 1,
    });
    const context = { type: "entity-meta", projectId: project.projectId, kind: "patient" };
    const enc = sealBoundObject(key, encoder.encode(JSON.stringify(patient)), {
      context: { ...context, parentId: null } as BoundContext,
      objectId: id,
    });
    const forged: EncryptedRow = {
      id,
      parentId: null,
      encMeta: {
        enc: toBase64(enc),
        epoch: 1,
        keyMode: "sealed",
        sealedKey: toBase64(sealedKey),
        revision: 0,
      },
    };
    for (const kind of ["patient", "study", "series", "asset"] as const) {
      expect(await project.keys.openRows(project.projectId, kind, [forged])).toEqual([
        { id, error: "rejected" },
      ]);
    }
  });

  it("refuses a series the server moved to another study", async () => {
    const project = await keyedProject();
    const [study, other] = [uuidv7(), uuidv7()];
    const series = row(project, { kind: "series", description: "Axial" }, { parentId: study });
    const asset = row(
      project,
      { kind: "asset", format: "nifti", mediaType: "application/gzip" },
      { parentId: series.id },
    );
    const { keys, projectId } = project;
    expect(await keys.openRows(projectId, "series", [series])).toEqual([
      { id: series.id, meta: { kind: "series", description: "Axial" }, revision: 0 },
    ]);
    // The row's `study_id` changed in the database: the metadata is bound to the old study.
    expect(await keys.openRows(projectId, "series", [{ ...series, parentId: other }])).toEqual([
      { id: series.id, error: "authentication-failed" },
    ]);
    expect(await keys.openRows(projectId, "asset", [{ ...asset, parentId: other }])).toEqual([
      { id: asset.id, error: "authentication-failed" },
    ]);
    // Or the same row presented as another kind (a series as a study of the same parent).
    expect(await keys.openRows(projectId, "study", [series])).toEqual([
      { id: series.id, error: "authentication-failed" },
    ]);
  });

  it("refuses an older enc_meta replayed after a newer one was seen", async () => {
    const project = await keyedProject();
    const id = uuidv7();
    const first = row(project, { kind: "patient", pseudonym: "P-1", form: {} }, { id });
    const second = row(
      project,
      { kind: "patient", pseudonym: "P-1b", form: {} },
      { id, revision: 1 },
    );
    const { keys, projectId } = project;
    const [opened] = await keys.openRows(projectId, "patient", [second]);
    expect(opened).toMatchObject({ id, revision: 1 });
    // The server serves revision 0 again; the reader verified 1.
    expect(await keys.openRows(projectId, "patient", [{ ...first, minRevision: 1 }])).toEqual([
      { id, error: "rejected" },
    ]);
    // Nor can it relabel the old bytes as revision 1.
    const relabelled = { ...first, encMeta: { ...first.encMeta, revision: 1 }, minRevision: 1 };
    expect(await keys.openRows(projectId, "patient", [relabelled])).toEqual([
      { id, error: "authentication-failed" },
    ]);

    // Through the index: a sync after the newer revision rejects the replay, and the index keeps
    // the row out and listed as unreadable.
    const index = new ProjectIndex();
    const listed = (r: EncryptedRow, updatedAt: string): ListedRow => ({
      id: r.id,
      siteId: uuidv7(),
      encMeta: r.encMeta,
      createdAt: "2026-10-01T00:00:00Z",
      updatedAt,
      deletedAt: null,
      completion: {},
    });
    const newer = listed(second, "2026-10-02T00:00:00Z");
    index.apply("patient", [newer], await keys.openRows(projectId, "patient", [second]));
    expect(index.minRevision(id)).toBe(1);
    const older = listed(first, "2026-10-03T00:00:00Z");
    const replay = await keys.openRows(projectId, "patient", [
      { ...first, minRevision: index.minRevision(id) },
    ]);
    index.apply("patient", [older], replay);
    expect(index.patients.has(id)).toBe(false);
    expect(index.unreadable.get(id)?.error).toBe("rejected");
    // The revision survives the index cache.
    const restored = ProjectIndex.deserialize(index.serialize());
    expect(restored?.minRevision(id)).toBe(1);
  });

  it("needs a verified project", async () => {
    const { keys } = await member();
    expect((await rejection(keys.openRows(uuidv7(), "patient", []))).code).toBe("log-unverified");
  });
});

describe("derived series (YGG1 1.8)", () => {
  it("opens a processor's series only with its signature and its signed provenance", async () => {
    const project = await keyedProject();
    const processor = await processorOf(project, "projection");
    const [study, source, job] = [uuidv7(), uuidv7(), uuidv7()];
    const id = uuidv7();
    const key = randomObjectKey();
    const sealedKey = await sealKey(project.epoch.publicKey, key, {
      purpose: "object-key",
      subjectId: id,
      epoch: 1,
    });
    const meta = {
      kind: "series",
      description: "MIP",
      derivedFrom: { series: source, processor: processor.processorId, job },
    } as const;
    const context = {
      type: "entity-meta",
      projectId: project.projectId,
      kind: "series",
      parentId: study,
    } as BoundContext;
    const enc = sealBoundObject(key, encoder.encode(JSON.stringify(meta)), {
      context,
      objectId: id,
    });
    const signature = await processor.sign("entity-meta", id, 1, sealedKey, enc);
    const writtenBy = {
      processor: processor.processorId,
      signature: toBase64(signature),
      derivedFrom: source,
      job,
    };
    const series: EncryptedRow = {
      id,
      parentId: study,
      encMeta: {
        enc: toBase64(enc),
        epoch: 1,
        keyMode: "sealed",
        sealedKey: toBase64(sealedKey),
        revision: 0,
      },
      writtenBy,
    };
    const { keys, projectId } = project;
    expect(await keys.openRows(projectId, "series", [series])).toEqual([{ id, meta, revision: 0 }]);
    // Its key is a verified output now: grantable to the next job (chaining).
    const grantable = { id, epoch: 1, keyMode: "sealed" as const, sealedKey };
    await expect(
      keys.grantKeys(projectId, processor.processorId, [grantable]),
    ).resolves.toHaveLength(1);
    // The server lists another source, job or processor than the signed metadata names.
    for (const changed of [{ derivedFrom: uuidv7() }, { job: uuidv7() }]) {
      expect(
        await keys.openRows(projectId, "series", [
          { ...series, writtenBy: { ...writtenBy, ...changed } },
        ]),
      ).toEqual([{ id, error: "provenance-mismatch" }]);
    }
    // No signature claimed, a signature of another processor, or a forged one.
    expect(await keys.openRows(projectId, "series", [{ ...series, writtenBy: null }])).toEqual([
      { id, error: "rejected" },
    ]);
    const forger = await TestProcessor.register(new ProjectLog(projectId, person()));
    const forged = await forger.sign("entity-meta", id, 1, sealedKey, enc);
    expect(
      await keys.openRows(projectId, "series", [
        { ...series, writtenBy: { ...writtenBy, signature: toBase64(forged) } },
      ]),
    ).toEqual([{ id, error: "authentication-failed" }]);
    // A member's series that names a derivation.
    const member = row(project, meta, { parentId: study });
    expect(await keys.openRows(projectId, "series", [member])).toEqual([
      { id: member.id, error: "provenance-mismatch" },
    ]);
  });
});

describe("annotation payloads", () => {
  const PAYLOAD = { body: { label: "lesion" }, selector: { space: "pixel" } };

  function payloadOf(
    project: Keyed,
    key: Uint8Array,
    id: string,
    { revision = 1, target = { kind: "series", id: uuidv7() }, task = "finding@3" } = {},
    document: unknown = PAYLOAD,
  ) {
    const context = {
      type: "annotation-payload",
      projectId: project.projectId,
      targetKind: target.kind,
      targetId: target.id,
      task,
    } as BoundContext;
    const enc = toBase64(
      sealBoundObject(key, encoder.encode(JSON.stringify(document)), {
        context,
        objectId: id,
        revision,
      }),
    );
    const writer = "member" as const;
    return { id, revision, target: target as EncryptedPayload["target"], task, writer, enc };
  }

  function derived(project: Keyed, id: string, options = {}, document: unknown = PAYLOAD) {
    const { enc, ...rest } = payloadOf(
      project,
      deriveObjectKey(project.secret, id),
      id,
      options,
      document,
    );
    return { ...rest, payload: { enc, epoch: 1, keyMode: "derived" as const } };
  }

  it("opens payloads bound to their revision, target and task", async () => {
    const project = await keyedProject();
    const good = derived(project, uuidv7(), { revision: 3 });

    // A processor's payload: a random key sealed to the epoch public key, signed (§6.2).
    const processor = await processorOf(project);
    const signed = await processorPayload(project, processor);
    const sealedId = signed.id;
    const sealed = signed;
    // The server serves an older revision's payload as the current one.
    const replayed = { ...good, revision: 4 };
    const invalid = derived(project, uuidv7(), {}, { body: "lesion" });

    expect(
      await project.keys.openAnnotations(project.projectId, [good, sealed, replayed, invalid]),
    ).toEqual([
      // Sealed without a signature, as before YGG1 1.7: opened, its author not verified.
      { id: good.id, revision: 3, payload: PAYLOAD, authorship: UNSIGNED },
      // The registration that signed it, which names the proposal.
      { id: sealedId, revision: 1, payload: PAYLOAD, signer: processor.processorId },
      { id: good.id, revision: 4, error: "authentication-failed" },
      { id: invalid.id, revision: 1, error: "invalid-payload" },
    ]);
  });

  it("opens a past revision asked for by number, outside the revision floors", async () => {
    const project = await keyedProject();
    const id = uuidv7();
    const first = derived(project, id, { revision: 1 });
    const third = derived(project, id, { revision: 3 });
    const { keys, projectId } = project;
    expect(await keys.openAnnotations(projectId, [third])).toMatchObject([{ revision: 3 }]);
    // As current, revision 1 is a rollback; asked for as revision 1 (history), it opens.
    expect(await keys.openAnnotations(projectId, [first])).toMatchObject([{ error: "rejected" }]);
    expect(await keys.openAnnotationRevisions(projectId, [first])).toMatchObject([
      { revision: 1, payload: PAYLOAD },
    ]);
    // Still bound to its number, and the floor stays.
    expect(
      await keys.openAnnotationRevisions(projectId, [{ ...first, revision: 2 }]),
    ).toMatchObject([{ error: "authentication-failed" }]);
    expect(await keys.openAnnotations(projectId, [first])).toMatchObject([{ error: "rejected" }]);
  });

  /** A payload as a processor writes it (YGG1 1.1): version 2, sealed to `pk_e`, signed. */
  async function processorPayload(
    project: Keyed,
    processor: TestProcessor,
    { entryId = "threshold", document = PAYLOAD as unknown } = {},
  ): Promise<EncryptedPayload> {
    const id = uuidv7();
    const target = { kind: "series" as const, id: uuidv7() };
    const task = "finding@3";
    const context = {
      type: "annotation-payload",
      projectId: project.projectId,
      targetKind: target.kind,
      targetId: target.id,
      task,
    } as BoundContext;
    const plaintext = encoder.encode(JSON.stringify(document));
    const out = await processor.seal(project.epoch, id, plaintext, context, 1);
    return {
      id,
      revision: 1,
      target,
      task,
      writer: "processor",
      processor: entryId,
      payload: {
        enc: toBase64(out.ciphertext),
        epoch: 1,
        keyMode: "sealed",
        sealedKey: toBase64(out.sealedKey),
        signature: toBase64(out.signature),
      },
    };
  }

  it("binds a processor's payload to its job's statement (YGG1 1.3, R1-M3)", async () => {
    const project = await keyedProject();
    const { keys, projectId } = project;
    const processor = await processorOf(project);
    const base = await processorPayload(project, processor);
    const statement = new Uint8Array(32).fill(9);
    const context = {
      type: "annotation-payload",
      projectId,
      targetKind: base.target.kind,
      targetId: base.target.id,
      task: base.task,
    } as BoundContext;
    const out = await processor.seal(
      project.epoch,
      base.id,
      encoder.encode(JSON.stringify(PAYLOAD)),
      context,
      1,
      statement,
    );
    const v2: EncryptedPayload = {
      ...base,
      payload: {
        enc: toBase64(out.ciphertext),
        epoch: 1,
        keyMode: "sealed",
        sealedKey: toBase64(out.sealedKey),
        signature: toBase64(out.signature),
        statementHash: toBase64(statement),
      },
    };
    // The server drops the row's statement hash, or names another job's.
    const stripped = { ...v2, payload: { ...v2.payload, statementHash: null } };
    const another = {
      ...v2,
      payload: { ...v2.payload, statementHash: toBase64(new Uint8Array(32).fill(1)) },
    };
    expect(await keys.openAnnotations(projectId, [v2, stripped, another])).toEqual([
      { id: v2.id, revision: 1, payload: PAYLOAD, signer: processor.processorId },
      { id: v2.id, revision: 1, error: "authentication-failed" },
      { id: v2.id, revision: 1, error: "authentication-failed" },
    ]);
  });

  it("refuses what a removed processor seals to an epoch after its removal (R1-L2)", async () => {
    const project = await keyedProject();
    const { keys, projectId, log } = project;
    const processor = await processorOf(project);
    const before = await processorPayload(project, processor);
    // Removed (a full-project processor's removal rotates), its signing key kept by someone.
    await log.append({ type: "removal", subjectId: processor.processorId });
    const { next, chainEntry } = await rotateEpoch(projectId, project.epoch);
    await log.publishEpoch(next);
    await sync(keys, log);
    const key = await wrapEpochKeyFor(projectId, next, project.bundle.x25519);
    await keys.openWrap(projectId, { epoch: 2, key, chain: [chainEntry] });
    const later = await processorPayload(project, processor);
    const context = {
      type: "annotation-payload",
      projectId,
      targetKind: later.target.kind,
      targetId: later.target.id,
      task: later.task,
    } as BoundContext;
    const out = await processor.seal(
      next,
      later.id,
      encoder.encode(JSON.stringify(PAYLOAD)),
      context,
      1,
    );
    const after: EncryptedPayload = {
      ...later,
      payload: {
        enc: toBase64(out.ciphertext),
        epoch: 2,
        keyMode: "sealed",
        sealedKey: toBase64(out.sealedKey),
        signature: toBase64(out.signature),
      },
    };
    expect(await keys.openAnnotations(projectId, [before, after])).toEqual([
      { id: before.id, revision: 1, payload: PAYLOAD, signer: processor.processorId },
      { id: after.id, revision: 1, error: "rejected" },
    ]);
  });

  it("refuses a processor's payload the processor did not sign (M2)", async () => {
    const project = await keyedProject();
    const { keys, projectId } = project;
    const processor = await processorOf(project);
    const good = await processorPayload(project, processor);
    expect(await keys.openAnnotations(projectId, [good])).toEqual([
      { id: good.id, revision: 1, payload: PAYLOAD, signer: processor.processorId },
    ]);

    // The server makes a "proposal" itself: anyone can seal a key to the epoch public key.
    // Once this opened as a valid processor proposal.
    const injected = await processorPayload(project, processor);
    const { signature: _, ...unsigned } = injected.payload;
    // Signed by a key the log never registered (the server's own "processor").
    const outsider = await processorPayload(project, processor);
    const forger = await TestProcessor.register(new ProjectLog(projectId, person()));
    const forged = await processorPayload(project, forger);
    // The real processor's signature over another payload's key and ciphertext.
    const swapped = {
      ...outsider,
      payload: { ...outsider.payload, signature: good.payload.signature },
    };
    // Signed by the real processor, but presented as another manifest entry's output.
    const relabelled = { ...good, processor: "totalsegmentator" };
    // Version 1, as processors wrote before YGG1 1.1.
    const key = randomObjectKey();
    const v1: EncryptedPayload = {
      ...good,
      payload: {
        ...good.payload,
        enc: toBase64(
          sealLegacySmallObject(key, encoder.encode(JSON.stringify(PAYLOAD)), {
            type: "annotation-payload",
            objectId: good.id,
            revision: 1,
          }),
        ),
      },
    };
    const results = await keys.openAnnotations(projectId, [
      { ...injected, payload: unsigned },
      forged,
      swapped,
      relabelled,
      v1,
    ]);
    expect(results.map((r) => ("error" in r ? r.error : "opened"))).toEqual([
      "authentication-failed",
      "authentication-failed",
      "authentication-failed",
      // No processor of that entry in the log.
      "rejected",
      "authentication-failed",
    ]);
  });

  it("verifies members' annotation signatures and their signer (YGG1 1.7 §6.5)", async () => {
    const project = await keyedProject();
    const { keys, projectId } = project;
    const userId = project.bundle.userId;
    const id = uuidv7();
    const target = { kind: "series" as const, id: uuidv7() };
    const signed = await keys.sealAnnotation(
      projectId,
      {
        annotationId: id,
        revision: 1,
        context: { targetKind: "series", targetId: target.id, task: "finding@3" },
        consensus: null,
        derivedFrom: [],
      },
      encoder.encode(JSON.stringify(PAYLOAD)),
    );
    const signature = toBase64(signed.signedBy.signature);
    const item = {
      id,
      revision: 1,
      target,
      task: "finding@3",
      writer: "member" as const,
      writtenBy: userId,
      consensus: null,
      derivedFrom: [],
      payload: {
        enc: toBase64(signed.sealed),
        epoch: signed.epoch,
        keyMode: "derived" as const,
        signedBy: { user: userId, signature },
      },
    };
    const flipped = fromBase64(signature);
    flipped[3] = (flipped[3] ?? 0) ^ 1;
    const results = await keys.openAnnotations(projectId, [
      item,
      // The server names another author, or presents it as derived from another annotation,
      // or as a consensus.
      { ...item, writtenBy: uuidv7() },
      { ...item, derivedFrom: [uuidv7()] },
      { ...item, author: uuidv7() },
      { ...item, consensus: "majority-vote", writtenBy: null },
      {
        ...item,
        payload: { ...item.payload, signedBy: { user: userId, signature: toBase64(flipped) } },
      },
      { ...item, payload: { ...item.payload, signedBy: null } },
    ]);
    const invalid = {
      verified: false,
      reason: "invalid",
      signer: userId,
      code: "authentication-failed",
    };
    expect(results.map((r) => ("authorship" in r ? r.authorship : r))).toEqual([
      { verified: true, signer: userId, current: true },
      { verified: false, reason: "not-the-writer", signer: userId },
      invalid,
      invalid,
      invalid,
      invalid,
      UNSIGNED,
    ]);
  });

  it("refuses an annotation re-targeted to another series or task", async () => {
    const project = await keyedProject();
    const target = { kind: "series", id: uuidv7() };
    const good = derived(project, uuidv7(), { target, task: "finding@3" });
    const { keys, projectId } = project;
    expect(await keys.openAnnotations(projectId, [good])).toEqual([
      { id: good.id, revision: 1, payload: PAYLOAD, authorship: UNSIGNED },
    ]);
    const retargeted = { ...good, target: { kind: "series" as const, id: uuidv7() } };
    const otherKind = { ...good, target: { kind: "study" as const, id: target.id } };
    const otherTask = { ...good, task: "grade@3" };
    const otherVersion = { ...good, task: "finding@4" };
    expect(
      await keys.openAnnotations(projectId, [retargeted, otherKind, otherTask, otherVersion]),
    ).toEqual(
      [retargeted, otherKind, otherTask, otherVersion].map(({ id }) => ({
        id,
        revision: 1,
        error: "authentication-failed",
      })),
    );
    // A member's payload never comes with a sealed key (M2): only the epoch public key is needed
    // to make one.
    const sealedKey = toBase64(
      await sealKey(project.epoch.publicKey, randomObjectKey(), {
        purpose: "object-key",
        subjectId: good.id,
        epoch: 1,
      }),
    );
    const forged = { ...good, payload: { ...good.payload, keyMode: "sealed" as const, sealedKey } };
    expect(await keys.openAnnotations(projectId, [forged])).toEqual([
      { id: good.id, revision: 1, error: "rejected" },
    ]);
  });
});

describe("annotation drafts", () => {
  /** The raw entries of the drafts database, as anyone with the browser profile could read them. */
  async function rawEntries(): Promise<{ annotationId: string; epoch: number; enc: Uint8Array }[]> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("ygg-annotation-drafts", 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const req = db.transaction("entries").objectStore("entries").getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }

  async function putRaw(entry: object): Promise<void> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("ygg-annotation-drafts", 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("entries", "readwrite");
        tx.objectStore("entries").put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  it("keeps drafts under the annotation's object key, across a reload", async () => {
    const keys = worker();
    const bundle = await keys.setUp(uuidv7());
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    const epoch = createProjectEpoch();
    await log.publishEpoch(epoch);
    await sync(keys, log);
    const wrap = { epoch: 1, key: await wrapEpochKeyFor(log.projectId, epoch, bundle.x25519) };
    await keys.openWrap(log.projectId, { ...wrap, chain: [] });

    const id = uuidv7();
    const other = uuidv7();
    const text = JSON.stringify({ body: { text: "lesion in segment 4" } });
    await keys.saveAnnotationDraft(log.projectId, id, text);
    await keys.saveAnnotationDraft(log.projectId, other, "{}");
    await keys.saveAnnotationDraft(log.projectId, other, "{}"); // replaces, does not add

    // The stored entry is the small object under K = KDF(S_1, annotation ID); no plaintext.
    const stored = (await rawEntries()).find((entry) => entry.annotationId === id);
    if (!stored) throw new Error("no entry");
    expect(stored.epoch).toBe(1);
    expect(Buffer.from(stored.enc).includes(Buffer.from("lesion"))).toBe(false);
    const secret = await epochSecret(log.projectId, epoch);
    const opened = openSmallObject(deriveObjectKey(secret, id), stored.enc, {
      type: "annotation-draft",
      objectId: id,
    });
    expect(new TextDecoder().decode(opened)).toBe(text);

    // A new worker (a reload, a closed tab) opens them once the project's keys are back.
    const again = await reload(bundle);
    expect((await rejection(again.loadAnnotationDrafts(log.projectId))).code).toBe(
      "log-unverified",
    );
    await sync(again, log);
    await again.openWrap(log.projectId, { ...wrap, chain: [] });
    const drafts = await again.loadAnnotationDrafts(log.projectId);
    expect(drafts).toHaveLength(2);
    expect(drafts).toContainEqual({ annotationId: id, text });
    expect(drafts).toContainEqual({ annotationId: other, text: "{}" });

    // An entry moved onto another annotation no longer opens.
    const moved = uuidv7();
    await putRaw({ ...stored, annotationId: moved });
    expect(await again.loadAnnotationDrafts(log.projectId)).toContainEqual({
      annotationId: moved,
      error: "authentication-failed",
    });
    await again.deleteAnnotationDraft(log.projectId, moved);

    await again.deleteAnnotationDraft(log.projectId, other);
    expect(await again.loadAnnotationDrafts(log.projectId)).toEqual([{ annotationId: id, text }]);
    // Drafts are per project.
    const second = await ProjectLog.create(person());
    await second.admit(bundle);
    const epoch2 = createProjectEpoch();
    await second.publishEpoch(epoch2);
    await sync(again, second);
    const key2 = await wrapEpochKeyFor(second.projectId, epoch2, bundle.x25519);
    await again.openWrap(second.projectId, { epoch: 1, key: key2, chain: [] });
    expect(await again.loadAnnotationDrafts(second.projectId)).toEqual([]);
  });

  it("keeps labelmap drafts under the key of the asset they will be uploaded as", async () => {
    const keys = worker();
    const bundle = await keys.setUp(uuidv7());
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    const epoch = createProjectEpoch();
    await log.publishEpoch(epoch);
    await sync(keys, log);
    const wrap = { epoch: 1, key: await wrapEpochKeyFor(log.projectId, epoch, bundle.x25519) };
    await keys.openWrap(log.projectId, { ...wrap, chain: [] });

    const annotationId = uuidv7();
    const [first, second] = [uuidv7(), uuidv7()];
    const mask = new Uint8Array([1, 2, 3, 4, 5]);
    await keys.saveLabelmapDraft(log.projectId, annotationId, first, mask.slice());
    // A newer draft of the annotation replaces the older one, under its own asset ID.
    await keys.saveLabelmapDraft(
      log.projectId,
      annotationId,
      second,
      mask.map((v) => v * 2),
    );
    const [stored, ...more] = await new Promise<
      { annotationId: string; assetId: string; epoch: number; enc: Uint8Array }[]
    >((resolve, reject) => {
      const req = indexedDB.open("ygg-labelmap-drafts", 1);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const all = req.result.transaction("entries").objectStore("entries").getAll();
        all.onsuccess = () => {
          req.result.close();
          resolve(all.result);
        };
      };
    });
    expect(more).toEqual([]);
    expect(stored).toMatchObject({ annotationId, assetId: second, epoch: 1 });
    const secret = await epochSecret(log.projectId, epoch);
    const opened = openSmallObject(
      deriveObjectKey(secret, second),
      stored?.enc ?? new Uint8Array(),
      {
        type: "labelmap-draft",
        objectId: second,
      },
    );
    expect([...opened]).toEqual([2, 4, 6, 8, 10]);

    // A new worker reads it back once the project's keys are there.
    const again = await reload(bundle);
    await sync(again, log);
    await again.openWrap(log.projectId, { ...wrap, chain: [] });
    const drafts = await again.loadLabelmapDrafts(log.projectId);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ annotationId, assetId: second });
    expect([...((drafts[0] as { plaintext: Uint8Array }).plaintext ?? [])]).toEqual([
      2, 4, 6, 8, 10,
    ]);
    // Deleting the older asset's draft leaves the newer one; then it goes.
    await again.deleteLabelmapDraft(log.projectId, annotationId, first);
    expect(await again.loadLabelmapDrafts(log.projectId)).toHaveLength(1);
    await again.deleteLabelmapDraft(log.projectId, annotationId, second);
    expect(await again.loadLabelmapDrafts(log.projectId)).toEqual([]);
  });
});

describe("asset chunks", () => {
  const CHUNK = 65536;
  const plaintext = new Uint8Array(2 * CHUNK + 1000).map((_, i) => (i * 31) % 251);

  async function container(project: Keyed) {
    const id = uuidv7();
    const params = {
      key: deriveObjectKey(project.secret, id),
      assetId: id,
      epoch: 1,
      keyMode: "derived" as const,
      plaintextLength: plaintext.length,
    };
    const parts: Uint8Array[] = [];
    for await (const part of encryptAsset(params, [plaintext])) parts.push(part);
    const bytes = new Uint8Array(Buffer.concat(parts));
    const ref: ObjectKeyRef = { id, epoch: 1, keyMode: "derived" };
    const span = (i: number) => 37 + i * (CHUNK + 16);
    return { bytes, ref, header: bytes.slice(0, 37), span };
  }

  it("decrypts one chunk or a run, including the short final chunk", async () => {
    const project = await keyedProject();
    const { bytes, ref, header, span } = await container(project);
    const one = await project.keys.decryptChunks(
      project.projectId,
      ref,
      header,
      1,
      bytes.slice(span(1), span(2)),
    );
    expect(Buffer.from(one).equals(Buffer.from(plaintext.subarray(CHUNK, 2 * CHUNK)))).toBe(true);
    const run = await project.keys.decryptChunks(
      project.projectId,
      ref,
      header,
      1,
      bytes.slice(span(1)),
    );
    expect(Buffer.from(run).equals(Buffer.from(plaintext.subarray(CHUNK)))).toBe(true);
  });

  it("refuses cut, swapped and mismatched chunks", async () => {
    const project = await keyedProject();
    const { bytes, ref, header, span } = await container(project);
    const code = async (promise: Promise<unknown>) => (await rejection(promise)).code;
    const { projectId, keys } = project;
    // A run that stops inside a chunk, or runs past the last one.
    expect(
      await code(keys.decryptChunks(projectId, ref, header, 0, bytes.slice(span(0), span(1) - 1))),
    ).toBe("malformed");
    const extra = new Uint8Array([...bytes.slice(span(2)), 0]);
    expect(await code(keys.decryptChunks(projectId, ref, header, 2, extra))).toBe("malformed");
    // Chunk 0 presented as chunk 1 (same length).
    expect(
      await code(keys.decryptChunks(projectId, ref, header, 1, bytes.slice(span(0), span(1)))),
    ).toBe("authentication-failed");
    // The row and the header disagree on the epoch.
    expect(
      await code(
        keys.decryptChunks(
          projectId,
          { ...ref, epoch: 2 },
          header,
          0,
          bytes.slice(span(0), span(1)),
        ),
      ),
    ).toBe("malformed");
    // Another asset's ID.
    expect(
      await code(
        keys.decryptChunks(
          projectId,
          { ...ref, id: uuidv7() },
          header,
          0,
          bytes.slice(span(0), span(1)),
        ),
      ),
    ).toBe("authentication-failed");
  });
});

describe("processor assets", () => {
  it("decrypts a processor's asset only with its signature over the key and header (M2)", async () => {
    const project = await keyedProject();
    const processor = await processorOf(project);
    const plaintext = new Uint8Array(70_000).map((_, i) => i % 251);
    const id = uuidv7();
    const key = randomObjectKey();
    const params = { key, assetId: id, epoch: 1, keyMode: "sealed" as const };
    const parts: Uint8Array[] = [];
    for await (const part of encryptAsset({ ...params, plaintextLength: plaintext.length }, [
      plaintext,
    ]))
      parts.push(part);
    const bytes = new Uint8Array(Buffer.concat(parts));
    const header = bytes.slice(0, 37);
    const sealedKey = await sealKey(project.epoch.publicKey, key, {
      purpose: "object-key",
      subjectId: id,
      epoch: 1,
    });
    const signature = await processor.sign("asset", id, 1, sealedKey, header);
    const ref: ObjectKeyRef = { id, epoch: 1, keyMode: "sealed", sealedKey, signature };
    const { keys, projectId } = project;
    const chunk = bytes.slice(37, 37 + 65536 + 16);
    const opened = await keys.decryptChunks(projectId, ref, header, 0, chunk);
    expect(Buffer.from(opened).equals(Buffer.from(plaintext.subarray(0, 65536)))).toBe(true);

    // Sealed by the server to the epoch key, unsigned or signed by a key the log does not hold.
    const code = async (r: ObjectKeyRef) =>
      (await rejection(keys.decryptChunks(projectId, r, header, 0, chunk))).code;
    expect(await code({ ...ref, signature: null })).toBe("authentication-failed");
    const forger = await TestProcessor.register(new ProjectLog(projectId, person()));
    const forged = await forger.sign("asset", id, 1, sealedKey, header);
    expect(await code({ ...ref, signature: forged })).toBe("authentication-failed");
    // The real signature, but another key sealed in its place.
    const other = await sealKey(project.epoch.publicKey, randomObjectKey(), {
      purpose: "object-key",
      subjectId: id,
      epoch: 1,
    });
    expect(await code({ ...ref, sealedKey: other })).toBe("authentication-failed");
  });
});

describe("asset uploads", () => {
  const CHUNK = 65536;

  it("seals a container whose ranges re-encrypt to the declared bytes", async () => {
    const project = await keyedProject();
    const { keys, projectId } = project;
    const plaintext = new Uint8Array(2 * CHUNK + 1000).map((_, i) => (i * 7) % 251);
    const id = uuidv7();
    const sealed = await keys.sealAsset(projectId, id, plaintext.slice());
    expect(sealed.epoch).toBe(1);
    expect(sealed.size).toBe(37 + plaintext.length + 3 * 16);
    expect(Buffer.from(sealed.plaintext).equals(Buffer.from(plaintext))).toBe(true);

    const ref: ObjectKeyRef = { id, epoch: 1, keyMode: "derived" };
    const runs = [
      await keys.encryptChunks(projectId, sealed.seal, 0, plaintext.slice(0, CHUNK)),
      await keys.encryptChunks(projectId, sealed.seal, 1, plaintext.slice(CHUNK)),
    ];
    const container = new Uint8Array(Buffer.concat([sealed.header, ...runs]));
    expect(container.length).toBe(sealed.size);
    expect(createHash("sha256").update(container).digest()).toEqual(Buffer.from(sealed.sha256));
    // What the uploader sends is what readers decrypt.
    const opened = await keys.decryptChunks(projectId, ref, sealed.header, 0, container.slice(37));
    expect(Buffer.from(opened).equals(Buffer.from(plaintext))).toBe(true);
    // A range sealed again is the same bytes (a retried PUT).
    const again = await keys.encryptChunks(projectId, sealed.seal, 1, plaintext.slice(CHUNK));
    expect(Buffer.from(again).equals(Buffer.from(runs[1] as Uint8Array))).toBe(true);
  });

  it("seals an empty asset and refuses runs that do not end on a chunk", async () => {
    const project = await keyedProject();
    const { keys, projectId } = project;
    const empty = await keys.sealAsset(projectId, uuidv7(), new Uint8Array(0));
    expect(empty.size).toBe(37 + 16);
    expect((await keys.encryptChunks(projectId, empty.seal, 0, new Uint8Array(0))).length).toBe(16);
    const sealed = await keys.sealAsset(projectId, uuidv7(), new Uint8Array(CHUNK + 5));
    const code = async (promise: Promise<unknown>) => (await rejection(promise)).code;
    expect(
      await code(keys.encryptChunks(projectId, sealed.seal, 0, new Uint8Array(CHUNK + 1))),
    ).toBe("invalid-argument");
    expect(await code(keys.encryptChunks(projectId, sealed.seal, 2, new Uint8Array(0)))).toBe(
      "invalid-argument",
    );
  });

  it("seals only the plaintext it sealed, under its own header (G2-L1)", async () => {
    const project = await keyedProject();
    const { keys, projectId } = project;
    const plaintext = new Uint8Array(CHUNK + 100).map((_, i) => i % 251);
    const id = uuidv7();
    const sealed = await keys.sealAsset(projectId, id, plaintext.slice());
    const code = async (promise: Promise<unknown>) => (await rejection(promise)).code;
    // Another plaintext under the kept nonces: the nonce-reuse oracle the page had.
    const forged = plaintext.slice(CHUNK);
    forged[0] = (forged[0] ?? 0) ^ 1;
    expect(await code(keys.encryptChunks(projectId, sealed.seal, 1, forged))).toBe(
      "invalid-argument",
    );
    const zeros = new Uint8Array(CHUNK);
    expect(await code(keys.encryptChunks(projectId, sealed.seal, 0, zeros))).toBe(
      "invalid-argument",
    );
    // A handle the worker never gave.
    expect(await code(keys.encryptChunks(projectId, 987654, 0, zeros))).toBe("invalid-argument");
    // Sealing the same asset ID again (a retried mask upload) makes a new header: fresh nonces.
    const resealed = await keys.sealAsset(projectId, id, new Uint8Array(1));
    expect(resealed.seal).not.toBe(sealed.seal);
    expect(
      Buffer.from(resealed.header.subarray(5)).equals(Buffer.from(sealed.header.subarray(5))),
    ).toBe(false);
    // A released handle seals nothing more.
    await keys.releaseAsset(sealed.seal);
    expect(
      await code(keys.encryptChunks(projectId, sealed.seal, 0, plaintext.slice(0, CHUNK))),
    ).toBe("invalid-argument");
  });
});

describe("served manifests (G2-M7)", () => {
  const digest = async (text: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

  it("opens only the text the verified log records for its latest version", async () => {
    const project = await keyedProject();
    const { keys, projectId, log } = project;
    const v1 = '{"version":1,"tasks":[]}';
    const code = async (promise: Promise<unknown>) => (await rejection(promise)).code;
    // Not in the log yet: the page syncs and asks again.
    expect(await keys.checkManifest(projectId, 1, v1)).toBe("log-behind");
    await log.append({ type: "manifest", version: 1, sha256: await digest(v1) });
    await sync(keys, log);
    expect(await keys.checkManifest(projectId, 1, v1)).toBe("verified");
    // A swapped text, or the same document written differently.
    expect(await code(keys.checkManifest(projectId, 1, '{"version":1,"tasks":[{}]}'))).toBe(
      "manifest-mismatch",
    );
    expect(await code(keys.checkManifest(projectId, 1, `${v1} `))).toBe("manifest-mismatch");
    const v2 = '{"version":2,"tasks":[]}';
    await log.append({ type: "manifest", version: 2, sha256: await digest(v2) });
    await sync(keys, log);
    expect(await keys.checkManifest(projectId, 2, v2)).toBe("verified");
    // An older version served as the current one (a rollback), even with its real text.
    expect(await code(keys.checkManifest(projectId, 1, v1))).toBe("manifest-mismatch");
    expect(await keys.checkManifest(projectId, 3, v2)).toBe("log-behind");
  });
});

describe("index cache", () => {
  const index = new TextEncoder().encode('{"version":1}');
  const delta = (n: number) => new TextEncoder().encode(`{"delta":${n}}`);

  /** The raw parts of the index cache, as anyone with access to the browser profile reads them. */
  function rawParts(
    projectId: string,
  ): Promise<{ part: number; generation: string; sealed: Uint8Array }[]> {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("ygg-index");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const all = open.result.transaction("parts").objectStore("parts").getAll();
        all.onsuccess = () =>
          resolve(all.result.filter((p: { projectId: string }) => p.projectId === projectId));
        all.onerror = () => reject(all.error);
        open.result.close();
      };
    });
  }

  it("keeps the index sealed on a trusted device only", async () => {
    const trusted = await keyedProject();
    expect(await trusted.keys.saveIndex(trusted.projectId, index.slice())).toBeGreaterThan(0);
    expect(await trusted.keys.loadIndex(trusted.projectId)).toEqual({
      snapshot: index,
      deltas: [],
    });
    await trusted.keys.dropIndex(trusted.projectId);
    expect(await trusted.keys.loadIndex(trusted.projectId)).toBeNull();

    const untrusted = await keyedProject(false);
    expect(await untrusted.keys.saveIndex(untrusted.projectId, index.slice())).toBeNull();
    expect(await untrusted.keys.saveIndexDelta(untrusted.projectId, delta(1))).toBeNull();
    expect(await untrusted.keys.loadIndex(untrusted.projectId)).toBeNull();
  });

  it("adds deltas on the snapshot, and a new snapshot replaces them", async () => {
    const { keys, projectId, log, bundle } = await keyedProject();
    const big = new Uint8Array(4096).fill(32);
    // Nothing kept in this worker yet: a whole snapshot first.
    expect(await keys.saveIndexDelta(projectId, delta(1))).toBe("snapshot");
    await keys.saveIndex(projectId, big.slice());
    expect(await keys.saveIndexDelta(projectId, delta(1))).toBeLessThan(100);
    expect(await keys.saveIndexDelta(projectId, delta(2))).toBeLessThan(100);
    expect(await keys.loadIndex(projectId)).toEqual({
      snapshot: big,
      deltas: [delta(1), delta(2)],
    });
    // A reloaded worker learns the generation from `loadIndex` and continues it.
    const again = await reload(bundle);
    await sync(again, log);
    expect(await again.saveIndexDelta(projectId, delta(3))).toBe("snapshot");
    await again.loadIndex(projectId);
    expect(await again.saveIndexDelta(projectId, delta(3))).toBeLessThan(100);
    // Another tab (the first worker) wrote part 3 meanwhile: it must save a whole snapshot.
    expect(await keys.saveIndexDelta(projectId, delta(4))).toBe("snapshot");
    // Deltas outgrowing half of the snapshot ask for a snapshot too.
    expect(await again.saveIndexDelta(projectId, new Uint8Array(3000))).toBe("snapshot");
    await again.saveIndex(projectId, index.slice());
    expect(await again.loadIndex(projectId)).toEqual({ snapshot: index, deltas: [] });
    expect(await rawParts(projectId)).toHaveLength(1);
  });

  it("drops parts that do not follow each other", async () => {
    const { keys, projectId } = await keyedProject();
    await keys.saveIndex(projectId, new Uint8Array(4096));
    await keys.saveIndexDelta(projectId, delta(1));
    await keys.saveIndexDelta(projectId, delta(2));
    // Part 1 deleted (or held back): part 2 does not apply on the snapshot.
    const { userId } = (await keys.status()) as { userId: string };
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("ygg-index");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("parts", "readwrite");
        tx.objectStore("parts").delete([userId, projectId, 1]);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        open.result.close();
      };
    });
    expect(await keys.loadIndex(projectId)).toBeNull();
    expect(await rawParts(projectId)).not.toContainEqual(expect.objectContaining({ part: 2 }));
  });

  it("stores ciphertext and forgets it with the device", async () => {
    const project = await keyedProject();
    await project.keys.saveIndex(project.projectId, index.slice());
    await project.keys.saveIndexDelta(project.projectId, delta(1));
    for (const entry of await rawParts(project.projectId)) {
      expect(Buffer.from(entry.sealed).includes(Buffer.from("version"))).toBe(false);
      expect(Buffer.from(entry.sealed).includes(Buffer.from("delta"))).toBe(false);
    }
    const { userId } = (await project.keys.status()) as { userId: string };
    await project.keys.forgetDevice(userId);
    expect(await project.keys.loadIndex(project.projectId)).toBeNull();
  });
});

describe("index performance", () => {
  /** Synthetic rows as the API lists them, with metadata sealed for the project. */
  function listed(project: Keyed, kind: RowKind, count: number, parents: string[]) {
    const now = new Date().toISOString();
    const rows: ListedRow[] = [];
    const encrypted: EncryptedRow[] = [];
    for (let n = 0; n < count; n++) {
      const meta =
        kind === "patient"
          ? {
              kind,
              pseudonym: `P-${n}`,
              form: { age: { value: n % 90 }, sex: { choice: n % 2 ? "F" : "M" } },
            }
          : kind === "study"
            ? { kind, timepoint: "baseline", date: "2020-01-15", label: "baseline" }
            : { kind, description: "Axial 1 mm", header: { Modality: "CT", SliceThickness: 1 } };
      const parent = kind === "patient" ? null : (parents[n % parents.length] ?? null);
      const sealed = row(project, meta, { parentId: parent });
      encrypted.push(sealed);
      const base = {
        id: sealed.id,
        siteId: uuidv7(),
        encMeta: sealed.encMeta,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      rows.push(
        kind === "patient"
          ? { ...base, completion: {} }
          : kind === "study"
            ? { ...base, patientId: parent ?? "", ordinal: 0 }
            : {
                ...base,
                studyId: parent ?? "",
                modality: "ct",
                plugin: "ygg.volume@1",
                assetCount: 300,
                totalBytes: 1,
                deidReceipt: null,
              },
      );
    }
    return { rows, encrypted };
  }

  /** 20k patients, 30k studies and 50k series, decrypted and indexed as `syncIndex` does. */
  async function indexed100k(project: Keyed) {
    const patients = listed(project, "patient", 20_000, []);
    const studies = listed(
      project,
      "study",
      30_000,
      patients.rows.map((r) => r.id),
    );
    const series = listed(
      project,
      "series",
      50_000,
      studies.rows.map((r) => r.id),
    );

    const started = performance.now();
    const index = new ProjectIndex();
    for (const [kind, { rows, encrypted }] of [
      ["patient", patients],
      ["study", studies],
      ["series", series],
    ] as const) {
      // As `syncIndex` does: pages of 1000 rows, one worker call each.
      for (let at = 0; at < rows.length; at += 1000) {
        const opened = await project.keys.openRows(
          project.projectId,
          kind,
          encrypted.slice(at, at + 1000),
        );
        index.apply(kind, rows.slice(at, at + 1000), opened);
      }
    }
    return { index, patients, started };
  }

  it("decrypts and indexes 100k rows in under 5 s", async () => {
    const project = await keyedProject();
    const { index, patients, started } = await indexed100k(project);
    const elapsed = performance.now() - started;
    const found = index.searchPatients({ text: "p-1999", form: { sex: (v) => v?.choice === "F" } });
    console.info(`indexed 100k rows in ${elapsed.toFixed(0)} ms`);

    expect(index.patients.size + index.studies.size + index.series.size).toBe(100_000);
    expect(index.unreadable.size).toBe(0);
    // Substring "p-1999", and odd numbers are "F".
    expect(found.map((p) => p.meta.pseudonym)).toEqual([
      "P-1999",
      "P-19991",
      "P-19993",
      "P-19995",
      "P-19997",
      "P-19999",
    ]);
    expect(index.studiesOf(patients.rows[0]?.id ?? "")).toHaveLength(2);
    // 5 s is the target on a developer's machine; the shared CI runners run other jobs beside this
    // one, so they get twice that (they measured 5.4 s while busy).
    expect(elapsed).toBeLessThan(process.env.CI ? 10_000 : 5000);
  }, 120_000);

  // Opt-in (YGG_PERF=1): the index cache after a sync that changes one row of 100,000.
  it.skipIf(!process.env.YGG_PERF)(
    "keeps a one-row change of a 100k index as a small delta",
    async () => {
      const project = await keyedProject();
      const { index, patients } = await indexed100k(project);
      const snapshot = index.serialize();
      const snapshotBytes = await project.keys.saveIndex(project.projectId, snapshot);
      index.markKept();

      // The next sync lists one patient again, with new metadata at revision 1.
      const [first] = patients.rows;
      if (!first) throw new Error("no patients");
      const changed = row(
        project,
        { kind: "patient", pseudonym: "P-RENAMED" },
        { id: first.id, revision: 1 },
      );
      const updated = { ...first, encMeta: changed.encMeta, updatedAt: new Date().toISOString() };
      const opened = await project.keys.openRows(project.projectId, "patient", [changed]);
      index.apply("patient", [updated], opened);
      const delta = index.takeDelta();
      if (!delta) throw new Error("no delta");
      const deltaBytes = await project.keys.saveIndexDelta(project.projectId, delta);
      console.info(
        `index cache: snapshot of 100k rows ${snapshotBytes} bytes, one-row delta ${deltaBytes} bytes`,
      );
      expect(typeof deltaBytes).toBe("number");
      expect(deltaBytes as number).toBeLessThan(1000);

      const kept = await project.keys.loadIndex(project.projectId);
      const restored = kept && ProjectIndex.deserialize(kept.snapshot);
      expect(kept?.deltas).toHaveLength(1);
      for (const part of kept?.deltas ?? []) expect(restored?.applyDelta(part)).toBe(true);
      expect(restored?.patients.get(first.id)?.meta.pseudonym).toBe("P-RENAMED");
      expect(restored?.patients.size).toBe(20_000);
    },
    300_000,
  );
});
