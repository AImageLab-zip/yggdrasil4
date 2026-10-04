/** Minimal IndexedDB helpers for the crypto worker's databases. */

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** A database with one object store, created on first open. */
export function database(name: string, store: string, keyPath: string | string[]) {
  function open(): Promise<IDBDatabase> {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(store, { keyPath });
    return request(req);
  }

  /** Runs one request in its own transaction and resolves once the transaction commits. */
  return async function withStore<T>(
    mode: IDBTransactionMode,
    run: (objects: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await open();
    try {
      const tx = db.transaction(store, mode);
      const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      const [result] = await Promise.all([request(run(tx.objectStore(store))), done]);
      return result;
    } finally {
      db.close();
    }
  };
}
