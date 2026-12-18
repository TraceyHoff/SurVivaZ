/**
 * ADR-811: wet-illness rules, weather-driven drying, smaller aggro range.
 *
 * Illness: wetness alone accrues cold/flu exposure only in cold air (ambient < warmAmbientC =
 * 23.9C = 75F). In warm air the risk follows a sustained cold BODY, plus one warm exception:
 * prolonged continuous immersion (immersionSeconds = 600 shipped; hot springs excluded).
 * Drying: the rate is base x fire x wind x humidity x air warmth (temperatureDryMul) x sun
 * (entityDryRate), shared by exposureSystem and the character sheet.
 * Aggro: hostile/territorial acquisition ranges cut ~30% in ai.json (wolf 2.5 -> 1.75, cougar
 * 4 -> 2.8, wolverine 3 -> 2.1, bear 5 -> 3.5, zombies-off bear 8 -> 5.6, snake 1.6 -> 1.1);
 * leashes, retaliation and defensive kinds are unchanged.
 */
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Transform, Weather, type Entity, type World } from "@engine/core";
import { TileMap, waterFeatureLayout } from "@engine/world";
import * as G from "../src/index.js";
import { DamageCause } from "../src/index.js";
import { isSpringAt } from "../src/river_current.js";
import { makeWorld, steps } from "./helpers.js";

const SEC = 20;
const wetOf = (w: World, e: Entity) => w.getField(e, G.Exposure, "wetness") ?? 0;
const coldTicksOf = (w: World, e: Entity) => w.getField(e, G.Diseases, "coldTicks") ?? 0;
const immersionOf = (w: World, e: Entity) => w.getField(e, G.Diseases, "immersionTicks") ?? 0;
const has = (w: World, p: Entity, key: string): boolean => G.hasDisease(w, p, key);
/** Run diseaseSystem directly for `seconds` of game time (no vitals drift: body temp stays as set). */
const diseaseFor = (w: World, seconds: number): void => { for (let i = 0; i < seconds * SEC; i++) G.diseaseSystem(w, 1 / SEC); };
/** Test defs with a 5s immersion threshold, so the prolonged-immersion path is reachable quickly.
 * warmAmbientC is deliberately omitted: the code fallback (23.9) must apply. */
const immersionDefs = (): G.GameDefs => {
  const raw = JSON.parse(JSON.stringify(G.DEFAULT_RAW_DEFS)) as G.RawDefs;
  raw.diseases.exposure = { coldSeconds: 360, heatSeconds: 180, sprintSeconds: 90, restSeconds: 30, immersionSeconds: 5 };
  return G.loadDefs(raw, { lock: G.DEFAULT_ID_LOCK });
};
/** task33-style terrain: water (tile 1) for tx >= 2, grass (tile 3) elsewhere. Never a spring. */
const waterEast = (w: World): void => w.setResource(G.TerrainRes, { tileAt: (tx: number) => (tx >= 2 ? 1 : 3), heightAt: () => 0 });

describe("ADR-811 illness: wet is not a flu risk when warm", () => {
  it.each([false, true])("soaked in warm summer air accrues no cold exposure at all (AI human %s)", (ai) => {
    const w = makeWorld(); // default test world: hot summer, ambient ~31C >= 23.9C (75F)
    expect(G.ambientTemperature(w, 0, 0)).toBeGreaterThanOrEqual(G.WARM_AMBIENT_C);
    const p = G.spawnPlayer(w, { x: 0, y: 0 }); if (ai) G.setAiHumanPredicate(w, (e) => e === p);
    w.set(p, G.Survival, { bodyTemp: 37 });
    w.setField(p, G.Exposure, "wetness", 1); // soaked
    diseaseFor(w, 700); // longer than the old 306s soaked threshold — twice over
    expect(coldTicksOf(w, p)).toBe(0);
    expect(has(w, p, "common_cold")).toBe(false);
    expect(has(w, p, "influenza")).toBe(false);
  });

  it("the shipped tuning carries the warm gate and the immersion duration", () => {
    const t = G.defaultDefs().diseaseTuning;
    expect(t.exposure.warmAmbientC).toBe(23.9); // 75F in the game's Celsius
    expect(t.exposure.immersionSeconds).toBe(600); // 10 continuous minutes in the water
  });

  it("wet with a sustained cold body still contracts — even in warm air (the risk follows the body)", () => {
    const w = makeWorld(); // warm air
    const p = G.spawnPlayer(w, { x: 0, y: 0 });
    w.set(p, G.Survival, { bodyTemp: 34.5 }); // below hypothermiaBelow (35)
    w.setField(p, G.Exposure, "wetness", 1);
    G.ensureDiseases(w, p);
    w.setField(p, G.Diseases, "coldTicks", 306 * SEC - 2); // soaked threshold (360 x 0.85)
    G.diseaseSystem(w, 1 / SEC); expect(has(w, p, "common_cold")).toBe(false);
    G.diseaseSystem(w, 1 / SEC); expect(has(w, p, "common_cold")).toBe(true);
  });

  it("wet alone in cold air still accrues (winter), for player and bot alike", () => {
    for (const ai of [false, true]) {
      const w = makeWorld(); setSeason(w, 2); // winter: ambient well below 23.9C
      const p = G.spawnPlayer(w, { x: 0, y: 0 }); if (ai) G.setAiHumanPredicate(w, (e) => e === p);
      w.set(p, G.Survival, { bodyTemp: 37 });
      w.setField(p, G.Exposure, "wetness", 1);
      G.ensureDiseases(w, p);
      w.setField(p, G.Diseases, "coldTicks", 306 * SEC - 2);
      G.diseaseSystem(w, 1 / SEC); expect(has(w, p, "common_cold")).toBe(false);
      G.diseaseSystem(w, 1 / SEC); expect(has(w, p, "common_cold")).toBe(true);
    }
  });
});

describe("ADR-811 illness: prolonged immersion", () => {
  it.each([false, true])("continuous immersion contracts a cold even in warm weather (AI human %s)", (ai) => {
    const w = makeWorld({ defs: immersionDefs() }); waterEast(w);
    const p = G.spawnPlayer(w, { x: 2.5, y: 0.5 }); if (ai) G.setAiHumanPredicate(w, (e) => e === p);
    w.set(p, G.Survival, { bodyTemp: 37 });
    diseaseFor(w, 4); // 4s < 5s threshold: progress banked, no disease yet
    expect(immersionOf(w, p)).toBe(4 * SEC);
    expect(has(w, p, "common_cold")).toBe(false);
    diseaseFor(w, 1); // the 5th continuous second crosses it
    expect(has(w, p, "common_cold")).toBe(true);
  });

  it("leaving the water resets the immersion clock — two short dips never add up", () => {
    const w = makeWorld({ defs: immersionDefs() }); waterEast(w);
    const p = G.spawnPlayer(w, { x: 2.5, y: 0.5 });
    w.set(p, G.Survival, { bodyTemp: 37 });
    diseaseFor(w, 4);
    expect(immersionOf(w, p)).toBe(4 * SEC);
    w.set(p, Transform, { x: 0.5, y: 0.5 }); // dry land
    G.diseaseSystem(w, 1 / SEC);
    expect(immersionOf(w, p)).toBe(0);
    w.set(p, Transform, { x: 2.5, y: 0.5 }); // back in for another 4s: still short of 5 continuous
    diseaseFor(w, 4);
    expect(has(w, p, "common_cold")).toBe(false);
  });

  it("a hot spring never counts as immersion (ADR-723 water warms the bather)", () => {
    // Find a seed whose region pond is a hot spring (adr723 rig).
    let spring: { w: World; cx: number; cy: number } | undefined;
    for (let seed = 1; seed < 80 && !spring; seed++) {
      const w = makeWorld({ defs: immersionDefs() }, seed);
      const pond = waterFeatureLayout(seed).pond;
      const map = new TileMap();
      for (let y = pond.y - pond.r - 3; y <= pond.y + pond.r + 3; y++) {
        for (let x = pond.x - pond.r - 3; x <= pond.x + pond.r + 3; x++) {
          if (Math.hypot(x - pond.x, y - pond.y) <= pond.r) map.setTile(x, y, 1);
        }
      }
      w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
      if (isSpringAt(w, pond.x + 0.5, pond.y + 0.5)) spring = { w, cx: pond.x + 0.5, cy: pond.y + 0.5 };
    }
    expect(spring).toBeDefined();
    const p = G.spawnPlayer(spring!.w, { x: spring!.cx, y: spring!.cy });
    p && spring!.w.set(p, G.Survival, { bodyTemp: 37 });
    diseaseFor(spring!.w, 12); // more than twice the 5s test threshold
    expect(immersionOf(spring!.w, p)).toBe(0);
    expect(has(spring!.w, p, "common_cold")).toBe(false);
  });
});

describe("ADR-811 drying: the weather sets the rate", () => {
  it("temperatureDryMul: the shipped warmth table", () => {
    expect(G.temperatureDryMul(-20)).toBeCloseTo(0.5, 5); // clamped at the cold end
    expect(G.temperatureDryMul(-10)).toBeCloseTo(0.5, 5);
    expect(G.temperatureDryMul(0)).toBeCloseTo(0.65, 5);
    expect(G.temperatureDryMul(10)).toBeCloseTo(0.85, 5);
    expect(G.temperatureDryMul(20)).toBeCloseTo(1.1, 5);
    expect(G.temperatureDryMul(25)).toBeCloseTo(1.3, 5); // interpolated
    expect(G.temperatureDryMul(30)).toBeCloseTo(1.5, 5);
    expect(G.temperatureDryMul(38)).toBeCloseTo(1.7, 5);
    expect(G.temperatureDryMul(45)).toBeCloseTo(1.7, 5); // clamped at the hot end
  });

  it("entityDryRate: a hot sunny windy day dries ~7x a cold overcast calm one", () => {
    const env = G.defaultDefs().environment;
    const base = { heat: 0, humidity: 0.5 };
    const hotSunnyWindy = G.entityDryRate(env, { ...base, windExposure: 1, windSpeed: 12, ambientC: 31, sunLevel: 1 });
    const coldOvercastCalm = G.entityDryRate(env, { ...base, windExposure: 0, windSpeed: 0, ambientC: 0, sunLevel: 0 });
    // (1 + 0.5 x 12/12) wind x 1.54 warmth x 2 sun = 4.62 vs 0.65 cold — ratio ~7.1
    expect(hotSunnyWindy / coldOvercastCalm).toBeGreaterThan(6);
    expect(hotSunnyWindy / coldOvercastCalm).toBeLessThan(8);
    // Fire still triples whatever the weather gives (ADR-465), and no sun means no sun factor.
    expect(G.entityDryRate(env, { ...base, heat: 1, windExposure: 0, windSpeed: 0, ambientC: 0, sunLevel: 0 })).toBeCloseTo(coldOvercastCalm * 3, 6);
    // Full dry from soaked (1.0): 115s at the bare base rate, ~50s on the hot day, ~353s in the cold calm.
    expect(G.wetDrySeconds(1, hotSunnyWindy)).toBeLessThan(G.wetDrySeconds(1, env.dryPerSec) / 2);
    expect(G.wetDrySeconds(1, hotSunnyWindy) * 6).toBeLessThan(G.wetDrySeconds(1, coldOvercastCalm));
  });

  it("live: soaked dries fully on a hot sunny windy day, stays soaked in cold overcast calm", () => {
    const hot = makeWorld(); // clear summer, ~31C, full sun
    Object.assign(hot.env(Weather), { windSpeed: 8 });
    const hp = G.spawnPlayer(hot, { x: 0, y: 0 });
    hot.setField(hp, G.Exposure, "wetness", 1);
    steps(hot, 90 * SEC);
    expect(wetOf(hot, hp)).toBe(0);

    const cold = makeWorld(); setSeason(cold, 2); // winter
    Object.assign(cold.env(Weather), { kind: G.WeatherKind.Fog, windSpeed: 0 }); // overcast + calm
    const cp = G.spawnPlayer(cold, { x: 0, y: 0 });
    cold.setField(cp, G.Exposure, "wetness", 1);
    steps(cold, 90 * SEC);
    expect(wetOf(cold, cp)).toBeGreaterThan(0.7); // still soaked after the same 90s
  });

  it("rain never dries, and standing in water never dries", () => {
    const rainy = makeWorld(); setTimeOfDay(rainy, 12, 1); // ADR-270: no rain on day zero — move to day 1 first
    Object.assign(rainy.env(Weather), { kind: G.WeatherKind.Rain, intensity: 1 });
    const rp = G.spawnPlayer(rainy, { x: 0, y: 0 });
    rainy.setField(rp, G.Exposure, "wetness", 0.5);
    steps(rainy, 30 * SEC);
    expect(wetOf(rainy, rp)).toBeGreaterThan(0.5); // wetter, not drier

    const w = makeWorld(); waterEast(w);
    const wp = G.spawnPlayer(w, { x: 2.5, y: 0.5 });
    w.setField(wp, G.Exposure, "wetness", 0.5);
    steps(w, 10 * SEC);
    expect(wetOf(w, wp)).toBeGreaterThan(0.5); // immersion wets toward soaked
  });
});

describe("ADR-811 aggro: smaller acquisition range, same teeth", () => {
  const defOf = (key: string, zombiesOff = false): G.AnimalDef =>
    (zombiesOff ? G.animalDefsZombiesOff() : G.animalDefs()).find((d) => d.key === key)!;

  it("the shipped ranges: aggressive kinds cut ~30%, leashes and defensive kinds untouched", () => {
    expect(defOf("animal_wolf").aggro).toEqual({ mode: "hostile", range: 1.75, leashRange: 7 });
    expect(defOf("animal_cougar").aggro).toEqual({ mode: "hostile", range: 2.8, leashRange: 12 });
    expect(defOf("animal_wolverine").aggro).toEqual({ mode: "hostile", range: 2.1, leashRange: 10 });
    expect(defOf("animal_bear").aggro).toEqual({ mode: "territorial", range: 3.5, leashRange: 14 });
    expect(defOf("animal_bear", true).aggro).toEqual({ mode: "hostile", range: 5.6, leashRange: 20 });
    expect(defOf("animal_snake").aggro).toEqual({ mode: "territorial", range: 1.1, leashRange: 4 });
    // Non-aggressive kinds keep their exact fight-back radii (they only engage when hurt).
    expect(defOf("animal_boar").aggro).toEqual({ mode: "defensive", range: 3, leashRange: 12 });
    expect(defOf("animal_deer").aggro.mode).toBe("passive");
  });

  const ATTACK = 3;
  const stateOf = (w: World, e: Entity): number => w.getField(e, G.Animal, "state") ?? -1;
  const rig = (hour: number): World => {
    const w = makeWorld({ worldRules: { zombies: true } });
    w.addSystem("simulation", "gameplay.animalAI", G.animalAISystem);
    setTimeOfDay(w, hour, 1);
    return w;
  };
  const holdAt = (w: World, animal: Entity, p: Entity, ax: number, px: number, chunks: number): void => {
    for (let i = 0; i < chunks; i++) {
      w.set(animal, Transform, { x: ax, y: 0 }); w.set(p, Transform, { x: px, y: 0 });
      w.setField(animal, G.Animal, "thinkAt", w.tick + 10000);
      steps(w, 20);
    }
  };
  const playerAt = (w: World, x: number): Entity => G.spawnPlayer(w, { x, y: 0 });

  it("a wolf ignores a target at the OLD night range (3.0 < 3.75) but engages inside the new one (2.5 < 2.625)", () => {
    for (const [px, attacks] of [[403, false], [402.5, true]] as const) {
      const w = rig(0); // night: effective range 1.75 x 1.5 = 2.625
      const p = playerAt(w, px);
      const wolf = G.spawnAnimal(w, "animal_wolf", 400, 0);
      holdAt(w, wolf, p, 400, px, 3);
      expect(stateOf(w, wolf) === ATTACK).toBe(attacks);
    }
  });

  it("close-range self-defence still triggers: a hurt wolf engages its attacker far outside acquisition range", () => {
    const w = rig(12); // day: acquisition range is only 0.4375
    const p = playerAt(w, 403); // 3 tiles away — far outside acquisition
    const wolf = G.spawnAnimal(w, "animal_wolf", 400, 0);
    G.applyDamage(w, wolf, 10, p, DamageCause.Combat); // hurt by the player, above the flee line at full-ish hp
    w.setField(wolf, G.Animal, "thinkAt", w.tick); // let it think (retaliation runs on the think slot)
    steps(w, 40);
    expect(stateOf(w, wolf)).toBe(ATTACK);
  });

  it("a non-aggressive kind is unchanged: a deer at point-blank range never attacks", () => {
    const w = rig(0);
    const p = playerAt(w, 401);
    const deer = G.spawnAnimal(w, "animal_deer", 400, 0);
    holdAt(w, deer, p, 400, 401, 3);
    expect(stateOf(w, deer)).not.toBe(ATTACK);
  });
});
