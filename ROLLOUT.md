# Schema changes and rollouts

Claret uses ordered SurrealQL definitions and JSON snapshots. Pass reviewed application-owned SQL to `claret.schema_snapshot`. Each entry records the catalog identity, the canonical definition, and the corresponding removal. Arrange prerequisite definitions before those that use them. Expansion follows the desired order and removals follow the reverse of the source order.

| Operation | Library function | Result |
| --- | --- | --- |
| Baseline | `baseline_rollout(state, observed)` | Adopt a reviewed initial catalog without applying DDL |
| Preview | `plan_rollout(id, before, after, allow_modified)` and `preview_rollout(plan)` | Review expansion, contraction, reversal, and modified definitions |
| Start | `start_rollout(state, plan)` | Add new definitions and apply approved modifications |
| Complete | `complete_rollout(state, id)` | Remove stale managed definitions after application cutover |
| Roll back | `rollback_rollout(state, id)` | Restore previous definitions and remove additions from an active rollout |
| Repair | `repair_rollout(state, id, outcome, observed)` | Update metadata after the supplied observation matches the requested outcome |
| Sync | `sync_schema(state, desired, options)` | Reconcile in one change, with optional explicit pruning |
| Seed | `seed_schema(state, name, sql, force)` | Run a reviewed DML script once per SHA-256 digest unless forced |
| Check | `check_schema_drift(state, observed)` and `lint_rollout_chain(plans)` | Verify a supplied catalog and an ordered manifest history |

```blood
let current = claret.schema_snapshot("DEFINE TABLE item SCHEMAFULL;")?
let desired = claret.schema_snapshot("DEFINE TABLE item SCHEMAFULL; DEFINE FIELD label ON TABLE item TYPE string;")?
let adoption = claret.baseline_rollout(claret.RolloutState {}, current)?
let plan = claret.plan_rollout("001_add_label", current, desired, false)?
let preview = claret.preview_rollout(plan)?
let start = claret.start_rollout(adoption.state, plan)?
```

These functions prepare pure transitions. A `RolloutChange` contains the ordered SQL and next metadata. Apply both in the same database transaction, comparing the stored revision against the input revision inside that transaction. Treat transport failure after dispatch as an unknown outcome and inspect the durable revision and history before retrying. Keep one state record per target database. Save the complete reviewed manifest under a stable rollout ID. An existing ID must keep the same manifest, including after rollback.

Rollout start leaves an active rollout for explicit completion, even when there are no removals. During that window the same ID can be rolled back. Completion is terminal. Rollback restores definitions only. It cannot undo data changes made while a definition was active, and removing a newly added table can delete its records. Review dependencies and backup and restore before any destructive phase. Plain `DEFINE` for additions detects conflicts with existing definitions. Only reviewed modifications and definition restoration use `OVERWRITE`.

Sync preserves unlisted objects by default. Set `prune: true` to remove previously managed objects omitted from the desired snapshot. Set `allow_empty: true` together with pruning if all managed definitions should be removed. Baseline and repair observations belong to the same database and catalog scope. Drift detection compares canonical definition text and tolerates a different entity order. Database-normalized definitions may require preparing both snapshots from equivalent catalog output. Unmanaged objects and tool metadata should be excluded from the observed managed catalog.

Use `resolve_schema_modules` to resolve an ordered set of schema modules and their dependencies. Use `expand_schema_template` for case-insensitive textual substitutions such as `${TABLE}` in trusted authoring input. `$${TABLE}` escapes a placeholder. Construct the variable map from your configuration before expanding and parsing the SQL. Use runtime query bindings for application data.

SurrealKit manifest and metadata formats are separate. Migrating an existing SurrealKit deployment requires reviewing a baseline and preserving its old history. This library does not provide SurrealKit's TOML import, automatic filesystem watch, or cross-target orchestration. The metadata repair entry point requires a trusted observation and coordination with any writers applying DDL outside the rollout transaction.
