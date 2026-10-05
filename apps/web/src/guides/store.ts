/**
 * What each account has seen of the guides on this device: the first-run tours it was offered
 * (taken or declined) and the last "what's new" entry. Kept in localStorage per account: tour IDs
 * and roles only, nothing about projects or patients.
 */
import type { WhatsNew } from "./whatsNew.ts";

export interface GuideState {
  /** First-run keys already offered (`projects`, `project.admin`, …). */
  readonly seen: readonly string[];
  /** The last "what's new" entry seen; undefined before the account's first visit here. */
  readonly whatsNew?: string;
}

const EMPTY: GuideState = { seen: [] };

const keyOf = (userId: string) => `ygg-guides:${userId}`;

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function readGuideState(userId: string): GuideState {
  try {
    const raw = storage()?.getItem(keyOf(userId));
    if (!raw) return EMPTY;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return EMPTY;
    const { seen, whatsNew } = parsed as Record<string, unknown>;
    return {
      seen: Array.isArray(seen) ? seen.filter((key): key is string => typeof key === "string") : [],
      ...(typeof whatsNew === "string" && { whatsNew }),
    };
  } catch {
    return EMPTY;
  }
}

export function writeGuideState(userId: string, state: GuideState): void {
  try {
    storage()?.setItem(keyOf(userId), JSON.stringify(state));
  } catch {
    // Storage full or blocked: the offers come back next time, which is harmless.
  }
}

export function withSeen(state: GuideState, key: string): GuideState {
  return state.seen.includes(key) ? state : { ...state, seen: [...state.seen, key] };
}

/**
 * The "what's new" entries the account has not seen, oldest first. Before its first visit it has
 * seen nothing yet nothing is new to it: `start` is then the state recording the latest entry.
 */
export function unseenNews(
  state: GuideState,
  entries: readonly WhatsNew[],
): { unseen: readonly WhatsNew[]; start?: GuideState } {
  const latest = entries.at(-1)?.id;
  if (latest === undefined) return { unseen: [] };
  if (state.whatsNew === undefined) return { unseen: [], start: { ...state, whatsNew: latest } };
  const index = entries.findIndex((entry) => entry.id === state.whatsNew);
  // An ID this version does not know (a newer build was used here before) shows nothing.
  if (index === -1) return { unseen: [] };
  return { unseen: entries.slice(index + 1) };
}

export function withNewsSeen(state: GuideState, entries: readonly WhatsNew[]): GuideState {
  const latest = entries.at(-1)?.id;
  return latest === undefined ? state : { ...state, whatsNew: latest };
}
