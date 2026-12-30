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
  <a href="#disposable-live-test">Live test</a> ·
  <a href="assets/README.md">Artwork</a>
</p>

Build a typed query in Blood, inspect the SurrealQL it produces and fetch rows over native Blood gRPC + Protobuf (`pkg/grpc` + `pkg/proto`). The same [library](lib/) powers the `claret` CLI, so you can check a query, generate models and preview schema changes before starting a database.

**Local development preview** · Blood 0.0.25 · SurrealDB 4.1.5 · Fictional data only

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

You need **Blood 0.0.25**, **Clang 16+** and Git. Run these commands from the repository root. The first fetch needs access to the official Blood repository.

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

All three read the same unified `TypeSpec` / `Orm` schema model. The Blood emitter generates lint-clean native Blood `0.0.25` modules with table markers, lossless `ToValue`/`FromValue` row structs (using `ObjectReader`, `Ref<Table>`, `Nullable<T>`, and direct `decimal.Decimal` where needed), `Create`/`Patch` input structs (`FieldPresence<T>` on defaulted/nullable fields), phantom-typed `Field` and `LinkField` accessors, embedded `TableSchema` / `orm()`, and typed `DEFINE FUNCTION` helpers. TypeScript uses the SurrealDB SDK’s `RecordId`. JSON preserves field metadata.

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

The [integration suite](cli/integration_tests.blood) runs 24 isolated per-case database tests covering connection guards and `--deny-net` egress refusal, multi-principal scoped auth/token lifecycle/permissions/introspection (`C02`, `Q28`, `Q50`), session isolation/forking and concurrent reset-verified `SessionPool` (`C03`), hostile strings and full lossless `claret.Value` fidelity plus `ObjectReader` presence (`C05`, `C10`, `C11`, `Q01`), multi-statement vs. atomic `batch` accounting, decode-after-write and request cancellation/timeouts, stored writes and enforced graph relations, interactive gRPC transactions, real MVCC write conflicts, lost `CommitTransaction` / writing-`SELECT` replies through a loopback gRPC fault proxy, Milestone 2b's compiled Blood generated models (`Q20`, `Q25`), scalar/composite round-trips and pre-dispatch batch refusal (`Q21–Q23`), defaults/`DEFAULT ALWAYS`/`READONLY`/`COMPUTED` fields (`Q24`), flattened DDL/indexes/events/entities (`Q26–Q27`, `Q29`), typed `DEFINE FUNCTION` (`Q30`), and live `INFO FOR DB/TABLE STRUCTURE` drift, rolled-back statement verification, and `QueryExecutor.LiveSession` teardown (`K44`), plus Milestone 2c's full live matrix for extended `SELECT` filters/`ObjectFilter`/sorting/grouping/`SPLIT`/`FETCH`/subqueries/index hints/`EXPLAIN`/`TIMEOUT` (`Q12–Q17`), recursive graph traversals and shortest paths (`Q19`), all 23 typed SurrealQL function namespaces and `K43` signature validation (`Q32–Q54`, `K43`), live gRPC `Run` RPC and `GetCapabilities` check, and live `DEFINE API` + loopback `ApiClient` HTTP round-trips (`Q31`).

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
| [Client](lib/client.blood) | Native Blood gRPC + Protobuf sessions (`pkg/grpc` + `pkg/proto`, `surrealdb-protocol` `v0.15.0`) as Claret's sole lossless RPC transport (with fail-closed `ArrowBatch` guard), `EndpointConfig`, multi-principal `AuthSpec` (root/NS/DB/bearer/record/token) and token lifecycle, `Session.fork`, reset-verified concurrent `SessionPool` (`pkg/pool`), `pkg/decimal` and full lossless `claret.Value` / `ToValue` / `FromValue` / `ObjectReader` / `Nullable<T>` / `Ref<Table>` codecs, per-statement `ExecutionReport`, atomic `batch`, typed gRPC `Run` RPC (`Session.run_function`, `run_function_typed`, `run_schema_fn`, `QueryExecutor.run_function`), schema-validated loopback HTTP `/api` client ([`lib/api.blood`](lib/api.blood)), request deadlines/cancellation, `retry_on_conflict`, linear/scoped interactive transactions and phase-aware redacted `DbError` (`WriteState`) | Live `Subscribe` query streams (M5); Arrow columnar decoding deferred until advertised by SurrealDB (`4.1.5` does not advertise `CAPABILITY_COLUMNAR_RESULTS`) |
| [ORM](QUERY.md) | Lossless `ToValue`/`FromValue` query builders (`PatchOp`, strict `Option<T>` vs `Nullable<T>`, `Ref<Table>`), complete `Expr` predicate algebra and structured lossless `ObjectFilter` (`Select`/`Write.where_object`), all 23 typed SurrealQL function namespaces ([`lib/functions.blood`](lib/functions.blood), `Q32–Q54`) and `K43` signature registry (`validate_builtin_call`), unified `TypeSpec` IR & field flattening, `TableSchema`/`FnSchema`/`Orm` registry, strictly redacted pre-dispatch runtime validation (`safe_parse_table`, per-verb write matrix, multi-row `INSERT` batch refusal), phantom-typed `Field`/`LinkField`/`TypedSelect`/`TypedWrite`/`TypedInsert`, and `QueryExecutor` (`LiveSession` + zero-socket `FakeExecutor`) | Live subscription streams and framework/reactive adapters (M5) |
| [Schema](SCHEMA.md) | SurrealQL parser & `TypeSpec` IR, hardened `schema_review_snapshot` secret/escape/redaction guard, typed `Q29`/`Q31` entity builders (`ANALYZER`, `PARAM`, `SEQUENCE`, `CONFIG`, `ACCESS`, `schema_api`), upgraded dotted/link/protected-field `schema_check`, compiled phantom-typed Blood `typegen` (with compile-fail harness), live `INFO FOR DB/TABLE STRUCTURE` drift (`verify_drift`) and rolled-back statement verification (`verify_statements_live`) | Persistent-engine migrations, SurrealKit TOML project config/sync/watch mode, and declarative TOML test runner (M3 / M4) |
| [Rollouts](ROLLOUT.md) | Compile-time separated `ReviewPlan` previews, guarded `RolloutState` transitions, module ordering, rollback, repair and drift checks | Durable on-DB execution, persistent-engine recovery and project commands |
| [CLI](cli/main.blood) | `check`, `typegen` (`blood\|json\|ts`, `--namespace`), secret-guarded `plan`, pre-validated gRPC `query` | Applying migrations and managing multiple targets |

**Write safety.** Write potential propagates automatically through `custom`, `fn::*`/`http::*` calls, `trusted_expression` and subqueries (`writes = true`; hand-constructed `Statement` defaults to `writes = true`, while `trusted_read_expression` marks audited read-only SQL). If a write or `COMMIT` returns `DbError` with `kind: .UnknownCommit` (`write_state: .Unknown`), reconcile state from a fresh session before retrying. Blood’s pre-alpha TLS and crypto remain unaudited.

### Verification

```sh
blood run scripts/blood/verify_offline.blood
./build/claret --help
```

The [offline check](scripts/blood/README.md) verifies `.proto` checksums, frozen `check`, `lint`, `live_smoke.blood -- --check`, offline tests, CLI build, `verify_typegen.blood` (generated Blood compile + 0 lint findings + 5 negative compile-fail fixtures), `verify_preview.blood` safety probes, and `--help`. The Milestone 2c offline run exited 0 with 0 lint errors/warnings (5 pre-existing advice notices: 2 `swappable_str_params` in `lib/auth.blood`, 3 `bool_param_flag` in `lib/validate.blood`), 0 dead definitions across all M2c modules, 8/8 compiled Blood typegen & negative compile-fail checks passing, 11/11 preview safety probes passing, 218 passes and 24 expected live skips (`242` total). The VM fuzz sweep (`--engine vm --seeds 0:64 -k "fuzz"`) passed 4/4 suites (`256` cases). Two consecutive disposable live runs against fresh SurrealDB 4.1.5 servers (`BLOOD_NO_VERDICT_CACHE=1`) exited 0 with all 242 tests passing (`0` failed, `0` skipped, `0` refused).

See the [project brief](PROJECT_BRIEF.md), [delivery plan](PLAN.md), [verification baseline](docs/baseline.md) and [reference sources](references/README.md) for the Milestone 2c, Milestone 2b, Milestone 2a, and Milestone 1 exit demonstrations and remaining Surqlize and SurrealKit comparisons.

## License

Dual-licensed under your choice of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
