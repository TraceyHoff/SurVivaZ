import { describe, it, expect } from "vitest";
import { IndexedDbWorldStore } from "../src/indexedDbStore.js";

describe("ADR-920 IndexedDbWorldStore scoped transactions", () => {
  it("opens readwrite transactions only for stores touched by the batch", async () => {
    const txScopes: (string | string[])[] = [];
    const fakeStore = () => ({
      put: () => ({ result: undefined, error: null, onsuccess: null, onerror: null }),
      delete: () => ({ result: undefined, error: null, onsuccess: null, onerror: null }),
      get: () => { const r: any = { result: undefined, error: null, onsuccess: null, onerror: null }; queueMicrotask(() => r.onsuccess?.({})); return r; },
      getAll: () => { const r: any = { result: [], error: null, onsuccess: null, onerror: null }; queueMicrotask(() => r.onsuccess?.({})); return r; },
      getAllKeys: () => { const r: any = { result: [], error: null, onsuccess: null, onerror: null }; queueMicrotask(() => r.onsuccess?.({})); return r; },
      clear: () => ({ result: undefined, error: null, onsuccess: null, onerror: null }),
    });
    const fakeDb: any = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => {},
      close: () => {},
      transaction(stores: string | string[], mode: string) {
        if (mode === "readwrite") txScopes.push(stores);
        const tx: any = {
          objectStore: () => fakeStore(),
          abort: () => {},
          error: null,
          oncomplete: null,
          onabort: null,
          onerror: null,
        };
        queueMicrotask(() => tx.oncomplete?.({}));
        return tx;
      },
    };
    const factory: any = {
      open() {
        const r: any = { result: fakeDb, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
        queueMicrotask(() => r.onsuccess?.({}));
        return r;
      },
      deleteDatabase: () => ({ result: undefined, error: null, onsuccess: null, onerror: null }),
    };
    const store = await IndexedDbWorldStore.open("adr920-test", { factory });
    await store.write({ players: [{ token: "p1", name: "A", format: 1, bytes: new Uint8Array([1]), tick: 1 }] });
    await store.write({ blobs: [{ key: "b1", format: 1, bytes: new Uint8Array([2]), tick: 2 }] });
    await store.write({ chunks: [{ key: "0,0", format: 1, bytes: new Uint8Array([3]), tick: 3 }], meta: { seed: 1, tick: 3, schemaHash: 0, nextPlayerId: 1, dayEpochTick: 0 } });
    expect(txScopes).toEqual([["players"], ["blobs"], ["chunks", "meta"]]);
    await store.close();
  });
});
