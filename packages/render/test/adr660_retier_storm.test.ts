import { describe, expect, it } from "vitest";
import { AtlasManager, RETIER_CONFIRM, RETIER_FAST_GAP_FRAMES, RETIER_MIN_GAP_FRAMES } from "../src/assets/atlasManager.js";

/**
 * ADR-660: the in-game re-tier storm. Measured (headless, real registry): standing still at a 160 MB budget,
 * layoutVersion went 3 -> 10 in ~100 s — every critter species that wandered into view took the ADR-574 fast
 * path into a FULL atlas rebuild (frame held while it swapped) that could not lift it (the same losing plan),
 * then the next species did the same. At the phone budget the boot plan (nothing drawn yet: all 271 resident
 * atlases hot, x0.25) was re-planned by the first in-game re-tier right after entry: a held frame and a
 * whole-screen resolution change. Pinned here: futile re-tiers stop, the fast path coalesces, and the entry
 * settle runs the due re-tier before the loading screen lifts.
 */
function am(): any {
  const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
  const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 160 }) as any;
  a.atlases = []; a.coldDownscale = 0.25; a.downscale = 0.5; a.registry = {};
  return a;
}
const rt = (key: string, cold = false): any => ({ key, img: { width: 512, height: 512 }, emis: null, masks: {}, scale: 1, cold });
/** Rebuild stub: `lift(a)` decides each atlas's tier after the rebuild (default: the plan changes nothing). */
function withAtlases(keys: string[], opts: { lift?: (a: any) => void } = {}): { a: any; rebuilds: () => number } {
  const a = am(); a.atlases = keys.map((k) => rt(k));
  let n = 0; a.rebuild = async () => { n++; for (const x of a.atlases) opts.lift?.(x); };
  return { a, rebuilds: () => n };
}

describe("ADR-660: futile re-tiers stop", () => {
  it("20 critter species walking into view one by one: one futile rebuild, not 20 (the measured loop)", async () => {
    const species = Array.from({ length: 20 }, (_, i) => `nature_critters_b_${16 + i}x32`);
    const { a, rebuilds } = withAtlases(species);
    let frame = 0;
    for (const k of species) {
      a.recentlyUsed.add(k); // the species is drawn (hot, x0.5: below 1x)
      for (let f = 0; f < 600; f += 30) { frame += 30; await a.retier(frame); } // IsoRenderer checks every 30 frames
    }
    expect(rebuilds()).toBe(1);
    expect(a.retierStats).toMatchObject({ runs: 1, futile: 1 });
    expect(a.needsRetier).toBe(false);
  });
  it("a productive re-tier keeps the door open: the next drawn sheet still re-tiers", async () => {
    const { a, rebuilds } = withAtlases(["animals_medium", "pets_owl"], { lift: (x) => { if (a.recentlyUsed.has(x.key)) a.pinnedKeys.add(x.key); } });
    a.recentlyUsed.add("animals_medium");
    expect(await a.retier(RETIER_FAST_GAP_FRAMES)).toBe(true);
    expect(a.retierStats.futile).toBe(0);
    a.recentlyUsed.add("pets_owl");
    expect(a.needsRetier).toBe(true);
    expect(await a.retier(2 * RETIER_FAST_GAP_FRAMES)).toBe(true);
    expect(rebuilds()).toBe(2);
  });
  it("ADR-901: cold drawn sheets batch after a futile fit (one sheet no longer re-arms a rebuild; eight do)", async () => {
    const coldKeys = Array.from({ length: 8 }, (_, i) => `cold_sheet_${i}`);
    const { a } = withAtlases(["nature_critters_a", ...coldKeys]);
    a.recentlyUsed.add("nature_critters_a");
    await a.retier(RETIER_FAST_GAP_FRAMES); // futile: x0.5 stays x0.5
    expect(a.retierStats.futile).toBe(1);
    a.atlases[1].cold = true; a.recentlyUsed.add(coldKeys[0]); // one drawn cold at x0.25 < hot x0.5
    expect(a.needsRetier).toBe(false); // ADR-901 batch gate (was: immediately liftable)
    for (let i = 1; i < 8; i++) { a.atlases[1 + i].cold = true; a.recentlyUsed.add(coldKeys[i]); }
    expect(a.needsRetier).toBe(true); // batch of 8 cold candidates re-opens the rebuild
  });
  it("a changed fit (budget or either scale) reopens hot sheets", async () => {
    const { a } = withAtlases(["nature_critters_a", "nature_critters_b"]);
    a.recentlyUsed.add("nature_critters_a");
    await a.retier(RETIER_FAST_GAP_FRAMES);
    a.recentlyUsed.add("nature_critters_b");
    expect(a.needsRetier).toBe(false);
    a.downscale = 0.25; // another rebuild (fallback ladder, zoom, wear merge) moved the plan
    expect(a.needsRetier).toBe(true);
  });
});

describe("ADR-660: the fast path coalesces", () => {
  it("a creature drawn right after a re-tier waits RETIER_FAST_GAP_FRAMES (no confirms), not the 1800-frame gap", async () => {
    const { a, rebuilds } = withAtlases(["pets_dog_lab"], { lift: () => {} });
    a.recentlyUsed.add("pets_dog_lab"); a.retierAt = 1000;
    expect(await a.retier(1000 + RETIER_FAST_GAP_FRAMES - 30)).toBe(false);
    expect(await a.retier(1000 + RETIER_FAST_GAP_FRAMES)).toBe(true);
    expect(rebuilds()).toBe(1);
    expect(RETIER_FAST_GAP_FRAMES).toBeLessThan(RETIER_MIN_GAP_FRAMES);
  });
  it("ordinary atlases keep the ADR-190 hysteresis exactly", async () => {
    const { a, rebuilds } = withAtlases(["furniture"]);
    a.recentlyUsed.add("furniture");
    for (let i = 0; i < RETIER_CONFIRM - 1; i++) expect(await a.retier(30 * (i + 1))).toBe(false);
    expect(await a.retier(30 * RETIER_CONFIRM)).toBe(true);
    expect(rebuilds()).toBe(1);
  });
});

describe("ADR-660: settleForEntry (pre-entry re-tier)", () => {
  it("marks the view's sprites used and re-tiers at once — no confirms, no gap", async () => {
    const { a, rebuilds } = withAtlases(["furniture", "nature_bushes"]);
    a.sprites = [{ atlasIdx: 0 }, { atlasIdx: 1 }]; a.usedMark = new Uint8Array(2); a.retierAt = 10;
    expect(a.needsRetier).toBe(false);
    expect(await a.settleForEntry([1], 20)).toBe(true);
    expect(a.recentlyUsed.has("nature_bushes")).toBe(true);
    expect(rebuilds()).toBe(1);
    expect(a.retierStats.entry).toBe(1);
    expect(a.retierAt).toBe(20); // the caller's clock: the in-game gap counts from the settle
  });
  it("a re-tier already running (started during character creation) is awaited, not raced", async () => {
    const { a } = withAtlases(["furniture", "nature_bushes"]);
    let release!: () => void; let swapped = false;
    a.rebuild = () => new Promise<void>((r) => { release = () => { swapped = true; r(); }; });
    a.sprites = [{ atlasIdx: 0 }, { atlasIdx: 1 }]; a.usedMark = new Uint8Array(2);
    const bg = a.settleForEntry([1], 20); // the build screen's background settle
    await Promise.resolve();
    expect(a.retierRunning).toBe(true);
    let entered = false;
    const entry = a.settleForEntry([], 30).then((ran: boolean) => { entered = true; return ran; });
    await new Promise((r) => setTimeout(r, 10));
    expect(entered).toBe(false); // entry waits for the in-flight rebuild
    release();
    expect(await entry).toBe(true); expect(swapped).toBe(true);
    await bg;
    expect(a.retierRunning).toBe(false);
    expect(a.retierStats.entry).toBe(1); // one rebuild, not two
  });
  it("is a no-op when nothing is due", async () => {
    const { a, rebuilds } = withAtlases(["furniture"]);
    a.downscale = 1; a.coldDownscale = 1;
    a.recentlyUsed.add("furniture");
    expect(await a.settleForEntry([], 5)).toBe(false);
    expect(rebuilds()).toBe(0);
  });
});
