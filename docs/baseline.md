# Planning baseline · 28 December 2026

[Delivery plan](../PLAN.md) · [Reproduction commands](../README.md#try-it) · [Live procedure](../README.md#disposable-live-test)

This historical run predates the Claret rename. Use the current commands linked above to repeat the checks. The [workspace](../workspace.blood) used Blood 0.0.25, store vintage `e480e909`, Apple Clang 21.0.0 and arm64 macOS.

- The [lockfile](../package.lock) SHA-256 before and after was `d6c6aa0673605e46e3d80cd1470dfc8531cd71f9d356e31b3ce9ef8cbd2d90fe`.
- Both [reference checkouts](../references/README.md) were clean at the specified revisions. Surqlize Effect was at `fd11d7bcb14df8dd917529d96159f227d5af7baf` and SurrealKit at `606b3a029a55addbf425b9fe02ea8531357b5ff9`. The three local reference archives passed their checksum checks (exit 0).
- Used two fresh Docker memory servers on Colima with the [README image digest](../README.md#disposable-live-test). Both reported `surrealdb-4.1.5`. Each used a random root password, loopback-only port, temporary loopback forward, disabled outbound networking, namespace `bloody_local` and unique fictional `dev_bloody_*` databases. Both servers stopped and the temporary forwards were cancelled.

## Workspace results

| Command | Exit | Observation |
| --- | --- | --- |
| `blood pkg fetch` | 0 | Five verified dependencies in the normal local cache |
| `blood --frozen check` | 0 | Passed |
| `blood --frozen lint` | 0 | Zero findings |
| `BLOODY_SURREAL_INTEGRATION=0 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test` | 0 | 29 passed, 1 expected skip, 0 failures |
| `blood --frozen build bloody.main -o build/bloody` | 0 | Built the CLI |
| `./build/bloody --help` | 0 | Advertises query, check, typegen and plan |
| `./build/bloody check examples/schema.surql examples/select.surql` | 0 | Empty findings |
| `./build/bloody typegen examples/schema.surql` with each of `blood`, `ts`, `json` | 0 each | Output inspected. Generated code was not compiled. |
| `./build/bloody plan demo examples/before.surql examples/schema.surql` | 0 | Two field additions and one index in the target snapshot |
| Same schema on both sides of plan, invalid typegen format | 1 each | Expected refusals |
| Bound `RETURN $name` through `./build/bloody query` | 0 | Expected fictional value |
| `BLOODY_SURREAL_INTEGRATION=1 BLOOD_NO_VERDICT_CACHE=1 blood --frozen test --all-errors` | 0 | 30 passed, 0 failed, 0 skipped, 0 refused |

The first sandboxed fetch failed with exit 1 because the normal cache was unavailable and the fallback could not resolve GitHub. The fallback also lacked package receipts, so the initial frozen commands could not run. The table records the successful rerun using the verified local cache. The first sandboxed Docker inspection also exited 1. The local engine then verified the pinned digest.

The same 30 cases ran in both modes. The offline suite covers [four client](../lib/client_tests.blood), [ten builder](../lib/query_tests.blood), [six schema](../lib/schema_tests.blood) and [nine rollout](../lib/rollout_tests.blood) cases. The [one live consumer test](../cli/integration_tests.blood) signs in, creates, filters, decodes, verifies a forced rollback, deletes and checks absence.

## Additional observations

These were one-off CLI probes with fictional input. The live probes sent reviewed SQL through `bloody query`. They did not invoke the ORM builders. Keep the cases open until the corresponding library behaviour and negative paths are tested.

| Cases | Procedure and exit | Observed result |
| --- | --- | --- |
| M01 | Pass a synthetic access key in an offline `DEFINE ACCESS` to `plan` (0). Check the output in memory. | The marker appeared in stdout. [CLI plan](../cli/main.blood#L38) serialises the complete plan. No real key was used. |
| K16, K22 | Initialise revision 0. Within a transaction define a table, update to 1, throw before commit (1) and re-read from a new connection (0). Repeat without the throw (0). | Abort left the table absent and revision 0. Commit left the table present and revision 1. INFO expanded the table declaration with type and permissions. This proves one DDL and metadata pattern under root on a memory engine. |
| C07, C12 | Send two updates separated by a deliberate throw outside a transaction (1). Re-read both records (0). | Both updates persisted. The CLI reported failure at statement 2. [Result handling](../lib/client.blood#L110) stops at the first error. The caller cannot infer that later statements were skipped. |
| C10–C11 | Return NONE, NULL, text resembling a record, a record ID and a decimal. Check server type predicates separately (0 each). | JSON rendered the first pair as null, the second pair as identical strings and the decimal as text. The server distinguished the types. Decoding arbitrary JSON alone cannot recover them. |
| Q03–Q04 | Use bound record targets and payloads for CREATE MERGE and CREATE PATCH, then read both records (0 each). | Both rows persisted. The [builder](../lib/query.blood#L816) rejects both forms. Separately, [SET](../lib/query.blood#L752) replaces earlier data while the fork test (`tests/integration/partial-writes.test.ts#L215`) expects both assignments. |
| Q09, Q18 | Define an enforced relation, create one valid edge (0), try a missing endpoint (1), traverse and count (0). | The expected neighbour was present and the edge count stayed at one. |
| Q30 | Invoke a custom function that performs an UPSERT from a SELECT and read its marker (0). | The write persisted. [Select.build_named](../lib/query.blood#L608) currently sets the write flag to false for every SELECT. |

## Evidence still needed

The reference suites were inspected as source and were not executed. No differential pass, scoped two-user run, transport fault injection, persistent restart, concurrency test, restore rehearsal, full code-generation check or benchmark is claimed. The table creation probe did not exercise a native rollout executor. [Rollout changes](../lib/rollout.blood) still describe in-memory transitions.
