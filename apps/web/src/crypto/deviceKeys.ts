/**
 * Device keys in IndexedDB: per account, the non-extractable AES-GCM key of this browser's
 * `device` slot. The `CryptoKey` is stored by structured clone and never leaves the browser as
 * bytes. Only the crypto worker opens this database.
 */

import { database } from "./idb.ts";

const withStore = database("ygg-keys", "device-keys", "userId");

export interface DeviceKeyRecord {
  readonly userId: string;
  /** The bundle slot this key wraps. */
  readonly slotId: string;
  readonly key: CryptoKey;
}

/** A new device key: AES-GCM-256, non-extractable. */
export function generateDeviceKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function getDeviceKey(userId: string): Promise<DeviceKeyRecord | undefined> {
  return (await withStore("readonly", (store) => store.get(userId))) as DeviceKeyRecord | undefined;
}

export async function putDeviceKey(record: DeviceKeyRecord): Promise<void> {
  await withStore("readwrite", (store) => store.put(record));
}

export async function deleteDeviceKey(userId: string): Promise<void> {
  await withStore("readwrite", (store) => store.delete(userId));
}

/**
 * The key this browser seals its index cache under (specs/ygg1 §10.3) for an account that needs no
 * keys of its own, so has no device slot: non-extractable, made here, and only where the person
 * asked to be remembered.
 */
const withCacheStore = database("ygg-cache-keys", "keys", "userId");

interface CacheKeyRecord {
  readonly userId: string;
  readonly key: CryptoKey;
}

export async function getCacheKey(userId: string): Promise<CryptoKey | undefined> {
  const record = (await withCacheStore("readonly", (store) => store.get(userId))) as
    | CacheKeyRecord
    | undefined;
  return record?.key;
}

/** This browser's cache key for `userId`, made if there is none. */
export async function ensureCacheKey(userId: string): Promise<void> {
  if (await getCacheKey(userId)) return;
  const record: CacheKeyRecord = { userId, key: await generateDeviceKey() };
  // Another tab may have made one meanwhile: the first stays.
  await withCacheStore("readwrite", (store) => store.add(record)).catch(() => undefined);
}

export async function deleteCacheKey(userId: string): Promise<void> {
  await withCacheStore("readwrite", (store) => store.delete(userId));
}
