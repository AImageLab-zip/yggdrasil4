// @vitest-environment node
import "fake-indexeddb/auto";
import {
  createProjectEpoch,
  deriveObjectKey,
  type EpochKey,
  epochSecret,
  generateIdentity,
  type Identity,
  openSmallObject,
  type RecordBody,
  ready,
  recordHash,
  rotateEpoch,
  sealSmallObject,
  signRecord,
  trustStoreKey,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { type Endpoint, expose, type Remote, RpcError, wrap } from "./rpc.ts";
import {
  createKeyService,
  type KeyService,
  type LogEntryBytes,
  type StoredBundle,
} from "./service.ts";
import { trustStore } from "./trust.ts";

// Log verification and epoch keys in the worker. `ProjectLog` plays the server and an admin's
// client; the worker under test belongs to a member.

const channels: MessagePort[] = [];

afterEach(() => {
  for (const port of channels.splice(0)) port.close();
});

function worker(): Remote<KeyService> {
  const { port1, port2 } = new MessageChannel();
  channels.push(port1, port2);
  expose(createKeyService(), port1 as unknown as Endpoint, ready());
  return wrap<KeyService>(port2 as unknown as Endpoint);
}

async function rejection(promise: Promise<unknown>): Promise<RpcError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RpcError);
  return error as RpcError;
}

interface Person {
  readonly userId: string;
  readonly identity: Identity;
}

class ProjectLog {
  readonly entries: LogEntryBytes[] = [];
  private head: Uint8Array = new Uint8Array(32);
  readonly projectId: string;
  readonly admin: Person;

  constructor(projectId: string, admin: Person) {
    this.projectId = projectId;
    this.admin = admin;
  }

  /** A new project: genesis by `admin`. */
  static async create(admin: Person, projectId = uuidv7()): Promise<ProjectLog> {
    const log = new ProjectLog(projectId, admin);
    const { x25519, ed25519 } = admin.identity;
    await log.append({ type: "genesis", x25519: x25519.publicKey, ed25519: ed25519.publicKey });
    return log;
  }

  async append(body: RecordBody, signer: Person = this.admin): Promise<void> {
    const seq = this.entries.length + 1;
    const signed = signRecord(signer.identity.ed25519.privateKey, {
      ...body,
      projectId: this.projectId,
      seq,
      previous: this.head,
      signer: signer.userId,
    });
    this.entries.push({ seq, ...signed });
    this.head = await recordHash(signed.record);
  }

  /** Invites and admits `member` with its keys. */
  async admit(member: StoredBundle, role = "annotator"): Promise<void> {
    const invitationId = uuidv7();
    await this.append({ type: "invitation", invitationId, email: "m@example.org", role });
    await this.append({
      type: "member-key",
      userId: member.userId,
      invitationId,
      x25519: member.x25519,
      ed25519: member.ed25519,
    });
  }

  async publishEpoch(key: EpochKey): Promise<void> {
    await this.append({ type: "epoch", epoch: key.epoch, publicKey: key.publicKey });
  }

  /** Forgets the records from `seq` on, as a server rewriting its history would. */
  async truncate(seq: number): Promise<void> {
    this.entries.splice(seq - 1);
    const last = this.entries.at(-1);
    if (!last) throw new Error("cannot truncate the genesis");
    this.head = await recordHash(last.record);
  }

  at(seq: number): LogEntryBytes {
    const entry = this.entries[seq - 1];
    if (!entry) throw new Error(`no record ${seq}`);
    return entry;
  }

  after(seq: number): LogEntryBytes[] {
    return this.entries.filter((entry) => entry.seq > seq);
  }
}

function person(): Person {
  return { userId: uuidv7(), identity: generateIdentity() };
}

/** A member's worker, set up with a new identity and a device key. */
async function member(): Promise<{ keys: Remote<KeyService>; bundle: StoredBundle }> {
  const keys = worker();
  await keys.startSetup(uuidv7());
  const bundle = await keys.finishSetup({ trustDevice: true, recovery: true });
  return { keys, bundle };
}

/** The same member in a new worker (a reload): only IndexedDB is left. */
async function reload(bundle: StoredBundle): Promise<Remote<KeyService>> {
  const keys = worker();
  await keys.unlock(bundle, { kind: "device" });
  return keys;
}

/** What the page does: fetch from the worker's cursor and hand the records over. */
async function sync(keys: Remote<KeyService>, log: ProjectLog) {
  return keys.syncLog(log.projectId, log.after(await keys.logCursor(log.projectId)));
}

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
    const store = trustStore(await trustStoreKey(owner.identity, owner.userId), owner.userId);
    const projectId = uuidv7();
    const seen = new Map([[owner.userId, ["ab", "cd"]]]);
    await store.saveSeenKeys(seen);
    expect(await store.seenKeys()).toEqual(seen);

    const raw = await new Promise<unknown>((resolve, reject) => {
      const open = indexedDB.open("ygg-trust");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const get = open.result
          .transaction("entries")
          .objectStore("entries")
          .get([owner.userId, owner.userId]);
        get.onsuccess = () => resolve(get.result);
        open.result.close();
      };
    });
    expect(Object.keys(raw as object).sort()).toEqual(["enc", "id", "userId"]);
    expect(new TextDecoder().decode((raw as { enc: Uint8Array }).enc)).not.toContain(owner.userId);

    // Another identity of the account cannot read it and starts from first contact.
    const reset = trustStore(await trustStoreKey(generateIdentity(), owner.userId), owner.userId);
    expect(await reset.seenKeys()).toEqual(new Map());
    expect(await reset.project(projectId)).toBeUndefined();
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
    expect(await keys.syncLog(log.projectId, spliced)).toEqual({ alert: "fork" });
  });

  it("alerts on a log that ends before the pinned head (rollback)", async () => {
    const { keys, bundle } = await member();
    const log = await ProjectLog.create(person());
    await log.admit(bundle);
    await sync(keys, log);

    await log.truncate(3);
    expect(await sync(keys, log)).toEqual({ alert: "rollback" });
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
    expect((await rejection(keys.syncLog(log.projectId, log.after(1)))).code).toBe("rejected");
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
    const object = { type: "project-text", objectId: textId };
    const oldKey = deriveObjectKey(await epochSecret(pid, first), textId);
    const enc = sealSmallObject(oldKey, new TextEncoder().encode("protocol v1"), object);
    expect(new TextDecoder().decode(await keys.openSmall(pid, 1, object, enc))).toBe("protocol v1");

    const sealed = await keys.sealSmall(pid, object, new TextEncoder().encode("protocol v2"));
    expect(sealed.epoch).toBe(2);
    const newKey = deriveObjectKey(await epochSecret(pid, next), textId);
    expect(new TextDecoder().decode(openSmallObject(newKey, sealed.sealed, object))).toBe(
      "protocol v2",
    );
    // The derived key is bound to the object ID.
    const elsewhere = { type: "project-text", objectId: uuidv7() };
    expect((await rejection(keys.openSmall(pid, 1, elsewhere, enc))).code).toBe(
      "authentication-failed",
    );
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
    const object = { type: "project-text", objectId: uuidv7() };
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
    const object = { type: "project-text", objectId: uuidv7() };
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
