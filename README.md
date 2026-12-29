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

Find Ada’s score with the [example schema](examples/schema.surql). This excerpt uses an open session `s` and the `DemoRow` type from the [runnable example](cli/integration_tests.blood).

```blood
let name = claret.field<str>("name")?
let score = claret.field<i64>("score")?

let query = claret.select("person")?
    .where(name.eq("Ada"))
    .project([name.erase(), score.erase()])
    .build()?

let rows = s.fetch<Vec<DemoRow>>(query)?
```

Claret puts the value `"Ada"` in `query.vars` under `q0`. Here’s the complete text in `query.sql`.

```sql
SELECT `name`, `score` FROM `person` WHERE (`name` = $q0)
```

The [client](lib/client.blood) decodes each row into `name: str` and `score: i64` using `@derive(std.Json)`. Open the session with `claret.connect_local` and register `defer s.close()` immediately.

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
./build/claret typegen examples/schema.surql blood
./build/claret typegen examples/schema.surql ts
./build/claret typegen examples/schema.surql json
```

All three read the same schema. The Blood model includes a record ID, a string name and an integer score. TypeScript uses the SurrealDB SDK’s `RecordId`. JSON preserves the field metadata.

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

The [integration suite](cli/integration_tests.blood) runs 13 isolated per-case database tests covering connection guards and `--deny-net` egress refusal, multi-principal scoped auth/token lifecycle/permissions/introspection (`C02`, `Q28`, `Q50`), session isolation/forking and concurrent reset-verified `SessionPool` (`C03`), hostile strings and full lossless `claret.Value` fidelity plus `ObjectReader` presence (`C05`, `C10`, `C11`, `Q01`), multi-statement vs. atomic `batch` accounting, decode-after-write and request cancellation/timeouts, stored writes and enforced graph relations, interactive gRPC transactions, real MVCC write conflicts, and lost `CommitTransaction` / writing-`SELECT` replies through a loopback gRPC fault proxy.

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
| [Client](lib/client.blood) | Native Blood gRPC + Protobuf sessions (`pkg/grpc` + `pkg/proto`, `surrealdb-protocol` `v0.15.0`), `EndpointConfig`, multi-principal `AuthSpec` (root/NS/DB/bearer/record/token) and token lifecycle, `Session.fork`, reset-verified concurrent `SessionPool` (`pkg/pool`), `pkg/decimal` and full lossless `claret.Value` / `ToValue` / `FromValue` / `ObjectReader` codecs, per-statement `ExecutionReport`, atomic `batch`, request deadlines/cancellation, `retry_on_conflict`, linear/scoped interactive transactions and phase-aware redacted `DbError` (`WriteState`) | Optional HTTP `/api`, WebSocket+CBOR v2 and Arrow transports, typed `Run` RPC wrapper and live `Subscribe` queries (M2c / M5) |
| [ORM](QUERY.md) | Immutable builders, conservative `may_write` propagation, lossless `param_value`, `SET` accumulation/`UNSET` folding, `CREATE MERGE`/`PATCH`/`REPLACE`, table-wide bulk-write guard, enforced relations and bidirectional traversal | Schema-derived field checks, result inference and broader `SELECT`/FTS/vector live coverage |
| [Schema](SCHEMA.md) | SurrealQL parser, hardened `schema_review_snapshot` secret/escape/redaction guard, Blood definitions, diagnostics and offline generation | Full grammar, live `INFO` catalog comparison and watch mode |
| [Rollouts](ROLLOUT.md) | Compile-time separated `ReviewPlan` previews, guarded `RolloutState` transitions, module ordering, rollback, repair and drift checks | Durable on-DB execution, persistent-engine recovery and project commands |
| [CLI](cli/main.blood) | `check`, `typegen`, secret-guarded `plan`, pre-validated gRPC `query` | Applying migrations and managing multiple targets |

**Write safety.** Write potential propagates automatically through `custom`, `fn::*`/`http::*` calls, `trusted_expression` and subqueries (`writes = true`; hand-constructed `Statement` defaults to `writes = true`, while `trusted_read_expression` marks audited read-only SQL). If a write or `COMMIT` returns `DbError` with `kind: .UnknownCommit` (`write_state: .Unknown`), reconcile state from a fresh session before retrying. Blood’s pre-alpha TLS and crypto remain unaudited.

### Verification

```sh
blood run scripts/blood/verify_offline.blood
./build/claret --help
```

The [offline check](scripts/blood/README.md) verifies `.proto` checksums, frozen `check`, `lint`, `live_smoke.blood -- --check`, offline tests, CLI build, `verify_preview.blood` safety probes and `--help`. The Milestone 2a offline run exited 0 with 0 lint errors/warnings (2 `swappable_str_params` advice notices in `lib/auth.blood`), 11/11 preview safety probes passing, 122 passes and 13 expected live skips (`135` total). The VM fuzz sweep (`--engine vm --seeds 0:64 -k "fuzz"`) passed 3/3 suites (`192` cases). Disposable live runs against fresh SurrealDB 4.1.5 servers (`BLOOD_NO_VERDICT_CACHE=1`) exited 0 with all 135 tests passing (`0` failed, `0` skipped, `0` refused).

See the [project brief](PROJECT_BRIEF.md), [delivery plan](PLAN.md), [verification baseline](docs/baseline.md) and [reference sources](references/README.md) for the Milestone 2a and Milestone 1 exit demonstrations and remaining Surqlize and SurrealKit comparisons.

## License

Dual-licensed under your choice of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
