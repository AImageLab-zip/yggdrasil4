// @vitest-environment node
import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import {
  createProjectEpoch,
  deriveObjectKey,
  type EpochKey,
  epochSecret,
  generateIdentity,
  NO_PARAMETERS_HASH,
  openBoundObject,
  openEpochChain,
  openKey,
  openSmallObject,
  parametersHash,
  randomObjectKey,
  ready,
  replayLog,
  sealKey,
  sealSmallObject,
  uuidv7,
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
    const grants = await keys.grantKeys(log.projectId, processorId, [
      { id: derived, epoch: 1, keyMode: "derived" },
      { id: sealedId, epoch: 1, keyMode: "sealed", sealedKey },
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
    const parameters = await keys.sealJobParameters(log.projectId, processorId, text);
    expect(parameters.epoch).toBe(1);
    const parametersKey = await openKey(identity.x25519.privateKey, parameters.key, {
      purpose: "bound-object-key-grant",
      subjectId: parameters.id,
      epoch: 1,
      root: state.root,
    });
    expect(
      openSmallObject(parametersKey, parameters.ciphertext, {
        type: "job-parameters",
        objectId: parameters.id,
      }),
    ).toEqual(text);

    // Members open them under the derived key and get the HMAC a result must state (L20).
    expect(parametersKey).toEqual(
      deriveObjectKey(await epochSecret(log.projectId, epoch), parameters.id),
    );
    const stored = { id: parameters.id, epoch: 1, ciphertext: parameters.ciphertext };
    const opened = await keys.openJobParameters(log.projectId, stored);
    expect(opened).toEqual({
      text: '{"threshold":250}',
      parametersHash: parametersHash(parametersKey, text),
    });
    // The plain SHA-256 processors stated before YGG1 1.1 is not that hash.
    expect(opened.parametersHash).not.toBe(createHash("sha256").update(text).digest("hex"));
    expect(await keys.openJobParameters(log.projectId, null)).toEqual({
      text: "",
      parametersHash: NO_PARAMETERS_HASH,
    });
    // Parameters under a random key (before WP-50) do not open for members.
    const random = randomObjectKey();
    const legacy = {
      ...stored,
      ciphertext: sealSmallObject(random, text, { type: "job-parameters", objectId: stored.id }),
    };
    expect((await rejection(keys.openJobParameters(log.projectId, legacy))).code).toBe(
      "authentication-failed",
    );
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
  it("seals export parameters bound to the project, granted to the export worker", async () => {
    const admin = await adminWorker();
    const { keys, log, epoch } = admin;
    const { processorId, identity } = await registered(admin, "per-job", "export");
    const state = await replayLog(log.projectId, log.entries);
    const text = new TextEncoder().encode('{"formats":["ygg-native"]}');
    const sealed = await keys.sealExportParameters(log.projectId, processorId, text);
    expect(sealed.epoch).toBe(1);
    const key = await openKey(identity.x25519.privateKey, sealed.key, {
      purpose: "bound-object-key-grant",
      subjectId: sealed.id,
      epoch: 1,
      root: state.root,
    });
    // Derived like every member-written object, so other admins open it too.
    expect(key).toEqual(deriveObjectKey(await epochSecret(log.projectId, epoch), sealed.id));
    expect(
      openBoundObject(key, sealed.ciphertext, {
        context: { type: "export-parameters", projectId: log.projectId },
        objectId: sealed.id,
      }),
    ).toEqual(text);
    // Bound to the project: another context does not open it.
    expect(() =>
      openBoundObject(key, sealed.ciphertext, {
        context: { type: "export-link", projectId: log.projectId },
        objectId: sealed.id,
      }),
    ).toThrow();
    // Only an export worker of the verified log receives them.
    const processor = await registered(admin, "per-job");
    expect(
      (await rejection(keys.sealExportParameters(log.projectId, processor.processorId, text))).code,
    ).toBe("no-processor");
    expect((await rejection(keys.sealExportParameters(log.projectId, uuidv7(), text))).code).toBe(
      "no-processor",
    );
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
    // The server writes a line itself: before WP-49 any key sealed to `pk_e` opened.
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
});
