/**
 * ADR-921: streamed page frame-table rows must match the slot that holds the page.
 * A stale layer/slot, or a non-resident page whose rows were not zeroed, is counted and repaired.
 */
import { describe, expect, it } from "vitest";
import { AtlasManager } from "../src/assets/atlasManager.js";
import { PageLRU } from "../src/gl/vram.js";

function mgr(): any {
  const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
  const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 256 }) as any;
  a.layerSize = 2048;
  a.sideWindows = { emis: { split: 0, off0: 0, off1: 0, count: 0 }, sheen: { split: 0, off0: 0, off1: 0, count: 0 }, sway: { split: 0, off0: 0, off1: 0, count: 0 }, tint: { split: 0, off0: 0, off1: 0, count: 0 } };
  a.tintRowMap = new Map();
  a.tableRowDirty = new Uint8Array(8);
  a.tableDirty0 = -1; a.tableDirty1 = -1;
  a.palTable = new Float32Array(0);
  return a;
}

describe("ADR-921: streamed page mapping audit", () => {
  it("clears a non-resident streamed page whose frame rows were left populated", () => {
    const a = mgr();
    const lru = new PageLRU<string>(2, 0);
    a.pools = [{ cls: "stream", lru, first: 11, perLayer: 4, cols: 2, pw: 1024, ph: 1024, k: 1 }];
    const page = { key: "fx_fish", base: 0, count: 2, cols: 8, fw: 64, fh: 32, px: 0, py: 0, scale: 1, layer: 4, emis: null, masks: {}, source: {}, lazy: { state: 0, pool: 0, w1: 512, h1: 256 } };
    a.atlases = [page];
    a.table = new Float32Array(16);
    // stale rows: still describe layer 4 (gt_waterfall's layer) with a non-zero size
    for (let f = 0; f < 2; f++) { const o = f * 8; a.table[o] = 0.1; a.table[o + 2] = 0.2; a.table[o + 4] = 256; a.table[o + 5] = 352; a.table[o + 6] = 4; }
    a.auditPageMappings();
    expect(a.pageMapMismatches).toBe(1);
    expect(a.pageMapRepairs).toBe(1);
    expect(a.table[4]).toBe(0);
    expect(a.table[6]).toBe(0);
    expect(page.layer).toBe(-1);
  });

  it("rewrites a resident streamed page whose table layer no longer matches its slot", () => {
    const a = mgr();
    const lru = new PageLRU<string>(4, 0);
    lru.allocate("swim_animals", 1, 1);
    a.pools = [{ cls: "stream", lru, first: 11, perLayer: 4, cols: 2, pw: 1024, ph: 1024, k: 1 }];
    const slot = lru.slotOf("swim_animals");
    const layer = 11 + Math.floor(slot / 4);
    const page = { key: "swim_animals", base: 0, count: 1, cols: 1, fw: 32, fh: 32, px: 0, py: 0, scale: 1, layer: 4, emis: null, masks: {}, source: {}, lazy: { state: 2, pool: 0, w1: 512, h1: 584 } };
    a.atlases = [page];
    a.table = new Float32Array(8);
    a.table[0] = 0.1; a.table[2] = 0.2; a.table[4] = 30; a.table[5] = 29; a.table[6] = 4;
    a.auditPageMappings();
    expect(a.pageMapMismatches).toBe(1);
    expect(page.layer).toBe(layer);
    expect(a.table[6]).toBe(layer);
    expect(a.pageMapGeneration).toBe(1);
  });

  it("leaves a correctly mapped resident page and a zeroed missing page alone", () => {
    const a = mgr();
    const lru = new PageLRU<string>(4, 0);
    lru.allocate("fx_fishing", 1, 1);
    a.pools = [{ cls: "stream", lru, first: 11, perLayer: 4, cols: 2, pw: 1024, ph: 1024, k: 1 }];
    const slot = lru.slotOf("fx_fishing");
    const layer = 11 + Math.floor(slot / 4);
    const si = slot % 4;
    const px = (si % 2) * 1024, py = Math.floor(si / 2) * 1024;
    const good = { key: "fx_fishing", base: 0, count: 1, cols: 8, fw: 64, fh: 32, px, py, scale: 1, layer, emis: null, masks: {}, source: {}, lazy: { state: 2, pool: 0, w1: 512, h1: 128 } };
    const missing = { key: "swim_pets", base: 1, count: 1, cols: 1, fw: 32, fh: 32, px: 0, py: 0, scale: 1, layer: -1, emis: null, masks: {}, source: {}, lazy: { state: 0, pool: 0, w1: 640, h1: 768 } };
    a.atlases = [good, missing];
    a.table = new Float32Array(16);
    a.writeFrames(good, a.table, a.tintRowMap);
    a.auditPageMappings();
    expect(a.pageMapMismatches ?? 0).toBe(0);
    expect(a.table[6]).toBe(layer);
  });
});
