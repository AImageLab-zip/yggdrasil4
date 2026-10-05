/**
 * The "what's new" tours shown after an upgrade (spec §12). Append an entry when a release changes
 * something members should know; never reorder or remove entries, since readers' devices remember
 * the last one they saw by ID. A reader's first visit records the latest entry without showing it.
 */
import type { Tour } from "@yggdrasil/specs";
import { TOURS } from "./tours.ts";

export interface WhatsNew {
  /** Stable ID, unique in the list. */
  readonly id: string;
  readonly tour: Tour;
}

export const WHATS_NEW: readonly WhatsNew[] = [{ id: "guides", tour: TOURS["whats-new.guides"] }];
