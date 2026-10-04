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
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  createKeyBundle,
  createProjectEpoch,
  deriveObjectKey,
  type EpochKey,
  epochSecret,
  generateIdentity,
  generateRecoveryCode,
  type Identity,
  type LogRecord,
  type LogState,
  type RecordBody,
  ready,
  replayLog,
  sealSmallObject,
  signRecord,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import { fromBase64, ok, type Schemas, Session, toBase64 } from "../../../scripts/seed/client.ts";
import { API_PORT, WEB_URL } from "./env.ts";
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
    const session = new Session(`http://127.0.0.1:${API_PORT}`, WEB_URL);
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
    const enc = sealSmallObject(
      deriveObjectKey(await epochSecret(this.id, epoch), secretId),
      secret,
      { type: "project-secret", objectId: secretId },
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

  /** A small object of the project under epoch 1, with a key derived from `objectId`. */
  private async seal(
    type: string,
    objectId: string,
    document: unknown,
    revision = 0,
  ): Promise<string> {
    if (!this.epoch) throw new Error("the project is not keyed");
    const key = deriveObjectKey(await epochSecret(this.id, this.epoch), objectId);
    const plaintext = new TextEncoder().encode(JSON.stringify(document));
    return toBase64(sealSmallObject(key, plaintext, { type, objectId, revision }));
  }

  private async meta(objectId: string, document: unknown) {
    return {
      enc: await this.seal("entity-meta", objectId, document),
      epoch: 1,
      keyMode: "derived" as const,
    };
  }

  /**
   * A patient in `siteId` with one study and one series of the manifest entry `modality` (of
   * `plugin`), without assets. Returns their IDs.
   */
  async createSeries(
    siteId: string,
    pseudonym: string,
    modality: string,
    plugin: string,
  ): Promise<{ patient: string; study: string; series: string }> {
    const { api } = this.admin.session;
    const [patient, study, series] = [uuidv7(), uuidv7(), uuidv7()];
    ok(
      await api.POST("/v1/projects/{project_id}/patients", {
        params: this.params,
        body: {
          id: patient,
          siteId,
          encMeta: await this.meta(patient, { kind: "patient", pseudonym }),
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
          encMeta: await this.meta(study, { kind: "study" }),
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
          encMeta: await this.meta(series, { kind: "series" }),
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
            enc: await this.seal("annotation-payload", id, payload, 1),
            epoch: 1,
            keyMode: "derived",
          },
          assets: [],
        },
      }),
      `annotating ${target.kind} ${target.id} for ${task}`,
    );
    return id;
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
