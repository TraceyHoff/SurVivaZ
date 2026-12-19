import { describe, expect, it } from "vitest";
import { loadManifest } from "@engine/assets";
import { AtlasManager } from "../src/index.js";

/** Minimal fake WebGL2 context sufficient for AtlasManager unit tests (no real GPU needed). */
function fakeGl() {
  const noop = () => {};
  return {
    TEXTURE_2D: 0x0de1, TEXTURE_2D_ARRAY: 0x8c1a, RGBA: 0x1908, RGBA8: 0x8058, UNSIGNED_BYTE: 0x1401,
    RGBA32F: 0x8814, FLOAT: 0x1406, NEAREST: 0x2600, LINEAR: 0x2601, LINEAR_MIPMAP_LINEAR: 0x2703,
    CLAMP_TO_EDGE: 0x812f, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, TEXTURE_MAX_LEVEL: 0x813d,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, UNPACK_FLIP_Y_WEBGL: 0x9240, UNPACK_ALIGNMENT: 0x0cf5,
    MAX_TEXTURE_SIZE: 0x0d33, MAX_ARRAY_TEXTURE_LAYERS: 0x88ff, NO_ERROR: 0,
    getParameter: (p: number) => (p === 0x0d33 ? 2048 : p === 0x88ff ? 64 : 0),
    getExtension: () => null,
    getError: () => 0,
    createTexture: () => ({}),
    deleteTexture: noop,
    bindTexture: noop,
    texParameteri: noop,
    texStorage2D: noop,
    texStorage3D: noop,
    texImage2D: noop,
    texSubImage2D: noop,
    texSubImage3D: noop,
    generateMipmap: noop,
    pixelStorei: noop,
  } as unknown as WebGL2RenderingContext;
}

/** ADR-829: winter/fall/spring ground sheets booted unpinned at 1x/0.5x lift to crisp @2x/1x when reloaded in winter. */
describe("ADR-829 snow/winter ground tiles crisp on reload", () => {
  it("triggers a crisp re-tier when groundPinSeason switches from summer to winter and does not loop", async () => {
    const reg = loadManifest({
      version: 1,
      atlases: [
        { key: "gt_summer_p0", image: "gt_summer_p0.png", frameW: 64, frameH: 64, columns: 4, rows: 4, pages: [{ scale: 2, image: "gt_summer_p0@2x.png" }] },
        { key: "gt_winter_p0", image: "gt_winter_p0.png", frameW: 64, frameH: 64, columns: 4, rows: 4, pages: [{ scale: 2, image: "gt_winter_p0@2x.png" }] },
      ],
      sprites: [
        { key: "gt_grass", category: "tile", atlas: "gt_summer_p0", animations: { idle: { frames: [0], fps: 1 } } },
        { key: "gt_snow_winter", category: "tile", atlas: "gt_winter_p0", animations: { idle: { frames: [0], fps: 1 } } },
      ],
    } as never).registry;
    const fakeImg = (w: number, h: number) => ({ width: w, height: h });
    const assets = {
      registerLoader: () => {},
      load: async (_kind: string, url: string) => url.includes("@2x") ? fakeImg(512, 512) : fakeImg(256, 256),
      release: () => {},
    } as unknown as ConstructorParameters<typeof AtlasManager>[1];

    const am = new AtlasManager(fakeGl(), assets, { layerSize: 2048, textureBudgetMB: 256 });
    await am.setPageScale(2);
    const sources = new Map([
      ["gt_summer_p0", { url: "gt_summer_p0.png", pages: [{ scale: 2, url: "gt_summer_p0@2x.png" }] }],
      ["gt_winter_p0", { url: "gt_winter_p0.png", pages: [{ scale: 2, url: "gt_winter_p0@2x.png" }] }],
    ]);
    await am.setRegistry(reg, sources);

    // At boot, groundPinSeason defaults to "summer": summer gets @2x (scale 2), winter stays 1x (scale 1)
    expect(am.groundPinSeason).toBe("summer");
    expect(am.needsRetier).toBe(false);

    // Reloading into a winter save sets groundPinSeason = "winter": needsRetier must now fire!
    am.groundPinSeason = "winter";
    expect(am.needsRetier).toBe(true);

    const rebuilt = await am.retier(100, 0, true);
    expect(rebuilt).toBe(true);
    // After lifting gt_winter_p0 to @2x, needsRetier must settle to false (no rebuild loop)
    expect(am.needsRetier).toBe(false);
  });
});
