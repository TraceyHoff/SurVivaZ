/**
 * ADR-798: weather + fire catch-up for unloaded chunks. Nothing ticks unloaded chunks:
 * the weather director records every spell in the world spell log, and when a chunk loads
 * its surface integrates the spells it missed (same surfaceRates as the resident pass);
 * a chunk that unloaded mid-burn is snapshotted and its fires are replayed on load under
 * the spell log's historical weather, scoped to the chunk. Resident behaviour is unchanged.
 */
import { describe, it, expect } from "vitest";
import { setTimeOfDay, Weather, type World } from "@engine/core";
import { Chunk, ChunkManager, chunkKeyOf } from "@engine/world";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const K00 = chunkKeyOf(0, 0);
const lit = (w: World, e: number): boolean => (w.getField(e, G.Burning, "lit") ?? 0) === 1;
const surface = (w: World, key = K00) => { const e = G.ensureChunkSurface(w, key); return w.get(e, G.ChunkSurface)!; };
/** Record a spell directly in the log (the director's applySpell path is covered separately). */
function record(w: World, kind: G.WeatherKind, intensity: number, windSpeed: number, startTick: number): void {
  G.weatherSpells(w).record(kind, intensity, windSpeed, 0, startTick, G.spellKeepTicks(w));
}

describe("ADR-798 spell log", () => {
  it("applySpell records the director's spells: the log's open entry is the live weather", () => {
    const w = makeWorld({ liveWeather: true });
    steps(w, 2);
    const log = G.weatherSpells(w);
    expect(log.entries.length).toBeGreaterThanOrEqual(1);
    const cur = log.spellAt(w.tick);
    expect(cur?.kind).toBe(w.env(Weather).kind);
    expect(cur?.endTick).toBe(0); // still running
  });

  it("spellAt resolves closed and open spells by tick, and undefined before the log starts", () => {
    const w = makeWorld();
    record(w, G.WeatherKind.Rain, 0.5, 3, 100);
    record(w, G.WeatherKind.Clear, 0, 1, 300);
    const log = G.weatherSpells(w);
    expect(log.spellAt(50)).toBeUndefined();
    expect(log.spellAt(100)?.kind).toBe(G.WeatherKind.Rain);
    expect(log.spellAt(299)?.kind).toBe(G.WeatherKind.Rain);
    expect(log.spellAt(300)?.kind).toBe(G.WeatherKind.Clear);
    expect(log.spellAt(99999)?.kind).toBe(G.WeatherKind.Clear); // the open spell covers later ticks
    expect(log.entries[0]?.endTick).toBe(300); // recording the next spell closed the previous one
  });

  it("pruning drops spells that ended more than the keep window (3 game days) ago", () => {
    const w = makeWorld({ dayLengthTicks: 100 }); // keep window = 300 ticks
    for (let t = 0; t <= 1000; t += 100) record(w, G.WeatherKind.Rain, 1, 0, t);
    const log = G.weatherSpells(w);
    expect(log.entries.length).toBeLessThanOrEqual(5);
    expect(log.entries[0]!.startTick).toBeGreaterThanOrEqual(600);
    expect(log.spellAt(1000)?.kind).toBe(G.WeatherKind.Rain); // the open spell survives pruning
  });
});

describe("ADR-798 weather catch-up on chunk load", () => {
  it("a chunk unloaded through a long rain loads wet", () => {
    const w = makeWorld();
    record(w, G.WeatherKind.Rain, 1, 0, 0); // rain at full intensity from tick 0
    steps(w, 1000); // 50 s of rain at 0.01 wet/s -> 0.5
    G.applyWeatherCatchUp(w, K00);
    const wet = surface(w).wetness;
    expect(wet).toBeGreaterThanOrEqual(120);
    expect(wet).toBeLessThanOrEqual(136);
  });

  it("rain followed by a long dry spell loads baked dry (the drought undoes the rain)", () => {
    const w = makeWorld();
    record(w, G.WeatherKind.Rain, 1, 0, 0);
    record(w, G.WeatherKind.Clear, 0, 10, 1000); // windy clear from tick 1000
    steps(w, 11000); // +500 s of drying at >= 0.012/s
    G.applyWeatherCatchUp(w, K00);
    expect(surface(w).wetness).toBeLessThanOrEqual(2);
  });

  it("snow accumulates while the chunk is away (winter, no melt below freezing)", () => {
    const w = makeWorld();
    setTimeOfDay(w, 12, 38); // mid-winter: seasonal base temp never reaches freezing
    record(w, G.WeatherKind.Snow, 1, 0, 0);
    steps(w, 10000); // 500 s at 0.02 units/s -> 10 units
    G.applyWeatherCatchUp(w, K00);
    expect(surface(w).snow).toBeGreaterThanOrEqual(9);
  });

  it("snow that fell while away melts across a following warm spell", () => {
    // ADR-849 re-pin: the original scenario recorded a snow spell in spring and expected net
    // accumulation (snow rate 0.02/s netting against melt 0.01/s at a base temperature above
    // freezing). ADR-849's local temperature gate removes exactly that: above freezing, falling
    // snow adds no depth — in catch-up as in the resident pass. The melt half is now exercised
    // on a pre-seeded surface (an existing surface integrates in place), and the accumulation
    // gate is asserted directly.
    const melted = makeWorld();
    setTimeOfDay(melted, 12, 50); // spring: base temp always above freezing, so melt runs
    const seeded = G.ensureChunkSurface(melted, K00);
    melted.set(seeded, G.ChunkSurface, { cx: 0, cy: 0, wetness: 0, snow: 10 });
    record(melted, G.WeatherKind.Clear, 0, 0, 0);
    steps(melted, 40000); // ~1400 s of melt at 0.01 units/s > the seeded 10 units
    G.applyWeatherCatchUp(melted, K00);
    expect(surface(melted).snow).toBe(0);

    const kept = makeWorld();
    setTimeOfDay(kept, 12, 38); // winter: base temp never reaches freezing, so no melt
    const keptSeed = G.ensureChunkSurface(kept, K00);
    kept.set(keptSeed, G.ChunkSurface, { cx: 0, cy: 0, wetness: 0, snow: 10 });
    record(kept, G.WeatherKind.Clear, 0, 0, 0);
    steps(kept, 20000);
    G.applyWeatherCatchUp(kept, K00);
    expect(surface(kept).snow).toBe(10); // frozen air holds its snow (ADR-849 local gate)

    const warmSpell = makeWorld();
    setTimeOfDay(warmSpell, 12, 50); // spring again
    record(warmSpell, G.WeatherKind.Snow, 1, 0, 0);
    steps(warmSpell, 20000);
    G.applyWeatherCatchUp(warmSpell, K00);
    expect(surface(warmSpell).snow).toBe(0); // ADR-849: no accumulation above freezing
  });

  it("catch-up integrates a just-loaded surface once, from its current state — never twice", () => {
    const w = makeWorld();
    record(w, G.WeatherKind.Rain, 1, 0, 0);
    steps(w, 1000); // no surface exists yet: the chunk is "away" for the whole rain
    // The load path creates the surface (attachWorldStreaming does it just before the hooks);
    // seed it with prior state to prove integration starts from the surface's own values.
    const s = G.ensureChunkSurface(w, K00);
    w.set(s, G.ChunkSurface, { cx: 0, cy: 0, wetness: 100, snow: 0 });
    G.applyWeatherCatchUp(w, K00);
    const once = w.get(s, G.ChunkSurface)!.wetness;
    expect(once).toBeGreaterThanOrEqual(220); // 100/255 + 0.5 of rain, not 0 + 0.5 (= 128)
    G.applyWeatherCatchUp(w, K00); // a resident chunk's surface is never re-integrated
    expect(w.get(s, G.ChunkSurface)!.wetness).toBe(once);
  });

  it("with no spell history a loading chunk stays dry and snowless", () => {
    const w = makeWorld();
    steps(w, 500);
    G.applyWeatherCatchUp(w, K00);
    expect(surface(w).wetness).toBe(0);
    expect(surface(w).snow).toBe(0);
  });
});

describe("ADR-798 fire catch-up on chunk load", () => {
  /** Snapshot a burning tree in chunk (0,0), despawn it (the unload), respawn it (the load). */
  function unloadTree(w: World, x = 5.5, y = 5.5): { before: number; after: number } {
    const before = G.spawnResourceNode(w, "tree", x, y);
    expect(G.ignite(w, before)).toBe(true);
    G.snapshotChunkBurns(w, K00);
    w.destroy(before); // streaming despawn: the node is gone while the chunk is away
    const after = G.spawnResourceNode(w, "tree", x, y); // worldgen respawn on load
    return { before, after };
  }

  it("a fire that burns out while the chunk is away leaves only the aftermath (stump, no fire)", () => {
    const w = makeWorld();
    const { after } = unloadTree(w);
    expect(G.chunkBurns(w).chunks.length).toBe(1);
    w.tick += 20 * 30; // 30 checks away: vegetation decays 16/check from 128 — long gone
    G.applyChunkBurnCatchUp(w, K00);
    expect(w.isAlive(after)).toBe(false); // consumed by the fire (depleted)
    expect([...w.query([G.NodeRegrow])].length).toBe(1); // the stump / regrow record
    expect([...w.query([G.Burning])].length).toBe(0);
    expect(G.chunkBurns(w).chunks.length).toBe(0); // snapshot consumed
  });

  it("a fire with fuel left resumes burning at its decayed intensity", () => {
    const w = makeWorld();
    const { after } = unloadTree(w);
    w.tick += 20 * 3; // 3 checks away: 128 - 3*16 = 80
    G.applyChunkBurnCatchUp(w, K00);
    expect(w.isAlive(after)).toBe(true);
    expect(lit(w, after)).toBe(true);
    expect(w.getField(after, G.Burning, "intensity")).toBe(80);
  });

  it("a burning wooden piece takes its away-time fire damage and is destroyed", () => {
    const w = makeWorld();
    const sn = G.snapPlacement(w, { piece: d.pieceId("barricade_spiked")!, x: 10, y: 10, level: 0, rot: 0, tier: 0, variant: 0 });
    if (typeof sn !== "object") throw new Error(`snap barricade ${sn}`);
    const wall = G.placePiece(w, 0, sn, { pay: false });
    expect(G.ignite(w, wall)).toBe(true);
    G.snapshotChunkBurns(w, K00);
    w.tick += 20 * 400; // 400 checks at ~6 dps once intensity caps: far beyond the piece's 500 hp
    G.applyChunkBurnCatchUp(w, K00);
    expect(lit(w, wall)).toBe(false);
    expect(!w.isAlive(wall) || w.has(wall, G.Dead)).toBe(true);
  });

  it("spread stays inside the chunk: the identical tree one tile into the next chunk never catches", () => {
    const w = makeWorld();
    const seedTree = G.spawnResourceNode(w, "tree", 31.5, 5.5); // last tile of chunk (0,0)
    const neighbour = G.spawnResourceNode(w, "tree", 32.5, 5.5); // first tile of chunk (1,0), 1 tile away
    expect(G.ignite(w, seedTree)).toBe(true);
    G.snapshotChunkBurns(w, K00); // only chunk (0,0) unloads
    w.destroy(seedTree);
    const seed2 = G.spawnResourceNode(w, "tree", 31.5, 5.5);
    w.tick += 20 * 30;
    G.applyChunkBurnCatchUp(w, K00);
    expect(w.isAlive(seed2)).toBe(false); // the seed burned out in-chunk
    expect(w.isAlive(neighbour)).toBe(true);
    expect(lit(w, neighbour)).toBe(false); // never ignited across the border
  });

  it("the vegetation cap holds during catch-up: at the cap, no spread ignitions happen", () => {
    const w = makeWorld();
    const seeds: number[] = [], unlitTrees: number[] = [];
    for (let i = 0; i < 128; i++) seeds.push(G.spawnResourceNode(w, "tree", 1 + (i % 16) * 2, 1 + Math.floor(i / 16) * 2));
    for (let i = 0; i < 10; i++) unlitTrees.push(G.spawnResourceNode(w, "tree", 2 + i * 2, 16));
    for (const t of seeds) expect(G.ignite(w, t)).toBe(true); // exactly FIRE.vegetation.maxBurning
    G.snapshotChunkBurns(w, K00);
    for (const t of [...seeds, ...unlitTrees]) w.destroy(t);
    const seeds2 = seeds.map((_t, i) => G.spawnResourceNode(w, "tree", 1 + (i % 16) * 2, 1 + Math.floor(i / 16) * 2));
    const unlit2 = unlitTrees.map((_t, i) => G.spawnResourceNode(w, "tree", 2 + i * 2, 16));
    w.tick += 20; // exactly one check away
    G.applyChunkBurnCatchUp(w, K00);
    for (const t of unlit2) { expect(w.isAlive(t)).toBe(true); expect(lit(w, t)).toBe(false); } // cap blocked every spread
    for (const t of seeds2) expect(w.getField(t, G.Burning, "intensity")).toBe(112); // 128 - 16: one decay step, still burning
  });

  it("rain in the spell log quenches a non-lightning fire while the chunk is away", () => {
    const w = makeWorld();
    const { after } = unloadTree(w);
    record(w, G.WeatherKind.Rain, 1, 0, w.tick); // rain starts as the chunk unloads
    w.tick += 20 * 10; // 10 checks: -16 decay and -40 quench per check — out in 3
    G.applyChunkBurnCatchUp(w, K00);
    expect(w.isAlive(after)).toBe(false); // burned out under the rain, aftermath only
    expect([...w.query([G.Burning])].length).toBe(0);
  });

  it("the full streaming path: unload snapshots, load applies (attachWorldStreaming)", () => {
    const w = makeWorld();
    const treeKind = d.resourceId("tree")!;
    const provider = {
      load: (cx: number, cy: number) => ({
        chunk: new Chunk(cx, cy),
        nodes: cx === 0 && cy === 0 ? [{ kind: treeKind, tx: 5, ty: 5 }] : [],
      }),
    };
    const chunks = new ChunkManager({ provider, loadRadius: 0, unloadMargin: 0, cacheSize: 0 });
    G.attachWorldStreaming(w, chunks);
    chunks.setSource({ id: 1, x: 5, y: 5, radius: 0 });
    chunks.update();
    const trees = [...w.query([G.ResourceNode])];
    expect(trees.length).toBe(1);
    expect(G.ignite(w, trees[0]!)).toBe(true);
    // Move away: the chunk unloads (snapshot fires, nodes despawn).
    chunks.setSource({ id: 1, x: 5000, y: 5000, radius: 0 });
    chunks.update();
    expect([...w.query([G.ResourceNode])].length).toBe(0);
    expect(G.chunkBurns(w).chunks.length).toBe(1);
    w.tick += 20 * 30;
    // Come back: nodes respawn and the burn catch-up begins through the load hooks.
    // ADR-894: the replay is sliced by the pump, so the end state lands after a drain
    // (in play: within a few ticks of the load), not inside chunks.update() itself.
    chunks.setSource({ id: 1, x: 5, y: 5, radius: 0 });
    chunks.update();
    G.drainWeatherCatchUps(w);
    expect([...w.query([G.Burning])].length).toBe(0);
    expect([...w.query([G.NodeRegrow])].length).toBe(1); // the tree burned out while away
    expect(G.chunkBurns(w).chunks.length).toBe(0);
  });
});
