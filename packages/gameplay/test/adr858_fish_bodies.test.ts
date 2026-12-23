/**
 * ADR-858: fish stocks by water-body size. The connected body at the cast tile is
 * measured with a bounded flood count (deterministic terrain, cached): under
 * bodySmallMaxTiles tiles is SMALL — its stock is a handful, landed catches deplete
 * it, an empty body yields nothing until the stock lazily regrows, and the
 * large-only species (sturgeon, pike, catfish, walleye, lake_trout) never roll
 * there. Large bodies (lakes, rivers, the sea) hold proportionally more and roll
 * the full tables. The ADR-806 one-draw-per-bite discipline is unchanged: the
 * size filter applies to the weights before the single species draw.
 */
import { describe, expect, it } from "vitest";
import { Transform } from "@engine/core";
import * as G from "../src/index.js";
import { depleteFishBody, fishBodyStock, measureFishBody, rollFishSpecies } from "../src/systems/fishing.js";
import { collect, makeWorld, steps } from "./helpers.js";

const d = G.defaultDefs();
const tun = d.fishing;
const LARGE_ONLY_KEYS = ["sturgeon", "pike", "catfish", "walleye", "lake_trout"] as const;
const LARGE_ONLY_IDS = new Set(LARGE_ONLY_KEYS.map((k) => d.itemId(k)));

// pond: a 10x10 water block (100 tiles < 150 -> SMALL). lake: a 20x20 block at
// x 100..119 (400 tiles -> LARGE). Everything else is grass (tile 3).
const pondAndLake = (tx: number, ty: number): number =>
  (tx >= 0 && tx < 10 && ty >= 0 && ty < 10) || (tx >= 100 && tx < 120 && ty >= 0 && ty < 20) ? 1 : 3;
// river: an endless 4-wide channel (the ADR-493 strip shape) — the bounded count caps out.
const riverTiles = (tx: number, ty: number): number => (ty >= 0 && ty < 4 ? 1 : 3);

function worldWith(tileAt: (tx: number, ty: number) => number) {
  const w = makeWorld();
  w.setResource(G.TerrainRes, { tileAt, heightAt: () => 0 });
  return w;
}
function rodInHand(w: ReturnType<typeof makeWorld>, p: number): void {
  G.addItem(w, p, d.itemId("fishing_rod"), 1);
  w.set(p, G.Equipment, { mainHandSlot: 0 });
  steps(w, 2);
  expect(w.getField(p, G.Equipment, "mainHandItem")).toBe(d.itemId("fishing_rod"));
}
const CATCH_IDS = new Set([...Object.values(d.fishing.species).flat().map((s) => s.item), d.itemId("fish")]);
const fishOf = (w: ReturnType<typeof makeWorld>, p: number): number => {
  const slots = G.readSlots(w, p);
  let n = 0;
  for (let i = 0; i < slots.slotCount; i++) if (CATCH_IDS.has(slots.item(i))) n += slots.count(i);
  return n;
};
const topUp = (w: ReturnType<typeof makeWorld>, p: number): void => {
  w.setField(p, G.Survival, "hunger", 100); w.setField(p, G.Survival, "thirst", 100);
};

describe("ADR-858 data: body/stock tuning + the large-only flags", () => {
  it("the tuning lives in fishing.json at the designed values", () => {
    expect(tun.bodySmallMaxTiles).toBe(150);
    expect(tun.bodyMeasureCap).toBe(1024);
    expect(tun.stockTilesPerFish).toBe(8);
    expect(tun.stockMin).toBe(4);
    expect(tun.stockMax).toBe(128);
    expect(tun.stockRegrowSeconds).toBe(90);
  });

  it("exactly the five big species are large-only; the small-water roster is not", () => {
    const flagged = new Set<number>();
    for (const rows of Object.values(d.fishing.species)) for (const r of rows) if (r.largeOnly) flagged.add(r.item);
    expect(flagged).toEqual(LARGE_ONLY_IDS);
    for (const k of ["fish", "lake_perch", "sunfish", "spring_crappie", "summer_bass", "river_trout", "run_salmon", "eel", "burbot", "whitefish"]) {
      const row = Object.values(d.fishing.species).flat().find((r) => r.item === d.itemId(k))!;
      expect(row.largeOnly, k).toBe(false);
    }
  });
});

describe("ADR-858 body measurement (bounded flood count)", () => {
  it("a pond measures small and exhaustively; the key is entry-point independent", () => {
    const w = worldWith(pondAndLake);
    const a = measureFishBody(w, 0, 5, tun)!;
    expect(a.size).toBe(100);
    expect(a.large).toBe(false);
    expect(a.capacity).toBe(13); // ceil(100 / 8), inside [4, 128]
    const b = measureFishBody(w, 9, 9, tun)!;
    expect(b.key).toBe(a.key); // same body, same canonical key, wherever you wade in
    expect(b.size).toBe(100);
  });

  it("a lake measures large; a river measures large by hitting the cap (and the count terminates)", () => {
    const w = worldWith(pondAndLake);
    const lake = measureFishBody(w, 100, 5, tun)!;
    expect(lake.size).toBe(400);
    expect(lake.large).toBe(true);
    expect(lake.capacity).toBe(50); // ceil(400 / 8)
    const rw = worldWith(riverTiles);
    const river = measureFishBody(rw, 5, 1, tun)!;
    expect(river.size).toBe(tun.bodyMeasureCap); // endless channel: the bound stops the count
    expect(river.large).toBe(true); // rivers fish as the connected waterways they are
    expect(river.capacity).toBe(tun.stockMax);
  });

  it("land is not a body", () => {
    const w = worldWith(pondAndLake);
    expect(measureFishBody(w, -5, -5, tun)).toBeUndefined();
    expect(fishBodyStock(w, -5, -5, tun)).toBeUndefined();
  });
});

describe("ADR-858 species gating (the filter rides the one roll)", () => {
  const rolls = (cls: "lake" | "river" | "deep", season: number, large: boolean): Set<number> => {
    const out = new Set<number>();
    for (let i = 0; i < 2000; i++) out.add(rollFishSpecies(tun, cls, season, i / 2000, d.itemId("fish"), large));
    return out;
  };

  it("large-only species never roll in a small body, in any season; the pond roster still rolls", () => {
    for (let s = 0; s < 4; s++) {
      const lake = rolls("lake", s, false);
      for (const id of LARGE_ONLY_IDS) expect(lake.has(id), `season ${s}`).toBe(false);
      expect(lake.has(d.itemId("lake_perch")), `season ${s}`).toBe(true);
      expect(lake.has(d.itemId("sunfish")), `season ${s}`).toBe(true);
      const deep = rolls("deep", s, false);
      expect(deep.has(d.itemId("sturgeon")), `season ${s}`).toBe(false);
      expect(deep.has(d.itemId("lake_trout")), `season ${s}`).toBe(false);
      expect(deep.has(d.itemId("eel")), `season ${s}`).toBe(true);
      expect(deep.has(d.itemId("whitefish")), `season ${s}`).toBe(true);
    }
    expect(rolls("lake", 3, false).has(d.itemId("spring_crappie"))).toBe(true); // spring-only, still a pond fish
    expect(rolls("lake", 0, false).has(d.itemId("summer_bass"))).toBe(true); // summer-only, still a pond fish
  });

  it("the same species DO roll in a large body", () => {
    const lake = new Set<number>(); const deep = new Set<number>();
    for (let s = 0; s < 4; s++) { for (const id of rolls("lake", s, true)) lake.add(id); for (const id of rolls("deep", s, true)) deep.add(id); }
    expect(lake.has(d.itemId("pike"))).toBe(true);
    expect(lake.has(d.itemId("catfish"))).toBe(true);
    expect(lake.has(d.itemId("walleye"))).toBe(true);
    expect(deep.has(d.itemId("sturgeon"))).toBe(true);
    expect(deep.has(d.itemId("lake_trout"))).toBe(true);
  });

  it("the default (no body argument) is the pre-858 unfiltered roll", () => {
    const fish = d.itemId("fish");
    for (let i = 0; i < 200; i++) {
      const r = i / 200;
      expect(rollFishSpecies(tun, "lake", 0, r, fish)).toBe(rollFishSpecies(tun, "lake", 0, r, fish, true));
    }
  });
});

describe("ADR-858 stock: depletion, empty water, lazy regrowth", () => {
  it("a small pond fishes out: catches deplete it, then bites land nothing; the lake next door is untouched", () => {
    const w = worldWith(pondAndLake);
    const p = G.spawnPlayer(w, { x: -0.5, y: 5.5 }); // shore of the pond, facing +x into tile (0,5)
    rodInHand(w, p);
    w.setField(p, Transform, "facing", 0);
    const caught = collect(w, G.FishCaught);
    expect(fishBodyStock(w, 0, 5, tun)).toBe(13);
    G.setIntent(w, p, { action: G.IntentAction.Fish });
    let drained = false;
    for (let i = 0; i < 400 && !drained; i++) { // up to 40 000 ticks of fishing, in chunks
      steps(w, 100); topUp(w, p);
      drained = fishBodyStock(w, 0, 5, tun) === 0;
    }
    expect(drained).toBe(true);
    expect(fishOf(w, p)).toBeGreaterThanOrEqual(13); // at least the opening stock was landed (regrowth may add a few mid-drain)
    // Everything the pond gave up is small-water roster — no large-only species, ever.
    const slots = G.readSlots(w, p);
    for (let i = 0; i < slots.slotCount; i++) if (slots.item(i)) expect(LARGE_ONLY_IDS.has(slots.item(i))).toBe(false);
    // Reel in and align the regrow phase: step a tick at a time until the first
    // regrown fish appears (lazy regrowth, proven through the real clock), then take
    // it back out — the next regrowth is now a full 90 s period away, so the window
    // below cannot refill.
    w.set(p, G.Equipment, { mainHandSlot: 255 });
    steps(w, 2);
    expect(w.has(p, G.Fishing)).toBe(false);
    let regrown = false;
    for (let i = 0; i < 2000 && !regrown; i++) { steps(w, 1); regrown = fishBodyStock(w, 0, 5, tun) === 1; }
    expect(regrown).toBe(true);
    expect(depleteFishBody(w, 0, 5, tun)).toBe(0);
    // Cast again into the empty pond: 400 ticks (20 s, well inside the fresh period)
    // land nothing and fire no catch events.
    w.set(p, G.Equipment, { mainHandSlot: 0 });
    steps(w, 2);
    expect(w.getField(p, G.Equipment, "mainHandItem")).toBe(d.itemId("fishing_rod"));
    G.setIntent(w, p, { action: G.IntentAction.Fish });
    steps(w, 1);
    expect(w.has(p, G.Fishing)).toBe(true);
    const landed = fishOf(w, p);
    const eventsBefore = caught.filter((c) => c.entity === p).length;
    steps(w, 400);
    expect(fishOf(w, p)).toBe(landed);
    expect(caught.filter((c) => c.entity === p).length).toBe(eventsBefore);
    expect(fishBodyStock(w, 0, 5, tun)).toBe(0);
    // The lake across the map was never fished and keeps its full stock.
    expect(fishBodyStock(w, 100, 5, tun)).toBe(50);
  }, 120_000);

  it("regrowth is lazy and capped: stock returns one per period, never above capacity", () => {
    const w = worldWith(pondAndLake);
    expect(fishBodyStock(w, 0, 5, tun)).toBe(13);
    expect(depleteFishBody(w, 0, 5, tun)).toBe(12);
    expect(depleteFishBody(w, 0, 5, tun)).toBe(11);
    expect(depleteFishBody(w, 0, 5, tun)).toBe(10);
    steps(w, 1799); // just under one regrow period (90 s = 1800 ticks): nothing yet
    expect(fishBodyStock(w, 0, 5, tun)).toBe(10);
    steps(w, 1); // the period completes
    expect(fishBodyStock(w, 0, 5, tun)).toBe(11);
    steps(w, 1800 * 10); // ten more periods would overshoot the missing 2 — capped at capacity
    expect(fishBodyStock(w, 0, 5, tun)).toBe(13);
  });

  it("a bite resolution in a small pond still draws exactly 4 from the fishing stream", () => {
    const w = worldWith(pondAndLake);
    const p = G.spawnPlayer(w, { x: -0.5, y: 5.5 });
    rodInHand(w, p);
    w.setField(p, Transform, "facing", 0);
    G.setIntent(w, p, { action: G.IntentAction.Fish });
    steps(w, 3);
    expect(w.has(p, G.Fishing)).toBe(true);
    let draws = 0;
    const origFor = w.rngFor.bind(w);
    (w as { rngFor: typeof w.rngFor }).rngFor = (key: string | number, e?: number) => {
      const r = origFor(key, e);
      if (key === "fishing") { const n = r.next.bind(r); r.next = () => { draws++; return n(); }; }
      return r;
    };
    w.setField(p, G.Fishing, "waitUntilTick", w.tick); // resolve on the next step
    steps(w, 1);
    expect(draws).toBe(4); // bite + count + ONE species roll + re-cast wait — measurement draws nothing
  });
});
