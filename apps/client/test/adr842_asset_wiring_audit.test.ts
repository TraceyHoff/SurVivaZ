import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { sxWaterOverlayKey, sxWaterState, SxWater, World, Transform } from "@engine/core";
import { pieceFlapAnimName, pieceFireFrame, WeatherFx, SNOW_LAYERS_FX, VfxLayer, WeatherKindId } from "@engine/render";
import { Animal, Health, Survival, Vehicle, Zombie } from "@engine/gameplay";
import { FootprintStore, sampleFootprints, DEFAULT_FOOTPRINTS_TUNING } from "../src/footprints.js";

const REPO = path.resolve(import.meta.dirname, "../../..");

describe("ADR-842 asset wiring audit regressions", () => {
  it("maps SxWater skim/crack states to all 24 gt_sx_water manifest sprites", () => {
    const pack = JSON.parse(fs.readFileSync(path.join(REPO, "packages/assets/pack/manifest.json"), "utf8"));
    const waterSprites = new Set<string>(
      (pack.sprites as { key: string; atlas: string }[]).filter((s) => s.atlas === "gt_sx_water").map((s) => s.key),
    );
    expect(waterSprites.size).toBe(24);
    expect(sxWaterOverlayKey(SxWater.Open, 0, 0)).toBeUndefined();
    expect(sxWaterOverlayKey(SxWater.Ice, 0, 0)).toBeUndefined();
    const seen = new Set<string>();
    for (const st of [SxWater.Skim1, SxWater.Skim2, SxWater.Skim3, SxWater.Crack1, SxWater.Crack2, SxWater.Crack3]) {
      for (let tx = 0; tx < 2; tx++) {
        for (let ty = 0; ty < 2; ty++) {
          const k = sxWaterOverlayKey(st, tx, ty)!;
          expect(waterSprites.has(k), `missing ${k} on gt_sx_water`).toBe(true);
          seen.add(k);
        }
      }
    }
    expect(seen.size).toBe(24);
    // Verify shore-adjacent lead triggers skim before mid-lake
    expect(sxWaterState(30.4, 15, 5, 5, true)).toBe(SxWater.Skim1);
  });

  it("plays banner flap and flap_r1 animations via pieceFlapAnimName / pieceFireFrame", () => {
    const bannerDef = {
      animations: new Map([
        ["idle", { frames: [0], fps: 1, loop: true }],
        ["flap", { frames: [1, 2, 3, 4, 5, 6], fps: 10, loop: true }],
      ]),
    };
    const wallBannerDef = {
      animations: new Map([
        ["idle", { frames: [0], fps: 1, loop: true }],
        ["flap", { frames: [1, 2, 3, 4, 5, 6], fps: 10, loop: true }],
        ["flap_r1", { frames: [7, 8, 9, 10, 11, 12], fps: 10, loop: true }],
      ]),
    };
    expect(pieceFlapAnimName(bannerDef, 0)).toBe("flap");
    expect(pieceFlapAnimName(bannerDef, 1)).toBe("flap");
    expect(pieceFlapAnimName(wallBannerDef, 0)).toBe("flap");
    expect(pieceFlapAnimName(wallBannerDef, 1)).toBe("flap_r1");

    const calls: string[] = [];
    const fakeReg = {
      buildingFrame: () => ({ x: 0, y: 0, flipX: false }),
      animFrame: (_id: number, anim: string) => { calls.push(anim); return { x: 1, y: 0, flipX: false }; },
      sprite: () => wallBannerDef,
    };
    pieceFireFrame(fakeReg, 1, 1, 0, -1, undefined, false, 1.5, 42);
    expect(calls).toEqual(["flap_r1"]);
    // Damaged or ghost pieces stay static
    calls.length = 0;
    pieceFireFrame(fakeReg, 1, 1, 1, -1, undefined, false, 1.5, 42);
    pieceFireFrame(fakeReg, 1, 1, 0, -1, undefined, true, 1.5, 42);
    expect(calls).toEqual([]);
  });

  it("exposes armed and sprung building states on bear_trap and spike_trap in manifest", () => {
    const pack = JSON.parse(fs.readFileSync(path.join(REPO, "packages/assets/pack/manifest.json"), "utf8"));
    for (const key of ["bear_trap", "spike_trap"]) {
      const sp = (pack.sprites as { key: string; building?: { states?: Record<string, unknown> } }[]).find((s) => s.key === key);
      expect(sp?.building?.states?.armed, `${key} armed state`).toBeDefined();
      expect(sp?.building?.states?.sprung, `${key} sprung state`).toBeDefined();
    }
  });

  it("wires fx_snow_bough_drop & fx_snow_icicle_glint in WeatherFx and onSnowStep in sampleFootprints", () => {
    expect(SNOW_LAYERS_FX.boughDrop.key).toBe("fx_snow_bough_drop");
    expect(SNOW_LAYERS_FX.icicleGlint.key).toBe("fx_snow_icicle_glint");

    const wfx = new WeatherFx();
    wfx.snowDepth = 0.8;
    const vfx = new VfxLayer();
    const idMap: Record<string, number> = {
      fx_snowflake: 1, fx_blizzard: 2, fx_heat_haze: 3,
      fx_snow_far: 10, fx_snow_mid: 11, fx_snow_near: 12,
      fx_snow_blizzard: 13, fx_snow_spindrift: 14, fx_snow_gust_puff: 15,
      fx_snow_bough_drop: 16, fx_snow_icicle_glint: 17,
    };
    const spawned = new Set<number>();
    const origSpawn = vfx.spawn.bind(vfx);
    vfx.spawn = (s) => { spawned.add(s.spriteId); return origSpawn(s); };
    for (let step = 0; step < 60; step++) {
      wfx.update(vfx, (k) => idMap[k], WeatherKindId.Clear, { snow: 0, wind: 0.6 }, 0.8, { x: 1, y: 0 }, { x0: 0, y0: 0, x1: 20, y1: 20, tiles: 400 }, 0.1, () => 0.5);
    }
    expect(spawned.has(16), "fx_snow_bough_drop spawned").toBe(true);
    expect(spawned.has(17), "fx_snow_icicle_glint spawned").toBe(true);

    // sampleFootprints fires onSnowStep only for non-vehicle snow steps
    const world = new World();
    world.register(Transform);
    world.register(Survival);
    world.register(Vehicle);
    world.register(Health);
    world.register(Animal);
    world.register(Zombie);
    const mover = world.create();
    world.add(mover, Transform, { x: 5.2, y: 5.2, z: 0, facing: 0 });
    world.add(mover, Survival, { hunger: 100, thirst: 100, stamina: 100, maxStamina: 100, bodyTemp: 37, staminaDelayTicks: 0 });
    const store = new FootprintStore();
    const puffs: [number, number][] = [];
    sampleFootprints(store, world, 5, 5, 10, DEFAULT_FOOTPRINTS_TUNING, 0.8, (x, y) => puffs.push([x, y]));
    expect(puffs.length).toBe(0); // first sample seeds lastPos
    world.set(mover, Transform, { x: 6.2, y: 5.2, z: 0, facing: 0 });
    sampleFootprints(store, world, 6, 5, 20, DEFAULT_FOOTPRINTS_TUNING, 0.8, (x, y) => puffs.push([x, y]));
    expect(puffs.length).toBe(1);
  });

  it("keeps every audio file referenced by apps/client/src/audio/bank.json present on disk", () => {
    const bank = JSON.parse(fs.readFileSync(path.join(REPO, "apps/client/src/audio/bank.json"), "utf8"));
    const audioDir = path.join(REPO, "packages/assets/pack/audio");
    const formats: string[] = bank.formats ?? ["m4a", "ogg"];
    const missing: string[] = [];
    for (const [k, def] of Object.entries(bank.sounds as Record<string, { files?: string[] }>)) {
      for (const f of def.files ?? []) {
        const rel = f.startsWith("audio/") ? f.slice(6) : f;
        if (!formats.some((fmt) => fs.existsSync(path.join(audioDir, `${rel}.${fmt}`)))) missing.push(`${k}:${f}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
