// @vitest-environment jsdom
/**
 * ADR-764: the HUD minimap — the pure raster paints TILE_COLORS around the centre tile with
 * unexplored ground dark; the mount honours the Settings toggle live (element hidden, menubar
 * offset var cleared) and defaults ON.
 * ADR-769: the wrap mounts inside the UI root (#game-root) so fullscreen renders it in game,
 * and it shows only while a world is up (player + streamed tiles) — never on the boot menu.
 */
import { beforeEach, describe, expect, test } from "vitest";
import { Transform, World } from "@engine/core";
import { TILE_COLORS } from "@engine/render";
import type { TileMap } from "@engine/world";
import { minimapPixels, mountMinimap, MINIMAP_SPAN } from "../src/minimap.js";
import { loadSettings, saveSettings } from "../src/menu.js";

beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = ""; localStorage.clear(); document.documentElement.style.removeProperty("--mmh"); });

describe("ADR-764 minimap", () => {
  test("raster: centre pixel is the centre tile's colour; unknown tiles are dark; span maps centre-out", () => {
    const grass = 3;
    const px = minimapPixels((x, y) => (x === 100 && y === 100 ? grass : 0), 100.5, 100.5, 56);
    const hex = TILE_COLORS[grass % TILE_COLORS.length]!;
    const c = (27 * 56 + 27) * 4; // just left/above centre — the (100,100) tile lands at the middle
    const mid = (28 * 56 + 28) * 4;
    const isGrass = (i: number): boolean => px[i] === parseInt(hex.slice(1, 3), 16) && px[i + 1] === parseInt(hex.slice(3, 5), 16);
    expect(isGrass(c) || isGrass(mid)).toBe(true);
    const corner = 0; // far corner: unexplored → dark, fully opaque
    expect(px[corner + 3]).toBe(255);
    expect(px[corner]! + px[corner + 1]! + px[corner + 2]!).toBeLessThan(90);
    expect(MINIMAP_SPAN).toBe(56);
  });

  test("mount: hidden at the menu, visible in a world inside the UI root, setting off hides it", () => {
    expect(loadSettings().minimap).toBe(true);
    const w = new World({ seed: 1, maxEntities: 16 });
    // at the boot menu there is no player and no streamed tiles: no map, no menubar offset
    const menu = mountMinimap(() => w, () => undefined, () => undefined);
    expect(document.getElementById("game-minimap")).toBe(menu.el);
    expect(menu.el.style.display).toBe("none");
    expect(document.documentElement.style.getPropertyValue("--mmh")).toBe("0px");
    // ADR-769: the wrap lives inside #game-root — fullscreen targets that element, so an
    // element outside it would never render in game.
    expect(document.getElementById("game-root")?.contains(menu.el)).toBe(true);
    menu.destroy();
    // in a world (player + streamed tiles): the map shows and the menubar tucks below it
    const p = w.create(); w.add(p, Transform, { x: 10, y: 10, z: 0 });
    const tiles = { getTile: () => 3 } as unknown as TileMap;
    const h = mountMinimap(() => w, () => p, () => tiles);
    expect(h.el.style.display).toBe("");
    expect(document.documentElement.style.getPropertyValue("--mmh")).toBe("158px");
    saveSettings({ ...loadSettings(), minimap: false });
    // the draw loop re-reads the setting live (200 ms tick) — force the same read path via a fresh mount
    h.destroy();
    expect(document.documentElement.style.getPropertyValue("--mmh")).toBe("0px");
    const h2 = mountMinimap(() => w, () => p, () => tiles);
    expect(h2.el.style.display).toBe("none");
    expect(document.documentElement.style.getPropertyValue("--mmh")).toBe("0px");
    h2.destroy();
  });
});
