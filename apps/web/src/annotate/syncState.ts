/**
 * Where the reader's work stands, as the workspace's sync cloud shows it (spec §12): everything
 * on the server, being saved, kept on this device while offline or while the server answers
 * errors (two states: the reader's connection, or the server), or a problem the reader must
 * look at. One summary over the annotation session's slots, the masks' working copies and the
 * background sync of device drafts.
 */
import type { WorkingState } from "./labelmaps.ts";
import type { SlotState } from "./session.ts";

export type SyncKind = "synced" | "syncing" | "offline" | "server" | "problem";

/**
 * Why a save that may succeed later failed: `offline` when no answer came (no network), `server`
 * when the server answered an error that may pass (5xx, 408, 429).
 */
export function transientKind(error: unknown): "offline" | "server" {
  return error instanceof TypeError ||
    !(typeof error === "object" && error !== null && "status" in error)
    ? "offline"
    : "server";
}

export interface SyncSummary {
  readonly kind: SyncKind;
  /** Why saves failed and are retried (problem slugs, `offline` left out), each once. */
  readonly errors: readonly string[];
  /** Answers on screen that met another version: the task panel asks which one to keep. */
  readonly conflicts: number;
}

export interface SyncInput {
  readonly slots: Iterable<SlotState>;
  readonly masks: Iterable<WorkingState>;
  /** Drafts listed as not on the server (refused, unreadable, a removed task…). */
  readonly problems: number;
  readonly online: boolean;
  /** The background sync is sending device drafts. */
  readonly running: boolean;
}

/** A mask save that waits for its slot (a conflict to settle, a first save) has not failed. */
const MASK_WAITS = new Set(["not-editable", "no-slot"]);

export function summarize(input: SyncInput): SyncSummary {
  const errors = new Set<string>();
  let conflicts = 0;
  let offline = !input.online;
  let server = false;
  let pending = input.running;
  for (const slot of input.slots) {
    if (slot.conflict) conflicts++;
    if (slot.error === "offline") offline = true;
    else if (slot.error === "server") server = true;
    // A refused value is listed among the problems; a waiting region answer is pending.
    else if (slot.error && !slot.stuck) errors.add(slot.error);
    if (slot.saving || slot.dirty) pending = true;
  }
  for (const mask of input.masks) {
    if (mask.error === "offline") offline = true;
    else if (mask.error === "server") server = true;
    else if (mask.error && !MASK_WAITS.has(mask.error)) errors.add(mask.error);
    if (mask.saving || mask.dirty) pending = true;
  }
  const kind: SyncKind =
    input.problems > 0 || conflicts > 0 || errors.size > 0
      ? "problem"
      : offline
        ? "offline"
        : server
          ? "server"
          : pending
            ? "syncing"
            : "synced";
  return { kind, errors: [...errors].sort(), conflicts };
}
