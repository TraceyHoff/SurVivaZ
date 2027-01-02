/**
 * ADR-307: shared fetch for art and audio. Dedupes in-flight requests, serves a versioned Cache Storage
 * bucket (so a new deploy does not show stale sprites), and limits how many transfers run at once.
 */
import { isWarmupCandidate } from "./warmup.js";
import { gunzipText, isGzip } from "./gzip-json.js";
import { isShardIndex } from "@engine/assets";

export const ASSET_CACHE_PREFIX = "survivaz-art-";
export const ASSET_FETCH_CONCURRENCY = 8;

let version = "dev";
let limit = ASSET_FETCH_CONCURRENCY;
let active = 0;
const waiters: Array<() => void> = [];
const inflight = new Map<string, Promise<Response>>();

export function assetCacheName(ver = version): string { return ASSET_CACHE_PREFIX + ver; }
/**
 * ADR-600: the URL a network fetch actually asks for. Art files are not content-hashed (`art/pack/.../building_t1.png`), and the
 * HTTP-cache reads below are `force-cache` (any cached entry, however old). After a deploy, a phone whose HTTP cache still held an
 * older atlas PNG next to a freshly fetched manifest drew the new frame table over old art. Stamping the build hash on the network
 * URL gives every deploy its own HTTP-cache key (GitHub Pages ignores the query), so the manifest and the atlas pages of one
 * session always come from the same build. The Cache Storage key stays the bare URL (its bucket is already per build); "dev" and
 * blob:/data: URLs are left alone.
 */
export function versionedAssetUrl(url: string, ver: string = version): string {
  if (/^(blob|data):/i.test(url) || /[?&][vh]=/.test(url)) return url;
  const h = contentHashOf(url);
  if (h) return `${url}${url.includes("?") ? "&" : "?"}h=${h}`;
  if (!ver || ver === "dev") return url;
  return `${url}${url.includes("?") ? "&" : "?"}v=${encodeURIComponent(ver)}`;
}

/**
 * ADR-661: content-hashed art URLs. ADR-600 stamped the BUILD hash on every art URL and the Cache Storage bucket
 * was per build (dropped on every deploy), so each deploy — several a day — sent every player back to a fully
 * cold art cache: the phone's boot fetched 261 files from the network (cache 145) on a build whose art had not
 * changed at all. The build now writes `art/hashes.json` (path under art/ -> content hash of the shipped bytes);
 * a file listed there is fetched as `<url>?h=<hash>` and kept in one persistent, content-addressed Cache Storage
 * bucket (ASSET_CONTENT_CACHE). The key changes exactly when the bytes do, so ADR-600's guarantee holds (a
 * manifest and its atlas pages always come from one build) and an unchanged file is never fetched twice.
 * Files not listed (dev server, blob:/data:) keep the ADR-600 build-versioned path.
 */
export const ASSET_CONTENT_CACHE = "survivaz-artc-v1";
let contentHashes: Map<string, string> | null = null;
let contentHashesLoad: Promise<void> | null = null;
let contentDims = new Map<string, [number, number]>();
/** ADR-918: wait for the already-started content table; never starts a request of its own. */
export async function assetMetadataReady(): Promise<void> { if (contentHashesLoad) await contentHashesLoad; }
/** ADR-918: dimensions of a shipped, content-hashed PNG (undefined on dev / older builds). */
export function contentImageDims(url: string): { width: number; height: number } | null {
  if (!contentHashOf(url)) return null;
  const r = artRelPath(url); const d = r ? contentDims.get(r) : undefined;
  return d ? { width: d[0], height: d[1] } : null;
}
/**
 * ADR-810: EVERY art fetch (doFetch / gzText below) awaits this one gate, so the gate must
 * always settle. The hashes fetch itself is a plain `fetch` with no deadline: a stalled
 * connection or an Edge cache quirk that leaves it pending forever would otherwise brick the
 * whole boot behind it — every manifest, atlas and audio fetch waiting on a 300 KB table
 * that never arrives, the loading screen up forever, a browser refresh (a fresh fetch) the
 * only cure. That is the exact shape of the user's Xbox report (long variable loading-screen
 * pauses, often cured by a refresh). The gate now races the fetch against a deadline; on
 * timeout it settles as "no table" — the ADR-600 build-stamped URL path, identical to the
 * missing-table behaviour — and a late response is dropped, so one boot never mixes the two
 * addressing schemes part-way through.
 */
export const ASSET_HASH_GATE_TIMEOUT_MS = 4000;
export type AssetHashGateState = "pending" | "loaded" | "unavailable" | "timed-out";
let hashGateState: AssetHashGateState = "pending";
let hashGateMs = 0;
/** ADR-810: how the content-hash gate settled this boot, and how long it took (?diag=1). */
export function assetHashGate(): { state: AssetHashGateState; ms: number } { return { state: hashGateState, ms: hashGateMs }; }
/** The path of an art URL below `/art/` (query/fragment stripped), or null when it is not an art URL. */
export function artRelPath(url: string): string | null {
  const i = url.indexOf("/art/"); if (i < 0) return null;
  const r = url.slice(i + 5); const q = r.search(/[?#]/);
  return q >= 0 ? r.slice(0, q) : r;
}
/** ADR-661: content hash of an art URL from the build's hashes.json (undefined: not listed / not loaded). */
export function contentHashOf(url: string): string | undefined {
  if (!contentHashes) return undefined; const r = artRelPath(url); return r ? contentHashes.get(r) : undefined;
}
/** ADR-661: install the hash table directly (tests, and the loader below). null clears it. */
export function setAssetContentHashes(table: Record<string, string> | null, dims?: Record<string, [number, number]>): void {
  contentHashes = table ? new Map(Object.entries(table)) : null;
  contentDims = new Map();
  if (table && dims && typeof dims === "object") for (const [k, d] of Object.entries(dims)) {
    if (Array.isArray(d) && Number.isInteger(d[0]) && Number.isInteger(d[1]) && d[0] > 0 && d[1] > 0) contentDims.set(k, [d[0], d[1]]);
  }
}
/**
 * ADR-661: load `<artBase>hashes.json` once (idempotent; every caller shares the one load). The table itself is
 * build-versioned (?v=<build>), so a deploy's table is never served stale. Missing (dev server) or unreadable:
 * no table, the ADR-600 path stays in force. Art fetches started meanwhile wait for it (doFetch / gzText).
 */
export function loadAssetContentHashes(artBase: string, opts?: { timeoutMs?: number }): Promise<void> {
  if (contentHashesLoad) return contentHashesLoad;
  if (typeof fetch === "undefined") { hashGateState = "unavailable"; return (contentHashesLoad = Promise.resolve()); }
  const url = `${artBase}hashes.json`;
  const timeoutMs = Math.max(0, opts?.timeoutMs ?? ASSET_HASH_GATE_TIMEOUT_MS);
  const t0 = nowMs();
  contentHashesLoad = new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (state: AssetHashGateState, table?: Record<string, string>, dims?: Record<string, [number, number]>): void => {
      if (settled) return; // ADR-810: a late fetch after the deadline is dropped (see gate note)
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      hashGateState = state;
      hashGateMs = Math.round(nowMs() - t0);
      if (table) setAssetContentHashes(table, dims);
      resolve();
    };
    timer = setTimeout(() => settle("timed-out"), timeoutMs);
    void (async () => {
      try {
        const v = version && version !== "dev" ? `?v=${encodeURIComponent(version)}` : "";
        const r = await fetch(url + v, { cache: v ? "force-cache" : "no-store" });
        if (!r.ok) { settle("unavailable"); return; }
        const t = await r.json() as { files?: Record<string, string>; dims?: Record<string, [number, number]> };
        if (t && typeof t === "object" && t.files && typeof t.files === "object") settle("loaded", t.files, t.dims);
        else settle("unavailable");
      } catch { settle("unavailable"); /* no table: build-versioned URLs */ }
    })();
  });
  return contentHashesLoad;
}
/** ADR-661: max stale content-cache entries one boot deletes (bounded, idle, never blocks a fetch). */
export const ASSET_CONTENT_PRUNE_MAX = 400;
/** ADR-661: delete content-cache entries whose hash is no longer the shipped one (art that changed). */
export async function pruneAssetContentCache(max = ASSET_CONTENT_PRUNE_MAX): Promise<number> {
  if (typeof caches === "undefined" || !contentHashes) return 0;
  let n = 0;
  try {
    const c = await openBucket(ASSET_CONTENT_CACHE); if (!c) return 0; // ADR-899: memoized open
    for (const req of await c.keys()) {
      if (n >= max) break;
      const h = /[?&]h=([^&]+)/.exec(req.url)?.[1]; const cur = contentHashOf(req.url);
      if (!h || cur !== h) { await c.delete(req); n++; }
    }
  } catch { /* private mode */ }
  return n;
}
export function setAssetCacheVersion(v: string): Promise<void> { version = v || "dev"; return dropOldAssetCaches(); }
export function setAssetFetchConcurrency(n: number): void { limit = Math.max(1, n | 0); }
export function resetAssetFetchForTests(): void {
  version = "dev"; limit = ASSET_FETCH_CONCURRENCY; active = 0; waiters.length = 0; inflight.clear(); inflightText.clear(); contentHashes = null; contentHashesLoad = null; contentDims = new Map();
  hashGateState = "pending"; hashGateMs = 0;
  assetSlotStats.waitMs = 0; assetSlotStats.waits = 0; assetSlotStats.inFlight = 0; assetSlotStats.peak = 0;
  assetSourceStats.cacheHits = 0; assetSourceStats.networkFetches = 0;
  decodeLimit = ASSET_DECODE_CONCURRENCY; decodeActive = 0; decodeWaiters.length = 0;
  cacheActive = 0; cacheWaiters.length = 0; // ADR-904
  inflightBlobs.clear();
  decodeSlotStats.inFlight = 0; decodeSlotStats.peak = 0;
  cacheStoreMemo.clear(); // ADR-899
  clearRetainedBlobs(); retainedBlobStats.hits = 0; retainedBlobStats.bytes = 0; // ADR-905
}

/**
 * ADR-557: slot-pool instrumentation (diag only — no behaviour change). `waitMs` is the summed time
 * jobs spent queued for a slot before their work started (slot-WAIT, vs the fetch/decode slot-WORK
 * ADR-548 already splits inside defaultImageLoader); `waits` counts jobs that queued at all;
 * `inFlight` mirrors the live slot occupancy and `peak` is its high-water mark since the last
 * resetAssetSlotPeak(). AtlasManager.rebuild snapshots deltas of these around its load phase.
 */
export const assetSlotStats = { waitMs: 0, waits: 0, inFlight: 0, peak: 0 };
/** ADR-557: restart the peak window (peak := current occupancy); rebuild calls this at load start. */
export function resetAssetSlotPeak(): void { assetSlotStats.peak = assetSlotStats.inFlight; }
/**
 * ADR-557: per-fetch source (diag only). doFetch is the one place that knows whether a response
 * came from this deploy's Cache Storage or had to be fetched; blob:/data: URLs bypass doFetch and
 * count as networkFetches (they are served by fetch(), never by Cache Storage).
 */
export const assetSourceStats = { cacheHits: 0, networkFetches: 0 };
const nowMs = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

async function dropOldAssetCaches(): Promise<void> {
  if (typeof caches === "undefined") return;
  const keep = assetCacheName();
  try { for (const k of await caches.keys()) if (k.startsWith(ASSET_CACHE_PREFIX) && k !== keep) { cacheStoreMemo.delete(k); await caches.delete(k); } } catch { /* private mode */ } // ADR-899: evict deleted buckets' handles
}

export async function withAssetSlot<T>(job: () => Promise<T>): Promise<T> {
  const waitT0 = nowMs();
  if (active >= limit) { assetSlotStats.waits++; await new Promise<void>((r) => waiters.push(r)); }
  assetSlotStats.waitMs += nowMs() - waitT0;
  active++; assetSlotStats.inFlight = active; if (active > assetSlotStats.peak) assetSlotStats.peak = active;
  try { return await job(); } finally { active--; assetSlotStats.inFlight = active; waiters.shift()?.(); }
}

/**
 * ADR-559: the decode pool — a SEPARATE semaphore from the fetch slots above. Since ADR-559 the
 * asset slot covers fetch + blob() only; createImageBitmap decode runs under this cap instead, so
 * decode CPU no longer occupies the 8 fetch lanes (the phone's registry.fetch wall was
 * (summed fetch + summed decode) / 8 ≈ 14.7 s). The cap bounds how many decoded bitmaps can be
 * in production at once: the largest atlas page is 2048x2048 RGBA = 16 MB, so 16 in flight is a
 * 256 MB transient RAM worst case (typical pages are far smaller), alive only while the loading
 * screen is up and freed at the rebuild swap — the 256 MB GPU/VRAM budget is untouched.
 * 16 = 2x the fetch lanes: ADR-557 measured the 8-slot fetch pool saturated (peak 8, summed
 * slot-wait >> 0), so the decode cap must never re-throttle the fetches it just freed; at 2x,
 * a fetch lane finishing always finds decode headroom for its blob while earlier decodes run.
 * Shared by every image decode path (defaultImageLoader page-ins + ADR-558's decodeImageBlob,
 * scaled and full alike), so total concurrent decodes are bounded no matter the path.
 */
export const ASSET_DECODE_CONCURRENCY = 16;
let decodeLimit = ASSET_DECODE_CONCURRENCY;
let decodeActive = 0;
const decodeWaiters: Array<() => void> = [];
/** ADR-559: decode-pool instrumentation, same pattern as assetSlotStats (diag only). */
export const decodeSlotStats = { inFlight: 0, peak: 0 };
/** ADR-559: restart the decode peak window (peak := current occupancy); rebuild calls this at load start. */
export function resetDecodeSlotPeak(): void { decodeSlotStats.peak = decodeSlotStats.inFlight; }
export function setAssetDecodeConcurrency(n: number): void { decodeLimit = Math.max(1, n | 0); }

export async function withDecodeSlot<T>(job: () => Promise<T>): Promise<T> {
  if (decodeActive >= decodeLimit) { await new Promise<void>((r) => decodeWaiters.push(r)); }
  decodeActive++; decodeSlotStats.inFlight = decodeActive; if (decodeActive > decodeSlotStats.peak) decodeSlotStats.peak = decodeActive;
  try { return await job(); } finally { decodeActive--; decodeSlotStats.inFlight = decodeActive; decodeWaiters.shift()?.(); }
}

/**
 * ADR-899: memoized `caches.open` per bucket — cacheStore ran on every fetch (one Cache
 * Storage round trip per asset). A failed open resolves null and is evicted so a later
 * fetch retries; dropOldAssetCaches evicts the buckets it deletes.
 */
const cacheStoreMemo = new Map<string, Promise<Cache | null>>();
function openBucket(name: string): Promise<Cache | null> {
  if (typeof caches === "undefined") return Promise.resolve(null);
  let p = cacheStoreMemo.get(name);
  if (!p) {
    p = caches.open(name).catch(() => null);
    cacheStoreMemo.set(name, p);
    void p.then((c) => { if (!c && cacheStoreMemo.get(name) === p) cacheStoreMemo.delete(name); });
  }
  return p;
}
async function cacheStore(url?: string): Promise<Cache | null> {
  // ADR-661: a content-hashed URL lives in the persistent content bucket; everything else in this deploy's bucket
  return openBucket(url !== undefined && contentHashOf(url) ? ASSET_CONTENT_CACHE : assetCacheName());
}
/** ADR-661: Cache Storage key of an art URL — its content-hashed URL when listed, else the bare URL (ADR-600). */
const cacheKeyOf = (url: string): string => (contentHashOf(url) ? versionedAssetUrl(url) : url);

/** ADR-405: evict one entry from this deploy's asset cache (a poisoned manifest entry must not survive). */
/** ADR-918: bounded background writes let image decoding start before Cache Storage finishes writing. */
export const ASSET_CACHE_WRITE_BACKLOG = 12;
const pendingCacheWrites = new Map<Cache, Map<string, { blob: Promise<Blob>; write: Promise<void> }>>();
let pendingCacheWriteCount = 0;
function pendingWrite(cache: Cache, key: string): { blob: Promise<Blob>; write: Promise<void> } | undefined {
  return pendingCacheWrites.get(cache)?.get(key);
}
async function matchImageCache(cache: Cache, key: string): Promise<Response | undefined> {
  const p = pendingWrite(cache, key);
  if (p) return new Response(await p.blob);
  return cache.match(key);
}

export async function dropAssetCacheEntry(url: string): Promise<void> {
  if (contentHashesLoad) await contentHashesLoad;
  const cache = await cacheStore(url);
  if (cache) await pendingWrite(cache, cacheKeyOf(url))?.write;
  try { await cache?.delete(cacheKeyOf(url)); } catch { /* private mode */ }
  // ADR-661: a manifest's decoded-text entry (gzText) is keyed by its hashed .gz URL in the content bucket
  if (contentHashOf(url + ".gz")) { const c = await cacheStore(url + ".gz"); try { await c?.delete(`${versionedAssetUrl(url + ".gz")}&gztext=1`); } catch { /* private mode */ } }
}

async function doFetch(url: string, init?: RequestInit, checkedCache = false): Promise<Response> {
  if (contentHashesLoad) await contentHashesLoad; // ADR-661: the URL / cache key depend on the table
  const cache = await cacheStore(url); const key = cacheKeyOf(url);
  try { const hit = cache && (!checkedCache || pendingWrite(cache, key)) ? await matchImageCache(cache, key) : undefined; if (hit) { assetSourceStats.cacheHits++; return hit; } } catch { /* ignore */ }
  let res: Response;
  const netUrl = versionedAssetUrl(url);
  try { res = await fetch(netUrl, { cache: "force-cache", ...init }); if (!res.ok) throw new Error(String(res.status)); }
  catch { res = await fetch(netUrl, init); }
  assetSourceStats.networkFetches++;
  if (res.ok && cache) {
    if (checkedCache && contentHashOf(url) && /\.png(?:[?#]|$)/i.test(url) && pendingCacheWriteCount < ASSET_CACHE_WRITE_BACKLOG) {
      const c = cache;
      let m = pendingCacheWrites.get(c);
      if (!m) { m = new Map(); pendingCacheWrites.set(c, m); }
      const entries = m;
      const blob = res.clone().blob();
      void blob.catch(() => undefined);
      const entry = { blob, write: Promise.resolve() };
      entries.set(key, entry);
      entries.set(key, entry);
      pendingCacheWriteCount++;
      entry.write = blob.then((b) => c.put(key, new Response(b, { status: res.status, headers: res.headers }))).catch(() => undefined).finally(() => {
        pendingCacheWriteCount--;
        if (entries.get(key) === entry) entries.delete(key);
        if (!entries.size) pendingCacheWrites.delete(c);
      });
    } else {
      try { await pendingWrite(cache, key)?.write; await cache.put(key, res.clone()); } catch { /* quota / private mode */ }
    }
  }
  return res;
}

/** Fetch `url`, preferring a same-deploy Cache Storage hit, then the HTTP cache, then the network. */
export async function assetFetch(url: string, init?: RequestInit): Promise<Response> {
  return assetFetchInner(url, init, false);
}
async function assetFetchInner(url: string, init: RequestInit | undefined, checkedCache: boolean): Promise<Response> {
  if (/^(blob|data):/i.test(url)) { assetSourceStats.networkFetches++; return fetch(url, init); }
  let p = inflight.get(url);
  if (!p) {
    p = doFetch(url, init, checkedCache);
    inflight.set(url, p);
    // `.then(cleanup, cleanup)`, not `.finally(cleanup)`: a finally-derived promise re-rejects when `p`
    // rejects, which would surface as an unhandled rejection (ADR-405: gzText now throws on real failures).
    void p.then(() => { if (inflight.get(url) === p) inflight.delete(url); }, () => { if (inflight.get(url) === p) inflight.delete(url); });
  }
  return (await p).clone();
}

/**
 * ADR-904: Cache Storage hits do not need a network fetch slot. The settle rebuild re-reads
 * ~400 resident atlas blobs, 342 of them cache hits on the phone, and every hit queued through
 * the 8 network lanes (match + blob() inside withAssetSlot) — the fetch phase was 25.3 s of a
 * 38.0 s settle. Hits now run on a wider cache lane (local IPC + disk, no transfer to bound);
 * a miss falls through to the slot path unchanged (doFetch re-matches, then network + put).
 * Counters keep their meaning: a hit counts once here, a miss counts once in doFetch.
 */
export const ASSET_CACHE_CONCURRENCY = 32;
let cacheActive = 0;
const cacheWaiters: Array<() => void> = [];
async function withCacheSlot<T>(job: () => Promise<T>): Promise<T> {
  if (cacheActive >= ASSET_CACHE_CONCURRENCY) await new Promise<void>((r) => cacheWaiters.push(r));
  cacheActive++;
  try { return await job(); } finally { cacheActive--; cacheWaiters.shift()?.(); }
}
/**
 * ADR-905: bounded in-memory blob retention (entry window). The settle rebuild re-fetches
 * ~450 resident blobs boot just fetched; retaining the compressed bytes (24 MiB LRU by
 * size) makes changed-atlas decodes and restore fetch-free. Cleared at entry
 * (stampRetierClock via clearRetainedBlobs) so play holds nothing.
 */
export const BLOB_RETENTION_BUDGET_BYTES = 24 * 1048576; // ADR-906: was 64 MiB; combined with bitmap retention it held ~127 MiB through settle
const retainedBlobs = new Map<string, Blob>();
let retainedBlobBytes = 0;
export const retainedBlobStats = { hits: 0, bytes: 0 };
export function clearRetainedBlobs(): void { retainedBlobs.clear(); retainedBlobBytes = 0; retainedBlobStats.bytes = 0; }
function retainBlob(url: string, b: Blob): void {
  if (b.size > BLOB_RETENTION_BUDGET_BYTES) return;
  const prev = retainedBlobs.get(url); if (prev) { retainedBlobBytes -= prev.size; retainedBlobs.delete(url); }
  retainedBlobs.set(url, b); retainedBlobBytes += b.size;
  while (retainedBlobBytes > BLOB_RETENTION_BUDGET_BYTES) { const k = retainedBlobs.keys().next().value as string; retainedBlobBytes -= retainedBlobs.get(k)!.size; retainedBlobs.delete(k); }
  retainedBlobStats.bytes = retainedBlobBytes;
}
/** ADR-904: blob for `url` — Cache Storage hit on the cache lane, else the 8-slot fetch path. */
const inflightBlobs = new Map<string, Promise<Blob>>();
export async function assetFetchBlob(url: string, onWorkMs?: (ms: number) => void): Promise<Blob> {
  const kept = retainedBlobs.get(url);
  if (kept) { retainedBlobs.delete(url); retainedBlobs.set(url, kept); retainedBlobStats.hits++; return kept; } // ADR-905 LRU touch
  // ADR-918: concurrent readers of one image share a single cache lookup / transfer.
  const joined = inflightBlobs.get(url);
  if (joined) return joined;
  const p = loadAssetBlob(url, onWorkMs);
  inflightBlobs.set(url, p);
  void p.then(() => { if (inflightBlobs.get(url) === p) inflightBlobs.delete(url); }, () => { if (inflightBlobs.get(url) === p) inflightBlobs.delete(url); });
  return p;
}
async function loadAssetBlob(url: string, onWorkMs?: (ms: number) => void): Promise<Blob> {
  let checkedCache = false;
  if (!/^(blob|data):/i.test(url)) {
    const hit = await withCacheSlot(async () => {
      const w0 = nowMs();
      if (contentHashesLoad) await contentHashesLoad;
      const cache = await cacheStore(url);
      try { const m = cache ? await matchImageCache(cache, cacheKeyOf(url)) : undefined; checkedCache = !m; const b = m ? await m.blob() : null; if (b) onWorkMs?.(nowMs() - w0); return b; } catch { return null; }
    });
    if (hit) { assetSourceStats.cacheHits++; retainBlob(url, hit); return hit; } // ADR-905
  }
  return withAssetSlot(async () => {
    const w0 = nowMs();
    const res = await assetFetchInner(url, undefined, checkedCache);
    if (!res.ok) throw new Error(`image fetch failed ${res.status}: ${url}`);
    const b = await res.blob();
    onWorkMs?.(nowMs() - w0);
    retainBlob(url, b); // ADR-905
    return b;
  });
}

const inflightText = new Map<string, Promise<string | undefined>>();
/** ADR-406: a cache-busting query key for a manifest `.gz` URL. A URL never requested before has no
 * entry in any cache — browser HTTP cache, CDN edge, or proxy — so it must be served from origin.
 * GitHub Pages ignores the query string for static files, so `?v=<token>` still serves the file.
 * The token is unique per call, so a busted fetch can never itself be served a stale entry. */
let bustCounter = 0;
export function cacheBustUrl(url: string, token?: string): string {
  const t = token ?? `${Date.now().toString(36)}-${(bustCounter++).toString(36)}`;
  return `${url}${url.includes("?") ? "&" : "?"}v=${t}`;
}

/** Options for `assetJsonGz` (and the `gzText` it reads through). */
export interface AssetJsonGzOptions {
  /** ADR-406: the file is listed in a manifest index, so it is REQUIRED — a 404 on every attempt
   * throws with the cause instead of returning undefined (undefined stays reserved for genuinely
   * optional fragments, which still skip when missing). */
  required?: boolean;
  /** Delays (ms) before the delayed retries. Tests pass [0, 0] so the schedule runs instantly. */
  retryDelays?: readonly number[];
  /** Fixed token for the cache-busting retry (tests); production generates a unique one per call. */
  bustToken?: string;
  /** Skip the Cache Storage read and fetch with `cache: "reload"` (the ADR-405 heal retry). */
  bypassCache?: boolean;
}
/** ADR-406: delays before the delayed retries (the instant attempts run back-to-back, as before). */
export const GZ_TEXT_RETRY_DELAYS: readonly number[] = [600, 1800];
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * ADR-405: the decoded text of `<url>.gz` (or undefined when the file is genuinely missing).
 * A fetch/gunzip failure THROWS (it used to return undefined, so every failure — a 503, a cut
 * connection, a corrupt gzip — was reported downstream as "manifest shard missing" with no
 * cause). Only a 404 on every attempt (including one cache-bypassing `reload` fetch, so a stale
 * cached 404 cannot fake a missing file) returns undefined. `bypassCache` skips the Cache
 * Storage read and fetches with `cache: "reload"`, so a poisoned entry cannot survive a retry.
 * ADR-406: the instant attempts all hit the SAME cache key in the same millisecond window — a 404
 * stuck in the browser HTTP cache and/or the nearby CDN edge (Pages 404s carry an ETag and are
 * cached heuristically; a reload revalidates into a 304 and serves the stale 404 again) defeats
 * all three identically, and a user reload repeats the identical sequence (proven live: the top
 * shard 404s deterministically on both Wi-Fi and mobile data, 11+ minutes after the deploy
 * finished). So a 404 now also gets delayed retries: a plain `no-store` fetch (no validators, no
 * cache read or write) and, last, a fetch against a cache-busting URL (a fresh key at every layer).
 * A flap that clears, or a stuck cache, heals inside this boot instead of bricking it.
 */
async function gzText(url: string, opts?: AssetJsonGzOptions): Promise<string | undefined> {
  if (contentHashesLoad) await contentHashesLoad;
  // ADR-661: the decoded text of a content-hashed .gz is keyed by the .gz's hashed URL (+ a text marker)
  const hashed = contentHashOf(url + ".gz"); const textKey = hashed ? `${versionedAssetUrl(url + ".gz")}&gztext=1` : url;
  const cache = await cacheStore(hashed ? url + ".gz" : undefined);
  if (cache && !opts?.bypassCache) { try { const hit = await cache.match(textKey); if (hit) return await hit.text(); } catch { /* ignore */ } }
  const delays = opts?.retryDelays ?? GZ_TEXT_RETRY_DELAYS;
  const tryFetch = async (init?: RequestInit, bust = false): Promise<Response | undefined> => {
    try { return await fetch(bust ? cacheBustUrl(url + ".gz", opts?.bustToken) : versionedAssetUrl(url + ".gz"), init); } catch { return undefined; }
  };
  // A fetch that throws (network error) returns undefined here; the caller reassigns `res` only when
  // a response actually arrived, so a transient blip on one attempt never overwrites an earlier
  // response's evidence (a 404 stays a 404; a missing response stays missing and throws below).
  let res = await tryFetch(opts?.bypassCache ? { cache: "reload" } : { cache: "force-cache" });
  if (!res || !res.ok) { const r2 = await tryFetch(); if (r2) res = r2; }
  if (res && res.status === 404 && !opts?.bypassCache) { const r3 = await tryFetch({ cache: "reload" }); if (r3) res = r3; }
  // ADR-406: delayed retries, only while the file is still 404ing after the instant attempts.
  if (res?.status === 404) {
    await sleep(delays[0] ?? 0);
    const r4 = await tryFetch({ cache: "no-store" }); if (r4) res = r4;
    if (res?.status === 404) {
      await sleep(delays[1] ?? 0);
      const r5 = await tryFetch({ cache: "no-store" }, true); if (r5) res = r5;
    }
  }
  if (!res) throw new Error(`manifest fetch failed: network error: ${url}.gz`);
  if (!res.ok) {
    if (res.status === 404) return undefined;
    throw new Error(`manifest fetch failed: HTTP ${res.status}: ${url}.gz`);
  }
  const b = new Uint8Array(await res.arrayBuffer());
  let text: string;
  try { text = isGzip(b) ? await gunzipText(b) : new TextDecoder().decode(b); } // a host may have decoded it already
  catch (e) { throw new Error(`manifest gunzip failed: ${url}.gz`, { cause: e }); }
  if (cache) void cache.put(textKey, new Response(text, { headers: { "Content-Type": "application/json" } })).catch(() => { /* quota / private mode */ });
  return text;
}
/**
 * ADR-394: JSON the build ships only as `<url>.gz` (merged-manifest fragments, shards, ids.lock). The first
 * boot downloads the gzip (~17x smaller) and decodes it once; the decoded text is kept in this deploy's Cache
 * Storage under `url`, so a repeat boot reads the plain JSON exactly as before ADR-394 (no decompression).
 * Returns undefined when the file is missing (optional fragments).
 * ADR-405: a cached entry that is not JSON is a poisoned cache (one bad write used to fail every boot with
 * "manifest shard missing" and no cause): evict it and retry once from the network, bypassing both caches,
 * so a single bad write heals on the next load instead of bricking the deploy. A fetch/gunzip failure is
 * retried once the same way, then the real error surfaces (never undefined).
 * ADR-406: `opts.required` (index-listed shards and required fragments) — a 404 on every attempt now
 * THROWS with the cause (URL, HTTP 404, and the retries that ran, including the cache-busting one)
 * instead of returning undefined, so the boot error names the real failure: a file genuinely missing
 * from the deploy reads as a 404 after a cache-busting retry, never as "manifest shard missing".
 */
export async function assetJsonGz(url: string, opts?: AssetJsonGzOptions): Promise<unknown> {
  let text: string | undefined;
  try { text = await readGzText(url, opts); }
  catch {
    try { text = await gzText(url, { ...opts, bypassCache: true }); }
    catch (e2) { throw new Error(`manifest load failed: ${url}`, { cause: e2 instanceof Error ? e2 : new Error(String(e2)) }); }
  }
  if (text === undefined) {
    if (opts?.required) throw new Error(`manifest load failed: ${url}: HTTP 404 on every fetch attempt (instant, delayed, and cache-busting retries included)`);
    return undefined;
  }
  try { return JSON.parse(text); }
  catch {
    await dropAssetCacheEntry(url);
    const retry = await gzText(url, { ...opts, bypassCache: true });
    if (retry === undefined) {
      if (opts?.required) throw new Error(`manifest load failed: ${url}: HTTP 404 on every fetch attempt (instant, delayed, and cache-busting retries included)`);
      return undefined;
    }
    try { return JSON.parse(retry); }
    catch (e2) { throw new Error(`manifest JSON parse failed: ${url} (cached entry evicted, network retry also failed)`, { cause: e2 }); }
  }
}

/** Deduped `gzText` read (concurrent readers share one in-flight fetch + decode). */
async function readGzText(url: string, opts?: AssetJsonGzOptions): Promise<string | undefined> {
  let p = inflightText.get(url);
  if (!p) {
    p = gzText(url, opts); inflightText.set(url, p);
    // `.then(cleanup, cleanup)`, not `.finally(cleanup)`: a finally-derived promise re-rejects when `p`
    // rejects, which would surface as an unhandled rejection (ADR-405: gzText now throws on real failures).
    void p.then(() => { if (inflightText.get(url) === p) inflightText.delete(url); }, () => { if (inflightText.get(url) === p) inflightText.delete(url); });
  }
  return p;
}

export async function assetBytes(url: string): Promise<ArrayBuffer> {
  const res = await assetFetch(url);
  if (!res.ok) throw new Error(`asset fetch failed ${res.status}: ${url}`);
  return res.arrayBuffer();
}

/** ADR-322: `cz_ride_<slot>_<n>` doll pages (ride_idle / ride_walk / ride_gallop): never prefetched, never resident. */
export const isRidePageKey = (key: string): boolean => /^cz_ride_/.test(key);
/** `cz_crouch_<slot>_<n>` doll pages (crouch_idle / crouch_walk): streamed like ride pages, never prefetched. */
export const isCrouchPageKey = (key: string): boolean => /^cz_crouch_/.test(key);
/** Streamed extra doll-anim pages (ride + crouch): wear-pool, not eager body, not warmed at boot. */
export const isLazyDollPageKey = (key: string): boolean => isRidePageKey(key) || isCrouchPageKey(key);
/** Resident boot images we want warm before / during setRegistry. Streamed pages stay on-demand. */
export function shouldPrefetchAtlas(key: string, image: string, residency?: string): boolean {
  if (!key || !image || /^(blob|data):/i.test(image)) return false;
  if (/^veh_/.test(key) || /^building_t\d+$/.test(key)) return false;
  if (isLazyDollPageKey(key)) return false; // ride / crouch doll pages stream on use, not at boot
  if (/(^|\/)customization(\/|_v2)/i.test(image) && !/^body_/.test(key)) return false;
  if (residency === "stream" && !/^body_/.test(key) && !/^gt_(?!snow_acc$|ff_ground$)/.test(key)) return false;
  return true;
}

export function collectPrefetchUrls(manifest: unknown, base: string): string[] {
  const atlases = (manifest as { atlases?: unknown }).atlases;
  if (!Array.isArray(atlases)) return [];
  const root = base.endsWith("/") ? base : base.replace(/[^/]*$/, "");
  const resolve = (p: string): string => (/^(\/|[a-z]+:)/i.test(p) ? p : root + p.replace(/^\.\//, ""));
  const urls: string[] = [];
  for (const raw of atlases) {
    const a = raw as { key?: string; image?: string; residency?: string; emissiveImage?: string; masks?: Record<string, unknown> };
    if (typeof a.image !== "string" || !shouldPrefetchAtlas(a.key ?? "", a.image, a.residency)) continue;
    urls.push(resolve(a.image));
    if (typeof a.emissiveImage === "string") urls.push(resolve(a.emissiveImage));
    for (const v of Object.values(a.masks ?? {})) if (typeof v === "string") urls.push(resolve(v));
  }
  return urls;
}

/**
 * ADR-549: expand a v2 shard index (the customization fragment) into its shard manifest urls, resolved against
 * the index url — the 10 customization shards the manifest phase fetches only once `view.ts` expands the index.
 * A v1 manifest has no shards, so this returns []. Shard urls are warmed through `warmManifestGz`, not
 * `warmAssetCache`: a built dist ships them only as `.json.gz`, and warming must not `JSON.parse` them.
 */
export function collectShardManifestUrls(manifest: unknown, base: string): string[] {
  if (!isShardIndex(manifest)) return [];
  const root = base.endsWith("/") ? base : base.replace(/[^/]*$/, "");
  return manifest.shards.map((s) => root + s.file.replace(/^\.\//, ""));
}

/**
 * ADR-370: Cache-warm the first-view stream sheets (visible-pin pages the boot warm-up will page
 * in: furniture / buildings / openings / defenses, including building tiers) so their first page-in
 * is a Cache Storage hit, not a network fetch + decode. Disjoint from collectPrefetchUrls: resident
 * atlases are already warmed there, ride pages and cold sheets stay on demand.
 */
export function collectWarmupPrefetchUrls(manifest: unknown, base: string): string[] {
  const atlases = (manifest as { atlases?: unknown }).atlases;
  if (!Array.isArray(atlases)) return [];
  const root = base.endsWith("/") ? base : base.replace(/[^/]*$/, "");
  const resolve = (p: string): string => (/^(\/|[a-z]+:)/i.test(p) ? p : root + p.replace(/^\.\//, ""));
  const urls: string[] = [];
  for (const raw of atlases) {
    const a = raw as { key?: string; image?: string; residency?: string; emissiveImage?: string };
    const key = a.key ?? "";
    if (typeof a.image !== "string" || !isWarmupCandidate(key)) continue;
    if (isLazyDollPageKey(key)) continue; // ride / crouch: stream on use, never cache-warmed at boot
    if (a.residency !== "stream") continue;
    if (shouldPrefetchAtlas(key, a.image, a.residency)) continue; // already warmed by collectPrefetchUrls
    urls.push(resolve(a.image));
    if (typeof a.emissiveImage === "string") urls.push(resolve(a.emissiveImage));
  }
  return urls;
}

/** ADR-837: pause speculative menu prefetching while IsoView.create() is on the boot critical path
 *  so background PNG/shard downloads don't saturate HTTP connections or main-thread gunzip. */
let prefetchPaused = false;
export function setPrefetchPaused(paused: boolean): void { prefetchPaused = paused; }

/** Download each URL into Cache Storage (body consumed so the transfer actually completes). */
export async function warmAssetCache(urls: readonly string[]): Promise<void> {
  await Promise.all([...new Set(urls)].map((u) => withAssetSlot(async () => { if (prefetchPaused) return; const r = await assetFetch(u); if (r.ok) await r.arrayBuffer(); })));
}

/**
 * ADR-549: fetch-only warm of gzipped manifest files (the customization shards + `ids.lock`): fetch `<url>.gz`,
 * gunzip, and store the decoded text in this deploy's Cache Storage — WITHOUT `JSON.parse`. Warming the 10
 * shards (35.6 MB parsed) must not add main-thread parse work; `view.ts` still parses each shard exactly once
 * when it loads the manifest, and a later `assetJsonGz` for the same url joins the in-flight read
 * (`inflightText`) or hits the cache, so the manifest phase starts warm. Best-effort: a fetch/gunzip failure
 * is swallowed — boot continues without a warm cache.
 */
export async function warmManifestGz(urls: readonly string[]): Promise<void> {
  await Promise.all([...new Set(urls)].map((u) => withAssetSlot(async () => { if (prefetchPaused) return; try { await readGzText(u); } catch { /* best-effort: boot continues without a warm cache */ } })));
}
