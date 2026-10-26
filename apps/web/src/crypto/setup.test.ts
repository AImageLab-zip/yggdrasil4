// @vitest-environment node
import "fake-indexeddb/auto";
import {
  generateIdentity,
  openKey,
  publicKeyOf,
  ready,
  replayLog,
  sealSmallObject,
  uuidv7,
} from "@yggdrasil/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { DRAFT_KINDS, draftStore, LEGACY_DRAFT_KINDS, legacyKindOf } from "./drafts.ts";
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

  it("wraps every epoch to the escrow key of an open project's log, and only then", async () => {
    const { keys, log } = await creator();
    await sync(keys, log);
    const plain = await keys.createFirstEpoch(log.projectId);
    expect(plain.escrow).toBeNull();

    const escrow = generateIdentity().x25519;
    await log.push(await keys.signEscrow(log.projectId, escrow.publicKey));
    const status = await sync(keys, log);
    expect(status.alert === null && status.open).toBe(true);
    const first = await keys.createFirstEpoch(log.projectId);
    if (!first.escrow) throw new Error("no escrow wrap");
    await log.push(first.record);
    const state = await replayLog(log.projectId, log.entries);
    const opened = await openKey(escrow.privateKey, first.escrow, {
      purpose: "bound-epoch-key",
      subjectId: log.projectId,
      epoch: 1,
      root: state.root,
    });
    expect(publicKeyOf(opened)).toEqual(state.epochs.get(1)?.publicKey);
    await sync(keys, log);
    // A keyed project never becomes open.
    expect((await rejection(keys.signEscrow(log.projectId, escrow.publicKey))).code).toBe(
      "record-refused",
    );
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
  it("are stored encrypted, per identity and kind, until deleted", async () => {
    const { keys, bundle } = await member();
    const projectId = uuidv7();
    expect(await keys.loadDraft("manifest", projectId)).toBeNull();
    const text = '{"manifest":"Glioma follow-up"}';
    await keys.saveDraft("manifest", projectId, text);
    expect(await keys.loadDraft("manifest", projectId)).toBe(text);
    // Another kind of the same project is another draft.
    expect(await keys.loadDraft("basics", projectId)).toBeNull();

    const raw = await rawDraft(bundle.userId, `manifest:${projectId}`);
    expect(Object.keys(raw as object).sort()).toEqual(["enc", "id", "userId"]);
    expect(new TextDecoder().decode((raw as { enc: Uint8Array }).enc)).not.toContain("Glioma");

    await keys.lock();
    expect((await rejection(keys.loadDraft("manifest", projectId))).code).toBe("locked");
    await keys.unlock(bundle, { kind: "device" });
    expect(await keys.loadDraft("manifest", projectId)).toBe(text);

    // A new identity of the same account (after starting over) reads nothing.
    const other = worker();
    await other.startOver(bundle.userId);
    expect(await other.loadDraft("manifest", projectId)).toBeNull();

    await keys.deleteDraft("manifest", projectId);
    expect(await keys.loadDraft("manifest", projectId)).toBeNull();
  });

  it("keeps kinds apart whatever project IDs the server chooses (R1-L11)", async () => {
    // The reviewer's case: the operator gives project Y the ID of X with the last byte XORed by
    // 0x71 ^ 0xb5, so that Y's Basics draft and X's kept upload had one storage ID.
    const store = draftStore(new Uint8Array(32).fill(7), uuidv7());
    const x = "01928f3e-7b1a-7c2d-8e4f-a1b2c3d4e5f6";
    const y = `${x.slice(0, -2)}${(0xf6 ^ 0x71 ^ 0xb5).toString(16).padStart(2, "0")}`;
    const kept = JSON.stringify({ v: 1, patients: [], mapping: [["MRN-1", "P-1"]], run: { v: 1 } });
    await store.write("upload", x, kept);
    expect(await store.read("basics", y)).toBeNull();
    await store.write("basics", y, JSON.stringify({ format: 1, fields: {} }));
    await store.remove("basics", y);
    expect(await store.read("upload", x)).toBe(kept);
    // Any project ID, the user's own and the other kinds' included: one draft each.
    for (const kind of DRAFT_KINDS) {
      for (const id of [x, y])
        expect(await store.read(kind, id)).toBe(kind === "upload" && id === x ? kept : null);
    }
  });

  it("reads only a draft of the kind asked for, whatever the storage key holds", async () => {
    const userId = uuidv7();
    const key = new Uint8Array(32).fill(9);
    const store = draftStore(key, userId);
    const projectId = uuidv7();
    await store.write("upload", projectId, "{}");
    // An entry of another kind put under this kind's storage key does not read as this kind.
    const raw = (await rawDraft(userId, `upload:${projectId}`)) as { enc: Uint8Array };
    await putRawDraft({ userId, id: `basics:${projectId}`, enc: raw.enc });
    expect(await store.read("basics", projectId)).toBeNull();
    expect(await store.read("upload", projectId)).toBe("{}");
  });

  it("moves the drafts of the earlier layout to their kind, by what they hold (R1-L11)", async () => {
    const userId = uuidv7();
    const key = new Uint8Array(32).fill(11);
    const projectId = "01928f3e-7b1a-7c2d-8e4f-a1b2c3d4e5f6";
    const masked = (mask: number) =>
      `${projectId.slice(0, -2)}${(0xf6 ^ mask).toString(16).padStart(2, "0")}`;
    const texts = {
      manifest: JSON.stringify({ format: 1, manifest: "{}" }),
      basics: JSON.stringify({ format: 1, fields: { title: { value: "t", base: "" } } }),
      upload: JSON.stringify({ v: 1, patients: [], mapping: [], run: { v: 1 } }),
      "export-form": JSON.stringify({ v: 1, worker: "", destination: "host" }),
      descriptors: JSON.stringify({ v: 1, descriptors: [] }),
    } as const;
    const legacy = {
      manifest: projectId,
      basics: masked(0xb5),
      upload: masked(0x71),
      "export-form": masked(0x5e),
      descriptors: masked(0x3c),
    };
    for (const kind of LEGACY_DRAFT_KINDS) {
      const enc = sealSmallObject(key, new TextEncoder().encode(texts[kind]), {
        type: "draft-store",
        objectId: legacy[kind],
      });
      await putRawDraft({ userId, id: legacy[kind], enc });
    }
    // A draft another identity sealed stays where it is, unread.
    const foreign = sealSmallObject(new Uint8Array(32), new TextEncoder().encode(texts.upload), {
      type: "draft-store",
      objectId: masked(0x01),
    });
    await putRawDraft({ userId, id: masked(0x01), enc: foreign });

    const store = draftStore(key, userId);
    for (const kind of LEGACY_DRAFT_KINDS) {
      expect(await store.read(kind, projectId)).toBe(texts[kind]);
    }
    for (const kind of LEGACY_DRAFT_KINDS) {
      expect(await rawDraft(userId, legacy[kind])).toBeUndefined();
    }
    expect(await rawDraft(userId, masked(0x01))).toBeDefined();
    expect(legacyKindOf("not json")).toBeUndefined();
  });
});

function draftsDb<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open("ygg-drafts");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const request = run(open.result.transaction("entries", mode).objectStore("entries"));
      request.onsuccess = () => resolve(request.result as T);
      request.onerror = () => reject(request.error);
      open.result.close();
    };
  });
}

const rawDraft = (userId: string, id: string) =>
  draftsDb<unknown>("readonly", (s) => s.get([userId, id]));
const putRawDraft = (entry: { userId: string; id: string; enc: Uint8Array }) =>
  draftsDb<unknown>("readwrite", (s) => s.put(entry));
