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

Build a typed query in Blood, inspect the SurrealQL it produces and fetch rows over a local WebSocket. The same [library](lib/) powers the `claret` CLI, so you can check a query, generate models and preview schema changes before starting a database.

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

> [!WARNING]
> Use fictional inputs. `claret plan` prints definitions from **both** files, including any inline access keys or user credentials.

```sh
./build/claret plan demo examples/before.surql examples/schema.surql
```

Compare the two snapshots in the JSON output. The `after` catalog adds `name`, `score` and the unique `by_name` index to `person`. The [planner](ROLLOUT.md) leaves the database untouched.

## Disposable live test

With Docker running locally, try the full round trip.

```sh
blood run scripts/blood/live_smoke.blood
```

The [fixture](scripts/blood/live_smoke.blood) starts SurrealDB 4.1.5 in memory on loopback with a random password and outbound connections disabled. It verifies the server version, runs a bound CLI query and disables Blood’s verdict cache for the test run. It closes the temporary Colima forward if one was needed and stops the container on exit.

The [integration test](cli/integration_tests.blood) stores a name containing a quote, a semicolon and SQL text. It reads the name back unchanged, checks that an aborted delete left the row intact, then deletes it and confirms it’s gone.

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
| [Client](lib/client.blood) | Local JSON WebSocket sessions, bound requests and typed decoding | Scoped sign-in, lossless codecs, pooling, reconnect and live queries |
| [ORM](QUERY.md) | Immutable builders, typed comparisons, CRUD, relations and graph traversal | Schema-derived field checks, result inference and broader server coverage |
| [Schema](SCHEMA.md) | SurrealQL parser, Blood definitions, diagnostics and offline generation | Full grammar, live catalog comparison and watch mode |
| [Rollouts](ROLLOUT.md) | Snapshot plans, module ordering and in-memory transitions for rollback, repair and drift checks | Durable execution, recovery and project commands |
| [CLI](cli/main.blood) | `check`, `typegen`, `plan`, `query` | Applying migrations and managing multiple targets |

**Write safety.** A `SELECT` that calls a function with side effects needs `writes = true` on the statement. If a write returns `DbError.UnknownCommit`, check the result from a fresh session before retrying. Blood’s pre-alpha TLS and crypto remain unaudited.

### Verification

```sh
blood run scripts/blood/verify_offline.blood
./build/claret --help
```

The [offline check](scripts/blood/README.md) runs frozen checks, lint and tests, then builds the CLI. The Claret verification run exited 0 with zero lint findings, 29 passes and one expected live skip. The disposable run exited 0 with all 30 tests passing, including the one database test.

See the [project brief](PROJECT_BRIEF.md), [delivery plan](PLAN.md), [original baseline](docs/baseline.md) and [reference sources](references/README.md) for the remaining Surqlize and SurrealKit comparisons.
