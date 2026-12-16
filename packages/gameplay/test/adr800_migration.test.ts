/**
 * ADR-800 (item 9): migration day. Once or twice a season a herd (deer family) or a goose
 * flock crosses the resident area on a shared heading: the days are a pure hash of
 * (world seed, season number), the group enters at the resident-area edge, never spawns
 * inside buildings / claims / water, walks its heading at the ordinary think cadence,
 * and settles or despawns cleanly at the far side. No flocking, no per-tick checks —
 * the director only reads the clock when the day turns.
 */
import { describe, it, expect } from "vitest";
import { installPermissions, SeasonId, seasonAt, setSeason, setTimeOfDay, timeOfDay, Transform, type Entity, type World } from "@engine/core";
import { TileMap } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld as baseWorld, steps } from "./helpers.js";

const makeWorld = (seed = 42): World => baseWorld({}, seed);
function grass(w: World, tile = 3, half = 60): TileMap {
  const map = new TileMap();
  w.setResource(G.TerrainRes, G.terrainFromTileMap(map));
  for (let x = -half; x <= half; x++) for (let y = -half; y <= half; y++) map.setTile(x, y, tile);
  return map;
}
const animals = (w: World): Entity[] => [...w.query([G.Animal, Transform])];

describe("ADR-800 migration rolls", () => {
  it("days are deterministic per (seed, season), always 1-2, inside the season", () => {
    for (const seed of [1, 42, 777, 123456]) for (let s = 0; s < 8; s++) {
      const days = G.migrationDaysForSeason(seed, s, 15);
      expect(days).toEqual(G.migrationDaysForSeason(seed, s, 15)); // same seed, same days
      expect(days.length).toBeGreaterThanOrEqual(1);
      expect(days.length).toBeLessThanOrEqual(2);
      for (const d of days) { expect(d).toBeGreaterThanOrEqual(1); expect(d).toBeLessThan(14); } // never the season-turn day itself
      expect(new Set(days).size).toBe(days.length);
    }
    const all = new Set<string>();
    for (let s = 0; s < 12; s++) all.add(G.migrationDaysForSeason(42, s, 15).join(","));
    expect(all.size).toBeGreaterThan(3); // the roll actually varies by season
    expect(G.migrationDaysForSeason(42, 0, 1)).toEqual([]); // seasons off / degenerate: no migrations
  });

  it("the plan is bounded (8-14) and drawn from the herd/flock pools", () => {
    const kinds = new Set<string>();
    for (let s = 0; s < 40; s++) {
      const p = G.migrationPlan(42, s);
      expect(p.count).toBeGreaterThanOrEqual(8);
      expect(p.count).toBeLessThanOrEqual(14);
      kinds.add(p.kind);
    }
    for (const k of kinds) expect(["animal_deer", "animal_red_deer", "animal_elk", "animal_stag", "animal_goose"]).toContain(k);
    expect(kinds.size).toBeGreaterThan(2); // herds and flocks both occur across seasons
  });
});

describe("ADR-800 migration launch and crossing", () => {
  it("spawns the planned group at the edge on a shared heading, never on the viewpoint", () => {
    const w = makeWorld();
    grass(w);
    setSeason(w, SeasonId.Summer, 5);
    const n = G.launchMigration(w, { x: 0, y: 0 });
    const plan = G.migrationPlan(w.seed, G.migrationSeasonNumber(w));
    expect(n).toBe(plan.count);
    const group = animals(w);
    expect(group.length).toBe(n);
    let hx = 0, hy = 0;
    const kinds = new Set(group.map((e) => G.animalDefs()[w.get(e, G.Animal)!.kind]!.key));
    expect([...kinds]).toEqual([plan.kind]); // one species, the season's planned one
    for (const e of group) {
      const t = w.get(e, Transform)!;
      const d = Math.hypot(t.x, t.y);
      expect(d).toBeGreaterThan(38); expect(d).toBeLessThan(50); // at the resident-area edge (44 +/- jitter)
      const drv = G.migrantDriveOf(w, e)!;
      expect(drv).toBeDefined();
      expect(drv.untilTick).toBeGreaterThan(w.tick);
      hx += (drv.gx - t.x); hy += (drv.gy - t.y);
    }
    // Shared heading: every drive vector points roughly the same way (jitter only).
    const hl = Math.hypot(hx, hy);
    for (const e of group) {
      const t = w.get(e, Transform)!; const drv = G.migrantDriveOf(w, e)!;
      const vx = drv.gx - t.x, vy = drv.gy - t.y, vl = Math.hypot(vx, vy);
      expect((vx * hx + vy * hy) / (vl * hl)).toBeGreaterThan(0.85);
      expect(Math.hypot(drv.gx, drv.gy)).toBeGreaterThan(38); // the exit is at the far edge too
    }
  });

  it("blocked ground refuses the group: open water spawns nothing", () => {
    const w = makeWorld();
    grass(w, 1); // all water: unwalkable, populationBlocked refuses every jittered point
    setSeason(w, SeasonId.Summer, 5);
    expect(G.launchMigration(w, { x: 0, y: 0 })).toBe(0);
    expect(animals(w).length).toBe(0);
  });

  it("a claim over the entry refuses the group", () => {
    const probe = makeWorld();
    grass(probe);
    setSeason(probe, SeasonId.Summer, 5);
    expect(G.launchMigration(probe, { x: 0, y: 0 })).toBeGreaterThan(0);
    const c = probe.get(animals(probe)[0]!, Transform)!; // the learned entry cluster (same seed + season)
    const w = makeWorld();
    grass(w);
    setSeason(w, SeasonId.Summer, 5);
    // The claim notion populationBlocked reads: the Permissions claim index (the same one
    // the ambient spawner's blocked test uses; cf. stall_claims.test.ts).
    const perms = installPermissions(w);
    perms.claims.add({ ownerGroup: 1, x0: Math.floor(c.x) - 6, y0: Math.floor(c.y) - 6, x1: Math.floor(c.x) + 6, y1: Math.floor(c.y) + 6, flags: 0 });
    expect(G.launchMigration(w, { x: 0, y: 0 })).toBe(0);
    expect(animals(w).length).toBe(0);
  });

  it("migrants walk their heading at the ordinary think cadence", () => {
    const w = makeWorld();
    w.addSystem("simulation", "gameplay.animalAI", G.animalAISystem);
    grass(w);
    setSeason(w, SeasonId.Summer, 5);
    expect(G.launchMigration(w, { x: 0, y: 0 })).toBeGreaterThan(0);
    const group = animals(w);
    const before = group.map((e) => { const t = w.get(e, Transform)!; const d = G.migrantDriveOf(w, e)!; return Math.hypot(d.gx - t.x, d.gy - t.y); });
    steps(w, 400); // 20 s of walking
    let closed = 0;
    group.forEach((e, i) => { const t = w.get(e, Transform)!; const d = G.migrantDriveOf(w, e)!; if (d && Math.hypot(d.gx - t.x, d.gy - t.y) < before[i]! - 10) closed++; });
    expect(closed).toBeGreaterThanOrEqual(Math.floor(group.length * 0.8)); // the group as a whole closes on the far edge
    for (const e of group) expect(w.isAlive(e)).toBe(true); // nobody despawns mid-crossing
  });

  it("an expired drive despawns a far migrant and settles a near one as a normal animal", () => {
    const w = makeWorld();
    w.addSystem("simulation", "gameplay.animalAI", G.animalAISystem);
    grass(w);
    const far = G.spawnAnimal(w, "animal_deer", 100, 100);
    G.setMigrantDrive(w, far, { gx: 190, gy: 100, untilTick: w.tick - 1 });
    const near = G.spawnAnimal(w, "animal_deer", 30, 0); // inside the 60-tile settle radius, outside the deer's flee range
    G.spawnPlayer(w, { x: 0, y: 0 });
    G.setMigrantDrive(w, near, { gx: 90, gy: 0, untilTick: w.tick - 1 });
    steps(w, 10);
    expect(w.isAlive(far)).toBe(false); // window closed far from every survivor: gone for good
    expect(w.isAlive(near)).toBe(true);
    expect(G.migrantDriveOf(w, near)).toBeUndefined();
    const a = w.get(near, G.Animal)!;
    expect(Math.hypot(a.homeX - 30, a.homeY - 0)).toBeLessThan(3); // settled: home is here now
  });

  it("the day-boundary director launches on a rolled day and only then, identically per seed", () => {
    const run = (): { launchInto: number; count: number; kind: string } => {
      const w = makeWorld();
      grass(w);
      setSeason(w, SeasonId.Summer, 1);
      const vps = () => [{ x: 0, y: 0 }];
      G.migrationTick(w, vps); // first call only records the day
      let prev = 0;
      for (let i = 0; i < 40; i++) {
        setTimeOfDay(w, 12, timeOfDay(w).day + 1); // the day turns
        G.migrationTick(w, vps);
        const group = animals(w);
        if (group.length > prev) {
          // A launch happened on this boundary: the day it landed on must be in the
          // rolled list for the season the world is now in (the director's own rule).
          const into = Math.floor(seasonAt(w).into);
          expect(G.migrationDaysForSeason(w.seed, G.migrationSeasonNumber(w), seasonAt(w).lengthDays)).toContain(into);
          return { launchInto: into, count: group.length, kind: G.animalDefs()[w.get(group[0]!, G.Animal)!.kind]!.key };
        }
        prev = group.length;
      }
      throw new Error("no migration launched within 40 day boundaries");
    };
    const a = run(); const b = run();
    expect(a.count).toBeGreaterThanOrEqual(8);
    expect(b).toEqual(a); // same seed: same day, same group, same species
  });
});
