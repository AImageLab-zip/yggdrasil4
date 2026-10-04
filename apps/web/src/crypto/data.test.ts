// @vitest-environment node
import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import {
  createProjectEpoch,
  deriveObjectKey,
  type EpochKey,
  encryptAsset,
  epochSecret,
  openSmallObject,
  randomObjectKey,
  ready,
  sealKey,
  sealSmallObject,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import type { Remote } from "@yggdrasil/plugin-api/rpc";
import { beforeAll, describe, expect, it } from "vitest";
import { type ListedRow, ProjectIndex } from "../data/projectIndex.ts";
import type { EncryptedRow, KeyService, ObjectKeyRef, RowKind } from "./service.ts";
import { member, ProjectLog, person, rejection, reload, sync, worker } from "./testing.ts";

// Rows and asset chunks decrypted in the worker, the index cache, and the index's speed.

beforeAll(ready);

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

interface Keyed {
  readonly keys: Remote<KeyService>;
  readonly projectId: string;
  readonly epoch: EpochKey;
  readonly secret: Uint8Array;
}

/** A member's worker holding epoch 1 of a new project. */
async function keyedProject(trustDevice = true): Promise<Keyed> {
  const keys = worker();
  await keys.startSetup(uuidv7());
  const bundle = await keys.finishSetup({ trustDevice, recovery: true });
  const log = await ProjectLog.create(person());
  await log.admit(bundle);
  const epoch = createProjectEpoch();
  await log.publishEpoch(epoch);
  await sync(keys, log);
  const key = await wrapEpochKeyFor(log.projectId, epoch, bundle.x25519);
  await keys.openWrap(log.projectId, { epoch: 1, key, chain: [] });
  return { keys, projectId: log.projectId, epoch, secret: await epochSecret(log.projectId, epoch) };
}

function row(project: Keyed, meta: unknown, id = uuidv7()): EncryptedRow {
  const plaintext = new TextEncoder().encode(JSON.stringify(meta));
  const enc = sealSmallObject(deriveObjectKey(project.secret, id), plaintext, {
    type: "entity-meta",
    objectId: id,
  });
  return { id, encMeta: { enc: toBase64(enc), epoch: 1, keyMode: "derived" } };
}

describe("rows", () => {
  it("opens derived and sealed metadata and reports bad rows one by one", async () => {
    const project = await keyedProject();
    const patient = { kind: "patient", pseudonym: "P-1", form: { age: { value: 54 } } };
    const good = row(project, patient);

    // A processor's row: a random key sealed to the epoch public key.
    const sealedId = uuidv7();
    const key = randomObjectKey();
    const sealedKey = await sealKey(project.epoch.publicKey, key, {
      purpose: "object-key",
      subjectId: sealedId,
      epoch: 1,
    });
    const enc = sealSmallObject(key, new TextEncoder().encode(JSON.stringify(patient)), {
      type: "entity-meta",
      objectId: sealedId,
    });
    const sealed: EncryptedRow = {
      id: sealedId,
      encMeta: { enc: toBase64(enc), epoch: 1, keyMode: "sealed", sealedKey: toBase64(sealedKey) },
    };

    const study = row(project, { kind: "study", label: "baseline" });
    const invalid = row(project, { kind: "patient" });
    const notJson = (() => {
      const id = uuidv7();
      const bytes = sealSmallObject(deriveObjectKey(project.secret, id), new Uint8Array([0xff]), {
        type: "entity-meta",
        objectId: id,
      });
      return { id, encMeta: { enc: toBase64(bytes), epoch: 1, keyMode: "derived" as const } };
    })();
    // The server moves a row's metadata onto another row: the object ID no longer matches.
    const moved = { ...good, id: uuidv7() };
    const future = { ...row(project, patient), encMeta: { ...good.encMeta, epoch: 2 } };

    const opened = await project.keys.openRows(project.projectId, "patient", [
      good,
      sealed,
      study,
      invalid,
      notJson,
      moved,
      future,
    ]);
    expect(opened).toEqual([
      { id: good.id, meta: patient },
      { id: sealedId, meta: patient },
      { id: study.id, error: "invalid-meta" },
      { id: invalid.id, error: "invalid-meta" },
      { id: notJson.id, error: "invalid-meta" },
      { id: moved.id, error: "authentication-failed" },
      { id: future.id, error: "no-epoch-key" },
    ]);
  });

  it("needs a verified project", async () => {
    const { keys } = await member();
    expect((await rejection(keys.openRows(uuidv7(), "patient", []))).code).toBe("log-unverified");
  });
});

describe("annotation payloads", () => {
  const seal = (key: Uint8Array, id: string, revision: number, document: unknown) =>
    toBase64(
      sealSmallObject(key, new TextEncoder().encode(JSON.stringify(document)), {
        type: "annotation-payload",
        objectId: id,
        revision,
      }),
    );

  it("opens derived and sealed payloads bound to their revision", async () => {
    const project = await keyedProject();
    const payload = { body: { label: "lesion" }, selector: { space: "pixel" } };
    const derived = (id: string, revision: number, document: unknown = payload) => ({
      id,
      revision,
      payload: {
        enc: seal(deriveObjectKey(project.secret, id), id, revision, document),
        epoch: 1,
        keyMode: "derived" as const,
      },
    });
    const good = derived(uuidv7(), 3);

    const sealedId = uuidv7();
    const key = randomObjectKey();
    const sealedKey = await sealKey(project.epoch.publicKey, key, {
      purpose: "object-key",
      subjectId: sealedId,
      epoch: 1,
    });
    const sealed = {
      id: sealedId,
      revision: 1,
      payload: {
        enc: seal(key, sealedId, 1, payload),
        epoch: 1,
        keyMode: "sealed" as const,
        sealedKey: toBase64(sealedKey),
      },
    };
    // The server serves an older revision's payload as the current one.
    const replayed = { ...good, revision: 4 };
    const invalid = derived(uuidv7(), 1, { body: "lesion" });

    expect(
      await project.keys.openAnnotations(project.projectId, [good, sealed, replayed, invalid]),
    ).toEqual([
      { id: good.id, revision: 3, payload },
      { id: sealedId, revision: 1, payload },
      { id: good.id, revision: 4, error: "authentication-failed" },
      { id: invalid.id, revision: 1, error: "invalid-payload" },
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
    await keys.startSetup(uuidv7());
    const bundle = await keys.finishSetup({ trustDevice: true, recovery: true });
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
      await keys.encryptChunks(projectId, ref, sealed.header, 0, plaintext.slice(0, CHUNK)),
      await keys.encryptChunks(projectId, ref, sealed.header, 1, plaintext.slice(CHUNK)),
    ];
    const container = new Uint8Array(Buffer.concat([sealed.header, ...runs]));
    expect(container.length).toBe(sealed.size);
    expect(createHash("sha256").update(container).digest()).toEqual(Buffer.from(sealed.sha256));
    // What the uploader sends is what readers decrypt.
    const opened = await keys.decryptChunks(projectId, ref, sealed.header, 0, container.slice(37));
    expect(Buffer.from(opened).equals(Buffer.from(plaintext))).toBe(true);
  });

  it("seals an empty asset and refuses runs that do not end on a chunk", async () => {
    const project = await keyedProject();
    const { keys, projectId } = project;
    const id = uuidv7();
    const empty = await keys.sealAsset(projectId, id, new Uint8Array(0));
    expect(empty.size).toBe(37 + 16);
    const ref: ObjectKeyRef = { id, epoch: 1, keyMode: "derived" };
    expect(
      (await keys.encryptChunks(projectId, ref, empty.header, 0, new Uint8Array(0))).length,
    ).toBe(16);
    const other = uuidv7();
    const sealed = await keys.sealAsset(projectId, other, new Uint8Array(CHUNK + 5));
    const otherRef: ObjectKeyRef = { id: other, epoch: 1, keyMode: "derived" };
    const code = async (promise: Promise<unknown>) => (await rejection(promise)).code;
    expect(
      await code(
        keys.encryptChunks(projectId, otherRef, sealed.header, 0, new Uint8Array(CHUNK + 1)),
      ),
    ).toBe("invalid-argument");
    // The header's epoch must be the row's.
    expect(
      await code(
        keys.encryptChunks(
          projectId,
          { ...otherRef, epoch: 2 },
          sealed.header,
          0,
          new Uint8Array(5),
        ),
      ),
    ).toBe("malformed");
  });
});

describe("index cache", () => {
  const index = new TextEncoder().encode('{"version":1}');

  it("keeps the index sealed on a trusted device only", async () => {
    const trusted = await keyedProject();
    expect(await trusted.keys.saveIndex(trusted.projectId, index.slice())).toBe(true);
    expect(await trusted.keys.loadIndex(trusted.projectId)).toEqual(index);
    await trusted.keys.dropIndex(trusted.projectId);
    expect(await trusted.keys.loadIndex(trusted.projectId)).toBeNull();

    const untrusted = await keyedProject(false);
    expect(await untrusted.keys.saveIndex(untrusted.projectId, index.slice())).toBe(false);
    expect(await untrusted.keys.loadIndex(untrusted.projectId)).toBeNull();
  });

  it("stores ciphertext and forgets it with the device", async () => {
    const project = await keyedProject();
    await project.keys.saveIndex(project.projectId, index.slice());
    const raw = await new Promise<{ sealed: Uint8Array }[]>((resolve, reject) => {
      const open = indexedDB.open("ygg-index");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const all = open.result.transaction("entries").objectStore("entries").getAll();
        all.onsuccess = () => resolve(all.result);
        all.onerror = () => reject(all.error);
      };
    });
    for (const entry of raw) {
      expect(Buffer.from(entry.sealed).includes(Buffer.from("version"))).toBe(false);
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
      const sealed = row(project, meta);
      encrypted.push(sealed);
      const base = {
        id: sealed.id,
        siteId: uuidv7(),
        encMeta: sealed.encMeta,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      const parent = parents[n % Math.max(1, parents.length)] ?? "";
      rows.push(
        kind === "patient"
          ? { ...base, completion: {} }
          : kind === "study"
            ? { ...base, patientId: parent, ordinal: 0 }
            : {
                ...base,
                studyId: parent,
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

  it("decrypts and indexes 100k rows in under 5 s", async () => {
    const project = await keyedProject();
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
    expect(elapsed).toBeLessThan(5000);
  }, 120_000);
});
