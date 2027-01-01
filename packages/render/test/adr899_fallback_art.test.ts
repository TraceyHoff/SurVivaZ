/**
 * ADR-899 slice 1+2: fallback never black + entry-time predicate.
 * Mechanism pinned here: an evicted/refused page zeroes its frame-table rows; terrain chunk
 * rows and the character body never checked residency, so the FS sampled texture (0,0,0)
 * alpha>=0.5 as opaque black over the coloured mesh (checkerboard when only an overlay page
 * was gone), and a TintMask bit over a zero mask read as a greyscale-white ghost.
 */
import { describe, expect, it } from "vitest";
import { AtlasManager, FrameBits, sideWindowHas } from "../src/assets/atlasManager.js";
import { SPRITE_GLSL } from "../src/sprites.js";
import { SPRITE_WGSL } from "../src/webgpu/spriteWgsl.js";
import { TileTerrain, TERRAIN_TILES_GLSL } from "../src/terrainTiles.js";
import { TERRAIN_TILES_WGSL } from "../src/webgpu/terrainTilesWgsl.js";
import { recordingGl } from "./webgpu/spriteGlRecorder.js";
import { terrainMap, TERRAIN_RECT, TILE_SURFACE } from "./webgpu/terrainGlRecorder.js";
import { DEFAULT_ISO } from "@engine/world";
import { isoZDepthFactor } from "../src/depth.js";

describe("ADR-899: degenerate frame rect discards (GLSL + WGSL twins)", () => {
  it("terrain FS discards a zeroed row unless a folded overlay covers it; sxOv guards its span", () => {
    expect(TERRAIN_TILES_GLSL.fs).toContain("if (ovc.a < 0.5 && (vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0)) discard;");
    expect(TERRAIN_TILES_GLSL.fs).toContain("if (span.x <= 0.0 || span.y <= 0.0) return vec4(0.0);");
    expect(TERRAIN_TILES_WGSL).toContain("if (ovc.a < 0.5 && (v.vRect.z - v.vRect.x <= 0.0 || v.vRect.w - v.vRect.y <= 0.0)) { discard; }");
    expect(TERRAIN_TILES_WGSL).toContain("if (span.x <= 0.0 || span.y <= 0.0) { return vec4f(0.0); }");
  });
  it("sprite FS discards a zeroed row (glass quad + blob shadow exempt); inRect reads empty", () => {
    expect(SPRITE_GLSL.fs).toContain("(vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0)");
    expect(SPRITE_GLSL.fs).toContain("float inRect(highp vec2 uv) { if (vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0) return 0.0;");
    expect(SPRITE_WGSL).toContain("(vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0)");
    expect(SPRITE_WGSL).toContain("fn inRect(uv: vec2f) -> f32 { if (vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0) { return 0.0; }");
  });
  it("CPU model of the discard: a zeroed row never produces an opaque black sample", () => {
    // The FS predicate, evaluated on the row writeFrames(clear) leaves behind.
    const discards = (r: [number, number, number, number], overlayAlpha: number): boolean =>
      overlayAlpha < 0.5 && (r[2] - r[0] <= 0 || r[3] - r[1] <= 0);
    expect(discards([0, 0, 0, 0], 0)).toBe(true); // evicted page: mesh/legacy underneath shows
    expect(discards([0, 0, 0, 0], 1)).toBe(false); // resident folded overlay still draws
    expect(discards([0.1, 0.1, 0.2, 0.2], 0)).toBe(false); // resident base untouched
  });
});

describe("ADR-899: side-window membership + writeFrames bit gate", () => {
  it("sideWindowHas covers both runs and excludes the gap/outside", () => {
    const one = { split: 11, off0: 2, off1: 2, count: 9 }; // layers 2..10
    expect(sideWindowHas(one, 2)).toBe(true); expect(sideWindowHas(one, 10)).toBe(true);
    expect(sideWindowHas(one, 1)).toBe(false); expect(sideWindowHas(one, 11)).toBe(false);
    const two = { split: 5, off0: 2, off1: 17, count: 3 + 4 }; // run0 2..4, run1 20..23
    expect(sideWindowHas(two, 4)).toBe(true); expect(sideWindowHas(two, 20)).toBe(true);
    expect(sideWindowHas(two, 23)).toBe(true); expect(sideWindowHas(two, 5)).toBe(false);
    expect(sideWindowHas(two, 19)).toBe(false); expect(sideWindowHas(two, 24)).toBe(false);
    expect(sideWindowHas({ split: 0, off0: 0, off1: 0, count: 0 }, 0)).toBe(false);
  });
  it("writeFrames sets the TintMask bit only inside the allocated tint window (+ diag counter)", () => {
    const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
    const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 160 }) as any;
    a.layerSize = 2048;
    const rt = (layer: number): any => ({
      key: "body_x", base: 0, count: 1, cols: 1, fw: 64, fh: 64, px: 0, py: 0, scale: 1, layer,
      emis: null, masks: { tintmask: {}, sheen: {} }, source: {},
    });
    a.sideWindows = {
      emis: { split: 0, off0: 0, off1: 0, count: 0 },
      sheen: { split: 3, off0: 0, off1: 0, count: 3 },
      sway: { split: 0, off0: 0, off1: 0, count: 0 },
      tint: { split: 3, off0: 0, off1: 0, count: 3 }, // layers 0..2 stored
    };
    const data = new Float32Array(8);
    a.writeFrames(rt(2), data, new Map());
    expect(data[7]! & FrameBits.TintMask).toBe(FrameBits.TintMask); // inside: bit set
    expect(data[7]! & FrameBits.Sheen).toBe(FrameBits.Sheen);
    expect(a.tintBitDropped).toBe(0);
    a.writeFrames(rt(7), data, new Map()); // outside both windows: bits clear, counted
    expect(data[7]! & FrameBits.TintMask).toBe(0);
    expect(data[7]! & FrameBits.Sheen).toBe(0);
    expect(a.tintBitDropped).toBe(1);
    expect(a.sideBitDropped).toBe(1);
  });
  it("groundEpoch bumps on ground frame writes/clears only", () => {
    const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
    const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 160 }) as any;
    a.layerSize = 2048; a.sideWindows = { emis: { split: 0, off0: 0, off1: 0, count: 0 }, sheen: { split: 0, off0: 0, off1: 0, count: 0 }, sway: { split: 0, off0: 0, off1: 0, count: 0 }, tint: { split: 0, off0: 0, off1: 0, count: 0 } };
    const rt = (key: string): any => ({ key, base: 0, count: 1, cols: 1, fw: 64, fh: 64, px: 0, py: 0, scale: 1, layer: 0, emis: null, masks: {}, source: {} });
    const data = new Float32Array(8);
    const e0 = a.groundEpoch;
    a.writeFrames(rt("gt_grass_summer"), data, new Map());
    a.writeFrames(rt("gt_snow_acc"), data, new Map(), true); // eviction clear also bumps
    a.writeFrames(rt("tile_grass"), data, new Map());
    a.writeFrames(rt("furniture"), data, new Map());
    expect(a.groundEpoch).toBe(e0 + 3);
  });
});

/** TileTerrain over the ADR-656 map with a residency-controlled stub atlas.
 *  Ground ids: 10 = primary (base/water/ice), 20 = edge/shore/overlay, 30 = side;
 *  legacy tile_* ids >= 900. animEntries first = id*3, so a row's entry names its page. */
function terrainWithMissing(missing: ReadonlySet<number>) {
  const { gl } = recordingGl();
  const t = new TileTerrain(gl, { ...DEFAULT_ISO }, isoZDepthFactor(DEFAULT_ISO));
  (t as unknown as { prog: { u: unknown } }).prog.u = new Proxy({}, { get: (_x, k: string) => ({ __n: `u:${k}` }) });
  const ground = {
    id: (k: string): number => (k.includes("_side") ? 30 : /_edge_|_shore|leaves|sx_|snowacc|_ff_|decal/.test(k) ? 20 : 10),
    pageSprites: () => [],
  };
  Object.assign(t, { ground: () => ground, groundMode: () => 1 });
  t.season = [0.3, 0.2, 0.1, 0.4]; t.prewarm = false; t.artMode = 1;
  const atlas = {
    registry: { ids: { sprites: { tryId: (k: string) => 900 + (k.length % 50), id: (k: string) => 900 + (k.length % 50) } } },
    animEntries: (id: number) => ({ first: id * 3, count: 1, fps: 0, ax: 34, ay: 18, h: 52, w: 68 }),
    spriteResident: (id: number) => !missing.has(id),
    version: 3, groundEpoch: 7, tex: { __n: "AtlasTex" }, frameTex: { __n: "FrameTex" },
    releaseSprite: () => {}, retainSprite: () => {}, pageInfo: () => ({ state: "resident" }), streamNear: () => {}, markUsed: () => {},
  } as never;
  const map = terrainMap();
  const draws = t.tileDraws(map, atlas, TERRAIN_RECT, TILE_SURFACE, undefined);
  const rows: { entry: number; mode: number; fold1: number; fold2: number }[] = [];
  for (const d of draws) for (let o = 0; o < d.rows!.length; o += 16)
    rows.push({ entry: d.rows![o + 3]!, mode: d.rows![o + 11]!, fold1: d.rows![o + 5]!, fold2: d.rows![o + 7]! });
  return rows;
}

describe("ADR-899: TileTerrain per-layer residency gate", () => {
  it("all resident: gt rows draw (mode 1/2), no legacy", () => {
    const rows = terrainWithMissing(new Set());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.mode === 1 || r.mode === 2)).toBe(true);
  });
  it("gt base missing: every tile falls back to the legacy tile_* row (mode 0), no gt row refs the dead page", () => {
    const rows = terrainWithMissing(new Set([10]));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.mode === 0)).toBe(true);
    expect(rows.every((r) => r.entry >= 900 * 3)).toBe(true);
  });
  it("overlay/side missing: base rows stay, no row (or folded entry) references a non-resident page", () => {
    const rows = terrainWithMissing(new Set([20, 30]));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.mode === 1)).toBe(true); // bases still draw
    for (const r of rows) {
      expect([20 * 3, 30 * 3]).not.toContain(r.entry);
      if (r.fold1) expect([20 * 3 + 1, 30 * 3 + 1]).not.toContain(r.fold1);
      if (r.fold2) expect([20 * 3 + 1, 30 * 3 + 1]).not.toContain(r.fold2);
    }
  });
  it("legacy page missing too: no row at all (the coloured mesh shows, never black)", () => {
    const missing = new Set<number>([10, 20, 30]);
    for (let i = 900; i < 950; i++) missing.add(i);
    expect(terrainWithMissing(missing)).toHaveLength(0);
  });
});

describe("ADR-899: needsRetier narrowing (cold + unpinned fidelity + empty-drawn plan)", () => {
  function am(): any {
    const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0 } as never;
    const a = new AtlasManager(gl, { registerLoader: () => {} } as never, { textureBudgetMB: 160 }) as any;
    a.coldDownscale = 0.25; a.downscale = 0.5; a.registry = {};
    a.rebuild = async () => {};
    return a;
  }
  const rt = (key: string, cold = false): any => ({ key, img: { width: 512, height: 512 }, emis: null, masks: {}, scale: 1, cold });

  it("hot non-fidelity after a non-empty-drawn plan does not re-ask; after an empty-drawn plan it does", () => {
    const a = am(); a.atlases = [rt("furniture")]; a.recentlyUsed.add("furniture");
    a.plannedUsedEmpty = true; // boot plan, nothing drawn: first settle may raise the hot scale
    expect(a.needsRetier).toBe(true);
    a.plannedUsedEmpty = false; // seeded / settled plan already informed by the drawn set
    expect(a.needsRetier).toBe(false);
  });
  it("cold drawn and unpinned fidelity stay liftable after a non-empty-drawn plan", () => {
    const a = am(); a.atlases = [rt("furniture", true), rt("nature_critters_a")];
    a.plannedUsedEmpty = false;
    a.recentlyUsed.add("furniture");
    expect(a.needsRetier).toBe(true); // cold -> hot
    a.atlases[0].cold = false; a.recentlyUsed.clear(); a.recentlyUsed.add("nature_critters_a");
    expect(a.needsRetier).toBe(true); // fidelity pin tier is drawn-set-driven
    a.pinnedKeys.add("nature_critters_a"); // pinned reads scale 1: nothing to lift
    expect(a.needsRetier).toBe(false);
  });
  it("futility is recorded against the landed fit even when the signature moved", async () => {
    const a = am(); a.atlases = [rt("nature_critters_a")]; a.plannedUsedEmpty = false;
    a.recentlyUsed.add("nature_critters_a");
    a.rebuild = async () => { a.downscale = 0.25; }; // plan moved h, lifted nothing
    expect(await a.retier(10000, 0, true)).toBe(true);
    expect(a.retierStats.futile).toBe(1);
    expect(a.needsRetier).toBe(false); // same landed fit: no second rebuild for the next sheet
    a.atlases.push(rt("nature_critters_b")); a.recentlyUsed.add("nature_critters_b");
    expect(a.needsRetier).toBe(false); // next fidelity sheet under the landed futile fit: still no
    a.textureBudgetMB = 192; // fit moved again: door reopens
    expect(a.needsRetier).toBe(true);
  });
  it("settle stats record calls, rebuilds, ms and trigger; pre-marked ids plan the settle", async () => {
    const a = am(); a.atlases = [rt("furniture"), rt("nature_bushes")];
    a.sprites = [{ atlasIdx: 0 }, { atlasIdx: 1 }]; a.usedMark = new Uint8Array(2);
    a.plannedUsedEmpty = true;
    expect(await a.settleForEntry([1], 20)).toBe(true); // nature_bushes pre-marked used
    expect(a.recentlyUsed.has("nature_bushes")).toBe(true);
    expect(a.settleStats.calls).toBe(1);
    expect(a.settleStats.rebuilds).toBe(1);
    expect(a.settleStats.triggerLast).toBe("atlas-hot");
    expect(a.settleStats.triggers["atlas-hot"]).toBe(1);
    expect(a.settleStats.msLast).toBeGreaterThanOrEqual(0);
    a.plannedUsedEmpty = false; // the settle's plan was informed: no second settle rebuild
    expect(await a.settleForEntry([1], 30)).toBe(false);
    expect(a.settleStats.triggerLast).toBe("none");
    expect(a.settleStats.calls).toBe(2);
  });
});
