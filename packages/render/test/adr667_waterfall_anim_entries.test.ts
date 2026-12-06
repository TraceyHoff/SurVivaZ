import { describe, expect, it } from "vitest";
import { loadManifest, mergeManifests, type AssetRegistry } from "@engine/assets";
import { PACK_DIR, readManifestJson } from "@engine/assets/node";
import { AtlasManager, addDirFrameRects, buildSpriteTables } from "../src/assets/atlasManager.js";

/**
 * ADR-667: Art's waterfall tiles (ADR-389, page gt_waterfall) are rect-packed dirFrames on a 1x1-grid page.
 * animEntries() — the terrain path for WebGL2 (TileTerrain) and WebGPU (ADR-656 reuses the same rows) — read
 * frame 0 of the grid instead, i.e. the WHOLE 256x352 page for every waterfall key, and the next table entries
 * as its "animation", so falls drew page soup instead of the lip / sheet / pool tiles. It must now return each
 * key's own packed frame (rect size + rect anchor) exactly as resolve() (the Canvas2D/sprite path) does.
 */
const reg: AssetRegistry = loadManifest(mergeManifests([{ name: "pack", manifest: readManifestJson(PACK_DIR + "manifest.json") }] as never).manifest).registry;
/** AtlasManager without GL, its tables built by the same helpers rebuild() uses (rect entries + sprite tables). */
function tables(r: AssetRegistry): AtlasManager {
  const am = Object.create(AtlasManager.prototype) as any;
  const list: any[] = [...r.atlases.values()].sort((a, b) => a.id - b.id).map((a) => ({ key: a.key, id: a.id, source: { url: a.key }, base: 0, count: a.columns * a.rows, fw: a.frameW, fh: a.frameH, cols: a.columns }));
  addDirFrameRects(r, list); let base = 0; for (const a of list) { a.base = base; base += a.count; }
  am.atlases = list; am.sprites = buildSpriteTables(r, list);
  return am as AtlasManager;
}
const out = () => ({ entry: 0, w: 0, h: 0, ax: 0, ay: 0, hasDamageFrames: false, flipX: false, sprite: -1, frame: -1, anim: "", atlas: -1, dfi: -1 }) as any;

describe("ADR-667 waterfall tiles reach the terrain path", () => {
  const keys = ["lip", "sheet_1", "sheet_2", "pool"].flatMap((p) => ["px", "nx"].map((d) => `gt_waterfall_${p}_${d}`));
  it("every waterfall key resolves to its own packed frame, not the whole page", () => {
    const am = tables(reg); const firsts = new Set<number>();
    for (const k of keys) {
      const id = reg.ids.sprites.tryId(k); expect(id, k).toBeDefined(); const s = reg.sprite(id!);
      const an = s!.animList[0]!; expect(an.dirFrames, `${k} is rect-packed`).toBeTruthy();
      const page = reg.atlases.get(an.dirFrames![0]!.atlas.key)!;
      const e = am.animEntries(s!.id)!; expect(e, k).not.toBeNull();
      const r = out(); expect(am.resolve(s!.id, 0, 0, 0.5 / Math.max(1, an.fps), 0, r)).toBe(true);
      expect([e.first, e.w, e.h, e.ax, e.ay], k).toEqual([r.entry, r.w, r.h, r.ax, r.ay]);
      expect(e.w * e.h, `${k} is a tile, not the ${page.columns * page.frameW}x${page.rows * page.frameH} page`).toBeLessThan(page.columns * page.frameW * page.rows * page.frameH);
      // animated: every frame of the run is the next table entry of the same page (TileTerrain steps first + i)
      for (let i = 1; i < e.count; i++) { const ri = out(); am.resolve(s!.id, 0, 0, (i + 0.5) / an.fps, 0, ri); expect(ri.entry).toBe(e.first + i); }
      firsts.add(e.first);
    }
    expect(firsts.size, "each key has its own frames").toBe(keys.length);
  });
});
