# Schema, diagnostics and type generation

The schema library can read SurrealQL definitions or build definitions in Blood. Both paths provide a `claret.Schema` with ordered `SchemaDefinition` values. The same schema feeds diagnostics, generated types and the rollout planner.

## Build a schema

```blood
let project = claret.schema_table("project", claret.SchemaTableOptions {})?
let title = claret.schema_field("project", "title", claret.SchemaFieldOptions {
    type_name: "string",
    assertion: .Some(r"string::len($value) > 0"),
})?
let index = claret.schema_index("project", "project_title", ["title"], .Unique)?
let schema = claret.Schema { definitions: [project, title, index] }
let ddl = claret.schema_render(schema)
```

The default table options create a `SCHEMAFULL` table with `PERMISSIONS NONE`. Set `permissions` explicitly when configuring record access. The DSL covers relation endpoints, table options, field constraints and references, standard and specialized indexes, events, database access and stored functions. Use `schema_define` for a complete definition with engine-specific clauses.

Clause expressions, index tuning, user-defined function signatures and bodies are trusted SurrealQL source. The DSL quotes identifier arguments. Each builder validates that it produced one definition. Keep application data in query bindings.

## Read, check and generate

```blood
let schema = claret.schema_parse(ddl)?
let findings = claret.schema_check(schema, "SELECT title FROM project")?
let blood_models = claret.schema_typegen(schema, .Blood)?
let json_schema = claret.schema_typegen(schema, .Json)?
let ts_models = claret.schema_typegen(schema, .TypeScript)?
```

- `schema_parse` accepts a concatenation of `DEFINE` statements. It preserves declaration order and rejects duplicate objects. Use `schema_split` for scripts that contain operations besides `DEFINE`. It recognizes nested blocks, escaped strings, quoted identifiers and comments.
- `schema_check` checks schema table references, literal query sources, simple projections on schemafull tables and common literal comparisons. Findings give the 1-based statement index. Dynamic sources, complex expressions, graph type inference and complete SurrealQL grammar validation require the server or a fuller analyzer.
- JSON output retains field kinds and nested paths, plus function and parameter names. Blood output emits JSON codecs for record rows. Record links use their JSON string representation. Unions with incompatible Blood types and types without a direct Blood representation use `std.json.Value`. TypeScript output uses the SurrealDB SDK's `RecordId` and exposes a `Tables` interface. Generated Blood and TypeScript records describe top-level fields. JSON retains the dotted paths.
- `schema_snapshot` returns entity keys, ordered overwrite definitions and the corresponding removal statements for database-scoped objects. `schema_create` removes the overwrite modifier when applying a new entity. The library does not run DDL on its own.

See the SurrealDB references for [tables](https://surrealdb.com/docs/reference/query-language/statements/define/table), [fields](https://surrealdb.com/docs/reference/query-language/statements/define/field), [indexes](https://surrealdb.com/docs/reference/query-language/statements/define/indexes) and [data types](https://surrealdb.com/docs/reference/query-language/language-primitives/data-types).
