# Client, transaction and subscription tests

Compare Blood 0.0.25 on SurrealDB 4.1.5 with [Surqlize Effect 0.1.0-effect.2](../references/README.md) at `fd11d7bcb14d`. Under `references/surqlize/tests/`, U means `unit/` and I means `integration/`. Append `.test.ts` to each test stem. The fork uses the JavaScript SDK. Its session tests and store codec provide examples, with extra driver requirements drawn from the [brief](../PROJECT_BRIEF.md).

Every row is open. Each ID and case name identifies a proposed Blood test group. Put deterministic frame, codec and state tests in `lib/` and run public consumer scenarios from `cli/`. **Partial** means related code or tests exist. All other cases are new. Existing anchors are [client tests](../lib/client_tests.blood), [smoke](../cli/integration_tests.blood) and [driver](../lib/client.blood). Run equivalent native and reference scenarios separately on clean loopback fixtures with fictional data. Record any skipped reference case.

## Session and execution

| ID and proposed case | Family and reference | Evidence and acceptance |
| --- | --- | --- |
| C01 local connection | `connect_local`, sign-in, use · I/session | **Partial** smoke signs in as root. Assert selected namespace and database. Reject empty settings and port zero before connecting. Failed sign-in must prevent selection and close the socket. |
| C02 scoped identities | System, record and bearer auth · I/session, I/permissions | Exercise namespace, database, access-method and token identities. Verify two principals see only permitted rows. Reject expired credentials and never expose tokens in errors. |
| C03 session isolation | `SurrealConnection`, fork, pool lease · I/session, I/request-options | Give two sessions conflicting variables and different databases. Switching or closing one must leave the other intact. Test lease reuse after cancellation and discard if reset cannot be proved. Pooling extends the fork. |
| C04 owned lifetime | Effect `withSession`, `Session.close` · U/effect | **Partial** driver uses error cleanup and smoke defers close. Count one close per owner on success, failed acquisition after allocation and interruption. Borrowers never close. Preserve the primary failure if cleanup also fails. |
| C05 bound dispatch | Effect `query`, `Statement.bind/parameters` · U/effect, U/query/prepare | **Partial** client tests cover hostile strings and invalid JSON. Rebuild twice with different quoted Unicode and literal dollar references. Compare SQL and typed bindings separately. Malformed values send zero frames. |
| C06 prepared decoding | Effect `prepared`, `execute/fetch`, `results` · U/effect, I/errors | **Partial** smoke decodes a vector. One statement may return many rows. Reject zero or extra statement slots and wrong types. Preserve successful write acknowledgement when only the local decoder fails. |
| C07 error categories | ORM errors and Effect tags · U/effect, I/errors, U/query/duplicate-surrealdb | **Partial** client tests preserve failed index and malformed write uncertainty. Distinguish invalid input, invalid response, denial, cancellation, timeout, unavailable, conflict, unknown commit, missing, duplicate and generic failure by phase. Test selective recovery and redaction with sentinel strings. Duplicate SDK installation is host-specific. |
| C08 request scope | `signal/requestTimeout/retry/withSignal` · U/query/request-options, I/request-options | **Partial** driver sets a deadline. Abort before send and mid-flight, reject late replies, leave sibling scopes unaffected. Distinguish a client deadline from SQL TIMEOUT. Only explicit, bounded retries on proven conflicts may repeat a write. |
| C09 response routing | RPC exchange and receipt · U/effect, driver | **Partial** driver expects one serial at a time. Interleave a notification and a valid reply. Inject wrong ID, malformed envelope, timeout and disconnect. Quarantine unusable sockets and preserve uncertainty after possible dispatch. Test reordered replies before enabling multiplexing. |

## Wire values and transactions

| ID and proposed case | Family and reference | Evidence and acceptance |
| --- | --- | --- |
| C10 value fidelity | Bind and decode, optional and nested values · U/store/outbox, I/bytes, I/set | **Partial** JSON handles smoke fields. Round-trip absent, NONE, NULL, arrays, objects, sets, bytes and compound record keys through the server. Compare server type and value. Reject malformed values and ensure ordinary objects resembling tags stay ordinary. |
| C11 precision limits | Numbers, dates, durations, UUID, geometry and vectors · U/store/outbox, I/date-methods, I/knn | Compare decimal scale and value, large signed integers, fractional times, coordinates and vector elements. Probe JSON and a binary path separately. Reject unsupported lossless writes before sending. Record unsupported reads explicitly. |
| C12 atomic batch | `batch/BatchQuery.execute` and request options · U/query/batch, I/batch | Use repeated parameter names with different values and verify ordered typed results. Empty input sends nothing and honours cancellation. Fail the middle statement, identify the causal failure despite skipped slots and verify zero changes from a second session. |
| C13 manual lifecycle | `transaction()/commit/cancel/validated/withSignal` · U/query/transaction, I/transactions, I/request-options | **Partial** smoke verifies a thrown SQL transaction rolls back. Prove interactive visibility before and after commit, explicit cancel, preserved validation and scope. Reject inner batch, double finalisation and use after close. |
| C14 callback lifecycle | ORM callback and Effect `transaction` · I/transactions, U/effect | Commit once on success and cancel once on body failure or interruption. Interrupt during begin and commit and verify finalisation completes. Restrict the callback handle so it cannot commit or cancel independently. |
| C15 ambiguous commit | Effect `transaction` and conflict handling · U/effect, I/batch | **Partial** client tests handle malformed receipts. Force two writers to conflict, then separately drop a successful COMMIT reply. Distinguish proven conflict from unknown outcome. Never cancel or replay the latter. Verify one durable effect independently. |

**Fault fixture for C15.** In a disposable database initialise one counter to zero. In a single transaction increment it and insert a unique operation marker. Have a loopback test relay consume the successful commit response and close the client side before delivery. Count commit attempts and cancellations. Assert one attempt, zero cancellations and an unknown outcome. On a new connection verify the marker and counter equal to one. Repeat with a drop before forwarding the commit and wait for transaction cleanup. The client still lacks proof and the observer should find zero effects. Keep only operation counts, phases and safe outcomes in diagnostics.

## Live queries and stores

| ID and proposed case | Family and reference | Evidence and acceptance |
| --- | --- | --- |
| C16 query registration | `live/where/clearWhere/fetch/diff/return/execute` · U/query/live, I/live, I/live-record | Compare table and record targets, fetched links, filtered events and ordered patches. Verify projection capability separately from managed reconnect. Reject missing targets and malformed patches. |
| C17 subscription lifetime | `subscribe`, iteration, `id/isAlive/isManaged/kill` · I/live, I/request-options | **Partial** driver has raw `next_change` and `kill`. Route two subscriptions separately. Verify typed create, update and delete, terminal KILLED without a record, immediate unsubscribe and cleanup on scope cancellation. |
| C18 reconnect and pressure | Managed live and connection events · I/live, I/store | **Partial** driver queues up to 1,024 pending frames. Exercise the bound and one beyond. Signal stale state on gaps, re-register under the same identity and refresh. Never present silently dropped events as current. |
| C19 shared snapshots | `createStore/Store.query/ready/dispose`, `QueryStore.subscribe/getSnapshot` · U/store/store, U/store/query-store, I/store | Share equal queries within a principal. Keep snapshots stable between changes. Race first read with a write, stop on last idle unsubscribe and check disposal before registration finishes. Never share across principals. |
| C20 refresh modes | `QueryStore.refetch/acknowledge`, direct and refetch · U/store/query-store, I/store | Apply direct full-row changes. For filtered, ordered or projected results coalesce bursts and refresh when a row leaves the filter. Failed refresh retains stale data. Refetch after a killed subscription must restore delivery. |
| C21 optimistic changes | `Store.table`, `TableWriter.create/update/delete`, `applyOverlay` · U/store/match, U/store/outbox, I/store-writes | Confirm an accepted change without flicker. Refuse one change while another is pending and roll back only the refused change. Check projections without IDs, optional field clearing, competing writers and permission changes. |
| C22 offline persistence | `pending`, `OutboxStorage`, `memoryStorage/indexedDbStorage` · U/store/outbox, I/store-writes | Persist then restart, wait for original principal, preserve order and merge only compatible unsent changes. Reject storage failure before optimistic display. Suspend uncertain writes for reconciliation even where the fork retries. IndexedDB belongs in the browser adapter. |

## Optional host adapters

Use one native snapshot and pending-write contract. Emit changes only when state changes. Compare loading, success, stale, error and skipped states against each host, including cleanup. Keep framework dependencies outside the Blood workspace.

| ID and proposed case | Family and reference | Acceptance |
| --- | --- | --- |
| C23 React | `useQuery/usePending/StoreProvider/useStore` · U/react/hooks, I/react | Share context and updates. Skip absent queries and release on unmount. Fail clearly outside a provider. |
| C24 Solid | `createQuery/createPending/StoreProvider/useStore` · U/solid/primitives, U/solid/server, I/solid | Switch reactive sources and dispose old observers. Server rendering must leave no live subscription. |
| C25 Vue | `useQuery/usePending/provideStore/useStore/storeKey` · U/vue/composables, I/vue | Resolve the injected store, switch reactive queries and stop watchers on disposal. Reject missing context. |
| C26 Svelte | `queryStore/pendingStore` · U/svelte/stores, I/svelte | Deliver an immediate readable snapshot and updates. Skip absent input and detach on last unsubscribe. |
