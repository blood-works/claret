import {
  type Accessor,
  createContext,
  createEffect,
  createSignal,
  type JSX,
  onCleanup,
  useContext,
} from "solid-js";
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

export type ReactiveSource<S> =
  | S
  | null
  | undefined
  | Accessor<S | null | undefined>;

function readSource<S extends object>(
  source: ReactiveSource<S>,
): S | null | undefined {
  return typeof source === "function"
    ? (source as Accessor<S | null | undefined>)()
    : source;
}

/**
 * Follows a direct handle or reactive `Accessor` inside a Solid owner.
 *
 * Because Solid never runs `createEffect` during SSR, server rendering returns
 * the initial snapshot (`loading` / `skipped` / `[]`) with ZERO live
 * subscriptions opened.
 */
function follow<S extends object, V>(
  source: ReactiveSource<S>,
  initialNonNull: V,
  skipped: V,
  attach: (value: S, set: (next: V) => void) => () => void,
): Accessor<V> {
  const initialRead = readSource(source);
  const initialValue =
    initialRead === null || initialRead === undefined ? skipped : initialNonNull;
  const [value, setValue] = createSignal<V>(initialValue, {
    equals: Object.is,
  });

  createEffect(() => {
    const current = readSource(source);
    if (current === null || current === undefined) {
      setValue(() => skipped);
      return;
    }
    const unsub = attach(current, (next) => setValue(() => next));
    onCleanup(unsub);
  });

  return value;
}

/**
 * Solid adapter (`C24`): tracks a direct `QueryStoreHandle<T>` or reactive
 * `Accessor<QueryStoreHandle<T> | null | undefined>`.
 */
export function createQuery<T>(
  query: ReactiveSource<QueryStoreHandle<T>>,
): Accessor<StoreSnapshot<T> | SkippedSnapshot> {
  return follow<QueryStoreHandle<T>, StoreSnapshot<T> | SkippedSnapshot>(
    query,
    LOADING_SNAPSHOT,
    SKIPPED_SNAPSHOT,
    (q, set) => {
      set(q.getSnapshot());
      return q.subscribe(() => set(q.getSnapshot()));
    },
  );
}

/**
 * Solid adapter (`C24`): tracks the ordered `PendingWrite[]` outbox snapshot
 * of a `PrincipalStore` or `OutboxManager` (direct or reactive `Accessor`).
 */
export function createPending(
  store: ReactiveSource<PendingSource>,
): Accessor<readonly PendingWrite[]> {
  return follow<PendingSource, readonly PendingWrite[]>(
    store,
    EMPTY_PENDING,
    EMPTY_PENDING,
    (s, set) => {
      set(s.pending.getSnapshot());
      return s.pending.subscribe(() => set(s.pending.getSnapshot()));
    },
  );
}

const StoreContext = createContext<PrincipalStore | undefined>(undefined);

/** Supplies a principal-scoped `PrincipalStore` to descendant Solid components. */
export function StoreProvider(props: {
  readonly store: PrincipalStore;
  readonly children?: JSX.Element;
}): JSX.Element {
  return StoreContext.Provider({
    value: props.store,
    get children() {
      return props.children;
    },
  });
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
