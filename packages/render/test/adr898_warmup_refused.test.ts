import { describe, expect, it } from "vitest";
import type { WarmupResult } from "../src/assets/warmup.js";
import { AtlasManager } from "../src/assets/atlasManager.js";

/**
 * ADR-898 slice 1 (render side): warmupFirstView reports `refused` — want pages neither
 * resident, queued, nor in flight at window exit. The entry drain's resident-or-refused
 * predicate consumes it; without it, refused pages held the loading screen to the 180 s
 * safety bound while the label read "(0 pages left)".
 */
interface FakeAtlas { key: string; lazy: { state: number; pool: number } | null }
function fakeManager(keys: string[], requestImpl: (a: FakeAtlas, am: any) => void) {
  const am = Object.create(AtlasManager.prototype) as any;
  am.atlases = keys.map((key) => ({ key, lazy: { state: 0, pool: 0 } })) as FakeAtlas[];
  am.gen = 0; am.frame = 1; am.queue = []; am.inflight = 0;
  am.pools = [{ cls: "stream", lru: { capacity: 24 } }];
  am.pumpWarmupTick = () => { /* no frames in the fake; queue state is scripted */ };
  am.request = (a: FakeAtlas) => requestImpl(a, am);
  return am as { warmupFirstView(keys: Iterable<string>, opts?: { timeoutMs?: number }): Promise<WarmupResult> };
}

describe("ADR-898 warmupFirstView refused count", () => {
  it("pool-refused pages (state 0, unqueued at exit) count as refused and exit early", async () => {
    const am = fakeManager(["furniture_a", "furniture_b", "furniture_c"], (a) => {
      if (a.key === "furniture_a") a.lazy!.state = 2; // lands; b/c refused by the pool
    });
    const r = await am.warmupFirstView(["furniture_a", "furniture_b", "furniture_c"], { timeoutMs: 5000 });
    expect(r.requested).toBe(3);
    expect(r.resident).toBe(1);
    expect(r.stillPending).toBe(2);
    expect(r.refused).toBe(2); // stillPending === refused: nothing in flight
    expect(r.ms).toBeLessThan(1000); // early exit, not the window timeout
  });

  it("queued and in-flight pages are not refused", async () => {
    const am = fakeManager(["furniture_a", "furniture_b", "furniture_c"], (a, m) => {
      if (a.key === "furniture_a") m.queue.push(a); // queued, state 0
      if (a.key === "furniture_b") a.lazy!.state = 1; // in flight
      // furniture_c: refused
    });
    const r = await am.warmupFirstView(["furniture_a", "furniture_b", "furniture_c"], { timeoutMs: 60 });
    expect(r.stillPending).toBe(3);
    expect(r.refused).toBe(1); // only c; a/b are genuinely still coming
    expect(r.timedOut).toBe(true);
  });

  it("all landed: refused 0", async () => {
    const am = fakeManager(["furniture_a", "furniture_b"], (a) => { a.lazy!.state = 2; });
    const r = await am.warmupFirstView(["furniture_a", "furniture_b"]);
    expect(r.stillPending).toBe(0);
    expect(r.refused).toBe(0);
    expect(r.timedOut).toBe(false);
  });
});
