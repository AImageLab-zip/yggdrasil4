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
