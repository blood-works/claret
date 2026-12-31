import {
  EMPTY_PENDING,
  type PendingSource,
  type PendingWrite,
  type QueryStoreHandle,
  SKIPPED_SNAPSHOT,
  type SkippedSnapshot,
  type StoreSnapshot,
} from "./core.ts";

export type { SkippedSnapshot };

/** Svelte `Readable<T>` store contract compatible with `svelte/store` `get`/`derived`. */
export interface Readable<T> {
  subscribe(run: (value: T) => void, invalidate?: () => void): () => void;
}

const noop = () => {};

/**
 * Svelte adapter (`C26`): exposes a `QueryStoreHandle<T>` as a Svelte
 * `Readable<StoreSnapshot<T> | SkippedSnapshot>`.
 *
 * - Synchronously emits the current snapshot on subscribe (or `{ status: "skipped" }`
 *   for `null`/`undefined`).
 * - Deduplicates referentially identical emissions (`Object.is`).
 * - Detaches immediately when the returned unsubscribe callback runs.
 */
export function queryStore<T>(
  query: QueryStoreHandle<T> | null | undefined,
): Readable<StoreSnapshot<T> | SkippedSnapshot> {
  return {
    subscribe(run: (value: StoreSnapshot<T> | SkippedSnapshot) => void) {
      if (!query) {
        run(SKIPPED_SNAPSHOT);
        return noop;
      }
      let last = query.getSnapshot();
      run(last);
      return query.subscribe(() => {
        const next = query.getSnapshot();
        if (!Object.is(last, next)) {
          last = next;
          run(next);
        }
      });
    },
  };
}

/**
 * Svelte adapter (`C26`): exposes the ordered `PendingWrite[]` outbox snapshot
 * as a Svelte `Readable<readonly PendingWrite[]>`.
 */
export function pendingStore(
  store: PendingSource | null | undefined,
): Readable<readonly PendingWrite[]> {
  return {
    subscribe(run: (value: readonly PendingWrite[]) => void) {
      if (!store) {
        run(EMPTY_PENDING);
        return noop;
      }
      let last = store.pending.getSnapshot();
      run(last);
      return store.pending.subscribe(() => {
        const next = store.pending.getSnapshot();
        if (!Object.is(last, next)) {
          last = next;
          run(next);
        }
      });
    },
  };
}
