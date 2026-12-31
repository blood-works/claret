import { describe, expect, test } from "bun:test";
import {
  computeBindingsDigest,
  createMemoryOutboxPersistence,
  type DbError,
  decodeOutboxEnvelopeV1,
  decodeProtoObjectBase64,
  deepEqual,
  defaultMergeUpdatePayloads,
  encodeBase64,
  encodeOutboxEnvelopeV1,
  encodeProtoObjectBase64,
  encodeProtoRecordIdBase64,
  encodeProtoStringValue,
  makeStoreKey,
  OutboxManager,
  PrincipalStore,
  protoValueBytes,
  QueryStoreHandle,
  StoreError,
  StoreRegistry,
} from "../src/core.ts";

const RID_NOTE_1 = encodeProtoRecordIdBase64("note", "1");
const RID_NOTE_2 = encodeProtoRecordIdBase64("note", "2");
const RID_TASK_1 = encodeProtoRecordIdBase64("task", "1");

const UNAVAILABLE_ERR: DbError = {
  kind: "Unavailable",
  phase: "Query",
  write_state: "None",
  statement_index: null,
};

const UNKNOWN_COMMIT_ERR: DbError = {
  kind: "UnknownCommit",
  phase: "Commit",
  write_state: "Unknown",
  statement_index: 0,
};

describe("core StoreKey & Law 1: Principal isolation + Blood Protobuf digest parity", () => {
  test("matches lib/store.blood make_store_key SHA-256 golden vectors byte-for-byte", () => {
    // Golden vector 1: empty bindings = sha256("claret.store.bindings.v1\0" || u64_be(0))
    expect(computeBindingsDigest({})).toBe(
      "f79b4bf4e85e454827354d0c574bf46c603a5ab8676c1591fe42872a6fadb474",
    );
    expect(computeBindingsDigest(undefined)).toBe(
      "f79b4bf4e85e454827354d0c574bf46c603a5ab8676c1591fe42872a6fadb474",
    );

    // Golden vector 2: exact `lib/store_tests.blood:168` test case
    // `{ a: { z: 1, a: "hi" }, b: 42 }` in both insertion orders
    const d1 = computeBindingsDigest({ a: { z: 1, a: "hi" }, b: 42 });
    const d2 = computeBindingsDigest({ b: 42, a: { a: "hi", z: 1 } });
    expect(d1).toBe(
      "ccb58d8da631ac60c415d6dd3623482edf1511448a91d4d3df0378eae695f1e9",
    );
    expect(d2).toBe(d1);
    expect(d1).toHaveLength(64);

    // Distinct SurrealDB Protobuf wire types MUST produce distinct digests
    const dInt = computeBindingsDigest({ v: 1 });
    const dFloat = computeBindingsDigest({ v: 1.5 });
    const dStr = computeBindingsDigest({ v: "1" });
    const dNull = computeBindingsDigest({ v: null });
    const dNone = computeBindingsDigest({ v: undefined });
    const dUintProto = computeBindingsDigest({
      v: protoValueBytes(new Uint8Array([0xe8, 0x01, 0x01])), // Value.u64(1)
    });
    expect(new Set([dInt, dFloat, dStr, dNull, dNone, dUintProto]).size).toBe(6);
  });

  test("rejects empty principal_id, empty sql, and non-finite floats", () => {
    expect(() => makeStoreKey("   ", "Direct", "SELECT * FROM note")).toThrow(StoreError);
    expect(() => makeStoreKey("alice", "Direct", "   ")).toThrow(StoreError);
    expect(() =>
      makeStoreKey("alice", "Direct", "SELECT * FROM note WHERE x = $x", {
        x: Number.NaN,
      }),
    ).toThrow(StoreError);
  });

  test("deepEqual distinguishes Date and Uint8Array from plain objects", () => {
    expect(deepEqual(new Date(0), {})).toBe(false);
    expect(deepEqual({}, new Date(0))).toBe(false);
    expect(deepEqual(new Date(1000), new Date(1000))).toBe(true);
    expect(deepEqual(new Date(1000), new Date(2000))).toBe(false);
    expect(deepEqual(new Uint8Array([1, 2]), { 0: 1, 1: 2 })).toBe(false);
    expect(deepEqual({ 0: 1, 1: 2 }, new Uint8Array([1, 2]))).toBe(false);
    expect(deepEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
  });

  test("isolates query caches across principals and refuses cross-principal access with PrincipalMismatch", () => {
    const registry = new StoreRegistry();
    const aliceStore = registry.forPrincipal("record:account:alice");
    const bobStore = registry.forPrincipal("record:account:bob");

    const aliceQuery = aliceStore.query<{ id: string }>("SELECT * FROM note");
    const bobQuery = bobStore.query<{ id: string }>("SELECT * FROM note");

    expect(aliceQuery).not.toBe(bobQuery);
    aliceQuery.publishSuccess([{ id: "note:alice-1" }]);
    bobQuery.publishSuccess([{ id: "note:bob-1" }]);

    const aliceSnap = registry.getSnapshotForPrincipal("record:account:alice", aliceQuery.key);
    expect(aliceSnap?.status).toBe("success");
    if (aliceSnap?.status === "success") {
      expect(aliceSnap.data).toEqual([{ id: "note:alice-1" }]);
    }

    let caught: unknown;
    try {
      registry.getSnapshotForPrincipal("record:account:bob", aliceQuery.key);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StoreError);
    expect((caught as StoreError).kind).toBe("PrincipalMismatch");

    expect(() => aliceStore.getOrCreateQuery(bobQuery.key)).toThrow(StoreError);
    expect(() => aliceStore.assertPrincipal("record:account:bob")).toThrow(StoreError);
  });
});

describe("core QueryStoreHandle Laws 2, 3, and 4", () => {
  test("Law 2: referential stability & revision deduplication on identical refreshes", () => {
    const key = makeStoreKey("alice", "Direct", "SELECT * FROM task");
    const q = new QueryStoreHandle<{ id: string; title: string }>(key);
    let notifications = 0;
    const unsub = q.subscribe(() => {
      notifications += 1;
    });

    const initial = q.getSnapshot();
    expect(initial).toEqual({ status: "loading" });

    expect(q.publishSuccess([{ id: "task:1", title: "Alpha" }])).toBe(true);
    const snap1 = q.getSnapshot();
    expect(snap1.status).toBe("success");
    expect(q.revision).toBe(1);
    expect(q.notifyCount).toBe(1);
    expect(notifications).toBe(1);

    // Identical content + stale flag MUST be a no-op with identical reference!
    expect(q.publishSuccess([{ id: "task:1", title: "Alpha" }], false)).toBe(false);
    expect(q.getSnapshot()).toBe(snap1);
    expect(q.revision).toBe(1);
    expect(q.notifyCount).toBe(1);
    expect(notifications).toBe(1);

    // Changed data bumps revision and emits once.
    expect(q.publishSuccess([{ id: "task:1", title: "Beta" }], false)).toBe(true);
    expect(q.getSnapshot()).not.toBe(snap1);
    expect(q.revision).toBe(2);
    expect(notifications).toBe(2);

    unsub();
  });

  test("Law 3: stale-on-error retention & live gap signaling never blanks rows", () => {
    const key = makeStoreKey("alice", "Direct", "SELECT * FROM note");
    const q = new QueryStoreHandle<{ id: string }>(key);
    q.publishSuccess([{ id: "note:1" }]);

    expect(q.onLiveEvent({ type: "stale" })).toBe(true);
    const staleSnap = q.getSnapshot();
    expect(staleSnap).toEqual({
      status: "success",
      data: [{ id: "note:1" }],
      stale: true,
      revision: 2,
    });

    expect(q.onLiveEvent({ type: "disconnected", reason: "Disconnected" })).toBe(false);
    expect(q.revision).toBe(2);
    expect(q.lastCloseReason).toBe("Disconnected");

    expect(q.failRefresh(UNAVAILABLE_ERR)).toBe(true);
    const errSnap = q.getSnapshot();
    expect(errSnap).toEqual({
      status: "error",
      error: UNAVAILABLE_ERR,
      previous: [{ id: "note:1" }],
      stale: true,
      revision: 3,
    });

    expect(q.failRefresh(UNAVAILABLE_ERR)).toBe(false);
    expect(q.getSnapshot()).toBe(errSnap);

    q.beginRegistration();
    expect(q.completeRegistration()).toBe(true);
    expect(q.isRegistered).toBe(true);
    q.onLiveEvent({ type: "killed" });
    expect(q.isKilled).toBe(true);
    expect(q.isRegistered).toBe(false);
  });

  test("Law 4: idle-unsubscribe & disposal-during-registration race safety", () => {
    const key = makeStoreKey("alice", "Direct", "SELECT * FROM note");
    let activations = 0;
    let idles = 0;
    let cancelledLate = 0;

    const q = new QueryStoreHandle<{ id: string }>(key, {
      onActivate: () => {
        activations += 1;
      },
      onIdle: () => {
        idles += 1;
      },
      onCancelLateRegistration: () => {
        cancelledLate += 1;
      },
    });

    const u1 = q.subscribe(() => {});
    const u2 = q.subscribe(() => {});
    expect(activations).toBe(1);
    expect(q.subscriberCount).toBe(2);
    expect(q.shouldIdleUnsubscribe).toBe(false);

    u1();
    expect(q.subscriberCount).toBe(1);
    expect(q.shouldIdleUnsubscribe).toBe(false);
    expect(idles).toBe(0);

    u1();
    expect(q.subscriberCount).toBe(1);

    u2();
    expect(q.subscriberCount).toBe(0);
    expect(q.shouldIdleUnsubscribe).toBe(true);
    expect(idles).toBe(1);

    const u3 = q.subscribe(() => {});
    expect(q.shouldIdleUnsubscribe).toBe(false);
    expect(activations).toBe(2);
    u3();

    expect(q.beginRegistration()).toBe(true);
    q.dispose();
    expect(q.isDisposed).toBe(true);
    expect(q.wasDisposedBeforeRegistration).toBe(true);
    expect(q.completeRegistration()).toBe(false);
    expect(q.isRegistered).toBe(false);
    expect(cancelledLate).toBe(1);
  });
});

describe("core OutboxManager Law 5: UnknownCommit, concurrency, wire validation, & restart safety", () => {
  test("suspends UnknownCommit and non-None write_state into needs_reconciliation without blind replay", async () => {
    const persistence = createMemoryOutboxPersistence();
    const outbox = new OutboxManager({ persistence });

    const payload = encodeProtoObjectBase64({
      title: encodeProtoStringValue("Write once"),
    });

    await outbox.enqueue({
      op_id: "op_001",
      principal_id: "record:account:alice",
      table: "note",
      record_id_pb: RID_NOTE_1,
      kind: "create",
      payload_pb: payload,
      created_at_ms: 1735590000000,
    });

    const batch = await outbox.drain("record:account:alice");
    expect(batch).toHaveLength(1);
    expect(batch[0]?.status).toBe("in_flight");
    expect(batch[0]?.in_flight).toBe(true);

    const outcome = await outbox.onDispatchResult("op_001", {
      ok: false,
      error: UNKNOWN_COMMIT_ERR,
    });
    expect(outcome.status).toBe("suspended_for_reconciliation");
    expect(outbox.needsReconciliation("record:account:alice")).toHaveLength(1);

    expect(await outbox.drain("record:account:alice")).toEqual([]);

    let caught: unknown;
    try {
      outbox.verifyDispatchable("record:account:alice", "op_001");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StoreError);
    expect((caught as StoreError).kind).toBe("UnknownCommitSuspended");

    expect(() => outbox.verifyDispatchable("record:account:bob", "op_001")).toThrow(
      StoreError,
    );

    expect(await outbox.reconcileResolved("op_001", true)).toBe(true);
    expect(outbox.getEntries()).toHaveLength(0);
    expect(outbox.reconciledCommittedCount).toBe(1);
  });

  test("serializes overlapping async enqueue/drain/onDispatchResult calls without lost writes or double-dispatch", async () => {
    const persistence = createMemoryOutboxPersistence({ delayMs: 8 });
    const outbox = new OutboxManager({ persistence });

    const p1 = encodeProtoObjectBase64({ title: encodeProtoStringValue("One") });
    const p2 = encodeProtoObjectBase64({ title: encodeProtoStringValue("Two") });
    const p3 = encodeProtoObjectBase64({ title: encodeProtoStringValue("Three") });

    // Fire overlapping enqueues + duplicate op_id + overlapping drains + UnknownCommit concurrently
    const op1Promise = outbox.enqueue({
      op_id: "op_conc_1",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_1,
      kind: "create",
      payload_pb: p1,
    });
    const dupPromise = outbox.enqueue({
      op_id: "op_conc_1",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_2,
      kind: "create",
      payload_pb: p2,
    });
    const drain1Promise = outbox.drain("alice");
    const drain2Promise = outbox.drain("alice");
    const unknownPromise = outbox.onDispatchResult("op_conc_1", {
      ok: false,
      error: UNKNOWN_COMMIT_ERR,
    });
    const op2Promise = outbox.enqueue({
      op_id: "op_conc_2",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_2,
      kind: "create",
      payload_pb: p2,
    });
    const op3Promise = outbox.enqueue({
      op_id: "op_conc_3",
      principal_id: "alice",
      table: "note",
      record_id_pb: null,
      kind: "create",
      payload_pb: p3,
    });

    await op1Promise;
    await expect(dupPromise).rejects.toThrow(StoreError);
    const [batch1, batch2, unknownRes] = await Promise.all([
      drain1Promise,
      drain2Promise,
      unknownPromise,
    ]);
    await Promise.all([op2Promise, op3Promise]);

    // Exactly ONE drain received op_conc_1 (ZERO double-dispatch!)
    expect(batch1.map((e) => e.op_id)).toEqual(["op_conc_1"]);
    expect(batch2).toEqual([]);
    expect(unknownRes.status).toBe("suspended_for_reconciliation");

    // ZERO lost writes AND op_conc_1 remained needs_reconciliation!
    const entries = outbox.getEntries();
    expect(entries.map((e) => e.op_id)).toEqual([
      "op_conc_1",
      "op_conc_2",
      "op_conc_3",
    ]);
    expect(entries[0]?.status).toBe("needs_reconciliation");
    expect(entries[1]?.status).toBe("queued");
    expect(entries[2]?.status).toBe("queued");
  });

  test("upgrades persisted in_flight writes to needs_reconciliation on reload AND persists the upgrade", async () => {
    const persistence = createMemoryOutboxPersistence();
    const outbox1 = new OutboxManager({ persistence });

    const payload = encodeProtoObjectBase64({
      title: encodeProtoStringValue("Interrupted write"),
    });
    await outbox1.enqueue({
      op_id: "op_crash_1",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_1,
      kind: "update",
      payload_pb: payload,
      created_at_ms: 1735590001000,
    });
    await outbox1.drain("alice");
    const savesBeforeReload = persistence.saveCount;

    const outbox2 = new OutboxManager({ persistence });
    const reloaded = await outbox2.load();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]?.status).toBe("needs_reconciliation");
    expect(reloaded[0]?.in_flight).toBe(false);

    // Upgrade MUST have been persisted back to storage!
    expect(persistence.saveCount).toBe(savesBeforeReload + 1);
    const persistedRaw = JSON.parse(persistence.rawJson!) as {
      entries: Array<{ status: string; in_flight: boolean }>;
    };
    expect(persistedRaw.entries[0]?.status).toBe("needs_reconciliation");
    expect(persistedRaw.entries[0]?.in_flight).toBe(false);

    expect(await outbox2.drain("alice")).toEqual([]);
  });

  test("rejects malformed/mismatched record_id_pb, non-Object payloads, and fails closed in defaultMergeUpdatePayloads", async () => {
    const outbox = new OutboxManager();
    const validObjPb = encodeProtoObjectBase64({
      title: encodeProtoStringValue("ok"),
    });
    const nonObjPb = encodeBase64(encodeProtoStringValue("not an object"));
    const truncatedRidPb = encodeBase64(new Uint8Array([0x72, 0x06, 0x0a, 0x04, 0x6e, 0x6f, 0x74, 0x65]));

    // Wrong table in record_id_pb rejected on enqueue
    await expect(
      outbox.enqueue({
        op_id: "bad_table_rid",
        principal_id: "alice",
        table: "note",
        record_id_pb: RID_TASK_1,
        kind: "update",
        payload_pb: validObjPb,
      }),
    ).rejects.toThrow(StoreError);

    // Truncated/invalid RecordId protobuf rejected on enqueue
    await expect(
      outbox.enqueue({
        op_id: "bad_trunc_rid",
        principal_id: "alice",
        table: "note",
        record_id_pb: truncatedRidPb,
        kind: "update",
        payload_pb: validObjPb,
      }),
    ).rejects.toThrow(StoreError);

    // Non-Object payload rejected on non-delete enqueue
    await expect(
      outbox.enqueue({
        op_id: "bad_payload",
        principal_id: "alice",
        table: "note",
        record_id_pb: RID_NOTE_1,
        kind: "create",
        payload_pb: nonObjPb,
      }),
    ).rejects.toThrow(StoreError);

    // Envelope decoder also rejects wrong-table record_id_pb and non-Object payloads
    expect(() =>
      decodeOutboxEnvelopeV1(
        JSON.stringify({
          version: 1,
          entries: [
            {
              op_id: "e1",
              principal_id: "alice",
              table: "note",
              record_id_pb: RID_TASK_1,
              kind: "update",
              payload_pb: validObjPb,
              clear_fields: [],
              status: "queued",
              in_flight: false,
              created_at_ms: 1,
            },
          ],
        }),
      ),
    ).toThrow(StoreError);

    expect(() =>
      decodeOutboxEnvelopeV1(
        JSON.stringify({
          version: 1,
          entries: [
            {
              op_id: "e2",
              principal_id: "alice",
              table: "note",
              record_id_pb: RID_NOTE_1,
              kind: "create",
              payload_pb: nonObjPb,
              clear_fields: [],
              status: "queued",
              in_flight: false,
              created_at_ms: 1,
            },
          ],
        }),
      ),
    ).toThrow(StoreError);

    // defaultMergeUpdatePayloads MUST throw StoreError("InvalidOverlay") on non-Object payload
    let mergeErr: unknown;
    try {
      defaultMergeUpdatePayloads(nonObjPb, validObjPb, [], []);
    } catch (e) {
      mergeErr = e;
    }
    expect(mergeErr).toBeInstanceOf(StoreError);
    expect((mergeErr as StoreError).kind).toBe("InvalidOverlay");
  });

  test("enforces persist-before-optimistic-display and safe adjacent-update coalescing", async () => {
    const persistence = createMemoryOutboxPersistence();
    const optimisticSnapshots: number[] = [];
    const outbox = new OutboxManager({
      persistence,
      onOptimisticChange: (entries) => optimisticSnapshots.push(entries.length),
    });

    const p1 = encodeProtoObjectBase64({ a: encodeProtoStringValue("one") });
    const p2 = encodeProtoObjectBase64({ b: encodeProtoStringValue("two") });

    persistence.failNextSave = true;
    await expect(
      outbox.enqueue({
        op_id: "op_fail",
        principal_id: "alice",
        table: "note",
        record_id_pb: RID_NOTE_1,
        kind: "update",
        payload_pb: p1,
      }),
    ).rejects.toThrow(StoreError);
    expect(outbox.getEntries()).toHaveLength(0);
    expect(optimisticSnapshots).toEqual([]);

    await outbox.enqueue({
      op_id: "op_u1",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_1,
      kind: "update",
      payload_pb: p1,
      clear_fields: ["old_tag"],
    });
    await outbox.enqueue({
      op_id: "op_u2",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_1,
      kind: "update",
      payload_pb: p2,
      clear_fields: ["extra_tag"],
    });

    expect(outbox.getEntries()).toHaveLength(1);
    const mergedEntry = outbox.getEntries()[0]!;
    expect(mergedEntry.op_id).toBe("op_u1");
    expect(mergedEntry.clear_fields).toEqual(["extra_tag", "old_tag"]);
    const decodedObj = decodeProtoObjectBase64(mergedEntry.payload_pb);
    expect(decodedObj?.has("a")).toBe(true);
    expect(decodedObj?.has("b")).toBe(true);

    await outbox.enqueue({
      op_id: "op_del",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_1,
      kind: "delete",
      payload_pb: "",
    });
    await outbox.enqueue({
      op_id: "op_u3",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_1,
      kind: "update",
      payload_pb: p1,
    });
    await outbox.enqueue({
      op_id: "op_other_rec",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_2,
      kind: "update",
      payload_pb: p2,
    });
    expect(outbox.getEntries()).toHaveLength(4);

    const json = encodeOutboxEnvelopeV1(outbox.getEntries());
    const parsed = decodeOutboxEnvelopeV1(json);
    expect(parsed.version).toBe(1);
    expect(parsed.entries).toHaveLength(4);
  });

  test("PrincipalStore scopes pending readable to its own principal", async () => {
    const outbox = new OutboxManager();
    const alice = new PrincipalStore("alice", outbox);
    const bob = new PrincipalStore("bob", outbox);

    let aliceNotifs = 0;
    let bobNotifs = 0;
    const uA = alice.pending.subscribe(() => {
      aliceNotifs += 1;
    });
    const uB = bob.pending.subscribe(() => {
      bobNotifs += 1;
    });

    await outbox.enqueue({
      op_id: "op_a1",
      principal_id: "alice",
      table: "note",
      record_id_pb: RID_NOTE_1,
      kind: "create",
      payload_pb: encodeProtoObjectBase64({ x: encodeProtoStringValue("a") }),
    });

    expect(alice.pending.getSnapshot()).toHaveLength(1);
    expect(bob.pending.getSnapshot()).toHaveLength(0);
    expect(aliceNotifs).toBe(1);
    expect(bobNotifs).toBe(0);

    uA();
    uB();
  });
});
