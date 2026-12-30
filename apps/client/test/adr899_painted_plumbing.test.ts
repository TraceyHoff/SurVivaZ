/**
 * ADR-899 slice 2 (painted plumbing): memoized caches.open, hit/miss/store counters, and
 * adr784/adr790/adr807/sky/blood registered in the worker registry + parallel defs (they
 * used to throw unknown-group in the worker and paint on the main thread). Spec functions
 * are the groups' own, so ADR-550 cache keys/hits are unchanged. Also pins the main.ts
 * first-view pre-mark wiring (collectMarked -> settleForEntry(ids); ADR-898 drain untouched).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PAINTED_CACHE_NAME, deletePaintedCache, lookupPaintedBlobURL, paintedCacheStats, storePaintedBlob,
  type PaintedCacheEnv,
} from "../src/painted-cache.js";
import { PAINTED_GROUP_NAMES, paintGroupVariants } from "../src/painted-groups.js";
import { paintedGroupDef, paintedGroupDefs } from "../src/painted-parallel.js";

class FakeCache {
  entries = new Map<string, Response>();
  async match(req: string): Promise<Response | undefined> { return this.entries.get(req)?.clone(); }
  async put(req: string, res: Response): Promise<void> { this.entries.set(req, res.clone()); }
  async delete(req: string): Promise<boolean> { return this.entries.delete(req); }
  async keys(): Promise<{ url: string }[]> { return [...this.entries.keys()].map((url) => ({ url })); }
}
class FakeCaches {
  buckets = new Map<string, FakeCache>();
  opens = 0;
  async open(name: string): Promise<FakeCache> {
    this.opens++;
    let b = this.buckets.get(name);
    if (!b) { b = new FakeCache(); this.buckets.set(name, b); }
    return b;
  }
  async delete(name: string): Promise<boolean> { return this.buckets.delete(name); }
  async keys(): Promise<string[]> { return [...this.buckets.keys()]; }
}
const envOf = (caches: FakeCaches): PaintedCacheEnv => ({
  caches: caches as never,
  createObjectURL: () => "blob:fake",
  revokeObjectURL: () => {},
});

describe("ADR-899: painted caches.open memo + counters", () => {
  it("lookup/store/prune share one open; delete evicts the handle; stats count outcomes", async () => {
    const caches = new FakeCaches(); const env = envOf(caches);
    const s0 = { ...paintedCacheStats };
    expect(await lookupPaintedBlobURL("adr899_x", "h1", env)).toBeUndefined(); // miss
    await storePaintedBlob("adr899_x", "h1", new Blob([new Uint8Array([1, 2, 3])]), env);
    const hit = await lookupPaintedBlobURL("adr899_x", "h1", env);
    expect(hit?.bytes).toBe(3);
    expect(caches.opens).toBe(1); // memoized across lookup + store + lookup
    expect(paintedCacheStats.misses - s0.misses).toBe(1);
    expect(paintedCacheStats.hits - s0.hits).toBe(1);
    expect(paintedCacheStats.stores - s0.stores).toBe(1);
    expect(await deletePaintedCache(env)).toBe(true);
    expect(caches.buckets.has(PAINTED_CACHE_NAME)).toBe(false);
    expect(await lookupPaintedBlobURL("adr899_x", "h1", env)).toBeUndefined(); // fresh bucket, miss
    expect(caches.opens).toBe(2); // handle was evicted, not reused
  });
  it("a rejected open is evicted so the next call retries", async () => {
    let fail = true;
    const caches = new FakeCaches();
    const flaky = {
      open: async (name: string) => { if (fail) throw new Error("unavailable"); return caches.open(name); },
      delete: (name: string) => caches.delete(name),
      keys: () => caches.keys(),
    };
    const env: PaintedCacheEnv = { caches: flaky as never, createObjectURL: () => "blob:fake" };
    expect(await lookupPaintedBlobURL("adr899_y", "h", env)).toBeUndefined();
    fail = false;
    await storePaintedBlob("adr899_y", "h", new Blob([new Uint8Array([9])]), env);
    expect((await lookupPaintedBlobURL("adr899_y", "h", env))?.bytes).toBe(1);
  });
});

describe("ADR-899: adr784/adr790/adr807/sky/blood registered", () => {
  it("worker registry paints them (no unknown-group fallback) in view start order", () => {
    for (const name of ["adr784", "adr790", "adr807", "sky", "blood"] as const) {
      expect(PAINTED_GROUP_NAMES).toContain(name);
      const variants = paintGroupVariants(name);
      expect(variants.length).toBeGreaterThan(0);
      expect(variants[0]!.pixels.length).toBe(variants[0]!.width * variants[0]!.height * 4);
    }
    const order = [...PAINTED_GROUP_NAMES];
    expect(order.indexOf("adr784")).toBeLessThan(order.indexOf("footprint"));
    expect(order.indexOf("blood")).toBeLessThan(order.indexOf("sky"));
    expect(order.indexOf("adr807")).toBe(order.length - 1);
  });
  it("parallel defs carry the same five groups with their own spec functions", () => {
    const names = paintedGroupDefs().map((d) => d.name);
    expect(names).toEqual([...PAINTED_GROUP_NAMES]);
    for (const name of ["adr784", "adr790", "adr807", "sky", "blood"]) {
      const def = paintedGroupDef(name);
      expect(def.specs().size).toBeGreaterThan(0);
      expect(def.paint().length).toBe(def.specs().size);
    }
  });
});

describe("ADR-899: first-view pre-mark wiring (main.ts)", () => {
  it("collect marks used and settle re-collects; drain predicate file untouched by the wiring", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toContain("const collectMarked = (): number[] => {");
    expect(main).toContain("for (const id of ids) at.markUsed?.(id);");
    expect(main).toContain("settle: () => settleForEntry(collectMarked())");
    expect(main).toContain("return (await r?.settleForEntry?.(ids)) ?? false;");
  });
});
