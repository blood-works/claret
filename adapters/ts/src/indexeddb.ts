import {
  decodeOutboxEnvelopeV1,
  encodeOutboxEnvelopeV1,
  type OutboxEnvelopeV1,
  type OutboxPersistence,
  StoreError,
} from "./core.ts";

export interface IndexedDbOutboxOptions {
  /** IndexedDB database name. Default: `"claret-outbox"`. */
  readonly dbName?: string;
  /** Object store name. Default: `"outbox_envelope_v1"`. */
  readonly storeName?: string;
  /** Record key inside the object store. Default: `"envelope"`. */
  readonly recordKey?: string;
  /**
   * Optional explicit `IDBFactory` (defaults to `globalThis.indexedDB`).
   * Enables deterministic testing with a spec-compliant in-memory `IDBFactory`.
   */
  readonly indexedDB?: IDBFactory;
}

export interface IndexedDbOutboxStorage extends OutboxPersistence {
  readonly dbName: string;
  readonly storeName: string;
  readonly recordKey: string;
  /** Closes the underlying `IDBDatabase` handle (safe to call repeatedly). */
  close(): void;
  /** Clears persisted outbox state from the object store. */
  clear(): Promise<void>;
}

const DEFAULT_DB_NAME = "claret-outbox";
const DEFAULT_STORE_NAME = "outbox_envelope_v1";
const DEFAULT_RECORD_KEY = "envelope";
const IDB_SCHEMA_VERSION = 1;

function resolveIdbFactory(explicit?: IDBFactory): IDBFactory {
  const factory = explicit ?? globalThis.indexedDB;
  if (!factory || typeof factory.open !== "function") {
    throw new StoreError(
      "StorageFailed",
      "IndexedDB is unavailable in this environment",
    );
  }
  return factory;
}

/**
 * Browser IndexedDB outbox storage adapter (`C22`).
 *
 * Persists the exact Claret `OutboxEnvelopeV1` JSON shape with lossless
 * standard-base64 Protobuf `record_id_pb` and `payload_pb` fields.
 *
 * Reliability laws enforced:
 * - Waits for `transaction.oncomplete` before resolving `save()` so writes are
 *   durably committed before any optimistic display.
 * - Converts `QuotaExceededError`, transaction aborts, and request errors into
 *   redacted `StoreError("StorageFailed")` rejections.
 * - Returns raw validated persisted entries on `load()` (`upgradeInFlight: false`)
 *   so `OutboxManager.load()` detects pre-crash `in_flight` entries, transitions
 *   them to `needs_reconciliation`, and durably persists the upgrade back to IDB.
 */
export function createIndexedDbOutboxStorage(
  options: IndexedDbOutboxOptions = {},
): IndexedDbOutboxStorage {
  const dbName = options.dbName ?? DEFAULT_DB_NAME;
  const storeName = options.storeName ?? DEFAULT_STORE_NAME;
  const recordKey = options.recordKey ?? DEFAULT_RECORD_KEY;
  const factory = resolveIdbFactory(options.indexedDB);

  let openedPromise: Promise<IDBDatabase> | undefined;
  let openedDb: IDBDatabase | undefined;

  const open = (): Promise<IDBDatabase> => {
    if (openedPromise) return openedPromise;
    openedPromise = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = factory.open(dbName, IDB_SCHEMA_VERSION);
      } catch {
        openedPromise = undefined;
        reject(new StoreError("StorageFailed", "failed to open IndexedDB"));
        return;
      }

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName);
        }
      };

      request.onsuccess = () => {
        openedDb = request.result;
        resolve(request.result);
      };

      request.onerror = () => {
        openedPromise = undefined;
        reject(new StoreError("StorageFailed", "IndexedDB open failed"));
      };

      request.onblocked = () => {
        openedPromise = undefined;
        reject(new StoreError("StorageFailed", "IndexedDB open blocked"));
      };
    });
    return openedPromise;
  };

  return {
    dbName,
    storeName,
    recordKey,

    async load(): Promise<OutboxEnvelopeV1 | null> {
      const db = await open();
      const raw = await new Promise<unknown>((resolve, reject) => {
        let tx: IDBTransaction;
        try {
          tx = db.transaction(storeName, "readonly");
        } catch {
          reject(new StoreError("IoFailure", "IndexedDB readonly transaction failed"));
          return;
        }
        let result: unknown = undefined;
        let settled = false;

        const fail = () => {
          if (settled) return;
          settled = true;
          reject(new StoreError("IoFailure", "IndexedDB read failed"));
        };

        tx.onabort = fail;
        tx.onerror = fail;
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          resolve(result);
        };

        try {
          const req = tx.objectStore(storeName).get(recordKey);
          req.onsuccess = () => {
            result = req.result;
          };
          req.onerror = fail;
        } catch {
          fail();
        }
      });

      if (raw === undefined || raw === null) {
        return null;
      }
      if (typeof raw !== "string") {
        throw new StoreError("IoFailure", "unexpected non-string IndexedDB outbox value");
      }
      return decodeOutboxEnvelopeV1(raw, { upgradeInFlight: false });
    },

    async save(envelope: OutboxEnvelopeV1): Promise<void> {
      // Validate and serialize BEFORE opening a write transaction so corrupt
      // data never touches IndexedDB.
      const serialized = encodeOutboxEnvelopeV1(envelope.entries);
      const db = await open();

      await new Promise<void>((resolve, reject) => {
        let tx: IDBTransaction;
        try {
          tx = db.transaction(storeName, "readwrite");
        } catch {
          reject(new StoreError("StorageFailed", "IndexedDB readwrite transaction failed"));
          return;
        }

        let settled = false;
        const fail = () => {
          if (settled) return;
          settled = true;
          reject(new StoreError("StorageFailed", "IndexedDB transaction failed or aborted"));
        };

        tx.onabort = fail;
        tx.onerror = fail;
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          resolve();
        };

        try {
          const req = tx.objectStore(storeName).put(serialized, recordKey);
          req.onerror = fail;
        } catch {
          fail();
        }
      });
    },

    async clear(): Promise<void> {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        let tx: IDBTransaction;
        try {
          tx = db.transaction(storeName, "readwrite");
        } catch {
          reject(new StoreError("StorageFailed", "IndexedDB clear transaction failed"));
          return;
        }
        let settled = false;
        const fail = () => {
          if (settled) return;
          settled = true;
          reject(new StoreError("StorageFailed", "IndexedDB clear failed"));
        };
        tx.onabort = fail;
        tx.onerror = fail;
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        try {
          const req = tx.objectStore(storeName).delete(recordKey);
          req.onerror = fail;
        } catch {
          fail();
        }
      });
    },

    close(): void {
      if (openedDb) {
        try {
          openedDb.close();
        } catch {
          // Ignore double-close.
        }
        openedDb = undefined;
      }
      openedPromise = undefined;
    },
  };
}
