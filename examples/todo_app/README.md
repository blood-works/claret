# Claret Full-Stack Example App & Loopback TS Host Bridge (`examples/todo_app`)

A local loopback development example demonstrating end-to-end Blood `0.0.28` + SurrealDB `4.1.5` usage with Claret (strictly for disposable loopback databases and fictional data; Blood `0.0.28` crypto and TLS are pre-alpha and unaudited):

1. **Native Blood `0.0.28` full-stack consumer (`app.blood --demo`)** using freshly generated typed models (`claret typegen examples/todo_app/schema.surql blood --namespace todo_models`) and the public `claret` library (`lib/`):
   - Idempotent schema rollout via `claret.migrate_setup` and `claret.migrate_sync` (verifying repeat sync is a `0`-DDL no-op).
   - Reset-verified connection pooling via `claret.SessionPool` (`PoolMode.ResetOnRelease`, `defer SessionPool.close`).
   - Transactional CRUD (`Session.transaction`) with generated `AccountCreate`, `TaskCreate`, `TaskPatch`, `TypedSelect`, `TypedWrite`, server `DEFAULT`, `READONLY`, `COMPUTED` (`summary`), and `DEFINE FUNCTION fn::open_task_count` via both generated typed `Expr` helpers and `Session.run_function_typed`.
   - Live gRPC table subscriptions via `claret.LiveSubscription` (`LiveQuery.table("task")`), observing real `Created` and `Updated` events and tearing down cleanly via `defer LiveSubscription.kill`.
   - Principal-scoped `claret.StoreRegistry` / `claret.QueryStore` isolation and `claret.Outbox` `UnknownCommit` -> `NeedsReconciliation` safety.
2. **Loopback HTTP/1.1 JSON host bridge (`app.blood --bridge <port>`) + `@claret/adapters` TypeScript client (`bridge_demo.ts`)**:
   - Binds strictly to `127.0.0.1` via native Blood `std.sys.Net` + `pkg/http` (`http.serve_on_signals`), caps request bodies at `256 KiB`, enforces `SURREALDB_NAME` prefix `dev_claret_smoke_`, reads `SURREALDB_PASSWORD` exclusively from environment variables, and uses bound `Statement.vars` only (zero SQL interpolation).
   - Connects real `@claret/adapters` (`PrincipalStore`, `StoreRegistry`, `OutboxManager`, Svelte `queryStore` / `pendingStore`, and `createIndexedDbOutboxStorage`) to live SurrealDB `4.1.5` through Claret's native Blood store and outbox.

## Architecture

```text
  bridge_demo.ts (@claret/adapters: core + svelte + indexeddb)
       │  HTTP/1.1 JSON over 127.0.0.1:<port> (<= 256 KiB body cap)
       ▼
  todo_app --bridge <port> (Native Blood 0.0.28 + generated todo_models)
       │  claret.StoreRegistry + claret.Outbox + claret.SessionPool (ResetOnRelease)
       │  Native Blood gRPC (surrealdb.protocol.rpc.v1, cleartext loopback)
       ▼
  Disposable loopback SurrealDB 4.1.5 (--deny-net, memory, dev_claret_smoke_*)
```

## Wire Endpoints & Revision Semantics (`docs/adapters-m5.md`)

| Method & Path | Response / Contract |
| --- | --- |
| `GET /health` | `200 {"ok":true,"db":"dev_claret_smoke_..."}` (bodyless; strictly redacted, zero credentials) |
| `GET /api/snapshot?principal=<id>&table=task` | `200 {"status":"success","data":[...],"stale":false,"revision":<N>}` (scoped by bound `$q0` owner + `StoreRegistry` principal partition) |
| `POST /api/outbox/dispatch` | Accepts `{op_id, principal_id, table, record_id, kind, payload, clear_fields, simulate_unknown_commit?}`; returns `200 {"ok":true,"revision":<N>}` or redacted `{"ok":false,"error":{"kind":...,"phase":...,"write_state":...,"statement_index":null}}` |
| `POST /api/shutdown` | `200 {"ok":true}` (bodyless, `Connection: close`), triggers graceful reactor drain and `defer` teardown of `SessionPool` and listener socket |

**Revision fields:**
- `GET /api/snapshot` reports the per-principal `QueryStore.revision`, which increments only when that principal's visible rows or staleness change (matching `docs/adapters-m5.md` Law 2).
- `POST /api/outbox/dispatch` reports the bridge's monotonic committed-dispatch sequence revision; it is **not** incremented on `503 UnknownCommit` responses.

**Fault-injection opt-in (`simulate_unknown_commit`):**
- By default, requests carrying `"simulate_unknown_commit": true` are refused with `403 Denied` (`write_state: "None"`) before touching the outbox or database.
- Pass `--allow-fault-injection` (or set `CLARET_BRIDGE_ALLOW_FAULT_INJECTION=1`) only in local test harnesses such as `scripts/blood/verify_example_app.blood` to exercise the `503 UnknownCommit` -> `needs_reconciliation` flow.

**HTTP status codes:**
- `200`: Success (or idempotent replay of an already-committed `op_id` by the same principal).
- `400`: Malformed JSON, invalid/unknown fields, invalid `principal`/`table`/`record_id`, or non-empty `clear_fields` on a non-`update` operation (`InvalidInput`).
- `403`: Forged `payload.owner`, cross-principal `op_id` reuse (committed, in-flight, or suspended), or `simulate_unknown_commit: true` when fault injection is not enabled (`Denied`).
- `404`: Unknown route, or `update`/`delete` target not found or not owned by `principal_id` (`NotFound`).
- `409`: Replay of an `op_id` suspended in `needs_reconciliation` or already `in_flight` (`Conflict`, `write_state: "Unknown"`), or SurrealDB unique-index/transaction conflict.
- `413`: Request body exceeds the route cap (`256 KiB` on `/api/outbox/dispatch`; `0` bytes on `GET` routes and `/api/shutdown`).
- `500`: Unexpected internal decode or statement error (`InvalidResponse` / `StatementFailed` / `Failed`).
- `503`: Database unavailable/timeout/cancelled, or simulated/real `UnknownCommit` (`write_state: "Unknown"`).

## Files

- `schema.surql` — Multi-table SurrealDB `4.1.5` schema (`account`, `task` with `READONLY` + `COMPUTED` + unique composite index, and `fn::open_task_count`).
- `app.blood` — Standalone Blood consumer implementing `--demo` and `--bridge <port>` (outside `workspace.blood`).
- `bridge_demo.ts` — Runnable TypeScript end-to-end client exercising `@claret/adapters` against `app.blood --bridge --allow-fault-injection`.

## Verification Commands

Run from the repository root:

```sh
# 100% offline compile, typegen, zero-finding lint, and TS check (no Docker required)
blood run scripts/blood/verify_example_app.blood -- --check

# Full live end-to-end run against disposable loopback SurrealDB 4.1.5
BLOOD_NO_VERDICT_CACHE=1 blood run scripts/blood/verify_example_app.blood
```
