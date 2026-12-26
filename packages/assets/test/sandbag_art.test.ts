// Art pack B: flood-blocking sandbag barriers (sandbag + sandbag_corner) — dry seasonal art, wet / flood-bracing
// 4-frame @ 6 fps loops per rotation, and the ic_sandbag UI icon.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { loadMergedPackManifest } from "../src/node.js";
import { SeasonArt, SUMMER_VISUAL, seasonVisual } from "../../render/src/season.js";

const PACK = new URL("../pack/", import.meta.url).pathname;
const PIECES = ["sandbag", "sandbag_corner"] as const;
const SEASONS = ["", "_fall", "_winter", "_spring"] as const;

describe("Pack B sandbag art", () => {
  it("ships dry + wet atlases (PNG + KTX2, 1x and @2x) and the icon atlas", () => {
    for (const rel of ["building/atlases/bld_sandbag_dry", "building/atlases/bld_sandbag_wet", "items/atlases/items_sandbag"]) {
      for (const f of [`${rel}.png`, `${rel}.ktx2`, `${rel}@2x.png`, `${rel}@2x.ktx2`]) expect(existsSync(PACK + f), f).toBe(true);
    }
  });

  it("registers every dry / wet seasonal sprite, maps pieces, and animates wet art per rotation at 6 fps", async () => {
    const merged = await loadMergedPackManifest({ excludeWearShards: true });
    const reg = merged.result.registry;
    const id = (k: string): number => { const i = reg.ids.sprites.tryId(k); expect(i, k).toBeDefined(); return i!; };
    for (const piece of PIECES) {
      expect(reg.spriteForPiece(piece), piece).toBe(id(piece));
      for (const season of SEASONS) {
        const dry = reg.sprite(id(piece + season));
        expect(dry.building?.rotationArt ?? (dry as unknown as { rotationArt?: string }).rotationArt, piece + season).toBe("unique4");
        const wetKey = `${piece}_wet${season}`;
        const wet = reg.sprite(id(wetKey));
        const idle = wet.animations.get("idle")!;
        expect(idle.frames.length, wetKey).toBe(4);
        expect(idle.fps, wetKey).toBe(6);
        expect(idle.loop, wetKey).toBe(true);
        expect(idle.rotations?.length, wetKey).toBe(4);
        expect(wet.animations.get("flood_brace")?.fps, wetKey).toBe(6);
        // Each rotation plays its own 4 frames, and the four rotations are distinct cells.
        const first = [0, 1, 2, 3].map((r) => reg.animFrame(id(wetKey), "idle", r, 0).frame);
        expect(new Set(first).size, wetKey).toBe(4);
        for (let r = 0; r < 4; r++) {
          const seq = [0, 1 / 6, 2 / 6, 3 / 6].map((t) => reg.animFrame(id(wetKey), "idle", r, t + 1e-4).frame);
          expect(seq, `${wetKey} rot ${r}`).toEqual(idle.rotations![r]);
          expect(reg.animFrame(id(wetKey), "idle", r, 4 / 6 + 1e-4).frame).toBe(seq[0]); // loops
        }
        // Static building frame of each rotation matches that rotation's first animation frame.
        for (let r = 0; r < 4; r++) expect(reg.buildingFrame(id(wetKey), r, 0, -1).frame).toBe(first[r]);
      }
    }
    expect(reg.ids.sprites.tryId("ic_sandbag")).toBeDefined();
  });

  it("season art lookup swaps sandbag / sandbag_wet to the _fall, _winter and _spring twins", async () => {
    const merged = await loadMergedPackManifest({ excludeWearShards: true });
    const reg = merged.result.registry;
    const art = new SeasonArt(reg as never);
    for (const base of ["sandbag", "sandbag_corner", "sandbag_wet", "sandbag_corner_wet"]) {
      const sid = reg.ids.sprites.tryId(base)!;
      for (const [season, suf] of [[1, "_fall"], [2, "_winter"], [3, "_spring"]] as const) {
        expect(art.variant(sid, season), `${base} season ${season}`).toBe(reg.ids.sprites.tryId(base + suf));
      }
    }
    expect(SUMMER_VISUAL.art).toBe(0);
    expect(typeof seasonVisual).toBe("function");
  });

  it("build menu and item icons resolve to the ic_sandbag cell", () => {
    const css = readFileSync(new URL("../../../apps/client/src/gameplay-panels.css", import.meta.url), "utf8");
    for (const k of ["ic_sandbag", "sandbag", "build_sandbag", "build_sandbag_corner"]) expect(css, k).toContain(`[data-icon="${k}"]`);
    expect(css).toContain("items/atlases/items_sandbag.png");
  });
});
