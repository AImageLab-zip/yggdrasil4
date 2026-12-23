/**
 * What the development scripts share: the API and worker they run, the seeded accounts (signed in
 * with codes from Mailpit, keys unlocked with the device keys in `.seed/users.json`, which a
 * browser can hold as its own: `apps/web/e2e/helpers.ts`'s `holdDeviceKey`), and an admin's
 * client of one project that replays its log and signs records on its head.
 */
import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import {
  createKeyBundle,
  type EpochKey,
  generateIdentity,
  type Identity,
  type LogRecord,
  type LogState,
  openEpochChain,
  type RecordBody,
  replayLog,
  type SlotSecret,
  serverIsAdmin,
  signRecord,
  stretchPassword,
  unlockBundle,
} from "@yggdrasil/crypto";
import { fromBase64, identityIn, ok, type Schemas, Session, toBase64 } from "./client.ts";

const root = new URL("../..", import.meta.url).pathname;

/**
 * The data password of every seeded and E2E account (specs/ygg1 §11.3), to unlock them in a new
 * browser by hand. Development data only.
 */
export const SEED_PASSWORD = "seed password, development only";

let seedSecret: Promise<SlotSecret> | undefined;
/**
 * `SEED_PASSWORD` stretched once per process with a fixed salt: Argon2id takes most of a second,
 * and each account's slot key still differs, as it binds the slot ID (§11.3).
 */
export function seedPasswordSecret(): Promise<SlotSecret> {
  seedSecret ??= stretchPassword(SEED_PASSWORD, new Uint8Array(16).fill(7)).then((stretched) => ({
    kind: "password" as const,
    ...stretched,
  }));
  return seedSecret;
}
/** Where device keys and server logs go; the E2E suite seeds its own database into another. */
export const SEED_DIR = process.env.YGG_SEED_DIR ?? `${root}.seed`;
export const USERS_FILE = `${SEED_DIR}/users.json`;
/** The web app's origin, which the API's `Origin` check and links use; another stack's app URL
 * with `YGG_SEED_WEB_ORIGIN` (the smoke test's). */
export const WEB_ORIGIN = process.env.YGG_SEED_WEB_ORIGIN ?? "http://localhost:5173";
/** An API that is already running (the smoke stack's app URL), instead of the one the scripts
 * start against the development database. */
export const EXTERNAL_API = process.env.YGG_SEED_API_URL;
export const SLUG = "seed-demo";
export const ADA = "ada@seed.example.org";

/** Settings of the API and worker the scripts run: the development ones, without the sign-in
 * rate limits that repeated runs would trip. */
export const serverEnv = {
  ...process.env,
  YGG_WEB_ORIGINS: JSON.stringify([WEB_ORIGIN]),
  YGG_AUTH_REQUESTS_PER_IP: "100000",
  YGG_OTP_REQUESTS_PER_EMAIL: "1000",
  YGG_LOG_LEVEL: "WARNING",
};

/**
 * The seeded accounts: each one's device slot and the raw bytes of its device key (base64), the
 * key a trusted browser keeps non-extractable in IndexedDB (specs/ygg1 §11.2). Development data.
 */
export type StoredUsers = Record<string, { userId: string; deviceSlot: string; deviceKey: string }>;

/** A device key from its raw bytes, as a browser holds it: AES-GCM-256, non-extractable. */
export function importDeviceKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw.slice(), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export interface Person {
  readonly email: string;
  readonly session: Session;
  readonly userId: string;
  readonly identity: Identity;
}

// --- Processes ---------------------------------------------------------------------------------

/** The API on `port` and a job worker (which sends the sign-in emails), logging to `.seed/`. */
export function startServers(port: number): ChildProcess[] {
  const output = openSync(`${SEED_DIR}/servers.log`, "a");
  const options: SpawnOptions = { cwd: root, env: serverEnv, stdio: ["ignore", output, output] };
  return [
    spawn(
      "uv",
      ["run", "uvicorn", "ygg_api.app:create_app", "--factory", "--port", String(port)],
      options,
    ),
    spawn("uv", ["run", "ygg-worker"], options),
  ];
}

/**
 * Runs `work` against the API: `YGG_SEED_API_URL` when set, else an API (and job worker) started
 * on `port` against the development database and stopped afterwards.
 */
export async function withApi(
  port: number,
  work: (apiUrl: string) => Promise<void>,
): Promise<void> {
  if (EXTERNAL_API) {
    await waitForApi(EXTERNAL_API);
    await work(EXTERNAL_API);
    return;
  }
  const apiUrl = `http://127.0.0.1:${port}`;
  const servers = startServers(port);
  try {
    await waitForApi(apiUrl);
    await work(apiUrl);
  } finally {
    for (const server of servers) server.kill("SIGTERM");
  }
}

export async function waitForApi(apiUrl: string): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      if ((await fetch(`${apiUrl}/v1/health/ready`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`the API did not start; see ${SEED_DIR}/servers.log`);
}

// --- Accounts and keys -------------------------------------------------------------------------

export function readUsers(): StoredUsers {
  return existsSync(USERS_FILE)
    ? (JSON.parse(readFileSync(USERS_FILE, "utf8")) as StoredUsers)
    : {};
}

function writeUsers(users: StoredUsers): void {
  writeFileSync(USERS_FILE, `${JSON.stringify(users, null, 2)}\n`, { mode: 0o600 });
}

/**
 * Signs `email` in and returns its identity: unlocked with the stored device key, or set up on
 * first use when `create` is true.
 */
export async function person(
  apiUrl: string,
  email: string,
  users: StoredUsers,
  { create = true, log = (_: string) => {} } = {},
): Promise<Person> {
  const session = new Session(apiUrl, WEB_ORIGIN);
  const me = await session.signIn(email);
  const stored = await session.api.GET("/v1/me/keys");
  if (stored.data) {
    const saved = users[email];
    const slot = stored.data.slots.find((s) => s.kind === "device" && s.id === saved?.deviceSlot);
    if (!saved || !slot) {
      throw new Error(
        `${email} has keys but ${USERS_FILE} has no device key for them; ` +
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
      { kind: "device", key: await importDeviceKey(fromBase64(saved.deviceKey)) },
    );
    return { email, session, userId: me.id, identity: unlocked.identity };
  }
  if (!create) throw new Error(`${email} has no keys yet; run \`make seed\` first`);
  const identity = generateIdentity();
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const { bundle } = await createKeyBundle(identity, me.id, [
    { kind: "device", key: await importDeviceKey(raw) },
    await seedPasswordSecret(),
  ]);
  const deviceSlot = bundle.slots[0]?.id ?? "";
  users[email] = { userId: me.id, deviceSlot, deviceKey: toBase64(raw) };
  writeUsers(users); // Before the keys exist on the server, so the key is never lost.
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
export class Project {
  readonly id: string;
  readonly admin: Person;
  /** The replayed log; undefined while it is empty. */
  state: LogState | undefined;
  /** The identity the admin goes by here: their own, or the one the server holds (spec §8). */
  identity: Identity;

  constructor(id: string, admin: Person) {
    this.id = id;
    this.admin = admin;
    this.identity = admin.identity;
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
    if (this.state && serverIsAdmin(this.state)) {
      this.identity = await identityIn(this.admin.session, this.id, this.admin.identity);
    }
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
    const signed = signRecord(this.identity.ed25519.privateKey, record);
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

  /** The epoch keys the admin's wrap opens, by epoch. */
  async epochKeys(): Promise<Map<number, EpochKey>> {
    const wrap = ok(
      await this.admin.session.api.GET("/v1/projects/{project_id}/wrap", {
        params: {
          path: { project_id: this.id },
          query: { held: this.identity !== this.admin.identity },
        },
      }),
      "reading the epoch wrap",
    );
    return openEpochChain(
      this.id,
      this.identity.x25519.privateKey,
      {
        epoch: wrap.epoch,
        key: fromBase64(wrap.key),
        chain: wrap.chain.map((c) => ({ epoch: c.epoch, key: fromBase64(c.key) })),
      },
      this.log.epochs,
    );
  }

  /** The current epoch key, opened from the admin's wrap. */
  async epochKey(): Promise<EpochKey> {
    const keys = await this.epochKeys();
    const key = keys.get(Math.max(...keys.keys()));
    if (!key) throw new Error("the wrap did not open the current epoch");
    return key;
  }
}
