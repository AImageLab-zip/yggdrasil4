// @vitest-environment node
import "fake-indexeddb/auto";
import {
  createProjectEpoch,
  deriveObjectKey,
  epochSecret,
  generateIdentity,
  openBoundObject,
  ready,
  recordHash,
  rotateEpoch,
  sealBoundObject,
  sealSmallObject,
  trustStoreKey,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import { sealLegacySmallObject } from "@yggdrasil/crypto/testing";
import { RpcError } from "@yggdrasil/plugin-api/rpc";
import { beforeAll, describe, expect, it } from "vitest";
import { member, ProjectLog, person, rejection, reload, sync } from "./testing.ts";
import { NO_SEEN_KEYS, projectEntryId, SEEN_KEYS_ENTRY, trustStore } from "./trust.ts";

function keyIdOf(identity: ReturnType<typeof generateIdentity>): string {
  return Array.from(identity.ed25519.publicKey, (b) => b.toString(16).padStart(2, "0")).join("");
}

interface RawEntry {
  readonly userId: string;
  readonly id: string;
  readonly keyId?: string;
  readonly enc: Uint8Array;
}

function trustDb<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open("ygg-trust");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const request = run(open.result.transaction("entries", mode).objectStore("entries"));
      request.onsuccess = () => resolve(request.result as T);
      request.onerror = () => reject(request.error);
      open.result.close();
    };
  });
}

const rawEntry = (userId: string, id: string) =>
  trustDb<RawEntry | undefined>("readonly", (s) => s.get([userId, id]));
const putRawEntry = (entry: RawEntry) => trustDb<unknown>("readwrite", (s) => s.put(entry));

// Log verification and epoch keys in the worker. `ProjectLog` plays the server and an admin's
// client; the worker under test belongs to a member.

beforeAll(ready);

describe("log verification", () => {
  it("pins the root on first contact and continues from the head", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);

    expect(await keys.logCursor(log.projectId)).toBe(0);
    const first = await sync(keys, log);
    expect(first).toMatchObject({ alert: null, head: 3, epoch: 0, admins: [log.admin.userId] });
    expect(first.alert === null && first.root).toEqual(await recordHash(log.at(1).record));

    await log.publishEpoch(createProjectEpoch());
    const again = await reload(bundle);
    expect(await again.logCursor(log.projectId)).toBe(2);
    expect(await sync(again, log)).toMatchObject({ alert: null, head: 4, epoch: 1 });
  });

  it("keeps its state encrypted under the trust-store key", async () => {
    const owner = person();
    const store = trustStore(
      await trustStoreKey(owner.identity, owner.userId),
      owner.userId,
      keyIdOf(owner.identity),
    );
    const projectId = uuidv7();
    const seen = {
      byUser: new Map([[owner.userId, ["ab", "cd"]]]),
      byEmail: new Map([["owner@example.org", ["ab"]]]),
    };
    await store.saveSeenKeys(seen);
    expect(await store.seenKeys()).toEqual(seen);

    const raw = await new Promise<unknown>((resolve, reject) => {
      const open = indexedDB.open("ygg-trust");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const get = open.result
          .transaction("entries")
          .objectStore("entries")
          .get([owner.userId, SEEN_KEYS_ENTRY]);
        get.onsuccess = () => resolve(get.result);
        open.result.close();
      };
    });
    expect(Object.keys(raw as object).sort()).toEqual(["enc", "id", "keyId", "userId"]);
    expect(new TextDecoder().decode((raw as { enc: Uint8Array }).enc)).not.toContain(owner.userId);

    // Another identity of the account (an identity reset) cannot read it: its entries are
    // deleted and it starts from first contact.
    const next = generateIdentity();
    const reset = trustStore(await trustStoreKey(next, owner.userId), owner.userId, keyIdOf(next));
    expect(await reset.seenKeys()).toEqual(NO_SEEN_KEYS);
    expect(await reset.project(projectId)).toBeUndefined();
    expect(await rawEntry(owner.userId, SEEN_KEYS_ENTRY)).toBeUndefined();
  });

  it("alerts on a trust entry that exists but does not open, and keeps blocking (L18)", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    expect(await sync(keys, log)).toMatchObject({ alert: null, head: 3 });

    // The entry is damaged (or replaced) in IndexedDB: not a first contact, an alert.
    const userId = bundle.userId;
    const entry = await rawEntry(userId, projectEntryId(log.projectId));
    if (!entry) throw new Error("no entry");
    const enc = Uint8Array.from(entry.enc);
    enc[enc.length - 1] = (enc[enc.length - 1] ?? 0) ^ 1;
    await putRawEntry({ ...entry, enc });
    const again = await reload(bundle);
    expect(await again.logCursor(log.projectId)).toBe(0);
    expect(await sync(again, log)).toEqual({ alert: "unreadable" });
    const wrapped = { epoch: 1, key: new Uint8Array(80), chain: [] };
    expect((await rejection(again.openWrap(log.projectId, wrapped))).code).toBe("log-alert");
    // Never re-pinned: the entry stays, and so does the alert, after another reload too.
    expect(await sync(await reload(bundle), log)).toEqual({ alert: "unreadable" });
    expect((await rawEntry(userId, projectEntryId(log.projectId)))?.enc).toEqual(enc);

    // An entry that names no identity (written by an older client) and does not open alerts too.
    const { keyId: _, ...unnamed } = { ...entry, enc };
    await putRawEntry(unnamed);
    expect(await sync(await reload(bundle), log)).toEqual({ alert: "unreadable" });
  });

  it("keeps a project whose ID is the user's apart from the seen keys (R1-I2)", async () => {
    const owner = person();
    const key = await trustStoreKey(owner.identity, owner.userId);
    const store = trustStore(key, owner.userId, keyIdOf(owner.identity));
    const seen = { byUser: new Map([[owner.userId, ["ab"]]]), byEmail: new Map() };
    await store.saveSeenKeys(seen);
    // The server gave a project the user's own ID: both entries stay what they are.
    const trust = { state: null, alert: "rollback" as const };
    await store.saveProject(owner.userId, trust);
    expect(await store.seenKeys()).toEqual(seen);
    expect(await store.project(owner.userId)).toEqual(trust);
    await store.saveSeenKeys({ ...seen, byEmail: new Map([["a@example.org", ["cd"]]]) });
    expect(await store.project(owner.userId)).toEqual(trust);

    // An entry of the other kind under a kind's storage key is unreadable, never reinterpreted.
    const project = await rawEntry(owner.userId, projectEntryId(owner.userId));
    if (!project) throw new Error("no entry");
    await putRawEntry({ ...project, id: SEEN_KEYS_ENTRY });
    expect(await store.seenKeys()).toBe("unreadable");
  });

  it("moves the entries of the earlier layout to their kind (R1-I2)", async () => {
    const owner = person();
    const key = await trustStoreKey(owner.identity, owner.userId);
    const keyId = keyIdOf(owner.identity);
    const sealed = (objectId: string, json: string) =>
      sealSmallObject(key, new TextEncoder().encode(json), { type: "trust-store", objectId });
    const projectId = uuidv7();
    // Before: seen keys as a bare map under the user's ID, a project under its own ID.
    await putRawEntry({
      userId: owner.userId,
      id: owner.userId,
      keyId,
      enc: sealed(owner.userId, JSON.stringify({ $map: [["u", ["ab"]]] })),
    });
    await putRawEntry({
      userId: owner.userId,
      id: projectId,
      keyId,
      enc: sealed(projectId, JSON.stringify({ state: null, alert: "fork" })),
    });
    const store = trustStore(key, owner.userId, keyId);
    expect(await store.seenKeys()).toEqual({
      byUser: new Map([["u", ["ab"]]]),
      byEmail: new Map(),
    });
    expect(await store.project(projectId)).toEqual({ state: null, alert: "fork" });
    expect(await rawEntry(owner.userId, owner.userId)).toBeUndefined();
    expect(await rawEntry(owner.userId, projectId)).toBeUndefined();

    // A project of the earlier layout under the user's own ID stays a project.
    const other = person();
    const otherKey = await trustStoreKey(other.identity, other.userId);
    await putRawEntry({
      userId: other.userId,
      id: other.userId,
      keyId: keyIdOf(other.identity),
      enc: sealSmallObject(
        otherKey,
        new TextEncoder().encode('{"state":null,"alert":"rollback"}'),
        {
          type: "trust-store",
          objectId: other.userId,
        },
      ),
    });
    const moved = trustStore(otherKey, other.userId, keyIdOf(other.identity));
    expect(await moved.project(other.userId)).toEqual({ state: null, alert: "rollback" });
    expect(await moved.seenKeys()).toEqual(NO_SEEN_KEYS);
  });

  it("reports seen keys that do not open as unreadable, not as none (L18)", async () => {
    const owner = person();
    const key = await trustStoreKey(owner.identity, owner.userId);
    const store = trustStore(key, owner.userId, keyIdOf(owner.identity));
    await store.saveSeenKeys({ byUser: new Map([[owner.userId, ["ab"]]]), byEmail: new Map() });
    const entry = await rawEntry(owner.userId, SEEN_KEYS_ENTRY);
    if (!entry) throw new Error("no entry");
    await putRawEntry({ ...entry, enc: entry.enc.slice(0, -1) });
    expect(await store.seenKeys()).toBe("unreadable");
  });

  it("alerts on a changed root and keeps blocking the project", async () => {
    const { keys, bundle } = await member();
    const admin = person();
    const log = await ProjectLog.create(admin);
    expect(await sync(keys, log)).toMatchObject({ alert: null, head: 1 });

    const forged = await ProjectLog.create(person(), log.projectId);
    expect(await sync(keys, forged)).toEqual({ alert: "root-changed" });
    // Not re-pinned: the genuine log does not clear the alert either, even after a reload.
    expect(await sync(keys, log)).toEqual({ alert: "root-changed" });
    const again = await reload(bundle);
    expect(await sync(again, log)).toEqual({ alert: "root-changed" });
    const wrapped = { epoch: 1, key: new Uint8Array(80), chain: [] };
    expect((await rejection(again.openWrap(log.projectId, wrapped))).code).toBe("log-alert");
  });

  it("alerts on a rewritten head (fork)", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    await sync(keys, log);

    await log.truncate(3);
    await log.admit(bundle, "viewer");
    expect(await sync(keys, log)).toEqual({ alert: "fork" });
  });

  it("alerts on new records that do not continue the head (fork)", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    await sync(keys, log);
    await log.publishEpoch(createProjectEpoch());

    // The server keeps the pinned record but serves a record 4 built on another history.
    const other = await ProjectLog.create(log.admin, log.projectId);
    await other.append({ type: "invitation", invitationId: uuidv7(), email: "x@y.z", role: "a" });
    await other.append({ type: "invitation", invitationId: uuidv7(), email: "x@y.z", role: "a" });
    await other.publishEpoch(createProjectEpoch());
    const spliced = [log.at(3), other.at(4)];
    expect(await keys.syncLog(log.projectId, 2, spliced)).toEqual({ alert: "fork" });
  });

  it("alerts on a log that ends before the pinned head (rollback)", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    await sync(keys, log);

    await log.truncate(3);
    expect(await sync(keys, log)).toEqual({ alert: "rollback" });
  });

  it("refuses a log fetched before another sync moved the head, without alerting", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    await sync(keys, log);

    // Two fetches start from the same cursor; the later one, with more records, lands first.
    const after = await keys.logCursor(log.projectId);
    const early = log.after(after);
    await log.publishEpoch(createProjectEpoch());
    const [stale, fresh] = await Promise.allSettled([
      new Promise((resolve) => setTimeout(resolve, 10)).then(() =>
        keys.syncLog(log.projectId, after, early),
      ),
      keys.syncLog(log.projectId, after, log.after(after)),
    ]);
    expect(fresh).toMatchObject({ status: "fulfilled", value: { alert: null, head: 4 } });
    expect(
      stale.status === "rejected" && stale.reason instanceof RpcError && stale.reason.code,
    ).toBe("log-stale");
    // Another tab of this browser: a fetch from an earlier cursor is stale too.
    const again = await reload(bundle);
    expect((await rejection(again.syncLog(log.projectId, after, early))).code).toBe("log-stale");
    expect(await sync(again, log)).toMatchObject({ alert: null, head: 4, epoch: 1 });
  });

  it("alerts on new records that break the replay rules", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    await sync(keys, log);

    await log.publishEpoch(createProjectEpoch());
    await log.append({ type: "epoch", epoch: 1, publicKey: new Uint8Array(32) }, person());
    expect(await sync(keys, log)).toEqual({ alert: "invalid" });
  });

  it("refuses a first contact that does not replay, without pinning", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    expect((await rejection(keys.syncLog(log.projectId, 0, log.after(1)))).code).toBe("rejected");
    expect(await keys.logCursor(log.projectId)).toBe(0);
    expect(await sync(keys, log)).toMatchObject({ alert: null, head: 3 });
  });
});

describe("epoch keys", () => {
  it("opens a wrap through its chain after a rotation", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    const first = createProjectEpoch();
    await log.publishEpoch(first);
    const { next, chainEntry } = await rotateEpoch(log.projectId, first);
    await log.publishEpoch(next);
    expect(await sync(keys, log)).toMatchObject({ alert: null, epoch: 2 });

    const pid = log.projectId;
    const wrapped = { epoch: 2, key: await wrapEpochKeyFor(pid, next, bundle.x25519) };
    expect(await keys.openWrap(pid, { ...wrapped, chain: [chainEntry] })).toEqual([1, 2]);

    // A text the admin encrypted under epoch 1 opens; a new one is sealed under epoch 2.
    const textId = uuidv7();
    const object = { context: { type: "project-text" }, objectId: textId } as const;
    // What the worker binds it to (YGG1 1.1): the project.
    const ref = { context: { type: "project-text", projectId: pid }, objectId: textId } as const;
    const oldKey = deriveObjectKey(await epochSecret(pid, first), textId);
    const enc = sealBoundObject(oldKey, new TextEncoder().encode("protocol v1"), ref);
    expect(new TextDecoder().decode(await keys.openSmall(pid, 1, object, enc))).toBe("protocol v1");

    const sealed = await keys.sealSmall(pid, object, new TextEncoder().encode("protocol v2"));
    expect(sealed.epoch).toBe(2);
    const newKey = deriveObjectKey(await epochSecret(pid, next), textId);
    expect(new TextDecoder().decode(openBoundObject(newKey, sealed.sealed, ref))).toBe(
      "protocol v2",
    );
    // The derived key is bound to the object ID.
    const elsewhere = { context: { type: "project-text" }, objectId: uuidv7() } as const;
    expect((await rejection(keys.openSmall(pid, 1, elsewhere, enc))).code).toBe(
      "authentication-failed",
    );
    // And the text to its type: a protocol text does not open as an audit reason.
    const reason = { context: { type: "audit-reason" }, objectId: textId } as const;
    expect((await rejection(keys.openSmall(pid, 1, reason, enc))).code).toBe(
      "authentication-failed",
    );
    // Version 1 text (before YGG1 1.1) is refused.
    const legacy = sealLegacySmallObject(oldKey, new TextEncoder().encode("protocol v0"), {
      type: "project-text",
      objectId: textId,
    });
    expect((await rejection(keys.openSmall(pid, 1, object, legacy))).code).toBe("malformed");
  });

  it("refuses a key that does not match its epoch record", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    await log.publishEpoch(createProjectEpoch());
    await sync(keys, log);

    // The server swaps in an epoch key of its own.
    const swapped = createProjectEpoch();
    const key = await wrapEpochKeyFor(log.projectId, swapped, bundle.x25519);
    const refused = await rejection(keys.openWrap(log.projectId, { epoch: 1, key, chain: [] }));
    expect(refused.code).toBe("rejected");
    const object = { context: { type: "project-text" }, objectId: uuidv7() } as const;
    expect((await rejection(keys.sealSmall(log.projectId, object, new Uint8Array(1)))).code).toBe(
      "no-epoch-key",
    );
  });

  it("needs a verified log and drops every key on lock", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    const epoch = createProjectEpoch();
    await log.publishEpoch(epoch);
    const wrapped = {
      epoch: 1,
      key: await wrapEpochKeyFor(log.projectId, epoch, bundle.x25519),
      chain: [],
    };
    expect((await rejection(keys.openWrap(log.projectId, wrapped))).code).toBe("log-unverified");
    await sync(keys, log);
    await keys.openWrap(log.projectId, wrapped);
    const object = { context: { type: "project-text" }, objectId: uuidv7() } as const;
    await keys.sealSmall(log.projectId, object, new Uint8Array(1));

    await keys.lock();
    expect((await rejection(keys.sealSmall(log.projectId, object, new Uint8Array(1)))).code).toBe(
      "locked",
    );
    await keys.unlock(bundle, { kind: "device" });
    expect((await rejection(keys.sealSmall(log.projectId, object, new Uint8Array(1)))).code).toBe(
      "log-unverified",
    );
  });
});
