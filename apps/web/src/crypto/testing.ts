/**
 * Test harness for the worker's project operations (Vitest, node + `fake-indexeddb`): workers
 * over a `MessageChannel`, and `ProjectLog`, which plays the server and an admin's client.
 */
import {
  type BoundContext,
  createProjectEpoch,
  type EpochKey,
  generateIdentity,
  type Identity,
  type OutputType,
  type RecordBody,
  randomObjectKey,
  ready,
  recordHash,
  type SignedRecordBytes,
  sealBoundObject,
  sealKey,
  signOutput,
  signRecord,
  uuidv7,
} from "@yggdrasil/crypto";
import { type Endpoint, expose, type Remote, RpcError, wrap } from "@yggdrasil/plugin-api/rpc";
import { afterEach, expect } from "vitest";
import {
  createKeyService,
  type KeyService,
  type LogEntryBytes,
  type StoredBundle,
} from "./service.ts";

const channels: MessagePort[] = [];

afterEach(() => {
  for (const port of channels.splice(0)) port.close();
});

export function worker(): Remote<KeyService> {
  const { port1, port2 } = new MessageChannel();
  channels.push(port1, port2);
  expose(createKeyService(), port1 as unknown as Endpoint, ready());
  return wrap<KeyService>(port2 as unknown as Endpoint);
}

export async function rejection(promise: Promise<unknown>): Promise<RpcError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RpcError);
  return error as RpcError;
}

export interface Person {
  readonly userId: string;
  readonly identity: Identity;
}

export class ProjectLog {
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

  /**
   * A server-encrypted project (YGG1 1.16): the server founds its log, as the member whose ID is the
   * project's own, and names its escrow key; then epoch 1, whose key it holds.
   */
  static async founded(projectId = uuidv7()): Promise<{ log: ProjectLog; epoch: EpochKey }> {
    const identity = generateIdentity();
    const log = await ProjectLog.create({ userId: projectId, identity }, projectId);
    await log.append({ type: "escrow", x25519: identity.x25519.publicKey });
    await log.append({ type: "escrow-signer", ed25519: identity.ed25519.publicKey });
    const epoch = createProjectEpoch();
    await log.publishEpoch(epoch);
    return { log, epoch };
  }

  async append(body: RecordBody, signer: Person = this.admin): Promise<void> {
    const signed = signRecord(signer.identity.ed25519.privateKey, {
      ...body,
      projectId: this.projectId,
      seq: this.entries.length + 1,
      previous: this.head,
      signer: signer.userId,
    });
    await this.push(signed);
  }

  /** Appends a record signed elsewhere (by a worker), as the server stores it. */
  async push({ record, signature }: SignedRecordBytes): Promise<void> {
    this.entries.push({ seq: this.entries.length + 1, record, signature });
    this.head = await recordHash(record);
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

export function person(): Person {
  return { userId: uuidv7(), identity: generateIdentity() };
}

/** A member's worker, set up with a new identity and a device key. */
export async function member(): Promise<{ keys: Remote<KeyService>; bundle: StoredBundle }> {
  const keys = worker();
  const bundle = await keys.setUp(uuidv7());
  return { keys, bundle };
}

/** The same member in a new worker (a reload): only IndexedDB is left. */
export async function reload(bundle: StoredBundle): Promise<Remote<KeyService>> {
  const keys = worker();
  await keys.unlock(bundle, { kind: "device" });
  return keys;
}

/** The server's answer to `POST …/identity`: `identity`, sealed to the worker's one-time key. */
export async function answerIdentity(
  keys: Remote<KeyService>,
  userId: string,
  projectId: string,
  identity: Identity,
): Promise<void> {
  const recipient = await keys.recipientFor(userId, projectId);
  const context = { subjectId: projectId, epoch: 1 };
  await keys.takeIdentity(projectId, {
    epoch: 1,
    x25519: await sealKey(recipient, identity.x25519.privateKey, {
      ...context,
      purpose: "member-encryption-key",
    }),
    ed25519: await sealKey(recipient, identity.ed25519.privateKey, {
      ...context,
      purpose: "member-signing-key",
    }),
  });
}

/** What the page does: fetch from the worker's cursor and hand the records over. */
export async function sync(keys: Remote<KeyService>, log: ProjectLog) {
  const after = await keys.logCursor(log.projectId);
  return keys.syncLog(log.projectId, after, log.after(after));
}

/**
 * A processor registered in `log` by its admin, writing outputs as the SDK does (YGG1 1.1):
 * small objects of version 2 under a random key sealed to the epoch key, each signed (§6.2).
 */
export class TestProcessor {
  readonly processorId = uuidv7();
  readonly identity = generateIdentity();
  private constructor(private readonly log: ProjectLog) {}

  static async register(
    log: ProjectLog,
    { entryId = "threshold", access = "per-job" as "per-job" | "full-project" } = {},
  ): Promise<TestProcessor> {
    const processor = new TestProcessor(log);
    await log.append({
      type: "processor",
      processorId: processor.processorId,
      entryId,
      descriptorSha256: new Uint8Array(32).fill(7),
      x25519: processor.identity.x25519.publicKey,
      ed25519: processor.identity.ed25519.publicKey,
      access,
    });
    return processor;
  }

  /** The output signature over `content` (an asset's header, a sealed small object). */
  async sign(
    type: OutputType,
    objectId: string,
    epoch: number,
    sealedKey: Uint8Array,
    content: Uint8Array,
    revision = 0,
    statementHash: Uint8Array | null = null,
  ): Promise<Uint8Array> {
    const root = await recordHash(this.log.at(1).record);
    return signOutput(this.identity.ed25519.privateKey, {
      root,
      processorId: this.processorId,
      type,
      objectId,
      revision,
      epoch,
      sealedKey,
      content,
      statementHash,
    });
  }

  /** A signed small object sealed to `epoch`, bound to `context` (without the project). */
  async seal(
    epoch: EpochKey,
    objectId: string,
    plaintext: Uint8Array,
    context: BoundContext,
    revision = 0,
    statementHash: Uint8Array | null = null,
  ): Promise<{ sealedKey: Uint8Array; ciphertext: Uint8Array; signature: Uint8Array }> {
    const key = randomObjectKey();
    const sealedKey = await sealKey(epoch.publicKey, key, {
      purpose: "object-key",
      subjectId: objectId,
      epoch: epoch.epoch,
    });
    const ciphertext = sealBoundObject(key, plaintext, { context, objectId, revision });
    const type = context.type as OutputType;
    const signature = await this.sign(
      type,
      objectId,
      epoch.epoch,
      sealedKey,
      ciphertext,
      revision,
      statementHash,
    );
    return { sealedKey, ciphertext, signature };
  }
}
