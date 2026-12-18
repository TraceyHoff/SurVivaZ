/**
 * ADR-814: AI-human scale-up. Pins the tripled ambient human caps (spawns.json -> toSpawnEntries), the
 * distance-scaled think intervals (thinkIntervalFor + the survivorController wiring), the creature-nav
 * pathfinding budget (a burst of simultaneous re-plans is spread across ticks under
 * NAV.pathBudgetPerTick, queued walkers still arrive), and a spawner soak at the new caps (the
 * population reaches and holds near them, never above).
 */
import { describe, expect, it } from "vitest";
import { Transform, World, type Entity } from "@engine/core";
import { PopulationSpawner, type PopulationHost } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";
import { pos, room, world215 } from "./nav215_fixture.js";

const HUMAN_CAPS: Record<string, number> = { bot_gatherer: 18, bot_builder: 12, bot_trader: 6, bot_raider: 24, bot_loner: 9 };

describe("ADR-814 caps", () => {
  it("the humans table carries ~3x caps (23 -> 69) in the same proportions", () => {
    const d = G.populationData().spawns;
    let total = 0;
    for (const e of d.tables.humans) { expect(e.globalCap).toBe(HUMAN_CAPS[e.kind]); total += e.globalCap; }
    expect(total).toBe(69);
    expect(G.validateSpawnData(d)).toEqual([]);
    // The engine rows the spawner actually consumes (sp mode carries the humans; mp rows scale by the
    // same entries when AI humans are on, since the host selects the sp table then).
    const rows = G.toSpawnEntries("sp").filter((e) => e.category === "human_bot");
    expect(Object.fromEntries(rows.map((e) => [e.kind, e.globalCap]))).toEqual(HUMAN_CAPS);
    // Local clumping is unchanged: per-chunk caps and group sizes keep their pre-ADR-814 values (the
    // global cap is what scales; bots are placed at distributed spawn points and persist).
    const before: Record<string, { perChunkCap: number; group: [number, number] }> = {
      bot_gatherer: { perChunkCap: 1, group: [1, 2] }, bot_builder: { perChunkCap: 1, group: [1, 3] },
      bot_trader: { perChunkCap: 1, group: [1, 1] }, bot_raider: { perChunkCap: 4, group: [2, 4] },
      bot_loner: { perChunkCap: 1, group: [1, 1] },
    };
    for (const e of d.tables.humans) { expect(e.perChunkCap).toBe(before[e.kind]!.perChunkCap); expect(e.group).toEqual(before[e.kind]!.group); }
  });

  it("the spawner fills to the new caps and holds there (soak)", () => {
    const w = new World({ seed: 814 });
    const entries = G.toSpawnEntries("sp").filter((e) => e.category === "human_bot");
    const grass = G.populationData().spawns.biomes["grass"]!;
    const positions = new Map<number, { x: number; y: number }>();
    let n = 0;
    const host: PopulationHost = {
      chunks: () => Array.from({ length: 64 }, (_, i) => `${(i % 8) - 4},${Math.floor(i / 8) - 4}`),
      viewpoints: () => [{ x: 0, y: 0 }], phase: () => "day",
      tileAt: () => grass, blocked: () => false,
      // Mirror of the production host: bots are placed at distributed points (spread over many chunks
      // here) and are persistent (never distance-despawned).
      spawn: () => { const id = ++n; positions.set(id, { x: ((id * 37) % 280) - 140 + 0.5, y: ((id * 91) % 280) - 140 + 0.5 }); return id as Entity; },
      despawn: () => {}, position: (e) => positions.get(e as number), persistent: () => true,
    };
    const sp = new PopulationSpawner(w, entries, host);
    let peak = 0;
    for (let i = 0; i < 600; i++) { sp.step(); w.step(1 / 20); const c = [...positions.keys()].length; peak = Math.max(peak, sp.count("bot_gatherer")); expect(sp.count("bot_gatherer")).toBeLessThanOrEqual(18); void c; }
    const counts = Object.fromEntries(entries.map((e) => [e.kind, sp.count(e.kind)]));
    expect(counts["bot_gatherer"]).toBe(18); // the headline kind reaches its new cap exactly
    for (const [kind, cap] of Object.entries(HUMAN_CAPS)) { expect(counts[kind]!, kind).toBeGreaterThanOrEqual(Math.floor(cap * 0.75)); expect(counts[kind]!, kind).toBeLessThanOrEqual(cap); }
    const total = Object.values(counts).reduce((s, v) => s + v, 0);
    expect(total).toBeGreaterThanOrEqual(55); // ~69 at full fill; group rolls + chunk spread leave a little slack
    // Holds: 100 more steps change nothing (no overshoot, no error growth).
    const before = { ...counts };
    for (let i = 0; i < 100; i++) { sp.step(); w.step(1 / 20); }
    expect(Object.fromEntries(entries.map((e) => [e.kind, sp.count(e.kind)]))).toEqual(before);
    expect(peak).toBe(18);
  }, 120_000);
});

describe("ADR-814 distance-scaled thinking", () => {
  it("thinkIntervalFor: bands by distance, engaged and unstamped at full rate", () => {
    const a = G.makeAgent(G.makeAgentIdentity(4, 0, "bot_gatherer"), 1);
    expect(G.thinkIntervalFor(a, 10)).toBe(10); // unstamped: full rate (headless hosts, tests)
    a.bb.set("thinkDist", G.THINK_BANDS.nearTiles); expect(G.thinkIntervalFor(a, 10)).toBe(10);
    a.bb.set("thinkDist", G.THINK_BANDS.nearTiles + 1); expect(G.thinkIntervalFor(a, 10)).toBe(20);
    a.bb.set("thinkDist", G.THINK_BANDS.midTiles); expect(G.thinkIntervalFor(a, 10)).toBe(20);
    a.bb.set("thinkDist", G.THINK_BANDS.midTiles + 1); expect(G.thinkIntervalFor(a, 10)).toBe(40);
    a.bb.set("thinkEngaged", 1); expect(G.thinkIntervalFor(a, 10)).toBe(10); // engaged overrides distance
  });

  it("survivorController wires the bands in (and respects a custom thinkEvery)", () => {
    const ctl = G.survivorController({ seed: 1, commands: false });
    const a = G.makeAgent(G.makeAgentIdentity(4, 1, "bot_builder"), 1);
    expect(ctl.o.thinkEveryFor?.(a)).toBe(10);
    a.bb.set("thinkDist", 500); expect(ctl.o.thinkEveryFor?.(a)).toBe(40);
    const ctl2 = G.survivorController({ seed: 1, commands: false, thinkEvery: 6 });
    expect(ctl2.o.thinkEveryFor?.(a)).toBe(24);
  });
});

describe("ADR-814 pathfinding budget", () => {
  it("a burst of simultaneous re-plans is spread across ticks, and every queued walker still arrives", () => {
    const { w, put } = world215(); room(w, put, 0, 0, 4); // walled room, doorway north
    const kind = G.animalDefs().find((a) => a.aggro.mode === "passive" && !a.attack && !a.key.includes("dog_") && !a.key.includes("cat_"))!.key;
    const bots: Entity[] = [];
    for (let i = 0; i < 10; i++) bots.push(G.spawnAnimal(w, kind, 0.6 + i * 0.35, 6.5)); // south of the room
    const goal = { x: 2.5, y: 2.5 }; // inside the room: every walker must route through the doorway
    let prev = G.navRoutesComputed(w); let maxPerTick = 0;
    // Phase 1: ask every walker for its waypoint each tick (what goTo does) and watch the budget.
    for (let t = 0; t < 12; t++) {
      for (const e of bots) { const p = pos(w, e); G.walkerWaypoint(w, e, p.x, p.y, goal.x, goal.y); }
      const now = G.navRoutesComputed(w); maxPerTick = Math.max(maxPerTick, now - prev); prev = now;
      steps(w, 1);
    }
    expect(maxPerTick).toBeLessThanOrEqual(G.NAV.pathBudgetPerTick);
    expect(maxPerTick).toBe(G.NAV.pathBudgetPerTick); // the burst really did saturate the budget
    expect(G.navRoutesComputed(w)).toBeGreaterThanOrEqual(10); // every walker's route was computed
    expect(G.navQueuedCount(w)).toBe(0); // and the queue drained
    // Phase 2: drive them in; the cached routes carry them through the doorway to the goal.
    const never = (): boolean => false;
    for (let t = 0; t < 900; t++) {
      let done = true;
      for (const e of bots) { const p = pos(w, e); if (Math.hypot(p.x - goal.x, p.y - goal.y) > 0.6) { done = false; G.creatureStep(w, e, goal.x, goal.y, 0.15, 0, never, 1 / 20); } }
      steps(w, 1);
      if (done) break;
    }
    for (const e of bots) { const p = pos(w, e); expect(Math.hypot(p.x - goal.x, p.y - goal.y)).toBeLessThanOrEqual(0.6); }
  }, 120_000);
});
