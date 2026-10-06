/**
 * The page's side of the crypto worker: one worker per tab, the key bundle from
 * `/v1/me/keys`, the worker's lock status as a query, and locking across tabs.
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { type Remote, wrap } from "@yggdrasil/plugin-api/rpc";
import { ApiError, api, type Schemas, unwrap } from "../api/client.ts";
import type { BundleSlot, KeyService, KeyStatus, StoredBundle } from "./service.ts";

export type { BundleSlot, KeyStatus, StoredBundle } from "./service.ts";

let worker: Remote<KeyService> | undefined;

/** The crypto worker of this tab, started on first use. */
export function keyWorker(): Remote<KeyService> {
  worker ??= wrap<KeyService>(
    new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "ygg-keys" }),
  );
  return worker;
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromApi(userId: string, keys: Schemas["StoredKeys"]): StoredBundle {
  return {
    userId,
    updatedAt: keys.updatedAt,
    x25519: fromBase64(keys.x25519),
    ed25519: fromBase64(keys.ed25519),
    sealed: fromBase64(keys.bundle),
    slots: keys.slots.map((slot) => ({
      kind: slot.kind,
      id: slot.id,
      wrapped: fromBase64(slot.wrapped),
      ...(slot.credentialId ? { credentialId: fromBase64(slot.credentialId) } : {}),
    })),
  };
}

function toApi(bundle: StoredBundle, previous: string | undefined): Schemas["KeysIn"] {
  return {
    previous: previous ?? null,
    x25519: toBase64(bundle.x25519),
    ed25519: toBase64(bundle.ed25519),
    bundle: toBase64(bundle.sealed),
    slots: bundle.slots.map((slot) => ({
      kind: slot.kind,
      id: slot.id,
      wrapped: toBase64(slot.wrapped),
      credentialId: slot.credentialId ? toBase64(slot.credentialId) : null,
    })),
  };
}

/** The account's key bundle, or null before first-time setup. */
export const keysQuery = (userId: string) =>
  queryOptions({
    queryKey: ["me", "keys", userId],
    queryFn: async (): Promise<StoredBundle | null> => {
      try {
        return fromApi(userId, unwrap(await api.GET("/v1/me/keys")));
      } catch (error) {
        if (error instanceof ApiError && error.slug === "keys-not-set") return null;
        throw error;
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

export const keyStatusQuery = queryOptions({
  queryKey: ["keys", "status"],
  queryFn: (): Promise<KeyStatus> => keyWorker().status(),
  staleTime: Number.POSITIVE_INFINITY,
});

/**
 * Stores a new bundle or slot set (`PUT /v1/me/keys`) and caches it. The change is refused
 * (`keys-changed`) when the stored keys changed after the ones it was made from were read
 * (`latestBundle`), so two tabs changing slots at once cannot drop each other's change.
 */
export async function saveBundle(queryClient: QueryClient, bundle: StoredBundle): Promise<void> {
  const read = queryClient.getQueryData<StoredBundle | null>(keysQuery(bundle.userId).queryKey);
  const stored = unwrap(
    await api.PUT("/v1/me/keys", { body: toApi(bundle, bundle.updatedAt ?? read?.updatedAt) }),
  );
  queryClient.setQueryData(keysQuery(bundle.userId).queryKey, fromApi(bundle.userId, stored));
}

/** The latest bundle from the server, for slot changes. */
export async function latestBundle(
  queryClient: QueryClient,
  userId: string,
): Promise<StoredBundle> {
  const bundle = await queryClient.fetchQuery({ ...keysQuery(userId), staleTime: 0 });
  if (!bundle) throw new Error("this account has no key bundle");
  return bundle;
}

/** Asks the browser not to evict IndexedDB (and so the device key) under storage pressure. */
export async function persistStorage(): Promise<void> {
  await navigator.storage?.persist?.().catch(() => false);
}

/** Adds a device key for this browser to the account's bundle and stores both. */
export async function trustThisDevice(queryClient: QueryClient, userId: string): Promise<void> {
  const worker = keyWorker();
  const next = await worker.trustDevice(await latestBundle(queryClient, userId));
  try {
    await saveBundle(queryClient, next);
  } catch (error) {
    await worker.forgetDevice(userId);
    throw error;
  }
  await persistStorage();
}

/**
 * Prefix of the queries whose data came out of the worker's project keys (verified logs,
 * decrypted texts). Locking drops them, so nothing decrypted outlives the keys.
 */
export const KEYED = ["keyed"] as const;

export function setKeyStatus(queryClient: QueryClient, status: KeyStatus): void {
  queryClient.setQueryData(keyStatusQuery.queryKey, status);
}

type LockReason = "manual" | "sign-out";

let autoUnlock = true;

/**
 * Whether the unlock screen may use this browser's device key without asking. A manual lock
 * turns it off until the page reloads; otherwise the device key would undo the lock at once.
 */
export function mayAutoUnlock(): boolean {
  return autoUnlock;
}

const channel =
  typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("ygg-keys");

const lockListeners = new Set<() => void>();

/**
 * Runs `listener` whenever this tab locks, for plaintext kept outside TanStack Query (the asset
 * loaders' caches). Returns the unsubscribe function.
 */
export function onLock(listener: () => void): () => void {
  lockListeners.add(listener);
  return () => lockListeners.delete(listener);
}

async function lockHere(queryClient: QueryClient, reason: LockReason): Promise<void> {
  if (reason === "manual") autoUnlock = false;
  // A worker that was never started holds nothing.
  if (worker) await worker.lock();
  queryClient.removeQueries({ queryKey: KEYED });
  for (const listener of lockListeners) listener();
  setKeyStatus(queryClient, { unlocked: false });
}

/** Wipes the keys from this tab's worker and from every other tab of the app. */
export async function lockKeys(queryClient: QueryClient, reason: LockReason): Promise<void> {
  channel?.postMessage(reason);
  await lockHere(queryClient, reason);
}

/** Locks this tab when another tab locks or signs out. Returns the unsubscribe function. */
export function followLocks(queryClient: QueryClient): () => void {
  const onMessage = (event: MessageEvent) => {
    if (event.data === "manual" || event.data === "sign-out") {
      void lockHere(queryClient, event.data);
    }
  };
  channel?.addEventListener("message", onMessage);
  return () => channel?.removeEventListener("message", onMessage);
}

/** `bundle` without the slots `drop` matches; the last slot cannot go. */
export function withoutSlots(
  bundle: StoredBundle,
  drop: (slot: BundleSlot) => boolean,
): StoredBundle {
  const slots = bundle.slots.filter((slot) => !drop(slot));
  if (slots.length === 0) throw new Error("the last way to unlock cannot be removed");
  return { ...bundle, slots };
}

/** When a slot was added: slot IDs are UUIDv7, whose first 48 bits are Unix milliseconds. */
export function slotCreatedAt(slot: BundleSlot): Date {
  return new Date(Number.parseInt(slot.id.replaceAll("-", "").slice(0, 12), 16));
}

/** Lowercase hex SHA-256 of `x25519 ‖ ed25519`, as `/v1/users/{id}/public-keys` reports it. */
export async function fingerprint(x25519: Uint8Array, ed25519: Uint8Array): Promise<string> {
  const joined = new Uint8Array([...x25519, ...ed25519]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", joined));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
