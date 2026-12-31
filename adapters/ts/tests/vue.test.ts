import { describe, expect, test } from "bun:test";
import { createSSRApp, defineComponent, effectScope, h, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import {
  encodeProtoObjectBase64,
  encodeProtoStringValue,
  OutboxManager,
  PrincipalStore,
  type QueryStoreHandle,
} from "../src/core.ts";
import {
  provideStore,
  storeKey,
  usePending,
  useQuery,
  useStore,
} from "../src/vue.ts";

type NoteRow = { readonly id: string; readonly title: string };

describe("C25 Vue 3 adapter (provide/inject, MaybeRefOrGetter, effectScope, SSR mount guard)", () => {
  test("SSR renderToString opens ZERO live subscriptions before onMounted", async () => {
    const store = new PrincipalStore("record:account:alice");
    let activations = 0;
    const q = store.query<NoteRow>("SELECT * FROM note", {
      hooks: {
        onActivate: () => {
          activations += 1;
        },
      },
    });
    // Even if data already exists on handle, SSR stays loading and opens zero subscriptions
    q.publishSuccess([{ id: "note:1", title: "Client only" }]);

    const Child = defineComponent({
      setup() {
        const injected = useStore();
        const active = useQuery(q);
        const skipped = useQuery<NoteRow>(null);
        const pending = usePending(injected);
        return () =>
          h(
            "div",
            `${active.value.status}|${skipped.value.status}|${pending.value.length}|${injected.principal_id}`,
          );
      },
    });

    const Root = defineComponent({
      setup() {
        provideStore(store);
        return () => h(Child);
      },
    });

    const html = await renderToString(createSSRApp(Root));
    expect(html).toBe("<div>loading|skipped|0|record:account:alice</div>");
    expect(activations).toBe(0);
    expect(q.subscriberCount).toBe(0);
  });

  test("useStore throws clearly when no ancestor called provideStore", async () => {
    let caughtInComponent: unknown;
    const Orphan = defineComponent({
      setup() {
        try {
          useStore();
        } catch (err) {
          caughtInComponent = err;
        }
        return () => h("div", "fallback");
      },
    });
    await renderToString(createSSRApp(Orphan));
    expect(caughtInComponent).toBeInstanceOf(Error);
    expect((caughtInComponent as Error).message).toMatch(/provideStore/);
    expect(typeof storeKey).toBe("symbol");
  });

  test("MaybeRefOrGetter switches reactive sources cleanly and effectScope tears down subscriptions", () => {
    const store = new PrincipalStore("record:account:alice");
    let q1Idles = 0;
    let q2Idles = 0;
    const q1 = store.query<NoteRow>("SELECT * FROM note WHERE k = 1", {
      hooks: {
        onIdle: () => {
          q1Idles += 1;
        },
      },
    });
    const q2 = store.query<NoteRow>("SELECT * FROM note WHERE k = 2", {
      hooks: {
        onIdle: () => {
          q2Idles += 1;
        },
      },
    });
    q1.publishSuccess([{ id: "note:1", title: "First" }]);
    q2.publishSuccess([{ id: "note:2", title: "Second" }]);

    const source = ref<QueryStoreHandle<NoteRow> | null | undefined>(q1);
    const scope = effectScope();

    const snapRef = scope.run(() => useQuery(source))!;
    expect(snapRef.value.status).toBe("success");
    if (snapRef.value.status === "success") {
      expect(snapRef.value.data[0]?.title).toBe("First");
    }
    expect(q1.subscriberCount).toBe(1);
    expect(q2.subscriberCount).toBe(0);

    // Switch ref source to q2 -> detaches q1 immediately
    source.value = q2;
    expect(snapRef.value.status).toBe("success");
    if (snapRef.value.status === "success") {
      expect(snapRef.value.data[0]?.title).toBe("Second");
    }
    expect(q1.subscriberCount).toBe(0);
    expect(q1.shouldIdleUnsubscribe).toBe(true);
    expect(q1Idles).toBe(1);
    expect(q2.subscriberCount).toBe(1);

    // Switch to null -> skipped and detaches q2
    source.value = null;
    expect(snapRef.value).toEqual({ status: "skipped" });
    expect(q2.subscriberCount).toBe(0);
    expect(q2Idles).toBe(1);

    // Switch back to q1 via getter source in a fresh scope & verify scope.stop() cleanup
    source.value = q1;
    expect(q1.subscriberCount).toBe(1);
    scope.stop();
    expect(q1.subscriberCount).toBe(0);
    expect(q1.shouldIdleUnsubscribe).toBe(true);
  });

  test("usePending tracks outbox writes reactively and cleans up on scope stop", async () => {
    const outbox = new OutboxManager();
    const store = new PrincipalStore("record:account:alice", outbox);
    const target = ref<PrincipalStore | null>(store);

    const scope = effectScope();
    const pending = scope.run(() => usePending(() => target.value))!;
    expect(pending.value).toHaveLength(0);

    await outbox.enqueue({
      op_id: "op_v1",
      principal_id: "record:account:alice",
      table: "note",
      record_id_pb: null,
      kind: "create",
      payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("Vue") }),
    });
    expect(pending.value).toHaveLength(1);

    target.value = null;
    expect(pending.value).toHaveLength(0);

    scope.stop();
  });
});
