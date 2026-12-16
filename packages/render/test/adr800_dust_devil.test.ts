/**
 * ADR-800 (item 3): the dust devil — one roaming column of fx_dust on the dry-hot kinds.
 * Gating is pure (dry kinds x wind, wet kinds never); formation keeps a respectful distance
 * from the view centre, the column is capped, the devil wanders downwind, dies on schedule
 * and never doubles up. Cosmetic only: WeatherFx-local state, nothing simulated or saved.
 */
import { describe, it, expect } from "vitest";
import { DUST_DEVIL, VfxLayer, WeatherFx, WeatherKindId, dustDevilLevel, type AmbientInput } from "../src/index.js";

const base: AmbientInput = { summer: 0, fall: 0, spring: 0, windLevel: 0, outdoors: 1 };
const view = { x0: 0, y0: 0, x1: 80, y1: 80, tiles: 6400 };
const ids: Record<string, number> = { fx_firefly: 1, fx_leaf: 2, fx_sx_petal: 3, fx_dust: 4 };
let seed = 1234567;
const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
function run(f: WeatherFx, kind: number, ambient: AmbientInput, seconds: number, wind = { x: 1, y: 0 }): void {
  const v = new VfxLayer();
  const n = Math.round(seconds / 0.1);
  for (let i = 0; i < n; i++) f.update(v, (k) => ids[k], kind, { snow: 0, wind: ambient.windLevel }, 1, wind, view, 0.1, rnd, ambient);
}

describe("ADR-800 dust devil gating", () => {
  it("dry kinds x wind allow a devil; wet kinds and calm air never do", () => {
    expect(dustDevilLevel(WeatherKindId.Heat, { ...base, windLevel: 1 })).toBe(1);
    expect(dustDevilLevel(WeatherKindId.HeatLightning, { ...base, windLevel: 0.5 })).toBeCloseTo(0.5);
    expect(dustDevilLevel(WeatherKindId.Windy, { ...base, summer: 1, windLevel: 1 })).toBeCloseTo(0.5); // dry summer wind, half strength
    expect(dustDevilLevel(WeatherKindId.Windy, { ...base, windLevel: 1 })).toBe(0); // winter wind is not dry
    expect(dustDevilLevel(WeatherKindId.Heat, base)).toBe(0); // no wind, no vortex
    expect(dustDevilLevel(WeatherKindId.Clear, { ...base, windLevel: 1 })).toBe(0);
    for (const wet of [WeatherKindId.Rain, WeatherKindId.Storm, WeatherKindId.Snow, WeatherKindId.Blizzard, WeatherKindId.Fog, WeatherKindId.Overcast, WeatherKindId.ColdSnap])
      expect(dustDevilLevel(wet, { ...base, summer: 1, windLevel: 1 })).toBe(0);
    expect(dustDevilLevel(WeatherKindId.Heat, { ...base, windLevel: 1, outdoors: 0 })).toBe(0); // underground
  });
});

describe("ADR-800 dust devil lifecycle", () => {
  it("forms once, away from the centre, capped, wanders downwind, dies, and never doubles", () => {
    seed = 987654;
    const f = new WeatherFx();
    const hot = { ...base, windLevel: 1 };
    let spawn: { x: number; y: number } | undefined; let maxParticles = 0; let sawActive = false; let sawDeath = false; let travel = 0; let lastX = 0;
    for (let s = 0; s < 300; s++) {
      run(f, WeatherKindId.Heat, hot, 1);
      const st = f.devilState();
      expect(st.particles).toBeLessThanOrEqual(DUST_DEVIL.cap);
      maxParticles = Math.max(maxParticles, st.particles);
      if (st.active) {
        if (!sawActive || (spawn && (st.spawnX !== spawn.x || st.spawnY !== spawn.y))) { spawn = { x: st.spawnX, y: st.spawnY }; travel = 0; } // a (re)formation
        sawActive = true;
        travel = Math.max(travel, st.x - st.spawnX);
        lastX = st.x;
      } else if (sawActive) sawDeath = true;
    }
    expect(sawActive).toBe(true);
    expect(spawn).toBeDefined();
    expect(Math.hypot(spawn!.x - 40, spawn!.y - 40)).toBeGreaterThanOrEqual(DUST_DEVIL.minCentreDist); // never on top of the player
    expect(maxParticles).toBeGreaterThan(10); // a real column, not a mote or two
    expect(sawDeath).toBe(true); // lifetime is tens of seconds, then it is gone
    expect(travel).toBeGreaterThan(5); // wind is +x: the devil travelled downwind
    void lastX;
  });

  it("wet weather never forms one, and a kind change kills a live devil fast", () => {
    seed = 24680;
    const wet = new WeatherFx();
    run(wet, WeatherKindId.Storm, { ...base, summer: 1, windLevel: 1 }, 240);
    expect(wet.devilState().active).toBe(false);
    expect(wet.devilState().particles).toBe(0);

    const f = new WeatherFx();
    let active = false;
    for (let s = 0; s < 60 && !active; s++) { run(f, WeatherKindId.Heat, { ...base, windLevel: 1 }, 1); active = f.devilState().active; }
    expect(active).toBe(true);
    run(f, WeatherKindId.Rain, { ...base, windLevel: 1 }, 5); // rain arrives: hurried fade-out
    expect(f.devilState().active).toBe(false);
  });

  it("the quality scale caps the column like every other ambient bucket", () => {
    seed = 13579;
    const f = new WeatherFx(); f.scale = 0.5;
    let sawActive = false;
    for (let s = 0; s < 60; s++) {
      run(f, WeatherKindId.Heat, { ...base, windLevel: 1 }, 1);
      const st = f.devilState();
      expect(st.particles).toBeLessThanOrEqual(Math.round(DUST_DEVIL.cap * 0.5));
      if (st.active) sawActive = true;
    }
    expect(sawActive).toBe(true);
  });
});
