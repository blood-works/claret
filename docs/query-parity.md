# ORM and query acceptance matrix

> [!NOTE]
> **Milestone 6 verified status (Blood `0.0.28` · 31 December 2026):** See [docs/comparison-report.md](comparison-report.md) (Section 4.2) for the authoritative per-group verdicts, Blood test mappings, and live `D01–D14` differential evidence across `Q01–Q54` (**54 groups**: **`52` `Match`**, **`1` `DocumentedDivergence`** [`Q31` — loopback guard and SurrealDB `4.1.5` `DEFINE API` `string | bytes | NONE` response-body contract], **`1` `NativeVerified (Ref Skipped)`** [`Q54` — native Blood `record::*` verified live on `4.1.5` and matched in `D08`; pinned SurrealKit `packages/effect-surrealkit` Vitest suite skipped on host lacking offline JS cache], **`0` `External Host Verified`**, **`0` `Partial (Embedded Engine Open)`**). `Q52` (`http::*`) is verified for SQL rendering, `writes = true` propagation, and `--deny-net` egress refusal only. The tables below preserve the original Milestone 0 acceptance definitions and starting anchors verbatim.

Target Blood 0.0.25 and SurrealDB 4.1.5 against [Surqlize Effect](../references/README.md) at `fd11d7b`. The tables below preserve the original 28 December 2026 acceptance definitions and Milestone 0 starting anchors verbatim (see [docs/comparison-report.md](comparison-report.md) for current Milestone 6 verdicts and full Blood test mappings). Each Q number and its short name identify a Blood test group, with variants for every named operation. Unit and compile fixtures live under `lib/` and consumer scenarios under `cli/`.

- Reference paths start at `references/surqlize/tests/` and omit `.test.ts`. Expand `I/` to `integration/`, `U/` to `unit/` and `F/` to `unit/functions/`.
- Blood anchors `q` and `s` give starting lines in [query_tests.blood](../lib/query_tests.blood) and [schema_tests.blood](../lib/schema_tests.blood). `live` means the [consumer smoke case](../cli/integration_tests.blood). A dash marks a proposed case without a direct test identified.
- For each builder check the original and derived statements, valid and invalid input, SQL, binding values, cardinality and write flag. Use the same fictional fixture on separate fresh loopback databases. Compare decoded rows and read back writes independently, including a second tenant that must remain untouched. Allow placeholder renaming and documented identifier quoting differences. Preserve order where requested, duplicate rows, missing keys and nulls. Record any reference failure on 4.1.5 separately.
- Start with Q01–Q09. The live smoke already covers a quote, semicolon, Unicode, literal dollar reference, rollback and deletion. Extend it with a second row, graph and repeated writes. Compare the stored fields before changing [the documented clause replacement rule](../QUERY.md).

## First regressions

| Case and family | Reference | Blood | What to prove |
| --- | --- | --- | --- |
| Q01 Prepare and display | U/query/prepare, U/query/immutability, U/query/identifier-escaping | q9, q30, live | Reuse a base query with different values through `build` and `build_named`. Reject malformed paths and prefixes. Keep trusted syntax separate. The fork can bind tables while Blood quotes validated names. |
| Q02 Record and table targets | U/query/polymorphic-select, I/queries | q56, q67 | Round-trip text, integer, array and object keys and mixed ID lists. Distinguish text from numbers. Reject scalar compound keys and empty lists. |
| Q03 CREATE and partial rows | I/partial-writes, U/query/create | q42, live | Compare empty, CONTENT, MERGE, PATCH and REPLACE with defaults and absent required fields. Distinguish validation rejection from a committed row decoded into an incompatible type. Blood rejects CREATE MERGE and PATCH and lacks REPLACE. |
| Q04 SET and UNSET | I/partial-writes, I/set-dotted, I/set | q67 | Set name, then score, and read both back. The fork retains both while Blood replaces the first SET. Exercise unset alongside set, arithmetic, extension and nested writes. Reject an incomplete dotted parent on CREATE or RELATE. |
| Q05 UPDATE and modification methods | U/query/update, I/modifications | q67 | Compare CONTENT, expression content, MERGE, PATCH and replacement against a row with siblings. Reject empty assignments and missing data. Check a stale condition and require explicit intent for bulk writes. |
| Q06 UPSERT | U/query/upsert, I/only | — | Check insert then update, a false predicate and conflicting unique keys. Compare returned and stored rows. Reject a missing data clause. |
| Q07 INSERT | U/query/insert, I/crud | q119 | Check single, batch, expression and relation input. Exercise duplicate arithmetic with the input row, IGNORE and conflicting IGNORE plus duplicate instructions. Verify counts and values. |
| Q08 DELETE | U/query/delete, I/delete-return | q67, live | Delete exactly one matching key and then retry the predicate against absent data. Verify returned shape and survivor. Reject data clauses. |
| Q09 RELATE | U/query/relate, I/relate-return, U/schema/edge | s39 | Create a keyed and unkeyed edge, read both endpoints and project edge data. Exercise OR UPDATE and a missing enforced endpoint. Reject OR UPDATE on other verbs. |

## Result shapes and navigation

| Case and family | Reference | Blood | What to prove |
| --- | --- | --- | --- |
| Q10 Return modes | I/return-projections, I/delete-return, I/relate-return | q67, q119 | For each write compare default, NONE, BEFORE, AFTER, DIFF, projection and ONLY, including empty results and unsupported combinations. Reject empty return projections. |
| Q11 SELECT and ONLY | I/only, U/types/query-shape | q56, live | Compare wildcard, VALUE, alias, OMIT and nested projection shapes. Exercise zero, one and multiple matches. A missing record must never masquerade as a populated row. |
| Q12 WHERE and object filters | I/where-chaining, I/object-filters, F/filters, F/not | q9, q67 | Compare chained predicates with grouped AND, OR, negation, ranges, expression equality, membership and containment. Test false and empty sets. Blood lacks a direct object filter API. |
| Q13 Sorting and paging | I/select-clauses, I/order-by-callback | q9 | Compare ascending and descending with a tie-breaker, LIMIT, START and random order membership. Reject invalid sort paths and check for leaked sort aliases. |
| Q14 Grouping and SPLIT | I/grouping, F/count | — | Compare count of rows and expressions, GROUP ALL, grouped aliases, split arrays and an empty group. Exercise invalid ungrouped projection. |
| Q15 FETCH and linked records | I/fetch, I/model | — | Resolve nested links and arrays while retaining projected fields. Compare absent and wrong-table links. |
| Q16 Subqueries and expression sources | I/only, U/query/select | q86 | Use scalar and vector subqueries in a projection and as sources. Detect extra nesting, wrong result types and binding collisions. |
| Q17 Hints, plans and timeouts | I/select-clauses for timeout, [Blood extensions](../lib/query.blood) for hints and EXPLAIN | — | Check named index and NOINDEX with EXPLAIN and FULL on 4.1.5. Test missing index and timeout errors. Keep extensions separate from fork parity. |
| Q18 Traversal and ANY | I/traversal, U/query/traversal | q86 | Traverse two hops in outgoing, incoming and both directions, including link origins, edge filters, endpoint filters and projections. Reject empty steps and invalid adjacency. Wildcard and adjacency typing remain open. |
| Q19 Recursion | I/recursion, U/query/recursion | q145 | Compare exact depth, ranges, inclusive collection, shortest path, cycles and unreachable destinations. Reject zero, inverted and over-limit bounds. |

## Models and schema contracts

| Case and family | Reference | Blood | What to prove |
| --- | --- | --- | --- |
| Q20 orm, table, edge and model | U/schema/orm, U/schema/lookup, I/model | q42, s39 | Register table lists and named maps, resolve links and edges, reject ambiguous registration. Decode a full Blood struct and a distinct projection type. Class prototype behaviour needs a Blood method equivalent. |
| Q21 Scalar type builders and type printing | U/types/t, U/types/ddl-types, I/print-type | s67 | Check string, boolean, numeric widths, bigint, decimal, duration, bytes, geometry, point, range, date, UUID, any, never, none and null. Compare declared type and decoded value. Reject lossy coercions. |
| Q22 Composite builders | U/types/t, U/schema/assignability, I/validation | s67 | Round-trip options, records, objects, arrays, tuples, sets, unions and literals. Test bounds, missing and unknown fields, wrong target and nested invalid values. Current generated links can degrade to strings. |
| Q23 Validated writes and safe parse | U/query/validation, I/validation, U/types/set-validation | q42 | Compare per-query validation with ORM defaults. Check issue paths without values. Invalid rows in a batch must fail before dispatch when validation is enabled. Decoding alone cannot prove this. |
| Q24 Defaults, computed and read-only fields | I/defaults, I/computed, U/types/ddl-modifiers | s39 | Compare absent, explicit null and supplied values, lazy defaults and computed projections. Forbid writes to protected fields and check the stored result. |
| Q25 Field access and inferred types | U/query/nested-field-access, U/types/query-shape, U/query/partial-write-types | s54, s67 | Compile generated models and projected consumers. Compile negative fixtures separately and assert the expected diagnostic for unknown field, mismatched operand, wrong row shape and invalid link. Blood currently trusts caller-specified fields and types. |
| Q26 Define, flatten and generate schema | U/schema/flatten, U/schema/generate-schema, I/define | s39 | Compare field and table statements, nested paths, skipped definitions, order and rendered DDL. Reject duplicate identities and compare actual catalogue entries. |
| Q27 Index and event definitions | U/schema/events, U/schema/table-ddl, I/define | s39 | Check unique, full-text and vector indexes and triggered side effects. Exercise duplicate input and failing event. |
| Q28 Permissions and conditions | U/schema/condition, I/permissions | — | Compare authenticated and conditional table and field rules with two scoped actors. Verify denied reads and unchanged data after a denied write. |
| Q29 Access, analyzer, param, sequence and config | U/schema/entities, I/entities | s39 | Compare supported entity options and live definitions, flag unsupported variants and reject injected second statements. Exclude secrets from snapshots and diagnostics. |
| Q30 fn, storedFunction and custom calls | U/schema/function, U/query/call-validation, I/functions | q30 | Execute a pure and a writing function. Reject bad arity and argument types. Preserve possible writes through nested SELECT and ambiguous disconnect. Blood currently compiles SELECT with `writes = false`. |
| Q31 api and API client | U/schema/api, U/query/api, I/api | — | Check loopback path, method, body, headers, success and non-2xx responses. Reject invalid requests before sending and redact malformed response errors. |

## Expressions and standalone functions

Each family needs operand and return-type checks against `F/return-types` plus the named fixture. A generic `call<T>` with caller-chosen output does not establish type safety. Compare evaluated values on 4.1.5 where available. Record unsupported and blocked calls separately.

| Proposed case | Reference | Blood | Positive and negative probes |
| --- | --- | --- | --- |
| Q32 String | F/string | q131 | Prefix, suffix, contains, case, length and fuzzy comparison on Unicode, empty strings and a wrong operand type. |
| Q33 Array | F/array, I/array-methods | — | Count, distinct, first, last and indexed access including empty and out-of-bounds cases. |
| Q34 Number and math | F/number, F/math | — | Add, subtract, multiply and aggregate signed values. Check empty input and invalid numeric domains. |
| Q35 Option | F/option | q131 | Contrast NONE, NULL and zero through predicates, coalescing and unwrap. Check a missing required result. |
| Q36 Date and time | F/date, F/time, I/date-methods | — | Compare UTC conversion, year boundaries and current time within bounds. Reject malformed dates. |
| Q37 Duration | F/duration | — | Check unit conversions, zero and precision limits. |
| Q38 Bytes | F/bytes, I/bytes | — | Measure binary values containing zero and reject ordinary text where bytes are required. |
| Q39 Encoding | F/encoding | — | Round-trip base64 and check invalid input. |
| Q40 Geo | F/geo | q131 | Check distance and coordinate order, valid bounds and out-of-range points. |
| Q41 Search | F/search | q104 | Index a small corpus, match, score and highlight. Test no matches and invalid references. |
| Q42 Vector and KNN | F/vector, I/knn | q104 | Compare distances and nearest IDs with unambiguous ranks. Reject invalid dimensions, zero neighbours and zero search effort. |
| Q43 Object | F/object | — | Compare keys, values and entry round-trip. Test malformed entries. |
| Q44 Set | F/set | — | Compare union, difference and intersection with duplicates, empty sets and invalid input. |
| Q45 Meta | F/meta | — | Extract table and key from a record and exercise a non-record. |
| Q46 Parse | F/parse | — | Compare URL components and fictional email components with invalid strings. |
| Q47 Type conversions | F/type | — | Convert valid scalar and record values and exercise invalid casts. |
| Q48 Value | F/value | — | Verify diff then patch reproduces the target. Exercise a malformed patch path. |
| Q49 Random | F/rand | — | Assert membership, range and shape. Exercise empty choices and inverted bounds. |
| Q50 Session expressions | F/session | — | Check database and namespace across two isolated sessions and a missing access context. Never log tokens. |
| Q51 Sleep | F/sleep | — | Check a bounded delay and an earlier request deadline with cleanup. |
| Q52 HTTP functions | F/http | — | Compare method rendering and bound bodies. Assert denied egress on the isolated server. Leave successful outbound execution unverified. |
| Q53 Crypto wrappers | F/crypto | — | Check function names and bound fictional input against standard library outputs where supported. Reject wrong argument types. |
| Q54 Record functions | [Effect engine cases](../references/surrealkit/packages/effect-surrealkit/test/functions-engine.test.ts), [record signatures](../references/surrealkit/packages/effect-surrealkit/src/functions/generated/record.ts) | q56 for input | Compare existence, ID, table aliases and edge detection with present and missing keys. Reject a plain string masquerading as a record. |
