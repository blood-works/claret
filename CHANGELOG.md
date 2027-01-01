# Changelog

All notable changes to Claret are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) with pre-release tags while Blood `0.0.28` crypto/TLS remain pre-alpha.

## [0.1.0-alpha.5] - 2027-01-01

### Added
- **Explicit private-network host opt-in for Railway & private meshes (`lib/client.blood`, `lib/api.blood`, `cli/main.blood`):**
  - Added `EndpointConfig.allow_private_network: bool = false`, `EndpointConfig.private(host, port)`, and `pub fn claret.is_private_network_host(host: str) -> bool` while keeping loopback-only (`127.0.0.1` / `localhost`) as the safe default.
  - Accepts explicit private-use DNS suffixes (`*.railway.internal`, `*.internal`, `*.svc.cluster.local`, `*.local`, `*.localhost`, `*.home.arpa`, `*.lan`, `*.private`, `*.localdomain`, `*.corp`, `*.intranet`, `*.ts.net`), single-label container/service names (`surrealdb`), private/loopback IPv4 (`127/8`, `10/8`, `172.16/12`, `192.168/16`, `100.64/10`), and bracketed private/loopback IPv6 (`[::1]`, `fc00::/7`, `fe80::/10`), while failing closed on public hosts/IPs, cloud IMDS (`169.254.0.0/16`), non-unicast addresses, zone IDs, and malformed/hostile strings at `Phase.Open`.
  - Added post-DNS `ClaretDnsLookup` across `Session`, `LiveSubscription`, and `ApiClient.*_live` to refuse any resolved public/IMDS IP before TCP dial and prioritize resolved IPv4 addresses ahead of IPv6 for dual-stack Railway environments on Blood `0.0.28`'s IPv4 dialer.
  - Added CLI `--allow-private-network` flag, `CLARET_ALLOW_PRIVATE_NETWORK=1` env opt-in, and bracketed IPv6 `host:port` parsing in `cli/main.blood`.
- **Native external Blood package consumer verification (`scripts/blood/verify_package_consumer.blood`):** Added standalone Blood verification (wired into `verify_offline.blood` and GitHub Actions CI) asserting `blood pkg add --path lib --dry-run`, `blood pkg lock`, `blood --frozen check`, `blood --frozen lint`, and `blood --frozen run` from a fresh external consumer.

### Fixed
- **Updated `blood.so` README badge & Example 3 typo (`README.md`):** Pointed the `blood.so` badge to the live `ivkit--claret` listing and fixed `Direction.Out` → `Direction.Outgoing` in Example 3.

## [0.1.0-alpha.4] - 2027-01-01

### Fixed
- **End-to-end external Blood package compatibility (`lib/package.blood`, `lib/proto/`, `scripts/blood/proto_gen/main.blood`, `blood-lint.json`):**
  - Declared explicit `caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler]` and `test_caps` on `lib/package.blood` (and restored `members: ["lib", "cli"]` in `workspace.blood` so `cli`'s `watch -> walk` `.Env`/FFI workspace grant stays cleanly isolated from `claret`'s zero-FFI `caps` ceiling).
  - Namespaced generated Protobuf/gRPC modules under `claret.proto.surrealdb.protocol.*` (keeping gRPC wire service names and HTTP/2 `:path` strings intact at `/surrealdb.protocol.rpc.v1.SurrealDBService/...`) so Blood `0.0.28` external-package namespace isolation accepts `claret` as a fetched dependency (`blood pkg add github:ivkit/claret@v0.1.0-alpha.4 --path lib`).
  - Updated `README.md` with the exact verified `blood pkg add` and `Dep` / `Grant` manifest snippet.

## [0.1.0-alpha.3] - 2027-01-01

### Changed
- **Root library manifest (`package.blood`, `workspace.blood`):** Moved the `claret` library manifest from `lib/package.blood` to the repository root (`package.blood` with `src: "lib"`, `workspace.blood` `members: [".", "cli"]`) so downstream projects can add `github:blood-works/claret@v0.1.0-alpha.3` directly without `--path lib` and ecosystem directories (including `blood.so`) can index Claret's version and direct `.Blood` dependencies from the root manifest. Updated `scripts/blood/{verify_typegen,verify_example_app,bench_claret,compare_differential}.blood` to copy the root `package.blood`.
- **Overhauled `README.md`:** Added `blood.so` / toolchain / license badges, package installation instructions (`blood pkg add`, `blood pkg lock`, `blood check`, `blood test`), five end-to-end Blood `0.0.28` examples (lossless queries, phantom-typed ORM + `SessionPool` + transactions, `ObjectFilter` + 23 function namespaces + graph traversals, `LiveSubscription` + `Outbox`, and durable rollouts), CLI & MCP usage, pinned Blood `0.0.28` benchmark highlights, capability/safety matrix, and explicit `SPDX-License-Identifier: MIT OR Apache-2.0` licensing details.

### Fixed
- **Canonical Apache-2.0 license text (`LICENSE-APACHE`):** Replaced paraphrased/duplicated clauses in `LICENSE-APACHE` with verbatim canonical Apache License 2.0 text so GitHub's Licensee detects `Apache-2.0` cleanly instead of `NOASSERTION` while preserving Claret's dual `MIT OR Apache-2.0` license.

## [0.1.0-alpha.2] - 2026-12-31

### Added
- **Closed all 7 remaining `effect-surrealkit` parity groups (`Q54`, `K33–K36`, `K43–K44` -> `0` `Ref Skipped` across all `135` groups):** Extended `scripts/blood/compare_differential.blood` with `-- --with-effect-surrealkit` running `18/18` upstream `effect-surrealkit` Vitest suites (`378` pass, `0` fail, `2` HTTP-only skips) plus `E01–E03` live side-by-side differential scenarios (including `claret typegen --from` driving upstream `effect-surrealkit` Protocol 1 emitter end-to-end across 7 byte-identical modules). Final 135-group tally: **`107` `Match`**, **`18` `DocumentedDivergence`**, **`0` `NativeVerified (Ref Skipped)`**, **`8` `External Host Verified`**, **`2` `Partial (Embedded Engine Open)`** = **`135/135`**.
- **Full-stack Blood `0.0.28` example app & live loopback TypeScript host bridge (`examples/todo_app/`, `scripts/blood/verify_example_app.blood`):** End-to-end `todo_app` exercising `migrate_sync`, `SessionPool`, generated `todo_models`, transactional CRUD, `fn::open_task_count`, `LiveSubscription`, `StoreRegistry`, `Outbox`, and a loopback HTTP/1.1 JSON host bridge wired live to `@claret/adapters` (`PrincipalStore`, `OutboxManager` + `createIndexedDbOutboxStorage`, Svelte reactive stores, opt-in `--allow-fault-injection` `UnknownCommit` reconciliation, and cross-principal `403`/`404`/`409`/`413` enforcement).
- **Live SurrealDB `4.1.5` GitHub Actions CI & Automated Multi-Platform Release Binaries:** Added a live SurrealDB `4.1.5` Docker CI job (`493/493` tests + 3-lifetime SurrealKV restart rehearsal + live `verify_example_app.blood`) to `.github/workflows/ci.yml` and added tag-triggered `.github/workflows/release.yml` building SHA-256 checksummed `claret` binaries for `linux-x86_64` and `macos-arm64`.

### Fixed
- **Byte-for-byte `S05` `DEFINE FUNCTION` `semanticDigest` parity (`lib/schema_doc.blood`):** Fixed canonical token spacing for SurrealQL `$param`, `ns::fn`, `.`, `()`, `[]`, unary `!`, and compound operators so `compile_schema_doc_v2_static` emits `{ RETURN $n * 2 }` and matches SurrealKit `606b3a0` byte-for-byte on both core and `DEFINE FUNCTION` `semanticDigest`.
- **Deterministic mock server accept loops (`lib/client_tests.blood`):** Guarded mock `accept` loops with `std.sys.Poll`-gated stop checks and widened backup mock HTTP/2 flow-control windows (`H2_STREAM_WINDOW` / `H2_CONNECTION_WINDOW`).

---

## [0.1.0-alpha.1] - 2026-12-31

First tagged pre-release of **Claret**, a native Blood `0.0.28` client, typed ORM, schema/rollout toolkit, and MCP server for **SurrealDB `4.1.5`**, alongside verified external TypeScript/JS and Rust host adapters strictly outside `workspace.blood`.

> [!WARNING]
> **Local development preview only:** Blood `0.0.28` cryptography and TLS are pre-alpha and unaudited. All live verification uses disposable loopback (`127.0.0.1`) SurrealDB `4.1.5` containers with `--deny-net`, random credentials, and fictional data.

### Added

#### Native Blood Core (`lib/`, package `claret`) — Zero FFI, Zero Subprocesses, Zero Stdio
- **Transport, Sessions, & Write-Outcome Safety (Milestones 1–2a):** Native Blood gRPC + Protobuf client (`pkg/grpc` + `pkg/proto`, `surrealdb-protocol` `v0.15.0`) with fail-closed `ArrowBatch` guard; multi-principal `AuthSpec` (root, namespace, database, bearer, record, JWT) with `Wipe` secret zeroization; `Session.fork` and reset-verified concurrent `SessionPool` (`ResetOnRelease`, `PinnedPrincipal`, FIFO anti-barging waiters); `ExecutionReport` per-statement accounting, atomic `batch`, linear `Transaction` and `TxScope` callbacks with `defer`-masked finalization; phase-aware redacted `DbError` (`WriteState.None | InOpenTransaction | Committed | Unknown`, zero SQL/values/credentials); `retry_on_conflict` (confirmed `Conflict` with `WriteState.None` only); streaming gRPC `export_surql` / `import_surql` with BLAKE3 verification.
- **Lossless Values, Typed ORM, Functions, & API Client (Milestones 2a–2c):** Complete 35-variant lossless `claret.Value`, `ToValue`/`FromValue`, `ObjectReader`, `FieldPresence<T>`, `Nullable<T>`, `Ref<Table>`, and scale-exact `pkg/decimal` codecs; immutable `Select`/`Write`/`Insert`/`Relate` builders with write-effect propagation and unguarded bulk-write refusal; structured `ObjectFilter`, recursive graph traversals & shortest paths, all 23 typed SurrealQL function namespaces (`Q32–Q54`) + `K43` signature validation registry; unified `TypeSpec` IR, `TableSchema`/`FnSchema`/`Orm` registry, strictly redacted pre-dispatch validation, phantom-typed `Field`/`LinkField`/`TypedSelect`/`TypedWrite`/`TypedInsert`, and loopback `ApiClient` enforcing SurrealDB `4.1.5` `DEFINE API` response contracts.
- **Durable Migrations, Rollouts, Codegen, & Testing (Milestones 3–4):** Canonical DDL equivalence & secret redaction (`schema_review_snapshot` failing closed on `ACCESS`/`USER PASSSCRAM`, escape bypasses, and redacted markers); fail-closed live `INFO` introspection; dependency-ordered `diff_catalogs` with SurrealDB `4.1.5` `compatibility: 4` `MIGRATE EXISTING ROWS` safe renames & index drop/rebuild; atomic single-table `_claret_rollout` revision-CAS migration engine (`setup`, opt-in `sync --prune --yes` + cross-module TOCTOU-guarded `--allow-shared-prune`, `seed`, `baseline`, `start`, `complete`, `rollback`, `up`, `repair`, `compat status|raise`); read-only Surqlize `_migrations` & SurrealKit manifest readers + comment-preserving `freeze`/`lint`/`discard`; RFC 8785 Schema Document v1/v2 `compile`, Protocol 1 external emitters, compiled phantom-typed Blood/TS/JSON `typegen`, authored `.surql` scope analysis & `statements pin`, `surrealkit.toml` discovery + 5-tier templates, and declarative multi-actor TOML test runner (`lib/tester.blood`).
- **Live Queries, Reactive Store, Outbox, & Statement Families (Milestone 5):** Native gRPC `Subscribe`/`Kill` `LiveSubscription` on dedicated forked channels with bounded `LiveQueue` (`1_024` + explicit `LiveEvent.Stale`), wake-parked `WaitFlag`/`CancelHub` dispatch, overflow-safe jittered exponential backoff reconnect, and `ServerCaps.live_queries`; principal-scoped `StoreRegistry`/`QueryStore<T>` (`Direct`/`Refetch`), optimistic `TableWriter` rollback, and `UnknownCommit`-safe `Outbox` (`OutboxStorageMem`, atomic symlink-safe `OutboxStorageFile`, lossless Protobuf-in-JSON v1 envelopes suspending `UnknownCommit` & interrupted `in_flight` writes into `NeedsReconciliation` with zero blind replay); `execute_pipeline`, `execute_bulk`, `execute_stream_decode`, `watch_query`, `FakeExecutor`, `FakeLiveSource`, and `normalize_embedded_tracking_key`.

#### Native Blood CLI & MCP Server (`cli/`, package `claret_cli`)
- Complete `claret` CLI covering `init`, `setup`, `sync` (`--watch` via `pkg/watch` with `>= 250 ms` debounce and `ignored_dirs` loop suppression), `seed`, `apply`, `status`, `compat`, `rollout`, `compile`, `typegen`, `statements`, `test` (with isolated `--exec` host adapter), `check`, `plan`, `query`, and separate `claret surqlize` subcommands (`M05–M10`).
- Native Blood stdio **Model Context Protocol (MCP)** server (`claret mcp`, `pkg/mcp` strictly in `cli/`): exact 21 tools with 84/84 annotation bits, 4 prompts, 6 redacted `surrealkit://` resource families, 4 resource templates, refcounted LRU folder-lock cache, mandatory `confirm: true` gates on destructive operations, TOML/env secret redaction in `project_info` & resources, and strict JSON-RPC 2.0 stdout purity.

#### Differential Verification, Pinned Benchmarks, & Hardening (Milestone 6 + Post-M6 Tracks)
- **Blood `0.0.28` Native Upgrade:** Upgraded workspace toolchain and all 17 locked dependencies to Blood `0.0.28`, regenerated `lib/proto/` with `proto.gen`, scoped fail-closed `tls.Disabled` strictly at cleartext loopback boundaries, and achieved **`ok: 0 lint findings`** repo-wide (`DatabaseUserCredentials`, `BearerCredentials`, `FieldValidationOptions`).
- **Live Differential Suite (`scripts/blood/compare_differential.blood`):** `24/24` live side-by-side differential scenarios on SurrealDB `4.1.5` (`0` unexpected mismatches, pre-emission secret-leak guards, ground-truth non-degeneracy invariants): `D01–D14` against Surqlize Effect (`fd11d7bcb14d`: `10` `Match`, `4` `DocumentedDivergence`) + `S01–S10` against SurrealKit `1.0.0` (`606b3a029a55`: `4` `Match`, `6` `DocumentedDivergence`), plus upstream Surqlize suite capture (`1545/0/0` unit, `685/21/2` live `4.1.5` integration).
- **Pinned Blood `0.0.28` Benchmarks (`scripts/blood/bench_claret.blood`):** `36` Claret (`Blood 0.0.28`) + `17` Surqlize (`Bun 1.5.0`) scenarios with `Blood 0.0.25 -> 0.0.28` delta tracking (`docs/comparison-report.md`).
- **Complete 135-Group Coverage & Zero Offline-Only Native Groups:** `492/492` workspace tests passing live on SurrealDB `4.1.5` (`43` live integration tests), `5/5` VM fuzz suites (`320` cases across 64 seeds), `8/8` compiled Blood typegen & negative compile-fail checks, `11/11` preview safety probes, and `3/3` persistent SurrealKV container restart lifetimes.

#### External Non-Blood Host Adapters (`adapters/`, Strictly Outside `workspace.blood`)
- **TypeScript / JavaScript Adapters (`adapters/ts/`, `@claret/adapters`):** Verified with `54/54` tests (`426` assertions) and `0` `tsc` errors covering `C22` (`indexedDbStorage`), `C23` (React), `C24` (Solid), `C25` (Vue), `C26` (Svelte), `M09` (`.ts` schema host), `K42` (Vite plugin), and `K45` (TypeScript 7.1 `contentMappers`, `surqlBunPlugin`, Node ESM `.surql` loader).
- **Rust Proc-Macro Adapter (`adapters/rust/`, `K41`):** Zero-dependency pure-`std` + `proc_macro` Cargo workspace (`claret-embed-core` + `claret-macros`, `#![forbid(unsafe_code)]`) implementing `normalize_embedded_tracking_key`, `embed_schema!`, and `embed_seed!`, verified offline in `rust:1.100-slim-bookworm` (`12/12` tests + `22` compile-fail checks, `0` warnings).

### Known Limitations & Open Boundaries
- **Blood `0.0.28` TLS/Crypto:** Pre-alpha and unaudited; keep Claret on local loopback development databases with fictional data.
- **Embedded Rust SurrealDB `4.0.0` Engine (`K31`, `K41`):** In-process `mem://` Rust SurrealDB execution remains an explicit non-goal outside `workspace.blood` (Claret targets live SurrealDB `4.1.5` over gRPC plus static pure-Blood DDL compilation).
- **Arrow Columnar Decoding (`C11`):** Deferred behind fail-closed `ArrowBatch` refusal until SurrealDB advertises `CAPABILITY_COLUMNAR_RESULTS`.
- **Upstream TypeScript `packages/effect-surrealkit` Vitest Reference Runs (`Q54`, `K33–K36`, `K43–K44`):** Native Blood implementations are verified offline and live on SurrealDB `4.1.5`; upstream Vitest reference execution remains skipped on hosts lacking offline JS package caches.
