<h1 align="center">
  <a href="assets/README.md">
    <img src="assets/claret-github.png" width="100%" alt="Claret — SurrealDB toolkit written in Blood.">
  </a>
</h1>

<p align="center">
  <a href="#try-it">Quick start</a> ·
  <a href="QUERY.md">Query builders</a> ·
  <a href="SCHEMA.md">Schema &amp; types</a> ·
  <a href="ROLLOUT.md">Rollouts</a> ·
  <a href="docs/comparison-report.md">Comparison &amp; benchmarks</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="#disposable-live-test">Live test</a> ·
  <a href="assets/README.md">Artwork</a>
</p>

Build a typed query in Blood, inspect the SurrealQL it produces and fetch rows over native Blood gRPC + Protobuf (`pkg/grpc` + `pkg/proto`). The same [library](lib/) powers the `claret` CLI, so you can check a query, generate models and preview schema changes before starting a database.

**Local development preview** · Blood 0.0.28 · SurrealDB 4.1.5 · Fictional data only

## Query from Blood

Find Ada’s score with the [example schema](examples/schema.surql). Core query parameters and row decoders bind and decode lossless `claret.Value` via `ToValue`/`FromValue` and `ObjectReader` without JSON round-trips. This excerpt uses an open session `s` and a `PersonRow` implementing `claret.FromValue` (or generated directly by `claret typegen ... blood`).

```blood
let name = claret.field<str>("name")?
let score = claret.field<i64>("score")?

let query = claret.select("person")?
    .where(name.eq("Ada"))
    .project([name.erase(), score.erase()])
    .build()?

let rows = s.fetch_value<Vec<PersonRow>>(query)?
```

Claret puts the value `"Ada"` in `query.vars` under `q0`. Here’s the complete text in `query.sql`.

```sql
SELECT `name`, `score` FROM `person` WHERE (`name` = $q0)
```

For schema-checked workflows, generate phantom-typed models (`claret typegen SCHEMA blood --namespace my_models`) and execute queries through `TypedSelect`, `TypedWrite`, `TypedInsert`, `Orm`, and `QueryExecutor` (backed by `QueryExecutor.LiveSession` in production or zero-socket `QueryExecutor.Fake` in unit tests). Open live sessions with `claret.connect_local` / `claret.Session.connect` and register `defer s.close()` immediately. Explicit JSON interop remains available via `param_json`, `Statement.bind_json`, and `Session.fetch<T: std.Json>`.

## Try it

You need **Blood 0.0.28**, **Clang 16+** and Git. Run these commands from the repository root. The first fetch needs access to the official Blood repository.

```sh
blood pkg fetch
mkdir -p build
blood --frozen build claret_cli.main -o build/claret
./build/claret check examples/schema.surql examples/select.surql
```

You should see `[]`. The checker found no issues in the [sample query](examples/select.surql). It checks a [subset of SurrealQL](SCHEMA.md#read-check-and-generate).

### Generate models

```sh
./build/claret typegen examples/schema.surql blood --namespace demo_models
./build/claret typegen examples/schema.surql ts
./build/claret typegen examples/schema.surql json
```

All three read the same unified `TypeSpec` / `Orm` schema model. The Blood emitter generates lint-clean native Blood `0.0.28` modules with table markers, lossless `ToValue`/`FromValue` row structs (using `ObjectReader`, `Ref<Table>`, `Nullable<T>`, and direct `decimal.Decimal` where needed), `Create`/`Patch` input structs (`FieldPresence<T>` on defaulted/nullable fields), phantom-typed `Field` and `LinkField` accessors, embedded `TableSchema` / `orm()`, and typed `DEFINE FUNCTION` helpers. TypeScript uses the SurrealDB SDK’s `RecordId`. JSON preserves field metadata.

### Preview a schema change

> [!NOTE]
> Use fictional inputs. `claret plan` validates both files with `schema_review_snapshot` and emits non-executable `ReviewPlan` JSON (`ReviewEntity` / `ReviewStep`). It refuses `DEFINE`/`ALTER` `ACCESS` or `USER` statements, escaped keyword bypasses, invalid string escapes, and `[REDACTED]` / `<redacted>` markers before writing anything to stdout, reporting only a static redacted error on stderr.

```sh
./build/claret plan demo examples/before.surql examples/schema.surql
```

Compare the `before` and `after` snapshots and `expand` steps in the JSON output. The target schema adds `name`, `score` and the unique `by_name` index to `person`. The [planner](ROLLOUT.md) leaves the database untouched.

## Disposable live test

With Docker running locally, try the full round trip.

```sh
blood run scripts/blood/live_smoke.blood
```

The [fixture](scripts/blood/live_smoke.blood) starts SurrealDB 4.1.5 in memory on loopback with a random password and outbound connections disabled. It verifies the server version, runs a bound CLI query and disables Blood’s verdict cache for the test run. It closes the temporary Colima forward if one was needed and stops the container on exit.

The [integration suite](cli/integration_tests.blood) runs 43 isolated per-case database tests covering connection guards and `--deny-net` egress refusal, multi-principal scoped auth/token lifecycle/permissions/introspection (`C02`, `Q28`, `Q50`), session isolation/forking and concurrent reset-verified `SessionPool` (`C03`), concurrent multi-session response routing and loopback framing corruption guards (`C09`), hostile strings and full lossless `claret.Value` fidelity plus `ObjectReader` presence (`C05`, `C10`, `C11`, `Q01`), multi-statement vs. atomic `batch` accounting, decode-after-write and request cancellation/timeouts, stored writes and enforced graph relations, interactive gRPC transactions, real MVCC write conflicts, lost `CommitTransaction` / writing-`SELECT` replies through a loopback gRPC fault proxy, Milestone 2b's compiled Blood generated models (`Q20`, `Q25`), scalar/composite round-trips and pre-dispatch batch refusal (`Q21–Q23`), defaults/`DEFAULT ALWAYS`/`READONLY`/`COMPUTED` fields (`Q24`), flattened DDL/indexes/events/entities (`Q26–Q27`, `Q29`), typed `DEFINE FUNCTION` (`Q30`), live `INFO FOR DB/TABLE STRUCTURE` drift, rolled-back statement verification, and `QueryExecutor.LiveSession` teardown (`K44`), Milestone 2c's full live matrix for extended `SELECT` filters/`ObjectFilter`/sorting/grouping/`SPLIT`/`FETCH`/subqueries/index hints/`EXPLAIN`/`TIMEOUT` (`Q12–Q17`), recursive graph traversals and shortest paths (`Q19`), all 23 typed SurrealQL function namespaces and `K43` signature validation (`Q32–Q54`, `K43`), live gRPC `Run` RPC and `GetCapabilities` check, live `DEFINE API` + loopback `ApiClient` HTTP round-trips (`Q31`), Milestone 3's live migration matrix (`M01–M08`, `K07–K08`, `K10`, `K15–K30`, including `allow_shared_prune`) and SurrealKV restart persistence (`M3`), Milestone 4's full live project, CLI, codegen, watch, rollout CLI (`K17`, `K19–K21`, `K28`), project discovery & template precedence (`K03`, `K05`), watch output-loop suppression (`K42`), and multi-actor test runner matrix (`K01–K02`, `K06`, `K09`, `K11–K14`, `K31–K35`, `K37–K39`, `M05–M10`), and Milestone 5's live reactive, multi-target, statement-family, and MCP stdio matrix: gRPC `Subscribe`/`Kill`, `ServerCaps.live_queries`, live-filter refusal (`@@`/`<|`), concurrent subscriptions, forced TCP disconnect/reconnect resync, bounded `LiveQueue` overflow, and permission boundaries (`C16–C18`), two-principal `QueryStore` isolation (`Direct`/`Refetch`), optimistic `TableWriter` rollback, and `UnknownCommit`-safe `Outbox` over loopback `commit_relay` (`C19–C22`), multi-target `sync`/`seed` preflight-before-connect and `--keep-going` partial reporting (`K04`), statement families (`execute_pipeline`, `execute_bulk` with real live MVCC conflict retry and zero `UnknownCommit` retry, `execute_stream_decode` preserving `WriteState.Committed`, live `watch_query`, and `K41` tracking-key parity against `migrate_seed`, `K36`/`K41`/`K43–K44`), and compiled `./build/claret mcp` end-to-end stdio tool calls, confirmation gates, redaction, and JSON-RPC stdout purity (`K40`).

For real container stop/restart durability on persistent `surrealkv:///data/db`, run:

```sh
blood run scripts/blood/live_persistent.blood
```

It mounts a labeled temporary Docker volume (`claret.persistent=1`), starts and stops 3 fresh SurrealDB `4.1.5` containers (`--deny-net`, loopback-only, random credentials), and verifies revision-CAS metadata, seeds, active rollout state, completion, terminal rollback refusal, and live rows survive every restart before tearing down containers and volume via `defer`.

### Differential comparison & pinned benchmarks

Reproduce Milestone 6's live side-by-side differential comparisons against Surqlize Effect (`fd11d7bcb14d`), SurrealKit (`606b3a029a55`), and `effect-surrealkit` (`606b3a029a55`) plus the pinned Blood `0.0.28` benchmark suite on disposable loopback SurrealDB `4.1.5` containers (`-- --check` and `-- --offline` run without Docker):

```sh
blood run scripts/blood/compare_differential.blood -- --with-ref-suites --with-surrealkit --with-effect-surrealkit
blood run scripts/blood/bench_claret.blood -- --with-surqlize
```

See [docs/comparison-report.md](docs/comparison-report.md) for the complete verified 135-group inventory (**`0` `Ref Skipped`, `0` offline-only native groups, `0` purely open external host groups**: `107` `Match`, `18` `DocumentedDivergence`, `0` `NativeVerified (Ref Skipped)`, `8` `External Host Verified`, `2` `Partial (Embedded Engine Open)`), all **14/14** live Surqlize differential scenarios (`D01–D14`, `10` `Match`, `4` `DocumentedDivergence`, `0` unexpected mismatches), all **10/10** live SurrealKit differential scenarios (`S01–S10` against `claret-ref-surrealkit:606b3a029a55`, `4` `Match`, `6` `DocumentedDivergence`, `0` unexpected mismatches, including byte-for-byte `S05` core & `DEFINE FUNCTION` `semanticDigest` parity), all **3/3** live `effect-surrealkit` differential scenarios (`E01–E03`, `2` `Match`, `1` `DocumentedDivergence`, `0` unexpected mismatches), upstream reference suite counts on `4.1.5` (Surqlize `1545/0/0` unit, `685/21/2` integration; `effect-surrealkit` `18/18` Vitest suites: `378` pass, `0` fail, `2` HTTP-only skips), and all **36 Claret (`Blood 0.0.28`) + 17 Surqlize** pinned benchmark scenarios.

### External non-Blood host adapters (outside `workspace.blood`)

Optional host adapters live strictly under `adapters/` with zero effect on `workspace.blood`, `lib/`, or `cli/`:

- **TypeScript / JavaScript ([`adapters/ts/`](adapters/ts/README.md)):** `@claret/adapters` implementing `C22` (`indexedDbStorage`), `C23–C26` (React, Solid, Vue, Svelte), `M09` (`.ts` schema host), `K42` (Vite plugin), and `K45` (TypeScript 7.1 `contentMappers`, `surqlBunPlugin`, Node ESM `.surql` loader) — verified with `bun run type-check` (`0` errors) and `bun test` (`54/54` tests, `426` assertions).
- **Rust proc-macros ([`adapters/rust/`](adapters/rust/README.md)):** Zero-dependency `claret-embed-core` + `claret-macros` (`#![forbid(unsafe_code)]`, pure `std` + `proc_macro`) implementing `K41` (`normalize_embedded_tracking_key`, `embed_schema!`, `embed_seed!`) — verified offline with `cargo test` (`12/12` tests + `22` compile-fail checks, `0` warnings).

### Full-stack example app & live TypeScript host bridge (`examples/todo_app/`)

Run the end-to-end Blood `0.0.28` + SurrealDB `4.1.5` example application (`migrate_sync`, `SessionPool`, generated `todo_models`, transactional CRUD, `fn::*`, `LiveSubscription`, `StoreRegistry`, and `Outbox`) plus the loopback HTTP/1.1 JSON host bridge wired live to `@claret/adapters` ([`examples/todo_app/README.md`](examples/todo_app/README.md)):

```sh
blood run scripts/blood/verify_example_app.blood -- --check
blood run scripts/blood/verify_example_app.blood
```

<details>
<summary>Manual Docker setup and CLI environment variables</summary>

Build the CLI first using [Try it](#try-it). Run this block in one terminal with a local Docker context and a working loopback port forward.

```sh
(
  set -eu
  export SURREAL_USER=root
  SURREAL_PASS="$(openssl rand -hex 24)"
  export SURREAL_PASS
  image=surrealdb/surrealdb@sha256:e6be8b4861a993cf2a6214723540c090716efb95c205e8be10904d56327467dc
  fixture="$(docker run --rm --detach --memory 512m --publish 127.0.0.1::8000 \
    --env SURREAL_USER --env SURREAL_PASS "$image" start --bind 0.0.0.0:8000 \
    --no-banner --log error memory --deny-net)"
  trap 'docker stop "$fixture" >/dev/null' EXIT
  SURREALDB_PORT="$(docker port "$fixture" 8000/tcp | cut -d : -f 2)"
  export SURREALDB_PORT SURREALDB_USER="$SURREAL_USER" SURREALDB_PASSWORD="$SURREAL_PASS"
  export SURREALDB_NAMESPACE=claret_local SURREALDB_NAME="dev_claret_smoke_$(openssl rand -hex 6)"
  curl -fsS --retry 6 --retry-connrefused "http://127.0.0.1:$SURREALDB_PORT/version"
  ./build/claret query 'RETURN $name;' '{"name":"native blood"}'
  CLARET_INTEGRATION=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --all-errors
)
```

The CLI requires a database name beginning with `dev_`. The test requires `dev_claret_smoke_`. Review the SQL first because `query` can write or switch database context. Keep the server on loopback and use a fresh database. If Colima cannot reach the published port, use the fixture above.

</details>

## Handoff status

| Area | Available now | Still open |
| --- | --- | --- |
| [Client](lib/client.blood) | Native Blood gRPC + Protobuf sessions (`pkg/grpc` + `pkg/proto`, `surrealdb-protocol` `v0.15.0`) as Claret's sole lossless RPC transport (with fail-closed `ArrowBatch` guard), `EndpointConfig`, multi-principal `AuthSpec` (root/NS/DB/bearer/record/token) and token lifecycle, `Session.fork`, reset-verified concurrent `SessionPool` (`pkg/pool`), `pkg/decimal` and full lossless `claret.Value` / `ToValue` / `FromValue` / `ObjectReader` / `Nullable<T>` / `Ref<Table>` codecs, per-statement `ExecutionReport`, atomic `batch`, typed gRPC `Run` RPC (`Session.run_function`, `run_function_typed`, `run_schema_fn`, `QueryExecutor.run_function`), streaming gRPC backup/restore (`Session.export_surql` with `max_bytes` + BLAKE3 verification, `Session.import_surql`), schema-validated loopback HTTP `/api` client ([`lib/api.blood`](lib/api.blood)), native gRPC `Subscribe`/`Kill` live queries (`ServerCaps.live_queries`, `LiveQuery`, `LiveSubscription` on dedicated forked channels with bounded `LiveQueue`, cursor tracking, and managed reconnect, [`lib/live.blood`](lib/live.blood)), request deadlines/cancellation, `retry_on_conflict`, linear/scoped interactive transactions and phase-aware redacted `DbError` (`WriteState`) | Arrow columnar decoding deferred until advertised by SurrealDB (`4.1.5` does not advertise `CAPABILITY_COLUMNAR_RESULTS`); production TLS/crypto audit (Blood `0.0.28` TLS/crypto pre-alpha) |
| [ORM](QUERY.md) | Lossless `ToValue`/`FromValue` query builders (`PatchOp`, strict `Option<T>` vs `Nullable<T>`, `Ref<Table>`), complete `Expr` predicate algebra and structured lossless `ObjectFilter` (`Select`/`Write.where_object`), all 23 typed SurrealQL function namespaces ([`lib/functions.blood`](lib/functions.blood), `Q32–Q54`) and `K43` signature registry (`validate_builtin_call`), unified `TypeSpec` IR & field flattening, `TableSchema`/`FnSchema`/`Orm` registry, strictly redacted pre-dispatch runtime validation (`safe_parse_table`, per-verb write matrix, multi-row `INSERT` batch refusal), phantom-typed `Field`/`LinkField`/`TypedSelect`/`TypedWrite`/`TypedInsert`, principal-scoped reactive `StoreRegistry`/`QueryStore<T>` (`Direct`/`Refetch`), optimistic `TableWriter`/`apply_overlay`, `UnknownCommit`-safe `Outbox` (`OutboxStorageMem`/`OutboxStorageFile`, [`lib/store.blood`](lib/store.blood)), statement families (`execute_pipeline`, `execute_bulk`, `execute_stream_decode`, `watch_query` + `FakeLiveSource`, [`lib/families.blood`](lib/families.blood)), and `QueryExecutor` (`LiveSession` + zero-socket `FakeExecutor`) | Verified external JS/TS UI adapters (`C23–C26` React/Solid/Vue/Svelte) & browser `indexedDbStorage` (`C22`) ship outside `workspace.blood` in [`adapters/ts/`](adapters/ts/README.md) ([`docs/adapters-m5.md`](docs/adapters-m5.md)) |
| [Schema](SCHEMA.md) | SurrealQL parser & `TypeSpec` IR, hardened `schema_review_snapshot` secret/escape/redaction guard, canonical DDL equivalence & secret redaction ([`lib/canonical.blood`](lib/canonical.blood)), fail-closed live `INFO` catalog & migration-progress introspection ([`lib/introspect.blood`](lib/introspect.blood)), dependency-ordered `diff_catalogs` with confirmed safe renames and `MIGRATE EXISTING ROWS` ledger/index guards ([`lib/diff.blood`](lib/diff.blood)), typed `Q29`/`Q31` entity builders, upgraded `file:line:col` `schema_check`, RFC 8785 Schema Document v1/v2 (`compile_schema_doc_v2_static` / `compile_schema_doc_v2_from_observed`, [`lib/schema_doc.blood`](lib/schema_doc.blood)), Protocol 1 external emitter validator & `.surrealkit-emit.json` ownership sync, authored `.surql` scope analysis & pinned statements ([`lib/statements.blood`](lib/statements.blood)), `K41` embedded tracking-key normalizer (`normalize_embedded_tracking_key`), compiled phantom-typed Blood/TS/JSON `typegen` (`--from`/`--check`/`--strict`), live `INFO FOR DB/TABLE STRUCTURE` drift (`verify_drift`), and rolled-back statement verification (`verify_statements_live`) | Verified external adapters ship outside `workspace.blood` (`embed_schema!`/`embed_seed!` in [`adapters/rust/`](adapters/rust/README.md), Vite plugin `K42` & TS/Bun/Node `.surql` loaders `K45` in [`adapters/ts/`](adapters/ts/README.md)); embedded Rust `4.0.0` `mem://` engine (`K31`/`K41`) remains open |
| [Rollouts](ROLLOUT.md) | Compile-time separated `ReviewPlan` previews, guarded `RolloutState` transitions, durable `_claret_rollout` revision-CAS migration engine ([`lib/migrate.blood`](lib/migrate.blood), including folder-relative POSIX seed tracking keys), `compat_status` & confirmation-gated `compat_raise` ([`lib/compat.blood`](lib/compat.blood)), `surrealkit.toml` discovery, module DAG & multi-target selection with pre-connect preflight & `--keep-going` partial reporting ([`lib/project.blood`](lib/project.blood), [`lib/scaffold.blood`](lib/scaffold.blood)), declarative multi-actor TOML test runner (`lib/tester.blood`, `K37–K39`), persistent SurrealKV restart verification ([`scripts/blood/live_persistent.blood`](scripts/blood/live_persistent.blood)), and read-only Surqlize/SurrealKit DB readers + `pkg/toml` manifest lint/freeze/discard ([`lib/compat_readers.blood`](lib/compat_readers.blood)) | Embedded Rust `4.0.0` `mem://` engine (`K31`/`K41`) remains open outside `workspace.blood` (all 35 Rust `surrealkit` CLI groups empirically compared live in `S01–S10` and all 7 `effect-surrealkit` groups empirically closed via `E01–E03` + `18/18` Vitest suites; see [`docs/comparison-report.md`](docs/comparison-report.md)) |
| [Comparison & Benchmarks](docs/comparison-report.md) | Complete verified 135-group comparison report (`0` `Ref Skipped`, `0` offline-only native groups, `0` purely open external host groups: `107` `Match`, `18` `DocumentedDivergence`, `0` `NativeVerified (Ref Skipped)`, `8` `External Host Verified`, `2` `Partial (Embedded Engine Open)`), reproducible 14-scenario live Surqlize (`D01–D14`, `14/14` passing) + 10-scenario live SurrealKit (`S01–S10`, `10/10` passing against `claret-ref-surrealkit:606b3a029a55`) + 3-scenario live `effect-surrealkit` (`E01–E03`, `3/3` passing + `18/18` Vitest suites) differential harness ([`scripts/blood/compare_differential.blood`](scripts/blood/compare_differential.blood), `0` unexpected mismatches), and reproducible 36-scenario Claret (`Blood 0.0.28`) + 17-scenario Surqlize pinned benchmark harness ([`scripts/blood/bench_claret.blood`](scripts/blood/bench_claret.blood)) | Embedded Rust `4.0.0` `mem://` engine (`K31`/`K41`) remains open outside `workspace.blood` |
| [CLI](cli/main.blood) | Full SurrealKit & Surqlize CLI: `--version`, `--json` stdout purity + 10-key stderr error envelope, `0`/`2`/`1` exits, all auth modes & timeouts (`K01–K02`), `init`, `setup` & `compat` single-target guards, multi-target `sync`/`seed` (`--all`, `--keep-going`, JSON/human `MultiTargetBatchReport`, preflight-before-connect, `K04`), `sync --watch` over `pkg/watch` (`>= 250 ms` debounce, configured `ignored_dirs` output-loop suppression, `K09`/`K42`), `apply`, `status`, `compat status\|raise`, `rollout baseline\|plan\|lint\|freeze\|start\|complete\|rollback\|status\|up\|repair\|discard`, `compile`, `typegen` (positional, `--from`, live, external Protocol 1 emitters), `statements check\|pin`, `test` (TOML suites + isolated `--exec` host adapter), native Blood 21-tool `claret mcp` stdio server (`pkg/mcp` strictly in `cli/`, 4 prompts, 6 redacted `surrealkit://` resource families, 4 templates, mandatory `confirm` gates, JSON-RPC stdout purity, [`cli/mcp_server.blood`](cli/mcp_server.blood), `K40`), `check`, `plan`, `query`, and separate `claret surqlize init\|validate\|plan\|diff\|migrate\|status\|rollback\|config` (`M05–M10`) | Verified `.ts` schema host (`M09`) and Node/Vite/browser host adapters ship outside `workspace.blood` in [`adapters/ts/`](adapters/ts/README.md) ([`docs/adapters-m5.md`](docs/adapters-m5.md)) |

**Write safety.** Write potential propagates automatically through `custom`, `fn::*`/`http::*` calls, `trusted_expression` and subqueries (`writes = true`; hand-constructed `Statement` defaults to `writes = true`, while `trusted_read_expression` marks audited read-only SQL). If a write or `COMMIT` returns `DbError` with `kind: .UnknownCommit` (`write_state: .Unknown`), reconcile state from a fresh session before retrying. Blood’s pre-alpha TLS and crypto remain unaudited.

### Verification

```sh
blood run scripts/blood/verify_offline.blood
./build/claret --help
```

The [offline check](scripts/blood/README.md) verifies `.proto` checksums, frozen `check`, `lint`, `live_smoke.blood -- --check`, `live_persistent.blood -- --check`, `bench_claret.blood -- --check`, `compare_differential.blood -- --check`, offline tests, CLI build, `verify_typegen.blood` (generated Blood compile + 0 lint findings + 5 negative compile-fail fixtures), `verify_preview.blood` safety probes, and `--help`. On Blood `0.0.28`, the offline run exited 0 with `ok: 0 lint findings` repo-wide, 8/8 compiled Blood typegen & negative compile-fail checks passing, 11/11 preview safety probes passing, 450 passes and 43 expected live skips (`493` total). The VM fuzz sweep (`--engine vm --seeds 0:64 -k "fuzz"`) passed 5/5 suites (`320` cases). The disposable live run against a fresh SurrealDB 4.1.5 server (`BLOOD_NO_VERDICT_CACHE=1 blood run scripts/blood/live_smoke.blood`) exited 0 with all 493 tests passing (`0` failed, `0` skipped, `0` refused), `blood run scripts/blood/live_persistent.blood` exited 0 across 3 real SurrealKV (`surrealkv:///data/db`) container lifetimes, and `blood run scripts/blood/verify_example_app.blood` exited 0 verifying the full-stack Blood `todo_app` + live TypeScript host bridge (`@claret/adapters`) with zero residual containers or Docker volumes.

See the [project brief](PROJECT_BRIEF.md), [delivery plan](PLAN.md), [comparison & benchmark report](docs/comparison-report.md), [external adapter contracts](docs/adapters-m5.md), [verification baseline](docs/baseline.md) and [reference sources](references/README.md) for the Milestone 6, Milestone 5, Milestone 4, Milestone 3, Milestone 2c, Milestone 2b, Milestone 2a, and Milestone 1 exit demonstrations and remaining external-host boundaries.

## License

Dual-licensed under your choice of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
