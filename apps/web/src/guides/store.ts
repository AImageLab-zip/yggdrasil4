/**
 * What each account has seen of the guides: the first-run tours it was offered (taken or
 * declined), those it took (`taken.<key>`), and the last "what's new" entry. The account's state lives on the server
 * (`/v1/me/guides`), so a tour seen on one device is not offered on another; this device
 * keeps a copy in localStorage per account, used until the server answers and when it cannot,
 * and sends what it learned offline the next time. Tour keys and roles only, nothing about
 * projects or patients.
 */
import { api, unwrap } from "../api/client.ts";
import type { WhatsNew } from "./whatsNew.ts";

export interface GuideState {
  /**
   * First-run keys already offered (`projects`, `project.admin`, …), and `taken.<key>` for each
   * tour taken: the Guide button carries a dot until the page's tour is taken.
   */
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

/**
 * Forgets every account's copy on this device (on sign-out): the server keeps the state, and a
 * later user of the browser profile does not learn earlier accounts' IDs from the keys.
 */
export function clearGuideStates(): void {
  try {
    const store = storage();
    if (!store) return;
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter(
      (key): key is string => !!key?.startsWith("ygg-guides:"),
    );
    for (const key of keys) store.removeItem(key);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

export function withSeen(state: GuideState, key: string): GuideState {
  return state.seen.includes(key) ? state : { ...state, seen: [...state.seen, key] };
}

/** The key recording that first-run tour `key` was taken, not only offered. */
export const takenKey = (key: string) => `taken.${key}`;

/** The state once first-run tour `key` was taken: offered, and taken. */
export function withTaken(state: GuideState, key: string): GuideState {
  return withSeen(withSeen(state, key), takenKey(key));
}

export function tourTaken(state: GuideState, key: string): boolean {
  return state.seen.includes(takenKey(key));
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

/** The later of two "what's new" IDs in `entries`; an ID this build does not know wins (a newer
 * build recorded it, and it shows nothing here). */
function laterNews(
  a: string | undefined,
  b: string | undefined,
  entries: readonly WhatsNew[],
): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  const ia = entries.findIndex((entry) => entry.id === a);
  const ib = entries.findIndex((entry) => entry.id === b);
  if (ia === -1) return a;
  if (ib === -1) return b;
  return ia >= ib ? a : b;
}

/** This device's copy and the server's together: every key either saw, and the later entry. */
export function mergeGuideStates(
  local: GuideState,
  remote: GuideState,
  entries: readonly WhatsNew[],
): GuideState {
  const seen = [...new Set([...remote.seen, ...local.seen])];
  const whatsNew = laterNews(local.whatsNew, remote.whatsNew, entries);
  return { seen, ...(whatsNew !== undefined && { whatsNew }) };
}

/** What `next` holds that `remote` lacks, as a change for the server; null when nothing. */
export function guideChange(remote: GuideState, next: GuideState): GuideChange | null {
  const tours = next.seen.filter((key) => !remote.seen.includes(key));
  const news = next.whatsNew !== remote.whatsNew ? next.whatsNew : undefined;
  if (tours.length === 0 && news === undefined) return null;
  return { ...(tours.length > 0 && { tours }), ...(news !== undefined && { news }) };
}

export interface GuideChange {
  readonly tours?: readonly string[];
  readonly news?: string;
}

/** Where the account's state is kept besides this device (tests pass their own). */
export interface GuideRemote {
  /** The account's state, or undefined when the server cannot say (offline, refused). */
  read: () => Promise<GuideState | undefined>;
  /** Adds keys and sets the entry; failures are dropped (the device copy sends them later). */
  change: (change: GuideChange) => Promise<void>;
}

/** The server batches at most this many keys per change. */
const MAX_KEYS_PER_CHANGE = 50;

export const serverGuides: GuideRemote = {
  read: async () => {
    try {
      const { tours, news } = unwrap(await api.GET("/v1/me/guides"));
      return { seen: tours, ...(news != null && { whatsNew: news }) };
    } catch {
      return undefined;
    }
  },
  change: async ({ tours = [], news }) => {
    try {
      for (let i = 0; i === 0 || i < tours.length; i += MAX_KEYS_PER_CHANGE) {
        const batch = tours.slice(i, i + MAX_KEYS_PER_CHANGE);
        await api.PATCH("/v1/me/guides", {
          body: { tours: batch, ...(i === 0 && news !== undefined && { news }) },
        });
      }
    } catch {
      // Offline or refused: this device's copy still holds it and sends it next time.
    }
  },
};
