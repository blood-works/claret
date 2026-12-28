# Query builders

The library exports immutable Blood builders in the `claret` namespace. Each builder returns a new value after adding a clause. `build()` compiles a statement with SurrealQL text, JSON-encoded bindings, and a write flag for the client. Use `build_named("step_a")` when composing statements with independent binding names.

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
- Use `field<T>()` to declare the Blood type of a SurrealQL field. Comparisons and assignments that accept a value of `T` check it at compile time. Use `eq_expr` to compare two typed expressions, such as a record field and `RecordId.value()`. `erase()` preserves the expression and its bindings for a heterogeneous projection. Aliases use `as_field`.
- SELECT supports ONLY, VALUE, OMIT, WHERE, SPLIT, GROUP, ORDER, LIMIT, START, FETCH, TIMEOUT, index hints, and EXPLAIN. `subquery<T>()` embeds a select as an expression. Consecutive WHERE calls combine using AND.
- CREATE, UPDATE, UPSERT, DELETE, and RELATE are available through `Write`. Set a return mode or a projection. INSERT supports a single input or a vector of inputs, duplicate assignments, IGNORE, and relation insertion. A write builder keeps one data clause. Calling `set`, `merge`, `content`, `patch`, or `unset` replaces any previous data clause.
- `RecordId` has separate constructors for string, integer, array, and object keys. Use `Target.records` to read a list of IDs in one query. `Traversal` supports multiple hops, incoming and outgoing edges, filtering on an edge or its endpoint, and nested SELECT. `recurse`, `collect`, and `shortest` create recursive path expressions.
- Use typed full-text and vector operators alongside `call<T>(name, args)` for built-in functions and `custom<T>(name, args)` for database functions. Compose `call` operands with typed fields and `param`. The caller chooses the result type to match the server function.
- Model field names, projection shapes, and graph adjacency are declared by the caller. Schema-aware compile-time field existence and result inference are still pending. The JSON binding path transmits JSON values, so use record, datetime, or point expressions when a SurrealQL value needs an explicit type conversion.
- Identifiers accept ASCII letters, digits, and underscores and must start with a letter or underscore. The builder validates and quotes them. Field paths check each segment separately. `trusted_expression` accepts application-owned SurrealQL. Keep input values in bindings.
