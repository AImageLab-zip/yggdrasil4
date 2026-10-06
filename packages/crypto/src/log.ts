import { equalBytes, requireLength } from "./bytes.ts";
import { authenticationFailed, invalidArgument, rejected } from "./errors.ts";
import { verifySignature } from "./identity.ts";
import {
  decodeRecord,
  type LogRecord,
  type ProcessorAccess,
  recordHash,
  type SignedRecordBytes,
} from "./record.ts";
import { uuidToBytes } from "./uuid.ts";

// Replaying the signed project log: admin set, epochs, pinning (specs/ygg1 §14).

export interface Member {
  readonly role: string;
  readonly x25519: Uint8Array;
  readonly ed25519: Uint8Array;
}

export interface Invitation {
  readonly email: string;
  readonly role: string;
  readonly status: "pending" | "accepted" | "revoked";
}

export interface ProcessorEntry {
  readonly entryId: string;
  readonly descriptorSha256: Uint8Array;
  readonly x25519: Uint8Array;
  readonly ed25519: Uint8Array;
  readonly access: ProcessorAccess;
  readonly active: boolean;
}

export interface EpochEntry {
  readonly publicKey: Uint8Array;
  /** Hash of the `epoch` record that published the key. */
  readonly recordHash: Uint8Array;
}

/** What a replayed log establishes (§14.1). Keep it to continue from its head. */
export interface LogState {
  readonly projectId: string;
  /** Hash of the genesis record: pin it on first contact. */
  readonly root: Uint8Array;
  readonly head: { readonly seq: number; readonly hash: Uint8Array };
  readonly members: ReadonlyMap<string, Member>;
  readonly invitations: ReadonlyMap<string, Invitation>;
  readonly processors: ReadonlyMap<string, ProcessorEntry>;
  readonly epochs: ReadonlyMap<number, EpochEntry>;
  /** The current epoch; 0 before the first epoch record. */
  readonly epoch: number;
  readonly manifest: { readonly version: number; readonly sha256: Uint8Array } | null;
}

export interface ReplayOptions {
  /** A state from an earlier replay: the entries must continue from its head. */
  readonly state?: LogState;
  /** The pinned root, or a root trust anchor, for a replay from `seq` 1. */
  readonly root?: Uint8Array;
  /**
   * A trust anchor that is an admin's Ed25519 public key, for a replay from `seq` 1 (§14.2): some
   * record of the replay must be signed by it as an admin, else `rejected`.
   */
  readonly anchorSigner?: Uint8Array;
}

const ADMIN = "admin";

/** The admin set: user ID → Ed25519 public key. */
export function adminSet(state: LogState): Map<string, Uint8Array> {
  const admins = new Map<string, Uint8Array>();
  for (const [userId, member] of state.members) {
    if (member.role === ADMIN) admins.set(userId, member.ed25519);
  }
  return admins;
}

/**
 * Replays signed records in log order, verifying every signature against the admin set and
 * applying the rules of §14.1. All-or-nothing: on error, `options.state` is left as it was.
 */
export async function replayLog(
  projectId: string,
  entries: Iterable<SignedRecordBytes>,
  options: ReplayOptions = {},
): Promise<LogState> {
  uuidToBytes(projectId);
  const base = options.state;
  if (base && base.projectId !== projectId) throw rejected("state of another project");
  const members = new Map(base?.members);
  const invitations = new Map(base?.invitations);
  const processors = new Map(base?.processors);
  const epochs = new Map(base?.epochs);
  let root = base?.root;
  let head = base?.head ?? { seq: 0, hash: new Uint8Array(32) };
  let epoch = base?.epoch ?? 0;
  let manifest = base?.manifest ?? null;
  const { anchorSigner } = options;
  if (anchorSigner && base) throw invalidArgument("an anchor applies to a replay from seq 1");
  if (anchorSigner) requireLength(anchorSigner, 32, "anchor key");
  let anchored = false;

  const isAdmin = (userId: string) => members.get(userId)?.role === ADMIN;
  const keepAnAdmin = () => {
    if (![...members.values()].some((m) => m.role === ADMIN))
      throw rejected("no admin would remain");
  };

  for (const { record: bytes, signature } of entries) {
    const r: LogRecord = decodeRecord(bytes);
    if (r.projectId !== projectId) throw rejected("record of another project");
    if (r.seq !== head.seq + 1 || !equalBytes(r.previous, head.hash)) {
      throw rejected(`record ${r.seq} does not continue the log at ${head.seq}`);
    }
    if ((r.seq === 1) !== (r.type === "genesis")) throw rejected("genesis must be record 1");
    const signingKey =
      r.type === "genesis"
        ? r.ed25519
        : isAdmin(r.signer)
          ? members.get(r.signer)?.ed25519
          : undefined;
    if (!signingKey) throw rejected(`record ${r.seq}: signer is not an admin`);
    if (!verifySignature(signingKey, bytes, signature)) {
      throw authenticationFailed(`record ${r.seq}: bad signature`);
    }
    if (anchorSigner && equalBytes(signingKey, anchorSigner)) anchored = true;
    const hash = await recordHash(bytes);
    const fail = (why: string) => rejected(`record ${r.seq} (${r.type}): ${why}`);

    switch (r.type) {
      case "genesis":
        if (options.root && !equalBytes(options.root, hash)) throw fail("the root changed");
        root = hash;
        members.set(r.signer, { role: ADMIN, x25519: r.x25519, ed25519: r.ed25519 });
        break;
      case "invitation":
        if (invitations.has(r.invitationId)) throw fail("invitation ID reused");
        invitations.set(r.invitationId, { email: r.email, role: r.role, status: "pending" });
        break;
      case "member-key": {
        const keys = { x25519: r.x25519, ed25519: r.ed25519 };
        const current = members.get(r.userId);
        if (r.invitationId === null) {
          if (!current) throw fail("key change for a non-member");
          members.set(r.userId, { ...current, ...keys });
        } else {
          const invitation = invitations.get(r.invitationId);
          if (invitation?.status !== "pending") throw fail("no pending invitation");
          if (current) throw fail("already a member");
          invitations.set(r.invitationId, { ...invitation, status: "accepted" });
          members.set(r.userId, { role: invitation.role, ...keys });
        }
        break;
      }
      case "role-change": {
        const current = members.get(r.userId);
        if (!current || current.role === r.role) throw fail("not a member, or the same role");
        members.set(r.userId, { ...current, role: r.role });
        keepAnAdmin();
        break;
      }
      case "removal": {
        const invitation = invitations.get(r.subjectId);
        const processor = processors.get(r.subjectId);
        if (members.delete(r.subjectId)) keepAnAdmin();
        else if (invitation?.status === "pending") {
          invitations.set(r.subjectId, { ...invitation, status: "revoked" });
        } else if (processor?.active) processors.set(r.subjectId, { ...processor, active: false });
        else throw fail("nothing to remove");
        break;
      }
      case "epoch":
        if (r.epoch !== epoch + 1) throw fail(`epoch ${r.epoch} does not follow ${epoch}`);
        epoch = r.epoch;
        epochs.set(epoch, { publicKey: r.publicKey, recordHash: hash });
        break;
      case "manifest": {
        const latest = manifest?.version ?? 0;
        if (r.version !== latest + 1) throw fail(`version ${r.version} does not follow ${latest}`);
        manifest = { version: r.version, sha256: r.sha256 };
        break;
      }
      case "processor": {
        if (processors.has(r.processorId)) throw fail("processor ID reused");
        const { entryId, descriptorSha256, x25519, ed25519, access } = r;
        processors.set(r.processorId, {
          entryId,
          descriptorSha256,
          x25519,
          ed25519,
          access,
          active: true,
        });
        break;
      }
    }
    head = { seq: r.seq, hash };
  }

  if (!root) throw rejected("the log has no genesis record");
  if (anchorSigner && !anchored) throw rejected("no record is signed by the anchor key");
  return { projectId, root, head, members, invitations, processors, epochs, epoch, manifest };
}

/**
 * Checks that `record` is the logged record of the current epoch (§14.2), as a processor or
 * client does before sealing to the epoch key. Returns the epoch and its public key.
 */
export async function verifyEpochRecord(
  state: LogState,
  record: Uint8Array,
): Promise<{ epoch: number; publicKey: Uint8Array }> {
  const current = state.epochs.get(state.epoch);
  if (!current || !equalBytes(await recordHash(record), current.recordHash)) {
    throw rejected("not the record of the current epoch");
  }
  return { epoch: state.epoch, publicKey: current.publicKey };
}
