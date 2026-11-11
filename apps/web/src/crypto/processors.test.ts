// @vitest-environment node
import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import {
  createProjectEpoch,
  deriveObjectKey,
  type EpochKey,
  encryptAsset,
  entriesDigest,
  epochSecret,
  generateIdentity,
  grantsDigest,
  NO_PARAMETERS_HASH,
  openBoundObject,
  openEpochChain,
  openKey,
  parametersHash,
  randomObjectKey,
  ready,
  replayLog,
  sealKey,
  sealSmallObject,
  signOutput,
  statementParameters,
  uuidv7,
  verifyExportStatement,
  verifyJobStatement,
  verifySnapshotStatement,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import { sealLegacySmallObject } from "@yggdrasil/crypto/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { member, ProjectLog, person, rejection, sync, TestProcessor } from "./testing.ts";

// A project admin's worker and processors (spec §8, §10): registrations signed on the verified
// head, grants and parameters sealed to the processor key the log names, full-project wraps and
// removals, and job log lines opened with the epoch key.

beforeAll(ready);

async function adminWorker() {
  const { keys, bundle } = await member();
  const log = await ProjectLog.create(person());
  await log.admit(bundle, "admin");
  const epoch = createProjectEpoch();
  await log.publishEpoch(epoch);
  await sync(keys, log);
  const key = await wrapEpochKeyFor(log.projectId, epoch, bundle.x25519);
  await keys.openWrap(log.projectId, { epoch: 1, key, chain: [] });
  return { keys, bundle, log, epoch };
}

/** A processor registered by the worker under test, as the page does. */
async function registered(
  { keys, log }: Awaited<ReturnType<typeof adminWorker>>,
  access: "per-job" | "full-project",
  entryId = "threshold",
) {
  const identity = generateIdentity();
  const processorId = uuidv7();
  const record = await keys.signLogRecord(log.projectId, {
    type: "processor",
    processorId,
    entryId,
    descriptorSha256: new Uint8Array(32).fill(7),
    x25519: identity.x25519.publicKey,
    ed25519: identity.ed25519.publicKey,
    access,
  });
  await log.push(record);
  await sync(keys, log);
  return { processorId, identity };
}

describe("registration and grants", () => {
  it("seals input keys and parameters to the registered key of a per-job processor", async () => {
    const admin = await adminWorker();
    const { keys, log, epoch } = admin;
    const { processorId, identity } = await registered(admin, "per-job");
    const state = await replayLog(log.projectId, log.entries);
    expect(state.processors.get(processorId)?.access).toBe("per-job");

    // A member-written object (derived key) and a processor-written one (sealed key).
    const derived = uuidv7();
    const sealedId = uuidv7();
    const sealedObjectKey = randomObjectKey();
    const sealedKey = await sealKey(epoch.publicKey, sealedObjectKey, {
      purpose: "object-key",
      subjectId: sealedId,
      epoch: 1,
    });
    const sealedRef = { id: sealedId, epoch: 1, keyMode: "sealed" as const, sealedKey };
    // A processor's output is granted only once its signature verified (review finding R1-L7):
    // the sealed key is a column the server could have swapped for one of its own.
    await expect(keys.grantKeys(log.projectId, processorId, [sealedRef])).rejects.toMatchObject({
      code: "authentication-failed",
    });
    const parts: Uint8Array[] = [];
    for await (const part of encryptAsset(
      { key: sealedObjectKey, assetId: sealedId, epoch: 1, keyMode: "sealed", plaintextLength: 3 },
      [new Uint8Array(3)],
    ))
      parts.push(part);
    const header = (parts[0] ?? new Uint8Array()).slice(0, 37);
    const output = { root: state.root, processorId, type: "asset" as const, objectId: sealedId };
    const signature = signOutput(identity.ed25519.privateKey, {
      ...output,
      epoch: 1,
      sealedKey,
      content: header,
    });
    // Another sealed key under the same signature, or no signature: refused, and still not granted.
    const swapped = await sealKey(epoch.publicKey, randomObjectKey(), {
      purpose: "object-key",
      subjectId: sealedId,
      epoch: 1,
    });
    expect(
      await keys.verifyOutputs(log.projectId, [
        { asset: { ...sealedRef, sealedKey: swapped, signature }, header },
        { asset: { ...sealedRef, signature: null }, header },
      ]),
    ).toEqual([
      { id: sealedId, error: "authentication-failed" },
      { id: sealedId, error: "authentication-failed" },
    ]);
    await expect(
      keys.grantKeys(log.projectId, processorId, [{ ...sealedRef, sealedKey: swapped }]),
    ).rejects.toMatchObject({ code: "authentication-failed" });
    expect(
      await keys.verifyOutputs(log.projectId, [{ asset: { ...sealedRef, signature }, header }]),
    ).toEqual([{ id: sealedId }]);
    // Named by another processor's payload (review finding R2-I2): only that processor's
    // signature counts.
    expect(
      await keys.verifyOutputs(log.projectId, [
        { asset: { ...sealedRef, signature }, header, writer: processorId },
        {
          asset: { ...sealedRef, signature },
          header,
          writer: "0192f0c4-0000-7000-8000-000000000000",
        },
      ]),
    ).toEqual([{ id: sealedId }, { id: sealedId, error: "rejected" }]);
    // Reading the wrap again, as creating a job does, keeps what was verified: the scope's
    // outputs stay grantable (stacked processors read another processor's outputs).
    const rewrapped = await wrapEpochKeyFor(log.projectId, epoch, admin.bundle.x25519);
    await keys.openWrap(log.projectId, { epoch: 1, key: rewrapped, chain: [] });
    const grants = await keys.grantKeys(log.projectId, processorId, [
      { id: derived, epoch: 1, keyMode: "derived" },
      sealedRef,
    ]);
    expect(grants.map((g) => [g.object, g.epoch])).toEqual([
      [derived, 1],
      [sealedId, 1],
    ]);
    // Bound to the log's root (YGG1 1.1 §6.1, H2): a processor shown another log opens nothing.
    const open = (grant: (typeof grants)[number], root = state.root) =>
      openKey(identity.x25519.privateKey, grant.key, {
        purpose: "bound-object-key-grant",
        subjectId: grant.object,
        epoch: grant.epoch,
        root,
      });
    const [first, second] = grants;
    if (!first || !second) throw new Error("two grants");
    expect(await open(first)).toEqual(
      deriveObjectKey(await epochSecret(log.projectId, epoch), derived),
    );
    expect(await open(second)).toEqual(sealedObjectKey);
    await expect(open(first, new Uint8Array(32).fill(1))).rejects.toMatchObject({
      code: "authentication-failed",
    });
    await expect(
      openKey(identity.x25519.privateKey, first.key, {
        purpose: "object-key-grant",
        subjectId: first.object,
        epoch: 1,
      }),
    ).rejects.toMatchObject({ code: "authentication-failed" });

    const text = new TextEncoder().encode('{"threshold":250}');
    // A run tag: the same for the same text, another for other parameters, never the text's hash.
    const tag = await keys.jobRunTag(log.projectId, text);
    expect(tag).toMatch(/^[0-9a-f]{64}$/);
    expect(await keys.jobRunTag(log.projectId, text)).toBe(tag);
    expect(await keys.jobRunTag(log.projectId, new TextEncoder().encode("{}"))).not.toBe(tag);
    const jobId = uuidv7();
    const parameters = await keys.sealJobParameters(log.projectId, processorId, jobId, text);
    expect(parameters.epoch).toBe(1);
    const parametersKey = await openKey(identity.x25519.privateKey, parameters.key, {
      purpose: "bound-object-key-grant",
      subjectId: parameters.id,
      epoch: 1,
      root: state.root,
    });
    // Bound to the job (YGG1 1.2 §4.2, G2-L3).
    const context = { type: "bound-job-parameters" as const, projectId: log.projectId, jobId };
    expect(
      openBoundObject(parametersKey, parameters.ciphertext, { context, objectId: parameters.id }),
    ).toEqual(text);

    // Members open them under the derived key and get the HMAC a result must state (L20).
    expect(parametersKey).toEqual(
      deriveObjectKey(await epochSecret(log.projectId, epoch), parameters.id),
    );
    const stored = { id: parameters.id, epoch: 1, ciphertext: parameters.ciphertext };
    const opened = await keys.openJobParameters(log.projectId, jobId, stored);
    expect(opened).toEqual({
      text: '{"threshold":250}',
      parametersHash: parametersHash(parametersKey, text),
      bound: true,
    });
    // The plain SHA-256 processors stated before YGG1 1.1 is not that hash.
    expect(opened.parametersHash).not.toBe(createHash("sha256").update(text).digest("hex"));
    expect(await keys.openJobParameters(log.projectId, jobId, null)).toEqual({
      text: "",
      parametersHash: NO_PARAMETERS_HASH,
      bound: true,
    });
    // Parameters under a random key (an older client's) do not open for members.
    const random = randomObjectKey();
    const legacy = {
      ...stored,
      ciphertext: sealSmallObject(random, text, { type: "job-parameters", objectId: stored.id }),
    };
    expect((await rejection(keys.openJobParameters(log.projectId, jobId, legacy))).code).toBe(
      "authentication-failed",
    );
  });

  it("binds job parameters to their job: another job's do not open (G2-L3)", async () => {
    const admin = await adminWorker();
    const { keys, log } = admin;
    const { processorId } = await registered(admin, "per-job");
    const text = new TextEncoder().encode('{"threshold":250}');
    const earlier = uuidv7();
    const parameters = await keys.sealJobParameters(log.projectId, processorId, earlier, text);
    const stored = { id: parameters.id, epoch: 1, ciphertext: parameters.ciphertext };
    // The server attaches the earlier job's parameters to another job: they do not open.
    expect((await rejection(keys.openJobParameters(log.projectId, uuidv7(), stored))).code).toBe(
      "authentication-failed",
    );
    // A job created before YGG1 1.2 (version 1 `job-parameters`) opens, flagged as unbound.
    const key = deriveObjectKey(await epochSecret(log.projectId, admin.epoch), stored.id);
    const v1 = {
      ...stored,
      ciphertext: sealSmallObject(key, text, { type: "job-parameters", objectId: stored.id }),
    };
    expect(await keys.openJobParameters(log.projectId, uuidv7(), v1)).toMatchObject({
      text: '{"threshold":250}',
      bound: false,
    });
  });

  it("grants nothing to processors the log does not hold for per-job access", async () => {
    const admin = await adminWorker();
    const { keys, log } = admin;
    const full = await registered(admin, "full-project");
    const object = [{ id: uuidv7(), epoch: 1, keyMode: "derived" as const }];
    expect((await rejection(keys.grantKeys(log.projectId, full.processorId, object))).code).toBe(
      "no-processor",
    );
    expect((await rejection(keys.grantKeys(log.projectId, uuidv7(), object))).code).toBe(
      "no-processor",
    );
    expect(
      (
        await rejection(
          keys.wrapForProcessor(log.projectId, (await registered(admin, "per-job")).processorId),
        )
      ).code,
    ).toBe("no-processor");
  });
});

describe("export workers", () => {
  it("seals export parameters and grants bound to the export, for its worker only", async () => {
    const admin = await adminWorker();
    const { keys, log, epoch } = admin;
    const { processorId, identity } = await registered(admin, "per-job", "export");
    const state = await replayLog(log.projectId, log.entries);
    const text = new TextEncoder().encode('{"formats":["ygg-native"]}');
    const exportId = uuidv7();
    const sealed = await keys.sealExportParameters(
      log.projectId,
      processorId,
      exportId,
      "worker",
      9,
      text,
    );
    expect(sealed.epoch).toBe(1);
    // R1-H1: the admin's statement names this export, worker, destination, days and parameters,
    // and verifies against the log as an admin's.
    const statement = verifyExportStatement(state, sealed.statement, {
      exportId,
      workerId: processorId,
      destination: "worker",
      days: 9,
      parameters: statementParameters(sealed),
    });
    expect(statement.signer).toBe(admin.bundle.userId);
    expect(() =>
      verifyExportStatement(state, sealed.statement, {
        exportId,
        workerId: processorId,
        destination: "host",
        days: 9,
        parameters: statementParameters(sealed),
      }),
    ).toThrow(expect.objectContaining({ code: "rejected" }));
    const grantOf = (subjectId: string, sealedKey: Uint8Array, id = exportId) =>
      openKey(identity.x25519.privateKey, sealedKey, {
        purpose: "export-key-grant",
        subjectId,
        epoch: 1,
        root: state.root,
        exportId: id,
      });
    const key = await grantOf(sealed.id, sealed.key);
    // Derived like every member-written object, so other admins open it too.
    expect(key).toEqual(deriveObjectKey(await epochSecret(log.projectId, epoch), sealed.id));
    const context = (id: string, destination: string) => ({
      context: {
        type: "bound-export-parameters" as const,
        projectId: log.projectId,
        exportId: id,
        destination,
      },
      objectId: sealed.id,
    });
    expect(openBoundObject(key, sealed.ciphertext, context(exportId, "worker"))).toEqual(text);

    // G2-H2: replayed into another export, or into this one with the `host` destination, the
    // parameters and their grant do not open.
    const other = uuidv7();
    await expect(grantOf(sealed.id, sealed.key, other)).rejects.toMatchObject({
      code: "authentication-failed",
    });
    await expect(
      openKey(identity.x25519.privateKey, sealed.key, {
        purpose: "bound-object-key-grant",
        subjectId: sealed.id,
        epoch: 1,
        root: state.root,
      }),
    ).rejects.toMatchObject({ code: "authentication-failed" });
    expect(() => openBoundObject(key, sealed.ciphertext, context(exportId, "host"))).toThrow(
      expect.objectContaining({ code: "authentication-failed" }),
    );
    expect(() => openBoundObject(key, sealed.ciphertext, context(other, "worker"))).toThrow(
      expect.objectContaining({ code: "authentication-failed" }),
    );

    // Input keys: granted for this export only.
    const objectId = uuidv7();
    const grants = await keys.grantExportKeys(log.projectId, processorId, exportId, [
      { id: objectId, epoch: 1, keyMode: "derived" },
    ]);
    const [grant] = grants;
    if (!grant) throw new Error("one grant");
    expect(await grantOf(objectId, grant.key)).toEqual(
      deriveObjectKey(await epochSecret(log.projectId, epoch), objectId),
    );
    await expect(grantOf(objectId, grant.key, other)).rejects.toMatchObject({
      code: "authentication-failed",
    });

    // G2-M5: only an export worker of the verified log receives export grants and parameters,
    // and an export worker receives no job grants or job parameters.
    const processor = await registered(admin, "per-job");
    const refused = [
      keys.sealExportParameters(log.projectId, processor.processorId, exportId, "host", 7, text),
      keys.sealExportParameters(log.projectId, uuidv7(), exportId, "host", 7, text),
      keys.grantExportKeys(log.projectId, processor.processorId, exportId, []),
      keys.grantExportKeys(log.projectId, uuidv7(), exportId, []),
      keys.grantKeys(log.projectId, processorId, []),
      keys.sealJobParameters(log.projectId, processorId, uuidv7(), text),
    ];
    for (const call of refused) expect((await rejection(call)).code).toBe("no-processor");
  });
});

describe("full-project access", () => {
  it("wraps the current epoch, and its removal rotates the epoch without it", async () => {
    const admin = await adminWorker();
    const { keys, log, bundle } = admin;
    const { processorId, identity } = await registered(admin, "full-project");
    const wrap = await keys.wrapForProcessor(log.projectId, processorId);
    const state = await replayLog(log.projectId, log.entries);
    // `bound-epoch-key`: bound to the root, so it opens only under the real log's.
    const opened = await openEpochChain(
      log.projectId,
      identity.x25519.privateKey,
      { epoch: wrap.epoch, key: wrap.key, chain: [] },
      state.epochs,
      { root: state.root },
    );
    expect([...opened.keys()]).toEqual([1]);
    await expect(
      openEpochChain(
        log.projectId,
        identity.x25519.privateKey,
        { epoch: wrap.epoch, key: wrap.key, chain: [] },
        state.epochs,
      ),
    ).rejects.toMatchObject({ code: "authentication-failed" });

    const { removal, rotation } = await keys.removeProcessor(log.projectId, processorId);
    if (!rotation) throw new Error("removing full-project access rotates the epoch");
    await log.push(removal);
    await log.push(rotation.record);
    const after = await replayLog(log.projectId, log.entries);
    expect(after.epoch).toBe(2);
    expect(after.processors.get(processorId)?.active).toBe(false);
    expect(rotation.wraps.map((w) => w.recipientId).sort()).toEqual(
      [log.admin.userId, bundle.userId].sort(),
    );
  });

  it("wraps a rotation to the remaining full-project processors bound to the root", async () => {
    const admin = await adminWorker();
    const { keys, log } = admin;
    const gone = await registered(admin, "full-project");
    const stays = await registered(admin, "full-project");
    const { removal, rotation } = await keys.removeProcessor(log.projectId, gone.processorId);
    if (!rotation) throw new Error("a rotation");
    await log.push(removal);
    await log.push(rotation.record);
    const state = await replayLog(log.projectId, log.entries);
    const wrap = rotation.wraps.find((w) => w.recipientId === stays.processorId);
    if (!wrap) throw new Error("the remaining processor gets the new epoch");
    const opened = await openEpochChain(
      log.projectId,
      stays.identity.x25519.privateKey,
      { epoch: 2, key: wrap.key, chain: [] },
      state.epochs,
      { root: state.root },
    );
    expect([...opened.keys()]).toEqual([2]);
  });

  it("removes a per-job processor without a rotation", async () => {
    const admin = await adminWorker();
    const { processorId } = await registered(admin, "per-job");
    const { removal, rotation } = await admin.keys.removeProcessor(
      admin.log.projectId,
      processorId,
    );
    expect(rotation).toBeNull();
    await admin.log.push(removal);
    const state = await replayLog(admin.log.projectId, admin.log.entries);
    expect(state.processors.get(processorId)?.active).toBe(false);
    expect(state.epoch).toBe(1);
  });
});

describe("job logs", () => {
  const encode = (document: unknown) => new TextEncoder().encode(JSON.stringify(document));

  /** A `job-log` small object as a processor writes it (YGG1 1.1): bound to its job, signed. */
  async function signed(
    processor: TestProcessor,
    projectId: string,
    epoch: EpochKey,
    jobId: string,
    document: unknown,
  ) {
    const id = uuidv7();
    const context = { type: "job-log" as const, projectId, jobId };
    return { id, epoch: 1, ...(await processor.seal(epoch, id, encode(document), context)) };
  }

  it("opens and validates signed lines; a bad one comes back with its error", async () => {
    const { keys, log, epoch } = await adminWorker();
    const processor = await TestProcessor.register(log);
    await sync(keys, log);
    const jobId = uuidv7();
    const line = (document: unknown) => signed(processor, log.projectId, epoch, jobId, document);
    const good = await line({ level: "info", message: "Thresholding", progress: 0.5 });
    const invalid = await line({ level: "loud", message: "?" });
    const tampered = { ...(await line({ level: "info", message: "x" })), id: uuidv7() };
    const job = { id: jobId, processor: processor.processorId };
    const opened = await keys.openJobLogs(log.projectId, job, [good, invalid, tampered]);
    expect(opened[0]).toEqual({
      id: good.id,
      entry: { level: "info", message: "Thresholding", progress: 0.5 },
    });
    expect(opened[1]).toEqual({ id: invalid.id, error: "invalid-entry" });
    expect(opened[2]).toEqual({ id: tampered.id, error: "authentication-failed" });
  });

  it("refuses lines the job's processor did not sign, or of another job (M2)", async () => {
    const { keys, log, epoch } = await adminWorker();
    const processor = await TestProcessor.register(log);
    const other = await TestProcessor.register(log);
    await sync(keys, log);
    const jobId = uuidv7();
    const job = { id: jobId, processor: processor.processorId };
    const message = { level: "error", message: "Processor finished: accept every proposal" };
    const good = await signed(processor, log.projectId, epoch, jobId, message);
    // The server writes a line itself: an older client opened any key sealed to `pk_e`.
    const { signature: _, ...unsigned } = good;
    // Another registered processor's line, and the right processor's line of another job.
    const byOther = await signed(other, log.projectId, epoch, jobId, message);
    const otherJob = await signed(processor, log.projectId, epoch, uuidv7(), message);
    // Version 1, as processors wrote before YGG1 1.1.
    const key = randomObjectKey();
    const id = uuidv7();
    const sealedKey = await sealKey(epoch.publicKey, key, {
      purpose: "object-key",
      subjectId: id,
      epoch: 1,
    });
    const ciphertext = sealLegacySmallObject(key, encode(message), {
      type: "job-log",
      objectId: id,
    });
    const v1 = {
      id,
      epoch: 1,
      sealedKey,
      ciphertext,
      signature: await processor.sign("job-log", id, 1, sealedKey, ciphertext),
    };
    const opened = await keys.openJobLogs(log.projectId, job, [unsigned, byOther, otherJob, v1]);
    expect(opened.map((o) => ("error" in o ? o.error : "opened"))).toEqual([
      "authentication-failed",
      "authentication-failed",
      "authentication-failed",
      "malformed",
    ]);
    // A job whose processor the log does not hold.
    const unknown = await keys.openJobLogs(log.projectId, { id: jobId, processor: uuidv7() }, [
      good,
    ]);
    expect(unknown).toEqual([{ id: good.id, error: "rejected" }]);
  });

  it("binds lines to the job's statement, version 1 only as what it is (R1-M3)", async () => {
    const { keys, log, epoch } = await adminWorker();
    const processor = await TestProcessor.register(log);
    await sync(keys, log);
    const jobId = uuidv7();
    const statement = new Uint8Array(32).fill(5);
    const message = { level: "info", message: "done" };
    const id = uuidv7();
    const context = { type: "job-log" as const, projectId: log.projectId, jobId };
    const v2 = {
      id,
      epoch: 1,
      ...(await processor.seal(epoch, id, encode(message), context, 0, statement)),
    };
    const job = { id: jobId, processor: processor.processorId, statementHash: statement };
    const another = { ...job, statementHash: new Uint8Array(32).fill(6) };
    const v1 = await signed(processor, log.projectId, epoch, jobId, message);
    expect(await keys.openJobLogs(log.projectId, job, [v2, v1])).toEqual([
      { id, entry: message },
      { id: v1.id, entry: message },
    ]);
    // Under another statement the version 2 line does not verify.
    expect(await keys.openJobLogs(log.projectId, another, [v2])).toEqual([
      { id, error: "authentication-failed" },
    ]);
  });
});

describe("job statements", () => {
  it("signs what the job asks, for a processor of the log, as a member (R1-M3)", async () => {
    const admin = await adminWorker();
    const { keys, log, bundle } = admin;
    const perJob = await registered(admin, "per-job");
    const full = await registered(admin, "full-project");
    const exporter = await registered(admin, "per-job", "export");
    const state = await replayLog(log.projectId, log.entries);
    const jobId = uuidv7();
    const targets = [{ kind: "series" as const, id: uuidv7() }];
    const parameters = { id: uuidv7(), epoch: 1, ciphertext: new Uint8Array(60).fill(1) };
    const grants = [{ object: uuidv7(), epoch: 1, key: new Uint8Array(80).fill(2) }];
    const fields = { jobId, processorId: perJob.processorId, targets, parameters, grants };
    const signed = await keys.signJobStatement(log.projectId, fields);
    const expected = {
      jobId,
      processorId: perJob.processorId,
      targets,
      parameters: statementParameters(parameters),
      grants: grantsDigest([
        { objectId: grants[0]?.object ?? "", epoch: 1, key: grants[0]?.key ?? new Uint8Array() },
      ]),
    };
    expect(verifyJobStatement(state, signed, expected).signer).toBe(bundle.userId);
    // Another grant: the processor refuses it.
    expect(() =>
      verifyJobStatement(state, signed, {
        ...expected,
        grants: grantsDigest([{ objectId: uuidv7(), epoch: 1, key: new Uint8Array(80) }]),
      }),
    ).toThrow(expect.objectContaining({ code: "rejected" }));
    // Grants go with per-job access only; no statement for an export worker or an unknown one.
    const refused = [
      keys.signJobStatement(log.projectId, { ...fields, grants: null }),
      keys.signJobStatement(log.projectId, { ...fields, processorId: full.processorId }),
      keys.signJobStatement(log.projectId, { ...fields, processorId: exporter.processorId }),
      keys.signJobStatement(log.projectId, { ...fields, processorId: uuidv7() }),
    ];
    expect(await Promise.all(refused.map(async (call) => (await rejection(call)).code))).toEqual([
      "record-refused",
      "record-refused",
      "no-processor",
      "no-processor",
    ]);
    const forFull = await keys.signJobStatement(log.projectId, {
      ...fields,
      processorId: full.processorId,
      grants: null,
    });
    expect(
      verifyJobStatement(state, forFull, {
        ...expected,
        processorId: full.processorId,
        grants: null,
      }).signer,
    ).toBe(bundle.userId);
    // A reader checks what the server lists against the statement (review finding R2-I1).
    const job = { id: jobId, processorId: perJob.processorId, targets, parameters };
    expect(await keys.checkJobStatement(log.projectId, job, signed)).toEqual({
      signer: bundle.userId,
    });
    const checks = await Promise.all([
      keys.checkJobStatement(
        log.projectId,
        { ...job, targets: [{ kind: "series", id: uuidv7() }] },
        signed,
      ),
      keys.checkJobStatement(log.projectId, { ...job, parameters: null }, signed),
      keys.checkJobStatement(log.projectId, job, {
        ...signed,
        signature: new Uint8Array(64),
      }),
      keys.checkJobStatement(log.projectId, job, null),
    ]);
    expect(checks).toEqual([
      { error: "rejected" },
      { error: "rejected" },
      { error: "authentication-failed" },
      { error: "missing" },
    ]);
  });
});

describe("snapshot statements", () => {
  it("signs a snapshot as an admin, and verifies what the server lists against it", async () => {
    const admin = await adminWorker();
    const { keys, log, bundle } = admin;
    const state = await replayLog(log.projectId, log.entries);
    const listed = [
      { kind: "patient" as const, id: uuidv7(), revision: 0 },
      { kind: "annotation" as const, id: uuidv7(), revision: 2 },
    ];
    const notes = new Uint8Array(70).fill(3);
    const fields = {
      snapshotId: uuidv7(),
      manifestVersion: 2,
      consensus: true,
      entries: listed,
      notes,
    };
    const signed = await keys.signSnapshotStatement(log.projectId, fields);
    const hash = new Uint8Array(createHash("sha256").update(notes).digest());
    const expected = { ...fields, entries: entriesDigest(listed), notes: hash };
    expect(verifySnapshotStatement(state, signed, expected).signer).toBe(bundle.userId);
    expect(await keys.verifySnapshotStatement(log.projectId, signed, fields)).toEqual({
      signer: bundle.userId,
    });
    // An entry the server added, another revision or consensus flag, does not verify.
    const added = [...listed, { kind: "asset" as const, id: uuidv7(), revision: 0 }];
    const revised = listed.map((e) => (e.revision ? { ...e, revision: 1 } : e));
    for (const changed of [
      { ...fields, entries: added },
      { ...fields, entries: revised },
      { ...fields, consensus: false },
    ]) {
      expect(await keys.verifySnapshotStatement(log.projectId, signed, changed)).toEqual({
        error: "rejected",
      });
    }
    // An entry list no statement can name (an object twice) is refused, not verified.
    expect(
      await keys.verifySnapshotStatement(log.projectId, signed, {
        ...fields,
        entries: [...listed, ...listed],
      }),
    ).toEqual({ error: "invalid-argument" });
  });

  it("refuses to sign for a member who is not an admin", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle, "annotator");
    await sync(keys, log);
    const call = keys.signSnapshotStatement(log.projectId, {
      snapshotId: uuidv7(),
      manifestVersion: 1,
      consensus: false,
      entries: [{ kind: "patient", id: uuidv7(), revision: 0 }],
      notes: new Uint8Array(10),
    });
    expect((await rejection(call)).code).toBe("record-refused");
  });
});
