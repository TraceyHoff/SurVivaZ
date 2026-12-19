// @vitest-environment jsdom
// ADR-827: the generated-map cache lives inside each world's own database, so Delete save / Delete hosted world / Delete everything remove it with the world.
import { describe, expect, test } from "vitest";
// @ts-expect-error untyped relative path into persist's dev dependency
import { IDBFactory } from "../../../packages/persist/node_modules/fake-indexeddb/build/esm/index.js";
import { IndexedDbWorldStore } from "@engine/persist";
import { deleteLocalProgress, hostDbName, listLocalSaves, localDbName, wipeHostedWorld, wipeSingleplayerSave } from "../src/delete-progress.js";

const sig = { seed: "v1:7", gen: "v1:7:x" };
async function seedWorld(factory: IDBFactory, name: string, chunks: number): Promise<void> {
  const s = await IndexedDbWorldStore.open(name, { factory });
  await s.write({ chunks: [{ key: "0,0" as never, format: 1, bytes: new Uint8Array([1]), tick: 1 }], players: [{ token: "aa", name: "aa", format: 1, bytes: new Uint8Array([1]), tick: 1 }] });
  await s.mapCache.preload(); s.mapCache.bind(sig);
  for (let i = 0; i < chunks; i++) s.mapCache.putChunk((i + ",9") as never, new Uint8Array(2048).fill(i));
  await s.mapCache.commit(true); await s.close();
}
const cached = async (factory: IDBFactory, name: string): Promise<number> => {
  const s = await IndexedDbWorldStore.open(name, { factory }); try { return (await s.mapCache.usage()).chunks; } finally { await s.close(); }
};
const names = async (f: IDBFactory): Promise<string[]> => (await f.databases()).map((d: { name: string }) => d.name).sort();

describe("ADR-827 two saved maps and Delete progress", () => {
  test("the picker shows each map's cache; deleting one world takes its cache and leaves the other intact", async () => {
    const factory = new IDBFactory(); localStorage.clear();
    await seedWorld(factory, localDbName("1"), 4); await seedWorld(factory, hostDbName("1"), 6);
    const list = await listLocalSaves({ slot: "1", factory });
    expect(list[0]!.detail).toContain("map cache"); expect(list[1]!.detail).toContain("map cache"); expect(list[0]!.detail.length).toBeLessThan(60);
    expect(await names(factory)).toEqual([hostDbName("1"), localDbName("1")].sort());
    const r = await wipeSingleplayerSave({ slot: "1", resetSettings: false, factory });
    expect(r.ok).toBe(true); expect(await names(factory)).toEqual([hostDbName("1")]);
    expect(await cached(factory, hostDbName("1"))).toBe(6);
    const h = await wipeHostedWorld({ slot: "1", hosting: false, factory }); expect(h.ok).toBe(true); expect(await names(factory)).toEqual([]);
  });
  test("picker delete of one world and Delete everything remove cached maps too", async () => {
    const factory = new IDBFactory(); localStorage.clear();
    await seedWorld(factory, localDbName("1"), 3); await seedWorld(factory, hostDbName("1"), 3); await seedWorld(factory, localDbName("2"), 3);
    expect((await deleteLocalProgress({ slot: "1", factory, kinds: new Set(["hosted"]) })).ok).toBe(true);
    expect(await names(factory)).toEqual([localDbName("1"), localDbName("2")].sort()); expect(await cached(factory, localDbName("1"))).toBe(3);
    expect((await deleteLocalProgress({ slot: "1", factory, kinds: new Set(), everything: true, blockedMs: 500 })).ok).toBe(true);
    expect(await names(factory)).toEqual([]);
  });
});
