/**
 * ADR-799 (items 1+2): season-long ambient life in weatherFx — fireflies on summer nights,
 * falling leaves all fall, petal drift all spring, dust on the dry kinds. Pure functions of
 * the replicated season blends, the weather kind, daylight and the wind level; spawned
 * through the same WeatherFx machinery as rain/snow and capped by the quality particle
 * scale. Firefly density follows a per-tile habitat weight (forest/water best).
 */
import { describe, it, expect } from "vitest";
import { AMBIENT_FX, TileId, VfxLayer, WeatherFx, WeatherKindId, ambientFxLevels, fireflyHabitat, type AmbientInput } from "../src/index.js";

const base: AmbientInput = { summer: 0, fall: 0, spring: 0, windLevel: 0, outdoors: 1 };
const view = { x0: 0, y0: 0, x1: 20, y1: 20, tiles: 400 };
const ids: Record<string, number> = { fx_firefly: 1, fx_leaf: 2, fx_sx_petal: 3, fx_dust: 4 };
let seed = 7;
const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
function run(f: WeatherFx, kind: number, daylight: number, ambient: AmbientInput, n = 300): void {
  const v = new VfxLayer();
  for (let i = 0; i < n; i++) f.update(v, (k) => ids[k], kind, { snow: 0, wind: ambient.windLevel }, daylight, { x: 1, y: 0 }, view, 0.1, rnd, ambient);
}

describe("ADR-799 ambient levels", () => {
  it("fireflies: summer nights only, fading in as daylight falls, never in wet or cold kinds", () => {
    const night = { ...base, summer: 1 };
    expect(ambientFxLevels(WeatherKindId.Clear, night, 0.05).firefly).toBe(1);
    expect(ambientFxLevels(WeatherKindId.Clear, night, 0.35).firefly).toBeCloseTo(0.5);
    expect(ambientFxLevels(WeatherKindId.Clear, night, 0.5).firefly).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Clear, night, 1).firefly).toBe(0); // day
    expect(ambientFxLevels(WeatherKindId.Clear, base, 0.05).firefly).toBe(0); // not summer
    expect(ambientFxLevels(WeatherKindId.Rain, night, 0.05).firefly).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Storm, night, 0.05).firefly).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Snow, night, 0.05).firefly).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...night, outdoors: 0 }, 0.05).firefly).toBe(0); // underground
  });

  it("leaves ride the fall blend and the wind; petals ride spring the same way", () => {
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, fall: 1 }, 1).leafFall).toBeCloseTo(0.35); // calm floor
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, fall: 1, windLevel: 1 }, 1).leafFall).toBe(1);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, fall: 0.5, windLevel: 1 }, 1).leafFall).toBeCloseTo(0.5);
    expect(ambientFxLevels(WeatherKindId.Clear, base, 1).leafFall).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, spring: 1, windLevel: 1 }, 1).petal).toBe(1);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, spring: 1 }, 1).leafFall).toBe(0);
  });

  it("dust only on the dry kinds (the drought signal the client can see), scaled by wind", () => {
    expect(ambientFxLevels(WeatherKindId.Heat, base, 1).dust).toBeCloseTo(0.3);
    expect(ambientFxLevels(WeatherKindId.Heat, { ...base, windLevel: 1 }, 1).dust).toBe(1);
    expect(ambientFxLevels(WeatherKindId.HeatLightning, { ...base, windLevel: 1 }, 1).dust).toBe(1);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, windLevel: 1 }, 1).dust).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Windy, { ...base, summer: 1, windLevel: 1 }, 1).dust).toBeCloseTo(0.5); // summer wind carries some
    expect(ambientFxLevels(WeatherKindId.Windy, { ...base, windLevel: 1 }, 1).dust).toBe(0); // winter wind does not
    expect(ambientFxLevels(WeatherKindId.Rain, { ...base, windLevel: 1 }, 1).dust).toBe(0);
  });

  it("habitat weights favour forest and water edges", () => {
    expect(fireflyHabitat(TileId.Forest)).toBe(1);
    expect(fireflyHabitat(TileId.Water)).toBeCloseTo(0.9);
    expect(fireflyHabitat(TileId.Grass)).toBeCloseTo(0.7);
    expect(fireflyHabitat(TileId.Stone)).toBeCloseTo(0.1);
  });
});

describe("ADR-799 ambient spawning", () => {
  it("summer night fills fireflies to the cap; habitat 0 starves them; winter spawns none", () => {
    const f = new WeatherFx();
    run(f, WeatherKindId.Clear, 0.05, { ...base, summer: 1, habitat: () => 1 });
    expect(f.ambientCounts().firefly).toBe(AMBIENT_FX.firefly.cap);
    expect(f.ambientCounts().leafFall).toBe(0);

    const starved = new WeatherFx();
    run(starved, WeatherKindId.Clear, 0.05, { ...base, summer: 1, habitat: () => 0 });
    expect(starved.ambientCounts().firefly).toBe(0);

    const winter = new WeatherFx();
    run(winter, WeatherKindId.Clear, 0.05, { ...base, habitat: () => 1 });
    expect(winter.ambientCounts()).toEqual({ firefly: 0, leafFall: 0, petal: 0, dust: 0 });
  });

  it("fall leaves and spring petals fill to their caps on a windy day; heat fills dust", () => {
    const fall = new WeatherFx();
    run(fall, WeatherKindId.Clear, 1, { ...base, fall: 1, windLevel: 1 });
    expect(fall.ambientCounts().leafFall).toBe(AMBIENT_FX.leafFall.cap);

    const spring = new WeatherFx();
    run(spring, WeatherKindId.Clear, 1, { ...base, spring: 1, windLevel: 1 });
    expect(spring.ambientCounts().petal).toBe(AMBIENT_FX.petal.cap);

    const heat = new WeatherFx();
    run(heat, WeatherKindId.Heat, 1, { ...base, windLevel: 1 });
    expect(heat.ambientCounts().dust).toBe(AMBIENT_FX.dust.cap);
  });

  it("the quality particle scale shrinks the caps (device-tier cost model)", () => {
    const low = new WeatherFx();
    low.scale = 0.25;
    run(low, WeatherKindId.Clear, 0.05, { ...base, summer: 1, habitat: () => 1 });
    expect(low.ambientCounts().firefly).toBeLessThanOrEqual(Math.round(AMBIENT_FX.firefly.cap * 0.25));
    expect(low.ambientCounts().firefly).toBeGreaterThan(0);
  });

  it("no ambient input, no ambient particles (older callers unchanged)", () => {
    const f = new WeatherFx();
    const v = new VfxLayer();
    for (let i = 0; i < 50; i++) f.update(v, (k) => ids[k], WeatherKindId.Clear, { snow: 0, wind: 1 }, 0.05, { x: 1, y: 0 }, view, 0.1, rnd);
    expect(f.ambientCounts()).toEqual({ firefly: 0, leafFall: 0, petal: 0, dust: 0 });
  });
});
