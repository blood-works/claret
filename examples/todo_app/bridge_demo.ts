import {
  type DbError,
  encodeProtoObjectBase64,
  encodeProtoRecordIdBase64,
  encodeValueToProtoBytes,
  OutboxManager,
  type PendingWrite,
  StoreError,
  StoreRegistry,
  type StoreSnapshot,
} from "../../adapters/ts/src/core.ts";
import { createIndexedDbOutboxStorage } from "../../adapters/ts/src/indexeddb.ts";
import { pendingStore, queryStore } from "../../adapters/ts/src/svelte.ts";

interface TaskRow {
  readonly id: string;
  readonly owner: string;
  readonly title: string;
  readonly notes: string | null;
  readonly done: boolean;
  readonly priority: number;
  readonly created_by: string;
  readonly summary: string;
}

interface HealthBody {
  readonly ok: boolean;
  readonly db: string;
}

interface DispatchOkBody {
  readonly ok: true;
  readonly revision: number;
}

interface DispatchErrBody {
  readonly ok: false;
  readonly error: DbError;
}

type DispatchWireBody = DispatchOkBody | DispatchErrBody;

interface BridgeDispatchPayload {
  readonly owner?: string;
  readonly title?: string;
  readonly notes?: string | null;
  readonly done?: boolean;
  readonly priority?: number;
}

const FETCH_TIMEOUT_MS = 10_000;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`bridge_demo assertion failed: ${message}`);
  }
}

function assertRedactedDbError(
  body: unknown,
  expected: {
    readonly kind: DbError["kind"];
    readonly phase?: DbError["phase"];
    readonly write_state?: DbError["write_state"];
  },
  label: string,
): void {
  assert(
    body !== null && typeof body === "object" && !Array.isArray(body),
    `${label}: error response must be an object`,
  );
  const outer = body as Record<string, unknown>;
  assert(outer.ok === false, `${label}: expected ok === false`);
  const outerKeys = Object.keys(outer).sort();
  assert(
    outerKeys.length === 2 && outerKeys[0] === "error" && outerKeys[1] === "ok",
    `${label}: unexpected outer keys: ${outerKeys.join(",")}`,
  );
  const errObj = outer.error;
  assert(
    errObj !== null && typeof errObj === "object" && !Array.isArray(errObj),
    `${label}: error field must be an object`,
  );
  const errRec = errObj as Record<string, unknown>;
  const errKeys = Object.keys(errRec).sort();
  assert(
    errKeys.length === 4 &&
      errKeys[0] === "kind" &&
      errKeys[1] === "phase" &&
      errKeys[2] === "statement_index" &&
      errKeys[3] === "write_state",
    `${label}: DbError must contain strictly redacted keys, got ${errKeys.join(",")}`,
  );
  assert(errRec.kind === expected.kind, `${label}: expected kind=${expected.kind}, got ${String(errRec.kind)}`);
  if (expected.phase !== undefined) {
    assert(errRec.phase === expected.phase, `${label}: expected phase=${expected.phase}, got ${String(errRec.phase)}`);
  }
  if (expected.write_state !== undefined) {
    assert(
      errRec.write_state === expected.write_state,
      `${label}: expected write_state=${expected.write_state}, got ${String(errRec.write_state)}`,
    );
  }
  assert(
    errRec.statement_index === null || typeof errRec.statement_index === "number",
    `${label}: invalid statement_index`,
  );
}

/**
 * Minimal spec-compliant in-memory `IDBFactory` so `createIndexedDbOutboxStorage`
 * runs natively under Bun/Node without a browser DOM while still exercising
 * IndexedDB transactions (`onupgradeneeded`, `oncomplete`, close/reopen reload).
 */
function createInMemoryIdbFactory(): IDBFactory {
  const databases = new Map<string, Map<string, Map<IDBValidKey, unknown>>>();

  const factory = {
    open(name: string, version?: number): IDBOpenDBRequest {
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
          version: version ?? 1,
          objectStoreNames: {
            contains: (storeName: string) => stores.has(storeName),
          },
          createObjectStore(storeName: string) {
            if (!stores.has(storeName)) {
              stores.set(storeName, new Map());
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
            const backing = stores.get(storeName);
            if (!backing) {
              throw new DOMException("Object store not found", "NotFoundError");
            }

            const tx: Record<string, unknown> = {
              mode,
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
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
                      getReq.result = backing.get(key);
                      (getReq.onsuccess as ((ev: Event) => void) | null)?.(
                        new Event("success"),
                      );
                      queueMicrotask(() => {
                        (tx.oncomplete as ((ev: Event) => void) | null)?.(
                          new Event("complete"),
                        );
                      });
                    });
                    return getReq;
                  },
                  put(value: unknown, key: IDBValidKey) {
                    const putReq: Record<string, unknown> = {
                      result: key,
                      error: null,
                      onsuccess: null,
                      onerror: null,
                    };
                    queueMicrotask(() => {
                      backing.set(key, value);
                      (putReq.onsuccess as ((ev: Event) => void) | null)?.(
                        new Event("success"),
                      );
                      queueMicrotask(() => {
                        (tx.oncomplete as ((ev: Event) => void) | null)?.(
                          new Event("complete"),
                        );
                      });
                    });
                    return putReq;
                  },
                  delete(key: IDBValidKey) {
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
                        (tx.oncomplete as ((ev: Event) => void) | null)?.(
                          new Event("complete"),
                        );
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
        req.readyState = "done";
        if (isNew) {
          (req.onupgradeneeded as ((ev: Event) => void) | null)?.(
            new Event("upgradeneeded"),
          );
        }
        (req.onsuccess as ((ev: Event) => void) | null)?.(new Event("success"));
      });

      return req as unknown as IDBOpenDBRequest;
    },
  };

  return factory as unknown as IDBFactory;
}

function resolveBridgePort(): number {
  const args = process.argv.slice(2);
  let raw = process.env.BRIDGE_PORT;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--port" && i + 1 < args.length) {
      raw = args[i + 1];
      i += 1;
    }
  }
  assert(raw !== undefined && raw.trim().length > 0, "BRIDGE_PORT env var or --port is required");
  const port = Number(raw);
  assert(Number.isInteger(port) && port >= 1 && port <= 65535, `invalid bridge port: ${raw}`);
  return port;
}

function encodeTaskPayloadPb(payload: BridgeDispatchPayload): string {
  const fields: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (v !== undefined) {
      fields[k] = encodeValueToProtoBytes(v);
    }
  }
  return encodeProtoObjectBase64(fields);
}

async function fetchSnapshot(
  baseUrl: string,
  principalId: string,
  table: string,
): Promise<StoreSnapshot<TaskRow>> {
  const params = new URLSearchParams({ principal: principalId, table });
  const res = await fetch(`${baseUrl}/api/snapshot?${params.toString()}`, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  assert(res.status === 200, `GET /api/snapshot returned HTTP ${res.status}`);
  const body = (await res.json()) as StoreSnapshot<TaskRow>;
  assert(body.status === "success", `expected success snapshot, got ${body.status}`);
  assert(body.stale === false, "expected fresh (stale: false) snapshot");
  assert(Array.isArray(body.data), "expected snapshot.data array");
  assert(typeof body.revision === "number" && body.revision >= 1, "expected positive snapshot revision");
  return body;
}

async function dispatchOp(
  baseUrl: string,
  entry: PendingWrite,
  recordId: string | null,
  payload: BridgeDispatchPayload | null,
  simulateUnknownCommit = false,
): Promise<{ readonly status: number; readonly body: DispatchWireBody }> {
  const res = await fetch(`${baseUrl}/api/outbox/dispatch`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    body: JSON.stringify({
      op_id: entry.op_id,
      principal_id: entry.principal_id,
      table: entry.table,
      record_id: recordId,
      kind: entry.kind,
      payload,
      clear_fields: entry.clear_fields,
      simulate_unknown_commit: simulateUnknownCommit,
    }),
  });
  const body = (await res.json()) as DispatchWireBody;
  return { status: res.status, body };
}

async function shutdownBridge(baseUrl: string): Promise<void> {
  try {
    const res = await fetch(`${baseUrl}/api/shutdown`, {
      method: "POST",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    await res.text();
  } catch {
    // Bridge may already be stopping if a previous error tore it down.
  }
}

async function main(): Promise<void> {
  const port = resolveBridgePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const idbFactory = createInMemoryIdbFactory();
  const idbStorage = createIndexedDbOutboxStorage({
    indexedDB: idbFactory,
    dbName: "claret-todo-bridge-demo",
  });

  const outbox = new OutboxManager({ persistence: idbStorage });
  const registry = new StoreRegistry(outbox);

  const unsubscribers: Array<() => void> = [];

  try {
    // 1. Health check (redacted, loopback-only)
    const healthRes = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    assert(healthRes.status === 200, `GET /health returned HTTP ${healthRes.status}`);
    const health = (await healthRes.json()) as HealthBody;
    assert(health.ok === true, "health.ok must be true");
    assert(
      typeof health.db === "string" && health.db.startsWith("dev_claret_smoke_"),
      "health.db must start with dev_claret_smoke_",
    );

    // 2. Principal-scoped stores + reactive Svelte adapters (queryStore & pendingStore)
    const aliceStore = registry.forPrincipal("account:alice");
    const bobStore = registry.forPrincipal("account:bob");

    const aliceTasks = aliceStore.query<TaskRow>(
      "SELECT * FROM task WHERE owner = $owner ORDER BY id ASC",
      { bindings: { owner: "account:alice" } },
    );
    const bobTasks = bobStore.query<TaskRow>(
      "SELECT * FROM task WHERE owner = $owner ORDER BY id ASC",
      { bindings: { owner: "account:bob" } },
    );

    const aliceSnapLog: Array<StoreSnapshot<TaskRow> | { readonly status: "skipped" }> = [];
    const bobSnapLog: Array<StoreSnapshot<TaskRow> | { readonly status: "skipped" }> = [];
    const alicePendingLog: number[] = [];
    const bobPendingLog: number[] = [];

    unsubscribers.push(
      queryStore(aliceTasks).subscribe((snap) => aliceSnapLog.push(snap)),
      queryStore(bobTasks).subscribe((snap) => bobSnapLog.push(snap)),
      pendingStore(aliceStore).subscribe((ops) => alicePendingLog.push(ops.length)),
      pendingStore(bobStore).subscribe((ops) => bobPendingLog.push(ops.length)),
    );

    assert(aliceSnapLog[0]?.status === "loading", "initial Alice snapshot should be loading");
    assert(bobSnapLog[0]?.status === "loading", "initial Bob snapshot should be loading");
    assert(alicePendingLog[0] === 0 && bobPendingLog[0] === 0, "initial pending queues should be empty");

    // 3. Initial live snapshot fetch from Blood -> SurrealDB 4.1.5
    const initAlice = await fetchSnapshot(baseUrl, "account:alice", "task");
    const initBob = await fetchSnapshot(baseUrl, "account:bob", "task");
    assert(initAlice.status === "success" && initAlice.data.length === 0, "fresh Alice DB should have 0 tasks");
    assert(initBob.status === "success" && initBob.data.length === 0, "fresh Bob DB should have 0 tasks");
    aliceTasks.publishSuccess(initAlice.data, initAlice.stale);
    bobTasks.publishSuccess(initBob.data, initBob.stale);

    // Local StoreRegistry principal isolation check
    let localPrincipalBlocked = false;
    try {
      registry.getSnapshotForPrincipal("account:bob", aliceTasks.key);
    } catch (err) {
      if (err instanceof StoreError && err.kind === "PrincipalMismatch") {
        localPrincipalBlocked = true;
      }
    }
    assert(localPrincipalBlocked, "StoreRegistry must refuse cross-principal snapshot read");

    // 4. Optimistic create & update through OutboxManager (IndexedDB) -> Blood bridge -> SurrealDB 4.1.5
    const createPayload: BridgeDispatchPayload = {
      title: "Bridge End-to-End Task",
      notes: "Optimistic note from TS",
      done: false,
      priority: 2,
    };
    const opCreateAlice = await outbox.enqueue({
      op_id: "ts_op_alice_create_1",
      principal_id: "account:alice",
      table: "task",
      record_id_pb: encodeProtoRecordIdBase64("task", "ts_a1"),
      kind: "create",
      payload_pb: encodeTaskPayloadPb(createPayload),
    });
    assert(alicePendingLog[alicePendingLog.length - 1] === 1, "Alice pendingStore should emit 1");
    assert(bobPendingLog[bobPendingLog.length - 1] === 0, "Bob pendingStore must remain 0");

    const drainedAlice1 = await outbox.drain("account:alice");
    assert(drainedAlice1.length === 1 && drainedAlice1[0]?.op_id === opCreateAlice.op_id, "drain should yield Alice create");

    const createRes = await dispatchOp(baseUrl, drainedAlice1[0]!, "task:ts_a1", createPayload, false);
    assert(createRes.status === 200 && createRes.body.ok, `Alice create failed with HTTP ${createRes.status}`);
    const createOutcome = await outbox.onDispatchResult(opCreateAlice.op_id, {
      ok: true,
      value: { revision: createRes.body.revision },
    });
    assert(createOutcome.status === "committed", "Alice create should mark committed");
    assert(alicePendingLog[alicePendingLog.length - 1] === 0, "Alice pendingStore should return to 0");

    // Enqueue update clearing `notes` via `clear_fields` and flipping `done: true`
    const updatePayload: BridgeDispatchPayload = {
      done: true,
      priority: 5,
    };
    const opUpdateAlice = await outbox.enqueue({
      op_id: "ts_op_alice_update_1",
      principal_id: "account:alice",
      table: "task",
      record_id_pb: encodeProtoRecordIdBase64("task", "ts_a1"),
      kind: "update",
      payload_pb: encodeTaskPayloadPb(updatePayload),
      clear_fields: ["notes"],
    });
    const drainedAlice2 = await outbox.drain("account:alice");
    assert(drainedAlice2.length === 1, "drain should yield Alice update");
    const updateRes = await dispatchOp(baseUrl, drainedAlice2[0]!, "task:ts_a1", updatePayload, false);
    assert(updateRes.status === 200 && updateRes.body.ok, `Alice update failed with HTTP ${updateRes.status}`);
    const updateOutcome = await outbox.onDispatchResult(opUpdateAlice.op_id, {
      ok: true,
      value: { revision: updateRes.body.revision },
    });
    assert(updateOutcome.status === "committed", "Alice update should mark committed");

    // Refresh Alice snapshot and verify live SurrealDB persistence + COMPUTED summary + cleared notes
    const aliceAfterUpdate = await fetchSnapshot(baseUrl, "account:alice", "task");
    assert(aliceAfterUpdate.status === "success", "Alice refresh should succeed");
    assert(aliceAfterUpdate.data.length === 1, `expected 1 Alice task, got ${aliceAfterUpdate.data.length}`);
    const a1 = aliceAfterUpdate.data[0]!;
    assert(a1.id === "task:ts_a1", `unexpected task id: ${a1.id}`);
    assert(a1.owner === "account:alice", `unexpected task owner: ${a1.owner}`);
    assert(a1.title === "Bridge End-to-End Task", `unexpected title: ${a1.title}`);
    assert(a1.notes === null, `expected notes cleared to null, got ${String(a1.notes)}`);
    assert(a1.done === true && a1.priority === 5, "expected done=true, priority=5");
    assert(a1.created_by === "app", `expected readonly default created_by='app', got ${a1.created_by}`);
    assert(
      a1.summary === "Bridge End-to-End Task:done",
      `expected SurrealDB COMPUTED summary 'Bridge End-to-End Task:done', got '${a1.summary}'`,
    );
    aliceTasks.publishSuccess(aliceAfterUpdate.data, aliceAfterUpdate.stale);

    // 5. Two-principal isolation against live SurrealDB 4.1.5 + Blood bridge
    const bobPayload: BridgeDispatchPayload = {
      title: "Bob Isolated Task",
      notes: "Private to Bob",
      done: false,
      priority: 1,
    };
    const opCreateBob = await outbox.enqueue({
      op_id: "ts_op_bob_create_1",
      principal_id: "account:bob",
      table: "task",
      record_id_pb: encodeProtoRecordIdBase64("task", "ts_b1"),
      kind: "create",
      payload_pb: encodeTaskPayloadPb(bobPayload),
    });
    const drainedBob = await outbox.drain("account:bob");
    assert(drainedBob.length === 1, "drain should yield Bob create");
    const bobCreateRes = await dispatchOp(baseUrl, drainedBob[0]!, "task:ts_b1", bobPayload, false);
    assert(bobCreateRes.status === 200 && bobCreateRes.body.ok, `Bob create failed with HTTP ${bobCreateRes.status}`);
    await outbox.onDispatchResult(opCreateBob.op_id, {
      ok: true,
      value: { revision: bobCreateRes.body.revision },
    });

    const bobSnap = await fetchSnapshot(baseUrl, "account:bob", "task");
    const aliceSnapCheck = await fetchSnapshot(baseUrl, "account:alice", "task");
    assert(bobSnap.status === "success" && bobSnap.data.length === 1, "Bob must see exactly 1 task");
    assert(bobSnap.data[0]?.id === "task:ts_b1" && bobSnap.data[0]?.owner === "account:bob", "Bob must see only Bob's row");
    assert(
      aliceSnapCheck.status === "success" &&
        aliceSnapCheck.data.every((row) => row.owner === "account:alice") &&
        !aliceSnapCheck.data.some((row) => row.id === "task:ts_b1"),
      "Alice must NEVER see Bob's rows",
    );
    bobTasks.publishSuccess(bobSnap.data, bobSnap.stale);

    // Cross-principal write refusal on bridge: Bob cannot update Alice's task or forge owner
    const spoofUpdateRes = await fetch(`${baseUrl}/api/outbox/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      body: JSON.stringify({
        op_id: "ts_op_bob_spoof_update",
        principal_id: "account:bob",
        table: "task",
        record_id: "task:ts_a1",
        kind: "update",
        payload: { title: "Hijacked" },
        clear_fields: [],
      }),
    });
    assert(spoofUpdateRes.status === 404, `expected 404 on cross-principal update, got ${spoofUpdateRes.status}`);
    assertRedactedDbError(await spoofUpdateRes.json(), { kind: "NotFound", write_state: "None" }, "spoofUpdate");

    const spoofOwnerRes = await fetch(`${baseUrl}/api/outbox/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      body: JSON.stringify({
        op_id: "ts_op_bob_spoof_owner",
        principal_id: "account:bob",
        table: "task",
        record_id: "task:ts_b_spoof",
        kind: "create",
        payload: { owner: "account:alice", title: "Forged Owner" },
        clear_fields: [],
      }),
    });
    assert(spoofOwnerRes.status === 403, `expected 403 on forged owner, got ${spoofOwnerRes.status}`);
    assertRedactedDbError(await spoofOwnerRes.json(), { kind: "Denied", write_state: "None" }, "spoofOwner");

    // Non-empty clear_fields on non-update op refused with 400 InvalidInput
    const badClearRes = await fetch(`${baseUrl}/api/outbox/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      body: JSON.stringify({
        op_id: "ts_op_alice_bad_clear",
        principal_id: "account:alice",
        table: "task",
        record_id: "task:ts_bad_clear",
        kind: "create",
        payload: { title: "Bad Clear" },
        clear_fields: ["notes"],
      }),
    });
    assert(badClearRes.status === 400, `expected 400 on clear_fields with create, got ${badClearRes.status}`);
    assertRedactedDbError(await badClearRes.json(), { kind: "InvalidInput", write_state: "None" }, "badClear");

    // Idempotent duplicate op_id replay returns the original revision; cross-principal op_id reuse is refused (403)
    const idempRes = await fetch(`${baseUrl}/api/outbox/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      body: JSON.stringify({
        op_id: opCreateAlice.op_id,
        principal_id: "account:alice",
        table: "task",
        record_id: "task:ts_a1",
        kind: "create",
        payload: createPayload,
        clear_fields: [],
      }),
    });
    assert(idempRes.status === 200, `expected 200 on idempotent op_id replay, got ${idempRes.status}`);
    const idempBody = (await idempRes.json()) as DispatchWireBody;
    assert(
      idempBody.ok && idempBody.revision === createRes.body.revision,
      "idempotent replay must return the original committed revision",
    );

    const crossOpIdRes = await fetch(`${baseUrl}/api/outbox/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      body: JSON.stringify({
        op_id: opCreateAlice.op_id,
        principal_id: "account:bob",
        table: "task",
        record_id: "task:ts_b_reuse",
        kind: "create",
        payload: { title: "Bob reusing Alice op_id" },
        clear_fields: [],
      }),
    });
    assert(crossOpIdRes.status === 403, `expected 403 when Bob replays Alice's op_id, got ${crossOpIdRes.status}`);
    assertRedactedDbError(
      await crossOpIdRes.json(),
      { kind: "Denied", phase: "Validate", write_state: "None" },
      "crossPrincipalCommittedOpId",
    );

    // Delete round-trip for Bob via OutboxManager + cross-principal delete refusal (404)
    const bobTempPayload: BridgeDispatchPayload = {
      title: "Bob Disposable Task",
      done: false,
      priority: 1,
    };
    const opBobTemp = await outbox.enqueue({
      op_id: "ts_op_bob_temp_create",
      principal_id: "account:bob",
      table: "task",
      record_id_pb: encodeProtoRecordIdBase64("task", "ts_b_tmp"),
      kind: "create",
      payload_pb: encodeTaskPayloadPb(bobTempPayload),
    });
    const drainedBobTemp = await outbox.drain("account:bob");
    assert(drainedBobTemp.length === 1, "drain should yield Bob temp create");
    const bobTempRes = await dispatchOp(baseUrl, drainedBobTemp[0]!, "task:ts_b_tmp", bobTempPayload, false);
    assert(bobTempRes.status === 200 && bobTempRes.body.ok, "Bob temp create must succeed");
    await outbox.onDispatchResult(opBobTemp.op_id, { ok: true, value: { revision: bobTempRes.body.revision } });

    const opBobDel = await outbox.enqueue({
      op_id: "ts_op_bob_temp_delete",
      principal_id: "account:bob",
      table: "task",
      record_id_pb: encodeProtoRecordIdBase64("task", "ts_b_tmp"),
      kind: "delete",
      payload_pb: "",
    });
    const drainedBobDel = await outbox.drain("account:bob");
    assert(drainedBobDel.length === 1, "drain should yield Bob temp delete");
    const bobDelRes = await dispatchOp(baseUrl, drainedBobDel[0]!, "task:ts_b_tmp", null, false);
    assert(bobDelRes.status === 200 && bobDelRes.body.ok, `Bob delete failed with HTTP ${bobDelRes.status}`);
    await outbox.onDispatchResult(opBobDel.op_id, { ok: true, value: { revision: bobDelRes.body.revision } });

    const bobAfterDel = await fetchSnapshot(baseUrl, "account:bob", "task");
    assert(
      bobAfterDel.status === "success" &&
        bobAfterDel.data.length === 1 &&
        bobAfterDel.data[0]?.id === "task:ts_b1",
      "Bob's deleted task must be gone from live snapshot",
    );

    const spoofDeleteRes = await fetch(`${baseUrl}/api/outbox/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      body: JSON.stringify({
        op_id: "ts_op_bob_spoof_delete",
        principal_id: "account:bob",
        table: "task",
        record_id: "task:ts_a1",
        kind: "delete",
        payload: null,
        clear_fields: [],
      }),
    });
    assert(spoofDeleteRes.status === 404, `expected 404 on cross-principal delete, got ${spoofDeleteRes.status}`);
    assertRedactedDbError(await spoofDeleteRes.json(), { kind: "NotFound", write_state: "None" }, "spoofDelete");

    // Request body cap (> 256 KiB) refused with 413 Content Too Large
    const oversizedBody = JSON.stringify({
      op_id: "ts_op_oversized",
      principal_id: "account:alice",
      table: "task",
      record_id: "task:ts_big",
      kind: "create",
      payload: { title: "Big", notes: "x".repeat(270_000) },
      clear_fields: [],
    });
    const oversizedRes = await fetch(`${baseUrl}/api/outbox/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      body: oversizedBody,
    });
    assert(oversizedRes.status === 413, `expected 413 on > 256 KiB body, got ${oversizedRes.status}`);
    await oversizedRes.text();

    // 6. UnknownCommit dispatch -> suspended into needs_reconciliation with 0 blind retries -> observer reconciliation
    const unkPayload: BridgeDispatchPayload = {
      title: "Ambiguous Commit Task",
      notes: "Receipt dropped after commit",
      done: false,
      priority: 4,
    };
    const opUnk = await outbox.enqueue({
      op_id: "ts_op_alice_unknown_1",
      principal_id: "account:alice",
      table: "task",
      record_id_pb: encodeProtoRecordIdBase64("task", "ts_unk1"),
      kind: "create",
      payload_pb: encodeTaskPayloadPb(unkPayload),
    });
    const drainedUnk = await outbox.drain("account:alice");
    assert(drainedUnk.length === 1 && drainedUnk[0]?.op_id === opUnk.op_id, "drain should yield UnknownCommit test op");

    const unkRes = await dispatchOp(baseUrl, drainedUnk[0]!, "task:ts_unk1", unkPayload, true);
    assert(unkRes.status === 503 && !unkRes.body.ok, `expected 503 UnknownCommit, got HTTP ${unkRes.status}`);
    assert(unkRes.body.error.kind === "UnknownCommit", `expected error.kind=UnknownCommit, got ${unkRes.body.error.kind}`);
    assert(unkRes.body.error.phase === "Commit", `expected error.phase=Commit, got ${unkRes.body.error.phase}`);
    assert(unkRes.body.error.write_state === "Unknown", `expected write_state=Unknown, got ${unkRes.body.error.write_state}`);
    assert(unkRes.body.error.statement_index === null, "expected statement_index=null");

    const unkOutcome = await outbox.onDispatchResult(opUnk.op_id, {
      ok: false,
      error: unkRes.body.error,
    });
    assert(
      unkOutcome.status === "suspended_for_reconciliation",
      `expected suspended_for_reconciliation, got ${unkOutcome.status}`,
    );
    assert(
      outbox.needsReconciliation("account:alice").length === 1,
      "expected 1 op in needs_reconciliation",
    );

    // Prove ZERO blind retries while suspended
    const blindRetryBatch = await outbox.drain("account:alice");
    assert(blindRetryBatch.length === 0, `expected 0 blind retries, got ${blindRetryBatch.length}`);

    let verifyBlocked = false;
    try {
      outbox.verifyDispatchable("account:alice", opUnk.op_id);
    } catch (err) {
      if (err instanceof StoreError && err.kind === "UnknownCommitSuspended") {
        verifyBlocked = true;
      }
    }
    assert(verifyBlocked, "verifyDispatchable must throw UnknownCommitSuspended");

    // Server-side bridge MUST also reject direct replays of the suspended op_id:
    // Alice -> 409 Conflict with write_state="Unknown"; Bob -> 403 Denied.
    const aliceSuspendedReplayRes = await fetch(`${baseUrl}/api/outbox/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      body: JSON.stringify({
        op_id: opUnk.op_id,
        principal_id: "account:alice",
        table: "task",
        record_id: "task:ts_unk1",
        kind: "create",
        payload: unkPayload,
        clear_fields: [],
      }),
    });
    assert(
      aliceSuspendedReplayRes.status === 409,
      `expected 409 when Alice replays suspended op_id, got ${aliceSuspendedReplayRes.status}`,
    );
    assertRedactedDbError(
      await aliceSuspendedReplayRes.json(),
      { kind: "Conflict", phase: "Validate", write_state: "Unknown" },
      "aliceSuspendedReplay",
    );

    const bobSuspendedReplayRes = await fetch(`${baseUrl}/api/outbox/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      body: JSON.stringify({
        op_id: opUnk.op_id,
        principal_id: "account:bob",
        table: "task",
        record_id: "task:ts_unk1",
        kind: "create",
        payload: unkPayload,
        clear_fields: [],
      }),
    });
    assert(
      bobSuspendedReplayRes.status === 403,
      `expected 403 when Bob replays Alice's suspended op_id, got ${bobSuspendedReplayRes.status}`,
    );
    assertRedactedDbError(
      await bobSuspendedReplayRes.json(),
      { kind: "Denied", phase: "Validate", write_state: "None" },
      "bobSuspendedReplay",
    );

    // Independent observer query verifies commit landed on SurrealDB 4.1.5, then resolves reconciliation
    const observedSnap = await fetchSnapshot(baseUrl, "account:alice", "task");
    assert(observedSnap.status === "success", "observer snapshot must succeed");
    const observedTask = observedSnap.data.find((row) => row.id === "task:ts_unk1");
    assert(observedTask !== undefined, "observer must find committed task:ts_unk1 in SurrealDB");
    assert(
      observedTask.summary === "Ambiguous Commit Task:open",
      `unexpected observed summary: ${observedTask.summary}`,
    );
    aliceTasks.publishSuccess(observedSnap.data, observedSnap.stale);
    assert(aliceSnapLog.length >= 4, `expected >= 4 reactive Alice snapshot emissions, got ${aliceSnapLog.length}`);
    assert(bobSnapLog.length >= 3, `expected >= 3 reactive Bob snapshot emissions, got ${bobSnapLog.length}`);

    const reconciled = await outbox.reconcileResolved(opUnk.op_id, true);
    assert(reconciled === true, "reconcileResolved must return true");
    assert(outbox.needsReconciliation().length === 0, "needsReconciliation must be empty after resolution");
    assert(outbox.reconciledCommittedCount === 1, "reconciledCommittedCount must be 1");

    // 7. Reopen IndexedDB outbox storage to verify clean persisted state after reconciliation
    idbStorage.close();
    const reopenedStorage = createIndexedDbOutboxStorage({
      indexedDB: idbFactory,
      dbName: "claret-todo-bridge-demo",
    });
    const reloadedOutbox = new OutboxManager({ persistence: reopenedStorage });
    const reloadedEntries = await reloadedOutbox.load();
    reopenedStorage.close();
    assert(reloadedEntries.length === 0, `expected 0 persisted entries after reconciliation, got ${reloadedEntries.length}`);

    // Print concise redacted JSON pass report
    console.log(
      JSON.stringify({
        ok: true,
        db: health.db,
        alice_tasks: observedSnap.data.length,
        bob_tasks: bobSnap.data.length,
        alice_reactive_emissions: aliceSnapLog.length,
        bob_reactive_emissions: bobSnapLog.length,
        principal_isolation_verified: true,
        unknown_commit_blind_retries: blindRetryBatch.length,
        reconciled_committed: outbox.reconciledCommittedCount,
      }),
    );
  } finally {
    for (const unsub of unsubscribers) {
      unsub();
    }
    registry.disposeAll();
    await shutdownBridge(baseUrl);
    idbStorage.close();
  }
}

await main();
