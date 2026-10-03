/**
 * Device keys in IndexedDB: per account, the non-extractable AES-GCM key of this browser's
 * `device` slot. The `CryptoKey` is stored by structured clone and never leaves the browser as
 * bytes. Only the crypto worker opens this database.
 */

const DB_NAME = "ygg-keys";
const STORE = "device-keys";

export interface DeviceKeyRecord {
  readonly userId: string;
  /** The bundle slot this key wraps. */
  readonly slotId: string;
  readonly key: CryptoKey;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function open(): Promise<IDBDatabase> {
  const req = indexedDB.open(DB_NAME, 1);
  req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "userId" });
  return request(req);
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    const tx = db.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    const [result] = await Promise.all([request(run(tx.objectStore(STORE))), done]);
    return result;
  } finally {
    db.close();
  }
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
