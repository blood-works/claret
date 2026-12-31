import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import TestRenderer, { act } from "react-test-renderer";
import {
  type DbError,
  encodeProtoObjectBase64,
  encodeProtoStringValue,
  OutboxManager,
  PrincipalStore,
  type QueryStoreHandle,
} from "../src/core.ts";
import { StoreProvider, usePending, useQuery, useStore } from "../src/react.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

type NoteRow = { readonly id: string; readonly title: string };

describe("C23 React adapter (useSyncExternalStore + Context + SSR)", () => {
  test("SSR renderToStaticMarkup returns loading/skipped/[] and opens ZERO live subscriptions", () => {
    const store = new PrincipalStore("record:account:alice");
    let activations = 0;
    const q = store.query<NoteRow>("SELECT * FROM note", {
      hooks: {
        onActivate: () => {
          activations += 1;
        },
      },
    });
    // Even if client-side data exists on the handle, SSR snapshot MUST stay loading!
    q.publishSuccess([{ id: "note:1", title: "Client only" }]);

    function SsrView() {
      const active = useQuery(q);
      const skipped = useQuery<NoteRow>(null);
      const undef = useQuery<NoteRow>(undefined);
      const pending = usePending(store);
      const fromCtx = useStore();
      return createElement(
        "div",
        null,
        `${active.status}|${skipped.status}|${undef.status}|${pending.length}|${fromCtx.principal_id}`,
      );
    }

    const html = renderToStaticMarkup(
      createElement(StoreProvider, { store }, createElement(SsrView)),
    );
    expect(html).toBe("<div>loading|skipped|skipped|0|record:account:alice</div>");
    expect(activations).toBe(0);
    expect(q.subscriberCount).toBe(0);
  });

  test("useStore throws clearly outside <StoreProvider>", () => {
    function Orphan() {
      useStore();
      return null;
    }
    expect(() => renderToStaticMarkup(createElement(Orphan))).toThrow(
      /StoreProvider/,
    );
  });

  test("re-renders strictly on revision change, retains previous on error, and unsubscribes on unmount", () => {
    const store = new PrincipalStore("record:account:alice");
    let activations = 0;
    let idles = 0;
    const q = store.query<NoteRow>("SELECT * FROM note", {
      hooks: {
        onActivate: () => {
          activations += 1;
        },
        onIdle: () => {
          idles += 1;
        },
      },
    });

    let renders = 0;
    function List(props: { query: QueryStoreHandle<NoteRow> | null }) {
      renders += 1;
      const snap = useQuery(props.query);
      if (snap.status === "loading") return createElement("span", null, "loading");
      if (snap.status === "skipped") return createElement("span", null, "skipped");
      if (snap.status === "error") {
        return createElement(
          "span",
          null,
          `error:${snap.error.kind}:prev=${snap.previous?.length ?? 0}:stale=${snap.stale}`,
        );
      }
      return createElement(
        "span",
        null,
        `ok:${snap.data.map((r) => r.title).join(",")}:rev=${snap.revision}`,
      );
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        createElement(StoreProvider, { store }, createElement(List, { query: q })),
      );
    });

    expect(renderer.toJSON()).toEqual({
      type: "span",
      props: {},
      children: ["loading"],
    });
    expect(activations).toBe(1);
    expect(q.subscriberCount).toBe(1);
    const rendersAfterMount = renders;

    // Publish initial data -> re-renders once
    act(() => {
      q.publishSuccess([{ id: "note:1", title: "Alpha" }]);
    });
    expect(renderer.toJSON()).toEqual({
      type: "span",
      props: {},
      children: ["ok:Alpha:rev=1"],
    });
    const rendersAfterData = renders;
    expect(rendersAfterData).toBeGreaterThan(rendersAfterMount);

    // Identical publish MUST NOT re-render!
    act(() => {
      q.publishSuccess([{ id: "note:1", title: "Alpha" }], false);
    });
    expect(renders).toBe(rendersAfterData);

    // Error preserves previous data + stale: true
    const err: DbError = {
      kind: "Unavailable",
      phase: "Query",
      write_state: "None",
      statement_index: null,
    };
    act(() => {
      q.failRefresh(err);
    });
    expect(renderer.toJSON()).toEqual({
      type: "span",
      props: {},
      children: ["error:Unavailable:prev=1:stale=true"],
    });

    // Switching prop to null yields skipped and detaches immediately
    act(() => {
      renderer.update(
        createElement(StoreProvider, { store }, createElement(List, { query: null })),
      );
    });
    expect(renderer.toJSON()).toEqual({
      type: "span",
      props: {},
      children: ["skipped"],
    });
    expect(q.subscriberCount).toBe(0);
    expect(q.shouldIdleUnsubscribe).toBe(true);
    expect(idles).toBe(1);

    // Re-attach then unmount completely
    act(() => {
      renderer.update(
        createElement(StoreProvider, { store }, createElement(List, { query: q })),
      );
    });
    expect(q.subscriberCount).toBe(1);
    act(() => {
      renderer.unmount();
    });
    expect(q.subscriberCount).toBe(0);
    expect(q.shouldIdleUnsubscribe).toBe(true);
  });

  test("usePending tracks principal-scoped outbox writes reactively", async () => {
    const outbox = new OutboxManager();
    const store = new PrincipalStore("record:account:alice", outbox);

    function PendingBadge() {
      const pending = usePending(store);
      return createElement("span", null, `pending:${pending.length}`);
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(createElement(PendingBadge));
    });
    expect(renderer.toJSON()).toEqual({
      type: "span",
      props: {},
      children: ["pending:0"],
    });

    await act(async () => {
      await outbox.enqueue({
        op_id: "op_r1",
        principal_id: "record:account:alice",
        table: "note",
        record_id_pb: null,
        kind: "create",
        payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("Hi") }),
      });
    });

    expect(renderer.toJSON()).toEqual({
      type: "span",
      props: {},
      children: ["pending:1"],
    });

    act(() => {
      renderer.unmount();
    });
  });
});
