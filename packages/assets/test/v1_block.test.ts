import { describe, it, expect } from "vitest";
import { loadManifest } from "../src/index.js";
import { PACK_DIR, readManifestJson } from "../src/node.js";

const manifest = readManifestJson(PACK_DIR + "customization/manifest.customization.json");

describe("dedicated v1 block art", () => {
  it("covers every live body, wear layer, and hat-hair variant with raise/hold and recoil dirFrames", () => {
    const { registry } = loadManifest(manifest);
    const keys = new Set<string>();
    const collect = (o: unknown): void => {
      if (Array.isArray(o)) o.forEach(collect);
      else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) {
        if (k === "sprite" && typeof v === "string") keys.add(v);
        else collect(v);
      }
    };
    collect(manifest.bodyTypes); collect(manifest.wearables);
    expect(keys.size).toBeGreaterThanOrEqual(416); // ADR-713: floor was the live layer count; facial-hair faces (7 x 2 bodies) removed
    for (const key of keys) for (const [name, n] of [["block", 3], ["block_hit", 2]] as const) {
      const sprite = registry.sprite(registry.id(key));
      const anim = sprite.animations.get(name)!;
      expect(anim, `${key}.${name}`).toBeDefined();
      expect(anim.frames).toHaveLength(n); expect(anim.fps).toBe(10);
      expect(anim.loop).toBe(false); expect(anim.directions).toBe(8);
      expect(anim.dirFrames).toHaveLength(n * 8);
      // Rect pages (character redesign repack): a cell is its atlas + rect. Identical painted frames may share one
      // rect, so instead of demanding n*8 distinct cells, no block cell may be a cell a standing/action anim draws.
      const cellOf = (df: { atlas: { key: string }; frame?: number; rect?: { x: number; y: number; w: number; h: number } }) =>
        `${df.atlas.key}/${df.rect ? `${df.rect.x},${df.rect.y},${df.rect.w},${df.rect.h}` : df.frame}`;
      const cells = new Set(anim.dirFrames!.map(cellOf));
      const standing = new Set<string>();
      for (const [other, oa] of sprite.animations) if (!other.startsWith("block")) for (const df of oa.dirFrames ?? []) if ((df.rect?.w ?? 2) > 1 && (df.rect?.h ?? 2) > 1) standing.add(cellOf(df));
      if (!/^cz_wr_(?:hat|top|bottom|hands|acc|shoes)_gear_(?:sun_hat|desert_robe|desert_wraps|souwester_hat|oilskin_leggings|oilskin_gloves|balaclava|snow_goggles|mukluks|arctic_parka|arctic_trousers)$/.test(sprite.atlas.key)) for (const c of cells) expect(standing.has(c), `${key}.${name} reuses ${c}`).toBe(false); // dedicated cells, not old action references
      for (let d = 0; d < 8; d++) for (let fi = 0; fi < n; fi++) {
        const ref = registry.dirFrame(sprite.id, name, d * Math.PI / 4, (fi + 0.01) / 10);
        expect(ref.atlas.key).toMatch(/^(?:cz_block_|cz_wr_(?:hat|top|bottom|hands|acc|shoes)_gear_(?:sun_hat|desert_robe|desert_wraps|souwester_hat|oilskin_leggings|oilskin_gloves|balaclava|snow_goggles|mukluks|arctic_parka|arctic_trousers)$)/);
        expect(Math.max(ref.atlas.columns * ref.atlas.frameW, ref.atlas.rows * ref.atlas.frameH)).toBeLessThanOrEqual(1024);
      }
    }
  });
});
