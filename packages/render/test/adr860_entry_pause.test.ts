import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { AtlasManager, RETIER_ENTRY_GRACE_FRAMES, RETIER_FAST_GAP_FRAMES } from "../src/assets/atlasManager.js";
import { QualityController } from "../src/quality.js";

/**
 * ADR-860 (1): the re-tier fast path is suppressed for an entry grace window. ADR-660/837's
 * settleForEntry covers only sheets drawn during the entry drain; the first species/wear sheet
 * streaming in just after entry used to re-arm the 300-frame fast path, and its sliced rebuild
 * (6 ms/frame) spread ~1 s of atlas CPU across the first seconds of play as degraded frames.
 * stampRetierClock now also opens a grace window of one normal re-tier gap (1800 frames ≈ 30 s)
 * during which the fast path cannot fire; the forced settleForEntry path is untouched, and
 * re-tiering itself is never disabled — the first post-entry re-tier lands at the grace end.
 * (Harness mirrors adr574_creature_fast_retier.test.ts.)
 */
function am(): any {
  const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
  const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256 }) as any;
  a.atlases = []; a.coldDownscale = 0.5; a.downscale = 0.5; a.registry = {};
  return a;
}
const rt = (key: string, w = 512): any => ({ key, img: { width: w, height: w }, emis: null, masks: {}, scale: 1, cold: false });
/** A manager whose only drawn, below-1x resident atlas is `key`; rebuild is a counting stub that leaves scales as they are. */
function drawnBelow1x(key: string): { a: any; rebuilds: () => number } {
  const a = am(); const at = rt(key); a.atlases = [at];
  a.recentlyUsed = new Set([key]);
  let n = 0; a.rebuild = async () => { n++; };
  return { a, rebuilds: () => n };
}

describe("ADR-860 re-tier entry grace", () => {
  it("without a stamp the fast path behaves exactly as before (ADR-574 pin)", async () => {
    const { a, rebuilds } = drawnBelow1x("pets_dog_lab");
    a.retierAt = 0;
    expect(await a.retier(RETIER_FAST_GAP_FRAMES)).toBe(true);
    expect(rebuilds()).toBe(1);
  });
  it("inside the grace window a below-x1 creature sheet does NOT fast-re-tier", async () => {
    const { a, rebuilds } = drawnBelow1x("pets_dog_lab");
    a.stampRetierClock(1000);
    expect(await a.retier(1000 + RETIER_FAST_GAP_FRAMES)).toBe(false); // the old fast-path moment: suppressed
    expect(await a.retier(1000 + RETIER_FAST_GAP_FRAMES + 300)).toBe(false);
    expect(await a.retier(1000 + RETIER_ENTRY_GRACE_FRAMES - 30)).toBe(false); // still inside; the normal gap has not quite run either
    expect(rebuilds()).toBe(0);
  });
  it("at the grace end the first due check re-tiers (delayed by one min-gap, never disabled)", async () => {
    const { a, rebuilds } = drawnBelow1x("pets_dog_lab");
    a.stampRetierClock(1000);
    expect(await a.retier(1000 + RETIER_ENTRY_GRACE_FRAMES)).toBe(true);
    expect(rebuilds()).toBe(1);
  });
  it("the forced settleForEntry path ignores the grace window", async () => {
    const { a, rebuilds } = drawnBelow1x("pets_dog_lab");
    a.stampRetierClock(1000);
    expect(await a.retier(1100, 0, true)).toBe(true); // a pre-entry settle still rebuilds immediately
    expect(rebuilds()).toBe(1);
  });
  it("a later, earlier-frame stamp never shortens an open grace window", async () => {
    const { a, rebuilds } = drawnBelow1x("pets_dog_lab");
    a.stampRetierClock(1000);
    a.stampRetierClock(500); // stale stamp: the grace end must stay at 1000 + grace
    expect(await a.retier(1000 + RETIER_ENTRY_GRACE_FRAMES - 1)).toBe(false);
    expect(await a.retier(1000 + RETIER_ENTRY_GRACE_FRAMES + RETIER_FAST_GAP_FRAMES)).toBe(true);
    expect(rebuilds()).toBe(1);
  });
});

/**
 * ADR-860 (2): the Auto bench must not judge busy frames. ADR-859 released the sample hold at
 * entry, but the bench still collected from the heaviest seconds of the session (page-in and
 * terrain-build backlogs non-zero), so a demotion + applyQuality resize could land ~2.5-5 s
 * after entry on a device that plays fine once streaming settles. The renderer now flags
 * backlog-busy samples; the bench discards them (they neither burn the skip nor enter the
 * collection), while the governor still receives every sample as the sustained-slowness
 * backstop.
 */
describe("ADR-860 bench busy-frame blindness", () => {
  const detected = { klass: "mobile-high", name: "high", start: 2, ceiling: 3, remembered: false, reasons: [] };
  it("busy samples never reach the bench: no verdict, no collection, drops counted", () => {
    const seen: number[] = [];
    const q = new QualityController("auto");
    q.configure(detected, (median) => { seen.push(median); return 2; });
    for (let i = 0; i < 20; i++) q.feed(90, true); // 20 page-in-busy frames at 90 ms (the governor counts sub-30 fps frames double: ~3.2 s of its 5 s backstop)
    expect(seen).toHaveLength(0); // the bench never judged them
    expect(q.benchBusyDrops).toBe(20);
    expect(q.tier.name).toBe("high"); // no demotion from busy frames
    // the governor DID receive them (backstop alive): its EMA chased 90 ms
    expect(q.governor.ema).toBeGreaterThan(30);
    // clean frames: the bench still needs its full clean skip (30) + collection (120)
    for (let i = 0; i < 149; i++) q.feed(10);
    expect(seen).toHaveLength(0);
    q.feed(10);
    expect(seen).toEqual([10]); // judged on clean frames only: the median of the clean collection
  });
  it("clean slow frames still demote through the bench verdict", () => {
    const q = new QualityController("auto");
    q.configure(detected, (median) => (median > 25 ? 1 : 2)); // the deviceTier rule: median over 25 ms demotes one step
    for (let i = 0; i < 50; i++) q.feed(90, true); // busy: invisible to the bench
    for (let i = 0; i < 150; i++) q.feed(40); // clean but genuinely slow: skip 30 + collect 120, median 40
    expect(q.benchBusyDrops).toBe(50);
    expect(q.tier.name).toBe("medium"); // demoted — by the clean verdict (and/or the governor backstop), never by the busy frames
  });
  it("fixed presets never count busy drops and never bench", () => {
    const q = new QualityController("high");
    for (let i = 0; i < 200; i++) q.feed(40, true);
    expect(q.benchBusyDrops).toBe(0);
    expect(q.tier.name).toBe("high");
  });
  it("the renderer flags backlog-busy frames into the bench feed", () => {
    const src = readFileSync(new URL("../src/IsoRenderer.ts", import.meta.url), "utf8");
    expect(src).toContain("pageInBacklog");
    expect(src).toContain("this.quality.feed(dt * 1000, benchBusy)");
  });
});
