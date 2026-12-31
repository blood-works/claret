import {
  createContext,
  createElement,
  type ReactElement,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from "react";
import {
  EMPTY_PENDING,
  LOADING_SNAPSHOT,
  type PendingSource,
  type PendingWrite,
  type PrincipalStore,
  type QueryStoreHandle,
  SKIPPED_SNAPSHOT,
  type SkippedSnapshot,
  type StoreSnapshot,
} from "./core.ts";

export type { SkippedSnapshot };

const noop = () => {};
const subscribeNothing = () => noop;
const getLoading = (): StoreSnapshot<never> => LOADING_SNAPSHOT;
const getSkipped = (): SkippedSnapshot => SKIPPED_SNAPSHOT;
const getEmptyPending = (): readonly PendingWrite[] => EMPTY_PENDING;

/**
 * React adapter (`C23`): subscribes a component to a principal-scoped
 * `QueryStoreHandle<T>` via `useSyncExternalStore`.
 *
 * - Passing `null` or `undefined` yields `{ status: "skipped" }` without
 *   opening a live subscription.
 * - During SSR / hydration, returns `{ status: "loading" }` (or `"skipped"` for
 *   null/undefined) and opens ZERO live subscriptions.
 * - Unmounting the last subscriber invokes the unsubscribe function immediately.
 */
export function useQuery<T>(query: QueryStoreHandle<T>): StoreSnapshot<T>;
export function useQuery<T>(
  query: QueryStoreHandle<T> | null | undefined,
): StoreSnapshot<T> | SkippedSnapshot;
export function useQuery<T>(
  query: QueryStoreHandle<T> | null | undefined,
): StoreSnapshot<T> | SkippedSnapshot {
  return useSyncExternalStore<StoreSnapshot<T> | SkippedSnapshot>(
    query ? query.subscribe : subscribeNothing,
    query ? query.getSnapshot : getSkipped,
    query ? getLoading : getSkipped,
  );
}

/**
 * React adapter (`C23`): subscribes to the ordered `PendingWrite[]` outbox
 * snapshot. Returns frozen `[]` on SSR or when `store` is null/undefined.
 */
export function usePending(
  store: PendingSource | null | undefined,
): readonly PendingWrite[] {
  return useSyncExternalStore<readonly PendingWrite[]>(
    store ? store.pending.subscribe : subscribeNothing,
    store ? store.pending.getSnapshot : getEmptyPending,
    getEmptyPending,
  );
}

const StoreContext = createContext<PrincipalStore | undefined>(undefined);

/** Supplies a principal-scoped `PrincipalStore` to descendant components. */
export function StoreProvider(props: {
  readonly store: PrincipalStore;
  readonly children?: ReactNode;
}): ReactElement {
  return createElement(
    StoreContext.Provider,
    { value: props.store },
    props.children,
  );
}

/**
 * Reads the nearest `<StoreProvider>` store.
 * Throws a clear error when called outside `<StoreProvider>`.
 */
export function useStore(): PrincipalStore {
  const store = useContext(StoreContext);
  if (!store) {
    throw new Error("useStore() requires a <StoreProvider> above this component");
  }
  return store;
}
