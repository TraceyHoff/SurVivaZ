// ADR-900 slice 1: stable painted-cache spec hashes + off-critical-path stores.
//
// The painted cache key used to hash spec strings built from minified
// Function.toString(), so any unrelated bundle change (a rename in another
// module shifting minifier names) invalidated every painted atlas and the
// next boot repainted for ~17.7 s. The key now hashes build-time per-group
// painter-source hashes (painted-hash.ts, injected via Vite define). These
// tests pin: dependency coverage per group, hash stability under unrelated
// source changes, hash change under painter/shared-dep changes, stores off
// the critical path with the prune keep-set race closed, byte counts
// returned (no diag fetch-back), and the worker-fallback counter.
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PAINTED_GROUP_EXTRA_DEPS, PAINTED_GROUP_FILES,
  computePaintedGroupHashes, paintedGroupDeps,
} from "../painted-hash.js";
import {
  paintedCacheKey, paintedCacheStats, prunePaintedCache, stablePaintedSpec,
  type PaintedCacheEnv,
} from "../src/painted-cache.js";
import { paintPaintedGroup, defaultAssemble, type PaintedGroupDef } from "../src/painted-core.js";
import { PAINTED_GROUP_NAMES } from "../src/painted-groups.js";

const here = dirname(fileURLToPath(import.meta.url)); // apps/client/test
const clientDir = join(here, "..");
const repoRoot = join(clientDir, "..", "..");

describe("ADR-900 painted group hash dependency coverage", () => {
  it("hash table covers exactly the painted groups, no more, no fewer", () => {
    expect(Object.keys(PAINTED_GROUP_FILES).sort()).toEqual([...PAINTED_GROUP_NAMES].sort());
  });

  it("every group's deps include its entry file(s); orchestration is excluded", () => {
    for (const group of PAINTED_GROUP_NAMES) {
      const deps = paintedGroupDeps(group, clientDir, repoRoot).map((f) => relative(repoRoot, f));
      for (const entry of PAINTED_GROUP_FILES[group]!) {
        expect(deps, `${group} deps include ${entry}`).toContain(`apps/client/src/${entry}`);
      }
      for (const orch of ["painted-cache.ts", "painted-core.ts", "painted-parallel.ts", "painted-groups.ts", "paint-worker.ts"]) {
        expect(deps.some((d) => d.endsWith(orch)), `${group} excludes ${orch}`).toBe(false);
      }
    }
  });

  it("shared painter deps are in the closure (Px from task34-art; groundArt for task410)", () => {
    // Every art module that value-imports Px must carry task34-art.ts.
    for (const group of ["task256", "task355", "adr608", "adr807", "sky", "footprint"] as const) {
      expect(paintedGroupDeps(group, clientDir, repoRoot).map((f) => relative(repoRoot, f)), group).toContain("apps/client/src/task34-art.ts");
    }
    expect(PAINTED_GROUP_EXTRA_DEPS.task410).toEqual(["packages/render/src/groundArt.ts"]);
    expect(paintedGroupDeps("task410", clientDir, repoRoot).map((f) => relative(repoRoot, f))).toContain("packages/render/src/groundArt.ts");
    // Groups sharing one art module share its closure.
    expect(paintedGroupDeps("task422", clientDir, repoRoot)).toEqual(paintedGroupDeps("task421", clientDir, repoRoot));
    expect(paintedGroupDeps("blood", clientDir, repoRoot)).toEqual(paintedGroupDeps("footprint", clientDir, repoRoot));
  });
});

describe("ADR-900 painted group hash stability/change", () => {
  const base = computePaintedGroupHashes(clientDir, repoRoot);

  it("hashes are deterministic 16-hex per group", () => {
    expect(computePaintedGroupHashes(clientDir, repoRoot)).toEqual(base);
    for (const h of Object.values(base)) expect(h).toMatch(/^[0-9a-f]{16}$/);
  });

  it("an unrelated source change (the minified-rename class) changes no group hash", () => {
    const changed = computePaintedGroupHashes(clientDir, repoRoot, (f) => (relative(repoRoot, f) === "apps/client/src/main.ts" ? "// unrelated bundle churn\n" : undefined));
    expect(changed).toEqual(base);
  });

  it("a painter source change changes exactly its group (and groups sharing the file)", () => {
    const changed = computePaintedGroupHashes(clientDir, repoRoot, (f) => (relative(repoRoot, f) === "apps/client/src/adr608-art.ts" ? "// painter tweak\n" : undefined));
    expect(changed.adr608).not.toBe(base.adr608);
    for (const g of PAINTED_GROUP_NAMES) if (g !== "adr608") expect(changed[g], g).toBe(base[g]);
  });

  it("a shared-dep change (Px) changes every group that imports it; groundArt only task410", () => {
    const px = computePaintedGroupHashes(clientDir, repoRoot, (f) => (relative(repoRoot, f) === "apps/client/src/task34-art.ts" ? "// Px tweak\n" : undefined));
    expect(px.task34).not.toBe(base.task34);
    expect(px.adr608).not.toBe(base.adr608);
    const ground = computePaintedGroupHashes(clientDir, repoRoot, (f) => (relative(repoRoot, f) === "packages/render/src/groundArt.ts" ? "// ground tweak\n" : undefined));
    expect(ground.task410).not.toBe(base.task410);
    expect(ground.task34).toBe(base.task34);
  });

  it("stablePaintedSpec falls back to the legacy spec without the Vite define (vitest)", () => {
    expect(stablePaintedSpec("task34", () => "legacy-spec")).toBe("legacy-spec");
    expect(stablePaintedSpec("task34", () => "legacy-spec", "variant")).toBe("legacy-spec");
  });
});

// --- store off critical path + prune race + reportBytes + worker fallback ---

class SlowCache {
  entries = new Map<string, Response>();
  releasePut: (() => void) | null = null;
  putStarted = false;
  async match(req: string): Promise<Response | undefined> { return this.entries.get(req)?.clone(); }
  async put(req: string, res: Response): Promise<void> {
    this.putStarted = true;
    await new Promise<void>((resolve) => { this.releasePut = resolve; });
    this.entries.set(req, res.clone());
  }
  async delete(req: string): Promise<boolean> { return this.entries.delete(req); }
  async keys(): Promise<{ url: string }[]> { return [...this.entries.keys()].map((url) => ({ url })); }
}
class FakeCaches {
  bucket = new SlowCache();
  async open(): Promise<SlowCache> { return this.bucket; }
  async delete(): Promise<boolean> { return true; }
  async keys(): Promise<string[]> { return []; }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("ADR-900 painted store off critical path", () => {
  it("paint group resolves before the Cache Storage put lands; prune waits and keeps the fresh key", async () => {
    const caches = new FakeCaches();
    // A stale entry from a previous deploy: prune must remove it, not the fresh one.
    const staleKey = paintedCacheKey("adr900_probe", "stalehash");
    caches.bucket.entries.set(staleKey, new Response(new Blob(["old"])));
    const reported: [string, number][] = [];
    let n = 0;
    const env: PaintedCacheEnv = {
      caches: caches as unknown as PaintedCacheEnv["caches"],
      createObjectURL: () => `blob:fake-${++n}`,
      revokeObjectURL: () => undefined,
      encode: async () => new Blob(["painted-bytes"]),
      reportBytes: (key, bytes) => { reported.push([key, bytes]); },
    };
    const def: PaintedGroupDef = {
      name: "adr900_probe",
      specs: () => new Map([["adr900_probe", "spec-v1"]]),
      paint: () => [{ key: "adr900_probe", width: 1, height: 1, pixels: new Uint8ClampedArray(4) }],
      assemble: defaultAssemble,
    };
    const fallbacksBefore = paintedCacheStats.workerFallbacks;
    const pool = { size: 1, paint: async (): Promise<never> => { throw new Error("worker died"); }, terminate: () => undefined };
    const out = await paintPaintedGroup(def, env, pool);
    // Resolved with art + byte count while the put is still blocked.
    expect(out.get("adr900_probe")?.url).toMatch(/^blob:fake-/);
    expect(reported).toEqual([["adr900_probe", "painted-bytes".length]]);
    expect(caches.bucket.putStarted).toBe(true);
    expect(caches.bucket.entries.size).toBe(1); // only the stale entry; put not landed
    // Worker failure fell back to main-thread paint and was counted.
    expect(paintedCacheStats.workerFallbacks).toBe(fallbacksBefore + 1);
    // Prune must not race the pending store: it waits, then keeps fresh, drops stale.
    let pruned = false;
    const pruneP = prunePaintedCache(env).then(() => { pruned = true; });
    await tick(); await tick();
    expect(pruned).toBe(false);
    caches.bucket.releasePut!();
    await pruneP;
    expect(pruned).toBe(true);
    const keys = [...caches.bucket.entries.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toBe(staleKey);
    expect(keys[0]).toContain("adr900_probe");
  });

  it("cache hit reports bytes without painting or storing", async () => {
    const caches = new FakeCaches();
    const reported: [string, number][] = [];
    const env: PaintedCacheEnv = {
      caches: caches as unknown as PaintedCacheEnv["caches"],
      createObjectURL: () => "blob:hit",
      revokeObjectURL: () => undefined,
      encode: async () => { throw new Error("must not encode on hit"); },
      reportBytes: (key, bytes) => { reported.push([key, bytes]); },
    };
    // Pre-seed via a first paint whose put completes immediately.
    caches.bucket.put = async (req: string, res: Response): Promise<void> => { caches.bucket.entries.set(req, res.clone()); };
    const def: PaintedGroupDef = {
      name: "adr900_hit",
      specs: () => new Map([["adr900_hit", "spec-hit"]]),
      paint: () => [{ key: "adr900_hit", width: 1, height: 1, pixels: new Uint8ClampedArray(4) }],
      assemble: defaultAssemble,
    };
    const first = await paintPaintedGroup(def, { ...env, encode: async () => new Blob(["hit-bytes"]) });
    expect(first.get("adr900_hit")?.url).toBe("blob:hit");
    await tick(); // let the off-path store land
    let paints = 0;
    const second = await paintPaintedGroup({ ...def, paint: () => { paints++; return []; } }, env);
    expect(paints).toBe(0);
    expect(second.get("adr900_hit")?.url).toBe("blob:hit");
    expect(reported).toContainEqual(["adr900_hit", "hit-bytes".length]);
  });
});
