import { describe, it, expect } from "vitest";
import { Transform, type Entity, type World } from "@engine/core";
import { TileMap, WATER_TILE, isWaterId } from "@engine/world";
import * as G from "../src/index.js";
import { collect, makeWorld, steps } from "./helpers.js";

/**
 * ADR-857: loot bags resting on open water sink at spawn + WATER_SINK_SECONDS (60 s), whatever
 * their kind's land lifetime — lakes and ponds no longer accumulate floating bags (death bags
 * floated the full 30 min). Census method (identical before/after): 25 bags (5 each of dropped /
 * creature / thrown / stall / death) constructed exactly as their production spawn sites build
 * them (lootBagInit + Container), resting on a still, unfrozen lake, counted over 30 simulated
 * minutes, with the same 25 on land as the control.
 *   BEFORE: on water 25 @65 s, 20 @125 s, 15 @185 s, 10 @305 s, 5 @1205 s, 0 @1805 s (== land).
 *   AFTER:  on water 25 @30 s (afloat inside the sink window), 0 @65 s and ever after;
 *           land profile unchanged at every mark.
 */
const WOOD = G.defaultDefs().itemId("wood");
const T = (s: number): number => Math.ceil(s * 20);
type Kind = "dropped" | "creature" | "thrown" | "stall" | "death";
const SRC: Record<Kind, G.LootSourceId> = { dropped: G.LootSource.Dropped, creature: G.LootSource.Animal, thrown: G.LootSource.Dropped, stall: G.LootSource.Dropped, death: G.LootSource.Death };
const KINDS: Kind[] = ["dropped", "creature", "thrown", "stall", "death"];

function lakeWorld(): { w: World; terrain: G.Terrain } {
  const w = makeWorld();
  const map = new TileMap();
  for (let y = 48; y <= 192; y++) for (let x = 48; x <= 192; x++) {
    map.setTile(x, y, 3);
    map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, 0);
  }
  for (let y = 100; y <= 124; y++) for (let x = 100; x <= 124; x++) map.setTile(x, y, WATER_TILE);
  const terrain = G.terrainFromTileMap(map);
  w.setResource(G.TerrainRes, terrain);
  return { w, terrain };
}
function mkBag(w: World, kind: Kind, x: number, y: number): Entity {
  const b = w.create();
  w.add(b, Transform, { x: x + 0.5, y: y + 0.5, z: 0 }).add(b, G.Container, { slotCount: 4 })
    .add(b, G.LootBag, G.lootBagInit(w, 0, kind, SRC[kind]));
  G.addItem(w, b, WOOD, 2);
  return b;
}
const onWater = (w: World, terrain: G.Terrain, bags: Entity[]): number =>
  bags.filter((b) => { if (!w.isAlive(b)) return false; const t = w.get(b, Transform)!; return isWaterId(terrain.tileAt(Math.floor(t.x), Math.floor(t.y))); }).length;
const alive = (w: World, bags: Entity[]): number => bags.filter((b) => w.isAlive(b)).length;

describe("ADR-857 loot bags on water", () => {
  it("census after the fix: water bags all sink by 60 s; the land profile is unchanged", () => {
    const { w, terrain } = lakeWorld();
    expect(G.riverCurrentAt(w, 112.5, 112.5)).toBeUndefined(); // the census lake is still water
    expect(G.isFrozenWaterAt(w, 112, 112)).toBe(false);
    const water: Entity[] = [], land: Entity[] = [];
    KINDS.forEach((k, ki) => {
      for (let i = 0; i < 5; i++) {
        water.push(mkBag(w, k, 102 + (i % 5) * 4, 102 + ki * 4));
        land.push(mkBag(w, k, 52 + (i % 5) * 4, 52 + ki * 4));
      }
    });
    steps(w, T(30));
    expect(onWater(w, terrain, water)).toBe(25); // afloat inside the sink window
    for (const b of water) { // every water bag's timer was clamped to spawn + WATER_SINK_SECONDS
      const lb = w.get(b, G.LootBag)!;
      expect(lb.despawnAtTick - lb.spawnTick).toBe(T(G.WATER_SINK_SECONDS));
    }
    for (const b of land) { // no land bag was clamped
      const lb = w.get(b, G.LootBag)!;
      expect(lb.despawnAtTick - lb.spawnTick).toBeGreaterThan(T(G.WATER_SINK_SECONDS));
    }
    steps(w, T(35)); // t = 65 s
    expect(onWater(w, terrain, water)).toBe(0);
    expect(alive(w, water)).toBe(0);
    const marks: [number, number][] = [[125, 20], [185, 15], [305, 10], [1205, 5], [1805, 0]];
    let prev = 65;
    for (const [sec, want] of marks) { steps(w, T(sec - prev)); prev = sec; expect(alive(w, land), `land @${sec}s`).toBe(want); expect(onWater(w, terrain, water)).toBe(0); }
  });

  it("real paths: a stack dropped in the lake and a death in the lake both sink at 60 s", () => {
    const { w } = lakeWorld();
    const swimmer = G.spawnPlayer(w, { x: 110.5, y: 110.5, clientId: 1 });
    G.addItem(w, swimmer, WOOD, 5);
    const dropped = G.dropItem(w, swimmer, WOOD, 5)!;
    const deaths = collect(w, G.DeathBagDropped);
    G.addItem(w, swimmer, WOOD, 3);
    G.applyDamage(w, swimmer, 1e6, swimmer); steps(w, 2);
    const death = deaths[0]!.bag;
    steps(w, 20); // a despawn pass applies the clamp
    for (const b of [dropped, death]) {
      const lb = w.get(b, G.LootBag)!;
      expect(lb.despawnAtTick - lb.spawnTick).toBe(T(G.WATER_SINK_SECONDS));
    }
    steps(w, T(G.WATER_SINK_SECONDS) + 40);
    expect(w.isAlive(dropped)).toBe(false);
    expect(w.isAlive(death)).toBe(false);
  });

  it("drift out of a river into still water: the bag comes to rest on water, then sinks", () => {
    const w = makeWorld();
    // Walk the seed's river current field downstream (0.5-tile steps, tracking the channel)
    // from candidate layout river points; keep the longest walk. Its end is where the current
    // gives out — the still water a drifting bag (ADR-718: 0.24 tiles/s) finally rests in.
    const walk = (sx: number, sy: number): { x: number; y: number }[] => {
      const pts: { x: number; y: number }[] = [];
      let p = { x: sx, y: sy };
      for (let i = 0; i < 600; i++) { const c = G.riverCurrentAt(w, p.x, p.y); if (!c) break; pts.push(p); p = { x: p.x + c.x * 0.5, y: p.y + c.y * 0.5 }; }
      return pts;
    };
    let path: { x: number; y: number }[] = [];
    for (let y = -240; y <= 240 && path.length < 30; y += 4) for (let x = -240; x <= 240; x += 4) {
      if (!G.riverCurrentAt(w, x + 0.5, y + 0.5)) continue;
      const pts = walk(x + 0.5, y + 0.5);
      if (pts.length > path.length) path = pts;
    }
    expect(path.length, "seed 42 layout should give a walkable river stretch").toBeGreaterThanOrEqual(30);
    const start = path[path.length - 13]!; // ~6 tiles upstream of the end: ~25 s of drift
    const rest = path[path.length - 1]!;
    // Paint water along the whole walked path (generous banks) over land, so the bag can only
    // beach where the current itself gives out — in the still "lake" at the path's end.
    const map = new TileMap();
    const minX = Math.floor(Math.min(...path.map((q) => q.x))) - 8, maxX = Math.ceil(Math.max(...path.map((q) => q.x))) + 8;
    const minY = Math.floor(Math.min(...path.map((q) => q.y))) - 8, maxY = Math.ceil(Math.max(...path.map((q) => q.y))) + 8;
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      map.setTile(x, y, 3);
      map.ensureChunk(Math.floor(x / 32), Math.floor(y / 32)).setHeight(((x % 32) + 32) % 32, ((y % 32) + 32) % 32, 0);
    }
    for (const q of path) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) map.setTile(Math.floor(q.x) + dx, Math.floor(q.y) + dy, WATER_TILE);
    for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) map.setTile(Math.floor(rest.x) + dx, Math.floor(rest.y) + dy, WATER_TILE);
    const terrain = G.terrainFromTileMap(map);
    w.setResource(G.TerrainRes, terrain);
    const bag = mkBag(w, "death", Math.floor(start.x), Math.floor(start.y));
    const shore = mkBag(w, "death", minX + 2, minY + 2); // land control, same spawn tick
    steps(w, T(45));
    expect(w.isAlive(bag)).toBe(true); // still inside its sink window
    const t = w.get(bag, Transform)!;
    expect(isWaterId(terrain.tileAt(Math.floor(t.x), Math.floor(t.y)))).toBe(true); // it is on water…
    expect(G.riverCurrentAt(w, t.x, t.y)).toBeUndefined(); // …and the water is still: it came to rest here
    steps(w, T(G.WATER_SINK_SECONDS) + 40 - T(45));
    expect(w.isAlive(bag)).toBe(false); // sunk on the water schedule, not the 30-minute death one
    expect(w.isAlive(shore)).toBe(true); // the land death bag is untouched
  });
});
