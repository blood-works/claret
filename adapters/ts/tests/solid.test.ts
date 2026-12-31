import { beforeAll, describe, expect, mock, test } from "bun:test";
import path from "node:path";
import {
  encodeProtoObjectBase64,
  encodeProtoStringValue,
  OutboxManager,
  PrincipalStore,
  type QueryStoreHandle,
} from "../src/core.ts";

type SolidModule = typeof import("solid-js");
type SolidAdapter = typeof import("../src/solid.ts");

let solid: SolidModule;
let adapter: SolidAdapter;

type NoteRow = { readonly id: string; readonly title: string };

const ADAPTER_ROOT = path.resolve(import.meta.dir, "..");

describe("C24 Solid adapter SSR zero-subscription contract", () => {
  test("SSR server build returns loading/skipped/[] and opens ZERO live subscriptions", () => {
    // Runs in a fresh Bun process where `solid-js` resolves to its real server
    // build (`dist/server.js`) and `createEffect` never executes.
    const script = `
      import { createRoot } from "solid-js";
      import { PrincipalStore } from "./src/core.ts";
      import { createPending, createQuery } from "./src/solid.ts";

      let activations = 0;
      const store = new PrincipalStore("record:account:alice");
      const q = store.query("SELECT * FROM note", {
        hooks: { onActivate: () => { activations += 1; } },
      });
      q.publishSuccess([{ id: "note:1", title: "Client data" }]);

      let result;
      createRoot(() => {
        const active = createQuery(q);
        const skipped = createQuery(null);
        const undef = createQuery(undefined);
        const pending = createPending(store);
        result = {
          active: active().status,
          skipped: skipped().status,
          undef: undef().status,
          pendingLen: pending().length,
          activations,
          subscriberCount: q.subscriberCount,
        };
      });
      console.log(JSON.stringify(result));
    `;
    const proc = Bun.spawnSync(["bun", "-e", script], { cwd: ADAPTER_ROOT });
    expect(proc.exitCode).toBe(0);
    expect(proc.stderr.toString()).toBe("");
    expect(JSON.parse(proc.stdout.toString().trim())).toEqual({
      active: "loading",
      skipped: "skipped",
      undef: "skipped",
      pendingLen: 0,
      activations: 0,
      subscriberCount: 0,
    });
  });
});

describe("C24 Solid adapter client reactivity (createRoot, createEffect, onCleanup)", () => {
  beforeAll(async () => {
    // Load Solid's real client/browser build so `createEffect` and `onCleanup` run.
    const browserSolid = (await import(
      "solid-js/dist/solid.js" as string
    )) as SolidModule;
    mock.module("solid-js", () => browserSolid);
    solid = await import("solid-js");
    adapter = await import("../src/solid.ts");
  });

  function inRoot<T>(fn: () => T): { value: T; dispose: () => void } {
    let dispose = () => {};
    const value = solid.createRoot((d) => {
      dispose = d;
      return fn();
    });
    return { value, dispose };
  }

  test("tracks direct handle, deduplicates identical refreshes, and cleans up on root disposal", () => {
    const store = new PrincipalStore("record:account:alice");
    let idles = 0;
    const q = store.query<NoteRow>("SELECT * FROM note", {
      hooks: {
        onIdle: () => {
          idles += 1;
        },
      },
    });

    const observed: string[] = [];
    const { value: snap, dispose } = inRoot(() => {
      const s = adapter.createQuery(q);
      solid.createEffect(() => {
        const cur = s();
        observed.push(
          cur.status === "success"
            ? `ok:${cur.data.length}:rev=${cur.revision}`
            : cur.status,
        );
      });
      return s;
    });

    expect(snap().status).toBe("loading");
    expect(q.subscriberCount).toBe(1);

    q.publishSuccess([{ id: "note:1", title: "Alpha" }]);
    expect(snap().status).toBe("success");
    const countAfterFirst = observed.length;

    // Identical refresh MUST NOT trigger Solid effect!
    q.publishSuccess([{ id: "note:1", title: "Alpha" }], false);
    expect(observed.length).toBe(countAfterFirst);

    q.publishSuccess([
      { id: "note:1", title: "Alpha" },
      { id: "note:2", title: "Beta" },
    ]);
    expect(observed.at(-1)).toBe("ok:2:rev=2");

    dispose();
    expect(q.subscriberCount).toBe(0);
    expect(q.shouldIdleUnsubscribe).toBe(true);
    expect(idles).toBe(1);
  });

  test("switches reactive Accessor sources cleanly via onCleanup and maps null/undefined to skipped", () => {
    const store = new PrincipalStore("record:account:alice");
    const q1 = store.query<NoteRow>("SELECT * FROM note WHERE id = '1'");
    const q2 = store.query<NoteRow>("SELECT * FROM note WHERE id = '2'");
    q1.publishSuccess([{ id: "note:1", title: "One" }]);
    q2.publishSuccess([{ id: "note:2", title: "Two" }]);

    const [source, setSource] = solid.createSignal<
      QueryStoreHandle<NoteRow> | null | undefined
    >(null);

    const { value: snap, dispose } = inRoot(() => adapter.createQuery(source));
    expect(snap()).toEqual({ status: "skipped" });
    expect(q1.subscriberCount).toBe(0);

    setSource(() => q1);
    const s1 = snap();
    expect(s1.status === "success" && s1.data[0]?.title).toBe("One");
    expect(q1.subscriberCount).toBe(1);
    expect(q2.subscriberCount).toBe(0);

    // Switching to q2 cleans up q1 via onCleanup immediately
    setSource(() => q2);
    const s2 = snap();
    expect(s2.status === "success" && s2.data[0]?.title).toBe("Two");
    expect(q1.subscriberCount).toBe(0);
    expect(q1.shouldIdleUnsubscribe).toBe(true);
    expect(q2.subscriberCount).toBe(1);

    // Switching to undefined transitions to skipped and detaches q2
    setSource(() => undefined);
    expect(snap()).toEqual({ status: "skipped" });
    expect(q2.subscriberCount).toBe(0);
    expect(q2.shouldIdleUnsubscribe).toBe(true);

    dispose();
  });

  test("createPending follows outbox changes and StoreProvider/useStore enforces provider requirement", async () => {
    const outbox = new OutboxManager();
    const store = new PrincipalStore("record:account:alice", outbox);

    const { value: pending, dispose } = inRoot(() =>
      adapter.createPending(store),
    );
    expect(pending()).toHaveLength(0);

    await outbox.enqueue({
      op_id: "op_s1",
      principal_id: "record:account:alice",
      table: "note",
      record_id_pb: null,
      kind: "create",
      payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("Solid") }),
    });
    expect(pending()).toHaveLength(1);
    dispose();

    // StoreProvider supplies store; useStore throws outside StoreProvider
    let captured: PrincipalStore | undefined;
    const provided = inRoot(() =>
      adapter.StoreProvider({
        store,
        get children() {
          captured = adapter.useStore();
          return undefined;
        },
      }),
    );
    expect(captured).toBe(store);
    provided.dispose();

    const outside = inRoot(() => {
      expect(() => adapter.useStore()).toThrow(/StoreProvider/);
    });
    outside.dispose();
  });
});
