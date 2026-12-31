# Claret delivery plan

> [!NOTE]
> **Roadmap status (31 December 2026 — Milestones 1–6 + Blood `0.0.28` upgrade, live SurrealKit + `effect-surrealkit` diff, and external host adapters complete):** All six milestones and post-M6 hardening tracks have been implemented and verified against Blood `0.0.28` (`ok: 0 lint findings` repo-wide) and SurrealDB `4.1.5` (`492/492` workspace tests passing live with `0` offline-only native groups, `5/5` VM fuzz suites = `320` cases, `3/3` persistent SurrealKV container restarts, `27/27` live side-by-side differential scenarios [`D01–D14` vs Surqlize Effect + `S01–S10` vs SurrealKit `1.0.0` + `E01–E03` vs `effect-surrealkit`] + `18/18` upstream `effect-surrealkit` Vitest suites [`378` pass, `0` fail, `2` HTTP skips] with `0` unexpected mismatches and `0` `Ref Skipped` groups, and `36` Claret + `17` Surqlize pinned Blood `0.0.28` benchmark scenarios). External non-Blood host adapters live strictly outside `workspace.blood` and are implemented and verified in [`adapters/ts/`](adapters/ts/README.md) (`C22–C26`, `M09`, `K42`, `K45`: `54/54` tests) and [`adapters/rust/`](adapters/rust/README.md) (`K41` proc-macros: `12/12` tests + `22` compile-fail checks). Only the embedded in-process Rust SurrealDB `4.0.0` `mem://` engine (`K31`/`K41`), Arrow columnar decoding (`C11`), and Blood `0.0.28` pre-alpha TLS/crypto auditing remain open (local loopback development only). See [docs/comparison-report.md](docs/comparison-report.md), [docs/baseline.md](docs/baseline.md), [docs/adapters-m5.md](docs/adapters-m5.md), and [CHANGELOG.md](CHANGELOG.md).

**First milestone — reliable write outcomes.** A caller should know when a write succeeded, when it failed and when the evidence is incomplete. A migration executor and an offline queue both depend on that distinction.

The [28 December 2026 baseline](docs/baseline.md) passed 30 tests with the live fixture enabled. One test reaches the database. Separate probes found a key in plan output, a write inside a SELECT and two persisted writes on either side of an error. These findings set the order below.

## First implementation tasks

Keep the public library in `lib/` and exercise it as a consumer from `cli/`. Start tasks 1 and 2 together. Use the fixture from 2 to finish 3–5. Write each regression against the current behaviour before changing it.

| Order | Change | Evidence needed to finish |
| --- | --- | --- |
| 1 · Protect schema output | **M01, Q29.** Separate review output from executable definitions in [schema](lib/schema.blood), [rollouts](lib/rollout.blood) and [CLI plan](cli/main.blood). Initially refuse sensitive forms that cannot be safely represented. | Test a synthetic key in both input files, an escaped key and harmless quoted prose. No secret reaches stdout, stderr or persisted history. Ordinary plans remain reviewable. Redacted text cannot be applied. |
| 2 · Repeatable live fixture | **C01, C04–C05, Q01.** Turn the [README procedure](README.md#disposable-live-test) into one repeatable test command. Keep Docker and any temporary port forwarding in test setup. Use a separate observer session and a unique database per case. | Verify version, random credentials, loopback binding, denied egress and cleanup on failure. Run twice on fresh servers with the verdict cache off. Preserve the existing hostile-string regression and verify the second tenant is unchanged. |
| 3 · Account for every statement | **C06–C09, C12, Q30.** Carry possible writes through nested expressions, custom calls and trusted SQL in [query](lib/query.blood). Preserve dispatch, acknowledgement and decode phases in [client](lib/client.blood). | A bad binding sends nothing. An acknowledged write followed by a bad decoder stays acknowledged. A lost reply to a writing SELECT is uncertain. A multi-statement failure records other effects. Test the same script inside and outside a transaction. |
| 4 · Prove stored rows and edges | **Q02–Q11, Q18.** Test repeated SET, CREATE MERGE and PATCH, duplicate INSERT, guarded UPDATE and UPSERT, DELETE and an enforced relation. Compare bindings, return shape and a fresh read. | Preserve both distinct SET assignments and specify conflicting assignments. Reject accidental bulk changes. Traverse the valid edge both ways. A missing endpoint leaves the edge count unchanged. Update [query semantics](QUERY.md) with any behaviour change. |
| 5 · Lose the commit reply | **C13–C15.** Implement one owned transaction lifecycle for manual and callback use. Inject failure immediately before and after forwarding COMMIT as described in [C15](docs/client-parity.md#wire-values-and-transactions). | One attempt, no blind retry or late cancel. A fresh session sees zero or one marker and a matching counter. Verify a real conflict separately. A repeated reconciliation changes nothing. |

**Exit demonstration.** Run the five scenarios from a clean fixture, show a redacted result for each and reconcile the interrupted write from another session. Record the frozen checks and live counts. Keep database-changing rollout commands behind the later migration tests.

### How to classify a write

| Evidence | What the caller can conclude |
| --- | --- |
| Validation failed before dispatch | Nothing was sent. The caller can correct the input. |
| The server confirmed a rejection or transaction abort | Only the rejected operation or aborted transaction is known to have failed. Identify a conflict only from structured evidence. |
| An independent sequence contains an error | Report each known result and flag missing results. Earlier and later writes can both have succeeded. Never replay the whole sequence automatically. |
| The server acknowledged the final write or commit, then local decoding failed | Report the successful write and the decode failure separately. Read back the result without repeating the write. |
| A write may have reached the server and the final receipt is absent or invalid | Preserve `UnknownCommit`. Check the operation marker or durable revision from a new session. If the evidence remains inconclusive, leave the outcome unknown. |

Track statement results separately from the enclosing transaction. A successful statement inside an open transaction cannot establish that the transaction committed.

## Delivery sequence

| Milestone | Status | Work and dependencies | Acceptance |
| --- | --- | --- | --- |
| 1 · Write outcomes | **Complete** ([baseline](docs/baseline.md)) | Tasks above. Also inventory every public builder against the Q cases and add valid and invalid construction fixtures. | Repeatable live ORM, graph, rollback and lost-reply tests, with independent observations. |
| 2 · Typed client and ORM | **Complete** ([baseline](docs/baseline.md)) | After the fixture, develop scoped sessions and value codecs in parallel. Compare JSON and a native binary candidate before choosing a lossless representation. Use the same field model for validation, schema and generated types. C01–C15, Q01–Q54, K43–K44. | Two actors cannot inherit each other's permissions, variables or transactions. Unsupported values fail explicitly. Valid generated Blood compiles and decodes real rows. Invalid fields, links and operands fail before dispatch. Exercise expression and graph results on the server. |
| 3 · Durable migrations | **Complete** ([baseline](docs/baseline.md)) | Begin read-only INFO comparisons alongside 2. Require 1 and scoped sessions before applying changes. Reuse the [pure transitions](ROLLOUT.md) and test M01–M08, K07–K10 and K15–K30. | After a client restart, history, managed catalog and revision agree. Race two writers, fail a step, lose a reply, change a manifest and inject drift. Refuse stale or unobservable state. Rehearse rollback and restore into a fresh database, checking records and unmanaged objects. |
| 4 · Projects, CLI and generation | **Complete** ([baseline](docs/baseline.md)) | Read versioned fixture copies early. Wire command execution to the library after 3. M05–M10, K01–K39. | Verify config precedence, templates, modules, seeds, TOML and JSON formats, CLI exits, static source locations, watch and deterministic Blood, TypeScript and JSON generation. Run isolated suites with two real record users and machine-readable reports. |
| 5 · Subscriptions and integrations | **Complete** ([baseline](docs/baseline.md), [adapters](docs/adapters-m5.md)) | Start subscriptions after 2. Require 1 for offline replay and 3–4 for multi-target execution. C16–C26, K04, K36, K40–K45. | Prove resynchronisation after disconnect, bounded queues, permission changes, optimistic rollback and identity-scoped replay. Report partial target failures separately. External host adapters verified independently outside `workspace.blood` ([`adapters/ts/`](adapters/ts/README.md) & [`adapters/rust/`](adapters/rust/README.md)); embedded Rust `4.0.0` `mem://` engine remains open. |
| 6 · Comparison report | **Complete** ([comparison report](docs/comparison-report.md)) | Run equivalent reference and Blood cases as each feature lands, then repeat the complete inventory on fresh databases. | Record each match, difference, unsupported feature and skip with evidence (`135/135` groups accounted for with `0` `Ref Skipped`; `27/27` live differential scenarios [`D01–D14` + `S01–S10` + `E01–E03`] + `18/18` upstream `effect-surrealkit` Vitest suites; `36` Claret [`Blood 0.0.28`] + `17` Surqlize pinned benchmarks with sample sizes, cold and warm runs, and latency percentiles). |

## Acceptance inventory

All **135 parity test groups** are accounted for in [docs/comparison-report.md](docs/comparison-report.md) (**`107` `Match`**, **`18` `DocumentedDivergence`**, **`0` `NativeVerified (Ref Skipped)`**, **`8` `External Host Verified`**, **`2` `Partial (Embedded Engine Open)`** = **`135`**; **`0` `Ref Skipped`**, **`0` purely open external host groups**):

| Cases | Scope | Verified Verdict Breakdown |
| --- | --- | --- |
| [C01–C26](docs/client-parity.md) | Sessions, values, transactions, live queries, stores and four framework adapters | `19` Match, `2` DocumentedDivergence, `0` NativeVerified (Ref Skipped), `5` External Host Verified (`C22–C26`), `0` Partial = **26** |
| [Q01–Q54](docs/query-parity.md) | Typed ORM, writes, projections, graph, schema contracts and functions | `53` Match, `1` DocumentedDivergence (`Q31`), `0` NativeVerified (Ref Skipped), `0` External Host Verified, `0` Partial = **54** |
| [M01–M10](docs/migration-parity.md) | Surqlize migration API, access-key handling, history and commands | `4` Match, `5` DocumentedDivergence, `0` NativeVerified (Ref Skipped), `1` External Host Verified (`M09`), `0` Partial = **10** |
| [K01–K45](docs/kit-parity.md) | SurrealKit projects, rollout lifecycle, testing, code generation, MCP, Vite and Effect tooling | `31` Match, `10` DocumentedDivergence, `0` NativeVerified (Ref Skipped), `2` External Host Verified (`K42`, `K45`), `2` Partial (`K31`, `K41` embedded `4.0.0` engine) = **45** |

For each case record the exact reference test and revision, Blood test name, compiler and engine versions, fixture, exit codes, skips, observed differences and decision. Compare separate databases with identical fictional inputs. Normalise only incidental differences such as generated IDs, preserving link identity, order where specified, cardinality, types and missing fields. A passing renderer or skipped live test supplies no execution evidence.

## Proposed compatibility choices

- **Keep deletion explicit.** Preserve Blood's opt-in pruning even though Kit normally prunes. Scope ownership by database and module. Require a reviewed removal list and a tested restore path before destructive phases.
- **Keep one native history per target.** Compare the expected revision inside the transaction that applies reviewed SQL and saves its outcome. Bind metadata values. Keep DDL separate from application DML. Reject unsupported operations if atomicity cannot be demonstrated. Reconcile uncertain outcomes using a fresh connection and the recorded revision, manifest identity and observed schema.
- **Keep histories distinct.** Inspect Surqlize history and Kit manifests through separate readers. Preserve the originals. Reverse active native rollouts only. A completed rollout needs a new reviewed change. A schema reversal alone cannot recover lost data.
- **Keep the runtime native.** Retain Blood 0.0.28, the workspace lock and SurrealDB 4.1.5 on loopback. Reference programs and host-specific tools run separately. Record version differences, especially Kit's embedded 4.0.0 engine. Existing databases, production use, publishing and neighbouring projects remain outside the [brief](PROJECT_BRIEF.md).
