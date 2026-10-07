// @vitest-environment node
import "fake-indexeddb/auto";
import { ready, replayLog, uuidv7 } from "@yggdrasil/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { member, ProjectLog, person, rejection, sync, worker } from "./testing.ts";

// Setting a project up from its creator's worker: the genesis record, epoch 1 and the manifest
// record; and the encrypted draft store (specs/ygg1 §10.2). `ProjectLog` plays the server.

beforeAll(ready);

/** A project shell whose creator is the worker under test, with the genesis record posted. */
async function creator() {
  const { keys, bundle } = await member();
  const log = new ProjectLog(uuidv7(), person());
  await log.push(await keys.signGenesis(log.projectId));
  return { keys, bundle, log };
}

describe("project setup", () => {
  it("starts the log with the creator's keys and refuses a second genesis", async () => {
    const { keys, bundle, log } = await creator();
    const state = await replayLog(log.projectId, log.entries);
    const creatorKeys = state.members.get(bundle.userId);
    expect(creatorKeys?.x25519).toEqual(bundle.x25519);
    expect(creatorKeys?.ed25519).toEqual(bundle.ed25519);
    expect((await keys.signGenesis(uuidv7())).signer).toBe(bundle.userId);

    const status = await sync(keys, log);
    expect(status.alert).toBeNull();
    expect((await rejection(keys.signGenesis(log.projectId))).code).toBe("record-refused");
  });

  it("creates epoch 1 wrapped to the log's members, once", async () => {
    const { keys, bundle, log } = await creator();
    expect((await rejection(keys.createFirstEpoch(log.projectId))).code).toBe("log-unverified");
    await sync(keys, log);
    const first = await keys.createFirstEpoch(log.projectId);
    expect(first.wraps.map((wrap) => wrap.recipientId)).toEqual([bundle.userId]);
    await log.push(first.record);
    const status = await sync(keys, log);
    expect(status.alert === null && status.epoch).toBe(1);

    const wrap = first.wraps[0];
    if (!wrap) throw new Error("no wrap");
    expect(await keys.openWrap(log.projectId, { epoch: 1, key: wrap.key, chain: [] })).toEqual([1]);
    const object = { context: { type: "project-text" }, objectId: uuidv7() } as const;
    const { epoch, sealed } = await keys.sealSmall(log.projectId, object, new Uint8Array([7]));
    expect(epoch).toBe(1);
    expect(await keys.openSmall(log.projectId, 1, object, sealed)).toEqual(new Uint8Array([7]));
    expect((await rejection(keys.createFirstEpoch(log.projectId))).code).toBe("record-refused");
  });

  it("signs a manifest record on the head", async () => {
    const { keys, log } = await creator();
    await sync(keys, log);
    const sha256 = new Uint8Array(32).fill(9);
    await log.push(
      await keys.signLogRecord(log.projectId, { type: "manifest", version: 1, sha256 }),
    );
    const state = await replayLog(log.projectId, log.entries);
    expect(state.head.seq).toBe(2);
  });
});

describe("drafts", () => {
  it("are stored encrypted, per identity, until deleted", async () => {
    const { keys, bundle } = await member();
    const projectId = uuidv7();
    expect(await keys.loadDraft(projectId)).toBeNull();
    const text = '{"manifest":"Glioma follow-up"}';
    await keys.saveDraft(projectId, text);
    expect(await keys.loadDraft(projectId)).toBe(text);

    const raw = await new Promise<unknown>((resolve, reject) => {
      const open = indexedDB.open("ygg-drafts");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const get = open.result
          .transaction("entries")
          .objectStore("entries")
          .get([bundle.userId, projectId]);
        get.onsuccess = () => resolve(get.result);
        open.result.close();
      };
    });
    expect(Object.keys(raw as object).sort()).toEqual(["enc", "id", "userId"]);
    expect(new TextDecoder().decode((raw as { enc: Uint8Array }).enc)).not.toContain("Glioma");

    // A new identity of the same account (after a reset) reads nothing.
    const other = worker();
    await other.startSetup(bundle.userId);
    await other.finishSetup({ trustDevice: false, recovery: true });
    expect(await other.loadDraft(projectId)).toBeNull();

    await keys.lock();
    expect((await rejection(keys.loadDraft(projectId))).code).toBe("locked");
    await keys.unlock(bundle, { kind: "device" });
    expect(await keys.loadDraft(projectId)).toBe(text);
    await keys.deleteDraft(projectId);
    expect(await keys.loadDraft(projectId)).toBeNull();
  });
});
