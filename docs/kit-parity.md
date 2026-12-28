# SurrealKit compatibility tests

Target Blood 0.0.25 and SurrealDB 4.1.5. The [pinned checkout](../references/README.md) at `606b3a02` locks its Rust engine to 4.0.0 in `Cargo.lock`. Record the engine used in each run. Compare remote operations on separate fresh databases on the same 4.1.5 server. Keep embedded 4.0.0 results separate and investigate version differences before accepting a mismatch.

Each K number and title names a **proposed Blood case**. All comparisons are open. The Blood column identifies the closest existing coverage by test title prefix in [rollout tests](../lib/rollout_tests.blood) or [schema tests](../lib/schema_tests.blood). *CLI* identifies a branch in [main](../cli/main.blood) only. A dash means no matching case was identified. Place library cases in `lib` and consumer and command cases in `cli`.

Reference paths start at `references/surrealkit/crates/surrealkit/`. Bare names mean `tests/<name>.rs`. See `src/main.rs` for flag combinations and `src/lib.rs` for exports. For every command compare exit status, stdout, redacted stderr, files changed and resulting database state. On a refusal verify which effects, if any, occurred. Use temporary project copies, fictional data and disposable loopback databases only.

## Project and CLI

| Case | Reference | Blood today | Acceptance |
| --- | --- | --- | --- |
| K01 CLI help, version and output | component_cli | CLI help | Check text and `--json`, including progress on stderr and exits 0 for success, 2 for usage and 1 for execution errors. Blood currently merges both error exits. |
| K02 Connect and override | auth_levels, rollout_cli, `src/config.rs` | CLI query | Exercise root, namespace, database, token and unauthenticated modes. Verify flag precedence, invalid credentials, stalled connect and query deadlines. Keep ambiguous writes explicit. |
| K03 Discover project and modules | `src/constants.rs`, `src/project.rs`, library_api | module selection | Load `surrealkit.toml`, default `database/schema`, `modules/<name>/schema` and custom paths. Order dependencies once, test `--no-deps` and refuse cycles. |
| K04 Select targets | target_selection_cli, zero_source_cli | — | Check named, ambient overrides, primary and sole targets. Verify `--all` and `--keep-going` per pair. Preflight missing sources across all pairs before connecting. |
| K05 Substitute templates | template_vars_cli | template variables | Resolve flags over prefixed environment over local dotenv file over TOML. Check `.env.local` replaces `.env`, case, escapes and missing names. Keep application data bound. |
| K06 `init` | `src/templates/select.rs`, `src/templates/emit.rs`, `src/scaffold.rs` | — | Compare minimal, default and selected features from bundled and local templates. Refuse unknown features and unintended overwrites. Keep Git retrieval outside the library. |
| K07 `setup` | library_api, `src/setup.rs` | — | Verify metadata indexes and retained history after explicit redefinition. Automatic setup should skip unchanged DDL and recover a missing index. |
| K08 `sync` | library_api, zero_source_cli, `src/sync.rs` | sync preview | Compare dry run, repeat, drift, shared and empty prune guards and module isolation. Preserve unmanaged objects. Compare Blood’s explicit prune with Kit’s default prune and `--no-prune` separately. |
| K09 Sync watch and mixed scripts | `src/main.rs`, `src/sync.rs` | — | Debounce edits and test failure and shutdown. Kit’s `--allow-all-statements` drops entity tracking. Require an explicit compatibility decision before admitting mixed DML. |
| K10 `seed` | embedded_cli_interop, library_api | seed tracking | Check file order, unchanged, changed and forced runs across restart. A failed script must leave no success marker. Compare legacy and embedded path keys. |
| K11 `apply` | target_selection_cli, `src/core.rs` | CLI query | Run a trusted file on one selected target with template variables. Check missing file, undefined variable and a later failing statement. Verify earlier effects. |
| K12 `status` | target_selection_cli, `src/rollout.rs` | — | Compare empty, pending and recorded history with unfiltered rollout status. Refuse ambiguous target selection. |
| K13 `compat status` | migrate_rows, `src/compat.rs` | — | Report level and per-table progress. Surface inaccessible metadata without guessing the level. |
| K14 `compat raise` | migrate_rows | — | Verify refusal without confirmation, `--wait`, timeout and incompatible rows on disposable level 3 fixtures only. Treat a raised level as irreversible. Flag unavailable fixtures as gaps. |

## Catalog and rollouts

The reference uses JSON file and catalog snapshots, TOML manifests and frozen SQL. Test import on copies before considering any interoperability claim. Preserve original bytes and history. Blood currently computes in-memory transitions. Durable execution must check revision and write the reviewed DDL and corresponding metadata atomically. Prove this for each supported operation before enabling it. Reconcile a lost response from durable state before any retry.

| Case | Reference | Blood today | Acceptance |
| --- | --- | --- | --- |
| K15 Schema identities | `src/schema_state.rs`, rollout_properties | snapshot canonicalizes, schema splitter | Round-trip table, field, index, event, function, param, access, analyzer, user, API, bucket, model, sequence, config, module/extension and named type. Blood lacks MODEL and MODULE keywords and excludes EXTENSION from snapshots. Preserve unknown persisted kinds without executing them. Reject duplicate keys. |
| K16 Observed catalog | library_api, `src/schema_state.rs` | catalog drift, schema DSL | Compare normalized INFO with desired definitions including permissions, relation constraints and dependencies. Preserve sibling partitions. Reject incomplete visibility and changed managed definitions before rollout. |
| K17 `rollout` routing | rollout_cli | — | Keep positional ID distinct from target. Reject multiple execution targets and named schema modules. Check offline commands work with no credentials. Reject paths escaping the project. |
| K18 `rollout baseline` | `src/rollout.rs` run_baseline, rollout_catchup | rollout phases | Match file snapshots and metadata with no application DDL. Kit derives its baseline from files. Require a matching live observation in Blood. Refuse a mismatch or existing rollout history. |
| K19 `rollout plan` | rollout_cli, rollout_catchup | modified definitions, CLI plan | Compare ordered changes, old snapshots, frozen files and `--dry-run` with no writes. Refuse unapproved modifications and ID collisions. Blood currently prints a two-file comparison. |
| K20 `rollout lint` | rollout_cli, rollout_catchup | rollout lint | Validate one ID and the whole chain offline. Catch altered SQL, missing predecessors, unplanned changes and unconfirmed renames. |
| K21 `rollout freeze` | rollout_catchup | — | Convert a matching legacy manifest offline, retain comments and verify relative paths after moving the project. Refuse mismatched contents. |
| K22 `rollout start` | library_api, rollout_catchup | rollout phases | Expand once, keep old objects, restart and resume. Race two writers. Reject stale revisions, conflicting IDs and out-of-order or tampered plans without new effects. |
| K23 `rollout complete` | rollout_properties, library_api | rollout phases | Contract only after explicit cutover. Compare remaining data and history, repeat safely and inject a failed step. Restore a backup into a fresh target and verify records. |
| K24 `rollout rollback` | rollout_properties, migrate_rows | modified definitions, rollout phases | Restore definitions in reverse dependency order while active. Reject completed changes and migrations lacking required reverts. Verify data separately from schema. |
| K25 `rollout status [ID]` | library_api, rollout_cli | — | Compare filtered and full reports after each phase, restart and unknown ID. Check for unintended state changes. |
| K26 `rollout up` | rollout_catchup | — | Run pending plans from empty and partially migrated targets. Leave newest active unless `--complete`. Test `--from`, dry run, interrupted steps and rolled-back chain stops. |
| K27 `rollout repair` | `src/rollout.rs` repair_heals_running_complete | metadata repair | Recover interrupted completion or rollback from evidence without replaying SQL. Refuse inconsistent observations. Check terminal states. |
| K28 `rollout discard` | rollout_catchup, `src/rollout/discard.rs` | — | On disposable copies verify newest eligible manifest removal and snapshot restoration with and without `--keep-snapshots`. Refuse older IDs and unsafe paths. |
| K29 Row migration and rename | migrate_rows, rollout_properties, rollout_catchup | — | Check migration name reuse, wait, index rebuilding, copy, revert and retained field values. Reject ambiguous or unsafe renames and missing copy steps. |
| K30 Programmatic rollout API | library_api, `src/rollout.rs` | rollout phases | Compare code-defined specs, file references, SQL assertions and step reports to CLI runs. Exercise failed assertions. Track library-only abandon separately because it changes metadata without undoing DDL. |

## Generation, testing and integrations

E paths start at `references/surrealkit/packages/effect-surrealkit/test/` and V paths at `references/surrealkit/packages/vite-plugin-surrealkit/test/`, both with suffix `.test.ts`. Keep host-specific tools in isolated adapters. If an equivalent requires a foreign runtime, document the boundary and keep the row open until the adapter has its own evidence.

| Case | Reference | Blood today | Acceptance |
| --- | --- | --- | --- |
| K31 `compile` | compile_cli, `src/compile.rs` | — | Compare dependency-ordered schema document v2, strict and lenient diagnostics and stale `--check` without writes. Kit uses a network-disabled embedded engine. File parsing alone cannot establish equivalence. |
| K32 `typegen` | typegen_api, typegen_cli, typegen_v1_golden | type generation, CLI typegen | Compare live and offline `--from` v1/v2, deterministic JSON and TS, strict failures and stale outputs. Compile generated Blood and TS and verify decoded rows. Current input is DDL. |
| K33 External emitters | `src/typegen/emitter_tests.rs`, E cli | — | Verify protocol 1 request, response and file ownership using fixtures. Reject unsupported versions, path escapes and failed emitters without overwriting good output. |
| K34 Effect module generation | E emitter, E codecs, E types | type generation | Compare v2 mapping, record brands, optional fields and refinements against compiled Blood equivalents. Reject mismatched stores and unsafe conversions. |
| K35 Effect `statements` and analysis | E statements-cli, E analyze, E pin-statements | static analysis, CLI check | Generate from authored queries, verify bindings, inferred projections and locations. Fail changed pins and bad field uses. `check` is a Blood extension to the Rust command set. |
| K36 Effect client and statement families | E family-engine, E pipeline-engine, E bulk-engine, E interactive-engine, E watch-query-engine | — | Run generated families, batches, streams and subscriptions through the native client. Compare decode failures, session isolation and reconnect without replaying writes. |
| K37 `test` runner | tester_live, `src/tester/` | — | Select suite, case and tags, run sync, rollouts and both in distinct databases. Exercise parallelism, fail-fast, hook ordering, cleanup after interruption and nonzero exits with JSON reports. |
| K38 Actors and assertions | tester_live, auth_levels | — | Compare two record users, guest, scoped and token actors. Check own versus foreign rows, API responses and missing paths. A unique collision must never count as an access denial. |
| K39 Test execution adapter | `src/main.rs`, `src/tester/` | — | Model `--exec` as a separate host adapter. Verify scoped fixture handoff, no root token by default, failed command reporting and cleanup. Keep child processes outside the library. |
| K40 `mcp` | mcp_contract, mcp_protocol, mcp_stdout_purity | — | Compare 21 tool schemas and behavior with their K cases, project info, prompts and resources. Keep stdio clean. Reject target overrides, escaped paths and unconfirmed destructive calls. Redact secrets. |
| K41 Embedded schema, seed and engine | macro_embed, macro_modules, embedded_cli_interop | — | Compare embedded files with disk runs across module changes and legacy keys. Verify no duplicate seed. Track engine availability separately from asset embedding. |
| K42 Vite and watch | V dev-server, V build, V generate, V signals, V surql | — | Compare serialized development sync, opt-in build, query imports, generation and shutdown. Reject database flags in generation mode and avoid output-triggered loops. |
| K43 Effect functions | E functions, E functions-engine | bound SQL function parameters | Exercise each supported signature and overload in the pinned function table, including numeric and record variants. Compare result codecs with Q32–Q54 and reject wrong arity or unavailable functions. |
| K44 Effect testing helpers | E fake, E testing, E verify, E drift | — | Script success, conflict, disconnect and denial. Check declared indexes and drift against an independent connection, with a deliberate mismatch. Compare statement verification reports. |
| K45 Effect mapper and registration | E mapper, E statements-cli | — | Check that importing a query and generating a module from it agree. Preserve location diagnostics and fail on configuration drift. Keep TypeScript, Bun and Node loader hooks in their own hosts. |

For K40 use the [registered tools](https://github.com/surrealdb/surrealkit/tree/606b3a029a55addbf425b9fe02ea8531357b5ff9/crates/surrealkit/src/mcp/tools/) as the inventory. The 11 `rollout_*` tools map to K18–K28. Compare `project_info`, `init`, `setup`, `sync`, `seed`, `apply`, `compat_status`, `compat_raise`, `typegen` and `test` with K03–K14, K32 and K37. Verify the three behaviour hints and confirmation schema per tool. Check that simultaneous calls keep target, identity and output isolated. A temporary test database must be cleaned up even when a suite fails.
