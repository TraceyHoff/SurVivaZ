import { describe, expect, it } from "vitest";
import {
  WIND_DIR_NAMES,
  WIND_SEASON_NAMES,
  WIND_ART_CONTRACT,
  createScreenWind,
  defaultSwayForKey,
  projectWindToScreen,
  resolveDirectionalFxId,
  resolveWindsockSprite,
  seasonWindProfile,
  windDirIndex8,
  windDirName8,
  windGustFactor,
  windsockSpriteCandidates,
  windsockStage,
  windsockSwayParams,
} from "../src/wind.js";
import { WEATHER_GLSL, WeatherKindId, precipDrops, precipVelocity, weatherDraws } from "../src/weather.js";
import { WEATHER_WGSL } from "../src/webgpu/postWgsl.js";
import { WebGpuWeatherPass } from "../src/webgpu/postPass.js";
import { SPRITE_GLSL } from "../src/sprites.js";
import { SPRITE_UBO_BYTES, SPRITE_WGSL } from "../src/webgpu/spriteWgsl.js";
import { packSpriteUniforms } from "../src/webgpu/spritePass.js";
import { recordingGl, preparedBatch, stubAtlas, VIEW, DEPTH, STYLE } from "./webgpu/spriteGlRecorder.js";
import { WeatherFx } from "../src/weatherFx.js";
import { VfxLayer } from "../src/vfx.js";

describe("Directional wind projection across all 8 isometric directions", () => {
  const ANGLES: Record<(typeof WIND_DIR_NAMES)[number], number> = {
    e: 0,
    se: Math.PI / 4,
    s: Math.PI / 2,
    sw: (3 * Math.PI) / 4,
    w: Math.PI,
    nw: -(3 * Math.PI) / 4,
    n: -Math.PI / 2,
    ne: -Math.PI / 4,
  };

  it("projects E, SE, S, SW, W, NW, N, NE to exact isometric screen-space vectors", () => {
    const out = createScreenWind();
    // E (+x): down-right (sx > 0, sy > 0)
    projectWindToScreen(ANGLES.e, 8, 8, 0, 0.5, out);
    expect(out.dirName).toBe("e"); expect(out.sx).toBeGreaterThan(0.8); expect(out.sy).toBeGreaterThan(0.3);
    expect(Math.hypot(out.sx, out.sy)).toBeCloseTo(1, 5);

    // SE (+x,+y): straight down toward camera (sx ~ 0, sy = +1)
    projectWindToScreen(ANGLES.se, 8, 8, 0, 0.5, out);
    expect(out.dirName).toBe("se"); expect(Math.abs(out.sx)).toBeLessThan(1e-6); expect(out.sy).toBeCloseTo(1, 5);

    // S (+y): down-left (sx < 0, sy > 0)
    projectWindToScreen(ANGLES.s, 8, 8, 0, 0.5, out);
    expect(out.dirName).toBe("s"); expect(out.sx).toBeLessThan(-0.8); expect(out.sy).toBeGreaterThan(0.3);

    // SW (-x,+y): pure left (sx = -1, sy ~ 0)
    projectWindToScreen(ANGLES.sw, 8, 8, 0, 0.5, out);
    expect(out.dirName).toBe("sw"); expect(out.sx).toBeCloseTo(-1, 5); expect(Math.abs(out.sy)).toBeLessThan(1e-6);

    // W (-x): up-left (sx < 0, sy < 0)
    projectWindToScreen(ANGLES.w, 8, 8, 0, 0.5, out);
    expect(out.dirName).toBe("w"); expect(out.sx).toBeLessThan(-0.8); expect(out.sy).toBeLessThan(-0.3);

    // NW (-x,-y): straight up away from camera (sx ~ 0, sy = -1)
    projectWindToScreen(ANGLES.nw, 8, 8, 0, 0.5, out);
    expect(out.dirName).toBe("nw"); expect(Math.abs(out.sx)).toBeLessThan(1e-6); expect(out.sy).toBeCloseTo(-1, 5);

    // N (-y): up-right (sx > 0, sy < 0)
    projectWindToScreen(ANGLES.n, 8, 8, 0, 0.5, out);
    expect(out.dirName).toBe("n"); expect(out.sx).toBeGreaterThan(0.8); expect(out.sy).toBeLessThan(-0.3);

    // NE (+x,-y): pure right (sx = +1, sy ~ 0)
    projectWindToScreen(ANGLES.ne, 8, 8, 0, 0.5, out);
    expect(out.dirName).toBe("ne"); expect(out.sx).toBeCloseTo(1, 5); expect(Math.abs(out.sy)).toBeLessThan(1e-6);
  });

  it("rotates cleanly across all 4 camera view quarters", () => {
    expect(windDirIndex8(0, 0)).toBe(0); // e
    expect(windDirName8(0, 1)).toBe("s");
    expect(windDirName8(0, 2)).toBe("w");
    expect(windDirName8(0, 3)).toBe("n");
  });
});

describe("Directional blowing rain, snow, blizzard, and wind streaks", () => {
  it("rain, snow, and wind streaks travel in the projected wind direction across all 8 directions", () => {
    for (const dir of WIND_DIR_NAMES) {
      const idx = WIND_DIR_NAMES.indexOf(dir);
      const sw = projectWindToScreen((idx * Math.PI) / 4, 10, 8, 0, 0.5);
      const wd: [number, number] = [sw.sx, sw.sy];

      // Rain: x velocity matches sign of sx; y velocity stays downward and increases when sy > 0
      const rv = precipVelocity("rain", 900, 1.0, wd, 0.5);
      if (Math.abs(sw.sx) > 0.1) expect(Math.sign(rv.vx)).toBe(Math.sign(sw.sx));
      expect(rv.vy).toBeGreaterThan(0);

      // Snow: x velocity matches sign of sx; scales with wind
      const svCalm = precipVelocity("snow", 900, 0.1, wd, 0.5);
      const svBliz = precipVelocity("snow", 900, 1.2, wd, 0.5);
      if (Math.abs(sw.sx) > 0.1) {
        expect(Math.sign(svBliz.vx)).toBe(Math.sign(sw.sx));
        expect(Math.abs(svBliz.vx)).toBeGreaterThan(Math.abs(svCalm.vx) * 5);
      }

      // Wind streaks: travel strictly along (sx, sy)
      const wv = precipVelocity("wind", 900, 1.0, wd, 0.5);
      const wLen = Math.hypot(wv.vx, wv.vy);
      expect(wv.vx / wLen).toBeCloseTo(sw.sx, 4);
      expect(wv.vy / wLen).toBeCloseTo(sw.sy, 4);
    }
  });

  it("Canvas2D precipDrops slants and advances drops in the exact wind direction (left for SW, right for NE)", () => {
    const sw = projectWindToScreen((3 * Math.PI) / 4, 10, 8); // SW -> (-1, 0)
    const ne = projectWindToScreen(-Math.PI / 4, 10, 8);      // NE -> (+1, 0)

    const rainLeft = precipDrops("rain", 1, 1280, 720, 1.0, 1.0, 100, [sw.sx, sw.sy]);
    const rainRight = precipDrops("rain", 1, 1280, 720, 1.0, 1.0, 100, [ne.sx, ne.sy]);
    // Tail offset (dx, dy) points opposite to travel direction: blowing left => tail points right (+dx)
    expect(rainLeft[0]!.dx).toBeGreaterThan(0);
    expect(rainRight[0]!.dx).toBeLessThan(0);

    // Stronger wind stretches rain streaks longer
    const rainCalm = precipDrops("rain", 1, 1280, 720, 1.0, 0.0, 50, [ne.sx, ne.sy]);
    const rainStorm = precipDrops("rain", 1, 1280, 720, 1.0, 1.2, 50, [ne.sx, ne.sy]);
    expect(Math.hypot(rainStorm[0]!.dx, rainStorm[0]!.dy)).toBeGreaterThan(Math.hypot(rainCalm[0]!.dx, rainCalm[0]!.dy));

    // Wind streaks mode produces oriented drops
    const streaks = precipDrops("wind", 0.9, 1280, 720, 2.5, 1.0, 48, [sw.sx, sw.sy]);
    expect(streaks.length).toBeGreaterThan(0);
    expect(streaks[0]!.dx).toBeGreaterThan(0);
    expect(Math.abs(streaks[0]!.dy)).toBeLessThan(1e-4);
  });

  it("weatherDraws emits Mode 3 wind streaks in windy/storm/blizzard weather and WebGpuWeatherPass encodes windDir", () => {
    const draws = weatherDraws(1600, 900, { rain: 0, snow: 1, fog: 0.65, wind: 1, storm: 0.22 }, [0.7, 0.7, 0.8], 1);
    expect(draws.map((d) => d.mode)).toEqual([2, 3]);

    // Verify WebGL2 + WebGPU shaders both include uWindDir and Mode 3
    expect(WEATHER_GLSL.vs).toContain("uWindDir");
    expect(WEATHER_WGSL).toContain("uWindDir");

    // Verify WebGpuWeatherPass writes windDir into the UBO
    const writes: Float32Array[] = [];
    const dev = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: (_b: unknown, _o: number, d: Float32Array) => { writes.push(new Float32Array(d)); } },
    };
    const enc = { beginRenderPass: () => ({ setPipeline: () => {}, setBindGroup: () => {}, draw: () => {}, end: () => {} }) };
    const pass = new WebGpuWeatherPass(dev as never);
    pass.encode(enc as never, {} as never, { w: 1280, h: 720, camX: 0, camY: 0, scale: 1, time: 2, wind: 1.0, windDir: [-0.894, -0.447] }, draws);
    expect(writes.length).toBe(1);
    expect(writes[0]![12]).toBeCloseTo(-0.894, 3);
    expect(writes[0]![13]).toBeCloseTo(-0.447, 3);
  });
});

describe("Seasonal directional wind sway across all 4 seasons (WebGL2 + WebGPU + Canvas2D)", () => {
  it("computes distinct seasonal wind sway profiles for Summer, Fall, Winter, and Spring + storm boost", () => {
    const su = seasonWindProfile({ summer: 1, fall: 0, winter: 0, spring: 0 }, 0);
    const fa = seasonWindProfile({ summer: 0, fall: 1, winter: 0, spring: 0 }, 0);
    const wi = seasonWindProfile({ summer: 0, fall: 0, winter: 1, spring: 0 }, 0);
    const sp = seasonWindProfile({ summer: 0, fall: 0, winter: 0, spring: 1 }, 0);
    const faStorm = seasonWindProfile({ summer: 0, fall: 1, winter: 0, spring: 0 }, 1);

    expect(su.ampMul).toBeCloseTo(1.0);
    expect(fa.ampMul).toBeGreaterThan(su.ampMul);       // heavier fall rustle
    expect(wi.stiffBias).toBeGreaterThan(0.3);          // winter snow-laden stiffness
    expect(wi.ampMul).toBeLessThan(su.ampMul);          // stiffer winter sway
    expect(sp.freqMul).toBeGreaterThan(su.freqMul);     // lively spring breeze
    expect(sp.stiffBias).toBeLessThan(0);               // supple spring growth
    expect(faStorm.ampMul).toBeGreaterThan(fa.ampMul);  // storm gusts amplify sway
    expect(windGustFactor(1.5, 0, 0)).toBe(1);
    expect(windGustFactor(1.5, 0.8, 0.9)).not.toBe(1);
  });

  it("GLSL and WGSL sprite shaders share 2D directional wind uniforms and packSpriteUniforms packs windDir", () => {
    expect(SPRITE_GLSL.vs).toContain("uniform vec4 uWindDir");
    expect(SPRITE_GLSL.vs).toContain("vSwayUv");
    expect(SPRITE_WGSL).toContain("windDir: vec4f");
    expect(SPRITE_WGSL).toContain("vSwayUv");
    expect(SPRITE_UBO_BYTES).toBe(23 * 16);

    const { gl } = recordingGl();
    const b = preparedBatch(gl);
    b.windDir.set([-0.6, 0.8, 1.15, -0.05]);
    const U = b.spriteUniforms("sprite", VIEW, DEPTH, stubAtlas(false), 2.0, 0.5, [0.4, 0.6], 1, STYLE, [800, 600]);
    expect(U.windDir[0]).toBeCloseTo(-0.6);
    expect(U.windDir[1]).toBeCloseTo(0.8);
    expect(U.windDir[2]).toBeCloseTo(1.15);
    expect(U.windDir[3]).toBeCloseTo(-0.05);

    const f = new Float32Array(24 * 4);
    const i = new Int32Array(f.buffer);
    packSpriteUniforms(U, 600, f, i, 0);
    expect(f[22 * 4]).toBeCloseTo(-0.6);
    expect(f[22 * 4 + 1]).toBeCloseTo(0.8);
    expect(f[22 * 4 + 2]).toBeCloseTo(1.15);
    expect(f[22 * 4 + 3]).toBeCloseTo(-0.05);
  });

  it("automatic fallback sway covers all wind-reactive sprite families and skips rigid props", () => {
    for (const k of ["tree_oak", "bush_berry", "sapling_pine", "tall_grass_1", "flower_poppy", "crop_wheat", "reed_marsh", "windsock", "weather_station", "build_clan_flag", "banner_wall"]) {
      expect(defaultSwayForKey(k), k).toBeDefined();
    }
    for (const k of ["wall_stone", "anvil", "chest_wood", "foundation_metal"]) {
      expect(defaultSwayForKey(k), k).toBeUndefined();
    }
  });
});

describe("Windsock 8-direction + stage hooks and WeatherFx directional particles", () => {
  it("computes windsock stages 0..3 and resolves Art & Assets directional/seasonal sprite candidates", () => {
    expect(windsockStage(0)).toBe(0);
    expect(windsockStage(3)).toBe(1);
    expect(windsockStage(8)).toBe(2);
    expect(windsockStage(12)).toBe(3);
    expect(windsockSwayParams(3)[0]).toBeGreaterThan(windsockSwayParams(0)[0]);

    const cands = windsockSpriteCandidates("windsock", "nw", 2, "winter");
    expect(cands[0]).toBe("windsock_winter_nw_s2");
    expect(cands[1]).toBe("windsock_nw_s2");
    expect(cands[cands.length - 1]).toBe("windsock");

    const map = new Map<string, number>([["windsock", 10], ["windsock_sw_s3", 42]]);
    const hit = resolveWindsockSprite((k) => map.get(k), "windsock", "sw", 3, "fall");
    expect(hit).toEqual({ id: 42, key: "windsock_sw_s3", hasDirectionalArt: true });

    const fallback = resolveWindsockSprite((k) => map.get(k), "windsock", "ne", 1, "summer");
    expect(fallback).toEqual({ id: 10, key: "windsock", hasDirectionalArt: false });

    expect(WIND_ART_CONTRACT.directions).toEqual(WIND_DIR_NAMES);
    expect(WIND_ART_CONTRACT.seasons).toEqual(WIND_SEASON_NAMES);
  });

  it("WeatherFx resolves directional VFX sprites and flips/orients blizzard & seasonal particles downwind", () => {
    const fx = new WeatherFx();
    const vfx = new VfxLayer();
    const ids = new Map<string, number>([
      ["fx_blizzard", 1],
      ["fx_snow_blizzard", 1],
      ["fx_snow_blizzard_sw", 2],
      ["fx_leaf", 3],
      ["fx_leaf_fall_sw", 4],
    ]);
    fx.seasonName = "fall";
    // SW wind: world (-1, +1) -> screen x < 0 => flipX = true, dirName = "sw"
    for (let step = 0; step < 5; step++) {
      fx.update(vfx, (k) => ids.get(k), WeatherKindId.Blizzard, { snow: 1, wind: 1 }, 0.8, { x: -1.5, y: 1.5 }, { x0: 0, y0: 0, x1: 20, y1: 20, tiles: 400 }, 0.1, () => 0.5, {
        summer: 0, fall: 1, spring: 0, windLevel: 1, outdoors: 1,
      });
    }
    expect(vfx.active.length).toBeGreaterThan(0);
    const bliz = vfx.active.find((v) => v.spriteId === 2);
    const leaf = vfx.active.find((v) => v.spriteId === 4);
    expect(bliz).toBeDefined();
    expect(bliz!.vx).toBeLessThan(0);
    expect(bliz!.vy).toBeGreaterThan(0);
    expect(bliz!.flipX).toBe(true);
    expect(leaf).toBeDefined();
    expect(leaf!.flipX).toBe(true);

    expect(resolveDirectionalFxId((k) => ids.get(k), "fx_leaf", "e", "fall")).toBe(3);
  });
});
