import { describe, expect, test } from "bun:test";
import {
  type DbError,
  decodeBase64,
  decodeProtoObjectBase64,
  encodeProtoObjectBase64,
  encodeProtoRecordIdBase64,
  encodeProtoStringValue,
  OutboxManager,
  StoreError,
} from "../src/core.ts";
import { createIndexedDbOutboxStorage } from "../src/indexeddb.ts";

/**
 * Spec-compliant in-memory `IDBFactory` harness with async microtask event
 * dispatch, persistent backing storage across close/reopen (browser restart),
 * and deterministic `QuotaExceededError` / `AbortError` fault injection.
 */
interface FakeIdbControl {
  readonly factory: IDBFactory;
  failNextPutWith: "QuotaExceededError" | "AbortError" | null;
  putDelayMs: number;
  readonly openCount: number;
  readonly committedWrites: number;
  peekRaw(dbName: string, storeName: string, key: string): unknown;
}

function createFakeIdbFactory(): FakeIdbControl {
  const databases = new Map<string, Map<string, Map<IDBValidKey, unknown>>>();
  let openCount = 0;
  let committedWrites = 0;

  const control: {
    failNextPutWith: "QuotaExceededError" | "AbortError" | null;
    putDelayMs: number;
  } = {
    failNextPutWith: null,
    putDelayMs: 0,
  };

  const makeDomError = (name: string): DOMException =>
    new DOMException(`Injected IndexedDB ${name}`, name);

  const factory = {
    open(name: string, _version?: number): IDBOpenDBRequest {
      openCount += 1;
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        readyState: "pending",
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };

      queueMicrotask(() => {
        const isNew = !databases.has(name);
        let stores = databases.get(name);
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }

        let closed = false;
        const db: Record<string, unknown> = {
          name,
          version: _version ?? 1,
          objectStoreNames: {
            contains: (storeName: string) => stores!.has(storeName),
          },
          createObjectStore(storeName: string) {
            if (!stores!.has(storeName)) {
              stores!.set(storeName, new Map());
            }
            return {};
          },
          close() {
            closed = true;
          },
          transaction(storeName: string, mode: IDBTransactionMode = "readonly") {
            if (closed) {
              throw new DOMException("Database is closed", "InvalidStateError");
            }
            const backing = stores!.get(storeName);
            if (!backing) {
              throw new DOMException("Object store not found", "NotFoundError");
            }
            // Snapshot for atomic rollback on abort!
            const rollbackSnapshot = new Map(backing);
            let aborted = false;

            const tx: Record<string, unknown> = {
              mode,
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              abort() {
                if (aborted) return;
                aborted = true;
                backing.clear();
                for (const [k, v] of rollbackSnapshot.entries()) {
                  backing.set(k, v);
                }
                queueMicrotask(() => {
                  (tx.onabort as ((ev: Event) => void) | null)?.(new Event("abort"));
                });
              },
              objectStore(requestedStore: string) {
                if (requestedStore !== storeName) {
                  throw new DOMException("Store mismatch", "NotFoundError");
                }
                return {
                  get(key: IDBValidKey) {
                    const getReq: Record<string, unknown> = {
                      result: undefined,
                      error: null,
                      onsuccess: null,
                      onerror: null,
                    };
                    queueMicrotask(() => {
                      if (aborted) return;
                      getReq.result = backing.get(key);
                      (getReq.onsuccess as ((ev: Event) => void) | null)?.(
                        new Event("success"),
                      );
                      queueMicrotask(() => {
                        if (!aborted) {
                          (tx.oncomplete as ((ev: Event) => void) | null)?.(
                            new Event("complete"),
                          );
                        }
                      });
                    });
                    return getReq;
                  },
                  put(value: unknown, key: IDBValidKey) {
                    if (mode !== "readwrite") {
                      throw new DOMException("Readonly transaction", "ReadOnlyError");
                    }
                    const putReq: Record<string, unknown> = {
                      result: undefined,
                      error: null,
                      onsuccess: null,
                      onerror: null,
                    };
                    const finishPut = () => {
                      const injected = control.failNextPutWith;
                      if (injected) {
                        control.failNextPutWith = null;
                        aborted = true;
                        backing.clear();
                        for (const [k, v] of rollbackSnapshot.entries()) {
                          backing.set(k, v);
                        }
                        const err = makeDomError(injected);
                        putReq.error = err;
                        tx.error = err;
                        (putReq.onerror as ((ev: Event) => void) | null)?.(
                          new Event("error"),
                        );
                        (tx.onabort as ((ev: Event) => void) | null)?.(
                          new Event("abort"),
                        );
                        return;
                      }
                      backing.set(key, value);
                      committedWrites += 1;
                      putReq.result = key;
                      (putReq.onsuccess as ((ev: Event) => void) | null)?.(
                        new Event("success"),
                      );
                      queueMicrotask(() => {
                        if (!aborted) {
                          (tx.oncomplete as ((ev: Event) => void) | null)?.(
                            new Event("complete"),
                          );
                        }
                      });
                    };
                    if (control.putDelayMs > 0) {
                      setTimeout(finishPut, control.putDelayMs);
                    } else {
                      queueMicrotask(finishPut);
                    }
                    return putReq;
                  },
                  delete(key: IDBValidKey) {
                    if (mode !== "readwrite") {
                      throw new DOMException("Readonly transaction", "ReadOnlyError");
                    }
                    const delReq: Record<string, unknown> = {
                      result: undefined,
                      error: null,
                      onsuccess: null,
                      onerror: null,
                    };
                    queueMicrotask(() => {
                      backing.delete(key);
                      (delReq.onsuccess as ((ev: Event) => void) | null)?.(
                        new Event("success"),
                      );
                      queueMicrotask(() => {
                        if (!aborted) {
                          (tx.oncomplete as ((ev: Event) => void) | null)?.(
                            new Event("complete"),
                          );
                        }
                      });
                    });
                    return delReq;
                  },
                };
              },
            };
            return tx;
          },
        };

        req.result = db;
        if (isNew) {
          (req.onupgradeneeded as ((ev: Event) => void) | null)?.(
            new Event("upgradeneeded"),
          );
        }
        req.readyState = "done";
        (req.onsuccess as ((ev: Event) => void) | null)?.(new Event("success"));
      });

      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    get failNextPutWith() {
      return control.failNextPutWith;
    },
    set failNextPutWith(v) {
      control.failNextPutWith = v;
    },
    get putDelayMs() {
      return control.putDelayMs;
    },
    set putDelayMs(v) {
      control.putDelayMs = v;
    },
    get openCount() {
      return openCount;
    },
    get committedWrites() {
      return committedWrites;
    },
    peekRaw(dbName, storeName, key) {
      return databases.get(dbName)?.get(storeName)?.get(key);
    },
  };
}

// Synthetic lossless SurrealDB Protobuf Value bytes representing distinct types:
// Decimal(field 6), Datetime(field 10), Duration(field 9), Uuid(field 11),
// Bytes(field 8), Geometry(field 12), None(field 1), Null(field 2).
const PROTO_DECIMAL = new Uint8Array([0x32, 0x09, 0x0a, 0x07, 0x31, 0x32, 0x33, 0x2e, 0x34, 0x35, 0x36]);
const PROTO_DATETIME = new Uint8Array([0x52, 0x04, 0x08, 0xc0, 0x84, 0x3d]);
const PROTO_DURATION = new Uint8Array([0x4a, 0x02, 0x08, 0x2a]);
const PROTO_UUID = new Uint8Array([
  0x5a, 0x10, 0x01, 0x90, 0xab, 0xcd, 0xef, 0x12, 0x70, 0x00, 0x80, 0x00, 0xde, 0xad, 0xbe, 0xef, 0x00, 0x01,
]);
const PROTO_BYTES = new Uint8Array([0x42, 0x04, 0xde, 0xad, 0xbe, 0xef]);
const PROTO_GEOMETRY = new Uint8Array([0x62, 0x03, 0x0a, 0x01, 0x00]);
const PROTO_NONE = new Uint8Array([0x0a, 0x00]);
const PROTO_NULL = new Uint8Array([0x12, 0x00]);
const PROTO_RECORD_ID_ALICE = encodeProtoRecordIdBase64("note", "a01");
const PROTO_RECORD_ID_BOB = encodeProtoRecordIdBase64("note", "b01");

describe("C22 createIndexedDbOutboxStorage", () => {
  test("preserves lossless base64 Protobuf payloads across simulated browser restart", async () => {
    const idb = createFakeIdbFactory();
    const storage1 = createIndexedDbOutboxStorage({
      dbName: "claret-test-lossless",
      indexedDB: idb.factory,
    });
    const outbox1 = new OutboxManager({ persistence: storage1 });

    const richPayloadPb = encodeProtoObjectBase64({
      amount_decimal: PROTO_DECIMAL,
      created_dt: PROTO_DATETIME,
      ttl_dur: PROTO_DURATION,
      ref_uuid: PROTO_UUID,
      raw_blob: PROTO_BYTES,
      location_geo: PROTO_GEOMETRY,
      unset_none: PROTO_NONE,
      explicit_null: PROTO_NULL,
    });

    await outbox1.enqueue({
      op_id: "op_rich_1",
      principal_id: "record:account:alice",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_ALICE,
      kind: "create",
      payload_pb: richPayloadPb,
      clear_fields: ["optional_tag"],
      created_at_ms: 1735590000000,
    });

    // Verify exact OutboxEnvelopeV1 wire shape persisted in IndexedDB
    const rawStored = idb.peekRaw(
      "claret-test-lossless",
      "outbox_envelope_v1",
      "envelope",
    );
    expect(typeof rawStored).toBe("string");
    const parsedRaw = JSON.parse(rawStored as string) as {
      version: number;
      entries: Array<Record<string, unknown>>;
    };
    expect(parsedRaw.version).toBe(1);
    expect(parsedRaw.entries[0]?.record_id_pb).toBe(PROTO_RECORD_ID_ALICE);
    expect(parsedRaw.entries[0]?.payload_pb).toBe(richPayloadPb);

    // Simulate full browser restart: close handle & create fresh storage + OutboxManager
    storage1.close();
    const storage2 = createIndexedDbOutboxStorage({
      dbName: "claret-test-lossless",
      indexedDB: idb.factory,
    });
    const outbox2 = new OutboxManager({ persistence: storage2 });
    const reloaded = await outbox2.load();

    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]?.record_id_pb).toBe(PROTO_RECORD_ID_ALICE);
    expect(reloaded[0]?.payload_pb).toBe(richPayloadPb);
    expect(reloaded[0]?.clear_fields).toEqual(["optional_tag"]);

    // Verify every single Protobuf Value field survived byte-for-byte!
    const decodedFields = decodeProtoObjectBase64(reloaded[0]!.payload_pb)!;
    expect(decodedFields.get("amount_decimal")).toEqual(PROTO_DECIMAL);
    expect(decodedFields.get("created_dt")).toEqual(PROTO_DATETIME);
    expect(decodedFields.get("ttl_dur")).toEqual(PROTO_DURATION);
    expect(decodedFields.get("ref_uuid")).toEqual(PROTO_UUID);
    expect(decodedFields.get("raw_blob")).toEqual(PROTO_BYTES);
    expect(decodedFields.get("location_geo")).toEqual(PROTO_GEOMETRY);
    expect(decodedFields.get("unset_none")).toEqual(PROTO_NONE);
    expect(decodedFields.get("explicit_null")).toEqual(PROTO_NULL);
    expect(decodeBase64(reloaded[0]!.record_id_pb!)).toEqual(
      decodeBase64(PROTO_RECORD_ID_ALICE),
    );
    storage2.close();
  });

  test("persist-before-optimistic-display rejects QuotaExceededError & AbortError with zero optimistic overlay", async () => {
    const idb = createFakeIdbFactory();
    const storage = createIndexedDbOutboxStorage({
      dbName: "claret-test-quota",
      indexedDB: idb.factory,
    });

    const overlayUpdates: number[] = [];
    const outbox = new OutboxManager({
      persistence: storage,
      onOptimisticChange: (entries) => overlayUpdates.push(entries.length),
    });

    const payload = encodeProtoObjectBase64({
      title: encodeProtoStringValue("Should not appear optimistically"),
    });

    // 1. QuotaExceededError
    idb.failNextPutWith = "QuotaExceededError";
    let quotaErr: unknown;
    try {
      await outbox.enqueue({
        op_id: "op_quota_1",
        principal_id: "record:account:alice",
        table: "note",
        record_id_pb: PROTO_RECORD_ID_ALICE,
        kind: "create",
        payload_pb: payload,
      });
    } catch (e) {
      quotaErr = e;
    }
    expect(quotaErr).toBeInstanceOf(StoreError);
    expect((quotaErr as StoreError).kind).toBe("StorageFailed");
    expect(outbox.getEntries()).toHaveLength(0);
    expect(overlayUpdates).toEqual([]);

    // 2. AbortError
    idb.failNextPutWith = "AbortError";
    let abortErr: unknown;
    try {
      await outbox.enqueue({
        op_id: "op_abort_1",
        principal_id: "record:account:alice",
        table: "note",
        record_id_pb: PROTO_RECORD_ID_ALICE,
        kind: "create",
        payload_pb: payload,
      });
    } catch (e) {
      abortErr = e;
    }
    expect(abortErr).toBeInstanceOf(StoreError);
    expect((abortErr as StoreError).kind).toBe("StorageFailed");
    expect(outbox.getEntries()).toHaveLength(0);
    expect(overlayUpdates).toEqual([]);

    // 3. Subsequent healthy write succeeds cleanly
    await outbox.enqueue({
      op_id: "op_ok_1",
      principal_id: "record:account:alice",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_ALICE,
      kind: "create",
      payload_pb: payload,
    });
    expect(outbox.getEntries()).toHaveLength(1);
    expect(overlayUpdates).toEqual([1]);
    storage.close();
  });

  test("enforces principal-scoped post-restart drain and in_flight -> needs_reconciliation upgrade", async () => {
    const idb = createFakeIdbFactory();
    const storage1 = createIndexedDbOutboxStorage({
      dbName: "claret-test-restart",
      indexedDB: idb.factory,
    });
    const outbox1 = new OutboxManager({ persistence: storage1 });

    await outbox1.enqueue({
      op_id: "op_alice_inflight",
      principal_id: "record:account:alice",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_ALICE,
      kind: "create",
      payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("Alice 1") }),
    });
    await outbox1.enqueue({
      op_id: "op_bob_queued",
      principal_id: "record:account:bob",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_BOB,
      kind: "create",
      payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("Bob 1") }),
    });

    // Alice starts dispatching (persisted as in_flight: true), then browser crashes!
    const aliceBatch = await outbox1.drain("record:account:alice");
    expect(aliceBatch).toHaveLength(1);
    expect(aliceBatch[0]?.in_flight).toBe(true);
    storage1.close();

    // Restart browser with fresh IndexedDB storage + OutboxManager
    const storage2 = createIndexedDbOutboxStorage({
      dbName: "claret-test-restart",
      indexedDB: idb.factory,
    });
    const outbox2 = new OutboxManager({ persistence: storage2 });
    const loaded = await outbox2.load();
    expect(loaded).toHaveLength(2);

    // Alice's interrupted in-flight write MUST be upgraded to needs_reconciliation
    // AND persisted back to IndexedDB immediately upon load()!
    const aliceEntry = loaded.find((e) => e.op_id === "op_alice_inflight")!;
    expect(aliceEntry.status).toBe("needs_reconciliation");
    expect(aliceEntry.in_flight).toBe(false);

    const rawAfterLoad = idb.peekRaw(
      "claret-test-restart",
      "outbox_envelope_v1",
      "envelope",
    ) as string;
    const parsedAfterLoad = JSON.parse(rawAfterLoad) as {
      entries: Array<{ op_id: string; status: string; in_flight: boolean }>;
    };
    const storedAlice = parsedAfterLoad.entries.find(
      (e) => e.op_id === "op_alice_inflight",
    )!;
    expect(storedAlice.status).toBe("needs_reconciliation");
    expect(storedAlice.in_flight).toBe(false);

    // Bob's untouched write remains queued
    const bobEntry = loaded.find((e) => e.op_id === "op_bob_queued")!;
    expect(bobEntry.status).toBe("queued");

    // Draining for Charlie yields []
    expect(await outbox2.drain("record:account:charlie")).toEqual([]);
    // Draining for Alice yields [] (ZERO blind replay of needs_reconciliation!)
    expect(await outbox2.drain("record:account:alice")).toEqual([]);
    // Draining for Bob yields ONLY Bob's write!
    const bobDrain = await outbox2.drain("record:account:bob");
    expect(bobDrain.map((e) => e.op_id)).toEqual(["op_bob_queued"]);

    // UnknownCommit on Bob's op suspends it to needs_reconciliation and persists
    const unknownErr: DbError = {
      kind: "UnknownCommit",
      phase: "Commit",
      write_state: "Unknown",
      statement_index: 0,
    };
    const res = await outbox2.onDispatchResult("op_bob_queued", {
      ok: false,
      error: unknownErr,
    });
    expect(res.status).toBe("suspended_for_reconciliation");
    expect(await outbox2.drain("record:account:bob")).toEqual([]);

    // Explicit reconciliation clears Alice's suspended op in IndexedDB
    expect(await outbox2.reconcileResolved("op_alice_inflight", true)).toBe(true);
    expect(outbox2.needsReconciliation("record:account:alice")).toHaveLength(0);
    expect(outbox2.needsReconciliation("record:account:bob")).toHaveLength(1);
    storage2.close();
  });

  test("coalesces safe adjacent updates in IndexedDB without merging create/delete/in_flight/needs_reconciliation", async () => {
    const idb = createFakeIdbFactory();
    const storage = createIndexedDbOutboxStorage({
      dbName: "claret-test-coalesce",
      indexedDB: idb.factory,
    });
    const outbox = new OutboxManager({ persistence: storage });

    // 1. Create followed by update MUST NOT merge (never merge across create!)
    await outbox.enqueue({
      op_id: "op_create",
      principal_id: "alice",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_ALICE,
      kind: "create",
      payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("Initial") }),
    });
    await outbox.enqueue({
      op_id: "op_upd_1",
      principal_id: "alice",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_ALICE,
      kind: "update",
      payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("Edited 1") }),
      clear_fields: ["draft_note"],
    });
    // 2. Adjacent queued update to same record DOES coalesce into op_upd_1!
    await outbox.enqueue({
      op_id: "op_upd_2",
      principal_id: "alice",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_ALICE,
      kind: "update",
      payload_pb: encodeProtoObjectBase64({
        body: encodeProtoStringValue("Body text"),
        amount: PROTO_DECIMAL,
      }),
    });

    expect(outbox.getEntries()).toHaveLength(2);
    expect(outbox.getEntries()[0]?.op_id).toBe("op_create");
    expect(outbox.getEntries()[1]?.op_id).toBe("op_upd_1");
    const mergedFields = decodeProtoObjectBase64(outbox.getEntries()[1]!.payload_pb)!;
    expect(mergedFields.has("title")).toBe(true);
    expect(mergedFields.has("body")).toBe(true);
    expect(mergedFields.get("amount")).toEqual(PROTO_DECIMAL);
    expect(outbox.getEntries()[1]?.clear_fields).toEqual(["draft_note"]);

    // 3. Drain makes both in_flight; a subsequent update MUST NOT merge into in_flight!
    await outbox.drain("alice");
    await outbox.enqueue({
      op_id: "op_upd_after_inflight",
      principal_id: "alice",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_ALICE,
      kind: "update",
      payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("After inflight") }),
    });
    expect(outbox.getEntries()).toHaveLength(3);
    expect(outbox.getEntries()[2]?.op_id).toBe("op_upd_after_inflight");
    storage.close();
  });

  test("serializes concurrent enqueue/drain/UnknownCommit against delayed IndexedDB transactions", async () => {
    const idb = createFakeIdbFactory();
    idb.putDelayMs = 8;
    const storage = createIndexedDbOutboxStorage({
      dbName: "claret-test-concurrent-idb",
      indexedDB: idb.factory,
    });
    const outbox = new OutboxManager({ persistence: storage });

    const p1 = encodeProtoObjectBase64({ title: encodeProtoStringValue("IDB 1") });
    const p2 = encodeProtoObjectBase64({ title: encodeProtoStringValue("IDB 2") });
    const unknownErr: DbError = {
      kind: "UnknownCommit",
      phase: "Commit",
      write_state: "Unknown",
      statement_index: 0,
    };

    const e1 = outbox.enqueue({
      op_id: "idb_op_1",
      principal_id: "alice",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_ALICE,
      kind: "create",
      payload_pb: p1,
    });
    const d1 = outbox.drain("alice");
    const d2 = outbox.drain("alice");
    const unk = outbox.onDispatchResult("idb_op_1", {
      ok: false,
      error: unknownErr,
    });
    const e2 = outbox.enqueue({
      op_id: "idb_op_2",
      principal_id: "alice",
      table: "note",
      record_id_pb: PROTO_RECORD_ID_BOB,
      kind: "create",
      payload_pb: p2,
    });

    await e1;
    const [b1, b2, res] = await Promise.all([d1, d2, unk]);
    await e2;

    expect(b1.map((x) => x.op_id)).toEqual(["idb_op_1"]);
    expect(b2).toEqual([]);
    expect(res.status).toBe("suspended_for_reconciliation");
    expect(outbox.getEntries().map((x) => [x.op_id, x.status])).toEqual([
      ["idb_op_1", "needs_reconciliation"],
      ["idb_op_2", "queued"],
    ]);

    // Verify IndexedDB backing store matches final state with zero lost writes
    const raw = JSON.parse(
      idb.peekRaw(
        "claret-test-concurrent-idb",
        "outbox_envelope_v1",
        "envelope",
      ) as string,
    ) as { entries: Array<{ op_id: string; status: string }> };
    expect(raw.entries.map((x) => [x.op_id, x.status])).toEqual([
      ["idb_op_1", "needs_reconciliation"],
      ["idb_op_2", "queued"],
    ]);
    storage.close();
  });
});
