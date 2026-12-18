/**
 * ADR-808: fish species expansion — fuller lake/deep rosters, season-locked species
 * for spring and summer (and NO winter-locked species: the user ruled winter keeps
 * the standard roster), the ADR-806 one-rng-draw-per-bite discipline preserved, and
 * the FishCaught presentation event the client's jumping fish rides.
 */
import { describe, expect, it } from "vitest";
import { CommandRegistry, NetId, PlayerId, Transform, installPermissions, setSeason, type Agent, type AgentOutput, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { fishWaterClass, rollFishSpecies } from "../src/systems/fishing.js";
import { collect, DT, makeWorld, spawnLearned, steps } from "./helpers.js";

const d = G.defaultDefs();
const NEW_KEYS = ["sunfish", "catfish", "walleye", "spring_crappie", "summer_bass", "lake_trout", "burbot", "whitefish"] as const;
const rolls = (cls: "lake" | "river" | "deep", season: number): Set<number> => {
  const fish = d.itemId("fish"); const out = new Set<number>();
  for (let i = 0; i < 2000; i++) out.add(rollFishSpecies(d.fishing, cls, season, i / 2000, fish));
  return out;
};
const tableIds = (cls: "lake" | "river" | "deep"): Set<number> => new Set(d.fishing.species[cls].map((s) => s.item));

describe("ADR-808 expanded tables", () => {
  it("each class rolls its full roster across the year (union over seasons = the table)", () => {
    for (const cls of ["lake", "river", "deep"] as const) {
      const union = new Set<number>();
      for (let s = 0; s < 4; s++) for (const id of rolls(cls, s)) union.add(id);
      expect(union, cls).toEqual(tableIds(cls));
    }
    // The rosters actually grew where the user asked: lake and deep.
    expect(d.fishing.species.lake.length).toBe(8);
    expect(d.fishing.species.deep.length).toBe(6);
    for (const k of ["sunfish", "catfish", "walleye", "spring_crappie", "summer_bass"]) expect(tableIds("lake").has(d.itemId(k)), k).toBe(true);
    for (const k of ["lake_trout", "burbot", "whitefish"]) expect(tableIds("deep").has(d.itemId(k)), k).toBe(true);
  });

  it("spring_crappie is spring-only and summer_bass is summer-only (lake shallows)", () => {
    const crappie = d.itemId("spring_crappie"), bass = d.itemId("summer_bass");
    for (let s = 0; s < 4; s++) {
      expect(rolls("lake", s).has(crappie), `crappie season ${s}`).toBe(s === 3);
      expect(rolls("lake", s).has(bass), `bass season ${s}`).toBe(s === 0);
    }
    // Season-locked means exactly one non-zero season multiplier in the row itself.
    for (const [key, idx] of [["spring_crappie", 3], ["summer_bass", 0]] as const) {
      const row = d.fishing.species.lake.find((r) => r.item === d.itemId(key))!;
      expect(row.seasons.filter((m) => m > 0).length).toBe(1);
      expect(row.seasons[idx]).toBeGreaterThan(0);
    }
  });

  it("NO species is winter-locked, in any table (winter keeps the standard roster)", () => {
    for (const cls of ["lake", "river", "deep"] as const) for (const row of d.fishing.species[cls]) {
      const positive = row.seasons.map((m, i) => (m > 0 ? i : -1)).filter((i) => i >= 0);
      expect(positive, `${cls} row`).not.toEqual([2]); // season index 2 = winter
    }
    // And winter still catches the year-round core of each roster.
    expect(rolls("lake", 2).has(d.itemId("lake_perch"))).toBe(true);
    expect(rolls("deep", 2).has(d.itemId("sturgeon"))).toBe(true);
  });

  it("run salmon is still fall-only after the expansion", () => {
    const salmon = d.itemId("run_salmon");
    for (let s = 0; s < 4; s++) expect(rolls("river", s).has(salmon), `season ${s}`).toBe(s === 1);
  });
});

describe("ADR-808 species items", () => {
  it("every new species fillets into the standard fish (yield scaled by size), is diet-grouped and real food", () => {
    const yields: Record<string, number> = { sunfish: 1, catfish: 2, walleye: 2, spring_crappie: 1, summer_bass: 2, lake_trout: 3, burbot: 2, whitefish: 2 };
    const fishGroup = d.vitals.dietGroups["fish"] ?? [];
    for (const key of NEW_KEYS) {
      const r = d.recipes.get(d.recipeId(`fillet_${key}`))!;
      expect(r, key).toBeDefined();
      expect(r.station).toBe(0);
      expect(r.ingredients.map((i) => [d.items.get(i.item)?.key, i.count])).toEqual([[key, 1]]);
      expect(d.items.get(r.output.item)?.key).toBe("fish");
      expect(r.output.count).toBe(yields[key]);
      const food = d.items.get(d.itemId(key))!.food!;
      expect(food.hunger, key).toBeGreaterThanOrEqual(5);
      expect(food.hunger, key).toBeLessThanOrEqual(12);
      expect(fishGroup, key).toContain(key);
    }
  });
});

// ---- fishing integration: the draw discipline + the catch event ---------------

const lakeTiles = (tx: number): number => (tx >= 0 && tx < 20 ? 1 : 3);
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
describe("ADR-808 fishing integration", () => {
  it("a bite resolution draws exactly 4 from the fishing stream: bite + count + ONE species roll + re-cast wait", () => {
    const w = fishWorld();
    const p = G.spawnPlayer(w, { x: -0.5, y: 200.5 });
    rodInHand(w, p);
    w.setField(p, Transform, "facing", 0);
    G.setIntent(w, p, { action: G.IntentAction.Fish });
    steps(w, 3);
    expect(w.has(p, G.Fishing)).toBe(true);
    // rngFor returns a fresh per-(tick, key, entity) seeded stream, so the prediction
    // discipline is the DRAW COUNT within the resolution tick. Wrap the stream factory
    // and count next() calls on every "fishing" stream during one resolution step.
    let draws = 0;
    const origFor = w.rngFor.bind(w);
    (w as { rngFor: typeof w.rngFor }).rngFor = (key: string | number, e?: number) => {
      const r = origFor(key, e);
      if (key === "fishing") { const n = r.next.bind(r); r.next = () => { draws++; return n(); }; }
      return r;
    };
    w.setField(p, G.Fishing, "waitUntilTick", w.tick); // resolve on the next step
    steps(w, 1);
    expect(draws).toBe(4); // ADR-808's FishCaught emit draws nothing; the species roll is still exactly one
  });

  it("FishCaught fires once per catch, at the cast tile, with a table species — and matches what landed", () => {
    const w = fishWorld();
    const p = G.spawnPlayer(w, { x: -0.5, y: 200.5 });
    rodInHand(w, p);
    w.setField(p, Transform, "facing", 0);
    const caught = collect(w, G.FishCaught);
    G.setIntent(w, p, { action: G.IntentAction.Fish });
    steps(w, 1600);
    const mine = caught.filter((c) => c.entity === p);
    expect(mine.length).toBeGreaterThan(2);
    for (const c of mine) {
      expect(tableIds("lake").has(c.item)).toBe(true);
      expect([c.x, c.y]).toEqual([0.5, 200.5]); // the cast tile's centre, in front of the fisher
    }
    const slots = G.readSlots(w, p);
    let landed = 0;
    for (let i = 0; i < slots.slotCount; i++) if (tableIds("lake").has(slots.item(i))) landed += slots.count(i);
    expect(mine.reduce((a, c) => a + c.count, 0)).toBe(landed); // one event per catch, counts agree with the bag
  });

  it("a spring lake fisher lands the spring-only crappie through the real machine", () => {
    const w = fishWorld();
    setSeason(w, 3); // spring
    const p = G.spawnPlayer(w, { x: -0.5, y: 200.5 });
    rodInHand(w, p);
    w.setField(p, Transform, "facing", 0);
    G.setIntent(w, p, { action: G.IntentAction.Fish });
    steps(w, 2400);
    const slots = G.readSlots(w, p);
    let crappie = 0;
    for (let i = 0; i < slots.slotCount; i++) {
      if (slots.item(i) === d.itemId("spring_crappie")) crappie += slots.count(i);
      else if (slots.item(i) && slots.item(i) !== d.itemId("fishing_rod")) expect(tableIds("lake").has(slots.item(i)), `item ${slots.item(i)}`).toBe(true);
    }
    expect(crappie).toBeGreaterThan(0);
  });
});

// ---- bots (ADR-807) land the new species through the same tables ---------------

const NEW_IDS = new Set(NEW_KEYS.map((k) => d.itemId(k)));
let nid2 = 26000;
const reg2 = G.registerGameplayCommands(new CommandRegistry());
function botWorld() {
  const w = makeWorld();
  installPermissions(w);
  w.setResource(G.TerrainRes, { tileAt: (tx: number) => (tx >= 0 && tx < 20 ? 1 : 3), heightAt: () => 0 });
  setSeason(w, 3); // spring: the crappie is in the lake table
  return w;
}
function bagOf(w: World, p: Entity): Map<number, number> {
  const slots = G.readSlots(w, p); const out = new Map<number, number>();
  for (let i = 0; i < slots.slotCount; i++) if (slots.item(i)) out.set(slots.item(i), (out.get(slots.item(i)) ?? 0) + slots.count(i));
  return out;
}

describe("ADR-808 bots fish the expanded tables", () => {
  it("a hungry bot fishing a spring lake lands a new species (and only lake-table fish)", () => {
    const w = botWorld();
    const bot = spawnLearned(w, { x: 24.5, y: 5.5, maxWeight: 0, clientId: 61 });
    if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    if (w.has(bot, PlayerId)) w.set(bot, PlayerId, { id: 61 }); else w.add(bot, PlayerId, { id: 61 });
    if (!w.has(bot, NetId)) w.add(bot, NetId, { id: ++nid2 });
    G.ensureWorker(w, bot);
    const a: Agent = G.makeAgent(G.makeAgentIdentity(3, 9, "bot_gatherer"), 1);
    a.bb.set("selfEntity", bot); a.imperfect.idlePauseChance = 0;
    G.addItem(w, bot, d.itemId("fishing_rod"), 1);
    w.set(bot, G.Survival, { hunger: 40, thirst: 100 });
    const ctl = G.survivorController({ seed: 1 }); ctl.add(a);
    const home = { x: 24.5, y: 5.5 };
    let sawNew = false;
    for (let i = 0; i < 8000 && !sawNew; i++) {
      const o = ctl.tick(w.tick, () => G.buildAgentView(w, bot, a, home))!.get(a)! as AgentOutput & { commands?: { type: string; payload: Record<string, number> }[] };
      for (const c of o.commands ?? []) { const def = G.GAMEPLAY_COMMANDS.find(([dd]) => dd.name === c.type)?.[0]; if (def) G.queueCommand(w, bot, reg2, reg2.make(def as never, c.payload as never)); }
      let bits = 0; const len = Math.hypot(o.moveX, o.moveY);
      if (len > 1e-6) { if (o.moveX > 0.38 * len) bits |= G.GameplayActions.MoveRight; else if (o.moveX < -0.38 * len) bits |= G.GameplayActions.MoveLeft; if (o.moveY > 0.38 * len) bits |= G.GameplayActions.MoveDown; else if (o.moveY < -0.38 * len) bits |= G.GameplayActions.MoveUp; }
      G.applyMovementInput(w, bot, bits, DT);
      steps(w, 1);
      if (i % 200 === 199) w.set(bot, G.Survival, { hunger: 40, thirst: 100 });
      const bag = bagOf(w, bot);
      for (const id of bag.keys()) if (NEW_IDS.has(id)) sawNew = true;
    }
    expect(sawNew).toBe(true);
    for (const id of bagOf(w, bot).keys()) if (id !== d.itemId("fishing_rod")) expect(tableIds("lake").has(id), `item ${id}`).toBe(true);
  });
});
