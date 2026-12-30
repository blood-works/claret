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

- **Lossless parameters & codecs (`lib/codec.blood`, `lib/query.blood`):** `param<T: ToValue>`, `Expr` comparison/collection/arithmetic/KNN operators, `set_field<T: ToValue>`, `Write.{content, merge, patch, replace}`, `insert<T: ToValue>`, and `Model<Row>` bind `claret.Value` directly without JSON serialization. Use `PatchOp.{add, replace, remove, change}` for lossless JSON Patch operations, `Nullable<T>` for explicit `T | null` values inside collections/tuples (while `Option<T>` strictly maps SurrealDB `option<T>` = `T | NONE` and rejects `Value.Null`), `ValueObject` / `TableName`, 2..=4-tuples, and phantom-typed `Ref<Table>` (enforcing table match at compile time and decode time).
- **Schema-checked `Orm`, `TypeSpec`, & pre-dispatch validation (`lib/typespec.blood`, `lib/validate.blood`, `lib/orm.blood`):**
  - Define tables with `table_schema` / `edge_schema`, typed `FieldSpec` (including `DEFAULT`, `DEFAULT ALWAYS`, client-side `lazy_default`, `READONLY`, `FLEXIBLE`, `COMPUTED`, accumulated `ASSERT` clauses, and `REFERENCE ON DELETE`), `IndexSpec`, `EventSpec`, `FnSchema`, and `Orm.new` / `Orm.from_named` / `Orm.from_schema`.
  - `Orm.{build_create, build_update, build_upsert, build_replace, build_insert, build_relate, build_write}` and `TypedWrite` / `TypedInsert` validate payloads, `SET`/`UNSET`/`PATCH` clauses, `READONLY`/`COMPUTED` immutability, defaults, strict non-coercive types, and every row of multi-row `INSERT` batches **before dispatch** (`validate_override: .Some(false)` opts out per query). `ValidationError` / `ValidationIssue` are strictly redacted (path, typed kind, and expected schema label only — never received values, SQL, or secrets).
- **Phantom-typed queries & compiled Blood `typegen` (`lib/schema_typegen.blood`):**
  - `claret typegen SCHEMA blood [--namespace NAME]` emits compile-checked table markers (`PersonTable`), lossless row structs (`Person`), nested object structs, literal/union enums, `Create`/`Patch` input structs (`FieldPresence<T>` on defaulted/nullable fields), phantom-typed `Field<Table, T, Writable | ReadOnly>` and `LinkField<From, To, Mode>` accessors, embedded `TableSchema` / `orm()`, and typed `FnSchema` helpers.
  - `TypedSelect<Table, Row>` enforces table alignment on `TablePredicate<Table>` / `TableSort<Table>`, traverses links via `LinkField.field(...)`, supports distinct `FromValue` projections via `select_as`, and executes over either `mut Session` (`fetch_all` / `fetch_one`) or `needs { QueryExecutor }` (`exec_all` / `exec_one`).
  - `TypedWrite<Table, Row>` and `TypedInsert<Table, Row>` forbid writes to `ReadOnly` / `Computed` fields at Blood compile time and execute validated writes via `run_validated` / `run_validated_detailed` (on `Session`) or `exec_validated` / `exec_validated_detailed` (on `QueryExecutor`).
- **Typed `DEFINE FUNCTION` (`FnSchema`):** Validates argument arity and types before dispatch, renders `DEFINE FUNCTION`, and conservatively marks calls `may_write: true` (`Statement.writes = true`) across `SELECT`, `evaluate`, and nested subqueries unless explicitly declared `may_write: false`.
- **`SELECT`, write clauses, bulk guards, & traversals:**
  - `SELECT` supports `ONLY`, `VALUE`, `OMIT`, `WHERE`, `SPLIT`, `GROUP`, `ORDER`, `LIMIT`, `START`, `FETCH`, `TIMEOUT`, index hints, `EXPLAIN`, and expression targets (`select_from_expression`). `subquery<T>()` embeds a select as an expression. Consecutive `WHERE` calls combine using `AND`.
  - **Write-effect propagation (`may_write`):** Pure `SELECT` and `evaluate` statements compile with `writes = false`. Write potential propagates conservatively across expressions, nested subqueries, projections, predicates, sort keys, traversals, `FnSchema` calls (`may_write: true` default), `custom<T>` (`fn::*`), `call<T>` invoking `fn::*`/`http::*`, and `trusted_expression<T>`. Use `trusted_read_expression<T>` only for audited read-only SQL snippets. `Write` and `Insert` statements always compile with `writes = true`.
  - **Write builders (`CREATE`, `UPDATE`, `UPSERT`, `DELETE`, `RELATE`) and `INSERT`:** `CONTENT`, `MERGE`, `PATCH`, `REPLACE`, and `SET` are supported on `CREATE`, `UPDATE`, `UPSERT`, and `RELATE` (mutually exclusive modification modes); `UNSET` is supported on `UPDATE` and `UPSERT` (folding with `SET` as `` `field` = NONE ``); table-wide `UPDATE`/`UPSERT`/`DELETE` without `WHERE` requires explicit `.allow_bulk()` (`QueryError.UnguardedBulkWrite`); `INSERT` supports batch inputs, `IGNORE`, `ON DUPLICATE KEY UPDATE`, and `RELATION`.
  - `RecordId` supports string, integer, UUID, array, object, and range keys; `Traversal`, `recurse`, `collect`, and `shortest` support bounded multi-hop graph queries.
- **Testing & live verification (`lib/testing.blood`):**
  - `pub shareable service QueryExecutor` with linear `ExecTx` (`exec_begin`, `exec_tx_run`, `exec_commit`, `exec_cancel`, `exec_transaction`) runs application queries identically over `QueryExecutor.LiveSession` (backed by `LiveSessionHandle`, cancelling any active transaction on close) or zero-socket `QueryExecutor.Fake` (`FakeExecutor`, preserving `UnknownCommit` on writing/commit disconnects and recording lossless `FakeCall` bindings).
  - `verify_drift` / `verify_drift_exec` inspect live `INFO FOR DB/TABLE STRUCTURE;` against declared `Orm` schemas while ignoring unmanaged objects; `verify_statements_offline` / `verify_statements_live` / `verify_sql_live` verify named statements offline and inside unconditionally rolled-back live transactions with redacted `StatementCheckReport` diagnostics.
- Identifiers validate and quote every segment safely; keep runtime values in bindings and never interpolate untrusted input into SurrealQL.
