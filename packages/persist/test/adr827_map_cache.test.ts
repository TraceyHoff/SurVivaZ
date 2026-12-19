import { describe, it, expect } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { CHUNK_SIZE, ProceduralGenerator, REGION_SIZE, computeSpawnPoints, encodeChunk, peekSpawnPoints, primeSpawnPoints, worldgenSignature, type Chunk } from "@engine/world";
import { IndexedDbWorldStore, MapCache, MemoryMapCacheDisk, MemoryWorldStore, preloadMapCache, warmWorldgen, type MapCacheLimits, type WorldStore } from "../src/index.js";
import { makeWorld, step, type TestWorld } from "./helpers.js";

/** ADR-827: persistent generated-map cache (per world database) — hit / miss, dirty precedence, invalidation, LRU, isolation, failures, speed-up. */
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const hash = (c: Chunk): string => { let h = 0x811c9dc5; for (const b of encodeChunk(c)) h = Math.imul(h ^ b, 0x01000193) >>> 0; return h.toString(16) + ":" + (c.flow ? [...c.flow].reduce((a, v) => (a + v) | 0, 0) : "-"); };

interface Session { w: TestWorld; gen: ProceduralGenerator; genCalls: () => number; store: WorldStore; warm: ReturnType<typeof warmWorldgen> }
async function open(store: WorldStore, o: { seed?: number; genOpts?: Record<string, unknown>; radius?: number } = {}): Promise<Session> {
  const seed = o.seed ?? 42;
  const gen = new ProceduralGenerator({ seed, ...(o.genOpts ?? {}) });
  let calls = 0; const orig = gen.load.bind(gen); gen.load = (cx: number, cy: number) => { calls++; return orig(cx, cy); };
  await preloadMapCache(store);
  const warm = warmWorldgen(store, gen);
  const w = makeWorld(store, { seed, generator: gen, regionPlans: gen, loadRadius: o.radius ?? 1, mapCacheSeconds: 0 });
  return { w, gen, genCalls: () => calls, store, warm };
}
/** Streams the chunks around (cx, cy) in and waits until all are resident (async cache reads included). */
async function load(s: Session, cx = 0, cy = 0, radius = 1): Promise<Map<string, string>> {
  s.w.chunks.setSource({ id: 1, x: cx * CHUNK_SIZE + 16, y: cy * CHUNK_SIZE + 16 });
  const want = (2 * radius + 1) ** 2;
  for (let i = 0; i < 600; i++) { step(s.w.world); let n = 0; for (const c of s.w.chunks.loadedChunks()) if (s.w.chunks.isActive(c.key)) n++; if (n >= want) break; await sleep(1); }
  const out = new Map<string, string>(); for (const c of s.w.chunks.loadedChunks()) out.set(c.key, hash(c));
  return out;
}
type Idb = InstanceType<typeof IDBFactory>;
const idbStore = (f: Idb, name: string, limits?: Partial<MapCacheLimits>): Promise<IndexedDbWorldStore> => IndexedDbWorldStore.open(name, { factory: f, ...(limits ? { mapCacheLimits: limits } : {}) });

describe("ADR-827 map cache: cold miss, warm hit", () => {
  it("second load restores untouched chunks from the cache without calling WorldGenerator.load", async () => {
    const f = new IDBFactory();
    const a = await open(await idbStore(f, "engine-local-1"));
    const cold = await load(a);
    expect(cold.size).toBeGreaterThanOrEqual(9);
    expect(a.genCalls()).toBeGreaterThanOrEqual(9);
    expect(a.w.persist.stats.mapCacheQueued).toBeGreaterThanOrEqual(9);
    await a.w.persist.saveAll(); await a.store.close();

    const b = await open(await idbStore(f, "engine-local-1"));
    expect(b.warm.active).toBe(true); expect(b.warm.cachedChunks).toBeGreaterThanOrEqual(9);
    const warm = await load(b);
    expect(b.genCalls()).toBe(0); // every chunk came from the cache
    expect(b.w.persist.stats.chunksFromMapCache).toBeGreaterThanOrEqual(9);
    expect(b.w.persist.stats.chunksGenerated).toBe(0);
    for (const [k, v] of cold) expect(warm.get(k)).toBe(v); // identical terrain, heights, flow
    await b.store.close();
  });

  it("cached chunks are byte-identical to what the generator produces (incl. flow and resource nodes)", async () => {
    const f = new IDBFactory();
    const a = await open(await idbStore(f, "engine-local-1"), { seed: 1234, radius: 2 });
    await load(a, 0, 0, 2); await a.w.persist.saveAll(); await a.store.close();
    const b = await open(await idbStore(f, "engine-local-1"), { seed: 1234, radius: 2 }); const fresh = new ProceduralGenerator({ seed: 1234 });
    const nodesSeen: string[] = []; b.w.chunks.onLoad((c, nodes) => { nodesSeen.push(c.key + ":" + nodes.map((n) => n.tx + "," + n.ty + "," + n.kind).join(";")); });
    await load(b, 0, 0, 2);
    expect(b.genCalls()).toBe(0);
    for (const s of nodesSeen) { const [k, rest] = s.split(":") as [string, string]; const [cx, cy] = k.split(",").map(Number) as [number, number]; const g = fresh.load(cx, cy); expect(rest).toBe(g.nodes.map((n) => n.tx + "," + n.ty + "," + n.kind).join(";")); }
    expect(nodesSeen.length).toBeGreaterThanOrEqual(25);
    await b.store.close();
  });
});

describe("ADR-827 map cache: dirty chunks always win", () => {
  it("a player-modified chunk is loaded from the chunks table, never from the cache, and is never evicted", async () => {
    const f = new IDBFactory();
    const a = await open(await idbStore(f, "engine-local-1", { maxChunks: 4, maxRegions: 8 }));
    await load(a);
    const ch = a.w.chunks.getChunk(0, 0)!; const orig = ch.get(3, 3); const edit = orig === 5 ? 6 : 5;
    ch.set(3, 3, edit); step(a.w.world, 3);
    await a.w.persist.saveAll(); await a.store.close();

    const b = await open(await idbStore(f, "engine-local-1", { maxChunks: 4, maxRegions: 8 }));
    const warm = await load(b); // cap 4 < 9 queued rows earlier: the cache evicted down, but the dirty row is in the chunks table
    expect(b.w.chunks.getChunk(0, 0)!.get(3, 3)).toBe(edit); // the edit wins over the cached original
    expect(b.store.count("chunks")).toBeGreaterThanOrEqual(1);
    expect(warm.size).toBeGreaterThanOrEqual(9);
    await b.w.persist.saveAll();
    expect(b.store.count("chunks")).toBeGreaterThanOrEqual(1); expect(b.store.readChunk("0,0") ?? await (b.store.readChunkAsync?.("0,0"))).toBeTruthy();
    await b.store.close();
    const c = await open(await idbStore(f, "engine-local-1", { maxChunks: 4, maxRegions: 8 }));
    await load(c); expect(c.w.chunks.getChunk(0, 0)!.get(3, 3)).toBe(edit);
    await c.store.close();
  });
});

describe("ADR-827 map cache: invalidation", () => {
  it("a changed generator signature drops the cached chunks but keeps dirty chunks and the world", async () => {
    const f = new IDBFactory();
    const a = await open(await idbStore(f, "engine-local-1"));
    await load(a); const ch = a.w.chunks.getChunk(0, 0)!; ch.set(1, 1, ch.get(1, 1) === 5 ? 6 : 5); step(a.w.world, 3);
    await a.w.persist.saveAll(); await a.store.close();

    const b = await open(await idbStore(f, "engine-local-1"), { genOpts: { drainage: false } }); // same seed, different generator options
    expect(b.warm.cachedChunks).toBe(0); expect((b.store as IndexedDbWorldStore).mapCache.stats().invalidated).toBe(1);
    await load(b); expect(b.genCalls()).toBeGreaterThanOrEqual(8); // regenerated (the dirty 0,0 row is read from storage)
    await b.w.persist.saveAll(); await b.store.close();
    const c = await open(await idbStore(f, "engine-local-1"), { genOpts: { drainage: false } });
    expect(c.warm.cachedChunks).toBeGreaterThanOrEqual(8); // rebuilt under the new signature
    await load(c); expect(c.genCalls()).toBe(0); expect(c.store.count("chunks")).toBeGreaterThanOrEqual(1);
    await c.store.close();
  });

  it("MapCache: a worldgen version or seed change invalidates exactly the stale groups", async () => {
    const disk = new MemoryMapCacheDisk(); const key = (v: number, seed: number): { seed: string; gen: string } => ({ seed: "v" + v + ":" + seed, gen: "v" + v + ":" + seed + ":abc" });
    const m1 = new MapCache(disk); await m1.preload(); m1.bind(key(1, 7));
    m1.putChunk("0,0", new Uint8Array([1, 2, 3])); m1.putSpawnPoints(Array.from({ length: 12 }, (_, i) => ({ x: i, y: -i }))); await m1.commit();
    expect(disk.chunks.size).toBe(1); expect(disk.spawn?.length).toBe(12);
    const same = new MapCache(disk); await same.preload(); same.bind(key(1, 7)); expect(same.hasChunk("0,0")).toBe(true); expect(same.spawnPoints()?.length).toBe(12);
    const bumped = new MapCache(disk); await bumped.preload(); bumped.bind(key(2, 7)); // WORLDGEN_CACHE_VERSION bump
    expect(bumped.hasChunk("0,0")).toBe(false); expect(bumped.spawnPoints()).toBeUndefined(); expect(bumped.stats().invalidated).toBe(1);
    await bumped.commit(); expect(disk.chunks.size).toBe(0); expect(disk.spawn).toBeUndefined(); expect(disk.head?.sig.seed).toBe("v2:7");
    const reseed = new MapCache(disk); await reseed.preload(); reseed.bind(key(2, 7)); reseed.putChunk("1,1", new Uint8Array([9])); reseed.putSpawnPoints(Array.from({ length: 12 }, () => ({ x: 1, y: 1 }))); await reseed.commit();
    const other = new MapCache(disk); await other.preload(); other.bind(key(2, 8)); await other.commit(); // different seed: everything goes
    expect(disk.chunks.size).toBe(0); expect(disk.spawn).toBeUndefined();
    const opts = new MapCache(disk); await opts.preload(); opts.bind(key(2, 8)); opts.putSpawnPoints(Array.from({ length: 12 }, () => ({ x: 2, y: 2 }))); opts.putChunk("2,2", new Uint8Array([1])); await opts.commit();
    const gen = new MapCache(disk); await gen.preload(); gen.bind({ seed: "v2:8", gen: "v2:8:other-options" }); await gen.commit(); // same seed, other generator options: spawn points survive
    expect(disk.chunks.size).toBe(0); expect(disk.spawn?.length).toBe(12);
  });
  it("worldgenSignature depends on seed and generator options, not on key order", () => {
    const a = worldgenSignature({ seed: 5, drainage: false, canyons: true } as never), b = worldgenSignature({ canyons: true, drainage: false, seed: 5 } as never);
    expect(a).toEqual(b); expect(worldgenSignature({ seed: 5 }).seed).toBe(a.seed); expect(worldgenSignature({ seed: 5 }).gen).not.toBe(a.gen); expect(worldgenSignature({ seed: 6 }).seed).not.toBe(a.seed);
  });
});

describe("ADR-827 map cache: LRU budget", () => {
  const bytes = (n: number): Uint8Array => new Uint8Array(n).fill(n & 255);
  it("evicts only the oldest cached rows, shadowed (dirty) chunks first, and stays under the cap", async () => {
    const disk = new MemoryMapCacheDisk(); const m = new MapCache(disk, { maxChunks: 10 }); await m.preload();
    const dirty = new Set(["3,0"]); m.bind({ seed: "s", gen: "g" }, (k) => dirty.has(k));
    for (let i = 0; i < 10; i++) m.putChunk(i + ",0", bytes(100 + i)); await m.commit(); expect(disk.chunks.size).toBe(10);
    await m.readChunk("0,0"); await m.readChunk("1,0"); // the two oldest are now the most recently used
    for (let i = 10; i < 16; i++) m.putChunk(i + ",0", bytes(100 + i)); await m.commit();
    expect(disk.chunks.size).toBeLessThanOrEqual(10); expect(disk.chunks.size).toBeGreaterThanOrEqual(8);
    expect(disk.chunks.has("3,0")).toBe(false); // shadowed row went first
    expect(disk.chunks.has("0,0") && disk.chunks.has("1,0")).toBe(true); // touched rows survive
    for (let i = 10; i < 16; i++) expect(disk.chunks.has(i + ",0")).toBe(true); // the newest rows are kept
    expect(disk.chunks.has("2,0")).toBe(false); // an untouched old row was evicted
    expect(m.stats().evicted).toBeGreaterThan(0);
  });
  it("caps total bytes and region plans", async () => {
    const disk = new MemoryMapCacheDisk(); const m = new MapCache(disk, { maxChunks: 1000, maxChunkBytes: 1000, maxRegions: 2 }); await m.preload(); m.bind({ seed: "s", gen: "g" });
    for (let i = 0; i < 30; i++) m.putChunk(i + ",1", bytes(100)); await m.commit();
    expect([...disk.chunks.values()].reduce((n, b) => n + b.length, 0)).toBeLessThanOrEqual(1000);
    for (let i = 0; i < 5; i++) { m.putRegionPlan(i, 0, { massifs: [] }, "m"); await m.commit(); }
    expect(disk.regions.size).toBe(2); expect(disk.regions.has("4,0")).toBe(true);
  });
  it("never touches the saved (dirty) chunks table when evicting", async () => {
    const f = new IDBFactory();
    const a = await open(await idbStore(f, "engine-local-1", { maxChunks: 3 }), { radius: 2 });
    await load(a, 0, 0, 2); const ch = a.w.chunks.getChunk(0, 0)!; ch.set(2, 2, ch.get(2, 2) === 5 ? 6 : 5); step(a.w.world, 3);
    await a.w.persist.saveAll(); const dirtyBefore = a.store.count("chunks"); await a.store.close();
    const b = await open(await idbStore(f, "engine-local-1", { maxChunks: 3 }), { radius: 2 });
    expect((b.store as IndexedDbWorldStore).mapCache.stats().chunkRows).toBeLessThanOrEqual(3);
    expect(b.store.count("chunks")).toBe(dirtyBefore); await b.store.close();
  });
});

describe("ADR-827 two saved maps: singleplayer + hosted multiplayer", () => {
  it("engine-local-<slot> and engine-p2p-host-<slot> keep separate caches; deleting one leaves the other intact", async () => {
    const f = new IDBFactory();
    const sp = await open(await idbStore(f, "engine-local-1"), { seed: 11 }); await load(sp); await sp.w.persist.saveAll(); await sp.store.close();
    const mp = await open(await idbStore(f, "engine-p2p-host-1"), { seed: 22 }); await load(mp, 4, 4); await mp.w.persist.saveAll(); await mp.store.close();
    // each database holds only its own world's rows
    const sp2 = await open(await idbStore(f, "engine-local-1"), { seed: 11 }); const mp2 = await open(await idbStore(f, "engine-p2p-host-1"), { seed: 22 });
    expect(sp2.warm.cachedChunks).toBeGreaterThanOrEqual(9); expect(mp2.warm.cachedChunks).toBeGreaterThanOrEqual(9);
    expect((await load(sp2)).has("4,4")).toBe(false); expect((await load(mp2, 4, 4)).has("0,0")).toBe(false);
    expect(sp2.genCalls()).toBe(0); expect(mp2.genCalls()).toBe(0);
    await sp2.store.close(); await mp2.store.close();
    await IndexedDbWorldStore.delete("engine-local-1", { factory: f }); // "Delete save" of the singleplayer world
    const sp3 = await open(await idbStore(f, "engine-local-1"), { seed: 11 }); expect(sp3.warm.cachedChunks).toBe(0);
    const mp3 = await open(await idbStore(f, "engine-p2p-host-1"), { seed: 22 }); expect(mp3.warm.cachedChunks).toBeGreaterThanOrEqual(9);
    await load(mp3, 4, 4); expect(mp3.genCalls()).toBe(0);
    await sp3.store.close(); await mp3.store.close();
  });
});

describe("ADR-827 schema upgrade", () => {
  it("a v2 database (no cache stores) upgrades in place: saved rows survive and the cache starts empty then fills", async () => {
    const f = new IDBFactory();
    await new Promise<void>((res, rej) => { // a schema-v2 world as the previous release wrote it
      const q = f.open("engine-local-2", 2);
      q.onupgradeneeded = () => { const db = q.result; db.createObjectStore("chunks", { keyPath: "key" }); db.createObjectStore("players", { keyPath: "token" }); db.createObjectStore("blobs", { keyPath: "key" }); db.createObjectStore("meta"); db.createObjectStore("records", { keyPath: ["ns", "id"] }); };
      q.onsuccess = () => { const db = q.result; const tx = db.transaction("records", "readwrite"); tx.objectStore("records").put({ ns: "t", id: "a", v: 1 }); tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => rej(tx.error); };
      q.onerror = () => rej(q.error);
    });
    const a = await open(await idbStore(f, "engine-local-2"), { seed: 5 });
    expect(a.warm.cachedChunks).toBe(0);
    await load(a); await a.w.persist.saveAll(); await a.store.close();
    const names = await new Promise<string[]>((res, rej) => { const q = f.open("engine-local-2"); q.onsuccess = () => { const n = Array.from(q.result.objectStoreNames) as string[]; q.result.close(); res(n); }; q.onerror = () => rej(q.error); });
    expect(names).toEqual(expect.arrayContaining(["chunks", "records", "mc_meta", "mc_chunks", "mc_regions"]));
    const b = await open(await idbStore(f, "engine-local-2"), { seed: 5 });
    expect(b.warm.cachedChunks).toBeGreaterThanOrEqual(9); await load(b); expect(b.genCalls()).toBe(0);
    await b.store.close();
  });
});

/** A MemoryWorldStore that answers chunk reads asynchronously (so WorldPersistence uses the async path) with a pluggable map cache. */
class AsyncMem extends MemoryWorldStore {
  constructor(readonly mapCache: MapCache) { super(); }
  readChunkAsync(k: string): Promise<ReturnType<MemoryWorldStore["readChunk"]>> { return Promise.resolve(this.readChunk(k as never)); }
  hasChunk(k: string): boolean { return this.readChunk(k as never) !== undefined; }
}
describe("ADR-827 map cache: failures never break the game", () => {
  it("a quota error on commit disables the cache; chunks keep generating and saves keep working", async () => {
    const disk = new MemoryMapCacheDisk(); const errs: string[] = []; const cache = new MapCache(disk, {}, (m) => errs.push(m));
    const a = await open(new AsyncMem(cache)); await load(a);
    disk.failNextCommit = Object.assign(new Error("quota"), { name: "QuotaExceededError" });
    await a.w.persist.saveAll();
    expect(cache.stats().state).toBe("disabled"); expect(errs[0]).toContain("QuotaExceededError");
    const chunk = a.w.chunks.getChunk(0, 0)!; chunk.set(0, 0, chunk.get(0, 0) === 5 ? 6 : 5); step(a.w.world, 3);
    await a.w.persist.saveAll(); expect(a.store.count("chunks")).toBeGreaterThanOrEqual(1); // world save is unaffected
    await load(a, 2, 2); expect(a.w.chunks.getChunk(2, 2)).toBeTruthy(); // exploring still generates
  });
  it("a failing cache read and a corrupt row both fall back to the generator", async () => {
    const disk = new MemoryMapCacheDisk(); const cache = new MapCache(disk);
    const a = await open(new AsyncMem(cache)); const cold = await load(a); await a.w.persist.saveAll();
    disk.chunks.set("0,0", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])); // garbage under a valid key
    const cache2 = new MapCache(disk); const b = await open(new AsyncMem(cache2)); const warm = await load(b);
    expect(b.genCalls()).toBe(1); expect(warm.get("0,0")).toBe(cold.get("0,0")); // only the corrupt chunk regenerated, identical to before
    await b.w.persist.saveAll(); expect(disk.chunks.get("0,0")!.length).toBeGreaterThan(100); // repaired
    const cache3 = new MapCache(disk); const c = await open(new AsyncMem(cache3)); disk.failReads = new Error("read failed");
    const w3 = await load(c); expect(c.genCalls()).toBeGreaterThanOrEqual(9); expect(w3.get("0,0")).toBe(cold.get("0,0")); expect(cache3.stats().state).toBe("disabled");
  });
});

describe("ADR-827 region plans and spawn points", () => {
  it("an imported region plan reproduces the same terrain without rebuilding the region", () => {
    const a = new ProceduralGenerator({ seed: 1234 }); const cx = 0, cy = 48; // region (0,1): the shore grid alone is ~1.3 s cold
    const t0 = performance.now(); const ref = a.load(cx, cy); const cold = performance.now() - t0;
    const plan = structuredClone(a.exportRegionPlan(0, 1)); expect(plan).toBeTruthy(); expect(a.regionPlanTag(0, 1)).toMatch(/s/);
    const b = new ProceduralGenerator({ seed: 1234 }); expect(b.importRegionPlan(0, 1, plan!)).toBeGreaterThan(0);
    const t1 = performance.now(); const got = b.load(cx, cy); const warm = performance.now() - t1;
    expect(hash(got.chunk)).toBe(hash(ref.chunk)); expect(got.nodes).toEqual(ref.nodes);
    expect(b.regionPlanTag(0, 1)).toBe(a.regionPlanTag(0, 1));
    console.log("[adr827] region (0,1) first chunk: cold " + cold.toFixed(0) + " ms, plan restored " + warm.toFixed(0) + " ms");
    expect(warm).toBeLessThan(cold);
    expect(REGION_SIZE).toBe(1536);
  });
  it("primed spawn points are returned by computeSpawnPoints without the survey", () => {
    const seed = 0x5a5a1827; expect(peekSpawnPoints(seed)).toBeUndefined();
    const pts = Array.from({ length: 12 }, (_, i) => ({ x: i * 10, y: -i * 7 }));
    expect(primeSpawnPoints(seed, pts.slice(0, 5))).toBe(false); expect(primeSpawnPoints(seed, [...pts.slice(0, 11), { x: NaN, y: 0 }])).toBe(false);
    expect(primeSpawnPoints(seed, pts)).toBe(true);
    const t0 = performance.now(); const got = computeSpawnPoints(new ProceduralGenerator({ seed })); expect(performance.now() - t0).toBeLessThan(200);
    expect(got).toEqual(pts); expect(primeSpawnPoints(seed, pts.map((p) => ({ x: p.x + 1, y: p.y })))).toBe(false); // never replaces
  });
  it("warmWorldgen restores spawn points and region plans from a cache written by an earlier session", async () => {
    const disk = new MemoryMapCacheDisk(); const seed = 0x1827a;
    const gen = new ProceduralGenerator({ seed }); gen.load(0, 48);
    const first = new MapCache(disk); await first.preload(); first.bind(worldgenSignature(gen.opts));
    const pts = Array.from({ length: 12 }, (_, i) => ({ x: 3 * i, y: 5 * i })); first.putSpawnPoints(pts); first.putRegionPlan(0, 1, gen.exportRegionPlan(0, 1)!, gen.regionPlanTag(0, 1)); await first.commit();
    const store = new AsyncMem(new MapCache(disk)); await preloadMapCache(store);
    const gen2 = new ProceduralGenerator({ seed }); const warm = warmWorldgen(store, gen2);
    expect(warm.spawnHit).toBe(true); expect(warm.regionsImported).toBe(1); expect(peekSpawnPoints(seed)).toEqual(pts); expect(gen2.regionPlanTag(0, 1)).toBe(gen.regionPlanTag(0, 1));
  });
});

describe("ADR-827 benchmark: cold vs warm load of a saved game", () => {
  it("loading 7x7 chunks of a saved world from the cache is much faster than generating them", async () => {
    const f = new IDBFactory(); const seed = 1234;
    const cx = 0, cy = 48; // straddles a region whose shore grid costs ~1.3 s to build
    const a = await open(await idbStore(f, "engine-local-1"), { seed, radius: 3 });
    const t0 = performance.now(); const cold = await load(a, cx, cy, 3); const coldMs = performance.now() - t0;
    await a.w.persist.saveAll(); await a.store.close();
    const t1 = performance.now(); const b = await open(await idbStore(f, "engine-local-1"), { seed, radius: 3 }); const openMs = performance.now() - t1;
    const t2 = performance.now(); const warm = await load(b, cx, cy, 3); const warmMs = performance.now() - t2;
    console.log("[adr827] 7x7 chunks cold " + coldMs.toFixed(0) + " ms, warm " + warmMs.toFixed(0) + " ms (+ cache open " + openMs.toFixed(0) + " ms); gen calls warm " + b.genCalls());
    expect(b.genCalls()).toBe(0); expect(warm.size).toBe(cold.size);
    expect(warmMs + openMs).toBeLessThan(coldMs);
    await b.store.close();
  }, 60000);
});
