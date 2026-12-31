# `@claret/adapters` — External TypeScript/JS Host Adapters

External non-Blood host adapters for Claret implementing Milestone 5 external contracts (`docs/adapters-m5.md`):

| Parity ID | Subpath export | Source | Scope |
| --- | --- | --- | --- |
| Core contracts | `@claret/adapters` | `src/core.ts` | `StoreSnapshot<T>`, `SkippedSnapshot`, `PendingWrite`, `OutboxEnvelopeV1`, `PrincipalStore`, `QueryStoreHandle<T>`, `OutboxManager` |
| `C22` | `@claret/adapters/indexeddb` | `src/indexeddb.ts` | Browser `IDBFactory`/`IDBDatabase` lossless outbox storage (`createIndexedDbOutboxStorage`) |
| `C23` | `@claret/adapters/react` | `src/react.ts` | React 18+/19 `StoreProvider`, `useStore`, `useQuery`, `usePending` (`useSyncExternalStore` + SSR safe) |
| `C24` | `@claret/adapters/solid` | `src/solid.ts` | Solid `StoreProvider`, `useStore`, `createQuery`, `createPending` (direct + reactive `Accessor` + SSR safe) |
| `C25` | `@claret/adapters/vue` | `src/vue.ts` | Vue 3 `storeKey`, `provideStore`, `useStore`, `useQuery`, `usePending` (`onMounted` SSR guard + `effectScope` teardown) |
| `C26` | `@claret/adapters/svelte` | `src/svelte.ts` | Svelte `Readable<T>` `queryStore`, `pendingStore` (compatible with `svelte/store` `get`/`derived`) |
| `K42` | `@claret/adapters/vite` | `src/vite-plugin.ts` | `claretVitePlugin` (strict `sync` vs `generate` separation, serialized single-child debounce, `generatedDirs` HMR suppression, `.surql` transform) |
| `K45` | `@claret/adapters/surql-loader` | `src/surql-loader.ts` | TS 7.1 `renderSurqlModule`, fail-closed `validateConfigurationDrift`, `surqlBunPlugin`, `createNodeSurqlLoader` backed by `claret statements check` |
| `M09` | `@claret/adapters/ts-schema-host` | `src/ts-schema-host.ts` | `loadTsSchemaModule`, `exportSchemaDdl`, `runClaretSurqlizeWithTsSchema` (temp DDL export + `finally` cleanup + credential redaction) |

## Workspace Boundary

This package lives strictly under `adapters/ts/`, completely outside `workspace.blood`. Zero Node, Bun, TypeScript, Vite, or UI framework dependencies enter the native Blood library (`lib/`) or CLI (`cli/`).

## Commands

Run from `adapters/ts/` (dependencies pinned to the local Bun cache):

```sh
bun install --offline
bun run type-check
bun test
```

Integration tests targeting the compiled `claret` binary expect `../../build/claret` (built via `mkdir -p build && blood --frozen build claret_cli.main -o build/claret` from the repository root).
