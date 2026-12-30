# Query builders & typed ORM

The library exports immutable Blood builders and a schema-checked ORM in the `claret` namespace. Each builder returns a new value after adding a clause. `build()` compiles a `Statement` with SurrealQL text, lossless `claret.Value` bindings (`vars: Map<str, Value>`), and a conservative `writes` flag for the client. Use `build_named("step_a")` when composing statements with independent binding names.

## Lossless core query builders

Core query parameters and row decoding operate directly on `claret.ToValue` and `claret.FromValue` without JSON round-trips (retaining `param_json<T: std.Json>`, `Statement.bind_json`, `Session.fetch<T: std.Json>`, and `Model.decode_json` for explicit JSON interop).

```blood
@derive(Eq)
pub struct PersonRow {
    name: str,
    score: i64,
}

impl claret.FromValue for PersonRow {
    fn from_value(v: claret.Value) -> PersonRow fails { claret.DecodeError } {
        let r = claret.ObjectReader.from_value(v)?
        r.reject_unknown(["name", "score"])?
        PersonRow {
            name: r.require<str>("name")?,
            score: r.require<i64>("score")?,
        }
    }
}

pub fn list_active(tenant: str) -> claret.Statement fails { claret.QueryError } {
    let name = claret.field<str>("name")?
    let score = claret.field<i64>("score")?
    let scope = claret.field<str>("tenant")?
    claret.select("people")?
        .where(claret.and(scope.eq(tenant), score.gte(0)))
        .project([name.erase(), score.erase()])
        .order_by(score, .Desc)
        .limit(25)
        .build()?
}

pub fn bump(tenant: str, key: str) -> claret.Statement fails { claret.QueryError } {
    let scope = claret.field<str>("tenant")?
    claret.update(claret.record("people", key)?)
        .set([claret.assign("score", .Add, claret.param<i64>(1))?])
        .where(scope.eq(tenant))
        .returning(.After)
        .build()?
}
```

- **Lossless parameters & codecs (`lib/codec.blood`, `lib/query.blood`):** `param<T: ToValue>`, `Expr` comparison/collection/geometry/arithmetic/logical/KNN operators (`exact_eq`, `any_eq`, `all_eq`, `not_one_of`, `contains_not`, `contains_none`, `inside`, `not_inside`, `all_inside`, `any_inside`, `none_inside`, `outside`, `intersects`, `truthy`, `elvis`, `divide`, `modulo`, `is_some`, `is_not_null`, `and_all`, `or_any`, and SurrealDB 4 `fuzzy` compiled via `string::similarity::fuzzy(...) > 0`), `set_field<T: ToValue>`, `Write.{content, merge, patch, replace}`, `insert<T: ToValue>`, and `Model<Row>` bind `claret.Value` directly without JSON serialization. Use `ObjectFilter` / `FilterOp` with `Select.where_object` and `Write.where_object` for structured lossless filter trees (path-validated and recursion-depth-bounded before SQL assembly). Use `PatchOp.{add, replace, remove, change}` for lossless JSON Patch operations, `Nullable<T>` for explicit `T | null` values inside collections/tuples (while `Option<T>` strictly maps SurrealDB `option<T>` = `T | NONE` and rejects `Value.Null`), `ValueObject` / `TableName`, 2..=4-tuples, and phantom-typed `Ref<Table>` (enforcing table match at compile time and decode time).
- **23 typed SurrealQL function namespaces & `K43` signature registry (`lib/functions.blood`):**
  - Strictly typed builders cover all 23 SurrealQL namespaces (`fn_string_*`, `fn_array_*`, `fn_math_*`, `fn_option_*`/`fn_not*`, `fn_time_*`, `fn_duration_*`, `fn_bytes_*`, `fn_encoding_*`, `fn_geo_*`, `fn_search_*`, `fn_vector_*`, `fn_object_*`, `fn_set_*`, `fn_meta_*`, `fn_parse_*`, `fn_type_*`, `fn_value_*`, `fn_rand_*`, `fn_session_*`, `fn_sleep*`, `fn_http_*`, `fn_crypto_*`, `fn_record_*`), enforcing operand types at Blood compile time (e.g. `Expr<ByteBuf>` for `bytes::*`, `Expr<RecordId>` for `record::*` and `meta::*`, `Numeric` for `math::*` and `vector::*`), checking domain bounds pre-dispatch (`rand::*` ranges/choices, non-negative `sleep`, `search::*` match reference `0..=255` and non-empty highlight tags), and marking every `fn_http_*` call `may_write = true`.
  - SurrealDB `4.1.5` notes: `fn_meta_table` emits `meta::tb` (since `4.1.5` rejects `meta::table` with a parse error; `record::table` is also available), and `fn_string_slice` / `fn_array_slice` take an exclusive `end` index matching SurrealDB 4 semantics.
  - `FunctionSignature`, `builtin_function_signatures()`, `lookup_builtin_signature(name)`, and `validate_builtin_call(name, args)` provide strictly redacted pre-dispatch arity, argument type, and domain validation for dynamic built-in invocations (`K43`).
- **Dedicated gRPC `Run` RPC (`lib/client.blood`, `lib/testing.blood`):**
  - `Session.run_function`, `Session.run_function_typed<R: FromValue>`, and `Session.run_schema_fn<R: FromValue>` (plus `QueryExecutor.run_function` and `exec_run_function*` over `LiveSession` or `FakeExecutor`) invoke SurrealDB's `Run` RPC directly for both built-ins (`"string::uppercase"`, `"math::sum"`) and `fn::*` user functions, validating inputs at `Phase.Build` (0 RPCs), preserving `UnknownCommit` (`WriteState.Unknown`) on ambiguous failures when `may_write == true`, and preserving `WriteState.Committed` on post-ack decode failures.
- **Schema-validated loopback HTTP `/api` client (`lib/api.blood`, `lib/schema_dsl.blood`):**
  - Declare endpoints with `schema_api` (`DEFINE API`) and `ApiEndpointSpec` / `ApiMethodSpec` (`HttpMethod.{Get, Post, Put, Patch, Delete, Trace}`), configure `ApiClient` with loopback-only `ApiClientConfig` and `ApiAuth` (secret byte buffers wiped via `ApiClient.wipe` / `ApiAuth.wipe`, omitting `Show`/`std.Json`), and invoke endpoints via `ApiClient.{get, post, put, patch, delete, trace, call_value, call_typed}` (over `http.Client` for zero-socket unit tests) or `*_live` convenience wrappers over `http.ClientFetch`.
  - Invalid paths, unregistered routes/methods, forbidden/malformed headers, and schema-invalid request bodies fail pre-send with zero HTTP requests; non-2xx responses fail `ApiErrorKind.HttpStatus { status }` without parsing as success; malformed bodies fail with strictly redacted `ApiErrorKind.MalformedResponse`.
- **Schema-checked `Orm`, `TypeSpec`, & pre-dispatch validation (`lib/typespec.blood`, `lib/validate.blood`, `lib/orm.blood`):**
  - Define tables with `table_schema` / `edge_schema`, typed `FieldSpec` (including `DEFAULT`, `DEFAULT ALWAYS`, client-side `lazy_default`, `READONLY`, `FLEXIBLE`, `COMPUTED`, accumulated `ASSERT` clauses, and `REFERENCE ON DELETE`), `IndexSpec`, `EventSpec`, `FnSchema`, and `Orm.new` / `Orm.from_named` / `Orm.from_schema`.
  - `Orm.{build_create, build_update, build_upsert, build_replace, build_insert, build_relate, build_write}` and `TypedWrite` / `TypedInsert` validate payloads, `SET`/`UNSET`/`PATCH` clauses, `READONLY`/`COMPUTED` immutability, defaults, strict non-coercive types, and every row of multi-row `INSERT` batches **before dispatch** (`validate_override: .Some(false)` opts out per query). `ValidationError` / `ValidationIssue` are strictly redacted (path, typed kind, and expected schema label only — never received values, SQL, or secrets).
- **Phantom-typed queries & compiled Blood `typegen` (`lib/schema_typegen.blood`):**
  - `claret typegen SCHEMA blood [--namespace NAME]` emits compile-checked table markers (`PersonTable`), lossless row structs (`Person`), nested object structs, literal/union enums, `Create`/`Patch` input structs (`FieldPresence<T>` on defaulted/nullable fields), phantom-typed `Field<Table, T, Writable | ReadOnly>` and `LinkField<From, To, Mode>` accessors, embedded `TableSchema` / `orm()`, and typed `FnSchema` helpers.
  - `TypedSelect<Table, Row>` enforces table alignment on `TablePredicate<Table>` / `TableSort<Table>`, traverses links via `LinkField.field(...)`, supports distinct `FromValue` projections via `select_as`, and executes over either `mut Session` (`fetch_all` / `fetch_one`) or `needs { QueryExecutor }` (`exec_all` / `exec_one`).
  - `TypedWrite<Table, Row>` and `TypedInsert<Table, Row>` forbid writes to `ReadOnly` / `Computed` fields at Blood compile time and execute validated writes via `run_validated` / `run_validated_detailed` (on `Session`) or `exec_validated` / `exec_validated_detailed` (on `QueryExecutor`).
- **Typed `DEFINE FUNCTION` (`FnSchema`):** Validates argument arity and types before dispatch, renders `DEFINE FUNCTION`, and conservatively marks calls `may_write: true` (`Statement.writes = true`) across `SELECT`, `evaluate`, and nested subqueries unless explicitly declared `may_write: false`.
- **`SELECT`, write clauses, bulk guards, & traversals:**
  - `SELECT` supports `ONLY`, `VALUE`, `OMIT`, `WHERE`, `where_object`, `SPLIT`, `GROUP`, `ORDER`, `LIMIT`, `START`, `FETCH`, `TIMEOUT`, index hints, `EXPLAIN`, and expression targets (`select_from_expression`). Empty `group_by([])`, `split([])`, `fetch([])`, `omit([])`, and `with_index([])` fail pre-dispatch with `QueryError.InvalidClause`. `subquery<T>()` embeds a select as an expression. Consecutive `WHERE` calls combine using `AND`.
  - **Write-effect propagation (`may_write`):** Pure `SELECT` and `evaluate` statements compile with `writes = false`. Write potential propagates conservatively across expressions, nested subqueries, projections, predicates, sort keys, traversals, `FnSchema` calls (`may_write: true` default), `custom<T>` (`fn::*`), `call<T>` invoking `fn::*`/`http::*`, and `trusted_expression<T>`. Use `trusted_read_expression<T>` only for audited read-only SQL snippets. `Write` and `Insert` statements always compile with `writes = true`.
  - **Write builders (`CREATE`, `UPDATE`, `UPSERT`, `DELETE`, `RELATE`) and `INSERT`:** `CONTENT`, `MERGE`, `PATCH`, `REPLACE`, and `SET` are supported on `CREATE`, `UPDATE`, `UPSERT`, and `RELATE` (mutually exclusive modification modes); `UNSET` is supported on `UPDATE` and `UPSERT` (folding with `SET` as `` `field` = NONE ``); table-wide `UPDATE`/`UPSERT`/`DELETE` without `WHERE` requires explicit `.allow_bulk()` (`QueryError.UnguardedBulkWrite`); `INSERT` supports batch inputs, `IGNORE`, `ON DUPLICATE KEY UPDATE`, and `RELATION`.
  - `RecordId` supports string, integer, UUID, array, object, and range keys; `Traversal`, `recurse`, `collect`, and `shortest` support bounded multi-hop graph queries.
- **Testing & live verification (`lib/testing.blood`):**
  - `pub shareable service QueryExecutor` with linear `ExecTx` (`exec_begin`, `exec_tx_run`, `exec_commit`, `exec_cancel`, `exec_transaction`) runs application queries identically over `QueryExecutor.LiveSession` (backed by `LiveSessionHandle`, cancelling any active transaction on close) or zero-socket `QueryExecutor.Fake` (`FakeExecutor`, preserving `UnknownCommit` on writing/commit disconnects and recording lossless `FakeCall` bindings), alongside scripted `FakeLiveSource` for offline live-query testing.
  - `verify_drift` / `verify_drift_exec` inspect live `INFO FOR DB/TABLE STRUCTURE;` against declared `Orm` schemas while ignoring unmanaged objects; `verify_statements_offline` / `verify_statements_live` / `verify_sql_live` verify named statements offline and inside unconditionally rolled-back live transactions with redacted `StatementCheckReport` diagnostics.
- **Native gRPC live queries, principal-scoped reactive stores, optimistic overlays, & statement families (Milestone 5 — `lib/live.blood`, `lib/store.blood`, `lib/families.blood`):**
  - **Live queries (`C16–C18`):** `LiveQuery.{table, record, where_expr, where_filter, clear_where, fetch, diff, return_fields}` validates filters pre-dispatch (refusing `@@`/`@N@` full-text and `<|` KNN operators outside strings/comments with `Phase.Validate`). `LiveSubscription.{subscribe, attach_id, next_event, next_typed, kill, close}` runs `Subscribe` on a dedicated forked `Session`/`grpc.Channel` with `CancelToken` wake watching, `defer`-masked control-channel `Kill` (`Killed` always carries `record_id: .None, record: .None`), bounded `LiveQueue<T>` (default `1_024`, emitting explicit `LiveEvent.Stale` rather than silently dropping frames), `ServerCaps.live_queries` inspection, and managed reconnect (`LiveEvent.Resynced`).
  - **Principal-scoped store, optimistic overlay, & offline outbox (`C19–C22`):** `make_store_key(principal_id, mode, stmt)` and `StoreRegistry` / `QueryStore<T>` strictly isolate snapshots per principal (`StoreErrorKind.PrincipalMismatch` on cross-principal access), supporting `RefreshMode.Direct` and debounced `RefreshMode.Refetch`, idle unsubscribe, disposal-during-registration safety, and stale-on-error retention. `TableWriter` and `apply_overlay` manage optimistic `Create`/`Update`/`Delete` overlays with single-change rollback preserving sibling pending writes and flicker-free `acknowledge_write`. `Outbox` over `OutboxStorageMem` or atomic symlink-safe `OutboxStorageFile` persists versioned lossless Protobuf-in-JSON v1 envelopes BEFORE optimistic display, replays strictly for the owning principal, merges only compatible unsent updates, and **suspends `UnknownCommit` / interrupted in-flight writes into `PendingStatus.NeedsReconciliation` (never blindly replaying)** until independent-observer reconciliation (`reconcile_resolved`). External UI framework adapters (`C23–C26`) and browser `indexedDbStorage` remain outside `workspace.blood` (canonical contracts in [`docs/adapters-m5.md`](docs/adapters-m5.md)).
  - **Statement families & `watch_query` (`K36`, `K41`, `K43–K44`):** `execute_pipeline` (`wrap_each_in_tx`, `stop_on_error`, exact slot alignment), `execute_bulk` (fixed-size chunks, conflict-only retry on `ErrorKind.Conflict` with `WriteState.None`, zero retry on `UnknownCommit`), `execute_stream_decode<T>` (preserving `WriteState.Committed` on post-write decode errors), `step_watch_query_with_fake` / `run_watch_query_step` (`Loading -> Current -> Stale -> Current -> Closed`), and `normalize_embedded_tracking_key` for `K41` folder-relative schema/seed tracking keys.
- Identifiers validate and quote every segment safely; keep runtime values in bindings and never interpolate untrusted input into SurrealQL.
