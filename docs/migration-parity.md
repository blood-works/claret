# Surqlize migrations and CLI

The [fork](../references/README.md) at `fd11d7bcb14d` exposes a separate migrator (`src/migrator/index.ts`) and a CLI (`src/cli/index.ts`). These have different history and rollback rules from [SurrealKit](kit-parity.md). Use Blood 0.0.25 and SurrealDB 4.1.5. All M cases are proposed and open.

Reference tests are under `references/surqlize/tests/`. Expand U to `unit` and I to `integration`, then add `.test.ts`. Blood anchors refer to [schema tests](../lib/schema_tests.blood), [rollout tests](../lib/rollout_tests.blood) and the [current CLI](../cli/main.blood). Record CLI exit, stdout, redacted stderr, catalog, history and retained data. Use fresh fictional fixtures for each implementation.

| Case and public surface | Reference | Blood starting point | Acceptance |
| --- | --- | --- | --- |
| M01 Safe preview and history | U/migrator/secrets, I/cli | CLI plan currently emits the key | Test mixed case, escaped strings, nested queries, access and user credentials on both sides of a change. A synthetic secret must never appear in a preview, error, snapshot or history. Refuse unsupported sensitive definitions. Never execute redacted text. |
| M02 `canonicalise`, `equivalent` | U/migrator/canonical | snapshot canonicalizes | Compare server and authored defaults, option unions, whitespace, paths and permission order. Detect changed rules, comments, values and types. Normalisation must be idempotent. |
| M03 `introspect`, `MIGRATIONS_TABLE` | I/migrate, U/migrator/migrate | catalog drift uses supplied inputs | Read database and table INFO with scoped access. Exclude tool metadata including `_migrations`. Treat partial visibility as unknown. Preserve unrelated entities. |
| M04 `diff` | U/migrator/diff | modified definitions | Compare ordered changes, display form, up and reverse steps for create, change, rename and removal. Test dependency order, retained records, explicit `removeMissing` and a name collision. |
| M05 `plan`, CLI `plan` and `diff` | I/cli, I/migrate | CLI plan compares two files | Two live previews leave metadata and schema unchanged. After apply report no changes. Document how this differs from an empty offline rollout, currently exit 1. |
| M06 `migrate` and CLI `migrate` | I/migrate, I/cli | pure sync preview | First run applies once and the second is a no-op. Exercise non-interactive refusal, a mid-script failure and a lost acknowledgement. Compare actual effects. Require atomic effects and metadata for the native path. |
| M07 `applied`, `checksum` and CLI `status` | U/migrator/migrate, I/cli | in-memory history | Read oldest first. Test empty history, Unicode, reordered statements and edited history. Check legacy digest compatibility on copies. Detect alterations to both forward and reverse instructions in native manifests. |
| M08 `rollback` and CLI `rollback` | I/cli, U/migrator/migrate, U/migrator/secrets | active rollout reversal | Exercise latest change, empty history, no confirmation, mismatched digest and unrecoverable access keys. Verify actual records. Keep completed native rollouts terminal and plan a new compensating change. |
| M09 CLI `init` and `validate` | I/cli, U/cli/schema | CLI check reads DDL | Scaffold in a temporary directory, validate offline, deduplicate repeated definitions and refuse missing or empty input and unexpected overwrites. Translate reviewed declarations to native inputs. Treat executable TypeScript loading as a host operation. |
| M10 CLI `config` and command routing | U/cli/config, I/cli | CLI help and environment | Check help, unknown command, unreachable target and each setting from defaults through file, named environment, `SURREAL_*` and flags. Fail unknown environments and verify target and redaction. Keep these settings separate from Kit configuration. |

## Rules for comparing history

The fork's implementation (`src/migrator/migrate.ts`) submits schema SQL and records history in separate calls. Its rollback deletes the latest entry. Its history reader can create a metadata table. Compare these side effects on isolated reference databases. In Blood, keep status read-only and retain an audit trail. Import legacy history for inspection only until the format, target and observed definitions agree. Do not infer authority to reverse SQL from a checksum.
