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
 * The key changes among `entries`, which replayed to `state`. Invitations and manifests change no
 * key and are left out. A removal names what it removed through `state`: invitation and processor
 * IDs stay in the state once revoked or deactivated, members do not.
 */
export function keyChanges(entries: readonly ReplayedEntry[], state: LogState): KeyChange[] {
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
        changes.push({
          ...base,
          kind: "founded",
          subjectId: record.signer,
          role: "admin",
          keys: keysOf(record.x25519, record.ed25519),
        });
        break;
      case "member-key": {
        const invitation = record.invitationId
          ? state.invitations.get(record.invitationId)
          : undefined;
        changes.push({
          ...base,
          kind: record.invitationId ? "admitted" : "key-changed",
          subjectId: record.userId,
          ...(invitation ? { role: invitation.role } : {}),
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
        const kind = state.invitations.has(record.subjectId)
          ? "invitation-revoked"
          : state.processors.has(record.subjectId)
            ? "processor-removed"
            : "removed";
        changes.push({ ...base, kind, subjectId: record.subjectId });
        break;
      }
      case "epoch":
        changes.push({ ...base, kind: "epoch", subjectId: null, epoch: record.epoch });
        break;
      case "processor":
        changes.push({
          ...base,
          kind: "processor-registered",
          subjectId: record.processorId,
          keys: keysOf(record.x25519, record.ed25519),
        });
        break;
      case "invitation":
      case "manifest":
        break;
    }
  }
  return changes;
}

/**
 * The `removal` that still waits for its rotation (specs/ygg1 §12.5, YGG1 1.2; review finding
 * G2-I2), or null: the last removal of a member, or of a processor with full-project access,
 * made while an epoch existed and not followed by an `epoch` record. The server requires the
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
    } else if (epochs > 0 && change.kind === "removed") {
      pending = change;
    } else if (epochs > 0 && change.kind === "processor-removed") {
      const access = change.subjectId ? state.processors.get(change.subjectId)?.access : undefined;
      if (access === "full-project") pending = change;
    }
  }
  return pending;
}
