# Claret

Claret brings a native Blood ORM, a SurrealDB client and schema management into one toolkit. See the [README](README.md) for what works today and the [delivery plan](PLAN.md) for proposed features.

## Decisions and boundaries

- **Claret** is the native SurrealDB toolkit for Blood. The [library](lib/) exports the `claret` namespace. The [CLI](cli/) builds `claret_cli.main` as the `claret` executable.
- Target the installed Blood 0.0.28 and SurrealDB 4.1.5 first. The first-party HTTP dependency supplies native WebSocket framing. The workspace lock pins dependencies.
- Library operations belong in Blood. Keep the command line a thin adapter over the public library. No Node, Bun, Rust, subprocess or external SurrealKit runtime should be needed for the library. Reference programs can be used in isolated comparison tests. A running SurrealDB server is a separate dependency.
- The initial implementation is local development only. Use fictional records, loopback, isolated databases named with a dev_ prefix and disposable credentials. Blood is pre-alpha and its TLS and crypto implementation is unaudited. Use only disposable development databases.
- Use immutable statements, separately bound values, explicit service requirements and typed failures. Never print credentials, raw server errors, query parameters or records in diagnostics. Query results requested explicitly by the CLI are data output. Avoid silent retries of writes.

## Comparison sources

The [comparison notes](references/README.md) identify the projects and revisions behind the test plan. The paths below refer to separate reference checkouts.

| Behaviour | Start reading | What to compare |
| --- | --- | --- |
| Surqlize | `references/surqlize/src/index.ts`, `src/query/`, `src/schema/`, `tests/` | Exported API, emitted SurrealQL, bindings, return cardinality, schema constraints and negative cases |
| Effect fork | `references/surqlize/src/effect.ts`, `tests/unit/effect.test.ts` | Dispatch vs decoding vs finalisation, error tags, cancellation, session ownership and ambiguous commits |
| Reactive consumers | `references/surqlize/src/store/` and framework folders | Snapshot consistency, patches, optimistic rollback, offline queues and reconnect |
| SurrealKit | `references/surrealkit/README.md`, `crates/surrealkit/`, `crates/surrealkit-macros/` | Actual command flags, directory layout, metadata, supported schema objects, migration lifecycle, exit codes and integration fixtures |

SurrealQL is the database query language. The references are starting points for behavioural comparison. A TypeScript type or reactive framework API needs an intentional Blood equivalent. Document any unavoidable host-specific adapter separately.

## Feature inventory and acceptance criteria

This table describes the target. See the README for evidence of what runs today. Keep a row for every exported function family or command, with a reference test, Blood test, supported versions, parity result and known deviations. A parser accepting a string is insufficient evidence of execution.

| Area | Required outcome and test |
| --- | --- |
| Transport and sessions | Authenticate root, namespace, database, access-method and bearer identities. Isolate session variables and identity across forks, database selection, connection pooling, cancellation and teardown. Reject invalid endpoints. Test expired and denied identities. |
| Values and validation | Preserve NONE versus NULL, IDs including compound keys, date/time, decimal, duration, bytes, UUID, geometry, vectors, optional fields, arrays and nested objects. Check codec boundaries, unknown fields, defaults, computed and read-only values. Evaluate binary protocol support for lossless values. |
| Typed ORM | Tables, links, enforced edges, typed selections and field constraints, computed projections, aliases, single and many results, schema registration and validation. Generate model bindings that make invalid field/type combinations fail before dispatch. Compile negative examples. |
| Queries and mutations | SELECT, CREATE, INSERT, UPSERT, UPDATE, DELETE, RELATE, merge, patch, content, arithmetic, arrays, per-write validation, return modes, conditional upserts and duplicate handling. Check record targeting and deliberate bulk mutation. |
| Expressions and graph | Nested boolean logic, typed operators, arrays, strings, math, dates, options, records, geo, standalone functions, custom functions and HTTP APIs. Cover grouping, split, sort, paging, fetch, hints, EXPLAIN, search, KNN, multi-hop, inbound, recursive and edge projections. |
| Batch and transaction | Independent binding scopes, callback and manual lifecycles, explicit cancel, sequential errors, isolation and conflict classification. Inject a dropped connection after COMMIT and prove no duplicate write on reconciliation. |
| Live and reactive | Subscribe, filter, DIFF, distinguish killed subscriptions, reconnect and resynchronise, handle backpressure and cleanup. Test optimistic updates and offline replay with competing changes and row permissions. Define an adapter contract for React, Solid, Vue and Svelte consumers. |
| Schema and migrations | Generate DDL from models, introspect INFO, normalise definitions, compare snapshots, identify drift and plan dependency-safe changes. Include permissions, events, functions, access methods, analyzers, indexes and relation constraints. Preserve unmanaged objects. |
| Project and config | Init and templates, setup, apply, status, sync, seed, schema modules, target selection and fan-out. Match config and environment precedence, placeholders and error handling. Validate timeout behaviour and emitted output. |
| Rollouts | Plan from versioned snapshots, freeze manifests, lint chain, baseline existing schemas, preview, start, complete, roll back, repair, resume and apply pending changes. Persist metadata and DDL together, reject stale revisions and tampering, and prove replay after restart. Test destructive changes with backup and restore. |
| Analysis and typegen | Static check with location diagnostics, embedded queries, generate and watch, live and offline schema documents, Blood models, TypeScript and JSON, custom emitters and Effect schema equivalents. Compile generated code and compare actual decoded values. |
| Test tooling | Declarative suites, isolated setup and teardown, fixtures, actor and permission matrices, endpoint assertions, replayed rollouts, machine-readable reports and failure exit codes. Include real two-user permission tests. |
| Integrations | Audit the pinned release's MCP tools, Vite integrations, embedded engines, configuration and migration formats. Record and test a compatibility design for each. Keep optional external adapters separate from the native core. |

## Delivery order

1. Run the checks and record a baseline. Cover every public builder with positive and negative fixtures. Add a reusable disposable server harness and run ORM-generated reads, writes, graph edges and rollback through the Blood driver. Test bound strings containing quotes, semicolons, Unicode and literal dollar references.
2. Complete typed decoding and the session/transaction layer. Use structured server classifications, preserve the phase of failure and distinguish rejected requests from writes with unknown outcomes. Exercise more than one session at a time.
3. Make migration state durable and auditable. Read the actual catalog with scoped credentials. Tie the expected revision, reviewed SQL and metadata update into one database transaction. Keep application DML and administrative DDL separate. Detect drift before changes. Rehearse a stale writer, failed step, rollback, restart and restore.
4. Connect project files and CLI workflows to the library. Implement SurrealKit format compatibility with versioned fixtures. Do not assume the native JSON structs can read existing TOML histories. Test modules, templates, seeds, static analysis, type generation and isolated suites.
5. Close live queries, offline behaviour, multi-target orchestration and tooling gaps. Record benchmark data for construction, codecs, request latency and migration scale with pinned versions and representative data.
6. Before calling parity complete, run equivalent reference and native scenarios on fresh databases. Compare normalized results, errors, schema and resulting records. Publish a feature-by-feature report including unsupported features and the rationale for any interface changes. A successful smoke test establishes connectivity only.

## Verification

From this directory run the following. A clean computer needs Git, Blood 0.0.28, Clang 16 or newer and network access for the first dependency fetch. The locked packages are from the official Blood repository.

```sh
blood --version
blood pkg fetch
blood --frozen check
blood --frozen test
blood --frozen lint
mkdir -p build
blood --frozen build claret_cli.main -o build/claret
./build/claret --help
```

See the [live test](README.md#disposable-live-test) for instructions on starting a disposable server.
