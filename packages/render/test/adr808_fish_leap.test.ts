/**
 * ADR-808: jumping fish — the render-side FishLeapFx. Ambient leaps spawn only over
 * water the caller's sampler vouches for (a species plausible for that tile + season),
 * respect FISH_LEAP_CAP, and are grounded by frozen water and the hard precipitation
 * kinds; a catch leap fires once per call with the caught species' sprite; every leap
 * splashes where it leaves the water and where it lands. Render-local randomness
 * only — the sim's rng streams are never touched (the sampler is injected).
 */
import { describe, it, expect } from "vitest";
import { FISH_LEAP, FISH_LEAP_CAP, FISH_LEAP_LIFE, FishLeapFx, VfxLayer, WeatherKindId, fishLeapGateOpen, fishSpriteKey } from "../src/index.js";

const ids: Record<string, number> = { fx_fish_pike: 10, fx_fish_eel: 11, fx_splash: 99 };
const idOf = (k: string): number | undefined => ids[k];
let seed = 7;
const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
const view = { x0: 0, y0: 0, x1: 20, y1: 20 };
const open = { view, kind: WeatherKindId.Clear, frozen: false, outdoors: 1 } as const;

function countingLayer(): { v: VfxLayer; spawns: { spriteId: number; x: number; y: number }[] } {
  const v = new VfxLayer(); const spawns: { spriteId: number; x: number; y: number }[] = [];
  const orig = v.spawn.bind(v);
  v.spawn = (s) => { spawns.push({ spriteId: s.spriteId, x: s.x, y: s.y }); return orig(s); };
  return { v, spawns };
}

describe("ADR-808 leap gate", () => {
  it("frozen water and storm/blizzard/snow ground the fish; rain and calm kinds do not", () => {
    expect(fishLeapGateOpen(WeatherKindId.Clear, false)).toBe(true);
    expect(fishLeapGateOpen(WeatherKindId.Rain, false)).toBe(true); // fish rise in rain
    expect(fishLeapGateOpen(WeatherKindId.Storm, false)).toBe(false);
    expect(fishLeapGateOpen(WeatherKindId.Blizzard, false)).toBe(false);
    expect(fishLeapGateOpen(WeatherKindId.Snow, false)).toBe(false);
    expect(fishLeapGateOpen(WeatherKindId.Clear, true)).toBe(false); // frozen
    expect(fishLeapGateOpen(WeatherKindId.Rain, true)).toBe(false);
  });

  it("sprite keys name the adr808 frames", () => {
    expect(fishSpriteKey("lake_perch")).toBe("fx_fish_lake_perch");
    expect(FISH_LEAP_LIFE).toBeCloseTo((2 * FISH_LEAP.vz) / FISH_LEAP.gravity, 6);
  });
});

describe("ADR-808 leap spawning", () => {
  it("a leap spawns the species sprite arcing (vz up, gravity down) plus a leaving splash", () => {
    const fx = new FishLeapFx(); const { v, spawns } = countingLayer();
    expect(fx.leap(v, idOf, 5, 5, 0, "fx_fish_pike", rnd)).toBe(true);
    expect(fx.leapCount()).toBe(1);
    const fish = v.active.find((i) => i.spriteId === ids.fx_fish_pike)!;
    expect(fish.vz).toBe(FISH_LEAP.vz); expect(fish.gravity).toBe(FISH_LEAP.gravity);
    expect(fish.lifetime).toBeCloseTo(FISH_LEAP_LIFE, 6);
    expect(spawns.filter((s) => s.spriteId === ids.fx_splash).length).toBe(1); // leaving splash only, so far
  });

  it("the landing splash fires when the airtime runs out, at the landing point", () => {
    const fx = new FishLeapFx(); const { v, spawns } = countingLayer();
    fx.leap(v, idOf, 5, 5, 0, "fx_fish_pike", () => 0); // rnd 0: angle 0 -> drifts +x
    fx.update(v, idOf, { ...open }, FISH_LEAP_LIFE + 0.01, rnd);
    const splashes = spawns.filter((s) => s.spriteId === ids.fx_splash);
    expect(splashes.length).toBe(2);
    expect(splashes[1]!.x).toBeCloseTo(5 + FISH_LEAP.speed * FISH_LEAP_LIFE, 4);
    expect(splashes[1]!.y).toBeCloseTo(5, 4);
  });

  it("the cap binds: at most FISH_LEAP_CAP fish airborne, further leaps refused (and spawn nothing)", () => {
    const fx = new FishLeapFx(); const { v, spawns } = countingLayer();
    for (let i = 0; i < FISH_LEAP_CAP; i++) expect(fx.leap(v, idOf, 5, 5, 0, "fx_fish_pike", rnd)).toBe(true);
    const before = spawns.length;
    expect(fx.leap(v, idOf, 5, 5, 0, "fx_fish_pike", rnd)).toBe(false);
    expect(fx.leapCount()).toBe(FISH_LEAP_CAP);
    expect(spawns.length).toBe(before); // a refused leap spends no splash either
    fx.scale = 0.5; // quality scale shrinks the cap like every ambient bucket
    const fx2 = new FishLeapFx(); fx2.scale = 0.5; const c2 = countingLayer();
    for (let i = 0; i < 10; i++) fx2.leap(c2.v, idOf, 5, 5, 0, "fx_fish_pike", rnd);
    expect(fx2.leapCount()).toBe(Math.round(FISH_LEAP_CAP * 0.5));
  });

  it("an unregistered species sprite spawns nothing (no fallback art)", () => {
    const fx = new FishLeapFx(); const { v, spawns } = countingLayer();
    expect(fx.leap(v, idOf, 5, 5, 0, "fx_fish_unpainted", rnd)).toBe(false);
    expect(spawns.length).toBe(0);
  });

  it("catchLeap fires once per call, with the caught species' own sprite", () => {
    const fx = new FishLeapFx(); const { v, spawns } = countingLayer();
    expect(fx.catchLeap(v, idOf, 3, 4, 0, "eel", rnd)).toBe(true);
    expect(spawns.filter((s) => s.spriteId === ids.fx_fish_eel).length).toBe(1);
    expect(fx.leapCount()).toBe(1);
  });
});

describe("ADR-808 ambient leaps", () => {
  const water = { speciesAt: (x: number, y: number) => (x > 5 && y > 5 ? { key: "fx_fish_pike", z: 0 } : undefined) };
  function run(fx: FishLeapFx, input: Parameters<FishLeapFx["update"]>[2], seconds: number): VfxLayer {
    const v = new VfxLayer();
    for (let t = 0; t < seconds; t += 0.25) fx.update(v, idOf, input, 0.25, rnd);
    return v;
  }

  it("ambient leaps appear over vouched water, inside the view, and never exceed the cap", () => {
    const fx = new FishLeapFx(); const { v, spawns } = countingLayer();
    for (let t = 0; t < 120; t += 0.25) { fx.update(v, idOf, { ...open, ...water }, 0.25, rnd); expect(fx.leapCount()).toBeLessThanOrEqual(FISH_LEAP_CAP); }
    const fish = spawns.filter((s) => s.spriteId === ids.fx_fish_pike);
    expect(fish.length).toBeGreaterThan(3);
    for (const f of fish) { expect(f.x).toBeGreaterThan(5); expect(f.y).toBeGreaterThan(5); expect(f.x).toBeLessThanOrEqual(20); expect(f.y).toBeLessThanOrEqual(20); }
  });

  it("dry views, frozen water, storms and the underground spawn nothing", () => {
    for (const input of [
      { ...open, speciesAt: () => undefined },
      { ...open, ...water, frozen: true },
      { ...open, ...water, kind: WeatherKindId.Storm },
      { ...open, ...water, kind: WeatherKindId.Snow },
      { ...open, ...water, outdoors: 0 },
    ]) {
      const fx = new FishLeapFx(); run(fx, input, 60);
      expect(fx.leapCount()).toBe(0);
    }
  });
});
