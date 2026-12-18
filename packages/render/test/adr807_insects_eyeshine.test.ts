/**
 * ADR-807 (items C1 + C6): ambient insects in the ADR-799 WeatherFx machinery and the
 * animal-eyeshine glint rule. Insects: butterflies (spring/summer daylight over meadow
 * habitat), dragonflies (warm-season daylight over water), moths (dark, around lit
 * spots only) — all grounded by precipitation and all sharing INSECT_FX_CAP live
 * instances inside the existing tier-scaled ambient budget. Eyeshine: two glints only
 * in darkness and only where an actual light's falloff reaches the animal, positioned
 * from the resolved sprite's frame geometry (no per-kind eye data exists).
 */
import { describe, it, expect } from "vitest";
import { AMBIENT_FX, INSECT_FX_CAP, TileId, VfxLayer, WeatherFx, WeatherKindId, ambientFxLevels, animalEyeGlints, butterflyHabitat, dragonflyHabitat, type AmbientInput } from "../src/index.js";

const base: AmbientInput = { summer: 0, fall: 0, spring: 0, windLevel: 0, outdoors: 1 };
const view = { x0: 0, y0: 0, x1: 20, y1: 20, tiles: 400 };
const ids: Record<string, number> = { fx_firefly: 1, fx_leaf: 2, fx_sx_petal: 3, fx_dust: 4, fx_butterfly: 5, fx_dragonfly: 6, fx_moth: 7 };
let seed = 11;
const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
function run(f: WeatherFx, kind: number, daylight: number, ambient: AmbientInput, n = 300): void {
  const v = new VfxLayer();
  for (let i = 0; i < n; i++) f.update(v, (k) => ids[k], kind, { snow: 0, wind: ambient.windLevel }, daylight, { x: 1, y: 0 }, view, 0.1, rnd, ambient);
}

describe("ADR-807 insect levels", () => {
  it("butterflies: spring/summer daylight only, grounded by precipitation", () => {
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1 }, 1).butterfly).toBe(1);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, spring: 1 }, 1).butterfly).toBeCloseTo(0.8);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1 }, 0.35).butterfly).toBe(0); // too dim
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1 }, 0.05).butterfly).toBe(0); // night
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, fall: 1 }, 1).butterfly).toBe(0); // no fall butterflies
    expect(ambientFxLevels(WeatherKindId.Rain, { ...base, summer: 1 }, 1).butterfly).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Storm, { ...base, summer: 1 }, 1).butterfly).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Snow, { ...base, summer: 1 }, 1).butterfly).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1, outdoors: 0 }, 1).butterfly).toBe(0); // underground
  });

  it("dragonflies: warm seasons in daylight, grounded by precipitation", () => {
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1 }, 1).dragonfly).toBe(1);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, spring: 1 }, 1).dragonfly).toBeCloseTo(0.55);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, fall: 1 }, 1).dragonfly).toBeCloseTo(0.25);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1 }, 0.1).dragonfly).toBe(0); // night
    expect(ambientFxLevels(WeatherKindId.Rain, { ...base, summer: 1 }, 1).dragonfly).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Blizzard, { ...base, summer: 1 }, 1).dragonfly).toBe(0);
  });

  it("moths: the night shift on the firefly darkness gate, grounded by precipitation", () => {
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1 }, 0.05).moth).toBe(1);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1 }, 0.35).moth).toBeCloseTo(0.5);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1 }, 0.5).moth).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Clear, { ...base, summer: 1 }, 1).moth).toBe(0); // day
    expect(ambientFxLevels(WeatherKindId.Rain, { ...base, summer: 1 }, 0.05).moth).toBe(0);
    expect(ambientFxLevels(WeatherKindId.Storm, { ...base, summer: 1 }, 0.05).moth).toBe(0);
  });

  it("habitat weights: grass is the meadow, water is the skim surface, dry land is nothing for dragonflies", () => {
    expect(butterflyHabitat(TileId.Grass)).toBe(1);
    expect(butterflyHabitat(TileId.Forest)).toBeCloseTo(0.75);
    expect(butterflyHabitat(TileId.Water)).toBeLessThan(0.1);
    expect(dragonflyHabitat(TileId.Water)).toBe(1);
    expect(dragonflyHabitat(TileId.ShallowWater)).toBe(1);
    expect(dragonflyHabitat(TileId.Grass)).toBe(0);
    expect(dragonflyHabitat(TileId.Forest)).toBe(0);
  });
});

describe("ADR-807 insect spawning", () => {
  it("butterflies fill over meadow habitat in summer daylight; habitat 0 starves them; rain grounds them", () => {
    const f = new WeatherFx();
    run(f, WeatherKindId.Clear, 1, { ...base, summer: 1, butterflyHabitat: () => 1 });
    expect(f.insectCounts().butterfly).toBeGreaterThan(0);

    const starved = new WeatherFx();
    run(starved, WeatherKindId.Clear, 1, { ...base, summer: 1, butterflyHabitat: () => 0 });
    expect(starved.insectCounts().butterfly).toBe(0);

    const wet = new WeatherFx();
    run(wet, WeatherKindId.Rain, 1, { ...base, summer: 1, butterflyHabitat: () => 1 });
    expect(wet.insectCounts().total).toBe(0);
  });

  it("dragonflies spawn only over water habitat", () => {
    const f = new WeatherFx();
    run(f, WeatherKindId.Clear, 1, { ...base, summer: 1, dragonflyHabitat: () => 1 });
    expect(f.insectCounts().dragonfly).toBeGreaterThan(0);

    const dry = new WeatherFx();
    run(dry, WeatherKindId.Clear, 1, { ...base, summer: 1, dragonflyHabitat: () => 0 });
    expect(dry.insectCounts().dragonfly).toBe(0);
  });

  it("moths need a lit spot: none in view, no moths; with one, they gather", () => {
    const dark = new WeatherFx();
    run(dark, WeatherKindId.Clear, 0.05, { ...base, summer: 1, lightSpots: () => [] });
    expect(dark.insectCounts().moth).toBe(0);

    const lit = new WeatherFx();
    run(lit, WeatherKindId.Clear, 0.05, { ...base, summer: 1, lightSpots: () => [{ x: 10, y: 10 }] });
    expect(lit.insectCounts().moth).toBeGreaterThan(0);

    const day = new WeatherFx();
    run(day, WeatherKindId.Clear, 1, { ...base, summer: 1, lightSpots: () => [{ x: 10, y: 10 }] });
    expect(day.insectCounts().moth).toBe(0); // daylight gate still applies
  });

  it("the three kinds share one cap: total live insects never exceeds INSECT_FX_CAP x scale", () => {
    const f = new WeatherFx();
    // Drive all three kinds hard in sequence (day for butterflies/dragonflies, night for moths).
    run(f, WeatherKindId.Clear, 1, { ...base, summer: 1, spring: 1, butterflyHabitat: () => 1, dragonflyHabitat: () => 1 }, 600);
    const c = f.insectCounts();
    expect(c.total).toBeLessThanOrEqual(INSECT_FX_CAP);
    expect(c.total).toBeGreaterThan(0);
    expect(c.butterfly).toBeLessThanOrEqual(AMBIENT_FX.butterfly.cap);
    expect(c.dragonfly).toBeLessThanOrEqual(AMBIENT_FX.dragonfly.cap);

    const low = new WeatherFx(); low.scale = 0.25;
    run(low, WeatherKindId.Clear, 1, { ...base, summer: 1, spring: 1, butterflyHabitat: () => 1, dragonflyHabitat: () => 1 }, 600);
    expect(low.insectCounts().total).toBeLessThanOrEqual(Math.round(INSECT_FX_CAP * 0.25));
  });
});

describe("ADR-807 eyeshine", () => {
  // A wolf-sized frame (48x48, anchor 0.5 / 0.875) standing at the origin facing +x.
  const animal = { x: 0, y: 0, z: 0, facing: 0, frameW: 48, frameH: 48, anchorX: 0.5, anchorY: 0.875, scale: 1 };
  const lamp = { x: 2, y: 0, radius: 6, intensity: 1 };

  it("glints only in darkness: none by day, two at night inside the light", () => {
    expect(animalEyeGlints(animal, [lamp], 1)).toEqual([]);
    expect(animalEyeGlints(animal, [lamp], 0.55)).toEqual([]);
    const g = animalEyeGlints(animal, [lamp], 0);
    expect(g.length).toBe(2);
  });

  it("no glint for an unlit animal at the same distance (light radius, not range, decides)", () => {
    expect(animalEyeGlints(animal, [{ ...lamp, radius: 1 }], 0)).toEqual([]); // outside the radius
    expect(animalEyeGlints(animal, [{ ...lamp, intensity: 0 }], 0)).toEqual([]); // a dead lamp
    expect(animalEyeGlints(animal, [], 0)).toEqual([]); // no lights at all
    // the same animal, same distance, but the lamp's radius now reaches it:
    expect(animalEyeGlints(animal, [lamp], 0).length).toBe(2);
  });

  it("glints sit at the derived eye anchor: ahead along facing, split across it, at eye height", () => {
    const g = animalEyeGlints(animal, [lamp], 0);
    // head centre: EYE_FORWARD_FRAC (0.3) of the 48px frame at 64px/tile = 0.225 ahead
    const midX = (g[0]!.x + g[1]!.x) / 2, midY = (g[0]!.y + g[1]!.y) / 2;
    expect(midX).toBeCloseTo(0.225, 5);
    expect(midY).toBeCloseTo(0, 5);
    // separation: 0.16 of the world width (0.75 tiles) across the facing perpendicular
    expect(Math.abs(g[0]!.y - g[1]!.y)).toBeCloseTo(0.12, 5);
    expect(g[0]!.x).toBeCloseTo(g[1]!.x, 5);
    // eye height: (anchorY - 0.32) x frameH px at 16px per z level = (0.875-0.32)*48/16
    expect(g[0]!.z).toBeCloseTo((0.875 - 0.32) * 48 / 16, 5);
    // facing +y rotates the pair with the animal
    const g2 = animalEyeGlints({ ...animal, facing: Math.PI / 2 }, [lamp], 0);
    expect((g2[0]!.x + g2[1]!.x) / 2).toBeCloseTo(0, 5);
    expect((g2[0]!.y + g2[1]!.y) / 2).toBeCloseTo(0.225, 5);
    // subtle: small scale, partial alpha, brighter deeper in the light
    expect(g[0]!.scale).toBeLessThan(0.6);
    expect(g[0]!.alpha).toBeGreaterThan(0); expect(g[0]!.alpha).toBeLessThanOrEqual(0.9);
  });
});
