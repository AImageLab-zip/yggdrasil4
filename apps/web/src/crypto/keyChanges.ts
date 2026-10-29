/**
 * The key changes of a replayed log (specs/ygg1 §14.3: clients SHOULD show every key change they
 * replay, naming the admin who signed it). Only records `replayLog` accepted are read here: the
 * caller replays first, then lists what the records changed.
 */
import { decodeRecord, type LogState } from "@yggdrasil/crypto";
import type { KeyChange } from "./trust.ts";

/** A log record as the page hands it over: its bytes and when the server says it logged it. */
export interface ReplayedEntry {
  readonly record: Uint8Array;
  readonly loggedAt?: string;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function keysOf(x25519: Uint8Array, ed25519: Uint8Array): string {
  return hex(x25519) + hex(ed25519);
}

/**
 * The key changes among `entries`, which continue `before` (the state the replay started from;
 * none when the entries start at `seq` 1) and which `replayLog` accepted. Invitations and
 * manifests change no key and are left out. Each record is read against the state just before
 * it (specs/ygg1 §14.1, YGG1 1.3; review finding R1-M2): a removal names a member, an invitation
 * or a processor according to what its subject was then, never according to the final state,
 * whose maps a later record may have changed.
 */
export function keyChanges(entries: readonly ReplayedEntry[], before?: LogState): KeyChange[] {
  const members = new Set(before?.members.keys());
  const invitations = new Map(
    [...(before?.invitations ?? [])].map(([id, { role, email }]) => [id, { role, email }]),
  );
  const processors = new Set(before?.processors.keys());
  const changes: KeyChange[] = [];
  for (const { record: bytes, loggedAt } of entries) {
    const record = decodeRecord(bytes);
    const base = {
      seq: record.seq,
      signer: record.signer,
      ...(loggedAt ? { loggedAt } : {}),
    };
    switch (record.type) {
      case "genesis":
        members.add(record.signer);
        changes.push({
          ...base,
          kind: "founded",
          subjectId: record.signer,
          role: "admin",
          keys: keysOf(record.x25519, record.ed25519),
        });
        break;
      case "escrow-admission": {
        // The server admitted an invitee of an open project (YGG1 1.11).
        const invitation = invitations.get(record.invitationId);
        members.add(record.userId);
        changes.push({
          ...base,
          kind: "admitted",
          byServer: true,
          subjectId: record.userId,
          ...(invitation ? { role: invitation.role, email: invitation.email } : {}),
          keys: keysOf(record.x25519, record.ed25519),
        });
        break;
      }
      case "escrow-signer":
        changes.push({
          ...base,
          kind: "server-signer",
          subjectId: null,
          keys: hex(record.ed25519),
        });
        break;
      case "member-key": {
        const invitation = record.invitationId ? invitations.get(record.invitationId) : undefined;
        members.add(record.userId);
        changes.push({
          ...base,
          kind: record.invitationId ? "admitted" : "key-changed",
          subjectId: record.userId,
          ...(invitation ? { role: invitation.role, email: invitation.email } : {}),
          keys: keysOf(record.x25519, record.ed25519),
        });
        break;
      }
      case "role-change":
        changes.push({
          ...base,
          kind: "role-changed",
          subjectId: record.userId,
          role: record.role,
        });
        break;
      case "removal": {
        // The replay's own order: a member, else a pending invitation, else a processor.
        const kind = members.delete(record.subjectId)
          ? "removed"
          : invitations.has(record.subjectId)
            ? "invitation-revoked"
            : processors.has(record.subjectId)
              ? "processor-removed"
              : "removed";
        changes.push({ ...base, kind, subjectId: record.subjectId });
        break;
      }
      case "epoch":
        changes.push({ ...base, kind: "epoch", subjectId: null, epoch: record.epoch });
        break;
      case "processor":
        processors.add(record.processorId);
        changes.push({
          ...base,
          kind: "processor-registered",
          subjectId: record.processorId,
          keys: keysOf(record.x25519, record.ed25519),
        });
        break;
      case "escrow":
        changes.push({ ...base, kind: "opened", subjectId: null, keys: hex(record.x25519) });
        break;
      case "invitation":
        invitations.set(record.invitationId, { role: record.role, email: record.email });
        break;
      case "manifest":
        break;
    }
  }
  return changes;
}

/**
 * The `removal` that still waits for its rotation (specs/ygg1 §12.5, YGG1 1.2; review finding
 * G2-I2), or null: the last removal of a member, or of a processor with full-project access,
 * made while an epoch existed and not followed by an `epoch` record. In an open project (the
 * log's `escrow` record, YGG1 1.11) a member's removal needs no rotation. The server requires the
 * rotation in the same request, so only a server that dropped the `epoch` record shows one: the
 * removed member or processor still holds the current epoch's key.
 */
export function pendingRotation(history: readonly KeyChange[], state: LogState): KeyChange | null {
  let epochs = 0;
  let pending: KeyChange | null = null;
  for (const change of history) {
    if (change.kind === "epoch") {
      epochs += 1;
      pending = null;
    } else if (epochs > 0 && change.kind === "removed" && !state.escrow) {
      pending = change;
    } else if (epochs > 0 && change.kind === "processor-removed") {
      const access = change.subjectId ? state.processors.get(change.subjectId)?.access : undefined;
      if (access === "full-project") pending = change;
    }
  }
  return pending;
}

/**
 * Whether a stored history keeps what review needs since review finding R1-L5: the invitation
 * email of every admission. One kept before is read again from `seq` 1.
 */
export function historyCurrent(history: readonly KeyChange[]): boolean {
  return history.every((change) => change.kind !== "admitted" || change.email !== undefined);
}

/**
 * The keys each person was seen with in `history`, by account and by the email of the signed
 * invitation they joined through (lower-cased): a key change counts for the email the member was
 * last admitted under (review finding R1-L5). Removed members' keys count too.
 */
export function keysSeenIn(history: readonly KeyChange[]): {
  byUser: Map<string, string[]>;
  byEmail: Map<string, string[]>;
} {
  const byUser = new Map<string, string[]>();
  const byEmail = new Map<string, string[]>();
  const emailOf = new Map<string, string>();
  const add = (map: Map<string, string[]>, id: string, keys: string) => {
    const known = map.get(id) ?? [];
    if (!known.includes(keys)) map.set(id, [...known, keys]);
  };
  for (const change of history) {
    if (!change.subjectId || !change.keys) continue;
    if (change.kind === "admitted" && change.email !== undefined) {
      emailOf.set(change.subjectId, emailKey(change.email));
    }
    if (change.kind !== "founded" && change.kind !== "admitted" && change.kind !== "key-changed") {
      continue;
    }
    add(byUser, change.subjectId, change.keys);
    const email = emailOf.get(change.subjectId);
    if (email !== undefined) add(byEmail, email, change.keys);
  }
  return { byUser, byEmail };
}

/** How seen keys are filed by email: the signed invitation email, lower-cased. */
export function emailKey(email: string): string {
  return email.trim().toLowerCase();
}
