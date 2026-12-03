import { describe, expect, it } from "vitest";
import { AtlasManager, PALETTE_POOLS_ENABLED, PALETTE_POOL_BPI } from "../src/assets/atlasManager.js";

/**
 * ADR-647 stage A: the palette PLAN. Character pools (body/wear) plan palette storage; every
 * other pool keeps today's plan, and with the flag off nothing changes at all. The art basis is
 * measured, not assumed: wear pages <= 68 unique colours at 1x and @2x, body <= 625 (spike,
 * 2026-12-03) — PALETTE_POOL_BPI pins wear=1 byte, body=2 bytes per texel.
 */
function am(budget: number, palette: boolean, extractor = true): any {
  const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
  // an injected extractor declares the embedder can feed palette encoding (stage D capability gate)
  const opts = extractor ? { textureBudgetMB: budget, palettePixels: async () => null } : { textureBudgetMB: budget };
  const a = new AtlasManager(gl, { registerLoader: () => {} } as never, opts) as any;
  a.atlases = []; a.coldDownscale = 1; a.downscale = 1; a.palettePools = palette; a.layerSize = 2048;
  return a;
}
const pool = (cls: string, first: number, layers = 1) => ({
  cls, first, layers, k: 1, sw: 1024, sh: 1024, pw: 1024, ph: 1024, cols: 2, perLayer: 4,
  slotBytes: 1024 * 1024 * 4 * (4 / 3), lru: { has: () => false }, tint: false, emis: false,
});

describe("ADR-647 palette plan", () => {
  it("the flag ships ON (stage D: upload + shader landed and gated) and the bpi table is the measured one", () => {
    expect(PALETTE_POOLS_ENABLED).toBe(true);
    expect(PALETTE_POOL_BPI).toEqual({ wear: 1, body: 2 });
  });

  it("flag off: planOwn is exactly today's (char pools in the tail on a phone budget, none on desktop)", () => {
    const a = am(256, false); a.layers = 4; a.pools = [pool("body", 1), pool("wear", 2), pool("veh", 3)];
    a.planOwn();
    for (const p of a.pools) { expect(p.own).toBeDefined(); expect(p.own.palette).toBeUndefined(); }
    const d = am(768, false); d.layers = 4; d.pools = [pool("body", 1), pool("wear", 2), pool("veh", 3)];
    d.planOwn();
    expect(d.pools[0].own).toBeUndefined(); expect(d.pools[1].own).toBeUndefined(); // lossless: main array
    expect(d.pools[2].own).toBeDefined();
  });

  it("flag on, phone budget: body/wear plan palette (2 / 1 bytes per texel), vehicles keep the tail", () => {
    const a = am(256, true); Object.defineProperty(a, "ktx2Target", { value: "astc" });
    a.layers = 4; a.pools = [pool("body", 1), pool("wear", 2), pool("veh", 3)];
    const slotBefore = a.pools.map((p: any) => p.slotBytes);
    a.planOwn();
    expect(a.pools[0].own.palette).toBe(2); expect(a.pools[1].own.palette).toBe(1);
    expect(a.pools[2].own).toBeDefined(); expect(a.pools[2].own.palette).toBeUndefined();
    // palette slots cost less than the RGBA chain they replace
    expect(a.pools[0].slotBytes).toBeLessThan(slotBefore[0]);
    expect(a.pools[1].slotBytes).toBeLessThan(slotBefore[1]);
    // per-layer accounting: palette layer bytes are below the RGBA8 layer+chain for both pools
    const rgbaLayer = Math.floor(2048 * 2048 * 4 * (4 / 3));
    expect(a.ownLayerBytes(a.pools[0].own)).toBeLessThan(rgbaLayer);
    expect(a.ownLayerBytes(a.pools[1].own)).toBeLessThan(rgbaLayer);
    expect(a.ownLayerBytes(a.pools[1].own)).toBeLessThan(a.ownLayerBytes(a.pools[0].own)); // 8-bit wear < wide body
  });

  it("flag on, desktop budget: char pools leave the main array for palette; vehicles unchanged", () => {
    const d = am(768, true); d.layers = 4; d.pools = [pool("body", 1), pool("wear", 2), pool("veh", 3)];
    d.planOwn();
    expect(d.pools[0].own.palette).toBe(2); expect(d.pools[1].own.palette).toBe(1);
    expect(d.pools[2].own.palette).toBeUndefined();
  });

  it("stage D capability gate: no pixel readback available -> char pools keep the previous storage even with the flag on", () => {
    const a = am(256, true, false); // no injected extractor; Node has no OffscreenCanvas, so the probe fails
    a.layers = 4; a.pools = [pool("body", 1), pool("wear", 2), pool("veh", 3)];
    a.planOwn();
    for (const p of a.pools) { expect(p.own).toBeDefined(); expect(p.own.palette).toBeUndefined(); }
  });

  it("a non-contiguous layer layout plans NO own storage at all (today's fallback, palette included)", () => {
    const a = am(256, true); a.layers = 6; a.pools = [pool("body", 1), pool("wear", 3), pool("veh", 4)]; // gap at layer 2
    a.planOwn();
    for (const p of a.pools) expect(p.own).toBeUndefined();
  });
});
