/**
 * Fresh keyed projects for tests that change members, so they never touch `seed-demo`.
 *
 * `FreshProject.create` creates an admin, a project shell (`ygg-admin create-project`), its
 * genesis record, epoch 1 and a `deid-uid` secret, all from Node with `@yggdrasil/crypto` as a
 * browser would; `createShell` stops at the shell, for the setup wizard. The admin's identity
 * has a recovery code, so a browser signs in as the same admin with `unlockWithRecoveryCode`.
 * `Account` sets up keys for someone who never opens a browser. `createActive` goes on to admit a
 * second admin (which makes the project active), add sites and publish a manifest, for uploads.
 * `createSeries` and `annotate` write a patient, study and series and annotations on them, as a
 * member's app does (`enc_meta` and payloads under epoch 1), for tests that need data.
 * `registerProcessor` registers a processor entry of the manifest with fresh keys, and
 * `propose` writes its result as the processor API does (a payload sealed to the epoch key and
 * signed by the processor, YGG1 1.1, through `ygg-admin dev-processor-result`; its mask a derived
 * asset under a member's key); `annotation` and `readAsset` open what members wrote.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import {
  type BoundContext,
  createKeyBundle,
  createProjectEpoch,
  decryptAsset,
  deriveObjectKey,
  type EpochKey,
  encryptAsset,
  epochSecret,
  generateIdentity,
  generateRecoveryCode,
  type Identity,
  type LogRecord,
  type LogState,
  openBoundObject,
  openKey,
  type RecordBody,
  randomObjectKey,
  ready,
  replayLog,
  sealBoundObject,
  sealKey,
  signOutput,
  signRecord,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import { fromBase64, ok, type Schemas, Session, toBase64 } from "../../../scripts/seed/client.ts";
import { API_URL, WEB_URL } from "./env.ts";
import { createUser, uniqueEmail, yggAdmin } from "./helpers.ts";

/** A signed-in account with identity keys set up from Node. */
export class Account {
  readonly email: string;
  readonly session: Session;
  readonly userId: string;
  readonly identity: Identity;
  readonly recoveryCode: string;

  private constructor(email: string, session: Session, userId: string, identity: Identity) {
    this.email = email;
    this.session = session;
    this.userId = userId;
    this.identity = identity;
    this.recoveryCode = generateRecoveryCode();
  }

  /** Signs `email` in (creating the account) and sets up identity keys with a recovery code. */
  static async create(email: string): Promise<Account> {
    await ready();
    createUser(email);
    const session = new Session(API_URL, WEB_URL);
    const me = await session.signIn(email);
    const account = new Account(email, session, me.id, generateIdentity());
    const { bundle } = await createKeyBundle(account.identity, me.id, [
      { kind: "recovery", code: account.recoveryCode },
    ]);
    ok(
      await session.api.PUT("/v1/me/keys", {
        body: {
          x25519: toBase64(account.identity.x25519.publicKey),
          ed25519: toBase64(account.identity.ed25519.publicKey),
          bundle: toBase64(bundle.sealed),
          slots: bundle.slots.map((s) => ({
            id: s.id,
            kind: s.kind,
            wrapped: toBase64(s.wrapped),
          })),
        },
      }),
      `setting the keys of ${email}`,
    );
    return account;
  }
}

/** A keyed project with one admin, driven from Node as that admin's client. */
export class FreshProject {
  readonly id: string;
  readonly title: string;
  readonly admin: Account;
  /** Hex of the `deid-uid` secret, encrypted under epoch 1. */
  secret = "";
  /** The key of epoch 1. */
  epoch: EpochKey | undefined;
  private state: LogState | undefined;
  /** The processor `registerProcessor` registered: its entry, registration ID and keys. */
  private processor: { entry: string; id: string; identity: Identity } | undefined;

  private constructor(id: string, title: string, admin: Account) {
    this.id = id;
    this.title = title;
    this.admin = admin;
  }

  static async create(label: string): Promise<FreshProject> {
    const project = await FreshProject.createShell(label);
    await project.key();
    return project;
  }

  /**
   * An active project: a second admin admitted with a wrap of epoch 1, the given sites, and
   * `manifest` (exact JSON text) published as version 1. Returns site IDs by name too.
   */
  static async createActive(
    label: string,
    manifest: string,
    siteNames: readonly string[],
  ): Promise<{ project: FreshProject; sites: Map<string, string> }> {
    const project = await FreshProject.create(label);
    await project.admit(await Account.create(uniqueEmail(`${label}-admin2`)), "admin");
    const { api } = project.admin.session;
    const sites = new Map<string, string>();
    for (const name of siteNames) {
      const site = ok(
        await api.POST("/v1/projects/{project_id}/sites", {
          params: project.params,
          body: { name },
        }),
        `creating site ${name}`,
      );
      sites.set(name, site.id);
    }
    await project.replay();
    const sha256 = createHash("sha256").update(manifest, "utf8").digest();
    ok(
      await api.POST("/v1/projects/{project_id}/manifests", {
        params: project.params,
        body: { manifest, record: project.sign({ type: "manifest", version: 1, sha256 }) },
      }),
      "publishing the manifest",
    );
    return { project, sites };
  }

  /** A project shell whose admin has keys, as a superadmin creates it: no log, no epoch. */
  static async createShell(label: string): Promise<FreshProject> {
    const admin = await Account.create(uniqueEmail(`${label}-admin`));
    const suffix = randomUUID().slice(0, 8);
    const title = `E2E ${label} ${suffix}`;
    const id = yggAdmin(
      "create-project",
      "--slug",
      `e2e-${label}-${suffix}`,
      "--title",
      title,
      "--admin-email",
      admin.email,
    );
    return new FreshProject(id, title, admin);
  }

  private get params() {
    return { path: { project_id: this.id } };
  }

  private async replay(): Promise<LogState> {
    const entries = ok(
      await this.admin.session.api.GET("/v1/projects/{project_id}/log", { params: this.params }),
      "reading the log",
    );
    const signed = entries.map((e) => ({
      record: fromBase64(e.record),
      signature: fromBase64(e.signature),
    }));
    this.state = await replayLog(this.id, signed);
    return this.state;
  }

  /**
   * Registers manifest entry `entry` (per-job access) with `descriptor` and fresh keys, as the
   * register dialog does: the signed record, the descriptor's exact bytes and the public keys.
   * `propose` then writes as this processor.
   */
  async registerProcessor(entry: string, descriptor: object): Promise<void> {
    await this.replay();
    const bytes = Buffer.from(JSON.stringify(descriptor), "utf8");
    const identity = generateIdentity();
    const id = uuidv7();
    const { x25519, ed25519 } = identity;
    ok(
      await this.admin.session.api.POST("/v1/projects/{project_id}/processors", {
        params: this.params,
        body: {
          processor: entry,
          descriptor: descriptor as Schemas["RegistrationRequest"]["descriptor"],
          descriptorBytes: toBase64(bytes),
          publicKeys: { x25519: toBase64(x25519.publicKey), ed25519: toBase64(ed25519.publicKey) },
          access: "per-job",
          signed: this.sign({
            type: "processor",
            processorId: id,
            entryId: entry,
            descriptorSha256: createHash("sha256").update(bytes).digest(),
            x25519: x25519.publicKey,
            ed25519: ed25519.publicKey,
            access: "per-job",
          }),
        },
      }),
      `registering processor ${entry}`,
    );
    await this.replay();
    this.processor = { entry, id, identity };
  }

  /** The project's root (hex), the trust anchor a processor is configured with. */
  async root(): Promise<string> {
    return Buffer.from((await this.replay()).root).toString("hex");
  }

  private sign(body: RecordBody): Schemas["SignedRecord"] {
    const record = {
      ...body,
      projectId: this.id,
      seq: (this.state?.head.seq ?? 0) + 1,
      previous: this.state?.head.hash ?? new Uint8Array(32),
      signer: this.admin.userId,
    } as LogRecord;
    const signed = signRecord(this.admin.identity.ed25519.privateKey, record);
    return {
      record: toBase64(signed.record),
      signature: toBase64(signed.signature),
      signer: this.admin.userId,
    };
  }

  /** Genesis, epoch 1 wrapped to the admin, and a project secret under it. */
  private async key(): Promise<void> {
    const { api } = this.admin.session;
    const { x25519, ed25519 } = this.admin.identity;
    ok(
      await api.POST("/v1/projects/{project_id}/genesis", {
        params: this.params,
        body: this.sign({ type: "genesis", x25519: x25519.publicKey, ed25519: ed25519.publicKey }),
      }),
      "posting the genesis record",
    );
    await this.replay();
    const epoch = createProjectEpoch();
    this.epoch = epoch;
    ok(
      await api.POST("/v1/projects/{project_id}/epochs", {
        params: this.params,
        body: {
          record: this.sign({ type: "epoch", epoch: 1, publicKey: epoch.publicKey }),
          wraps: [
            {
              recipientId: this.admin.userId,
              key: toBase64(await wrapEpochKeyFor(this.id, epoch, x25519.publicKey)),
            },
          ],
        },
      }),
      "creating epoch 1",
    );
    const secretId = uuidv7();
    const secret = randomBytes(32);
    const enc = sealBoundObject(
      deriveObjectKey(await epochSecret(this.id, epoch), secretId),
      secret,
      { context: { type: "project-secret", projectId: this.id }, objectId: secretId },
    );
    ok(
      await api.PUT("/v1/projects/{project_id}/secrets/{name}", {
        params: { path: { project_id: this.id, name: "deid-uid" } },
        body: { enc: toBase64(enc), id: secretId, epoch: 1 },
      }),
      "setting the project secret",
    );
    this.secret = secret.toString("hex");
  }

  /**
   * A member's small object of the project under epoch 1 (YGG1 1.1, version 2), with a key
   * derived from `objectId`, bound to `context` and `revision`.
   */
  private async seal(
    context: BoundContext,
    objectId: string,
    document: unknown,
    revision = 0,
  ): Promise<string> {
    if (!this.epoch) throw new Error("the project is not keyed");
    const key = deriveObjectKey(await epochSecret(this.id, this.epoch), objectId);
    const plaintext = new TextEncoder().encode(JSON.stringify(document));
    return toBase64(sealBoundObject(key, plaintext, { context, objectId, revision }));
  }

  /** A new row's metadata, bound to its kind and parent (null for a patient). */
  private async meta(
    objectId: string,
    document: { readonly kind: "patient" | "study" | "series" | "asset" } & Record<string, unknown>,
    parentId: string | null,
  ) {
    const context = { type: "entity-meta", projectId: this.id, kind: document.kind, parentId };
    return {
      enc: await this.seal(context as BoundContext, objectId, document),
      epoch: 1,
      keyMode: "derived" as const,
      revision: 0,
    };
  }

  /**
   * A patient in `siteId` with one study and one series of the manifest entry `modality` (of
   * `plugin`), without assets, and the patient's clinical form values `form`. Returns their IDs.
   */
  async createSeries(
    siteId: string,
    pseudonym: string,
    modality: string,
    plugin: string,
    form?: Readonly<Record<string, unknown>>,
  ): Promise<{ patient: string; study: string; series: string }> {
    const { api } = this.admin.session;
    const [patient, study, series] = [uuidv7(), uuidv7(), uuidv7()];
    ok(
      await api.POST("/v1/projects/{project_id}/patients", {
        params: this.params,
        body: {
          id: patient,
          siteId,
          encMeta: await this.meta(
            patient,
            { kind: "patient", pseudonym, ...(form && { form }) },
            null,
          ),
        },
      }),
      `creating patient ${pseudonym}`,
    );
    ok(
      await api.POST("/v1/projects/{project_id}/studies", {
        params: this.params,
        body: {
          id: study,
          patientId: patient,
          ordinal: 0,
          encMeta: await this.meta(study, { kind: "study" }, patient),
        },
      }),
      "creating a study",
    );
    ok(
      await api.POST("/v1/projects/{project_id}/series", {
        params: this.params,
        body: {
          id: series,
          studyId: study,
          modality,
          plugin,
          encMeta: await this.meta(series, { kind: "series" }, study),
        },
      }),
      "creating a series",
    );
    return { patient, study, series };
  }

  /** A submitted annotation by the admin of `task` (`id@version`) with `payload` on `target`. */
  async annotate(
    task: string,
    type: string,
    target: { kind: "patient" | "study" | "series" | "asset"; id: string },
    payload: unknown,
    assets: readonly string[] = [],
  ): Promise<string> {
    const id = uuidv7();
    ok(
      await this.admin.session.api.POST("/v1/projects/{project_id}/annotations", {
        params: this.params,
        body: {
          id,
          task,
          type,
          target,
          status: "submitted",
          provenance: { method: "manual", derivedFrom: [] },
          payload: {
            enc: await this.seal(
              {
                type: "annotation-payload",
                projectId: this.id,
                targetKind: target.kind,
                targetId: target.id,
                task,
              },
              id,
              payload,
              1,
            ),
            epoch: 1,
            keyMode: "derived",
          },
          assets: [...assets],
        },
      }),
      `annotating ${target.kind} ${target.id} for ${task}`,
    );
    return id;
  }

  /**
   * A processor's result, as the processor API will take it: `plaintext` uploaded as a derived
   * asset of `seriesId` (through the member routes, so under a derived key: members never write
   * `sealed` keys) and `payload` as the annotation's, under a random key sealed to the epoch's
   * public key; written by `ygg-admin dev-processor-result` (`file` is a scratch path). The
   * result targets the series, or `target` (an image of it, for a 2D mask). Returns the
   * annotation's and the asset's IDs.
   */
  async propose(
    file: string,
    task: string,
    type: string,
    seriesId: string,
    plaintext: Uint8Array,
    payload: (assetId: string) => unknown,
    target: { kind: "series" | "asset"; id: string } = { kind: "series", id: seriesId },
  ): Promise<{ annotationId: string; assetId: string }> {
    if (!this.epoch) throw new Error("the project is not keyed");
    const { api } = this.admin.session;
    const assetId = uuidv7();
    const parts: Uint8Array[] = [];
    const params = {
      key: await this.objectKey(assetId),
      assetId,
      epoch: 1,
      keyMode: "derived" as const,
      plaintextLength: plaintext.length,
    };
    for await (const part of encryptAsset(params, [plaintext])) parts.push(part);
    const container = Buffer.concat(parts);
    const meta = { kind: "asset", format: "nifti", mediaType: "application/gzip" } as const;
    const slots = ok(
      await api.POST("/v1/projects/{project_id}/assets", {
        params: this.params,
        body: {
          assets: [
            {
              id: assetId,
              seriesId,
              role: "derived",
              size: container.length,
              chunkSize: 65536,
              sha256: createHash("sha256").update(container).digest("base64"),
              encMeta: await this.meta(assetId, meta, seriesId),
            },
          ],
        },
      }),
      "requesting a slot for the proposal's asset",
    );
    const upload = slots.slots[0]?.upload;
    if (upload?.method !== "put") throw new Error("unexpected upload slot");
    const put = await fetch(upload.url, {
      method: "PUT",
      body: container,
      headers: upload.headers,
    });
    if (!put.ok) throw new Error(`uploading the proposal's asset: ${put.status}`);
    ok(
      await api.POST("/v1/projects/{project_id}/assets/{asset_id}/complete", {
        params: { path: { project_id: this.id, asset_id: assetId } },
      }),
      "completing the proposal's asset",
    );
    const annotationId = await this.result(file, task, type, target, payload(assetId), [assetId]);
    return { annotationId, assetId };
  }

  /**
   * A processor's answer `payload` (no asset) of `task` on `target`, an annotation for a
   * region-level task, written as `propose` writes; returns the annotation's ID.
   */
  async proposeAnswer(
    file: string,
    task: string,
    type: string,
    target: { kind: "series" | "annotation"; id: string },
    payload: unknown,
  ): Promise<string> {
    return this.result(file, task, type, target, payload, []);
  }

  /** Signs and writes a processor result as the registered processor (`dev-processor-result`). */
  private async result(
    file: string,
    task: string,
    type: string,
    target: { kind: "series" | "asset" | "annotation"; id: string },
    payload: unknown,
    assets: string[],
  ): Promise<string> {
    const epoch = this.epoch;
    if (!epoch) throw new Error("the project is not keyed");
    const processor = this.processor;
    const state = this.state;
    if (!processor || !state) throw new Error("register a processor first");
    const annotationId = uuidv7();
    const key = randomObjectKey();
    const sealedKey = toBase64(
      await sealKey(epoch.publicKey, key, {
        purpose: "object-key",
        subjectId: annotationId,
        epoch: 1,
      }),
    );
    const enc = sealBoundObject(key, new TextEncoder().encode(JSON.stringify(payload)), {
      context: {
        type: "annotation-payload",
        projectId: this.id,
        targetKind: target.kind,
        targetId: target.id,
        task,
      },
      objectId: annotationId,
      revision: 1,
    });
    // The processor's output signature (YGG1 1.1 §6.2), which members' clients verify.
    const signature = signOutput(processor.identity.ed25519.privateKey, {
      root: state.root,
      processorId: processor.id,
      type: "annotation-payload",
      objectId: annotationId,
      revision: 1,
      epoch: 1,
      sealedKey: fromBase64(sealedKey),
      content: enc,
    });
    writeFileSync(
      file,
      JSON.stringify({
        projectId: this.id,
        annotationId,
        processor: processor.entry,
        processorVersion: "1.0.0",
        jobId: uuidv7(),
        parametersHash: createHash("sha256").update("{}").digest("hex"),
        task,
        type,
        target,
        payload: {
          enc: toBase64(enc),
          epoch: 1,
          keyMode: "sealed",
          sealedKey,
          signature: toBase64(signature),
        },
        assets,
      }),
    );
    const written = yggAdmin("dev-processor-result", file);
    if (written !== annotationId) throw new Error(`dev-processor-result printed ${written}`);
    return annotationId;
  }

  /** The key of an object under epoch 1: derived, or opened from its seal. */
  private async objectKey(objectId: string, sealedKey?: string | null): Promise<Uint8Array> {
    if (!this.epoch) throw new Error("the project is not keyed");
    if (sealedKey) {
      return openKey(this.epoch.privateKey, fromBase64(sealedKey), {
        purpose: "object-key",
        subjectId: objectId,
        epoch: 1,
      });
    }
    return deriveObjectKey(await epochSecret(this.id, this.epoch), objectId);
  }

  /** The live annotations of `seriesId`, each with its current payload opened. */
  async annotations(
    seriesId: string,
  ): Promise<{ row: Schemas["AnnotationOut"]; payload: { body: unknown } }[]> {
    return this.annotationsOf({ seriesId });
  }

  /** The live annotations a list query (`seriesId`, `patientId`, `task`, …) returns, opened. */
  async annotationsOf(query: {
    seriesId?: string;
    patientId?: string;
    task?: string;
  }): Promise<{ row: Schemas["AnnotationOut"]; payload: { body: unknown } }[]> {
    const page = ok(
      await this.admin.session.api.GET("/v1/projects/{project_id}/annotations", {
        params: { ...this.params, query: { ...query, limit: 500 } },
      }),
      "listing annotations",
    );
    return Promise.all(
      page.items.map(async (row) => {
        const key = await this.objectKey(row.id, row.payload.sealedKey);
        const plaintext = openBoundObject(key, fromBase64(row.payload.enc), {
          context: {
            type: "annotation-payload",
            projectId: this.id,
            targetKind: row.target.kind,
            targetId: row.target.id,
            task: row.task,
          },
          objectId: row.id,
          revision: row.revision,
        });
        return { row, payload: JSON.parse(new TextDecoder().decode(plaintext)) };
      }),
    );
  }

  /**
   * Stores `bytes` as they are (no container) as an asset of `seriesId`, as any member with
   * `data.upload` could, and returns a presigned download URL of it: what the storage host serves
   * whatever an uploader put there (WP-38).
   */
  async storeObject(seriesId: string, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const { api } = this.admin.session;
    const assetId = uuidv7();
    const meta = { kind: "asset", format: "png", mediaType: "image/png" } as const;
    const slots = ok(
      await api.POST("/v1/projects/{project_id}/assets", {
        params: this.params,
        body: {
          assets: [
            {
              id: assetId,
              seriesId,
              size: bytes.length,
              chunkSize: 65536,
              sha256: createHash("sha256").update(bytes).digest("base64"),
              encMeta: await this.meta(assetId, meta, seriesId),
            },
          ],
        },
      }),
      "requesting a slot",
    );
    const upload = slots.slots[0]?.upload;
    if (upload?.method !== "put") throw new Error("unexpected upload slot");
    const put = await fetch(upload.url, { method: "PUT", body: bytes, headers: upload.headers });
    if (!put.ok) throw new Error(`storing the object: ${put.status}`);
    ok(
      await api.POST("/v1/projects/{project_id}/assets/{asset_id}/complete", {
        params: { path: { project_id: this.id, asset_id: assetId } },
      }),
      "completing the object",
    );
    const { downloads } = ok(
      await api.POST("/v1/projects/{project_id}/assets/downloads", {
        params: this.params,
        body: { ids: [assetId] },
      }),
      "asking for a download URL",
    );
    const url = downloads[0]?.url;
    if (!url) throw new Error("no download URL");
    return url;
  }

  /**
   * Encrypts `plaintext` as a YGG1 container under the asset's derived key, uploads it as a
   * complete source asset of `seriesId` (as the upload page does), or a derived one (a mask), and
   * returns its ID.
   */
  async uploadAsset(
    seriesId: string,
    plaintext: Uint8Array,
    meta: {
      kind: "asset";
      format: string;
      mediaType: string;
      image?: { width: number; height: number; orientation?: number };
    } = {
      kind: "asset",
      format: "png",
      mediaType: "image/png",
    },
    role: "source" | "derived" = "source",
  ): Promise<string> {
    const { api } = this.admin.session;
    const assetId = uuidv7();
    const parts: Uint8Array[] = [];
    const params = {
      key: await this.objectKey(assetId),
      assetId,
      epoch: 1,
      keyMode: "derived" as const,
      plaintextLength: plaintext.length,
    };
    for await (const part of encryptAsset(params, [plaintext])) parts.push(part);
    const container = Buffer.concat(parts);
    const slots = ok(
      await api.POST("/v1/projects/{project_id}/assets", {
        params: this.params,
        body: {
          assets: [
            {
              id: assetId,
              seriesId,
              ...(role === "derived" && { role }),
              size: container.length,
              chunkSize: 65536,
              sha256: createHash("sha256").update(container).digest("base64"),
              encMeta: await this.meta(assetId, meta, seriesId),
            },
          ],
        },
      }),
      "requesting an upload slot",
    );
    const upload = slots.slots[0]?.upload;
    if (upload?.method !== "put") throw new Error("unexpected upload slot");
    const put = await fetch(upload.url, {
      method: "PUT",
      body: container,
      headers: upload.headers,
    });
    if (!put.ok) throw new Error(`uploading an asset: ${put.status}`);
    ok(
      await api.POST("/v1/projects/{project_id}/assets/{asset_id}/complete", {
        params: { path: { project_id: this.id, asset_id: assetId } },
      }),
      "completing an upload",
    );
    return assetId;
  }

  /** Accepts or rejects annotation `annotationId` (at revision 1) as the admin. */
  async review(annotationId: string, status: "accepted" | "rejected"): Promise<void> {
    ok(
      await this.admin.session.api.POST(
        "/v1/projects/{project_id}/annotations/{annotation_id}/status",
        {
          params: { path: { project_id: this.id, annotation_id: annotationId } },
          body: { status, revision: 1 },
        },
      ),
      `reviewing annotation ${annotationId}`,
    );
  }

  /** The plaintext of asset `assetId`, downloaded and decrypted. */
  async readAsset(assetId: string): Promise<Uint8Array> {
    const { api } = this.admin.session;
    const row = ok(
      await api.GET("/v1/projects/{project_id}/assets/{asset_id}", {
        params: { path: { project_id: this.id, asset_id: assetId } },
      }),
      "reading an asset row",
    );
    const { downloads } = ok(
      await api.POST("/v1/projects/{project_id}/assets/downloads", {
        params: this.params,
        body: { ids: [assetId] },
      }),
      "asking for a download URL",
    );
    const url = downloads[0]?.url;
    if (!url) throw new Error("no download URL");
    const container = new Uint8Array(await (await fetch(url)).arrayBuffer());
    const key = await this.objectKey(assetId, row.encMeta.sealedKey);
    return decryptAsset(key, assetId, container);
  }

  /** Invites `member` and admits them with their keys and a wrap of epoch 1. */
  async admit(member: Account, role: string): Promise<void> {
    if (!this.epoch) throw new Error("the project is not keyed");
    await this.replay();
    const { api } = this.admin.session;
    const invited = ok(
      await api.POST("/v1/projects/{project_id}/invitations", {
        params: this.params,
        body: {
          record: this.sign({
            type: "invitation",
            invitationId: uuidv7(),
            email: member.email,
            role,
          }),
        },
      }),
      `inviting ${member.email}`,
    );
    await this.replay();
    const { x25519, ed25519 } = member.identity;
    ok(
      await api.POST("/v1/projects/{project_id}/members/{user_id}/key", {
        params: { path: { project_id: this.id, user_id: member.userId } },
        body: {
          record: this.sign({
            type: "member-key",
            userId: member.userId,
            invitationId: invited.invitationId ?? null,
            x25519: x25519.publicKey,
            ed25519: ed25519.publicKey,
          }),
          wrap: {
            epoch: 1,
            key: toBase64(await wrapEpochKeyFor(this.id, this.epoch, x25519.publicKey)),
          },
        },
      }),
      `admitting ${member.email}`,
    );
  }

  /** Publishes `manifest` (exact JSON text) as manifest version `version`. */
  async publish(manifest: string, version: number): Promise<void> {
    await this.replay();
    const sha256 = createHash("sha256").update(manifest, "utf8").digest();
    ok(
      await this.admin.session.api.POST("/v1/projects/{project_id}/manifests", {
        params: this.params,
        body: { manifest, record: this.sign({ type: "manifest", version, sha256 }) },
      }),
      `publishing manifest version ${version}`,
    );
  }

  /** The project as its admin reads it. */
  async read(): Promise<Schemas["ProjectOut"]> {
    return ok(
      await this.admin.session.api.GET("/v1/projects/{project_id}", { params: this.params }),
      "reading the project",
    );
  }

  /** The text of a project-bound small object (`project-text`, `audit-reason`) under epoch 1. */
  async openText(
    stored: { readonly id: string; readonly enc: string },
    type: "project-text" | "audit-reason",
  ): Promise<string> {
    const key = await this.objectKey(stored.id);
    const plaintext = openBoundObject(key, fromBase64(stored.enc), {
      context: { type, projectId: this.id },
      objectId: stored.id,
    });
    return new TextDecoder().decode(plaintext);
  }

  /** Invites `email` with a signed invitation, as the admin's app does. */
  async invite(email: string, role = "viewer"): Promise<void> {
    await this.replay();
    ok(
      await this.admin.session.api.POST("/v1/projects/{project_id}/invitations", {
        params: this.params,
        body: { record: this.sign({ type: "invitation", invitationId: uuidv7(), email, role }) },
      }),
      `inviting ${email}`,
    );
  }
}

/** A row as the API lists it, with the plaintext columns its metadata is bound to. */
interface ListedRow {
  readonly id: string;
  readonly encMeta: { readonly enc: string; readonly revision: number };
  readonly patientId?: string;
  readonly studyId?: string;
  readonly seriesId?: string;
}

/**
 * The metadata of a listed row of `kind`, opened as a reader must (YGG1 1.1): bound to the
 * project, the kind, the parent its column names and its revision. `secret` is the epoch secret.
 */
export function openRowMeta(
  projectId: string,
  secret: Uint8Array,
  kind: "patient" | "study" | "series" | "asset",
  row: ListedRow,
) {
  const parentId = row.patientId ?? row.studyId ?? row.seriesId ?? null;
  const context = { type: "entity-meta", projectId, kind, parentId } as BoundContext;
  const plaintext = openBoundObject(deriveObjectKey(secret, row.id), fromBase64(row.encMeta.enc), {
    context,
    objectId: row.id,
    revision: row.encMeta.revision,
  });
  return JSON.parse(new TextDecoder().decode(plaintext));
}
