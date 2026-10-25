/**
 * Where the reader's work stands, as the workspace's sync cloud shows it (spec §12): everything
 * on the server, being saved, kept on this device while offline, or a problem the reader must
 * look at. One summary over the annotation session's slots, the masks' working copies, the
 * reviewer's verdict drafts and the background sync of device drafts.
 */
import type { WorkingState } from "./labelmaps.ts";
import type { ReviewState } from "./reviews.ts";
import type { SlotState } from "./session.ts";

export type SyncKind = "synced" | "syncing" | "offline" | "problem";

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
  readonly reviews: Iterable<ReviewState>;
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
  let pending = input.running;
  for (const slot of input.slots) {
    if (slot.conflict) conflicts++;
    if (slot.error === "offline") offline = true;
    // A refused value is listed among the problems; a waiting region answer is pending.
    else if (slot.error && !slot.stuck) errors.add(slot.error);
    if (slot.saving || slot.dirty) pending = true;
  }
  for (const mask of input.masks) {
    if (mask.error === "offline") offline = true;
    else if (mask.error && !MASK_WAITS.has(mask.error)) errors.add(mask.error);
    if (mask.saving || mask.dirty) pending = true;
  }
  for (const review of input.reviews) {
    if (review.error === "offline") offline = true;
    else if (review.error && !review.refused) errors.add(review.error);
    if (review.sending || review.queued) pending = true;
  }
  const kind: SyncKind =
    input.problems > 0 || conflicts > 0 || errors.size > 0
      ? "problem"
      : offline
        ? "offline"
        : pending
          ? "syncing"
          : "synced";
  return { kind, errors: [...errors].sort(), conflicts };
}
