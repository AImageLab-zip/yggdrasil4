// @vitest-environment node
import "fake-indexeddb/auto";
import {
  createProjectEpoch,
  type EpochKey,
  generateIdentity,
  type Identity,
  ready,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import type { Remote } from "@yggdrasil/plugin-api/rpc";
import { beforeAll, describe, expect, it } from "vitest";
import type { KeyService, StoredBundle } from "./service.ts";
import {
  answerIdentity,
  member,
  ProjectLog,
  person,
  rejection,
  reload,
  sync,
  worker,
} from "./testing.ts";

// Identities the server holds for the members of server-encrypted projects (spec §8), and that no
// answer of the server opens an end-to-end encrypted project with one.

beforeAll(ready);

const TEXT = { context: { type: "project-text" }, objectId: uuidv7() } as const;
const words = (text: string) => new TextEncoder().encode(text);

const publicKeys = (userId: string, identity: Identity): StoredBundle => ({
  userId,
  x25519: identity.x25519.publicKey,
  ed25519: identity.ed25519.publicKey,
  sealed: new Uint8Array(),
  slots: [],
});

async function openWith(
  keys: Remote<KeyService>,
  log: ProjectLog,
  epoch: EpochKey,
  x25519: Uint8Array,
) {
  await sync(keys, log);
  const key = await wrapEpochKeyFor(log.projectId, epoch, x25519);
  return keys.openWrap(log.projectId, { epoch: epoch.epoch, key, chain: [] });
}

/** An end-to-end encrypted project of `bundle`'s account, opened once on this browser. */
async function endToEnd(keys: Remote<KeyService>, bundle: StoredBundle) {
  const log = await ProjectLog.create(person());
  await log.admit(bundle);
  const epoch = createProjectEpoch();
  await log.publishEpoch(epoch);
  await openWith(keys, log, epoch, bundle.x25519);
  return { log, epoch };
}

describe("a server-encrypted project", () => {
  it("opens with the identity the server holds, for an account without keys", async () => {
    const userId = uuidv7();
    const identity = generateIdentity();
    const { log, epoch } = await ProjectLog.founded();
    await log.admit(publicKeys(userId, identity));

    const keys = worker();
    await answerIdentity(keys, userId, log.projectId, identity);
    expect(await keys.holdsIdentity(log.projectId)).toBe(true);
    expect(await openWith(keys, log, epoch, identity.x25519.publicKey)).toEqual([1]);
    const sealed = await keys.sealSmall(log.projectId, TEXT, words("a protocol"));
    expect(sealed.epoch).toBe(1);

    await keys.saveDraft("manifest", log.projectId, "{}");
    // A reload asks the server again; what this browser pinned and kept is still there.
    const again = worker();
    await answerIdentity(again, userId, log.projectId, identity);
    expect(await again.logCursor(log.projectId)).toBeGreaterThan(0);
    expect(await again.loadDraft("manifest", log.projectId)).toBe("{}");
  });

  it("wipes the identity on lock, and asks for another", async () => {
    const userId = uuidv7();
    const identity = generateIdentity();
    const { log, epoch } = await ProjectLog.founded();
    await log.admit(publicKeys(userId, identity));
    const keys = worker();
    await answerIdentity(keys, userId, log.projectId, identity);
    await openWith(keys, log, epoch, identity.x25519.publicKey);
    await keys.lock();
    expect(await keys.holdsIdentity(log.projectId)).toBe(false);
    expect((await rejection(keys.sealSmall(log.projectId, TEXT, words("x")))).code).toBe("locked");
  });

  it("carries over what the account's own keys pinned and kept", async () => {
    const { keys, bundle } = await member();
    const { log, epoch } = await ProjectLog.founded();
    await log.admit(bundle);
    await openWith(keys, log, epoch, bundle.x25519);
    await keys.saveDraft("basics", log.projectId, "half a form");

    const identity = generateIdentity();
    await log.append({
      type: "member-key",
      userId: bundle.userId,
      invitationId: null,
      x25519: identity.x25519.publicKey,
      ed25519: identity.ed25519.publicKey,
    });
    const next = await reload(bundle);
    await answerIdentity(next, bundle.userId, log.projectId, identity);
    // It continues from the head pinned before, not from the start.
    expect(await next.logCursor(log.projectId)).toBe(log.entries.length - 2);
    expect(await openWith(next, log, epoch, identity.x25519.publicKey)).toEqual([1]);
    expect(await next.loadDraft("basics", log.projectId)).toBe("half a form");
    expect(await next.waitingDrafts(log.projectId)).toBe(false);
  });

  it("opens on a locked browser too, and says what the account's keys alone open", async () => {
    const { keys, bundle } = await member();
    const { log, epoch } = await ProjectLog.founded();
    await log.admit(bundle);
    await openWith(keys, log, epoch, bundle.x25519);
    await keys.saveDraft("basics", log.projectId, "half a form");

    const identity = generateIdentity();
    await log.append({
      type: "member-key",
      userId: bundle.userId,
      invitationId: null,
      x25519: identity.x25519.publicKey,
      ed25519: identity.ed25519.publicKey,
    });
    const locked = worker();
    await answerIdentity(locked, bundle.userId, log.projectId, identity);
    expect(await openWith(locked, log, epoch, identity.x25519.publicKey)).toEqual([1]);
    expect(await locked.loadDraft("basics", log.projectId)).toBeNull();
    expect(await locked.waitingDrafts(log.projectId)).toBe(true);
    // The data password (here: the device key) opens it; the project stays open meanwhile.
    await locked.unlock(bundle, { kind: "device" });
    expect(await locked.holdsIdentity(log.projectId)).toBe(true);
    expect(await locked.loadDraft("basics", log.projectId)).toBe("half a form");
  });
});

describe("an end-to-end encrypted project", () => {
  it("never opens with an identity the server offers", async () => {
    const { keys, bundle } = await member();
    const { log } = await endToEnd(keys, bundle);
    const offered = generateIdentity();
    const refused = await rejection(answerIdentity(keys, bundle.userId, log.projectId, offered));
    expect(refused.code).toBe("not-server-held");
    expect(await keys.holdsIdentity(log.projectId)).toBe(false);
    // Still open with the account's own keys.
    await keys.sealSmall(log.projectId, TEXT, words("x"));
  });

  it("is refused on a locked browser that opened it before", async () => {
    const { keys, bundle } = await member();
    const { log } = await endToEnd(keys, bundle);
    const locked = worker();
    const refused = await rejection(
      answerIdentity(locked, bundle.userId, log.projectId, generateIdentity()),
    );
    expect(refused.code).toBe("not-server-held");
    expect((await rejection(locked.sealSmall(log.projectId, TEXT, words("x")))).code).toBe(
      "locked",
    );
  });

  it("is refused by its log on a browser that never saw it", async () => {
    const { keys, bundle } = await member();
    const { log } = await endToEnd(keys, bundle);
    // A person without anything here: the offered identity is taken until the log is read.
    const other = uuidv7();
    const offered = generateIdentity();
    await log.admit(publicKeys(other, offered));
    const fresh = worker();
    await answerIdentity(fresh, other, log.projectId, offered);
    expect((await rejection(sync(fresh, log))).code).toBe("not-server-held");
    expect(await fresh.holdsIdentity(log.projectId)).toBe(false);
    expect((await rejection(fresh.sealSmall(log.projectId, TEXT, words("x")))).code).toBe("locked");
  });

  it("is let go when the account's keys say so after a locked start", async () => {
    // The server shows a locked browser a history of its own making in place of the real one, and
    // the browser's entry is from before entries said which kind a project is.
    const { keys, bundle } = await member();
    const { log } = await endToEnd(keys, bundle);
    await forgetKind(bundle.userId, log.projectId);
    const { log: forged } = await ProjectLog.founded(log.projectId);
    const offered = generateIdentity();
    await forged.admit(publicKeys(bundle.userId, offered));
    const locked = worker();
    await answerIdentity(locked, bundle.userId, log.projectId, offered);
    await sync(locked, forged);
    await locked.unlock(bundle, { kind: "device" });
    expect(await locked.holdsIdentity(log.projectId)).toBe(false);
    // The pin of the account's own keys was not touched: the real history goes on from it, and the
    // forged one is an alert.
    expect(await locked.logCursor(log.projectId)).toBe(log.entries.length - 1);
  });
});

/** Turns the stored entry of a project into one of a release that did not say its kind. */
async function forgetKind(userId: string, projectId: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("ygg-trust");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("entries", "readwrite");
      const store = tx.objectStore("entries");
      const all = store.getAll();
      all.onsuccess = () => {
        for (const { open: _, ...entry } of all.result) {
          if (entry.userId === userId && String(entry.id).includes(projectId)) store.put(entry);
        }
      };
      tx.oncomplete = () => {
        open.result.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}
