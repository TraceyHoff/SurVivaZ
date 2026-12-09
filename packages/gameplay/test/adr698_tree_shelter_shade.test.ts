/**
 * ADR-698: trees block wind and light for the power grid — standing trees near a wind turbine bleed off
 * its wind (shelter), and canopy near a solar panel shades it. Both effects are per-solve counts of
 * standing ResourceNode trees (chopping the trees restores full output); a stump does not count.
 */
import { describe, expect, it } from "vitest";
import { setSeason, setTimeOfDay, Weather, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld as baseWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const pid = (k: string) => d.pieceId(k);
function put(w: World, key: string, x: number, y: number): Entity {
  const def = d.pieces.get(pid(key))!;
  const sn = G.snapPlacement(w, { piece: def.id, x, y, level: 0, rot: 0, tier: def.fixedTier, variant: 0 });
  if (typeof sn === "number") throw new Error(`${key} snap ${sn}`);
  return G.placePiece(w, 0, sn, { pay: false, tribe: 7 });
}
const info = (w: World, e: Entity) => w.get(e, G.PowerInfo)!;
const solve = (w: World): void => steps(w, G.POWER.everyTicks);
const weather = (w: World, kind: number, windSpeed = 2): void => { Object.assign(w.env(Weather), { kind, intensity: 1, endsAtTick: 0xffffffff, windSpeed, windDir: 0 }); };
const treeRing = (w: World, cx: number, cy: number, n: number, kind = "tree"): Entity[] => {
  const out: Entity[] = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; out.push(G.spawnResourceNode(w, kind, cx + Math.cos(a) * 3, cy + Math.sin(a) * 3)); }
  return out;
};

describe("ADR-698 trees shelter wind turbines", () => {
  it("a ring of trees cuts turbine output; felling them restores it", () => {
    const open = baseWorld(); steps(open, 1); weather(open, G.WeatherKind.Windy, 8);
    const t0 = put(open, "wind_turbine", 10.5, 10.5); solve(open);
    const openOut = info(open, t0).out * 10; expect(openOut).toBeGreaterThan(0);

    const w = baseWorld(); steps(w, 1); weather(w, G.WeatherKind.Windy, 8);
    const t = put(w, "wind_turbine", 10.5, 10.5);
    const trees = treeRing(w, 10.5, 10.5, 12);
    solve(w);
    const sheltered = info(w, t).out * 10;
    expect(sheltered).toBeLessThan(openOut * 0.6);
    for (const e of trees) w.remove(e, G.ResourceNode); // felled: no longer standing trees
    solve(w);
    expect(info(w, t).out * 10).toBe(openOut);
  });
  it("heavy shelter in a working wind reads 'Sheltered by trees'; distant trees do nothing", () => {
    const w = baseWorld(); steps(w, 1); weather(w, G.WeatherKind.Windy, 3);
    const t = put(w, "wind_turbine", 10.5, 10.5);
    treeRing(w, 40.5, 40.5, 12); // far away: no effect
    solve(w); const far = info(w, t).out * 10; expect(far).toBeGreaterThan(0);
    treeRing(w, 10.5, 10.5, 12);
    solve(w);
    expect(info(w, t).out * 10).toBe(0);
    expect(G.powerReadout(w, t)!.lines).toContain("Sheltered by trees");
  });
});

describe("ADR-698 trees shade solar panels", () => {
  const panelOut = (plant: (w: World) => void): { out: number; lines: string[] } => {
    const w = baseWorld(); steps(w, 1); setSeason(w, 0, 1); setTimeOfDay(w, 12, 1); weather(w, G.WeatherKind.Clear, 0);
    const sp = put(w, "solar_panel", 10.5, 10.5); plant(w); solve(w);
    return { out: info(w, sp).out * 10, lines: G.powerReadout(w, sp)!.lines };
  };
  it("canopy over a panel cuts its noon output and the readout says why", () => {
    const open = panelOut(() => {});
    const shaded = panelOut((w) => { treeRing(w, 10.5, 10.5, 8, "oak_tree"); });
    expect(open.out).toBeGreaterThan(300);
    expect(shaded.out).toBeLessThan(open.out * 0.5);
    expect(shaded.lines).toContain("Shaded by trees");
    expect(open.lines).toContain("Sunny");
  });
  it("a stump does not shade", () => {
    const open = panelOut(() => {});
    const stump = panelOut((w) => { treeRing(w, 10.5, 10.5, 8, "tree_stump"); });
    expect(stump.out).toBe(open.out);
  });
});
