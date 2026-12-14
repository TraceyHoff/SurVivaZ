// @vitest-environment jsdom
/**
 * ADR-779/780/781 (user, 2026-12-13): one north, up-centre, everywhere.
 * - ADR-779: the camera rotate pair hangs below the minimap + menubar stack (pinned in adr253's
 *   HUD test via CAM_ROTATE_CSS); here: the pair's offset follows --mmh like the menubar's does.
 * - ADR-780: north is the tile axis (0,-1) for compass, world map and minimap alike; the world
 *   map grid is the straight tile grid (no 45° rotation, no SQRT2 anywhere in the mapping).
 * - ADR-781: the camera starts at quarter 0 on attach, and CW steps turn the camera clockwise
 *   through the compass — screen-up walks NW -> NE -> SE -> SW (the iso view's up is a tile
 *   diagonal; the quarters land exactly 90° apart, in compass order).
 */
import { describe, expect, it } from "vitest";
import { compassOf } from "@engine/gameplay";
import { attachCameraRotate, CAM_ROTATE_CSS, screenDirToWorld } from "../src/camera-rotate.js";
import { canvasToWorld, worldToCanvas } from "../src/world-map.js";
import { minimapPixels } from "../src/minimap.js";

describe("ADR-780 one axis north", () => {
  it("compass cardinals sit on the tile axes", () => {
    expect(compassOf(Math.atan2(-1, 0))).toEqual({ heading: 0, dir: "N" }); // (0,-1)
    expect(compassOf(Math.atan2(0, 1))).toEqual({ heading: 90, dir: "E" }); // (+1,0)
    expect(compassOf(Math.atan2(1, 0))).toEqual({ heading: 180, dir: "S" }); // (0,+1)
    expect(compassOf(Math.atan2(0, -1))).toEqual({ heading: 270, dir: "W" }); // (-1,0)
  });
  it("world map: north is up-centre, east is right, and the mapping is the plain tile grid", () => {
    const c = { x: 40, y: -17 }, W = 480, H = 360, s = 8;
    const n = worldToCanvas(c.x, c.y - 5, W, H, c, s);
    expect(n.px).toBe(W / 2); expect(n.py).toBe(H / 2 - 40);
    const e = worldToCanvas(c.x + 5, c.y, W, H, c, s);
    expect(e.px).toBe(W / 2 + 40); expect(e.py).toBe(H / 2);
    // one tile east + one tile south moves exactly (+s, +s) px — a straight grid, no rotation
    const se = worldToCanvas(c.x + 1, c.y + 1, W, H, c, s);
    expect(se.px).toBe(W / 2 + s); expect(se.py).toBe(H / 2 + s);
    const back = canvasToWorld(se.px, se.py, W, H, c, s);
    expect(back.x).toBeCloseTo(c.x + 1); expect(back.y).toBeCloseTo(c.y + 1);
  });
  it("minimap agrees: a tile due north of the player paints in the top rows, due east in the right columns", () => {
    const size = 56; // 1 px per tile at MINIMAP_SPAN 56
    const tileAt = (x: number, y: number): number => (x === 100 && y === 80 ? 3 : 0); // one marked tile, due north of (100,100)
    const px = minimapPixels(tileAt, 100, 100, size);
    const rgbAt = (x: number, y: number): string => [0, 1, 2].map((k) => px[(y * size + x) * 4 + k]).join(",");
    expect(rgbAt(28, 8)).not.toBe(rgbAt(28, 48)); // 20 tiles north -> 20 rows above centre: painted
    expect(rgbAt(28, 48)).toBe("26,21,16"); // the mirrored southern spot stays unexplored-dark
  });
});

describe("ADR-781 camera: entry quarter and clockwise stepping", () => {
  it("CW steps walk screen-up clockwise through the compass (NW -> NE -> SE -> SW)", () => {
    const dirs = [0, 3, 2, 1].map((q) => { const d = screenDirToWorld(0, -1, q); return compassOf(Math.atan2(d.y, d.x)).dir; });
    expect(dirs).toEqual(["NW", "NE", "SE", "SW"]);
  });
  it("attach starts at quarter 0 and rotate(+1) steps the quarter down (camera clockwise)", () => {
    let v = 0; const input = { viewQuarter: 0, pressed: () => false };
    const c = attachCameraRotate({ target: () => ({ get viewRotation() { return v; }, setViewRotation(q: number) { v = q; } }), pivot: () => undefined, input, storage: { getItem: () => JSON.stringify({ view: 2 }), setItem: () => {} } });
    expect(c.view).toBe(0);
    c.rotate(1); expect(c.view).toBe(3);
    c.rotate(1); expect(c.view).toBe(2);
    c.rotate(-1); expect(c.view).toBe(3);
    c.dispose();
  });
  it("ADR-779: the rotate pair's top offset is the menubar stack (--mmh) plus the bar's height and gap", () => {
    expect(CAM_ROTATE_CSS).toContain("top:calc(58px + var(--sat,0px) + var(--mmh,0px))");
  });
});
