/**
 * ADR-707: large water storage for tiers 3–5 (copper / steel / reservoir tanks), and the
 * rain-fill guarantee — EVERY waterStore piece in the game fills from rain under open sky,
 * at the rate placeables.json gives it, up to its capacity.
 */
import { describe, expect, it } from "vitest";
import { Weather, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
function put(w: World, key: string, x: number, y: number): Entity {
  const def = d.pieces.get(d.pieceId(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 3 });
}
const setRain = (w: World): void => { Object.assign(w.env(Weather), { kind: G.WeatherKind.Rain, intensity: 1, endsAtTick: 0xffffffff }); };

const TANKS = [
  { key: "copper_tank", tier: 3, capacity: 240, secondsPerSip: 5 },
  { key: "steel_tank", tier: 4, capacity: 480, secondsPerSip: 4 },
  { key: "reservoir_tank", tier: 5, capacity: 960, secondsPerSip: 3 },
] as const;

describe("ADR-707 water tanks", () => {
  it("the three tanks exist at tiers 3/4/5 with the pinned capacities and costs", () => {
    for (const t of TANKS) {
      const def = d.pieces.get(d.pieceId(t.key)); expect(def, t.key).toBeDefined();
      expect(def!.fixedTier, t.key).toBe(t.tier);
      expect(def!.cost.length, t.key).toBeGreaterThan(0);
      const cap = (def!.features as { waterStore?: { capacity: number } }).waterStore?.capacity;
      expect(cap, t.key).toBe(t.capacity);
    }
  });

  it("every waterStore piece in the game fills from rain under open sky, at its tuned rate, capped at capacity", () => {
    const stores = [...d.pieces.values()].filter((p) => (p.features as { waterStore?: unknown }).waterStore);
    expect(stores.length).toBeGreaterThanOrEqual(5); // rain_barrel, cistern + the three ADR-707 tanks
    for (const def of stores) {
      const rate = G.PLACEABLES.water[def.key]?.rainSecondsPerSip ?? 20;
      const cap = (def.features as { waterStore: { capacity: number } }).waterStore.capacity;
      const w = makeWorld(); steps(w, 1); setRain(w);
      const e = put(w, def.key, 30.5, 30.5);
      expect(G.wellLevel(w, e), def.key).toBe(0);
      for (let i = 0; i < rate * 3; i++) G.rainCatchSystem(w);
      expect(G.wellLevel(w, e), def.key).toBe(3); // 3 sips after 3 × rate seconds
      for (let i = 0; i < rate * cap * 2; i++) G.rainCatchSystem(w);
      expect(G.wellLevel(w, e), def.key).toBe(cap); // never overfills
    }
  });

  it("a tank under a roof collects nothing (open-sky rule applies to the new tanks too)", () => {
    const w = makeWorld(); steps(w, 1); setRain(w);
    const e = put(w, "steel_tank", 30.5, 30.5);
    // roof the tank in: floor above at level 1 over its tiles
    const roof = d.pieces.get(d.pieceId("floor"))!;
    const roofTiles: ReadonlyArray<readonly [number, number]> = [[29.5, 29.5], [30.5, 29.5], [29.5, 30.5], [30.5, 30.5]];
    for (const [fx, fy] of roofTiles) {
      const sn = G.snapPlacement(w, { piece: roof.id, x: fx, y: fy, level: 1, rot: 0, tier: roof.fixedTier, variant: 0 });
      if (typeof sn !== "number") G.placePiece(w, 0, sn, { pay: false, tribe: 3 });
    }
    for (let i = 0; i < 200; i++) G.rainCatchSystem(w);
    expect(G.wellLevel(w, e)).toBe(0);
  });
});
