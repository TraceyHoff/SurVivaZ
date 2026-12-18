import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assetFetch, assetHashGate, contentHashOf, loadAssetContentHashes, resetAssetFetchForTests, setAssetCacheVersion,
} from "../src/assets/asset-fetch.js";
import { basisTranscoder, setKtx2WorkerTimeoutMs, setKtx2Workers, KTX2_WORKER_JOB_TIMEOUT_MS } from "../src/assets/ktx2.js";

/**
 * ADR-810 (Xbox loading + stability): the two hang-forever shapes on the boot path.
 *
 * (1) The ADR-661 content-hash gate: EVERY art fetch awaits loadAssetContentHashes, and the
 * hashes fetch had no deadline — a fetch that never settles (stalled connection, Edge cache
 * quirk) bricked the whole boot behind a 300 KB table; only a browser refresh (a fresh
 * fetch) cured it. The gate now settles "timed-out" onto the ADR-600 build-stamped path.
 *
 * (2) The KTX2 worker pool: a job waited forever for its worker's response. A worker whose
 * internal basis js/wasm fetch stalls (its WORKER_SRC shares one load promise) or that the
 * browser silently kills never responds and never errors. Jobs now carry the ADR-649
 * palette-pool deadline: fail the job (PNG / in-thread fallback), terminate + drop the
 * worker, and disable the pool when it empties.
 */
afterEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks(); resetAssetFetchForTests();
  setKtx2Workers(true); setKtx2WorkerTimeoutMs(KTX2_WORKER_JOB_TIMEOUT_MS);
});

function stubCaches(): void {
  const buckets = new Map<string, Map<string, Response>>();
  const bucket = (name: string) => { const s = buckets.get(name) ?? new Map<string, Response>(); buckets.set(name, s); return s; };
  vi.stubGlobal("caches", {
    open: async (name: string) => {
      const store = bucket(name);
      return {
        match: async (u: string) => store.get(String(u))?.clone(),
        put: async (u: string, r: Response) => { store.set(String(u), r); },
        delete: async (u: string | { url: string }) => store.delete(typeof u === "string" ? u : u.url),
        keys: async () => [...store.keys()].map((url) => ({ url })),
      };
    },
    keys: async () => [...buckets.keys()],
    delete: async (name: string) => buckets.delete(name),
  });
}
const png = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "image/png" } });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("ADR-810 content-hash gate deadline", () => {
  it("a hashes fetch that never settles releases every art fetch onto the build-stamped path", async () => {
    stubCaches();
    const nets: string[] = [];
    vi.stubGlobal("fetch", (u: string) => {
      nets.push(u);
      if (u.includes("hashes.json")) return new Promise<Response>(() => { /* never settles */ });
      return Promise.resolve(png());
    });
    await setAssetCacheVersion("b10");
    const gate = loadAssetContentHashes("https://g.io/art/", { timeoutMs: 30 });
    // An art fetch issued behind the stuck gate must still complete.
    const art = assetFetch("https://g.io/art/pack/atlases/a.png");
    await expect(gate).resolves.toBeUndefined();
    expect(assetHashGate().state).toBe("timed-out");
    const r = await art;
    expect(r.ok).toBe(true);
    expect(nets.some((u) => u === "https://g.io/art/pack/atlases/a.png?v=b10")).toBe(true);
  });

  it("a slow table inside the deadline still installs, and the gate reports loaded", async () => {
    vi.stubGlobal("fetch", async () => { await sleep(10); return new Response(JSON.stringify({ v: 1, files: { "x.png": "123456789abc" } }), { status: 200 }); });
    await loadAssetContentHashes("https://g.io/art/", { timeoutMs: 1000 });
    expect(assetHashGate().state).toBe("loaded");
    expect(contentHashOf("https://g.io/art/x.png")).toBe("123456789abc");
  });

  it("a table arriving after the deadline is dropped — one boot never mixes addressing schemes", async () => {
    vi.stubGlobal("fetch", async () => { await sleep(60); return new Response(JSON.stringify({ v: 1, files: { "x.png": "123456789abc" } }), { status: 200 }); });
    await loadAssetContentHashes("https://g.io/art/", { timeoutMs: 20 });
    expect(assetHashGate().state).toBe("timed-out");
    await sleep(80); // the late response has landed by now
    expect(contentHashOf("https://g.io/art/x.png")).toBeUndefined();
    expect(assetHashGate().state).toBe("timed-out");
  });

  it("a missing table still settles as unavailable (the pre-ADR-810 behaviour)", async () => {
    vi.stubGlobal("fetch", async () => new Response("nope", { status: 404 }));
    await loadAssetContentHashes("https://g.io/art/", { timeoutMs: 1000 });
    expect(assetHashGate().state).toBe("unavailable");
  });
});

// A worker that accepts jobs and never answers (wedged basis load / silently killed).
class NeverWorker {
  static made: NeverWorker[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null; onerror: (() => void) | null = null;
  terminated = false;
  constructor(public url: string) { NeverWorker.made.push(this); }
  postMessage(_d: unknown): void { /* wedged: no response, no error */ }
  terminate(): void { this.terminated = true; }
}

describe("ADR-810 KTX2 worker job deadline", () => {
  it("a wedged worker's job times out, the worker is terminated and dropped, and an emptied pool falls back in-thread", async () => {
    NeverWorker.made = [];
    vi.stubGlobal("Worker", NeverWorker);
    vi.stubGlobal("navigator", { hardwareConcurrency: 8 }); // pool of 2
    const origCreate = URL.createObjectURL; URL.createObjectURL = (() => "blob:x") as never;
    try {
      setKtx2Workers(true); setKtx2WorkerTimeoutMs(30);
      await expect(basisTranscoder(new ArrayBuffer(8), "astc")).rejects.toThrow(/timed out/);
      expect(NeverWorker.made[0]!.terminated).toBe(true);
      // Second job routes to the surviving worker — also wedged — and also times out,
      // emptying the pool (the pool disables itself rather than feeding dead workers).
      await expect(basisTranscoder(new ArrayBuffer(8), "astc")).rejects.toThrow(/timed out/);
      expect(NeverWorker.made[1]!.terminated).toBe(true);
      // Third call builds no new worker: it takes the in-thread path (which fails here on
      // the vendored basis fetch under node — anything except another worker timeout).
      const madeBefore = NeverWorker.made.length;
      await expect(basisTranscoder(new ArrayBuffer(8), "astc")).rejects.not.toThrow(/timed out/);
      expect(NeverWorker.made.length).toBe(madeBefore);
    } finally { URL.createObjectURL = origCreate; }
  });
});
