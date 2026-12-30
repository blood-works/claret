# Schema changes, durable migrations, and rollouts

Claret provides both pure in-memory rollout transitions and a durable, transactional SurrealDB `4.1.5` migration engine over `QueryExecutor` (`QueryExecutor.LiveSession` in production, zero-socket `QueryExecutor.Fake` in unit tests). Pass reviewed application-owned SQL to `claret.schema_snapshot`. Each entry records the catalog identity, the canonical definition, and the corresponding removal.

## Pure preview and transition API (`lib/rollout.blood`, `lib/schema.blood`)

| Operation | Library function | Result |
| --- | --- | --- |
| Review guard | `schema_review_snapshot(sql)` and `plan_review(id, before, after, allow_modified)` | Non-executable `ReviewPlan` JSON; refuses sensitive `ACCESS`/`USER` DDL, escape bypasses, and redacted markers |
| Baseline | `baseline_rollout(state, observed)` | Adopt a reviewed initial catalog without applying DDL |
| Preview | `plan_rollout(id, before, after, allow_modified)` and `preview_rollout(plan)` | Review expansion, contraction, reversal, and modified definitions |
| Start / Complete / Roll back | `start_rollout`, `complete_rollout`, `rollback_rollout` | Prepare ordered `RolloutChange` transitions |
| Repair / Sync / Seed / Check | `repair_rollout`, `sync_schema`, `seed_schema`, `check_schema_drift`, `lint_rollout_chain` | Pure state verification and transition planning |

## Canonical equivalence, introspection, and diffing (`lib/canonical.blood`, `lib/introspect.blood`, `lib/diff.blood`)

| Operation | Library function | Behavior |
| --- | --- | --- |
| Secret redaction | `redact_ddl_secrets(sql)`, `unrestorable_access_marker(name)`, `is_redacted_or_unrestorable_sql(sql)` | Redacts `ACCESS`/`USER` secrets (`KEY`, `PASS`, `PASSWORD`, `PASSHASH`, `PASSSCRAM`, `SECRET`, and inline auth/crypto literals) to `<redacted>` and refuses executing redacted/unrestorable SQL |
| Canonical equivalence | `canonicalise_ddl(sql)` and `equivalent_ddl(left, right)` | Normalizes SurrealDB `4.1.5` `INFO` spelling (`OVERWRITE`, `IF NOT EXISTS`, `ON TABLE`, `option<T>` vs `none \| T`, `[*]` vs `.*`, permissions expansion, durations, `SEQUENCE` default `BATCH 1000 START 0`, `API` default `FOR any PERMISSIONS FULL`, `HNSW LM`, `CONCURRENTLY`, `EVENT THEN (...)`) |
| Live `INFO` introspection | `introspect_database(opts)` and `introspect_table_migrations(table)` | Queries `INFO FOR DB;` and per-table `INFO FOR TABLE <t>;`, excludes tool metadata tables (`_claret_rollout`, `_migrations`, `__entity`, `__rollout`, `__seed`) and unauthored auto-fields (`id`, relation `in`/`out`, array/set `.*`), tracks `redacted_accesses` with zero secret exposure, and fails closed (`Denied` / `Unobservable`) on restricted or partial visibility |
| Dependency-ordered diff | `diff_catalogs(before, after, opts, ledger)` and `migration_clause_hash(clause)` | Orders creations by dependency rank and removals in reverse; pre-drops and rebuilds indexes affected by `MIGRATE EXISTING ROWS` or field renames; guards against reusing migration names across differing transforms via `MigrationLedgerEntry`; detects unambiguous `SCHEMAFULL` rename candidates (`unconfirmed_renames`) and requires explicit confirmed `RenameHint` |
| Backup & restore | `Session.export_surql(export_opts)` and `Session.import_surql(surql)` | Native streaming gRPC `ExportSurql` (incremental `max_bytes` cap + BLAKE3 `DataTrailer` verification) and `ImportSurql` (`Begin` -> 256 KiB `Chunk`* -> `Trailer`, preserving `WriteState.Unknown` on post-dispatch failures) |

## Durable execution API (`lib/migrate.blood`)

All durable operations run inside SurrealDB transactions with optimistic revision compare-and-swap against a single scope row in `_claret_rollout` (`_claret_rollout_scope_idx` unique index) and strictly redacted `MigrationError { kind, write_state }`.

| Operation | Library function | Guarantees |
| --- | --- | --- |
| Setup | `migrate_setup(scope)` | Idempotent `_claret_rollout` creation (0-DDL no-op when hash + schema + unique index match); recovers a dropped `_claret_rollout_scope_idx` without losing history or revision |
| Status | `migrate_status(scope, filter_id)` | Strictly read-only (creates zero tables on a fresh database) |
| Baseline | `migrate_baseline(scope, expected_catalog)` | Verifies live `INFO` canonically matches `expected_catalog` before recording revision `1` with zero application DDL |
| Sync | `migrate_sync(scope, desired, opts, confirm_destructive)` | Single-transaction drift-checked sync; preserves unmanaged user tables; requires `prune: true` + `confirm_destructive: true` to drop removed managed definitions |
| Seed | `migrate_seed(scope, name, sql, force)` | Runs reviewed DML once per SHA-256 digest unless `force: true`; rolls back atomically on failure leaving zero partial rows and no seed marker |
| Tamper-evident manifests | `build_durable_manifest(plan)` and `verify_durable_manifest(manifest)` | Seals canonical forward (expand + contract), reverse (revert), and envelope SHA-256 digests |
| Start / Complete / Roll back | `migrate_start`, `migrate_complete`, `migrate_rollback` | Enforces manifest integrity, live drift checks, revision-CAS mutual exclusion, explicit destructive confirmation, terminal completion (`TerminalRollout`), and unrestorable-access refusal (`UnrestorableRollback`) |
| Chain execution | `migrate_up(scope, chain, opts)` | Pre-validates entire manifest chain (`0` RPCs on invalid/tampered chain), supports `from_id` and `dry_run` (`0` writes), skips `Completed`, stops on `RolledBack`, and leaves latest active unless `complete_latest: true` |
| Repair & abandon | `migrate_repair(scope, id, outcome)` and `migrate_abandon_active(scope, id, confirm_metadata_only)` | `migrate_repair` reconciles metadata only when live `INFO` matches `after`/`before`; `migrate_abandon_active` requires explicit metadata-only confirmation |
| Unknown-commit reconciliation | `migrate_reconcile_unknown(scope, prior_rev, expected_id, expected_catalog)` | Read-only fresh-observer inspection classifying ambiguous `UnknownCommit` outcomes as `Committed`, `NotApplied`, or `Inconclusive` — never silently retrying writes |
| Row migration polling | `migrate_await_table(table, migration_name, max_polls, poll_interval_ms)` | Polls `introspect_table_migrations` until `finished == true` or `MigrationTimeout` |
| Programmatic rollouts | `migrate_run_programmatic(scope, spec, confirm_destructive)` | Executes `ApplySchema`, `RunSql`, `AssertSql` (atomic rollback on mismatch), `RemoveEntities`, and `AwaitMigrations` with per-step `StepReport` |

```blood
let before = claret.schema_snapshot("DEFINE TABLE item TYPE NORMAL SCHEMAFULL;")?
let after = claret.schema_snapshot("""
    DEFINE TABLE item TYPE NORMAL SCHEMAFULL;
    DEFINE FIELD label ON TABLE item TYPE option<string>;
""")?
let manifest = claret.build_durable_manifest(claret.plan_rollout("001_add_label", before, after, false)?)?

// Inside `provide { claret.QueryExecutor.LiveSession(...) }`:
let _ = claret.migrate_setup("default")?
let _ = claret.migrate_baseline("default", before)?
let (rev_start, _) = claret.migrate_start("default", manifest)?
let (rev_done, _) = claret.migrate_complete("default", "001_add_label", false)?
```

## SurrealDB `4.1.5` row-migration and safe-rename rules

- **Transactional DDL:** On SurrealDB `4.1.5`, `DEFINE TABLE`, `DEFINE FIELD`, `DEFINE INDEX`, and DML execute atomically inside interactive gRPC transactions and roll back cleanly on transaction abort/cancel.
- **`MIGRATE EXISTING ROWS` (`compatibility: 4`):** Live syntax is `DEFINE FIELD OVERWRITE <f> ON TABLE <t> TYPE <ty> MIGRATE EXISTING ROWS AS <name> USING <expr> [FALLBACK <expr>]`. SurrealDB `4.1.5` restricts `USING` to `$value` (forbidding `$this`).
- **Safe renames on populated `SCHEMAFULL` tables:** Adding a non-optional field (`TYPE string`) to a populated `SCHEMAFULL` table at `compatibility: 4` requires `MIGRATE EXISTING ROWS` (whereas `TYPE option<string>` does not). Because `MIGRATE EXISTING ROWS` cannot read the old sibling field (`$this`), `diff_catalogs` always emits `DEFINE FIELD <new> ...; UPDATE <t> SET <new> = <old_or_expr> WHERE <old> != NONE; REMOVE FIELD <old> ON TABLE <t>; UPDATE <t> UNSET <old>` (with affected indexes pre-dropped before the rename and rebuilt afterward).
- **Unknown-commit discipline:** If any durable write returns `MigrationError { kind: .UnknownCommit, write_state: .Unknown }`, open a fresh independent session and call `migrate_reconcile_unknown` before retrying.

## Read-only Surqlize & SurrealKit interop (`lib/compat_readers.blood`)

| Function | Purpose |
| --- | --- |
| `read_surqlize_migrations()` and `surqlize_fnv1a_checksum(up)` | Strictly read-only inspection of Surqlize's `_migrations` table (creates zero tables when absent) with exact UTF-16 FNV-1a checksum validation and unrestorable-access detection |
| `read_surrealkit_history()` | Strictly read-only summary of SurrealKit's `__entity`, `__rollout`, and `__seed` tables (creates zero tables when absent) |
| `parse_surrealkit_manifest_toml(toml_text)` | Parses SurrealKit TOML rollout manifests via `pkg/toml`, validating safe paths, frozen SHA-256 digests, and rename confirmation |
| `lint_surrealkit_manifest_chain(manifests, frozen_contents)` | Verifies ID uniqueness, hash-chain continuity, confirmed renames, and SHA-256 integrity of frozen SQL files |
| `freeze_surrealkit_manifest_toml(toml_text, file_hashes)` | Comment-preserving lossless CST rewrite of live file paths to `{ path = "...", hash = "..." }` |
| `discard_latest_manifest_on_disk(project_root, rollout_id, keep_snapshots)` | Symlink- and escape-safe discard of the strictly newest manifest on disk with snapshot restoration |

Use `resolve_schema_modules` to resolve an ordered set of schema modules and their dependencies, and `expand_schema_template` for trusted authoring placeholders (`${TABLE}`; `$${TABLE}` escapes a placeholder).

## Projects, CLI, Code Generation, & Declarative Test Runner (Milestone 4)

Milestone 4 adds full project orchestration, code generation, compatibility management, filesystem watch sync, and declarative multi-actor testing on top of the durable migration engine while keeping `lib/` 100% pure Blood (zero FFI, zero subprocesses):

| Area | Library / CLI modules | Capabilities |
| --- | --- | --- |
| Project config & scaffolding (`K03–K06`, `M09–M10`) | `lib/project.blood`, `lib/scaffold.blood` | `surrealkit.toml` discovery (`deny_unknown_fields`, refusing inline credentials), Kahn topological module DAG (`--no-deps`), multi-target selection with pre-connect preflight & `--keep-going`, template variable precedence (`--var` > `SURREALKIT_VAR_*` > `.env.local` > `.env` > `[variables]`), bundled/local `init` scaffolding, and separate `SurqlizeConfig` (`defaults < file < env profile < SURREAL_* < flags`, password masked as `********`) |
| Schema Document v1/v2, `compile`, emitters, & `statements` (`K31–K35`) | `lib/schema_doc.blood`, `lib/statements.blood`, `cli/exec_adapter.blood` | RFC 8785 canonical JSON & `semanticDigest` matching static DDL and live SurrealDB `4.1.5` `INFO` introspection, deterministic offline `typegen --from` (Blood/TS/JSON, `--check`, `--strict`), Protocol 1 external emitter subprocess adapter with `.surrealkit-emit.json` ownership sync and broken-emitter preservation, `file:line:col` authored `.surql` scope diagnostics, and byte-exact pinned statement verification |
| Compatibility & multi-actor testing (`K13–K14`, `K37–K39`) | `lib/compat.blood`, `lib/tester.blood`, `cli/exec_adapter.blood` | Fail-closed `compat_status` and confirmation-gated `compat_raise` (`--yes --wait`), declarative TOML test suites (`tests/config.toml` + `tests/suites/*.toml`), per-suite isolated DB/NS teardown, `--schema-from sync\|rollouts\|both` rollout parity, 7 actor kinds (including two `record` users & wiped ephemeral HS512 JWT rekeying), mandatory `K38` unique-index collision -> `Inconclusive` FAIL classification, `pkg/regex` JSON/header assertions, live `DEFINE API` requests, and isolated `--exec` host adapter (scoped DB token, no root token by default, child reap before DB drop) |
| Production CLI & watch (`K01–K02`, `K09`, `K11–K12`, `K17`, `M05–M10`) | `cli/output.blood`, `cli/watch.blood`, `cli/main.blood` | Strict `0`/`2`/`1` exit codes, `--version`, `--json` stdout purity + 10-key stderr error envelope, all 5 auth modes & timeouts, `sync --watch` over first-party `pkg/watch` (`>= 250 ms` debounce + clean signal shutdown), full `claret` command routing (`init`/`setup`/`sync`/`seed`/`apply`/`status`/`compat`/`rollout`/`compile`/`typegen`/`statements`/`test`/`check`/`plan`/`query`), and separate `claret surqlize` (`init`/`validate`/`plan`/`diff`/`migrate`/`status`/`rollback`/`config`) |

```sh
# Project init, sync (with watch), compile, offline typegen, statements, and tests
./build/claret init --minimal
./build/claret sync --watch --debounce-ms 500
./build/claret compile --out database/types/schema.json --check
./build/claret typegen --from database/types/schema.json --format blood --out gen/models.blood --check
./build/claret statements check --schema database/schema/app.surql --dir queries
./build/claret test --schema-from both --json-out report.json

# Separate Surqlize CLI workflow
./build/claret surqlize init --schema schema
./build/claret surqlize config --env live
./build/claret surqlize plan && ./build/claret surqlize migrate && ./build/claret surqlize rollback --yes
```

## Multi-Target Execution, Output-Loop Watch Hardening, & Native MCP Server (Milestone 5)

Milestone 5 extends Claret's orchestration and tooling layer (`K04`, `K40–K42`, `K45`) while keeping `lib/` 100% pure Blood (zero FFI, zero subprocesses, zero stdio, zero `pkg/mcp`) and locking first-party `pkg/mcp` / `pkg/mcp.stdio` / `pkg/jsonrpc` strictly in `cli/package.blood`:

| Area | Modules | Capabilities |
| --- | --- | --- |
| Multi-target `sync`/`seed` & single-target guards (`K04`, `K41`) | `cli/main.blood`, `lib/migrate.blood`, `lib/rollout.blood`, `lib/families.blood` | `cmd_seed` preflights every selected module's `seed_dir`, files, and template expansions BEFORE connecting to any target; multi-target `sync` and `seed` support `--all` and `--keep-going` with redacted per-pair `MultiTargetBatchReport` output in JSON and human modes; `cmd_setup` and `cmd_compat` enforce single-target guards (`EXIT_USAGE`); `migrate_seed` and `seed_schema` accept normalized folder-relative POSIX seed tracking keys (`normalize_embedded_tracking_key`, e.g. `seed/01_init.surql`, `modules/billing/seed/01_init.surql`) while rejecting path traversals |
| Watch output-loop suppression (`K42`) | `cli/watch.blood`, `cli/main.blood` | `run_sync_watch_loop_with` (`WatchLoopOptions.ignored_dirs`, `watch_path_is_ignored`) suppresses `pkg/watch` events originating from configured `[typegen]` / emitter output directories (canonicalizing symlink aliases and enforcing strict path-segment boundaries) |
| Native Blood 21-tool MCP stdio server (`K40`) | `cli/mcp_server.blood`, `cli/main.blood` | `claret mcp [--root DIR]` exposes all 21 SurrealKit-parity tools with exact 4-bit annotations (`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`), 4 prompts, 6 redacted `surrealkit://` resource families (strictly excluding `.env`/`.env.local`), and 4 templates; rejects credential/endpoint overrides (`host`/`port`/`ns`/`db`/`user`/`pass`/`token`), `test` host flags (`exec`/`exec_root_token`/`json_out`/`base_url`), remote `init.from`, and `typegen.stdout`; enforces `confirm: true` gates on all destructive tools (including `compat_raise`) with destination/effect/reversibility/retry instructions; maintains per-folder & rollout mutexes, pure JSON-RPC stdout framing, and clean `EOF`/`SIGINT`/`SIGTERM` shutdown |
| External host adapter contracts (`C23–C26`, `K41–K42`, `K45`) | `docs/adapters-m5.md` | Canonical wire/state/hook contracts for React/Solid/Vue/Svelte adapters, browser `indexedDbStorage`, Rust proc-macros & embedded `4.0.0` engine boundary, Vite plugin hooks, and TS/Bun/Node `.surql` loaders — all non-Blood external host rows remain explicitly **OPEN** until independently verified outside `workspace.blood` |

```sh
# Multi-target execution with partial-failure reporting & MCP stdio server
./build/claret --all --keep-going --json sync
./build/claret --all --keep-going --json seed
./build/claret mcp --root .
```
