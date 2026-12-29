# Query builders

The library exports immutable Blood builders in the `claret` namespace. Each builder returns a new value after adding a clause. `build()` compiles a `Statement` with SurrealQL text, lossless `claret.Value` bindings (`vars: Map<str, Value>`), and a conservative `writes` flag for the client. Use `build_named("step_a")` when composing statements with independent binding names.

```blood
@derive(std.Json)
pub struct Person {
    name: str,
    score: i64,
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

- `Model<Row>.named(name)` associates a table with a Blood type that derives `std.Json`. Use `create(row)` and `insert(rows)` for typed inputs. Pass the statement result to `decode` for one object or `decode_rows` for an array.
- Use `field<T>()` to declare the Blood type of a SurrealQL field. Comparisons and assignments that accept a value of `T` check it at compile time. Use `param<T: std.Json>(value)` for JSON-compatible inputs and `param_value<T>(value: Value)` to bind lossless `claret.Value` variants directly (`Decimal`, `Bytes`, `Uuid`, `Datetime`, `Duration`, `RecordId`, `None`, `Null`, etc.). Use `eq_expr` to compare two typed expressions, such as a record field and `RecordId.value()`. `erase()` preserves the expression, its bindings, and its write flag for heterogeneous projections. Aliases use `as_field`.
- `SELECT` supports `ONLY`, `VALUE`, `OMIT`, `WHERE`, `SPLIT`, `GROUP`, `ORDER`, `LIMIT`, `START`, `FETCH`, `TIMEOUT`, index hints, `EXPLAIN`, and expression targets (`select_from_expression`). `subquery<T>()` embeds a select as an expression. Consecutive `WHERE` calls combine using `AND`.
- **Write-effect propagation (`may_write`):** Pure `SELECT` and `evaluate` statements compile with `writes = false`. Write potential propagates conservatively across expressions, nested subqueries, projections, predicates, sort keys, traversals, and `select_from_expression`. `custom<T>` (`fn::*`), `call<T>` invoking `fn::*` or `http::*` (matched case-insensitively), and `trusted_expression<T>` mark expressions as potentially writing (`writes = true`). Use `trusted_read_expression<T>` only for audited read-only SQL snippets (`writes = false`). `Write` and `Insert` statements always compile with `writes = true`.
- **Write builders (`CREATE`, `UPDATE`, `UPSERT`, `DELETE`, `RELATE`) and `INSERT`:**
  - `CONTENT`, `MERGE`, `PATCH`, `REPLACE`, and `SET` are supported on `CREATE`, `UPDATE`, `UPSERT`, and `RELATE`. `UNSET` is supported only on `UPDATE` and `UPSERT`. `UPDATE` and `UPSERT` require a data clause (`QueryError.MissingWriteData`); `DELETE` rejects all data clauses; `CREATE` and `RELATE` reject `WHERE`; `or_update()` is valid only on `RELATE`.
  - Modification modes (`CONTENT`, `MERGE`, `PATCH`, `REPLACE`, `SET`/`UNSET`) are mutually exclusive: mixing incompatible modes (such as `.set(...).content(...)` or `.merge(...).patch(...)`) fails with `QueryError.InvalidClause` at `build()`.
  - Repeated `.set(...)` and `.unset(...)` calls accumulate distinct field paths in order. Empty `.set([])` or `.unset([])` fails with `QueryError.InvalidClause`. Combining `SET` and `UNSET` folds unset fields into the `SET` clause as `` `field` = NONE ``; standalone `.unset(...)` emits `UNSET`.
  - Exact duplicate paths and any path present in both `SET` and `UNSET` fail with `QueryError.InvalidClause`. On `CREATE` and `RELATE`, a dotted `SET` path (such as `"meta.tag"`) requires its root object (`"meta"`) to be set earlier in the same write; orphan or reversed dotted roots fail with `QueryError.InvalidClause`. On `UPDATE` and `UPSERT`, dotted `SET` paths are allowed without setting the parent object, while parent/child overlaps (such as `"meta"` together with `"meta.tag"`) fail with `QueryError.InvalidClause`.
  - Table-wide `UPDATE`, `UPSERT`, and `DELETE` targets (`Table.target()`, `table_target()`, `Model.target()`) without a `WHERE` predicate fail with `QueryError.UnguardedBulkWrite` unless `.allow_bulk()` is called explicitly. Targeted record writes (`record`, `record_integer`, `RecordId.target`, `Target.records`, `Model.record`) and `CREATE` do not require `.allow_bulk()`.
  - Set a return mode (`NONE`, `BEFORE`, `AFTER`, `DIFF`) or a non-empty `return_fields` projection. `INSERT` supports single or batch inputs (`insert` / `insert_expr`), non-empty `ON DUPLICATE KEY UPDATE` (with `insert_input`; empty `.on_duplicate([])` fails `QueryError.InvalidClause`), `IGNORE` (cannot be combined with `on_duplicate`), and `RELATION`.
- `RecordId` has separate constructors for string, integer, array, and object keys. Use `Target.records` to target a non-empty list of IDs in one query. `Traversal` supports multiple hops, incoming, outgoing, and bidirectional edges, filtering on an edge or its endpoint, and nested `SELECT`. `recurse`, `collect`, and `shortest` create recursive path expressions with explicit depth bounds.
- Use typed full-text and vector operators alongside `call<T>(name, args)` for built-in functions and `custom<T>(name, args)` for database functions. Compose `call` operands with typed fields, `param`, and `param_value`. The caller chooses the result type to match the server function.
- Model field names, projection shapes, and graph adjacency are declared by the caller. Schema-aware compile-time field existence and result inference are still pending. Use `param_value` for lossless wire values or `RecordId.value()`, `datetime(...)`, and `point(...)` when a SurrealQL expression conversion is needed.
- Identifiers accept ASCII letters, digits, and underscores and must start with a letter or underscore. The builder validates and quotes them. Field paths check each segment separately. `trusted_expression` accepts application-owned SurrealQL and conservatively marks it as potentially writing; `trusted_read_expression` opts into read-only classification for audited pure snippets. Keep runtime values in bindings.
