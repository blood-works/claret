# Milestone 5 External Host Adapter Contracts (`C22–C26`, `M09`, `K41–K42`, `K45`)

This document defines Claret's canonical wire, state-machine, and CLI integration contracts for host-specific adapters that live **outside** the native Blood `0.0.28` workspace (`workspace.blood`).

> [!IMPORTANT]
> **Workspace boundary & verified status:** `workspace.blood` contains **zero** Node, Bun, TypeScript, React, Solid, Vue, Svelte, Vite, browser, or Rust dependencies. All pure-Blood core primitives (`lib/live.blood`, `lib/store.blood`, `lib/families.blood`, `lib/statements.blood`, `cli/watch.blood`, `cli/mcp_server.blood`) are implemented and verified natively against Blood `0.0.28` and SurrealDB `4.1.5` (`ok: 0 lint findings`, `492/492` workspace tests). All non-Blood JS/TS and Rust proc-macro host adapters below are **implemented and independently verified** strictly outside `workspace.blood` under [`adapters/ts/`](../adapters/ts/README.md) (`54/54` tests, `426` assertions, `0` `tsc` errors) and [`adapters/rust/`](../adapters/rust/README.md) (`12/12` tests + `22` compile-fail checks, `0` warnings, zero external crates). Only the embedded in-process Rust SurrealDB `4.0.0` `mem://` engine (`K31`/`K41`) remains explicitly **OPEN** as a non-goal.

## 1. Status Matrix

| Parity ID | Host surface | Pure-Blood core shipped in Claret | External host adapter (outside `workspace.blood`) |
| --- | --- | --- | --- |
| `C22` (browser) | Browser `indexedDbStorage` | `Outbox`, `OutboxStorageMem`, `OutboxStorageFile`, versioned JSON v1 envelope (`lib/store.blood`) | **Verified** — [`adapters/ts/src/indexeddb.ts`](../adapters/ts/src/indexeddb.ts) (`createIndexedDbOutboxStorage`, `indexeddb.test.ts`) |
| `C23` | React (`useQuery`, `usePending`, `StoreProvider`, `useStore`) | `StoreKey`, `StoreRegistry`, `QueryStore<T>`, `StoreSnapshot<T>`, `TableWriter`, `Outbox` | **Verified** — [`adapters/ts/src/react.ts`](../adapters/ts/src/react.ts) (`react.test.ts`) |
| `C24` | Solid (`createQuery`, `createPending`, `StoreProvider`, `useStore`) | Same native snapshot & outbox contract (`lib/store.blood`) | **Verified** — [`adapters/ts/src/solid.ts`](../adapters/ts/src/solid.ts) (`solid.test.ts`) |
| `C25` | Vue (`useQuery`, `usePending`, `provideStore`, `useStore`, `storeKey`) | Same native snapshot & outbox contract (`lib/store.blood`) | **Verified** — [`adapters/ts/src/vue.ts`](../adapters/ts/src/vue.ts) (`vue.test.ts`) |
| `C26` | Svelte (`queryStore`, `pendingStore`) | Same native snapshot & outbox contract (`lib/store.blood`) | **Verified** — [`adapters/ts/src/svelte.ts`](../adapters/ts/src/svelte.ts) (`svelte.test.ts`) |
| `M09` (`.ts` host) | TypeScript Surqlize schema module host | Native `claret surqlize init`/`validate` for `.surql`/TOML/JSON (`lib/scaffold.blood`, `cli/main.blood`) | **Verified** — [`adapters/ts/src/ts-schema-host.ts`](../adapters/ts/src/ts-schema-host.ts) (`loadTsSchemaModule`, `exportSchemaDdl`, `runClaretSurqlizeWithTsSchema`, `ts-schema-host.test.ts`) |
| `K41` | Embedded schema/seed & embedded engine | `normalize_embedded_tracking_key(raw_path, folder)` (`lib/families.blood`), disk `sync`/`seed` (`lib/migrate.blood`, `cli/main.blood`) | **Proc-macros Verified** — [`adapters/rust/`](../adapters/rust/README.md) (`claret-embed-core` + `claret-macros`: `embed_schema!`, `embed_seed!`); embedded Rust SurrealDB `4.0.0` `mem://` engine remains **OPEN** |
| `K42` | Vite dev/build plugin (`vite-plugin-surrealkit`) | Native `claret sync --watch` with `WatchLoopOptions.ignored_dirs`, `watch_path_is_ignored`, `>= 250 ms` debounce, `SIGINT`/`SIGTERM` teardown (`cli/watch.blood`, `cli/main.blood`) | **Verified** — [`adapters/ts/src/vite-plugin.ts`](../adapters/ts/src/vite-plugin.ts) (`claretVitePlugin`, `vite-plugin.test.ts`) |
| `K45` | TypeScript/Bun/Node `.surql` content mapper & loaders | Native `claret statements check\|pin`, `analyze_authored_statement`, `render_pinned_statements`, `verify_pinned_statements` (`lib/statements.blood`, `cli/main.blood`) | **Verified** — [`adapters/ts/src/surql-loader.ts`](../adapters/ts/src/surql-loader.ts) (`renderSurqlModule`, `validateConfigurationDrift`, `surqlBunPlugin`, `createNodeSurqlLoader`, `surql-loader.test.ts`) |

---

## 2. Reactive Host Adapters (`C23–C26`) & Browser `indexedDbStorage` (`C22`)

All four UI framework adapters (`C23–C26`) consume **one** canonical snapshot and pending-write contract exported by `lib/store.blood`. Adapters MUST NOT invent framework-specific conflict resolution, MUST NOT share caches across distinct `principal_id`s, and MUST emit change notifications only when snapshot identity/revision changes.

### 2.1 Canonical Snapshot Wire Format (`StoreSnapshot<T>` & `SkippedSnapshot`)

External JS/TS hosts bridging to Claret (via IPC, local RPC, or FFI/WASM host bridge) exchange the following tagged JSON shapes:

```json
{ "status": "loading" }
```

```json
{
  "status": "success",
  "data": [ /* T[] */ ],
  "stale": false,
  "revision": 3
}
```

```json
{
  "status": "error",
  "error": {
    "kind": "Unavailable",
    "phase": "Query",
    "write_state": "None",
    "statement_index": null
  },
  "previous": [ /* optional retained T[] */ ],
  "stale": true,
  "revision": 4
}
```

```json
{ "status": "skipped" }
```

**State-transition laws (shared across `C23–C26`):**

1. **Principal isolation:** Every query store is keyed by `StoreKey { principal_id, mode, sql, bindings_digest }` (SHA-256 over canonical Protobuf-encoded sorted bindings). Switching principals MUST create or select a distinct `StoreRegistry` partition; `StoreRegistry.get_snapshot_for_principal` fails with `StoreErrorKind.PrincipalMismatch` on cross-principal access.
2. **Referential stability & deduplication:** `QueryStore<T>` increments `revision` and `notify_count` strictly when `(data, stale)` or `(error, stale)` changes. Identical refreshes do not trigger subscriber re-renders.
3. **Stale-on-error & gap signaling:** Live stream overflow (`LiveEvent.Stale`), disconnect (`LiveCloseReason`), or `Killed` transitions an existing `.Success` snapshot to `stale: true` while retaining `data`; failed refreshes emit `.Error { previous: Some(data), stale: true }` rather than blanking rendered rows.
4. **Idle unsubscribe & disposal race safety:** Dropping the last subscriber sets `should_idle_unsubscribe() == true` so the host can detach the live subscription after its idle window; calling `dispose()` while registration is in flight forces `complete_registration()` to return `false` and immediately cancel/kill the late server subscription.
5. **Skipped input:** Passing `null` or `undefined` as the query handle yields `{ "status": "skipped" }` without opening a live subscription.

### 2.2 Per-Framework Adapter Contracts (Implemented in `adapters/ts/`)

- **`C23` React (`useQuery`, `usePending`, `StoreProvider`, `useStore`):**
  - `useQuery(query | null | undefined)` binds via `useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)`. Server/hydration snapshot is `{ status: "loading" }` for a non-null query and `{ status: "skipped" }` for `null`/`undefined`.
  - `usePending(store | null | undefined)` subscribes to the ordered `PendingWrite[]` outbox snapshot (default frozen `[]` on SSR or null store).
  - `StoreProvider` supplies a principal-scoped store via React Context; `useStore()` MUST throw a clear error when called outside `<StoreProvider>`.
  - Unmounting the final component calling `useQuery` invokes the returned unsubscribe function immediately so the core store schedules idle live-query teardown.

- **`C24` Solid (`createQuery`, `createPending`, `StoreProvider`, `useStore`):**
  - Accepts either a direct handle or a reactive `Accessor<QueryStore<T> | null | undefined>`.
  - Inside `createEffect`, switches reactive query sources cleanly by registering the previous unsubscribe callback with `onCleanup` before attaching the new source.
  - Passing `null`/`undefined` transitions the signal to `{ status: "skipped" }` and disposes the prior observer.
  - **SSR guarantee:** Solid does not execute `createEffect` on the server, so server rendering returns `{ status: "loading" }` / `[]` and opens **zero** live subscriptions.
  - `useStore()` throws clearly outside `<StoreProvider>`.

- **`C25` Vue (`useQuery`, `usePending`, `provideStore`, `useStore`, `storeKey`):**
  - Accepts `MaybeRefOrGetter<QueryStore<T> | null | undefined>` and returns `Readonly<ShallowRef<StoreSnapshot<T> | SkippedSnapshot>>`.
  - Uses `provide(storeKey, store)` / `inject(storeKey)` with a unique `InjectionKey`; `useStore()` throws clearly when no ancestor called `provideStore`.
  - Watches `[source, active]` with `onCleanup` to detach old observers on source switch or effect-scope disposal.
  - **SSR guarantee:** Inside a component instance (`getCurrentInstance() !== null`), subscription activation is gated on `onMounted`, leaving zero live subscriptions during server-side rendering.

- **`C26` Svelte (`queryStore`, `pendingStore`):**
  - Returns a Svelte `Readable<StoreSnapshot<T> | SkippedSnapshot>` (`pendingStore`: `Readable<readonly PendingWrite[]>`).
  - `subscribe(run)` synchronously calls `run(currentSnapshot)` immediately upon subscription (or `run({ status: "skipped" })` / `run([])` for null/undefined input) and returns an unsubscribe function that detaches on last unsubscribe.

### 2.3 Browser `indexedDbStorage` & Outbox JSON Wire Contract (`C22`, Implemented in `adapters/ts/src/indexeddb.ts`)

Browser hosts implementing `indexedDbStorage` MUST persist the exact versioned JSON envelope produced by `lib/store.blood` (`STORE_OUTBOX_SCHEMA_VERSION = 1`):

```json
{
  "version": 1,
  "entries": [
    {
      "op_id": "op_001",
      "principal_id": "record:account:alice",
      "table": "note",
      "record_id_pb": "<standard-base64 protobuf surrealdb.protocol.v1.Value(RecordId)>",
      "kind": "create | update | delete",
      "payload_pb": "<standard-base64 protobuf surrealdb.protocol.v1.Value>",
      "clear_fields": ["optional_tag"],
      "status": "queued | in_flight | needs_reconciliation | failed",
      "in_flight": false,
      "created_at_ms": 1735590000000
    }
  ]
}
```

**Mandatory `C22` reliability laws for `indexedDbStorage`:**

1. **Lossless fidelity:** Record IDs and write payloads are stored as base64-encoded SurrealDB Protobuf `Value` messages (`record_id_pb`, `payload_pb`) so `Decimal`, `Datetime`, `Duration`, `Uuid`, `Bytes`, `Geometry`, `None`, and `Null` survive browser restarts without JSON precision loss.
2. **Persist-before-optimistic-display:** `enqueue` MUST commit the IndexedDB transaction BEFORE adding the write to in-memory `TableWriter` overlays; if IndexedDB raises `QuotaExceededError` or aborts, reject with `StoreErrorKind.StorageFailed` and show zero optimistic change.
3. **Principal-scoped replay:** Reloaded entries remain dormant until the matching `principal_id` authenticates; draining for another principal yields `[]`.
4. **Safe coalescing:** Only adjacent unsent (`status == "queued" && !in_flight`) `update` entries for the same `(principal_id, table, record_id)` may merge; never merge across `create`, `delete`, `in_flight`, or `needs_reconciliation`.
5. **Restart & `UnknownCommit` safety (stricter than Surqlize):**
   - Any entry reloaded from IndexedDB with `in_flight == true || status == "in_flight"` MUST be upgraded to `status = "needs_reconciliation", in_flight = false` on load.
   - Any dispatch returning `DbError { kind: .UnknownCommit }` or `write_state != .None` MUST transition to `status = "needs_reconciliation"` and MUST NOT be blindly replayed by `drain`; only explicit independent-observer reconciliation (`reconcile_resolved(op_id, committed)`) clears it.

---

## 3. Embedded Schema/Seed Tracking Keys & Embedded Engine (`K41`)

### 3.1 Pure-Blood Tracking-Key Parity Contract (Shipped)

Claret ships `claret.normalize_embedded_tracking_key(raw_path: str, folder: str = "database") -> str fails { ProjectError }` in `lib/families.blood`, matching SurrealKit's `surrealkit-macros` (`tracking_prefix` / `collect_surql`) folder-relative tracking keys so embedded builds and CLI `sync`/`seed` runs track identical seed/schema keys and never re-execute seeds on alternation:

| Input `raw_path` | `folder` | Normalized tracking key |
| --- | --- | --- |
| `./database/schema/a.surql` | `database` | `schema/a.surql` |
| `database/seed/01_init.surql` | `database` | `seed/01_init.surql` |
| `./database/modules/billing/schema/a.surql` | `database` | `modules/billing/schema/a.surql` |
| `./database/modules/billing/seed/01_init.surql` | `database` | `modules/billing/seed/01_init.surql` |
| `schema/a.surql` | `database` | `schema/a.surql` |
| `../escape.surql`, `/abs/a.surql`, `a\b.surql`, `database/`, `""` | any | **Refused** (`ProjectErrorKind.InvalidPath`) |

### 3.2 External Rust Boundary (`adapters/rust/` Verified; Embedded `4.0.0` Engine OPEN)

- **Rust proc-macros (`embed_schema!`, `embed_seed!`) — Verified in [`adapters/rust/`](../adapters/rust/README.md):** Implemented as a zero-dependency pure-`std` + `proc_macro` Cargo workspace (`claret-embed-core` + `claret-macros`, `#![forbid(unsafe_code)]`) strictly outside `workspace.blood` (`12/12` tests + `22` compile-fail checks in offline `rust:1.100-slim-bookworm`).
- **Embedded SurrealDB `4.0.0` engine (`mem://` / `kv-mem`) — OPEN:** SurrealKit's pinned `Cargo.lock` embeds Rust SurrealDB `4.0.0`. Claret targets remote/loopback **SurrealDB `4.1.5`** over native Blood gRPC (`surrealdb-protocol` `v0.15.0`) and static pure-Blood DDL compilation (`compile_schema_doc_v2_static`, verified live to match `4.1.5` `INFO` `semanticDigest`). Embedded in-process database execution remains an explicit non-goal / open external boundary until a native embeddable engine exists.

---

## 4. Vite Plugin & Native Watch Output-Loop Prevention (`K42`)

### 4.1 Native Blood Watch Contract (Shipped)

`cli/watch.blood` (`run_sync_watch_loop_with`, `WatchLoopOptions`, `watch_path_is_ignored`) and `cli/main.blood` (`collect_watch_ignored_dirs`) implement native filesystem watching over first-party `pkg/watch`:

- Enforces minimum debounce `>= 250 ms` (`WATCH_MIN_DEBOUNCE_MS = 250`).
- Automatically computes `ignored_dirs` from configured `[typegen]` outputs (`json_out`, `ts_out`, external emitter `out` directories) plus `.surrealkit-emit.json`, canonicalizing OS symlink aliases (e.g. macOS `/var` vs `/private/var`) and enforcing strict path-segment boundaries (`/proj/generated` ignores `/proj/generated/types.ts` but NOT `/proj/generated_extra/schema.surql`).
- Suppresses write-triggered feedback loops when events fall solely inside `ignored_dirs`, rescans on kernel `Overflow`, and exits cleanly on `SIGINT`/`SIGTERM` with `defer` cleanup of linear `watch.Watch` and `SignalWatcher` handles.

### 4.2 External Vite Plugin Contract (`adapters/ts/src/vite-plugin.ts`, Verified)

A Node/Vite host plugin wrapping the compiled `claret` binary MUST enforce:

1. **Strict mode separation:**
   - `mode: "sync"` (default) invokes `claret sync` with optional `schemas`, `targets`, `all`, `syncArgs`, and `reloadOnSync`. Rejects `generateArgs`, `generatedDirs`, and `reloadOnGenerate`.
   - `mode: "generate"` invokes `claret compile` / `claret typegen` with optional `schemas`, `generateArgs`, `generatedDirs`, and `reloadOnGenerate`. **MUST throw at config resolution if any database flag (`targets`, `all`, `syncArgs`, `reloadOnSync`) is set.**
2. **Serialized execution & debounce:** Coalesce matching `schemaGlobs` edits (default `database/schema/**/*.surql`, `database/modules/*/schema/**/*.surql`), run at most one `claret` child process at a time, and coalesce queued triggers into a single follow-up run.
3. **`generatedDirs` reload suppression:** In `handleHotUpdate` / dev watcher hooks, suppress per-file Vite HMR events inside `generatedDirs` while generation runs, then emit a single `full-reload` event only if generated outputs actually changed on disk.
4. **Opt-in build & process-tree teardown:** Default `include: ["serve"]` (build execution is opt-in via `include: ["serve", "build"]` with `failBuildOnError: true`); on Vite server close or `SIGINT`/`SIGTERM`, terminate the child process group cleanly (with bounded grace timeout before force kill).

---

## 5. TypeScript / Bun / Node `.surql` Content Mapper & Loaders (`K45`)

### 5.1 Native Blood Statements Contract (Shipped)

Claret ships pure-Blood authored `.surql` analysis and statement pinning in `lib/statements.blood` and `cli/main.blood`:

- `claret statements check --schema <SCHEMA> --dir <QUERIES_DIR>` analyzes authored `.surql` files against the schema, verifies parameter bindings, field paths, and inferred projections, and emits `file:line:col` diagnostics (`StatementDiagnostic`).
- `claret statements pin` renders and verifies byte-exact pinned statement modules (`render_pinned_statements`, `verify_pinned_statements`) and fails on configuration or query drift.
- `claret typegen --from <SCHEMA_DOC_V2> --format ts` emits deterministic TypeScript model declarations matching the same Schema Document v2 IR.

### 5.2 External TS / Bun / Node Loader Boundary (`adapters/ts/src/surql-loader.ts`, Verified)

Integrating `.surql` direct imports into TypeScript 7.1 (`contentMappers`), Bun (`surqlBunPlugin`), Node (`module.register` / `--import` loader), or Vite (`surql: true`) remains an external JS/TS host package boundary with the following contract:

1. **Mapper/generator agreement:** Importing `foo.surql` through a runtime loader (Bun/Node/Vite) and compiling the module generated by the TypeScript content mapper / `claret statements` MUST produce identical exported statement names, bound parameter signatures, and decoded row types.
2. **Location-preserving diagnostics:** Parse, binding, and schema errors MUST preserve source `file:line:col` spans relative to the authored `.surql` file.
3. **Configuration drift failure:** Loaders MUST validate `tsconfig.json` mapper options against `surrealkit.toml` / Schema Document v2 paths (`configurationDrift`) and fail closed rather than silently compiling stale or mismatched statements.
4. **Zero JS/TS runtime in Blood:** No TypeScript compiler, Bun plugin API, or Node ESM loader hook is embedded in `lib/` or `cli/`.
