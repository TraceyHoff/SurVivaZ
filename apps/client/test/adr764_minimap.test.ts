// @vitest-environment jsdom
/**
 * ADR-764: the HUD minimap — the pure raster paints TILE_COLORS around the centre tile with
 * unexplored ground dark; the mount honours the Settings toggle live (element hidden, menubar
 * offset var cleared) and defaults ON.
 */
import { beforeEach, describe, expect, test } from "vitest";
import { World } from "@engine/core";
import { TILE_COLORS } from "@engine/render";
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

  test("mount: visible by default, hides + clears the menubar offset when the setting is off", () => {
    expect(loadSettings().minimap).toBe(true);
    const w = new World({ seed: 1, maxEntities: 16 });
    const h = mountMinimap(() => w, () => undefined, () => undefined);
    expect(document.getElementById("game-minimap")).toBe(h.el);
    expect(h.el.style.display).toBe("");
    expect(document.documentElement.style.getPropertyValue("--mmh")).toBe("158px");
    saveSettings({ ...loadSettings(), minimap: false });
    // the draw loop re-reads the setting live (200 ms tick) — force the same read path via a fresh mount
    h.destroy();
    expect(document.documentElement.style.getPropertyValue("--mmh")).toBe("0px");
    const h2 = mountMinimap(() => w, () => undefined, () => undefined);
    expect(h2.el.style.display).toBe("none");
    expect(document.documentElement.style.getPropertyValue("--mmh")).toBe("0px");
    h2.destroy();
  });
});
