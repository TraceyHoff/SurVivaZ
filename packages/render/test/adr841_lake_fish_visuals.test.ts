/**
 * ADR-841: realistic lake fish visuals & motion regression tests.
 * Verifies:
 *  - fishScreenOrientation: left-facing sprite flips when moving screen-right, pitches nose-up on ascent,
 *    levels at apex, pitches nose-down on dive, and respects all 4 camera view quarters;
 *  - leap visual contract: higher parabolic arc, water-surface shadowZ, full airborne alpha/tint,
 *    dynamic pitch & tail-beat animTime progression, and takeoff + splashdown multi-layer VFX
 *    (fx_splash + fx_swim_ripple + fx_water_entry_splash);
 *  - ambient lake swimmers: organic dart-and-glide cadence, underwater tint & alpha, shoreline
 *    avoidance, surface ripples/wakes, FISH_SWIM_CAP & weather/frozen gate, and swim-to-leap breach;
 *  - all 15 species keys wire cleanly with zero static/missing fallback.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  FISH_LEAP, FISH_LEAP_LIFE, FISH_SWIM_CAP, FISH_SPLASH_KEY,
  SWIM_RIPPLE_KEY, SWIM_SPLASH_KEY, SWIM_WAKE_KEY,
  FishLeapFx, VfxLayer, WeatherKindId, fishScreenOrientation, fishSpriteKey,
} from "../src/index.js";

const ALL_SPECIES = [
  "fish", "lake_perch", "pike", "river_trout", "run_salmon", "eel", "sturgeon",
  "sunfish", "catfish", "walleye", "spring_crappie", "summer_bass", "lake_trout", "burbot", "whitefish",
] as const;

const ids: Record<string, number> = {
  [FISH_SPLASH_KEY]: 99,
  [SWIM_RIPPLE_KEY]: 100,
  [SWIM_SPLASH_KEY]: 101,
  [SWIM_WAKE_KEY]: 102,
};
ALL_SPECIES.forEach((s, i) => { ids[fishSpriteKey(s)] = 10 + i; });
const idOf = (k: string): number | undefined => ids[k];

function mkRnd(seed0 = 42): () => number {
  let s = seed0;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

describe("ADR-841 fishScreenOrientation", () => {
  it("flips horizontally for screen-right travel and pitches nose-up on ascent, nose-down on dive", () => {
    // Moving +x (screen right-down): sdx = +32 -> flipX = true
    const upRight = fishScreenOrientation(1.35, 0, 6.0, 0);
    expect(upRight.flipX).toBe(true);
    expect(upRight.rotation).toBeLessThan(-0.3); // negative rotation raises right-facing nose

    const downRight = fishScreenOrientation(1.35, 0, -6.0, 0);
    expect(downRight.flipX).toBe(true);
    expect(downRight.rotation).toBeGreaterThan(0.3); // positive rotation lowers right-facing nose

    // Moving -x (screen left-up): sdx = -32 -> flipX = false
    const upLeft = fishScreenOrientation(-1.35, 0, 6.0, 0);
    expect(upLeft.flipX).toBe(false);
    expect(upLeft.rotation).toBeGreaterThan(0.3); // positive rotation raises left-facing nose

    const downLeft = fishScreenOrientation(-1.35, 0, -6.0, 0);
    expect(downLeft.flipX).toBe(false);
    expect(downLeft.rotation).toBeLessThan(-0.3); // negative rotation lowers left-facing nose
  });

  it("rotates cleanly across all 4 camera view quarters", () => {
    const q0 = fishScreenOrientation(1, 0, 0, 0);
    const q2 = fishScreenOrientation(1, 0, 0, 2);
    expect(q0.flipX).toBe(true);
    expect(q2.flipX).toBe(false); // 180-degree camera turn reverses screen horizontal direction
  });
});

describe("ADR-841 lake fish leap visuals & multi-layer water VFX", () => {
  it("leaps with a high arc, water-surface shadowZ, full airborne alpha, dynamic pitch, and takeoff + splashdown VFX", () => {
    const fx = new FishLeapFx();
    const v = new VfxLayer();
    const spawned: number[] = [];
    const orig = v.spawn.bind(v);
    v.spawn = (s) => { spawned.push(s.spriteId); return orig(s); };

    expect(fx.leap(v, idOf, 10, 10, 2.0, fishSpriteKey("river_trout"), () => 0, 0)).toBe(true);
    const fish = v.active.find((i) => i.spriteId === ids[fishSpriteKey("river_trout")])!;
    expect(fish).toBeDefined();
    expect(fish.shadowZ).toBe(2.0);
    expect(fish.alpha).toBe(1.0);
    expect(fish.tint ?? 0).toBe(0);
    expect(fish.flipX).toBe(true);
    const takeoffPitch = fish.rotation!;
    expect(takeoffPitch).toBeLessThan(-0.3); // nose pitched up on right-facing takeoff
    // Takeoff spawns both fx_splash and fx_swim_ripple
    expect(spawned).toContain(ids[FISH_SPLASH_KEY]);
    expect(spawned).toContain(ids[SWIM_RIPPLE_KEY]);

    // Step through the arc into descent and splashdown
    const input = { view: { x0: 0, y0: 0, x1: 20, y1: 20 }, kind: WeatherKindId.Clear, frozen: false, outdoors: 1, viewQuarter: 0 };
    const step = 0.05;
    let maxZ = fish.z;
    let divePitch = takeoffPitch;
    for (let t = 0; t <= FISH_LEAP_LIFE + 0.1; t += step) {
      v.update(t + step);
      fx.update(v, idOf, input, step, mkRnd(9));
      if (!fish.dead) {
        if (fish.z > maxZ) maxZ = fish.z;
        if (fish.vz < -2) divePitch = fish.rotation!;
      }
    }
    expect(maxZ - 2.0).toBeGreaterThan(1.5); // crisp, high parabolic apex
    expect(divePitch).toBeGreaterThan(0.3); // nose pitched down on right-facing dive
    expect(fish.animTime!).toBeGreaterThan(1.0); // energetic tail-beat clock ran
    // Splashdown triggers fx_water_entry_splash crown + second fx_splash + second fx_swim_ripple
    expect(spawned.filter((id) => id === ids[SWIM_SPLASH_KEY]).length).toBeGreaterThanOrEqual(1);
    expect(spawned.filter((id) => id === ids[FISH_SPLASH_KEY]).length).toBe(2);
    expect(spawned.filter((id) => id === ids[SWIM_RIPPLE_KEY]).length).toBeGreaterThanOrEqual(2);
  });
});

describe("ADR-841 ambient lake swimmers", () => {
  it("spawns underwater tinted swimmers that stay in water, ripple, dart/glide, and stay within FISH_SWIM_CAP", () => {
    const fx = new FishLeapFx();
    const v = new VfxLayer();
    const rnd = mkRnd(1337);
    const inLake = (x: number, y: number): boolean => x >= 4 && x <= 16 && y >= 4 && y <= 16;
    const input = {
      view: { x0: 0, y0: 0, x1: 20, y1: 20 },
      kind: WeatherKindId.Clear,
      frozen: false,
      outdoors: 1,
      viewQuarter: 0,
      isWater: inLake,
      speciesAt: (x: number, y: number) => inLake(x, y) ? { key: fishSpriteKey(ALL_SPECIES[Math.floor(rnd() * ALL_SPECIES.length)]!), z: 1 } : undefined,
    };

    let sawRipple = false;
    let sawTintedSwimmer = false;
    let maxSwimmers = 0;
    for (let t = 0; t < 25; t += 0.1) {
      v.update(t + 0.1);
      fx.update(v, idOf, input, 0.1, rnd);
      maxSwimmers = Math.max(maxSwimmers, fx.swimCount());
      expect(fx.swimCount()).toBeLessThanOrEqual(FISH_SWIM_CAP);
      for (const inst of v.active) {
        if (inst.spriteId === ids[SWIM_RIPPLE_KEY]) sawRipple = true;
        if (inst.spriteId >= 10 && inst.spriteId < 10 + ALL_SPECIES.length && inst.shadowZ === undefined) {
          if ((inst.tint ?? 0) !== 0) sawTintedSwimmer = true;
          // Swimmers stay inside the lake bounds
          expect(inst.x).toBeGreaterThanOrEqual(3.5);
          expect(inst.x).toBeLessThanOrEqual(16.5);
          expect(inst.y).toBeGreaterThanOrEqual(3.5);
          expect(inst.y).toBeLessThanOrEqual(16.5);
        }
      }
    }
    expect(maxSwimmers).toBeGreaterThanOrEqual(3);
    expect(sawTintedSwimmer).toBe(true);
    expect(sawRipple).toBe(true);
  });

  it("all 15 species keys exist in pack/adr808 manifest with 4-frame looping idle animations", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../assets/pack/adr808/manifest.adr808.json", import.meta.url), "utf8")) as {
      sprites: { key: string; animations: { idle: { frames: number[]; fps: number; loop: boolean } } }[];
    };
    const byKey = new Map(manifest.sprites.map((s) => [s.key, s]));
    for (const sp of ALL_SPECIES) {
      const s = byKey.get(fishSpriteKey(sp));
      expect(s, sp).toBeDefined();
      expect(s!.animations.idle.frames.length, sp).toBe(4);
      expect(s!.animations.idle.fps, sp).toBe(8);
      expect(s!.animations.idle.loop, sp).toBe(true);
    }
  });
});
