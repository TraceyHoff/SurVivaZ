/**
 * ADR-806: exploration pays — waterfall discoveries + discovery XP + chronicle code,
 * named places (pure hash), and fish species by water and season.
 *
 * Waterfall fixture: seed 3's region-zero spillway falls sits at tile (70, 2) (chunk
 * (2, 0)) — measured against the generator's sited layout, which is what the scan reads.
 */
import { describe, expect, it } from "vitest";
import { Transform, setSeason } from "@engine/core";
import { CHUNK_SIZE, riverPoint, waterFeatureAt, waterFeatureLayout } from "@engine/world";
import * as G from "../src/index.js";
import { fishWaterClass, rollFishSpecies } from "../src/systems/fishing.js";
import { collect, makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const FALLS_SEED = 3, FALLS_CHUNK = { cx: 2, cy: 0 }; // seed 3, region zero: falls tile (70, 2)

describe("ADR-806 waterfall discoveries", () => {
  it("the kind value leaves the ruin band headroom (u8 store)", () => {
    expect(G.DiscoveryKind.Waterfall).toBe(250);
    expect(G.DiscoveryKind.RuinBase + G.ABANDONED_KIND_KEYS.length).toBeLessThan(G.DiscoveryKind.Waterfall);
    expect(G.discoveryLabel(G.DiscoveryKind.Waterfall)).toBe("A waterfall");
  });

  it("a chunk holding the falls tile yields a waterfall discovery, recorded once", () => {
    const w = makeWorld({}, FALLS_SEED);
    expect(G.chunkDiscoveries(w, FALLS_CHUNK.cx, FALLS_CHUNK.cy)).toContainEqual({ kind: G.DiscoveryKind.Waterfall, cx: FALLS_CHUNK.cx, cy: FALLS_CHUNK.cy });
    const p = G.spawnPlayer(w, { x: 0, y: 0 });
    // ADR-892: streamed chunks no longer record geological discoveries; visiting the falls does.
    expect(G.recordChunkDiscoveries(w, p, FALLS_CHUNK.cx, FALLS_CHUNK.cy).some((d) => d.kind === G.DiscoveryKind.Waterfall)).toBe(false);
    const falls = G.regionWaterFeatures(FALLS_SEED, 0, 0).find((f) => f.kind === G.DiscoveryKind.Waterfall)!;
    const first = G.recordVisitedGeologicalDiscoveries(w, p, falls.x, falls.y);
    expect(first).toContainEqual({ kind: G.DiscoveryKind.Waterfall, cx: falls.cx, cy: falls.cy });
    expect(G.recordVisitedGeologicalDiscoveries(w, p, falls.x, falls.y)).toEqual([]);
    expect(G.discoveriesOf(w, p).filter((x) => x.kind === G.DiscoveryKind.Waterfall).length).toBe(1);
  });

  it("a dry inland chunk yields no waterfall", () => {
    const w = makeWorld({}, FALLS_SEED);
    // Far south of the falls, same world: scan a window for a chunk with no discoveries at all.
    let checked = 0;
    for (let cy = 6; cy <= 10 && checked < 3; cy++) for (let cx = -4; cx <= 4 && checked < 3; cx++) {
      const found = G.chunkDiscoveries(w, cx, cy);
      if (!found.some((x) => x.kind === G.DiscoveryKind.Waterfall)) checked++;
    }
    expect(checked).toBe(3);
  });
});

describe("ADR-806 discovery XP + chronicle", () => {
  it("the chronicle code is append-only 17 and repeatable", () => {
    expect(G.CHRONICLE.DISCOVERED).toBe(17);
    expect(G.CHRONICLE_ONCE.has(G.CHRONICLE.DISCOVERED)).toBe(false);
  });

  it("each new discovery pays the discover XP once; a re-visit pays nothing", () => {
    const w = makeWorld();
    const lk0 = waterFeatureLayout(42).lake;
    const p = G.spawnPlayer(w, { x: lk0.x, y: lk0.y }); // ADR-892: stand at the lake so the visit watcher records only it
    const gained = collect(w, G.XpGained);
    const made = collect(w, G.DiscoveryMade);
    const lake = { cx: Math.floor(waterFeatureLayout(42).lake.x / CHUNK_SIZE), cy: Math.floor(waterFeatureLayout(42).lake.y / CHUNK_SIZE) };
    const lk = waterFeatureLayout(42).lake;
    const first = G.recordVisitedGeologicalDiscoveries(w, p, lk.x, lk.y); // ADR-892: discovered by visiting
    expect(first.length).toBeGreaterThanOrEqual(1);
    steps(w, 2); // flush 1 delivers DiscoveryMade; the award's XpGained is queued during it and lands on flush 2
    const mine = gained.filter((g) => g.entity === p && g.source === "discover");
    expect(mine.length).toBe(first.length);
    for (const g of mine) { expect(g.amount).toBe(8); expect(g.tree).toBe("survival"); }
    expect(made.filter((m) => m.entity === p).length).toBe(first.length);
    // Re-visit: nothing recorded, nothing paid, no event.
    expect(G.recordVisitedGeologicalDiscoveries(w, p, lk.x, lk.y)).toEqual([]);
    steps(w, 2);
    expect(gained.filter((g) => g.entity === p && g.source === "discover").length).toBe(first.length);
    expect(made.filter((m) => m.entity === p).length).toBe(first.length);
  });

  it("a pre-recorded journal (an old save's store) never retro-pays", () => {
    const w = makeWorld();
    const lake = { cx: Math.floor(waterFeatureLayout(42).lake.x / CHUNK_SIZE), cy: Math.floor(waterFeatureLayout(42).lake.y / CHUNK_SIZE) };
    const lk = waterFeatureLayout(42).lake;
    const p = G.spawnPlayer(w, { x: lk.x, y: lk.y });
    const first = G.recordVisitedGeologicalDiscoveries(w, p, lk.x, lk.y); // ADR-892
    expect(first.length).toBeGreaterThanOrEqual(1);
    // A second player whose store already holds those discoveries — the loaded-save shape.
    const q = G.spawnPlayer(w, { x: lk.x, y: lk.y });
    const snap = w.get(p, G.Discoveries)!;
    w.add(q, G.Discoveries, { kind: [...snap.kind], cx: [...snap.cx], cy: [...snap.cy], count: snap.count });
    const gained = collect(w, G.XpGained);
    const made = collect(w, G.DiscoveryMade);
    expect(G.recordVisitedGeologicalDiscoveries(w, q, lk.x, lk.y)).toEqual([]);
    steps(w, 2);
    expect(made.filter((m) => m.entity === q)).toEqual([]);
    expect(gained.filter((g) => g.entity === q)).toEqual([]);
  });
});

describe("ADR-806 named places", () => {
  it("names are pure: same inputs, same name, across calls and worlds", () => {
    const a = G.placeName(42, G.DiscoveryKind.Lake, 3, -2);
    expect(G.placeName(42, G.DiscoveryKind.Lake, 3, -2)).toBe(a);
    const w = makeWorld();
    expect(w).toBeDefined();
    expect(G.discoveryName(42, { kind: G.DiscoveryKind.Lake, cx: 3, cy: -2 })).toBe(a);
  });

  it("names are well-formed per kind", () => {
    expect(G.placeName(42, G.DiscoveryKind.Lake, 3, -2)).toMatch(/^[A-Z][a-z]+ Lake$/);
    expect(G.placeName(42, G.DiscoveryKind.River, 3, -2)).toMatch(/^[A-Z][a-z]+ River$/);
    expect(G.placeName(42, G.DiscoveryKind.Waterfall, 3, -2)).toMatch(/^[A-Z][a-z]+ Falls$/);
    const ruin = G.placeName(42, G.DiscoveryKind.RuinBase + G.AbandonedKind.Chapel, 3, -2);
    expect(ruin).toMatch(/^[A-Z][a-z]+ Chapel Ruins$/);
    const hut = G.placeName(7, G.DiscoveryKind.RuinBase + G.AbandonedKind.FisherHut, 0, 0);
    expect(hut).toMatch(/^[A-Z][a-z]+ Fisher Hut Ruins$/);
  });

  it("names vary by chunk and by seed (they derive from the hash, not a constant)", () => {
    const names = new Set<string>();
    for (let cx = -8; cx <= 8; cx++) for (let cy = -8; cy <= 8; cy++) names.add(G.placeName(42, G.DiscoveryKind.Lake, cx, cy));
    expect(names.size).toBeGreaterThan(12); // 28 lake words; 289 chunks must spread widely
    const other = new Set<string>();
    for (let cx = -8; cx <= 8; cx++) for (let cy = -8; cy <= 8; cy++) other.add(G.placeName(1337, G.DiscoveryKind.Lake, cx, cy));
    expect([...names].join()).not.toBe([...other].join());
  });
});

// ---- fish species -------------------------------------------------------------

const SPECIES_KEYS = ["lake_perch", "pike", "river_trout", "run_salmon", "eel", "sturgeon"] as const;
const tableIds = (cls: "lake" | "river" | "deep"): Set<number> => new Set(d.fishing.species[cls].map((s) => s.item));
const rolls = (fn: (roll: number) => number): Set<number> => {
  const out = new Set<number>();
  for (let i = 0; i < 1000; i++) out.add(fn(i / 1000));
  return out;
};

describe("ADR-806 fish species tables", () => {
  it("the water class resolves river > deep > lake", () => {
    expect(fishWaterClass(true, true)).toBe("river");
    expect(fishWaterClass(true, false)).toBe("river");
    expect(fishWaterClass(false, true)).toBe("deep");
    expect(fishWaterClass(false, false)).toBe("lake");
  });

  it("each class rolls only its own table (plus the generic fish)", () => {
    const fish = d.itemId("fish");
    const lake = rolls((r) => rollFishSpecies(d.fishing, "lake", 0, r, fish));
    // ADR-808: the summer lake set is the expanded roster (summer_bass is summer-only).
    expect(lake).toEqual(new Set([fish, d.itemId("lake_perch"), d.itemId("pike"), d.itemId("sunfish"), d.itemId("catfish"), d.itemId("walleye"), d.itemId("summer_bass")]));
    const deep = rolls((r) => rollFishSpecies(d.fishing, "deep", 0, r, fish));
    // ADR-808: the deep set likewise (lake_trout/burbot/whitefish added).
    expect(deep).toEqual(new Set([fish, d.itemId("eel"), d.itemId("sturgeon"), d.itemId("lake_trout"), d.itemId("burbot"), d.itemId("whitefish")]));
    const riverSummer = rolls((r) => rollFishSpecies(d.fishing, "river", 0, r, fish));
    expect(riverSummer).toEqual(new Set([fish, d.itemId("river_trout")])); // no salmon outside fall
  });

  it("the fall run species appears in rivers in fall — and only in fall", () => {
    const fish = d.itemId("fish"), salmon = d.itemId("run_salmon");
    const fall = rolls((r) => rollFishSpecies(d.fishing, "river", 1, r, fish));
    expect(fall.has(salmon)).toBe(true);
    for (const s of [0, 2, 3]) expect(rolls((r) => rollFishSpecies(d.fishing, "river", s, r, fish)).has(salmon)).toBe(false);
    // And never outside rivers.
    for (const cls of ["lake", "deep"] as const) expect(rolls((r) => rollFishSpecies(d.fishing, cls, 1, r, fish)).has(salmon)).toBe(false);
  });

  it("season weighting shifts the table (perch: spring-rich, winter-poor)", () => {
    const fish = d.itemId("fish"), perch = d.itemId("lake_perch");
    const count = (season: number): number => {
      let n = 0;
      for (let i = 0; i < 1000; i++) if (rollFishSpecies(d.fishing, "lake", season, i / 1000, fish) === perch) n++;
      return n;
    };
    expect(count(3)).toBeGreaterThan(count(2)); // spring (3) over winter (2)
    expect(count(1)).toBeGreaterThan(count(2)); // fall over winter too
    // ADR-808: the summer comparison no longer holds as a SHARE — perch's own row is
    // unchanged, but ADR-808's summer-heavy lake additions (summer_bass, sunfish at
    // 1.3) grow the summer total enough to dilute perch's share below winter's.
  });

  it("an empty table falls back to the generic fish; the generic fish is in every table", () => {
    const fish = d.itemId("fish");
    const bare = { ...d.fishing, species: { lake: [], river: [], deep: [] } };
    expect(rollFishSpecies(bare as typeof d.fishing, "lake", 0, 0.5, fish)).toBe(fish);
    for (const cls of ["lake", "river", "deep"] as const) expect(tableIds(cls).has(fish)).toBe(true);
  });

  it("every species fillets into the standard fish at the hand station", () => {
    const yields: Record<string, number> = { lake_perch: 1, pike: 2, river_trout: 1, run_salmon: 2, eel: 1, sturgeon: 3 };
    for (const key of SPECIES_KEYS) {
      const r = d.recipes.get(d.recipeId(`fillet_${key}`))!;
      expect(r, key).toBeDefined();
      expect(r.station).toBe(0); // StationKind.None — by hand, no station to reach
      expect(r.ingredients.map((i) => [d.items.get(i.item)?.key, i.count])).toEqual([[key, 1]]);
      expect(d.items.get(r.output.item)?.key).toBe("fish");
      expect(r.output.count).toBe(yields[key]);
      // The species itself is real food in line with the generic fish (hunger 6).
      const food = d.items.get(d.itemId(key))!.food!;
      expect(food.hunger).toBeGreaterThanOrEqual(6);
      expect(food.hunger).toBeLessThanOrEqual(12);
    }
    // And the chain continues: the generic fish still cooks as before.
    expect(d.recipeId("cooked_fish")).toBeGreaterThan(0);
  });
});

// ---- fishing integration -------------------------------------------------------

const lakeTiles = (tx: number): number => (tx >= 0 && tx < 20 ? 1 : 3); // ADR-493's fake lake
function fishWorld(seed = 42) {
  const w = makeWorld({}, seed);
  w.setResource(G.TerrainRes, { tileAt: (tx: number) => lakeTiles(tx), heightAt: () => 0 });
  return w;
}
function rodInHand(w: ReturnType<typeof makeWorld>, p: number): void {
  G.addItem(w, p, d.itemId("fishing_rod"), 1);
  w.set(p, G.Equipment, { mainHandSlot: 0 });
  steps(w, 2);
}
const face = (w: ReturnType<typeof makeWorld>, p: number, facing: number): void => { w.setField(p, Transform, "facing", facing); };
const castAt = (w: ReturnType<typeof makeWorld>, p: number): void => G.setIntent(w, p, { action: G.IntentAction.Fish });
const catchOf = (w: ReturnType<typeof makeWorld>, p: number): Map<number, number> => {
  const slots = G.readSlots(w, p);
  const out = new Map<number, number>();
  for (let i = 0; i < slots.slotCount; i++) if (slots.item(i)) out.set(slots.item(i), (out.get(slots.item(i)) ?? 0) + slots.count(i));
  out.delete(d.itemId("fishing_rod"));
  return out;
};

describe("ADR-806 fishing integration", () => {
  it("lake shallows land only lake-table fish, species included", () => {
    const w = fishWorld();
    // y=200: the ADR-493 lake strip at y=5 sits on seed 42's layout river (isRiverAt is
    // true there — those casts were always river casts); y=200 is clear of it (probed).
    const p = G.spawnPlayer(w, { x: -0.5, y: 200.5 });
    rodInHand(w, p); face(w, p, 0); castAt(w, p);
    steps(w, 1600); // ~80 s of casts
    const caught = catchOf(w, p);
    const total = [...caught.values()].reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(0);
    for (const id of caught.keys()) expect(tableIds("lake").has(id), `item ${id}`).toBe(true);
    // ADR-808: any named species counts (the expanded roster dilutes perch+pike's share).
    let species = 0;
    for (const [id, n] of caught) if (id !== d.itemId("fish")) species += n;
    expect(species).toBeGreaterThan(0);
  });

  it("deep water lands only deep-table fish", () => {
    const w = fishWorld();
    const p = G.spawnPlayer(w, { x: 1.5, y: 200.5 }); // wading; casts into deep tile (2, 200)
    rodInHand(w, p); face(w, p, 0); castAt(w, p);
    steps(w, 1600);
    const caught = catchOf(w, p);
    expect([...caught.values()].reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    for (const id of caught.keys()) expect(tableIds("deep").has(id), `item ${id}`).toBe(true);
  });

  it("a fall river lands the run salmon; a summer river never does", () => {
    const layout0 = waterFeatureLayout(42);
    let rt: { tx: number; ty: number } | undefined;
    for (let u = -60; u <= 60 && !rt; u++) {
      const pt = riverPoint(layout0, u);
      const tx = Math.floor(pt.x), ty = Math.floor(pt.y);
      if (waterFeatureAt(42, tx, ty, layout0) === "river") rt = { tx, ty };
    }
    expect(rt).toBeDefined();
    const riverWorld = (season: number) => {
      const w = makeWorld();
      w.setResource(G.TerrainRes, { tileAt: (tx: number, ty: number) => (tx === rt!.tx && ty === rt!.ty ? 1 : 3), heightAt: () => 0 });
      setSeason(w, season);
      const p = G.spawnPlayer(w, { x: rt!.tx - 0.5, y: rt!.ty + 0.5 });
      rodInHand(w, p); face(w, p, 0); castAt(w, p); // facing +x: the tile in front is the river tile
      steps(w, 2400); // ~2 minutes: the run's bite bonus makes fall bites frequent
      return catchOf(w, p);
    };
    const fall = riverWorld(1);
    for (const id of fall.keys()) expect(tableIds("river").has(id), `item ${id}`).toBe(true);
    expect(fall.get(d.itemId("run_salmon")) ?? 0).toBeGreaterThan(0);
    const summer = riverWorld(0);
    for (const id of summer.keys()) expect(tableIds("river").has(id), `item ${id}`).toBe(true);
    expect(summer.get(d.itemId("run_salmon")) ?? 0).toBe(0);
  });
});
