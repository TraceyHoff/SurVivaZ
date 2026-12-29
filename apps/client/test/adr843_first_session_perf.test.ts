import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AssetRegistry, loadManifest } from "@engine/assets";
import { atlasPoolSets, AtlasManager, CharacterPreview2D } from "@engine/render";
import { shouldUpgradePreviewToWebGL } from "../src/character-creator.js";
import { createPaletteWorkerPool, PALETTE_IDLE_MS, type PaletteWorkerLike } from "../src/palette-parallel.js";
import { releaseSurveyPool } from "../src/survey-parallel.js";

describe("ADR-843: first-session New World mobile performance & teardown", () => {
  it("atlasPoolSets({ characterOnly: true }) retires all non-character atlases", () => {
    const { registry: reg } = loadManifest({ version: 1,
      atlases: [
        { key: "body_male", image: "body_male.png", frameW: 64, frameH: 64, columns: 4, rows: 4 },
        { key: "wear_hat", image: "wear_hat.png", frameW: 64, frameH: 64, columns: 4, rows: 4 },
        { key: "terrain_grass", image: "terrain_grass.png", frameW: 64, frameH: 64, columns: 4, rows: 4 },
        { key: "prop_tree", image: "prop_tree.png", frameW: 64, frameH: 64, columns: 4, rows: 4 },
      ],
      sprites: [
        { key: "body_male", category: "character", atlas: "body_male", animations: { idle: { frames: [0], fps: 1 } } },
        { key: "hat_cap", category: "character", atlas: "wear_hat", animations: { idle: { frames: [0], fps: 1 } } },
        { key: "grass_0", category: "tile", atlas: "terrain_grass", animations: { idle: { frames: [0], fps: 1 } } },
        { key: "tree_oak", category: "resource", atlas: "prop_tree", animations: { idle: { frames: [0], fps: 1 } } },
      ],
    } as never);
    const hatId = [...reg.allSprites()].find((s) => s.key === "hat_cap")!.id;
    (reg as unknown as { cosmetics: unknown }).cosmetics = { size: 1, bySlot: (s: string) => (s === "hat" ? [{ sprite: hatId }] : []) };
    const sources = new Map([
      ["body_male", { url: "body_male.png" }],
      ["wear_hat", { url: "wear_hat.png" }],
      ["terrain_grass", { url: "terrain_grass.png" }],
      ["prop_tree", { url: "prop_tree.png" }],
    ]);
    const sets = atlasPoolSets(reg, sources, {
      streamWearables: true, streamVehicles: true, streamBuildingTiers: true,
      streamSheets: true, residentCreatures: true, ktx2: false, deferLate: true,
      characterOnly: true,
    });
    expect(sets.bodyPages.has("body_male")).toBe(true);
    expect(sets.lazyKeys.has("wear_hat")).toBe(true);
    expect(sets.retired.has("terrain_grass")).toBe(true);
    expect(sets.retired.has("prop_tree")).toBe(true);
    expect(sets.retired.has("body_male")).toBe(false);
    expect(sets.retired.has("wear_hat")).toBe(false);
    expect(sets.vehKeys.size).toBe(0);
    expect(sets.bldKeys.size).toBe(0);
    expect(sets.streamKeys.size).toBe(0);
    expect(sets.zombieKeys.size).toBe(0);
    expect(sets.deferredKeys.size).toBe(0);
  });

  it("AtlasManager.dispose() deletes all allocated textures including masks, poolTex, tintTex, and palette textures", () => {
    const deleted: unknown[] = [];
    const gl = { getParameter: () => 2048, getExtension: () => null, deleteTexture: (t: unknown) => deleted.push(t) } as unknown as WebGL2RenderingContext;
    const am = new AtlasManager(gl as never, { registerLoader: () => {}, release: () => {} } as never);
    const raw = am as unknown as Record<string, unknown>;
    const t1 = { id: "tex" }, t2 = { id: "emis" }, t3 = { id: "frame" },
      t4 = { id: "sheen" }, t5 = { id: "sway" }, t6 = { id: "tintMask" },
      t7 = { id: "pool" }, t8 = { id: "tint" },
      p1 = { id: "palIdx" }, p2 = { id: "palLut" }, p3 = { id: "palMid" };
    raw["tex"] = t1; raw["emisTex"] = t2; raw["frameTex"] = t3;
    raw["sheenTex"] = t4; raw["swayTex"] = t5; raw["tintMaskTex"] = t6;
    raw["poolTex"] = t7; raw["tintTex"] = t8;
    (raw["palTex"] as Map<string, unknown>).set("wear", { indexTex: p1, paletteTex: p2, midTex: p3, bpi: 1, slots: 4, pw: 64, ph: 64 });
    am.dispose();
    for (const t of [t1, t2, t3, t4, t5, t6, t7, t8, p1, p2, p3]) {
      expect(deleted).toContain(t);
    }
    expect(raw["tex"]).toBeNull();
    expect(raw["poolTex"]).toBeNull();
    expect(raw["tintMaskTex"]).toBeNull();
    expect((raw["palTex"] as Map<string, unknown>).size).toBe(0);
  });

  it("CharacterPreview2D.dispose() zeroes backing store and clears cached tinted canvases", () => {
    const cv = { width: 336, height: 432, style: { width: "", height: "" } } as unknown as HTMLCanvasElement;
    const reg = {} as unknown as AssetRegistry;
    const pv = new CharacterPreview2D(cv, {
      registry: reg,
      binding: { resolve: () => [] } as never,
      appearance: { bodyType: 0, skinTone: 0, parts: [], primary: [], secondary: [] },
    });
    const fakeTinted = { width: 64, height: 64 } as unknown as HTMLCanvasElement;
    (pv as unknown as { tinted: Map<string, HTMLCanvasElement> }).tinted.set("k", fakeTinted);
    pv.dispose();
    expect(cv.width).toBe(0);
    expect(cv.height).toBe(0);
    expect(fakeTinted.width).toBe(0);
    expect(fakeTinted.height).toBe(0);
    expect((pv as unknown as { tinted: Map<string, HTMLCanvasElement> }).tinted.size).toBe(0);
  });

  it("shouldUpgradePreviewToWebGL skips redundant WebGL2 upgrade on coarse-pointer phones only", () => {
    expect(shouldUpgradePreviewToWebGL(undefined)).toBe(true);
    const phone = { innerWidth: 412, innerHeight: 915, matchMedia: () => ({ matches: true }) } as unknown as Window;
    const pc = { innerWidth: 1280, innerHeight: 800, matchMedia: () => ({ matches: false }) } as unknown as Window;
    const xbox = { innerWidth: 1920, innerHeight: 1080, matchMedia: () => ({ matches: false }) } as unknown as Window;
    const tablet = { innerWidth: 820, innerHeight: 1180, matchMedia: () => ({ matches: true }) } as unknown as Window;
    expect(shouldUpgradePreviewToWebGL(phone)).toBe(false);
    expect(shouldUpgradePreviewToWebGL(pc)).toBe(true);
    expect(shouldUpgradePreviewToWebGL(xbox)).toBe(true);
    expect(shouldUpgradePreviewToWebGL(tablet)).toBe(true);
  });

  it("palette worker pool retires idle workers after idleMs and recreates lazily", async () => {
    expect(PALETTE_IDLE_MS).toBeGreaterThan(0);
    let created = 0, terminated = 0, closed = 0;
    const makeWorker = (): PaletteWorkerLike => {
      created++;
      const w: PaletteWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          // ADR-849: like the real worker — a close request is acked, not answered as a job.
          if ((msg as { type?: string }).type === "close") { queueMicrotask(() => { closed++; w.onmessage?.({ data: { type: "closed" } }); }); return; }
          queueMicrotask(() => w.onmessage?.({ data: { id: (msg as { id: number }).id, data: null } }));
        },
        terminate() { terminated++; },
      };
      return w;
    };
    const pool = createPaletteWorkerPool({ size: 2, idleMs: 25, createWorker: makeWorker })!;
    expect(pool).toBeDefined();
    await pool.encode({} as ImageBitmap, 64, 64);
    expect(created).toBe(1);
    expect(terminated).toBe(0);
    await new Promise((r) => setTimeout(r, 60));
    // ADR-849: the idle worker closed ITSELF (graceful retire) — terminate() was never called.
    expect(closed).toBe(1);
    expect(terminated).toBe(0);
    // Recreates lazily on next encode
    await pool.encode({} as ImageBitmap, 64, 64);
    expect(created).toBe(2);
    pool.terminate();
    expect(terminated).toBe(1);
  });

  it("releaseSurveyPool() is safe to call when no pool has been created", () => {
    expect(() => releaseSurveyPool()).not.toThrow();
  });

  it("source guards: view.ts loses WebGL2 probe context & stays prefetch-paused; main.ts stamps retier clock & releases survey pool", () => {
    const viewSrc = readFileSync(resolve(__dirname, "../src/view.ts"), "utf8");
    const mainSrc = readFileSync(resolve(__dirname, "../src/main.ts"), "utf8");
    expect(viewSrc).toContain('getExtension("WEBGL_lose_context")?.loseContext()');
    expect(viewSrc).not.toContain("setPrefetchPaused(false)");
    expect(mainSrc).toContain("releaseSurveyPool()");
    expect(mainSrc).toContain("if (!reshown) { stampRetierClock(); sendIntent(readyIntent()); diag?.markReady(); }"); // ADR-896 ready marker
  });
});
