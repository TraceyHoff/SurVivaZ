import type { ChunkKey, SpawnPoint } from "@engine/world";
import { MapCache, type MapCacheCommit, type MapCacheDisk, type MapCacheHead, type MapCacheIndex, type MapCacheLimits, type MapCacheLoaded } from "./mapCache.js";
import { emptyStats, recordKey, RecordTable, type RecordQuery, type StoredRecord, type BatchHandle, type SaveBatch, type StoredBlob, type StoredChunk, type StoredPlayer, type StoreStats, type WorldMeta, type WorldStore } from "./types.js";

/** v2 adds the `records` object store (upgrade creates it; v1 databases keep their data).
 *  v3 (ADR-827) adds the generated-map cache stores mc_meta / mc_chunks / mc_regions (existing saves keep every row). */
export const IDB_SCHEMA_VERSION = 3;
/*
 * Minimal structural IndexedDB types (persist is also typechecked by Node-only packages without the DOM lib).
 * The browser's indexedDB and fake-indexeddb's IDBFactory both satisfy them.
 */
interface IdbRequest<T = unknown> { result: T; error: unknown; onsuccess: ((ev: unknown) => void) | null; onerror: ((ev: unknown) => void) | null }
interface IdbOpenRequest extends IdbRequest<IdbDatabase> { onupgradeneeded: ((ev: unknown) => void) | null }
interface IdbStore {
  get(key: string): IdbRequest; getAll(): IdbRequest<unknown[]>; getAllKeys(): IdbRequest<unknown[]>;
  put(value: unknown, key?: string): IdbRequest; delete(key: string | string[]): IdbRequest; clear(): IdbRequest;
}
interface IdbTransaction { objectStore(name: string): IdbStore; abort(): void; error: unknown; oncomplete: ((ev: unknown) => void) | null; onabort: ((ev: unknown) => void) | null; onerror: ((ev: { preventDefault?: () => void }) => void) | null }
interface IdbDatabase {
  objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string, opts?: { keyPath?: string | string[] }): unknown;
  transaction(stores: string | string[], mode: "readonly" | "readwrite"): IdbTransaction;
  close(): void;
}
export interface IdbFactoryLike { open(name: string, version?: number): IdbOpenRequest; deleteDatabase(name: string): IdbRequest }

const STORES = ["chunks", "players", "meta", "blobs", "records"] as const;
const MAP_CACHE_STORES = ["mc_meta", "mc_chunks", "mc_regions"] as const;

export interface IndexedDbStoreOptions {
  /** IDBFactory to use (default globalThis.indexedDB; tests pass fake-indexeddb's). */
  factory?: IdbFactoryLike;
  /** ADR-827: generated-map cache limits (default DEFAULT_MAP_CACHE_LIMITS). */
  mapCacheLimits?: Partial<MapCacheLimits>;
  /** ADR-827: where a map-cache failure is reported (the cache then disables itself; the world keeps working). */
  onMapCacheError?: (msg: string) => void;
}

/** ADR-827: MapCacheDisk over three object stores of the world's own database (one world = one database = one cache). */
class IdbMapCacheDisk implements MapCacheDisk {
  constructor(private readonly db: IdbDatabase, private readonly isClosed: () => boolean) {}
  async load(): Promise<MapCacheLoaded> {
    const tx = this.db.transaction(["mc_meta", "mc_regions"], "readonly"); const meta = tx.objectStore("mc_meta");
    const [head, index, spawn, auxRows, regions] = await Promise.all([
      req(meta.get("head")) as Promise<({ key: string } & MapCacheHead) | undefined>, req(meta.get("idx")) as Promise<({ key: string } & MapCacheIndex) | undefined>,
      req(meta.get("spawn")) as Promise<{ key: string; points: SpawnPoint[] } | undefined>, req(meta.get("aux")) as Promise<{ key: string; tables: Record<string, { sig: string; value: unknown }> } | undefined>,
      req(tx.objectStore("mc_regions").getAll()) as Promise<{ key: string; plan: never; tag: string }[]>,
    ]);
    return { head: head ? { format: head.format, sig: head.sig } : undefined, index: index ? { clock: index.clock, chunks: index.chunks, regions: index.regions } : undefined,
      spawn: spawn?.points, aux: auxRows?.tables ?? {}, regions: regions.map((r) => ({ key: r.key, plan: r.plan, tag: r.tag })) };
  }
  async readChunk(key: string): Promise<Uint8Array | undefined> {
    if (this.isClosed()) return undefined;
    const r = await req(this.db.transaction("mc_chunks", "readonly").objectStore("mc_chunks").get(key)) as { bytes: Uint8Array } | undefined;
    return r ? bytesOf(r.bytes) : undefined;
  }
  commit(c: MapCacheCommit): Promise<void> {
    if (this.isClosed()) return Promise.reject(new Error("store closed"));
    return new Promise<void>((res, rej) => {
      const tx = this.db.transaction(["mc_meta", "mc_chunks", "mc_regions"], "readwrite");
      tx.oncomplete = () => res(); tx.onabort = () => rej(tx.error ?? new Error("map cache transaction aborted"));
      try {
        const meta = tx.objectStore("mc_meta"), chunks = tx.objectStore("mc_chunks"), regions = tx.objectStore("mc_regions");
        if (c.clear.chunks) chunks.clear(); if (c.clear.regions) regions.clear(); if (c.clear.spawn) { meta.delete("spawn"); meta.delete("aux"); }
        for (const k of c.deleteChunks) chunks.delete(k); for (const k of c.deleteRegions) regions.delete(k);
        for (const p of c.putChunks) chunks.put({ key: p.key, bytes: p.bytes });
        for (const r of c.putRegions) regions.put({ key: r.key, plan: r.plan, tag: r.tag });
        if (c.spawn) meta.put({ key: "spawn", points: c.spawn });
        if (c.aux) meta.put({ key: "aux", tables: c.aux });
        meta.put({ key: "head", format: c.head.format, sig: c.head.sig }); meta.put({ key: "idx", clock: c.index.clock, chunks: c.index.chunks, regions: c.index.regions });
      } catch (e) { try { tx.abort(); } catch { /* already finished */ } rej(e); }
    });
  }
}

/** ADR-918: main-thread time spent issuing one slice of a save transaction. */
export const IDB_COMMIT_SLICE_MS = 4;

interface Pending { parts: SaveBatch[]; committed: boolean; done: Promise<void>; resolve: () => void; reject: (e: Error) => void }

const req = <T>(r: IdbRequest<T>): Promise<T> => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error ?? new Error("IndexedDB request failed")); });
const bytesOf = (b: unknown): Uint8Array => b instanceof Uint8Array ? b : new Uint8Array(b as ArrayBuffer);

/**
 * IndexedDB backend for a browser-hosted listen server. Same tables as SQLite: object stores `chunks` (key),
 * `players` (token), `blobs` (key) and `meta` (single record "world").
 *
 * - Chunk reads are async (`readChunkAsync`), so WorldPersistence hands ChunkManager core's AsyncChunkProvider
 *   (deduped reads, late results discarded undecoded). `readChunk` answers synchronously from the pending overlay
 *   and the `prefetchChunks` cache only.
 * - Meta, players and blobs are small and loaded at `open()`, so their reads stay synchronous.
 * - Each batch (write() or openBatch()...commit()) is ONE readwrite transaction over all stores: all or nothing.
 *   Commits are serialized in submission order. Rows are readable from the overlay as soon as they are queued.
 */
export class IndexedDbWorldStore implements WorldStore {
  readonly kind = "indexeddb";
  private cache = new Map<ChunkKey, StoredChunk>();
  private overlay = new Map<ChunkKey, StoredChunk | null>(); // null = pending delete
  private players = new Map<string, StoredPlayer>();
  private overlayPlayers = new Map<string, StoredPlayer | null>(); // null = pending delete
  private blobs = new Map<string, StoredBlob>();
  private overlayBlobs = new Map<string, StoredBlob>();
  private records = new RecordTable();
  private meta: WorldMeta | undefined;
  private overlayMeta: WorldMeta | undefined;
  private chunkKeys = new Set<ChunkKey>();
  private pending = new Set<Pending>();
  private tail: Promise<void> = Promise.resolve();
  private s: StoreStats = emptyStats();
  private closed = false;

  /** ADR-827: this world's generated-map cache (bind it to the generator's signature, then use it through WorldPersistence). */
  readonly mapCache: MapCache;

  private constructor(readonly dbName: string, private readonly db: IdbDatabase, opts: IndexedDbStoreOptions = {}) {
    this.mapCache = new MapCache(new IdbMapCacheDisk(db, () => this.closed), opts.mapCacheLimits, opts.onMapCacheError);
  }

  static async open(dbName: string, opts: IndexedDbStoreOptions = {}): Promise<IndexedDbWorldStore> {
    const f = opts.factory ?? (globalThis as { indexedDB?: IdbFactoryLike }).indexedDB;
    if (!f) throw new Error("IndexedDB not available");
    const open = f.open(dbName, IDB_SCHEMA_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("chunks")) db.createObjectStore("chunks", { keyPath: "key" });
      if (!db.objectStoreNames.contains("players")) db.createObjectStore("players", { keyPath: "token" });
      if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs", { keyPath: "key" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      // v2: generic records, keyed [ns, id] (loaded at open like players/blobs).
      if (!db.objectStoreNames.contains("records")) db.createObjectStore("records", { keyPath: ["ns", "id"] });
      // v3 (ADR-827): generated-map cache. Separate stores, so a save's own rows are never touched by cache maintenance.
      for (const n of MAP_CACHE_STORES) if (!db.objectStoreNames.contains(n)) db.createObjectStore(n, { keyPath: "key" });
    };
    const db = await req(open);
    const st = new IndexedDbWorldStore(dbName, db, opts);
    const tx = db.transaction([...STORES], "readonly");
    const [players, blobs, meta, keys, records] = await Promise.all([
      req(tx.objectStore("players").getAll()) as Promise<StoredPlayer[]>,
      req(tx.objectStore("blobs").getAll()) as Promise<StoredBlob[]>,
      req(tx.objectStore("meta").get("world")) as Promise<WorldMeta | undefined>,
      req(tx.objectStore("chunks").getAllKeys()) as Promise<unknown[]>,
      req(tx.objectStore("records").getAll()) as Promise<StoredRecord[]>,
    ]);
    for (const r of records) st.records.rows.set(recordKey(r.ns, r.id), { ...r, bytes: bytesOf(r.bytes) });
    for (const p of players) st.players.set(p.token, { ...p, bytes: bytesOf(p.bytes) });
    for (const b of blobs) st.blobs.set(b.key, { ...b, bytes: bytesOf(b.bytes) });
    st.meta = meta; for (const k of keys) st.chunkKeys.add(String(k) as ChunkKey);
    return st;
  }

  /** Account tokens with a stored character (pending deletes excluded): "Delete progress" picker (ADR-099). */
  playerTokens(): string[] { const out = new Set(this.players.keys()); for (const [t, p] of this.overlayPlayers) { if (p) out.add(t); else out.delete(t); } return [...out]; }
  readMeta(): WorldMeta | undefined { const m = this.overlayMeta ?? this.meta; return m ? { ...m } : undefined; }
  readChunk(key: ChunkKey): StoredChunk | undefined {
    const o = this.overlay.get(key); if (o !== undefined) return o ?? undefined;
    return this.cache.get(key);
  }
  async readChunkAsync(key: ChunkKey): Promise<StoredChunk | undefined> {
    const o = this.overlay.get(key); if (o !== undefined) return o ?? undefined;
    const c = this.cache.get(key); if (c) return c;
    if (!this.chunkKeys.has(key) || this.closed) return undefined;
    const r = await req(this.db.transaction("chunks", "readonly").objectStore("chunks").get(key)) as StoredChunk | undefined;
    // A write queued while the read was in flight wins.
    const o2 = this.overlay.get(key); if (o2 !== undefined) return o2 ?? undefined;
    return r ? { ...r, bytes: bytesOf(r.bytes) } : undefined;
  }
  hasChunk(key: ChunkKey): boolean { const o = this.overlay.get(key); return o !== undefined ? o !== null : this.chunkKeys.has(key); }
  readPlayer(token: string): StoredPlayer | undefined { const o = this.overlayPlayers.get(token); return o === null ? undefined : o ?? this.players.get(token); }
  readBlob(key: string): StoredBlob | undefined { return this.overlayBlobs.get(key) ?? this.blobs.get(key); }
  readRecord(ns: string, id: string): StoredRecord | undefined { return this.records.get(ns, id); }
  listRecords(ns: string, q?: RecordQuery): StoredRecord[] { return this.records.list(ns, q); }
  /** Loads rows into the sync cache (e.g. the ring just outside the load radius). */
  async prefetchChunks(keys: readonly ChunkKey[]): Promise<void> {
    await Promise.all(keys.map(async (k) => { if (this.cache.has(k)) return; const r = await this.readChunkAsync(k); if (r && !this.overlay.has(k)) this.cache.set(k, r); }));
  }
  /** Drops prefetched rows (they are re-read on demand). */
  evictCache(keys?: readonly ChunkKey[]): void { if (!keys) this.cache.clear(); else for (const k of keys) this.cache.delete(k); }
  count(t: "chunks" | "players" | "records"): number {
    if (t === "records") return this.records.count();
    if (t === "players") { const s = new Set(this.players.keys()); for (const [k, v] of this.overlayPlayers) { if (v) s.add(k); else s.delete(k); } return s.size; }
    const s = new Set(this.chunkKeys); for (const [k, v] of this.overlay) { if (v) s.add(k); else s.delete(k); } return s.size;
  }

  openBatch(): BatchHandle {
    if (this.closed) throw new Error("store closed");
    const rec = { parts: [], committed: false } as unknown as Pending;
    rec.done = new Promise<void>((res, rej) => { rec.resolve = res; rec.reject = rej; }); rec.done.catch(() => undefined);
    this.pending.add(rec);
    return {
      append: (part) => {
        if (rec.committed) throw new Error("batch already committed");
        rec.parts.push(part);
        for (const c of part.chunks ?? []) this.overlay.set(c.key, c);
        for (const k of part.deleteChunks ?? []) this.overlay.set(k, null);
        for (const t of part.deletePlayers ?? []) this.overlayPlayers.set(t, null);
        for (const p of part.players ?? []) this.overlayPlayers.set(p.token, p);
        for (const b of part.blobs ?? []) this.overlayBlobs.set(b.key, b);
        this.records.stage(part);
        if (part.meta) this.overlayMeta = { ...part.meta };
      },
      commit: () => { if (!rec.committed) { rec.committed = true; this.tail = this.tail.then(() => this.commit(rec)); } return rec.done; },
    };
  }
  write(batch: SaveBatch): Promise<void> { if (this.closed) return Promise.reject(new Error("store closed")); const b = this.openBatch(); b.append(batch); return b.commit(); }

  private commit(rec: Pending): Promise<void> {
    const t0 = performance.now();
    return new Promise<void>((resolve) => {
      let bytes = 0, chunks = 0, players = 0;
      // ADR-920: scope the readwrite transaction strictly to object stores touched by rec.parts
      // so player/blob/meta writes never lock the chunks store against concurrent chunk reads.
      const needStores: string[] = [];
      let needC = false, needP = false, needB = false, needM = false, needR = false;
      for (const part of rec.parts) {
        if (part.chunks?.length || part.deleteChunks?.length) needC = true;
        if (part.players?.length || part.deletePlayers?.length) needP = true;
        if (part.blobs?.length) needB = true;
        if (part.meta) needM = true;
        if (part.records?.length || part.deleteRecords?.length) needR = true;
      }
      if (needC) needStores.push("chunks");
      if (needP) needStores.push("players");
      if (needB) needStores.push("blobs");
      if (needM) needStores.push("meta");
      if (needR) needStores.push("records");
      if (!needStores.length) { this.settle(rec, undefined, { bytes: 0, chunks: 0, players: 0, ms: performance.now() - t0 }); resolve(); return; }
      let tx: IdbTransaction;
      try { tx = this.db.transaction(needStores, "readwrite"); } catch (e) { this.settle(rec, e instanceof Error ? e : new Error(String(e))); resolve(); return; }
      const cs = needC ? tx.objectStore("chunks") : undefined!, ps = needP ? tx.objectStore("players") : undefined!, bs = needB ? tx.objectStore("blobs") : undefined!, ms = needM ? tx.objectStore("meta") : undefined!, rs = needR ? tx.objectStore("records") : undefined!;
      // ADR-918: queue large saves in short slices inside ONE transaction, preserving atomicity.
      // An IndexedDB request's success callback is still active, so more requests may be issued there.
      const requests = (function* (): Generator<IdbRequest | undefined> {
        for (const part of rec.parts) {
          for (const k of part.deleteChunks ?? []) yield cs.delete(k);
          for (const c of part.chunks ?? []) { yield cs.put({ key: c.key, format: c.format, bytes: c.bytes, tick: c.tick }); bytes += c.bytes.length; chunks++; }
          for (const t of part.deletePlayers ?? []) yield ps.delete(t);
          for (const p of part.players ?? []) { yield ps.put({ token: p.token, name: p.name, format: p.format, bytes: p.bytes, tick: p.tick }); bytes += p.bytes.length; players++; }
          for (const b of part.blobs ?? []) { yield bs.put({ key: b.key, format: b.format, bytes: b.bytes, tick: b.tick }); bytes += b.bytes.length; }
          for (const d of part.deleteRecords ?? []) yield rs.delete([d.ns, d.id]);
          for (const r of part.records ?? []) { yield rs.put({ ns: r.ns, id: r.id, format: r.format, bytes: r.bytes, tick: r.tick, ownerKind: r.ownerKind, ownerId: r.ownerId, chunk: r.chunk }); bytes += r.bytes.length; }
          if (part.meta) yield ms.put({ ...part.meta }, "world");
        }
      })();
      const abort = (e: unknown): void => {
        if (this.settled.has(rec)) return;
        try { tx.abort(); } catch { /* already finished */ }
        this.settle(rec, e instanceof Error ? e : new Error(String(e))); resolve();
      };
      const issue = (): void => {
        if (this.settled.has(rec)) return;
        try {
          const start = performance.now();
          let n = 0;
          for (;;) {
            const next = requests.next();
            if (next.done) return;
            n++;
            const r = next.value;
            if (n % 4 === 0 && r && performance.now() - start >= IDB_COMMIT_SLICE_MS) {
              r.onsuccess = () => { r.onsuccess = null; issue(); };
              return;
            }
          }
        } catch (e) { abort(e); }
      };
      issue();
      if (this.settled.has(rec)) return;
      tx.oncomplete = () => { this.settle(rec, undefined, { bytes, chunks, players, ms: performance.now() - t0 }); resolve(); };
      const fail = (): void => { this.settle(rec, new Error(`IndexedDB write failed: ${String(tx.error ?? "aborted")}`)); resolve(); };
      tx.onabort = fail; tx.onerror = (ev) => { ev.preventDefault?.(); };
    });
  }
  private settled = new WeakSet<Pending>();
  private settle(rec: Pending, err: Error | undefined, m?: { bytes: number; chunks: number; players: number; ms: number }): void {
    if (this.settled.has(rec)) return; this.settled.add(rec); this.pending.delete(rec);
    for (const part of rec.parts) {
      for (const c of part.chunks ?? []) { if (!err) { this.chunkKeys.add(c.key); if (this.cache.has(c.key)) this.cache.set(c.key, c); } if (this.overlay.get(c.key) === c) this.overlay.delete(c.key); }
      for (const k of part.deleteChunks ?? []) { if (!err) { this.chunkKeys.delete(k); this.cache.delete(k); } if (this.overlay.get(k) === null && !this.laterTouches(k)) this.overlay.delete(k); }
      for (const t of part.deletePlayers ?? []) { if (!err) this.players.delete(t); if (this.overlayPlayers.get(t) === null) this.overlayPlayers.delete(t); }
      for (const p of part.players ?? []) { if (!err) this.players.set(p.token, p); if (this.overlayPlayers.get(p.token) === p) this.overlayPlayers.delete(p.token); }
      for (const b of part.blobs ?? []) { if (!err) this.blobs.set(b.key, b); if (this.overlayBlobs.get(b.key) === b) this.overlayBlobs.delete(b.key); }
      this.records.settle(part, !err);
      if (part.meta && !err) this.meta = { ...part.meta };
    }
    if (!this.pending.size) this.overlayMeta = undefined;
    if (err) { rec.reject(err); return; }
    this.s.committedBatches++; this.s.committedChunks += m!.chunks; this.s.committedPlayers += m!.players; this.s.bytesWritten += m!.bytes; this.s.lastCommitMs = m!.ms;
    rec.resolve();
  }
  private laterTouches(k: ChunkKey): boolean { for (const p of this.pending) for (const part of p.parts) if (part.deleteChunks?.includes(k)) return true; return false; }

  /** Waits for every batch committed so far (open, uncommitted batches are not waited for). */
  async flush(): Promise<void> { await this.tail; }
  async close(): Promise<void> {
    if (this.closed) return;
    for (const p of [...this.pending]) if (!p.committed) { p.committed = true; this.tail = this.tail.then(() => this.commit(p)); }
    await this.mapCache.commit(true); // LRU touches + queued generated chunks (never rejects)
    await this.flush(); this.closed = true; this.db.close();
  }
  stats(): StoreStats { return { ...this.s, pendingBatches: this.pending.size, pendingChunks: this.overlay.size }; }

  /** Deletes a saved world (e.g. "new world" in a browser host). */
  static delete(dbName: string, opts: IndexedDbStoreOptions = {}): Promise<void> {
    const f = opts.factory ?? (globalThis as { indexedDB?: IdbFactoryLike }).indexedDB; if (!f) return Promise.reject(new Error("IndexedDB not available"));
    return req(f.deleteDatabase(dbName)).then(() => undefined);
  }
}
