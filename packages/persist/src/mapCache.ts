import type { ChunkKey, RegionPlanSnapshot, SpawnPoint, WorldgenSignature } from "@engine/world";

/**
 * ADR-827: persistent generated-map cache of one saved world (one IndexedDB database = one world; the singleplayer
 * slot "engine-local-<slot>" and the hosted slot "engine-p2p-host-<slot>" each own theirs, so the two maps are
 * isolated by construction and deleting a database deletes its cache).
 *
 * What is cached (all of it a pure function of the world seed + worldgen code, so it is only ever a speed-up):
 *  - spawn points (the ~25 s disc survey of computeSpawnPoints),
 *  - region siting plans (water / massifs / canyons / river network / shore grid: 0.5-1.4 s per region on a desktop),
 *  - generated chunks the player has visited and never changed (tiles + heights + flow + resource-node placements).
 * Player-modified ("dirty") chunks live in the chunks table, never here, and always win over a cached row.
 *
 * Validity: rows carry the WorldgenSignature they were built under (WORLDGEN_CACHE_VERSION + seed [+ generator
 * options]); a mismatch drops the stale group at bind(). Size: at most maxChunks / maxChunkBytes chunk rows (LRU) and
 * maxRegions region plans; over the cap the oldest rows go, rows whose chunk now has a saved (dirty) row first.
 * Writes are queued and committed in ONE transaction by commit() (called from autosave / shutdown, never per
 * chunk); any storage error disables the cache for the session and the game carries on generating normally.
 */
export const MAP_CACHE_FORMAT = 1;

export interface MapCacheLimits {
  /** Max cached generated chunks per world (LRU). */
  maxChunks: number;
  /** Max total bytes of cached chunk rows per world. */
  maxChunkBytes: number;
  /** Max cached region plans per world (LRU; ~1 MB each). */
  maxRegions: number;
  /** Max encoded chunk bytes waiting in memory for the next commit; more are simply not cached. */
  maxPendingBytes: number;
}
export const DEFAULT_MAP_CACHE_LIMITS: MapCacheLimits = { maxChunks: 1024, maxChunkBytes: 8 << 20, maxRegions: 4, maxPendingBytes: 256 << 10 };

/** The header row: what the rows were built under. */
export interface MapCacheHead { format: number; sig: WorldgenSignature }
/** The index row: LRU stamps, written in the same transaction as the rows it describes. */
export interface MapCacheIndex {
  clock: number;
  /** [chunk key, last-used stamp, bytes] */
  chunks: [string, number, number][];
  /** [region key "rx,ry", last-used stamp, piece tag] */
  regions: [string, number, string][];
}
export interface MapCacheLoaded {
  head: MapCacheHead | undefined; index: MapCacheIndex | undefined; spawn: SpawnPoint[] | undefined;
  regions: { key: string; plan: RegionPlanSnapshot; tag: string }[];
  /** Small derived tables (e.g. AI spawn points), each valid for the signature string it was saved under. */
  aux: Record<string, { sig: string; value: unknown }>;
}
export interface MapCacheCommit {
  /** Drop every row of these groups first (signature changed). */
  clear: { chunks: boolean; regions: boolean; spawn: boolean };
  putChunks: { key: string; bytes: Uint8Array }[]; deleteChunks: string[];
  putRegions: { key: string; plan: RegionPlanSnapshot; tag: string }[]; deleteRegions: string[];
  spawn: SpawnPoint[] | undefined;
  /** All aux tables, when any changed (undefined = leave as is). */
  aux: Record<string, { sig: string; value: unknown }> | undefined;
  head: MapCacheHead; index: MapCacheIndex;
}
/** Storage behind a MapCache (IndexedDB in the browser, a Map in tests). Rejections are handled by MapCache. */
export interface MapCacheDisk {
  load(): Promise<MapCacheLoaded>;
  readChunk(key: string): Promise<Uint8Array | undefined>;
  commit(tx: MapCacheCommit): Promise<void>;
}

export interface MapCacheStats {
  state: "cold" | "loaded" | "bound" | "disabled";
  chunkRows: number; chunkBytes: number; regionRows: number; pendingChunks: number; pendingBytes: number;
  hits: number; misses: number; puts: number; evicted: number; commits: number; errors: number; invalidated: number;
  lastError: string | undefined;
}

const none: MapCacheLoaded = { head: undefined, index: undefined, spawn: undefined, regions: [], aux: {} };

export class MapCache {
  private loaded: MapCacheLoaded = none;
  private state: MapCacheStats["state"] = "cold";
  private sig: WorldgenSignature | undefined;
  private isShadowed: (key: ChunkKey) => boolean = () => false;
  /** Rows on disk (as of the last commit) and their LRU stamps. */
  private chunkIdx = new Map<string, { used: number; bytes: number }>();
  private regionIdx = new Map<string, { used: number; tag: string }>();
  private chunkBytes = 0;
  private clock = 0;
  private spawn: SpawnPoint[] | undefined;
  private spawnDirty = false;
  private aux = new Map<string, { sig: string; value: unknown }>();
  private auxDirty = new Map<string, { sig: string; value: unknown }>();
  /** Waiting for the next commit (readable meanwhile). */
  private pendChunks = new Map<string, Uint8Array>();
  private pendBytes = 0;
  private pendRegions = new Map<string, { plan: RegionPlanSnapshot; tag: string }>();
  private inflight = new Map<string, Uint8Array>();
  private clearNext = { chunks: false, regions: false, spawn: false };
  private touched = 0;
  private headDirty = false;
  private chain: Promise<void> = Promise.resolve();
  private s: MapCacheStats = { state: "cold", chunkRows: 0, chunkBytes: 0, regionRows: 0, pendingChunks: 0, pendingBytes: 0, hits: 0, misses: 0, puts: 0, evicted: 0, commits: 0, errors: 0, invalidated: 0, lastError: undefined };
  readonly limits: MapCacheLimits;

  constructor(private readonly disk: MapCacheDisk, limits: Partial<MapCacheLimits> = {}, private readonly onError?: (msg: string) => void) {
    this.limits = { ...DEFAULT_MAP_CACHE_LIMITS, ...limits };
  }

  /** Reads the small rows (header, index, spawn points, region plans). Never throws: a failure disables the cache. */
  async preload(): Promise<void> {
    if (this.state !== "cold") return;
    try { this.loaded = await this.disk.load(); this.state = "loaded"; }
    catch (e) { this.fail("preload", e); }
  }
  /** Rows and chunk bytes on disk, read from the index without binding (Delete-progress picker). Never throws. */
  async usage(): Promise<{ chunks: number; bytes: number; regions: number }> {
    await this.preload();
    if (this.state === "bound") return { chunks: this.chunkIdx.size, bytes: this.chunkBytes, regions: this.regionIdx.size };
    const i = this.loaded.index; return { chunks: i?.chunks.length ?? 0, bytes: i?.chunks.reduce((n, c) => n + c[2], 0) ?? 0, regions: i?.regions.length ?? 0 };
  }
  get enabled(): boolean { return this.state === "loaded" || this.state === "bound"; }
  get bound(): boolean { return this.state === "bound"; }

  /**
   * Binds the cache to the world's generator signature: rows built under another signature (new seed, worldgen
   * version bump, changed generator options) are dropped. Call once, after preload and before any other use.
   * isShadowed(key): the world has a saved (dirty) chunk row for the key, so its cached row is dead weight.
   */
  bind(sig: WorldgenSignature, isShadowed?: (key: ChunkKey) => boolean): void {
    if (this.state !== "loaded") return;
    if (isShadowed) this.isShadowed = isShadowed;
    const l = this.loaded, h = l.head; this.sig = sig;
    const sameFormat = h?.format === MAP_CACHE_FORMAT;
    const seedOk = !!h && sameFormat && h.sig.seed === sig.seed, genOk = !!h && sameFormat && h.sig.gen === sig.gen;
    const hadRows = !!l.index && (l.index.chunks.length > 0 || l.index.regions.length > 0) || !!l.spawn;
    if (h && !(seedOk && genOk)) { this.clearNext = { chunks: !genOk, regions: !genOk, spawn: !seedOk }; this.headDirty = true; this.s.invalidated++; }
    if (!h) this.headDirty = true;
    if (!sameFormat && hadRows) this.clearNext = { chunks: true, regions: true, spawn: true };
    if (genOk && l.index) {
      this.clock = l.index.clock;
      for (const [k, used, bytes] of l.index.chunks) { this.chunkIdx.set(k, { used, bytes }); this.chunkBytes += bytes; }
      for (const [k, used, tag] of l.index.regions) this.regionIdx.set(k, { used, tag });
    } else if (l.index) this.clock = l.index.clock;
    this.spawn = seedOk ? l.spawn : undefined;
    for (const [name, a] of Object.entries(l.aux ?? {})) this.aux.set(name, a);
    this.loaded = { ...l, regions: genOk ? l.regions : [] };
    this.state = "bound"; this.sync();
  }

  // ---- spawn points ----
  spawnPoints(): SpawnPoint[] | undefined { return this.bound ? this.spawn : undefined; }
  putSpawnPoints(points: readonly SpawnPoint[]): void {
    if (!this.bound || (this.spawn && !this.spawnDirty && this.spawn.length === points.length && this.spawn.every((p, i) => p.x === points[i]!.x && p.y === points[i]!.y))) return;
    this.spawn = points.map((p) => ({ x: p.x, y: p.y })); this.spawnDirty = true;
  }

  // ---- aux tables ----
  /** A derived table saved under exactly this signature (it embeds the generator signature + its own inputs), else undefined. */
  getAux(name: string, sig: string): unknown {
    if (!this.bound) return undefined;
    const a = this.auxDirty.get(name) ?? this.aux.get(name); return a && a.sig === sig ? a.value : undefined;
  }
  putAux(name: string, sig: string, value: unknown): void { if (this.bound) this.auxDirty.set(name, { sig, value }); }

  // ---- region plans ----
  /** The saved plans (handed out once: the generator owns them afterwards). */
  takeRegionPlans(): { rx: number; ry: number; plan: RegionPlanSnapshot }[] {
    if (!this.bound) return [];
    const out = this.loaded.regions.map((r) => { const [rx, ry] = r.key.split(",").map(Number) as [number, number]; this.touchRegion(r.key); return { rx, ry, plan: r.plan }; });
    this.loaded = { ...this.loaded, regions: [] }; return out;
  }
  /** Piece tag the cache holds for a region ("" = none): the caller re-exports only when its own tag differs. */
  regionTag(rx: number, ry: number): string { const k = rx + "," + ry; return this.pendRegions.get(k)?.tag ?? this.regionIdx.get(k)?.tag ?? ""; }
  putRegionPlan(rx: number, ry: number, plan: RegionPlanSnapshot, tag: string): void {
    if (!this.bound) return;
    this.pendRegions.set(rx + "," + ry, { plan, tag });
  }
  private touchRegion(key: string): void { const e = this.regionIdx.get(key); if (e) { e.used = ++this.clock; this.touched++; } }

  // ---- generated chunks ----
  /** True when a cached row (pending or on disk) exists for the chunk. */
  hasChunk(key: ChunkKey): boolean { return this.bound && (this.pendChunks.has(key) || this.inflight.has(key) || this.chunkIdx.has(key)); }
  /** Rows still in memory (queued / being committed): synchronous. */
  peekChunk(key: ChunkKey): Uint8Array | undefined { return this.bound ? this.pendChunks.get(key) ?? this.inflight.get(key) : undefined; }
  async readChunk(key: ChunkKey): Promise<Uint8Array | undefined> {
    if (!this.bound) return undefined;
    const hot = this.peekChunk(key); if (hot) { this.s.hits++; return hot; }
    const e = this.chunkIdx.get(key); if (!e) { this.s.misses++; return undefined; }
    try {
      const b = await this.disk.readChunk(key);
      if (!b) { this.dropIndexed(key); this.s.misses++; return undefined; }
      e.used = ++this.clock; this.touched++; this.s.hits++; return b;
    } catch (err) { this.fail("read", err); return undefined; }
  }
  /** Queues a generated chunk for the next commit. Dropped (not cached) when the queue is full or the cache is off. */
  putChunk(key: ChunkKey, bytes: Uint8Array): void {
    if (!this.bound || this.chunkIdx.has(key) || this.pendChunks.has(key)) return;
    if (this.pendBytes + bytes.length > this.limits.maxPendingBytes) return;
    this.pendChunks.set(key, bytes); this.pendBytes += bytes.length; this.s.puts++; this.sync();
  }
  /** A cached row that failed to decode: forget it (deleted at the next commit). */
  invalidateChunk(key: ChunkKey): void { if (this.chunkIdx.has(key)) { this.dropIndexed(key); this.pendDelete.add(key); } }
  private pendDelete = new Set<string>();
  private dropIndexed(key: string): void { const e = this.chunkIdx.get(key); if (e) { this.chunkBytes -= e.bytes; this.chunkIdx.delete(key); this.sync(); } }

  /** True when a commit has real rows or metadata to write (ADR-829: LRU touches alone wait for final/shutdown commit to avoid mid-walk IDB write storms). */
  get dirty(): boolean { return this.bound && (this.pendChunks.size > 0 || this.pendRegions.size > 0 || this.spawnDirty || this.auxDirty.size > 0 || this.headDirty || this.pendDelete.size > 0 || this.overCap()); }
  get pendingChunks(): number { return this.pendChunks.size; }

  /**
   * Writes everything queued (+ evictions + the index) in one transaction. Serialised; never rejects. final = also
   * persist LRU touches however few (shutdown).
   */
  commit(final = false, maxBatchChunks = Infinity): Promise<void> {
    this.chain = this.chain.then(() => this.doCommit(final, maxBatchChunks));
    return this.chain;
  }
  private overCap(): boolean { return this.chunkIdx.size + this.pendChunks.size > this.limits.maxChunks || this.chunkBytes + this.pendBytes > this.limits.maxChunkBytes || this.regionIdx.size + this.pendRegions.size > this.limits.maxRegions; }

  private async doCommit(final: boolean, maxBatchChunks: number): Promise<void> {
    if (!this.bound || !this.sig) return;
    if (!this.dirty && !(final && this.touched > 0)) return;
    let puts: [string, Uint8Array][];
    if (!final && Number.isFinite(maxBatchChunks) && this.pendChunks.size > maxBatchChunks) {
      puts = [];
      for (const entry of this.pendChunks) {
        puts.push(entry); this.pendChunks.delete(entry[0]); this.pendBytes -= entry[1].length;
        if (puts.length >= maxBatchChunks) break;
      }
    } else {
      puts = [...this.pendChunks]; this.pendChunks = new Map(); this.pendBytes = 0;
    }
    const putRegions = [...this.pendRegions];
    const deleteChunks = [...this.pendDelete];
    this.inflight = new Map(puts); this.pendRegions = new Map(); this.pendDelete = new Set();
    // Evict: shadowed rows first, then oldest. Chunk rows being written now are the newest (stamped below).
    const stamp = ++this.clock;
    const newChunks = new Map(puts.map(([k, b]) => [k, { used: stamp, bytes: b.length }] as const));
    const total = (): number => this.chunkIdx.size + newChunks.size;
    let bytes = this.chunkBytes; for (const v of newChunks.values()) bytes += v.bytes;
    if (total() > this.limits.maxChunks || bytes > this.limits.maxChunkBytes) {
      const goalN = Math.floor(this.limits.maxChunks * 0.9), goalB = Math.floor(this.limits.maxChunkBytes * 0.9);
      // Candidates: saved rows and the rows queued now (stamped newest, so they go last, in insertion order).
      const order = [...this.chunkIdx, ...newChunks].sort((a, b) => Number(this.isShadowed(b[0] as ChunkKey)) - Number(this.isShadowed(a[0] as ChunkKey)) || a[1].used - b[1].used);
      let n = total(); const dropNew = new Set<string>();
      for (const [k, e] of order) {
        if (n <= goalN && bytes <= goalB) break;
        if (newChunks.has(k)) { dropNew.add(k); newChunks.delete(k); } else deleteChunks.push(k);
        bytes -= e.bytes; n--; this.s.evicted++;
      }
      if (dropNew.size) puts = puts.filter(([k]) => !dropNew.has(k));
    }
    const deleteRegions: string[] = [];
    const regionTotal = new Map(this.regionIdx); for (const [k, r] of putRegions) regionTotal.set(k, { used: stamp, tag: r.tag });
    if (regionTotal.size > this.limits.maxRegions) {
      const order = [...regionTotal].filter(([k]) => !putRegions.some(([pk]) => pk === k)).sort((a, b) => a[1].used - b[1].used);
      for (const [k] of order) { if (regionTotal.size <= this.limits.maxRegions) break; regionTotal.delete(k); deleteRegions.push(k); this.s.evicted++; }
    }
    const del = new Set(deleteChunks);
    const nextChunks = new Map([...this.chunkIdx].filter(([k]) => !del.has(k))); for (const [k, v] of newChunks) nextChunks.set(k, v);
    const index: MapCacheIndex = { clock: this.clock, chunks: [...nextChunks].map(([k, v]) => [k, v.used, v.bytes]), regions: [...regionTotal].map(([k, v]) => [k, v.used, v.tag]) };
    const tx: MapCacheCommit = {
      clear: this.clearNext, putChunks: puts.map(([key, bytes]) => ({ key, bytes })), deleteChunks,
      putRegions: putRegions.map(([key, r]) => ({ key, plan: r.plan, tag: r.tag })), deleteRegions,
      spawn: this.spawnDirty ? this.spawn : undefined, aux: this.auxDirty.size ? Object.fromEntries([...this.aux, ...this.auxDirty]) : undefined, head: { format: MAP_CACHE_FORMAT, sig: this.sig! }, index,
    };
    const spawnWas = this.spawnDirty; const clearWas = this.clearNext;
    try {
      await this.disk.commit(tx);
      this.chunkIdx = nextChunks; this.chunkBytes = [...nextChunks.values()].reduce((n, v) => n + v.bytes, 0);
      this.regionIdx = regionTotal; this.spawnDirty = false; for (const [n, a] of this.auxDirty) this.aux.set(n, a); this.auxDirty = new Map(); this.touched = 0; this.headDirty = false; this.clearNext = { chunks: false, regions: false, spawn: false };
      this.s.commits++;
    } catch (e) { void spawnWas; void clearWas; this.fail("commit", e); }
    finally { this.inflight = new Map(); this.sync(); }
  }

  private fail(what: string, e: unknown): void {
    const msg = what + ": " + (e instanceof Error ? e.name + " " + e.message : String(e));
    this.s.errors++; this.s.lastError = msg; this.state = "disabled";
    this.pendChunks.clear(); this.pendBytes = 0; this.pendRegions.clear(); this.pendDelete.clear(); this.chunkIdx.clear(); this.regionIdx.clear(); this.chunkBytes = 0;
    this.loaded = none; this.spawn = undefined; this.aux.clear(); this.auxDirty.clear(); this.sync();
    try { this.onError?.("map cache disabled (" + msg + "); the world is generated normally"); } catch { /* logging must never throw */ }
  }
  private sync(): void { this.s.state = this.state; this.s.chunkRows = this.chunkIdx.size; this.s.chunkBytes = this.chunkBytes; this.s.regionRows = this.regionIdx.size; this.s.pendingChunks = this.pendChunks.size; this.s.pendingBytes = this.pendBytes; }
  stats(): MapCacheStats { this.sync(); return { ...this.s }; }
}

/** In-memory MapCacheDisk (tests, and the shape every disk must keep). Values are structured-cloned like IndexedDB does. */
export class MemoryMapCacheDisk implements MapCacheDisk {
  head: MapCacheHead | undefined; index: MapCacheIndex | undefined; spawn: SpawnPoint[] | undefined; aux: Record<string, { sig: string; value: unknown }> = {};
  readonly chunks = new Map<string, Uint8Array>(); readonly regions = new Map<string, { plan: RegionPlanSnapshot; tag: string }>();
  /** Test hook: fail the next commit / read with this error. */
  failNextCommit: Error | undefined; failReads: Error | undefined; commits = 0;
  async load(): Promise<MapCacheLoaded> {
    return structuredClone({ head: this.head, index: this.index, spawn: this.spawn, aux: this.aux, regions: [...this.regions].map(([key, r]) => ({ key, plan: r.plan, tag: r.tag })) });
  }
  async readChunk(key: string): Promise<Uint8Array | undefined> { if (this.failReads) throw this.failReads; const b = this.chunks.get(key); return b ? b.slice() : undefined; }
  async commit(tx: MapCacheCommit): Promise<void> {
    if (this.failNextCommit) { const e = this.failNextCommit; this.failNextCommit = undefined; throw e; }
    if (tx.clear.chunks) this.chunks.clear(); if (tx.clear.regions) this.regions.clear(); if (tx.clear.spawn) { this.spawn = undefined; this.aux = {}; }
    for (const k of tx.deleteChunks) this.chunks.delete(k); for (const k of tx.deleteRegions) this.regions.delete(k);
    for (const c of tx.putChunks) this.chunks.set(c.key, c.bytes.slice());
    for (const r of tx.putRegions) this.regions.set(r.key, structuredClone({ plan: r.plan, tag: r.tag }));
    if (tx.spawn) this.spawn = structuredClone(tx.spawn);
    if (tx.aux) this.aux = structuredClone(tx.aux);
    this.head = structuredClone(tx.head); this.index = structuredClone(tx.index); this.commits++;
  }
}
