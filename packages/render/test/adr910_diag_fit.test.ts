import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { AsyncReadback } from "../src/gl/readback.js";
import { AtlasManager, PLAN_CACHE_MAX, planCacheStats } from "../src/assets/atlasManager.js";

/**
 * ADR-910: (1) diag spike audit 2 — ADR-909 queued the centre read async, yet phone
 * diag spikes stayed 82-186 ms. afterRender's only GL sync candidates are the
 * collect (synchronous getBufferSubData without WEBGL_get_buffer_sub_data_async,
 * ADR-848's 169-369 ms class), the readPixels queue from the default framebuffer,
 * and getError; readout build/DOM/diagReport run in the interval (timer-named,
 * ≤6 ms). poll(syncFetch=false) drops the read instead of sync-fetching, and
 * asyncCollect lets diag skip queueing a read nobody will collect.
 * (2) fit plan — planHit 0 / search 5.526 s on the phone: the fingerprint carries
 * per-atlas cold flags and classify makes drawn sheets hot, so the settle plan
 * varies with the first-view drawn set; boot/settle/re-tier variants churned the
 * 6-entry cache across sessions. 24 entries (~6-8 KB each at phone scale), and
 * the maxRects containment prune no longer rescans every free-rect pair per
 * placement (identical placements, ~12% faster search at fixture scale).
 */
function fakeGl(opts: { asyncExt?: boolean } = {}): { gl: WebGL2RenderingContext; calls: { sync: number; async: number } } {
  const calls = { sync: 0, async: 0 };
  const ext = opts.asyncExt ? { getBufferSubDataAsync: (_t: number, _o: number, dst: Uint8Array) => { calls.async++; dst.set([10, 20, 30, 255]); return Promise.resolve(dst); } } : null;
  const gl = { PIXEL_PACK_BUFFER: 1, STREAM_READ: 2, FRAMEBUFFER: 3, COLOR_ATTACHMENT0: 4, RGBA: 5, UNSIGNED_BYTE: 6, SYNC_GPU_COMMANDS_COMPLETE: 7, ALREADY_SIGNALED: 8, CONDITION_SATISFIED: 9, WAIT_FAILED: 10,
    createBuffer: () => ({}), deleteBuffer: () => {}, bindBuffer: () => {}, bufferData: () => {}, bindFramebuffer: () => {}, readBuffer: () => {}, readPixels: () => {},
    fenceSync: () => ({}), flush: () => {}, clientWaitSync: () => 8, deleteSync: () => {},
    getBufferSubData: (_t: number, _o: number, dst: Uint8Array) => { calls.sync++; dst.set([1, 2, 3, 255]); },
    getExtension: (n: string) => (n === "WEBGL_get_buffer_sub_data_async" ? ext : null) } as unknown as WebGL2RenderingContext;
  return { gl, calls };
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("ADR-910 AsyncReadback async-only collect", () => {
  it("poll(false) without the extension drops the read, never sync-fetches", () => {
    const { gl, calls } = fakeGl(); const rb = new AsyncReadback(gl);
    expect(rb.asyncCollect).toBe(false);
    expect(rb.start([{ fbo: null, pts: [[0, 0]] }])).toBe(true);
    expect(rb.poll(false)).toBeNull();
    expect(calls.sync).toBe(0); expect(rb.pending).toBe(false); // dropped, reusable
    expect(rb.start([{ fbo: null, pts: [[0, 0]] }])).toBe(true);
    expect(rb.poll()).toEqual([[1, 2, 3, 255]]); // default sync path unchanged (watchdog)
    expect(calls.sync).toBe(1);
  });
  it("poll(false) with the extension collects async as before", async () => {
    const { gl, calls } = fakeGl({ asyncExt: true }); const rb = new AsyncReadback(gl);
    expect(rb.asyncCollect).toBe(true);
    rb.start([{ fbo: null, pts: [[0, 0]] }]);
    expect(rb.poll(false)).toBeNull(); expect(calls.async).toBe(1); expect(calls.sync).toBe(0);
    await flush(); expect(rb.poll(false)).toEqual([[10, 20, 30, 255]]); expect(calls.sync).toBe(0);
  });
});

const MB = 1048576;
const WORLD = ["tiles", "decor", "resources", "resources_tall", "resources_huge", "nature_trees", "nature_crops", "nature_sprouts", "nature_saplings", "characters", "characters_b", "zombies", "zombies_brute", "zombies_runner", "zombies_mummy", "zombies_pumpkin", "animals_medium", "buildings", "furniture", "openings", "items", "equipment", "held"];
function residentList(): any[] {
  const atl = new Map<string, any>();
  for (const p of ["../../assets/pack/manifest.json", "../../assets/pack/nature/manifest.nature.json", "../../../assets/manifest.json"]) {
    const m = JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
    for (const a of m.atlases) if (!atl.has(a.key)) atl.set(a.key, a);
  }
  const resident = [...atl.values()].filter((a) => a.residency !== "stream" || /^nature_(crops|sprouts|saplings)$/.test(a.key));
  return resident.map((a, i) => ({ key: a.key, id: i, img: { width: a.columns * a.frameW, height: a.rows * a.frameH }, emis: a.masks?.emissive ? {} : null, masks: a.masks?.sway ? { sway: {} } : {}, scale: 1, cold: false, count: a.columns * a.rows }));
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("ADR-910 fit plan cache retention", () => {
  it("more than 6 drawn-set variants stay cached; the first still hits, outcome identical", async () => {
    expect(PLAN_CACHE_MAX).toBe(24);
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    const run = async (drawn: string[]) => {
      const list = residentList();
      const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
      const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256 }) as any;
      a.atlases = []; a.sideShift = 2;
      for (const k of drawn) a.recentlyUsed.add(k);
      const fb = await a.fitBudget(list, 85 * MB, 85 * MB, 85 * MB);
      return { fb, outcome: [a.downscale, a.coldDownscale, a.fitInfo.demoted, [...a.fitInfo.pinned].sort(),
        list.map((x: any) => [x.key, x.fitK, x.cold ? 1 : 0, x.layer, x.px, x.py])] };
    };
    const first = await run(WORLD);
    expect(first.fb.cacheHit).toBe(false);
    // Store >6 further variants (drawn demotion-eligible sheets bust the fingerprint
    // by design — that variance is the phone's planHit 0). Candidates from the
    // resident list itself; keep going until 8 misses are stored.
    const keys = residentList().map((a) => a.key).filter((k) => !WORLD.includes(k));
    let misses = 0;
    for (const k of keys) {
      if (misses >= 8) break;
      const r = await run([...WORLD, k]);
      if (!r.fb.cacheHit) misses++;
    }
    expect(misses).toBe(8);
    const entries = JSON.parse(store.get("survivaz.planFit.v1") ?? "{}").entries ?? [];
    console.log(`[adr910] plan entries=${entries.length} bytes=${(store.get("survivaz.planFit.v1") ?? "").length}`);
    expect(entries.length).toBeGreaterThan(6);
    const hits0 = planCacheStats.hits;
    const again = await run(WORLD);
    expect(again.fb.cacheHit).toBe(true); // evicted under the old 6-entry cap
    expect(planCacheStats.hits).toBe(hits0 + 1);
    expect(again.outcome).toEqual(first.outcome);
  }, 120000);

  it("source pins: async-only collect + prune", () => {
    const rb = readFileSync(new URL("../src/gl/readback.ts", import.meta.url), "utf8");
    expect(rb).toContain("poll(syncFetch = true)");
    expect(rb).toContain("asyncCollect");
    const am = readFileSync(new URL("../src/assets/atlasManager.ts", import.meta.url), "utf8");
    expect(am).toContain("ADR-910: containment prune");
    expect(am).toContain("PLAN_CACHE_MAX = 24");
  });
});
