/**
 * ADR-827 benchmark: the real createGameServer (production generator options + gameplay defs) cold vs warm with the map cache.
 * Run twice from apps/server:  rm -f "$TMPDIR/map-cache-bench.bin"; npx tsx bench/map-cache-cold-warm.ts; npx tsx bench/map-cache-cold-warm.ts
 * (first run = COLD and saves the cache to a file, second run = WARM in a fresh process: spawn-point memo empty, region plans from the file).
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serialize, deserialize } from "node:v8";
import { LoopbackNetwork } from "@engine/net";
import { MapCache, MemoryMapCacheDisk, MemoryWorldStore, preloadMapCache } from "@engine/persist";
import { CHUNK_SIZE } from "@engine/world";
import { aiSpawnPoints } from "@engine/gameplay";
import { createGameServer } from "../src/main.js";

/** Real createGameServer (production generator options + gameplay defs): cold start vs warm start with the map cache. */
class AsyncMem extends MemoryWorldStore {
  constructor(readonly mapCache: MapCache) { super(); }
  readChunkAsync(k: string) { return Promise.resolve(this.readChunk(k as never)); }
  hasChunk(k: string) { return this.readChunk(k as never) !== undefined; }
}
const file = join(process.env["TMPDIR"] ?? tmpdir(), "map-cache-bench.bin"); const seed = 1234; const warm = existsSync(file);
const disk = new MemoryMapCacheDisk();
if (warm) { const d = deserialize(readFileSync(file)) as { head: never; index: never; spawn: never; aux: never; chunks: [string, Uint8Array][]; regions: [string, never][] }; disk.head = d.head; disk.index = d.index; disk.spawn = d.spawn; disk.aux = d.aux; for (const [k, v] of d.chunks) disk.chunks.set(k, v); for (const [k, v] of d.regions) disk.regions.set(k, v); }
const logs: string[] = []; const t0 = performance.now();
const store = new AsyncMem(new MapCache(disk)); await preloadMapCache(store);
const t1 = performance.now();
const gs = createGameServer({ transport: new LoopbackNetwork(1).createServer(), store, seed, log: (m) => logs.push(m) });
const t2 = performance.now();
const sp = gs.spawnPoints[0]!; const cx = Math.floor(sp.x / CHUNK_SIZE), cy = Math.floor(sp.y / CHUNK_SIZE);
gs.chunks.setSource({ id: 99, x: sp.x, y: sp.y, radius: 3 });
let n = 0; const want = 49;
for (let i = 0; i < 3000; i++) { gs.step(1 / 20); n = 0; for (const c of gs.chunks.loadedChunks()) if (gs.chunks.isActive(c.key)) n++; if (n >= want) break; await new Promise((r) => setTimeout(r, 0)); }
const t3 = performance.now(); const ta = performance.now(); const aip = aiSpawnPoints(gs.world); const aiMs = performance.now() - ta;
console.log(JSON.stringify({ mode: warm ? "WARM" : "COLD", seed, spawn: [cx, cy], cacheOpenMs: +(t1 - t0).toFixed(0), createServerMs: +(t2 - t1).toFixed(0), chunksMs: +(t3 - t2).toFixed(0), totalMs: +(t3 - t0).toFixed(0), chunksActive: n, aiSpawnMs: +aiMs.toFixed(0), aiPts: aip.length,
  fromCache: gs.persist!.stats.chunksFromMapCache, generated: gs.persist!.stats.chunksGenerated, log: logs.filter((m) => m.includes("map cache")) }));
if (!warm) {
  await gs.shutdown();
  writeFileSync(file, serialize({ head: disk.head, index: disk.index, spawn: disk.spawn, aux: disk.aux, chunks: [...disk.chunks], regions: [...disk.regions] }));
  console.log("saved cache: chunks", disk.chunks.size, "regions", disk.regions.size, "spawn", disk.spawn?.length);
}

