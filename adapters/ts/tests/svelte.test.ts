import { describe, expect, test } from "bun:test";
import { derived, get } from "svelte/store";
import {
  encodeProtoObjectBase64,
  encodeProtoStringValue,
  OutboxManager,
  PrincipalStore,
} from "../src/core.ts";
import { pendingStore, queryStore } from "../src/svelte.ts";

type NoteRow = { readonly id: string; readonly title: string };

describe("C26 Svelte Readable store adapter (svelte/store get/derived interop)", () => {
  test("queryStore emits synchronously, deduplicates referentially, and detaches on last unsubscribe", () => {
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

    const readable = queryStore(q);

    // Works with svelte/store `get()`
    expect(get(readable)).toEqual({ status: "loading" });
    // `get()` subscribes and immediately unsubscribes
    expect(q.subscriberCount).toBe(0);
    expect(activations).toBe(1);
    expect(idles).toBe(1);

    // Synchronous initial emission + reactive updates
    const emissions: string[] = [];
    const u1 = readable.subscribe((snap) => {
      emissions.push(
        snap.status === "success"
          ? `ok:${snap.data.map((r) => r.title).join(",")}:rev=${snap.revision}`
          : snap.status,
      );
    });
    expect(emissions).toEqual(["loading"]);
    expect(q.subscriberCount).toBe(1);

    // Derived store interop via real `svelte/store` `derived()`
    const countStore = derived(readable, (snap) =>
      snap.status === "success" ? snap.data.length : -1,
    );
    const counts: number[] = [];
    const u2 = countStore.subscribe((c) => counts.push(c));
    expect(counts).toEqual([-1]);
    expect(q.subscriberCount).toBe(2);

    q.publishSuccess([{ id: "note:1", title: "Alpha" }]);
    expect(emissions).toEqual(["loading", "ok:Alpha:rev=1"]);
    expect(counts).toEqual([-1, 1]);

    // Identical publish MUST NOT emit again!
    q.publishSuccess([{ id: "note:1", title: "Alpha" }], false);
    expect(emissions).toHaveLength(2);
    expect(counts).toHaveLength(2);

    u1();
    expect(q.subscriberCount).toBe(1);
    u2();
    expect(q.subscriberCount).toBe(0);
    expect(q.shouldIdleUnsubscribe).toBe(true);
  });

  test("handles null and undefined inputs cleanly without subscriptions", () => {
    expect(get(queryStore<NoteRow>(null))).toEqual({ status: "skipped" });
    expect(get(queryStore<NoteRow>(undefined))).toEqual({ status: "skipped" });
    expect(get(pendingStore(null))).toEqual([]);
    expect(get(pendingStore(undefined))).toEqual([]);
  });

  test("pendingStore streams principal-scoped outbox writes and cleans up", async () => {
    const outbox = new OutboxManager();
    const store = new PrincipalStore("record:account:alice", outbox);
    const readable = pendingStore(store);

    const lengths: number[] = [];
    const unsub = readable.subscribe((ops) => lengths.push(ops.length));
    expect(lengths).toEqual([0]);

    await outbox.enqueue({
      op_id: "op_sv1",
      principal_id: "record:account:alice",
      table: "note",
      record_id_pb: null,
      kind: "create",
      payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("Svelte") }),
    });
    expect(lengths).toEqual([0, 1]);

    // Bob's write does NOT trigger Alice's pendingStore!
    await outbox.enqueue({
      op_id: "op_sv_bob",
      principal_id: "record:account:bob",
      table: "note",
      record_id_pb: null,
      kind: "create",
      payload_pb: encodeProtoObjectBase64({ title: encodeProtoStringValue("Bob") }),
    });
    expect(lengths).toEqual([0, 1]);

    unsub();
  });
});
