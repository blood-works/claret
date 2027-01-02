<h1 align="center">
  <a href="assets/README.md">
    <img src="assets/claret-github.png" width="100%" alt="Claret — Native Blood client, typed ORM, schema/rollout toolkit, and MCP server for SurrealDB 4.">
  </a>
</h1>

<p align="center">
  <a href="https://blood.so/project/ivkit--claret/?utm_source=github&utm_medium=badge"><img src="https://blood.so/badges/ivkit--claret.svg" alt="Listed on blood.so"></a>
  <img src="https://img.shields.io/badge/Blood-0.0.28-9b111e" alt="Blood 0.0.28">
  <img src="https://img.shields.io/badge/SurrealDB-4.1.5-ff00a0" alt="SurrealDB 4.1.5">
  <a href="#license"><img src="https://img.shields.io/badge/License-MIT%20OR%20Apache--2.0-blue.svg" alt="License: MIT OR Apache-2.0"></a>
</p>

<p align="center">
  <a href="#why-claret">Why Claret</a> ·
  <a href="#how-to-install">Install</a> ·
  <a href="#examples">Examples</a> ·
  <a href="#cli-and-mcp-server">CLI &amp; MCP</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#limitations-and-safety">Safety &amp; Limits</a> ·
  <a href="#verification">Verification</a> ·
  <a href="#license">License</a>
</p>

**Claret** is the complete native [Blood](https://github.com/anomalyco/blood) toolkit for **SurrealDB 4** — a lossless gRPC + Protobuf client, phantom-typed ORM, 23 typed SurrealQL function namespaces, live query engine, principal-scoped reactive store & outbox, durable zero-downtime rollout engine, multi-actor test runner, and a 21-tool stdio MCP server, all backed by one zero-FFI Blood library (`claret`) and thin CLI (`claret_cli`).

Build a typed query in Blood, catch schema and `READONLY`/`COMPUTED` bugs at compile time, preview or execute revision-CAS rollouts, and talk to SurrealDB `4.1.5` over native HTTP/2 gRPC with zero JSON round-trips.

> [!NOTE]
> **Local development preview** · Blood `0.0.28` · SurrealDB `4.1.5` · Dual-licensed `MIT OR Apache-2.0`
> Blood `0.0.28` cryptography and TLS remain pre-alpha and unaudited. Use Claret on local loopback development databases with fictional data until Blood's crypto/TLS stack is audited.

---

## Why Claret?

- **100% Native Blood Core (`lib/`, zero FFI, zero subprocesses):** Speaks SurrealDB's `surrealdb-protocol` `v0.15.0` directly over Blood's first-party `pkg/grpc` and `pkg/proto`. No Node, Bun, Rust, or embedded wrapper runtimes anywhere in `workspace.blood`.
- **Lossless Types on the Wire:** Full 35-variant `claret.Value` preserving scale-exact `pkg/decimal` decimals (keeping trailing scale zeros like `123.4500`), nanosecond `Datetime`, `Duration`, `Uuid`, `RecordId`, `Bytes`, and exact `NONE` vs `NULL` vs absent distinctions via `ToValue`, `FromValue`, `ObjectReader`, `Nullable<T>`, and `Ref<Table>`.
- **Write-Outcome & Redaction Discipline:** Every `DbError` is strictly redacted (`kind`, `phase`, `write_state`, `statement_index` — never SQL, bound values, credentials, or raw server text). Write potential propagates conservatively through expressions, `fn::*`/`http::*`, and subqueries, and ambiguous commits (`DbError.kind == .UnknownCommit`, `write_state == .Unknown`) are never silently retried.
- **Compile-Time Phantom-Typed ORM:** `claret typegen` generates lint-clean Blood `0.0.28` models with table markers, `Field<Table, T, Writable | ReadOnly>`, `LinkField<From, To, Mode>`, `Create`/`Patch` structs (`FieldPresence<T>`), embedded `TableSchema`/`orm()`, and typed `DEFINE FUNCTION` helpers — plus zero-socket unit testing through `QueryExecutor.Fake`.
- **AOT Native Speed:** Pinned on Blood `0.0.28` (`Apple M5 Pro`, `arm64`): **`435 ns`** (`2.30M ops/s`) simple `SELECT` build+render (`4.0×` faster than Surqlize on Bun `1.5.0`), **`679 ns`** (`1.47M ops/s`) multi-hop graph traversal (`6.6×` faster), **`1.09M rows/s`** typed `FromValue` struct decoding, and **`935 µs`** live gRPC `SELECT` round-trips.
- **Empirically Verified Across 135 Parity Groups:** Verified side-by-side against Surqlize Effect (`fd11d7b`), SurrealKit `1.0.0` (`606b3a0`), and `effect-surrealkit` (`606b3a0`) on live SurrealDB `4.1.5`: **`135/135` groups covered** (`0` `Ref Skipped`, `0` offline-only native groups), **`27/27` live differential scenarios** with `0` unexpected mismatches, **`493/493` workspace tests** passing live, and **`ok: 0 lint findings`** repo-wide.
- **One Binary for the Entire Database Lifecycle:** Schema linting, Blood/TS/JSON `typegen`, RFC 8785 Schema Document v2 `compile` (byte-identical `semanticDigest` with SurrealKit), `sync --watch`, durable `_claret_rollout` revision-CAS rollouts with SurrealDB `4.1.5` `MIGRATE EXISTING ROWS` safe renames, declarative multi-actor TOML test suites, `claret surqlize` compatibility commands, and a 21-tool `claret mcp` stdio server for AI agents.

---

## How to install

You need **Blood 0.0.28**, **Clang 16+**, and **Git**.

### Add `claret` as a Blood package

Add `claret` directly from GitHub (`lib/` contains the pure-Blood library manifest with explicit `caps`, zero FFI, and zero `.Env`/`.Stdio` requirements). Preview the required flags and transitive `Grant` entries first:

```sh
blood pkg add github:ivkit/claret@v0.1.0-alpha.5 --path lib --dry-run
```

Or add the `Dep` and transitive `.Blood` `Grant` entries to your `package.blood` (or `grants` in `workspace.blood`):

```blood
Package {
    name: "my_app"
    toolchain: "0.0.28"
    deps: [
        Dep {
            name: "claret"
            source: .Git { url: "https://github.com/ivkit/claret.git", tag: "v0.1.0-alpha.5", path: "lib" }
            caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]
        }
    ]
    grants: [
        Grant { via: ["claret", "grpc"], source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["claret", "http"], source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Grant { via: ["claret", "http", "schedule"], source: .Blood, caps: [.Clock] }
        Grant { via: ["claret", "tls"], source: .Blood, caps: [.Fs] }
        Grant { via: ["claret", "http", "tls.io"], source: .Blood, caps: [.Fs, .Net] }
    ]
}
```

Then lock and verify your workspace:

```sh
blood pkg lock
blood check
blood test
```

> [!TIP]
> Because `claret` (`lib/package.blood`) and `claret_cli` (`cli/package.blood`) are separate workspace members, downstream consumers pulling `--path lib` get only the pure-Blood `claret` library — never `claret_cli`, `pkg/watch`, `pkg/mcp`, or any FFI.

### Build the `claret` CLI from source

Clone the repository and build the native `claret` executable (the first `blood pkg fetch` needs access to the official Blood repository):

```sh
git clone https://github.com/ivkit/claret.git
cd claret
blood pkg fetch
mkdir -p build
blood --frozen build claret_cli.main -o build/claret
./build/claret --help
```

Prebuilt SHA-256 checksummed binaries for `macos-arm64` and `linux-x86_64` are also attached to tagged [GitHub Releases](https://github.com/ivkit/claret/releases).

---

## Generate a native database package

From an empty directory under `packages/`, run `claret init --blood demo.db`.
The generated namespace exports `demo.db.orm()`, `demo.db.ExampleClient.select()`
and `demo.db.ExampleClient.create(...)` immediately. Edit the SurrealQL schema,
then run `claret generate` or use `claret generate --check` in CI.
[Workspace setup, typed operations and migration history](docs/blood-project.md).

## Examples

### 1. Lossless bound queries & `FromValue` decoding

Parameters are always bound separately (`Statement.vars`) — untrusted input is never interpolated into SurrealQL. Row decoding reads lossless `claret.Value` directly without JSON round-trips.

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

pub fn find_person(mut s: claret.Session, target: str) -> Vec<PersonRow>
    needs { std.sys.Net, std.sys.Poll, std.sys.Clock, std.tasks.Tasks }
    fails { claret.QueryError, claret.DbError } {
    let name = claret.field<str>("name")?
    let score = claret.field<i64>("score")?

    let query = claret.select("person")?
        .where(name.eq(target))
        .project([name.erase(), score.erase()])
        .order_by(score, .Desc)
        .limit(10)
        .build()?

    // query.sql  => SELECT `name`, `score` FROM `person` WHERE (`name` = $q0) ORDER BY `score` DESC LIMIT 10
    // query.vars => { "q0": Value.Str(target) }
    s.fetch_value<Vec<PersonRow>>(query)?
}
```

### 2. Phantom-typed ORM, `SessionPool`, and interactive transactions

Generate lint-clean Blood models directly from your `.surql` schema (`examples/todo_app/schema.surql`):

```sh
./build/claret typegen examples/todo_app/schema.surql blood --namespace todo_models
```

Then run schema-validated writes, compile-checked `TypedSelect` / `TypedWrite` queries, typed `DEFINE FUNCTION` calls, and interactive transactions over a reset-verified `SessionPool` (excerpted from [`examples/todo_app/app.blood`](examples/todo_app/app.blood)):

```blood
let pool = claret.SessionPool.new(
    claret.EndpointConfig.local(port),
    claret.PoolMode.ResetOnRelease,
    claret.SessionPoolConfig { max_size: 4 },
)?
defer claret.SessionPool.close(move pool)

let orm = todo_models.orm()?
let alice_ref = claret.Ref.text<todo_models.AccountTable>("alice")?
let task_ref = claret.Ref.text<todo_models.TaskTable>("a1")?

// Pre-dispatch runtime validation + compile-time protection on READONLY/COMPUTED fields
let create_task = orm.build_create(
    "task",
    todo_models.TaskCreate {
        id: .Some(task_ref.clone()),
        owner: alice_ref.clone(),
        title: "Ship Blood SDK",
        notes: .Some("Verify live gRPC"),
        done: .Present(false),
        priority: .Present(2),
    },
)?

let mark_done = claret.TypedWrite
    .update_record<todo_models.TaskTable, todo_models.Task>(task_ref)
    .set([todo_models.TaskTable.done().set(true)])
    .build()?

let alice_tasks = claret.TypedSelect
    .from_table<todo_models.TaskTable, todo_models.Task>()
    .where(todo_models.TaskTable.owner().eq(alice_ref.clone()))
    .order_by(todo_models.TaskTable.id().asc())
    .build()?

pool.with_session(
    .Some(claret.AuthSpec.root(user, password)),
    claret.ScopeSelection { ns: .Some(ns), db: .Some(db) },
    claret.RequestOptions {},
    { mut session =>
        try {
            session.transaction(claret.RequestOptions {}, { mut s, tx =>
                try {
                    let _ = s.scope_execute(tx, create_task)?
                    let _ = s.scope_execute(tx, mark_done)?
                }
            })?
            let open_count = session.run_function_typed<i64>(
                "fn::open_task_count",
                [claret.ToValue.to_value(alice_ref)],
                false,
            )?
            let _ = session.execute(alice_tasks)?
            open_count
        }
    },
)?
```

### 3. Structured `ObjectFilter`, 23 typed function namespaces, and graph traversals

Every SurrealQL function namespace (`string::*`, `array::*`, `math::*`, `time::*`, `duration::*`, `vector::*`, `geo::*`, `crypto::*`, `record::*`, `search::*`, and 13 more) is type-checked at Blood compile time alongside bounded multi-hop graph traversals and shortest paths:

```blood
// Structured lossless ObjectFilter + typed string::* and vector::* builders
let name = claret.field<str>("name")?
let emb = claret.field<Vec<f64>>("embedding")?

let ranked = claret.select("article")?
    .where_object(claret.ObjectFilter.gte("score", 5i64))?
    .project([
        claret.fn_string_uppercase(name).erase(),
        claret.fn_vector_distance_cosine(emb, claret.param<Vec<f64>>([0.2, 0.8, 0.4])).erase(),
    ])
    .limit(20)
    .build()?

// Bounded recursive graph traversal and shortest-path query
let knows = claret.Traversal.begin().then(.Outgoing, "knows", "person")?
let two_hops = claret.evaluate(claret.recurse(knows.clone(), 2, 2)?)
let path = claret.evaluate(claret.shortest(knows, claret.record("person", "ada")?, true)?)
```

### 4. Live gRPC subscriptions & `UnknownCommit`-safe offline outbox

Subscribe directly to SurrealDB `4.1.5` over a forked gRPC channel with bounded queues (`LiveQueue`, explicit `Stale` signaling on overflow, `CancelToken` wakeups, and `defer`-guaranteed `Kill` teardown):

```blood
let control = claret.connect_local(.{ port, ns, db, user, password })?
defer claret.Session.close(move control)

let cancel_src = std.tasks.CancelSource.new()
defer std.tasks.CancelSource.close(move cancel_src)

let live_sub = claret.LiveSubscription.subscribe(
    mut control,
    claret.LiveQuery.table("task"),
    claret.LiveQueueConfig { auto_reconnect: true },
    claret.RequestOptions { timeout_ms: .Some(5_000), cancel: .Some(cancel_src.token()) },
)?
defer {
    let _ = try claret.LiveSubscription.kill(move live_sub, mut control)
}
```

When writing through `claret.Outbox` (`OutboxStorageMem` or atomic symlink-safe `OutboxStorageFile`), any ambiguous `DbError { kind: .UnknownCommit, write_state: .Unknown }` transitions the entry into `NeedsReconciliation` and blocks blind replay until reconciled against a fresh observer (`reconcile_resolved`).

### 5. Durable zero-downtime rollouts in Blood

Run expand/contract rollouts with tamper-evident SHA-256 manifests, live `INFO` drift checks, SurrealDB `4.1.5` `MIGRATE EXISTING ROWS` safe renames, and atomic single-table `_claret_rollout` revision-CAS transactions:

```blood
let before = claret.schema_snapshot("DEFINE TABLE item TYPE NORMAL SCHEMAFULL;")?
let after = claret.schema_snapshot("""
    DEFINE TABLE item TYPE NORMAL SCHEMAFULL;
    DEFINE FIELD label ON TABLE item TYPE option<string>;
""")?
let plan = claret.plan_rollout("001_add_label", before, after, false)?
let manifest = claret.build_durable_manifest(plan)?

// Runs identically over QueryExecutor.LiveSession (live DB) or QueryExecutor.Fake (unit tests)
let _ = claret.migrate_setup("default")?
let _ = claret.migrate_baseline("default", before)?
let (rev_start, _) = claret.migrate_start("default", manifest)?
let (rev_done, _) = claret.migrate_complete("default", "001_add_label", false)?
```

---

## CLI and MCP Server

The `claret` CLI exposes the entire schema, rollout, testing, and AI-agent workflow without requiring a database for offline checks, previews, compilation, or type generation:

```sh
# 1. Static SurrealQL query check against schema (outputs [] when clean)
./build/claret check examples/schema.surql examples/select.surql

# 2. Generate typed Blood, TypeScript, or JSON models from the same unified TypeSpec IR
./build/claret typegen examples/schema.surql blood --namespace demo_models
./build/claret typegen examples/schema.surql ts
./build/claret typegen examples/schema.surql json

# 3. Preview a schema change safely (redacted, non-executable ReviewPlan JSON — zero DB writes)
./build/claret plan demo examples/before.surql examples/schema.surql

# 4. Full SurrealKit-compatible project & rollout workflow
./build/claret init --minimal
./build/claret compile --out database/types/schema.json --check
./build/claret sync --watch --debounce-ms 500
./build/claret rollout plan add_profile
./build/claret rollout start add_profile
./build/claret rollout complete add_profile
./build/claret test --schema-from both --json-out report.json

# 5. Native Blood stdio MCP server (21 tools, 4 prompts, 6 redacted resources, confirm gates)
./build/claret mcp
```

> [!NOTE]
> `claret plan` validates both inputs through `schema_review_snapshot` before writing anything to stdout — refusing `DEFINE`/`ALTER` `ACCESS` or `USER` statements, escape bypasses, invalid string escapes, and `[REDACTED]` / `<redacted>` markers. `claret mcp` keeps stdout 100% pure JSON-RPC 2.0, redacts `.env` and secret-shaped variables, and requires explicit `confirm: true` on destructive tools.

---

## Benchmarks

Pinned on **Blood `0.0.28`** (`Apple M5 Pro`, `Darwin 25.5.0`, `arm64`, `Apple clang 21.0.0`, SurrealDB `4.1.5`) via [`scripts/blood/bench_claret.blood`](scripts/blood/bench_claret.blood) against unmodified Surqlize Effect (`fd11d7b`, `Bun 1.5.0`):

| Workload | Claret (`Blood 0.0.28` `p50`) | Throughput (`p50`) | Reference (`Bun 1.5.0` `p50`) | Notes |
| --- | ---: | ---: | ---: | --- |
| `select: simple (build + render)` | `435 ns` | `2.30M ops/s` | `1.73 µs` | **4.0× faster** median |
| `select: object filter + orderBy` | `2.33 µs` | `428k ops/s` | `6.95 µs` | **3.0× faster** median |
| `deep schema: nested where + return` | `1.90 µs` | `526k ops/s` | `8.58 µs` | **4.5× faster** median |
| `graph: multi-hop traversal in return` | `679 ns` | `1.47M ops/s` | `4.49 µs` | **6.6× faster** median |
| `create: content + return` | `924 ns` | `1.08M ops/s` | `1.62 µs` | **1.8× faster** median |
| `codec: typed FromValue (1,000 × 11 fields)` | `917.3 µs` | `1.09M rows/s` | — | Owned Blood struct materialization |
| `codec: Protobuf round-trip (1,000 × 11)` | `7.41 ms` | `135k rows/s` | — | Full wire encode + decode |
| `live: single bound SELECT + FromValue` | `935 µs` | `1,070 ops/s` | — | Native gRPC over loopback SurrealDB `4.1.5` |
| `live: atomic batch (5 bound writes)` | `1.77 ms` | `2,825 rows/s` | — | 5.1× faster than 5-RPC interactive tx |
| `live: LiveSubscription write → event` | `1.55 ms` | `646 ops/s` | — | Dedicated forked gRPC Subscribe stream |
| `rollout offline: 100 tables (500→600)` | `30.3 ms` | `33.0 ops/s` | — | Full parse + diff + plan + manifest |

**Honest methodology caveats:** On wide `create: 40 fields via set` (`14.76 µs` vs `8.35 µs`) and `insert: 100 rows` (`29.92 µs` vs `4.24 µs`), Surqlize is faster because it stores caller-owned JS references directly, whereas Claret eagerly validates every identifier/value and builds owned wire-typed `claret.Value` trees inside `build()`. See [`docs/comparison-report.md`](docs/comparison-report.md) for all **36 Claret + 17 Surqlize** benchmark scenarios, cold/p95/p99 tails, and full differential parity tables.

---

## Full-Stack Example App & Optional External Adapters

- **Full-stack Blood + TypeScript example ([`examples/todo_app/`](examples/todo_app/README.md)):** End-to-end Blood `0.0.28` consumer (`migrate_sync`, `SessionPool`, generated `todo_models`, transactional CRUD, `fn::open_task_count`, `LiveSubscription`, `StoreRegistry`, `Outbox`) plus a loopback HTTP/1.1 JSON host bridge wired live to `@claret/adapters`.
- **Optional non-Blood host adapters (`adapters/`, strictly outside `workspace.blood`):**
  - **TypeScript / JS ([`adapters/ts/`](adapters/ts/README.md)):** `@claret/adapters` covering `indexedDbStorage` (`C22`), React/Solid/Vue/Svelte stores (`C23–C26`), `.ts` schema host (`M09`), Vite plugin (`K42`), and TS 7.1 / Bun / Node `.surql` loaders (`K45`) — `54/54` tests, `0` `tsc` errors.
  - **Rust proc-macros ([`adapters/rust/`](adapters/rust/README.md)):** Zero-dependency `claret-embed-core` + `claret-macros` (`#![forbid(unsafe_code)]`) implementing `embed_schema!` and `embed_seed!` (`K41`) — `12/12` tests + `22` compile-fail checks, `0` warnings.

---

## Capabilities, Limitations, and Safety

### Blood capability footprint

| Package | Manifest | Direct `.Blood` dependencies | Host capabilities | FFI |
| --- | --- | --- | --- | --- |
| `claret` (library) | [`lib/package.blood`](lib/package.blood) | `grpc`, `http`, `tls`, `proto`, `pool`, `decimal`, `toml`, `regex` | `.Clock`, `.Fs`, `.Net`, `.Process`, `.Random`, `.Scheduler` (transitive `http` grants: `schedule`, `tls.io`) | **None** |
| `claret_cli` (CLI + MCP) | [`cli/package.blood`](cli/package.blood) | `claret`, `http`, `grpc`, `tls`, `decimal`, `watch`, `jsonrpc`, `mcp`, `mcp.stdio` | Above + `.Env`, `.Stdio` | `watch` / `walk` only |

### Safety invariants & current limitations

- **Pre-alpha TLS & crypto (loopback default + private-mesh opt-in):** Blood `0.0.28` cryptography and TLS are unaudited, so `EndpointConfig` and the CLI default to loopback-only (`127.0.0.1` / `localhost`). To connect to a separate SurrealDB service over a trusted private mesh (such as Railway `*.railway.internal`, Docker Compose, Kubernetes `*.svc.cluster.local`, Tailscale `*.ts.net`, or RFC 1918 / CGNAT / ULA private IPs), opt in explicitly with `claret.EndpointConfig.private("surrealdb.railway.internal", 8000)` (or `--allow-private-network` / `CLARET_ALLOW_PRIVATE_NETWORK=1` in the CLI). Claret still rejects public hostnames/IPs and cloud IMDS (`169.254.0.0/16`) both before and after DNS resolution. *(Note: Blood `0.0.28`'s `pkg/http` TCP dialer currently dials IPv4 only; on dual-stack Railway environments Claret automatically prioritizes resolved IPv4 private addresses ahead of IPv6.)*
- **Database name safeguards:** `cli/main.blood` refuses live `query` calls unless `SURREALDB_NAME` starts with `dev_`; the integration fixture requires `dev_claret_smoke_`.
- **Write-outcome safety:** `Statement` constructed by hand defaults to `writes = true`. If a write or `COMMIT` returns `DbError { kind: .UnknownCommit, write_state: .Unknown }`, reconcile from a fresh session (`migrate_reconcile_unknown` / `Outbox.reconcile_resolved`) before retrying.
- **Open scope boundaries:**
  - Arrow columnar decoding (`C11`) is deferred behind a fail-closed `ArrowBatch` guard until SurrealDB advertises `CAPABILITY_COLUMNAR_RESULTS` (`4.1.5` does not).
  - An embedded in-process Rust SurrealDB `4.0.0` `mem://` engine (`K31`/`K41`) is intentionally out of scope for the native Blood workspace; Claret pairs static pure-Blood DDL compilation with live SurrealDB `4.1.5` gRPC execution.

---

## Verification

### Offline gate (no Docker required)

```sh
blood run scripts/blood/verify_offline.blood
```

Verifies checksums, `blood --frozen check`, `blood --frozen lint` (`ok: 0 lint findings` repo-wide), script `--check` self-tests, offline unit tests (`450` passes + `43` expected live skips), CLI build, compiled Blood `typegen` + 5 negative compile-fail fixtures (`8/8`), preview safety probes (`11/11`), and `--help`.

### Disposable live tests, restart durability, & differential benchmarks

With Docker running locally (all scripts launch isolated loopback SurrealDB `4.1.5` containers with `--deny-net`, random credentials, and `defer` teardown):

```sh
# All 493 workspace tests live against disposable loopback SurrealDB 4.1.5
blood run scripts/blood/live_smoke.blood

# 3-container-lifetime persistent SurrealKV (surrealkv:///data/db) restart survival
blood run scripts/blood/live_persistent.blood

# Full-stack Blood todo_app + live @claret/adapters TypeScript host bridge
blood run scripts/blood/verify_example_app.blood

# 27 live side-by-side differential scenarios (Surqlize + SurrealKit + effect-surrealkit)
blood run scripts/blood/compare_differential.blood -- --with-ref-suites --with-surrealkit --with-effect-surrealkit

# 36 Claret (Blood 0.0.28) + 17 Surqlize pinned benchmarks
blood run scripts/blood/bench_claret.blood -- --with-surqlize
```

<details>
<summary>Manual Docker setup and CLI environment variables</summary>

Build the CLI first using [Build the `claret` CLI from source](#build-the-claret-cli-from-source), then run against a fresh disposable loopback container:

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

Always set `BLOOD_NO_VERDICT_CACHE=1` for live runs so Blood's verdict cache does not replay cached skip/pass verdicts without contacting the database.

</details>

---

## Documentation

| Guide | What's inside |
| --- | --- |
| [QUERY.md](QUERY.md) | Lossless query builders, `ObjectFilter`, 23 typed function namespaces, `Orm`, phantom-typed `TypedSelect`/`TypedWrite`, `LiveSubscription`, `StoreRegistry`, `Outbox`, statement families, and `QueryExecutor` |
| [SCHEMA.md](SCHEMA.md) | SurrealQL parser, `TypeSpec` IR, `schema_check`, `schema_review_snapshot`, RFC 8785 Schema Document v1/v2, and Blood/TS/JSON `typegen` |
| [ROLLOUT.md](ROLLOUT.md) | Canonical DDL equivalence, live `INFO` introspection, `MIGRATE EXISTING ROWS` safe renames, durable `_claret_rollout` revision-CAS engine, `surrealkit.toml`, multi-actor TOML test runner, and Surqlize interop |
| [docs/comparison-report.md](docs/comparison-report.md) | Full 135-group parity inventory (`107` Match, `18` DocumentedDivergence, `8` External Host Verified, `2` Partial, `0` Ref Skipped), `27/27` live differential scenarios, and all `36 + 17` pinned benchmarks |
| [docs/adapters-m5.md](docs/adapters-m5.md) | Canonical wire, store, outbox, and CLI contracts for external non-Blood host adapters |
| [examples/todo_app/README.md](examples/todo_app/README.md) | End-to-end Blood `0.0.28` + live TypeScript `@claret/adapters` bridge walkthrough |
| [CHANGELOG.md](CHANGELOG.md) · [PLAN.md](PLAN.md) · [PROJECT_BRIEF.md](PROJECT_BRIEF.md) | Release notes, milestone delivery tracker, and scope boundaries |

---

## License

`SPDX-License-Identifier: MIT OR Apache-2.0`

Claret is dual-licensed under your choice of either:

- **MIT License** — see [LICENSE-MIT](LICENSE-MIT)
- **Apache License, Version 2.0** — see [LICENSE-APACHE](LICENSE-APACHE)

### Contribution

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in Claret by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
