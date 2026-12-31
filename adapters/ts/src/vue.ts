import {
  getCurrentInstance,
  inject,
  type InjectionKey,
  type MaybeRefOrGetter,
  onMounted,
  provide,
  type ShallowRef,
  shallowRef,
  toValue,
  watch,
} from "vue";
import {
  EMPTY_PENDING,
  LOADING_SNAPSHOT,
  type PendingSource,
  type PendingWrite,
  type PrincipalStore,
  type QueryReadable,
  SKIPPED_SNAPSHOT,
  type SkippedSnapshot,
  type StoreSnapshot,
} from "./core.ts";

export type { SkippedSnapshot };

/** Unique Vue `InjectionKey` for principal-scoped Claret stores (`C25`). */
export const storeKey: InjectionKey<PrincipalStore> = Symbol("claret.store");

function follow<S, V>(
  source: () => S | null | undefined,
  initialNonNull: V,
  skipped: V,
  attach: (value: S, set: (next: V) => void) => () => void,
): Readonly<ShallowRef<V>> {
  const initialSource = source();
  const state = shallowRef<V>(
    initialSource === null || initialSource === undefined
      ? skipped
      : initialNonNull,
  );
  const hasComponentInstance = getCurrentInstance() !== null;
  // SSR guard (`docs/adapters-m5.md §2.2`): inside a component instance,
  // defer live subscription until `onMounted` so SSR opens ZERO subscriptions.
  const active = shallowRef(!hasComponentInstance);
  if (hasComponentInstance) {
    onMounted(() => {
      active.value = true;
    });
  }

  watch(
    [source, active] as const,
    ([value, isOn], _prev, onCleanup) => {
      if (!isOn) {
        if (value === null || value === undefined) {
          state.value = skipped;
        }
        return;
      }
      if (value === null || value === undefined) {
        state.value = skipped;
        return;
      }
      const unsub = attach(value, (next) => {
        if (!Object.is(state.value, next)) {
          state.value = next;
        }
      });
      onCleanup(unsub);
    },
    { immediate: true, flush: "sync" },
  );

  return state;
}

/**
 * Vue 3 adapter (`C25`): watches a `MaybeRefOrGetter<QueryReadable<T> | null | undefined>`
 * and exposes a `Readonly<ShallowRef<StoreSnapshot<T> | SkippedSnapshot>>`.
 */
export function useQuery<T>(
  query: MaybeRefOrGetter<QueryReadable<T> | null | undefined>,
): Readonly<ShallowRef<StoreSnapshot<T> | SkippedSnapshot>> {
  return follow<QueryReadable<T>, StoreSnapshot<T> | SkippedSnapshot>(
    () => toValue(query),
    LOADING_SNAPSHOT,
    SKIPPED_SNAPSHOT,
    (q, set) => {
      set(q.getSnapshot());
      return q.subscribe(() => set(q.getSnapshot()));
    },
  );
}

/**
 * Vue 3 adapter (`C25`): watches a `MaybeRefOrGetter<PendingSource | null | undefined>`
 * and exposes a `Readonly<ShallowRef<readonly PendingWrite[]>>`.
 */
export function usePending(
  store: MaybeRefOrGetter<PendingSource | null | undefined>,
): Readonly<ShallowRef<readonly PendingWrite[]>> {
  return follow<PendingSource, readonly PendingWrite[]>(
    () => toValue(store),
    EMPTY_PENDING,
    EMPTY_PENDING,
    (s, set) => {
      set(s.pending.getSnapshot());
      return s.pending.subscribe(() => set(s.pending.getSnapshot()));
    },
  );
}

/** Provides a principal-scoped `PrincipalStore` to descendant Vue components. */
export function provideStore(store: PrincipalStore): void {
  provide(storeKey, store);
}

/**
 * Injects the nearest `PrincipalStore` provided by `provideStore()`.
 * Throws clearly when no ancestor provided a store.
 */
export function useStore(): PrincipalStore {
  const store = inject(storeKey, undefined);
  if (!store) {
    throw new Error("useStore() requires provideStore() in an ancestor component");
  }
  return store;
}
