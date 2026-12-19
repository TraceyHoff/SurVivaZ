// @ts-expect-error untyped relative path into persist's dev dependency
import { IDBFactory } from "../../../packages/persist/node_modules/fake-indexeddb/build/esm/index.js";
import { describe, expect, it } from "vitest";
import { LoopbackNetwork } from "@engine/net";
import { IndexedDbWorldStore, preloadMapCache } from "@engine/persist";
import { peekSpawnPoints, primeSpawnPoints } from "@engine/world";
import { AI_SPAWN, aiSpawnPoints, computeAiSpawnPoints, defaultDefs } from "@engine/gameplay";
import { ProceduralGenerator } from "@engine/world";
import { createGameServer } from "../src/main.js";

/** ADR-827: createGameServer binds the store's map cache, keeps the world's spawn points in it, and a restart reads them back. */
const readSpawn = (f: InstanceType<typeof IDBFactory>, name: string): Promise<{ x: number; y: number }[] | undefined> => new Promise((res, rej) => {
  const o = f.open(name); o.onerror = () => rej(o.error);
  o.onsuccess = () => { const g = o.result.transaction("mc_meta", "readonly").objectStore("mc_meta").get("spawn"); g.onsuccess = () => { o.result.close(); res(g.result?.points); }; g.onerror = () => rej(g.error); };
});
describe("ADR-827 game server + map cache", () => {
  it("spawn points are saved with the world and the next start reports them cached", async () => {
    const f = new IDBFactory(); const seed = 0x82700a1; const pts = Array.from({ length: 12 }, (_, i) => ({ x: 20 * i, y: -9 * i }));
    primeSpawnPoints(seed, pts); // stands in for the ~25 s survey so the test stays fast; the cache is what is under test
    const logs1: string[] = [];
    const s1 = await IndexedDbWorldStore.open("engine-local-1", { factory: f }); await preloadMapCache(s1);
    const g1 = createGameServer({ transport: new LoopbackNetwork(1).createServer(), store: s1, seed, log: (m) => logs1.push(m) });
    expect(g1.spawnPoints).toEqual(pts); expect(logs1.some((m) => m.includes("map cache: spawn points computed"))).toBe(true);
    const t0 = performance.now(); const ai1 = aiSpawnPoints(g1.world); const aiCold = performance.now() - t0; expect(ai1.length).toBeGreaterThan(12);
    await g1.shutdown();
    expect(await readSpawn(f, "engine-local-1")).toEqual(pts);
    const logs2: string[] = [];
    const s2 = await IndexedDbWorldStore.open("engine-local-1", { factory: f }); await preloadMapCache(s2);
    const g2 = createGameServer({ transport: new LoopbackNetwork(1).createServer(), store: s2, seed, log: (m) => logs2.push(m) });
    expect(logs2.some((m) => m.includes("map cache: spawn points cached"))).toBe(true); expect(g2.spawnPoints).toEqual(pts); expect(peekSpawnPoints(seed)).toEqual(pts);
    const t1 = performance.now(); const ai2 = aiSpawnPoints(g2.world); const aiWarm = performance.now() - t1;
    expect(ai2).toEqual(ai1); expect(logs2.some((m) => m.includes("aiSpawnPoints cached"))).toBe(true); expect(aiWarm).toBeLessThan(Math.max(50, aiCold / 5));
    console.log("[adr827] AI spawn points: cold " + aiCold.toFixed(0) + " ms, cached " + aiWarm.toFixed(1) + " ms");
    await g2.shutdown();
    // a different world database (the other save slot) starts with no cache of its own
    const logs3: string[] = [];
    const s3 = await IndexedDbWorldStore.open("engine-p2p-host-1", { factory: f }); await preloadMapCache(s3);
    const g3 = createGameServer({ transport: new LoopbackNetwork(1).createServer(), store: s3, seed, log: (m) => logs3.push(m) });
    expect(logs3.some((m) => m.includes("spawn points computed"))).toBe(true); await g3.shutdown();
  }, 60000);
  it("fingerprint: AI spawn points for a fixed seed are unchanged for the current WORLDGEN_CACHE_VERSION (bump it + update GOLDEN_AI if this fails)", () => {
    const GOLDEN_AI = "61630021";
    const starters = Array.from({ length: 12 }, (_, i) => ({ x: 100 * i - 500, y: 40 * i - 200 }));
    const pts = computeAiSpawnPoints(new ProceduralGenerator({ seed: 1234 }), 1234, starters, defaultDefs().worldgen.unwalkableTiles);
    let h = 0x811c9dc5; for (const p of pts) for (const c of p.source + "|" + p.x + "|" + p.y + ";") h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    expect(AI_SPAWN.points.count).toBeGreaterThan(0);
    expect(h.toString(16), "AI spawn point output changed: bump WORLDGEN_CACHE_VERSION (packages/world/src/worldgenCache.ts) and update GOLDEN_AI").toBe(GOLDEN_AI);
  }, 60000);
});
