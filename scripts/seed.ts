/**
 * `make seed`: a realistic encrypted demo project in the development services, built through the
 * real API with `@yggdrasil/crypto`, exactly as members' browsers would.
 *
 * - Accounts (`ygg-admin`): two admins, an annotator scoped to one site who may upload, and a
 *   superadmin. They sign in with email codes read from Mailpit and set up identity keys whose
 *   recovery codes are written to `.seed/users.json` (gitignored).
 * - The project `seed-demo`: created with `ygg-admin create-project`, keyed with epoch 1, made
 *   `active` by admitting the second admin, with two sites, a manifest and a de-identification
 *   UID secret.
 * - Synthetic data, encrypted and uploaded: a DICOM CT series and a NIfTI MR volume for a patient
 *   of one site, and a PNG photo uploaded by the annotator for a patient of the other.
 *
 * Each step checks what already exists, so running it again changes nothing. Data is created
 * only while the project has no patients. The script starts its own API (port 8190) and job
 * worker against the development database and stops them when it ends.
 */

import { type ChildProcess, execFileSync, type SpawnOptions, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import {
  createKeyBundle,
  createProjectEpoch,
  deriveObjectKey,
  type EpochKey,
  encryptAsset,
  epochSecret,
  generateIdentity,
  generateRecoveryCode,
  type Identity,
  type LogRecord,
  type LogState,
  openEpochChain,
  type RecordBody,
  ready,
  replayLog,
  sealSmallObject,
  signRecord,
  unlockBundle,
  uuidv7,
  wrapEpochKeyFor,
} from "@yggdrasil/crypto";
import {
  type AssetMeta,
  type EntityMeta,
  type PatientMeta,
  type SeriesMeta,
  type StudyMeta,
  validate,
} from "@yggdrasil/specs";
import { fromBase64, ok, type Schemas, Session, toBase64 } from "./seed/client.ts";
import { ctSeries, niftiVolume, photoPng } from "./seed/synthetic.ts";

const root = new URL("..", import.meta.url).pathname;
/** Where recovery codes and server logs go; the E2E suite seeds its own database into another. */
const SEED_DIR = process.env.YGG_SEED_DIR ?? `${root}.seed`;
const USERS_FILE = `${SEED_DIR}/users.json`;
const API_PORT = 8190;
const API_URL = `http://127.0.0.1:${API_PORT}`;
const WEB_ORIGIN = "http://localhost:5173";
const SLUG = "seed-demo";

const ADA = "ada@seed.example.org";
const BRUNO = "bruno@seed.example.org";
const CHIARA = "chiara@seed.example.org";
const SUPERADMIN = "superadmin@seed.example.org";

/** Settings of the API and worker this script runs: the development ones, without the
 * sign-in rate limits that repeated runs would trip. */
const serverEnv = {
  ...process.env,
  YGG_WEB_ORIGINS: JSON.stringify([WEB_ORIGIN]),
  YGG_AUTH_REQUESTS_PER_IP: "100000",
  YGG_OTP_REQUESTS_PER_EMAIL: "1000",
  YGG_LOG_LEVEL: "WARNING",
};

type StoredUsers = Record<string, { userId: string; recoveryCode: string }>;

interface Person {
  readonly email: string;
  readonly session: Session;
  readonly userId: string;
  readonly identity: Identity;
}

function log(message: string): void {
  console.log(`seed: ${message}`);
}

// --- Processes ---------------------------------------------------------------------------------

function admin(...args: string[]): string {
  return execFileSync("uv", ["run", "ygg-admin", ...args], {
    cwd: root,
    env: serverEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function startServers(): ChildProcess[] {
  const output = openSync(`${SEED_DIR}/servers.log`, "a");
  const options: SpawnOptions = { cwd: root, env: serverEnv, stdio: ["ignore", output, output] };
  return [
    spawn(
      "uv",
      ["run", "uvicorn", "ygg_api.app:create_app", "--factory", "--port", String(API_PORT)],
      options,
    ),
    spawn("uv", ["run", "ygg-worker"], options),
  ];
}

async function waitForApi(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      if ((await fetch(`${API_URL}/v1/health/ready`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`the API did not start; see ${SEED_DIR}/servers.log`);
}

// --- Accounts and keys -------------------------------------------------------------------------

function readUsers(): StoredUsers {
  return existsSync(USERS_FILE)
    ? (JSON.parse(readFileSync(USERS_FILE, "utf8")) as StoredUsers)
    : {};
}

function writeUsers(users: StoredUsers): void {
  writeFileSync(USERS_FILE, `${JSON.stringify(users, null, 2)}\n`, { mode: 0o600 });
}

/** Signs `email` in and returns its identity, setting one up on first use. */
async function person(email: string, users: StoredUsers): Promise<Person> {
  const session = new Session(API_URL, WEB_ORIGIN);
  const me = await session.signIn(email);
  const stored = await session.api.GET("/v1/me/keys");
  if (stored.data) {
    const saved = users[email];
    const slot = stored.data.slots.find((s) => s.kind === "recovery");
    if (!saved || !slot) {
      throw new Error(
        `${email} has keys but ${USERS_FILE} has no recovery code for them; ` +
          "reset the development database (`make dev-down`, remove its volume, `make dev-up`)",
      );
    }
    const unlocked = await unlockBundle(
      {
        userId: me.id,
        publicKeys: {
          x25519: fromBase64(stored.data.x25519),
          ed25519: fromBase64(stored.data.ed25519),
        },
        sealed: fromBase64(stored.data.bundle),
        slots: stored.data.slots.map((s) => ({
          kind: s.kind,
          id: s.id,
          wrapped: fromBase64(s.wrapped),
        })),
      },
      slot.id,
      { kind: "recovery", code: saved.recoveryCode },
    );
    return { email, session, userId: me.id, identity: unlocked.identity };
  }
  const identity = generateIdentity();
  const recoveryCode = generateRecoveryCode();
  users[email] = { userId: me.id, recoveryCode };
  writeUsers(users); // Before the keys exist on the server, so the code is never lost.
  const { bundle } = await createKeyBundle(identity, me.id, [
    { kind: "recovery", code: recoveryCode },
  ]);
  ok(
    await session.api.PUT("/v1/me/keys", {
      body: {
        x25519: toBase64(identity.x25519.publicKey),
        ed25519: toBase64(identity.ed25519.publicKey),
        bundle: toBase64(bundle.sealed),
        slots: bundle.slots.map((s) => ({ id: s.id, kind: s.kind, wrapped: toBase64(s.wrapped) })),
      },
    }),
    `setting keys of ${email}`,
  );
  log(`identity keys for ${email}`);
  return { email, session, userId: me.id, identity };
}

// --- The signed log ----------------------------------------------------------------------------

/** An admin's client of one project: replays the log and signs records on its head. */
class Project {
  readonly id: string;
  readonly admin: Person;
  /** The replayed log; undefined while it is empty. */
  state: LogState | undefined;

  constructor(id: string, admin: Person) {
    this.id = id;
    this.admin = admin;
  }

  get url(): `/v1/projects/${string}` {
    return `/v1/projects/${this.id}`;
  }

  async replay(): Promise<LogState | undefined> {
    const entries = ok(
      await this.admin.session.api.GET("/v1/projects/{project_id}/log", {
        params: { path: { project_id: this.id }, query: { limit: 1000 } },
      }),
      "reading the log",
    );
    this.state =
      entries.length === 0
        ? undefined
        : await replayLog(
            this.id,
            entries.map((e) => ({
              record: fromBase64(e.record),
              signature: fromBase64(e.signature),
            })),
          );
    return this.state;
  }

  /** The replayed log, which must not be empty. */
  get log(): LogState {
    if (!this.state) throw new Error("the project log is empty");
    return this.state;
  }

  sign(body: RecordBody): Schemas["SignedRecord"] {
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

  async get(): Promise<Schemas["ProjectOut"]> {
    return ok(
      await this.admin.session.api.GET("/v1/projects/{project_id}", {
        params: { path: { project_id: this.id } },
      }),
      "reading the project",
    );
  }

  /** The current epoch key, opened from the admin's wrap. */
  async epochKey(): Promise<EpochKey> {
    const wrap = ok(
      await this.admin.session.api.GET("/v1/projects/{project_id}/wrap", {
        params: { path: { project_id: this.id } },
      }),
      "reading the epoch wrap",
    );
    const keys = await openEpochChain(
      this.id,
      this.admin.identity.x25519.privateKey,
      {
        epoch: wrap.epoch,
        key: fromBase64(wrap.key),
        chain: wrap.chain.map((c) => ({ epoch: c.epoch, key: fromBase64(c.key) })),
      },
      this.log.epochs,
    );
    const key = keys.get(wrap.epoch);
    if (!key) throw new Error("the wrap did not open the current epoch");
    return key;
  }
}

async function keyProject(project: Project): Promise<void> {
  const { api } = project.admin.session;
  const params = { path: { project_id: project.id } };
  if (!(await project.replay())) {
    const { x25519, ed25519 } = project.admin.identity;
    ok(
      await api.POST("/v1/projects/{project_id}/genesis", {
        params,
        body: project.sign({
          type: "genesis",
          x25519: x25519.publicKey,
          ed25519: ed25519.publicKey,
        }),
      }),
      "posting the genesis record",
    );
    log("genesis record");
    await project.replay();
  }
  if (project.log.epoch === 0) {
    const epoch = createProjectEpoch();
    const wraps = await Promise.all(
      [...project.log.members].map(async ([userId, member]) => ({
        recipientId: userId,
        key: toBase64(await wrapEpochKeyFor(project.id, epoch, member.x25519)),
      })),
    );
    ok(
      await api.POST("/v1/projects/{project_id}/epochs", {
        params,
        body: {
          record: project.sign({ type: "epoch", epoch: 1, publicKey: epoch.publicKey }),
          wraps,
        },
      }),
      "creating epoch 1",
    );
    log("epoch 1");
    await project.replay();
  }
}

async function sites(project: Project, names: string[]): Promise<Map<string, string>> {
  const { api } = project.admin.session;
  const params = { path: { project_id: project.id } };
  const existing = ok(
    await api.GET("/v1/projects/{project_id}/sites", { params }),
    "listing sites",
  );
  const byName = new Map(existing.map((site) => [site.name, site.id]));
  for (const name of names) {
    if (byName.has(name)) continue;
    const site = ok(
      await api.POST("/v1/projects/{project_id}/sites", { params, body: { name } }),
      `creating site ${name}`,
    );
    byName.set(name, site.id);
    log(`site ${name}`);
  }
  return byName;
}

/** Invites `member` (unless they are already) and admits them with a wrap of the current epoch. */
async function admit(
  project: Project,
  member: Person,
  role: string,
  extra: { flags?: Schemas["MemberFlags"]; siteId?: string } = {},
): Promise<void> {
  const { api } = project.admin.session;
  const params = { path: { project_id: project.id } };
  const members = ok(
    await api.GET("/v1/projects/{project_id}/members", { params, query: { limit: 500 } }),
    "listing members",
  );
  let membership = members.find((m) => m.userId === member.userId && m.state !== "removed");
  if (!membership) {
    await project.replay();
    const invitationId = uuidv7();
    membership = ok(
      await api.POST("/v1/projects/{project_id}/invitations", {
        params,
        body: {
          record: project.sign({ type: "invitation", invitationId, email: member.email, role }),
          ...extra,
        },
      }),
      `inviting ${member.email}`,
    );
    log(`invited ${member.email} as ${role}`);
  }
  if (membership.state !== "awaiting_key") return;
  await project.replay();
  const { x25519, ed25519 } = member.identity;
  const epoch = await project.epochKey();
  ok(
    await api.POST("/v1/projects/{project_id}/members/{user_id}/key", {
      params: { path: { project_id: project.id, user_id: member.userId } },
      body: {
        record: project.sign({
          type: "member-key",
          userId: member.userId,
          invitationId: membership.invitationId ?? null,
          x25519: x25519.publicKey,
          ed25519: ed25519.publicKey,
        }),
        wrap: {
          epoch: project.log.epoch,
          key: toBase64(await wrapEpochKeyFor(project.id, epoch, x25519.publicKey)),
        },
      },
    }),
    `admitting ${member.email}`,
  );
  log(`admitted ${member.email}`);
}

/**
 * Publishes `seed/manifest.json` as version 1, or, when a database seeded before the file changed
 * holds another text, as the next version (only additions keep the data valid).
 */
async function publishManifest(project: Project): Promise<void> {
  const file = readFileSync(new URL("seed/manifest.json", import.meta.url), "utf8");
  const published = (await project.get()).manifestVersion;
  const params = { path: { project_id: project.id } };
  let version = 1;
  if (published !== null) {
    const current = ok(
      await project.admin.session.api.GET("/v1/projects/{project_id}/manifests/{version}", {
        params: { path: { project_id: project.id, version: published } },
      }),
      "reading the manifest",
    );
    const withoutVersion = (text: string) => {
      const { manifestVersion: _, ...rest } = JSON.parse(text) as Record<string, unknown>;
      return JSON.stringify(rest);
    };
    if (withoutVersion(current.manifest) === withoutVersion(file)) return;
    version = published + 1;
  }
  const manifest = file.replace('"manifestVersion": 1,', `"manifestVersion": ${version},`);
  await project.replay();
  const sha256 = createHash("sha256").update(manifest, "utf8").digest();
  ok(
    await project.admin.session.api.POST("/v1/projects/{project_id}/manifests", {
      params,
      body: { manifest, record: project.sign({ type: "manifest", version, sha256 }) },
    }),
    "publishing the manifest",
  );
  log(`manifest version ${version}`);
}

// --- Encrypted data ----------------------------------------------------------------------------

/** Encrypts and uploads entities and assets as one member, under the current epoch. */
class Uploader {
  readonly member: Person;
  readonly project: Project;
  readonly epoch: number;
  readonly secret: Uint8Array;

  constructor(member: Person, project: Project, epoch: number, secret: Uint8Array) {
    this.member = member;
    this.project = project;
    this.epoch = epoch;
    this.secret = secret;
  }

  get params() {
    return { path: { project_id: this.project.id } };
  }

  meta(id: string, value: EntityMeta): Schemas["EncMeta"] {
    const checked = validate("urn:ygg:schema:data:entity-meta:1", value);
    if (!checked.ok) throw new Error(`invalid entity-meta: ${JSON.stringify(checked.errors)}`);
    const plaintext = new TextEncoder().encode(JSON.stringify(value));
    const enc = sealSmallObject(deriveObjectKey(this.secret, id), plaintext, {
      type: "entity-meta",
      objectId: id,
    });
    return { enc: toBase64(enc), epoch: this.epoch, keyMode: "derived" };
  }

  async patient(siteId: string, value: PatientMeta): Promise<string> {
    const id = uuidv7();
    const { api } = this.member.session;
    const body = { id, siteId, encMeta: this.meta(id, value) };
    ok(
      await api.POST("/v1/projects/{project_id}/patients", { params: this.params, body }),
      "patient",
    );
    return id;
  }

  async study(patientId: string, ordinal: number, value: StudyMeta): Promise<string> {
    const id = uuidv7();
    const { api } = this.member.session;
    const body = { id, patientId, ordinal, encMeta: this.meta(id, value) };
    ok(await api.POST("/v1/projects/{project_id}/studies", { params: this.params, body }), "study");
    return id;
  }

  async series(
    studyId: string,
    modality: string,
    plugin: string,
    value: SeriesMeta,
  ): Promise<string> {
    const id = uuidv7();
    const { api } = this.member.session;
    const body = {
      id,
      studyId,
      modality,
      plugin,
      encMeta: this.meta(id, value),
      // Synthetic data holds nothing to remove: the receipt says so rather than name a profile.
      deidReceipt: {
        profile: { id: "synthetic", version: 1 },
        options: [],
        tool: { name: "@yggdrasil/scripts", version: "0.0.0" },
        riskFlags: [],
      },
    };
    ok(await api.POST("/v1/projects/{project_id}/series", { params: this.params, body }), "series");
    return id;
  }

  /** Encrypts each file as a YGG1 container, uploads it and completes it. */
  async assets(seriesId: string, files: { bytes: Uint8Array; meta: AssetMeta }[]): Promise<void> {
    const { api } = this.member.session;
    const prepared = await Promise.all(
      files.map(async ({ bytes, meta }) => {
        const id = uuidv7();
        const params = {
          key: deriveObjectKey(this.secret, id),
          assetId: id,
          epoch: this.epoch,
          keyMode: "derived" as const,
          plaintextLength: bytes.length,
        };
        const parts: Uint8Array[] = [];
        for await (const part of encryptAsset(params, [bytes])) parts.push(part);
        const container = Buffer.concat(parts);
        return { id, container, meta };
      }),
    );
    const slots = ok(
      await api.POST("/v1/projects/{project_id}/assets", {
        params: this.params,
        body: {
          assets: prepared.map(({ id, container, meta }) => ({
            id,
            seriesId,
            size: container.length,
            chunkSize: 65536 as const,
            sha256: createHash("sha256").update(container).digest("base64"),
            encMeta: this.meta(id, meta),
          })),
        },
      }),
      "requesting upload slots",
    );
    for (const [index, slot] of slots.slots.entries()) {
      const container = prepared[index]?.container;
      if (!container || slot.upload.method !== "put") throw new Error("unexpected upload slot");
      const put = await fetch(slot.upload.url, { method: "PUT", body: container });
      if (!put.ok) throw new Error(`uploading ${slot.id}: ${put.status} ${await put.text()}`);
      ok(
        await api.POST("/v1/projects/{project_id}/assets/{asset_id}/complete", {
          params: { path: { project_id: this.project.id, asset_id: slot.id } },
        }),
        "completing an upload",
      );
    }
  }
}

async function seedData(
  project: Project,
  ada: Person,
  chiara: Person,
  siteIds: Map<string, string>,
): Promise<void> {
  const existing = ok(
    await ada.session.api.GET("/v1/projects/{project_id}/patients", {
      params: { path: { project_id: project.id }, query: { limit: 1 } },
    }),
    "listing patients",
  );
  if (existing.items.length > 0) {
    log("data already present");
    return;
  }
  const key = await project.epochKey();
  const secret = await epochSecret(project.id, key);
  const modena = siteIds.get("Modena") ?? "";
  const bologna = siteIds.get("Bologna") ?? "";

  // Metadata follows specs/data/entity-meta-v1; the clinical form is the manifest's.
  const asAda = new Uploader(ada, project, key.epoch, secret);
  const first = await asAda.patient(modena, {
    kind: "patient",
    pseudonym: "SEED-001",
    form: { sex: { choice: "female" }, age: { value: 54 } },
  });
  const baseline = await asAda.study(first, 0, {
    kind: "study",
    timepoint: "baseline",
    date: "2020-01-15",
    label: "baseline",
  });
  const ct = ctSeries("SEED-001");
  // ctSeries's geometry: 64×64 pixels of 4 mm, 16 slices 5 mm apart, centred on the origin.
  const ctOrigin = -(63 * 4) / 2;
  const ctId = await asAda.series(baseline, "ct", "ygg.volume@1", {
    kind: "series",
    description: "Synthetic CT phantom",
    header: { Modality: "CT", SliceThickness: 5 },
    geometry: {
      dimensions: [64, 64, 16],
      spacing: [4, 4, 5],
      origin: [ctOrigin, ctOrigin, -40],
      direction: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    },
  });
  await asAda.assets(
    ctId,
    ct.files.map((bytes, index) => ({
      bytes,
      meta: {
        kind: "asset",
        format: "dicom",
        mediaType: "application/dicom",
        dicom: {
          instanceNumber: index + 1,
          rows: 64,
          columns: 64,
          imagePositionPatient: [ctOrigin, ctOrigin, (index - 8) * 5],
          imageOrientationPatient: [1, 0, 0, 0, 1, 0],
          pixelSpacing: [4, 4],
        },
      },
    })),
  );
  // niftiVolume's RAS sform (4 mm, centred) in LPS.
  const mrId = await asAda.series(baseline, "mri", "ygg.volume@1", {
    kind: "series",
    description: "Synthetic MR volume",
    geometry: {
      dimensions: [48, 48, 24],
      spacing: [4, 4, 4],
      origin: [94, 94, -46],
      direction: [
        [-1, 0, 0],
        [0, -1, 0],
        [0, 0, 1],
      ],
    },
  });
  await asAda.assets(mrId, [
    {
      bytes: niftiVolume(),
      meta: { kind: "asset", format: "nifti", mediaType: "application/x-nifti" },
    },
  ]);
  log("patient SEED-001: CT (DICOM) and MR (NIfTI)");

  const asChiara = new Uploader(chiara, project, key.epoch, secret);
  const second = await asChiara.patient(bologna, {
    kind: "patient",
    pseudonym: "SEED-002",
    form: { sex: { choice: "male" }, age: { value: 61 } },
  });
  const visit = await asChiara.study(second, 0, {
    kind: "study",
    timepoint: "baseline",
    date: "2021-03-02",
    label: "baseline",
  });
  const photoId = await asChiara.series(visit, "photo", "ygg.image2d@1", {
    kind: "series",
    description: "Synthetic lesion photo",
  });
  await asChiara.assets(photoId, [
    {
      bytes: photoPng(),
      meta: {
        kind: "asset",
        format: "png",
        mediaType: "image/png",
        image: { width: 256, height: 192 },
      },
    },
  ]);
  log("patient SEED-002: photo (PNG), uploaded by the annotator");
}

async function seedSecret(project: Project): Promise<void> {
  const { api } = project.admin.session;
  const params = { path: { project_id: project.id } };
  const existing = ok(await api.GET("/v1/projects/{project_id}/secrets", { params }), "secrets");
  if (existing.some((s) => s.name === "deid-uid")) return;
  const key = await project.epochKey();
  const id = uuidv7();
  const enc = sealSmallObject(
    deriveObjectKey(await epochSecret(project.id, key), id),
    randomBytes(32),
    {
      type: "project-secret",
      objectId: id,
    },
  );
  ok(
    await api.PUT("/v1/projects/{project_id}/secrets/{name}", {
      params: { path: { project_id: project.id, name: "deid-uid" } },
      body: { enc: toBase64(enc), id, epoch: key.epoch },
    }),
    "setting the de-identification secret",
  );
  log("de-identification UID secret");
}

/** The project's protocol and notes, encrypted as `project-text`. */
async function seedTexts(project: Project): Promise<void> {
  const current = await project.get();
  if (current.protocol) return;
  const key = await project.epochKey();
  const secret = await epochSecret(project.id, key);
  const text = (plaintext: string) => {
    const id = uuidv7();
    const enc = sealSmallObject(deriveObjectKey(secret, id), new TextEncoder().encode(plaintext), {
      type: "project-text",
      objectId: id,
    });
    return { enc: toBase64(enc), id, epoch: key.epoch };
  };
  ok(
    await project.admin.session.api.PATCH("/v1/projects/{project_id}", {
      params: { path: { project_id: project.id } },
      body: {
        protocol: text(
          "Synthetic demo protocol: annotate the CT phantom, the MR volume and the lesion photo. No patient data.",
        ),
        notes: text("Seeded by make seed for development."),
      },
    }),
    "setting the protocol and notes",
  );
  log("encrypted protocol and notes");
}

// --- Main --------------------------------------------------------------------------------------

async function seed(): Promise<void> {
  await ready();
  for (const email of [ADA, BRUNO, CHIARA]) admin("create-user", email);
  admin("create-superadmin", SUPERADMIN);
  const users = readUsers();
  const ada = await person(ADA, users);
  const bruno = await person(BRUNO, users);
  const chiara = await person(CHIARA, users);

  const listed = ok(await ada.session.api.GET("/v1/projects"), "listing projects");
  let projectId = listed.find((p) => p.slug === SLUG)?.id;
  if (!projectId) {
    projectId = admin(
      "create-project",
      "--slug",
      SLUG,
      "--title",
      "Demo: synthetic imaging",
      "--admin-email",
      ADA,
    );
    log(`project ${SLUG} (${projectId})`);
  }
  const project = new Project(projectId, ada);
  await keyProject(project);
  await admit(project, bruno, "admin");
  const siteIds = await sites(project, ["Modena", "Bologna"]);
  await admit(project, chiara, "annotator", {
    flags: { canUpload: true, reviewer: false, canRunProcessors: false, canExport: false },
    siteId: siteIds.get("Bologna") ?? "",
  });
  const status = (await project.get()).status;
  if (status !== "active") throw new Error(`the project is ${status}, not active`);
  await publishManifest(project);
  await seedSecret(project);
  await seedTexts(project);
  await seedData(project, ada, chiara, siteIds);
  await project.replay();
  log(`done: ${SLUG} is active at epoch ${project.log.epoch}; recovery codes in ${USERS_FILE}`);
}

mkdirSync(SEED_DIR, { recursive: true });
const servers = startServers();
try {
  await waitForApi();
  await seed();
} finally {
  for (const server of servers) server.kill("SIGTERM");
}
