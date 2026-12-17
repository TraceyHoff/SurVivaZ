// ADR-252: AI humans live on the authoritative world (DirectClient bots): build campfire -> storage box -> workbench in order,
// one container action per think tick, never walk through structures (ADR-215), stable distinct looks (ADR-245).
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { Appearance, Transform, setTimeOfDay, type CosmeticCatalogLike, type Entity } from "@engine/core";
import { MemoryWorldStore } from "@engine/persist";
import { AbandonedKind, AbandonedSite, BASE_SLOTS, Health, StanceMode, setSpawnPoints, spawnZombie, Inventory, aiMemoryOf, TerrainRes, drainAbandonedStamps, sitePadOk, stampAbandonedSite, structures, EdgeSide, ContainerClosed, ContainerOpened, PiecePlaced, Stance, Worker, addItem, ensureWorker, gameplayDefs, grantSkillUnlocks, movementBlocked, pieceCost, isBaseStoragePiece } from "@engine/gameplay";
import { loadServerCatalog } from "@engine/server";
import { createLocalServer, type LocalServer } from "../src/local.js";

// Promise.resolve() only drains microtasks; it starves Vitest's worker RPC timers
// during thousands of authoritative ticks. Yield a real event-loop turn in short chunks.
async function pump(local: LocalServer, i: number): Promise<void> {
  local.pump(50);
  if (i % 20 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  else await Promise.resolve();
}
const KEYS = ["campfire", "basic_storage_box", "workbench"] as const;
// ADR-803 (supersedes the 673 hire gate): settling is ruin-anchored — a bot settles only
// by claiming an abandoned structure, and new pieces go on the claimed parcel; the old
// empty-land homestead start this fixture used is retired for every bot. Ruins keep a
// 96-tile clear of every player spawn point (ADR-623), so no claimable ruin can exist
// inside the claim scan (24 tiles) of a spawn-anchored home. Each settling bot therefore
// starts its life at a home out in the country (past HOME_MAX_DIST its home anchor
// re-reads as where it lives): teleport it out, pre-roll 200 ticks so the country chunks
// generate, and stamp an intact shed inside its claim scan. The homes are single
// verified spots, not a search — teleporting a bot around candidate sites lets it live
// a whole life at each (home anchors follow it, node memory pollutes, walls get crossed)
// — both on gentle ground (the parcel ladder after the claim includes earthworks: a
// raised pad / a dug pit, and rough country stalls the dig). A worldgen change should
// fail loudly here, not time out below.
//   bot0 (spawn 353,-101): offset (-150,+50) — the ADR-203 country, claim + fire verified.
//   bot1 (spawn 1143,-700): offset (-110,-110) — fully gentle ground (walk share 1.00).
const COUNTRY_HOMES: Readonly<Record<number, readonly [number, number]>> = { 0: [-150, 50], 1: [-110, -110] };
async function settleCountryBot(local: LocalServer, e: Entity, botIndex: number): Promise<void> {
  const W = local.game.world; const off = COUNTRY_HOMES[botIndex]; if (!off) return; // no verified home: the bot stays at its spawn
  const t0 = W.get(e, Transform)!; const hx = Math.floor(t0.x) + off[0], hy = Math.floor(t0.y) + off[1];
  W.set(e, Transform, { x: hx, y: hy, z: 0 });
  for (let i = 0; i < 200; i++) await pump(local, i);
  const res = stampAbandonedSite(W, hx + 8, hy + 3, { kind: AbandonedKind.Shed, rot: 0, ruin: 0, tier: 1 });
  if (!sitePadOk(W, hx + 8, hy + 3, 3, 3) || res.skipped) throw new Error(`adr252 fixture: bot${botIndex}'s verified country home no longer stamps (padOk=${sitePadOk(W, hx + 8, hy + 3, 3, 3)} skipped=${res.skipped}) — re-survey the site`);
  drainAbandonedStamps(W);
}
let local: LocalServer; let cat: CosmeticCatalogLike;
const initialLooks = new Map<number, unknown>();
const built = new Map<number, string[]>(); const cOps = new Map<string, number>(); const crossings: string[] = []; let opens = 0; const stances = new Set<number>();

describe("ADR-252 AI humans live", () => {
  beforeAll(async () => {
    cat = (await loadServerCatalog(() => {}))!;
    local = await createLocalServer({ store: new MemoryWorldStore(), seed: 11, bots: 3, maxBots: 3, population: false, catalog: cat, aiSpawn: "starters" });
    const W = local.game.world; const d = gameplayDefs(W); setTimeOfDay(W, 8);
    const bots = local.bots.map((b) => local.game.players.get(b.client.clientId)!.entity);
    // ADR-803: each bot starts at a country home with a claimable ruin beside it (see
    // settleCountryBot); it claims the ruin, and the ladder below runs on the parcel.
    for (const [bi, e] of bots.entries()) await settleCountryBot(local, e as Entity, bi);
    // ADR-673: settling is hired-only — these bots work for a fixture employer anchored at
    // each bot's country home, so the building / storing / sleeping lives below are the hired path.
    for (const e of bots) { const t = W.get(e, Transform)!; ensureWorker(W, e); W.setField(e, Worker, "owner", 9001); W.setField(e, Worker, "homeX", t.x); W.setField(e, Worker, "homeY", t.y); }
    const iid = (k: string) => [...d.items.values()].find((i) => i.key === k)!.id;
    for (const e of bots) {
      initialLooks.set(e, W.get(e, Appearance));
      // ADR-310: the Claim Flag's materials too (it is planted before the campfire)
      grantSkillUnlocks(W, e); addItem(W, e, iid("stone_axe"), 1); addItem(W, e, iid("stone_pickaxe"), 1);
      for (const k of ["claim_totem", ...KEYS]) { const def = [...d.pieces.values()].find((p) => p.key === k)!; for (const c of pieceCost(d, def, def.fixedTier)) addItem(W, e, c.item, c.count); }
      addItem(W, e, iid("wood"), 30); addItem(W, e, iid("stone"), 40);
    }
    const isBot = new Set<number>(bots as number[]);
    W.events.on(PiecePlaced as never, (ev: { builder: number; type: number }) => {
      if (!isBot.has(ev.builder)) return; const def = d.pieces.get(ev.type); const k = def?.key ?? "?";
      const kk = k === "campfire" || k === "workbench" ? k : isBaseStoragePiece(def) ? "basic_storage_box" : k;
      let a = built.get(ev.builder); if (!a) built.set(ev.builder, (a = [])); a.push(kk);
    });
    const cop = (ev: { entity: number }) => { if (!isBot.has(ev.entity)) return; const k = `${ev.entity}@${W.tick}`; cOps.set(k, (cOps.get(k) ?? 0) + 1); };
    W.events.on(ContainerOpened as never, (ev: { entity: number }) => { opens++; cop(ev); }); W.events.on(ContainerClosed as never, cop);
    const prev = new Map<number, { x: number; y: number; z: number }>();
    for (let i = 0; i < 3000; i++) {
      await pump(local, i);
      for (const e of bots) {
        const t = W.get(e as Entity, Transform); if (!t) continue; const p = prev.get(e as number); prev.set(e as number, { x: t.x, y: t.y, z: t.z ?? 0 });
        const m = W.getField(e as Entity, Stance, "mode"); if (m !== undefined) stances.add(m);
        if (!p || Math.hypot(t.x - p.x, t.y - p.y) > 1.5 || Math.abs(t.z ?? 0) > 0.3 || Math.abs(p.z) > 0.3) continue; // respawn / decks: ground walkers only
        if (movementBlocked(W, p.x, p.y, t.x, t.y, 0)) crossings.push(`${e}@${W.tick}: ${p.x.toFixed(2)},${p.y.toFixed(2)} -> ${t.x.toFixed(2)},${t.y.toFixed(2)}`);
      }
      if (i >= 200 && opens > 0 && [...built.values()].some((seq) => KEYS.every((k) => seq.includes(k)))) break;
    }
  }, 180_000);
  afterAll(async () => { await local?.stop(); });

  it("bots build in the ADR-250 order: campfire, then a storage box, then the workbench", () => {
    let full = 0;
    for (const seq of built.values()) {
      const idx = KEYS.map((k) => seq.indexOf(k)).filter((i) => i >= 0);
      expect(idx).toEqual([...idx].sort((a, b) => a - b)); // first of each in ladder order
      const present = KEYS.filter((k) => seq.includes(k)); expect(KEYS.slice(0, present.length)).toEqual(present); // no skipping
      if (present.length === 3) full++;
    }
    expect(full).toBeGreaterThan(0);
  });
  it("container work is one action per think tick (never open + close in the same tick)", () => {
    expect(opens).toBeGreaterThan(0); // they do store (ADR-250 API through the validated container commands)
    for (const n of cOps.values()) expect(n).toBe(1);
  });
  it("bots never step through walls / pieces (ADR-215 collision holds for AI humans)", () => {
    expect(crossings).toEqual([]);
  });
  it("every bot wears a valid, stable ADR-245 look", () => {
    const W = local.game.world; const looks = local.bots.map((b) => W.get(local.game.players.get(b.client.clientId)!.entity, Appearance));
    expect(looks).toHaveLength(3);
    for (const [i, a] of looks.entries()) {
      expect(a).toBeDefined(); expect(a!.skinTone).toBeLessThan(cat.skinTones.length);
      const e = local.game.players.get(local.bots[i]!.client.clientId)!.entity;
      expect(a).toEqual(initialLooks.get(e));
    }
  });
});

describe("ADR-252 AI humans live: base, bed sleep (ADR-244), defence with block", () => {
  const completedEarthworks = new Set<string>();
  const modes = new Map<string, number>(); const pieces = new Map<number, Set<string>>(); let sleptInBed = 0; let movedAsleep = 0; let zDead = false; let botAlive = true;
  beforeAll(async () => {
    const l = await createLocalServer({ store: new MemoryWorldStore(), seed: 11, bots: 2, maxBots: 2, population: false, aiSpawn: "starters" }); // ADR-325: fixed starter placement (the fight arena is a starter point)
    try {
      const W = l.game.world; const d = gameplayDefs(W); setTimeOfDay(W, 8);
      const bots = l.bots.map((b) => l.game.players.get(b.client.clientId)!.entity);
    // ADR-803: each bot starts at a country home with a claimable ruin beside it (see
    // settleCountryBot); it claims the ruin, and the base below is built on the parcel.
    for (const [bi, e] of bots.entries()) await settleCountryBot(l, e as Entity, bi);
    // ADR-673: settling is hired-only — these bots work for a fixture employer anchored at
    // each bot's country home, so the building / storing / sleeping lives below are the hired path.
    for (const e of bots) { const t = W.get(e, Transform)!; ensureWorker(W, e); W.setField(e, Worker, "owner", 9001); W.setField(e, Worker, "homeX", t.x); W.setField(e, Worker, "homeY", t.y); }
      const iid = (k: string) => [...d.items.values()].find((i) => i.key === k)!.id; const pc = (k: string) => [...d.pieces.values()].find((p) => p.key === k)!;
      // ADR-803: the preload lands in two phases. Phase one is tools + the claim flag's
      // materials only, and the fixture waits for both ruins to be claimed before the
      // ladder materials arrive: the full one-shot preload fills all 16 pack slots, and
      // a full pack junk-drops what the active plan does not use — the flag's dye is not
      // a ladder item, so it was dropped and the claim starved before it began. A real
      // bot never spawns holding a whole house; it claims first, then stocks up.
      for (const e of bots) { // a head start (skills + materials) so the ladder reaches the bed quickly; everything else is the bots' own doing
        // ADR-266: this fixture preloads the entire new terrain stage too; capacity refusal has focused coverage.
        W.set(e, Inventory, { maxWeight: 0 });
        grantSkillUnlocks(W, e); addItem(W, e, iid("stone_axe"), 1); addItem(W, e, iid("stone_pickaxe"), 1);
        addItem(W, e, iid("stone_shovel"), 1); addItem(W, e, iid("sticks"), 6);
        for (const c of pieceCost(d, pc("claim_totem"), pc("claim_totem").fixedTier)) addItem(W, e, c.item, c.count); // ADR-673: the hired ladder is flag-first — the claim totem's materials ride along, as in the first suite
      }
      for (let i = 0; i < 1800; i++) { // both flags down + sites reclaimed before the stock-up
        await pump(l, i);
        if ([...W.query([AbandonedSite])].every((s) => (W.getField(s, AbandonedSite, "claimed") ?? 0) === 1)) break;
      }
      for (const e of bots) {
        addItem(W, e, iid("wood"), 10); addItem(W, e, iid("stone"), 4);
        for (const k of ["campfire", "basic_storage_box", "workbench", "bed", "campfire"]) for (const c of pieceCost(d, pc(k), pc(k).fixedTier)) addItem(W, e, c.item, c.count);
        for (const sl of BASE_SLOTS) for (const c of pieceCost(d, pc(sl.key), sl.tier ?? 0)) addItem(W, e, c.item, c.count);
        addItem(W, e, iid("wood"), 60); addItem(W, e, iid("stone"), 40);
      }
      W.events.on(PiecePlaced as never, (ev: { builder: number; type: number }) => { let s = pieces.get(ev.builder); if (!s) pieces.set(ev.builder, (s = new Set())); s.add(d.pieces.get(ev.type)?.key ?? "?"); });
      const prev = new Map<number, string>(); let z: Entity | undefined;
      const baseKeys = ["foundation", "wall_corner_outer", "wall_doorway", "door", "roof_flat", "bed"];
      let nightAt: number | undefined; let fightAt: number | undefined;
      for (let i = 0; i < 5200 && !zDead; i++) {
        // The finite earthworks stage precedes the existing shelter; keep the total 5200-tick bound.
        if (nightAt === undefined && (i === 3600 || bots.every((e) => baseKeys.every((k) => pieces.get(e)?.has(k))))) {
          nightAt = i; setTimeOfDay(W, 23);
        }
        if (nightAt !== undefined && fightAt === undefined && (i - nightAt >= 1000 || (sleptInBed > 500 && (modes.get(`night:${StanceMode.Sleep}`) ?? 0) > 500))) {
          fightAt = i;
          // This controlled combat encounter must not inherit Task 33's spawn sanctuary.
          // Otherwise the zombie correctly leaves the sleeping new arrivals alone forever.
          setSpawnPoints(W, []);
          // Isolate defence from navigation around the just-built stations: use an
          // unoccupied clear spawn patch, keeping the sleeper's stance until threatened.
          const fighter = bots[0]!;
          // ADR-315: bases now sit a whole claim apart, so a base can land beside any fixed spawn point; use the
          // spawn point farthest from every bot base (the clear patch this fixture always meant).
          const homes = l.bots.map((b) => aiMemoryOf(b.agent).base).filter((b): b is { x: number; y: number } => !!b);
          const clear = (p: { x: number; y: number }) => Math.min(Infinity, ...homes.map((h) => Math.hypot(h.x - p.x, h.y - p.y)));
          const arena = [...l.game.spawnPoints].sort((a, b) => clear(b) - clear(a))[0]!;
          prev.delete(fighter); // the fixture teleport is not motion while asleep
          W.set(fighter, Transform, { x: arena.x, y: arena.y, z: 0 });
          W.setField(fighter, Stance, "bedNetId", 0);
          z = spawnZombie(W, [...d.zombies.values()][0]!.id, arena.x + 1, arena.y);
        }
        await pump(l, i);
        for (const bot of l.bots) {
          const earth = aiMemoryOf(bot.agent).earth; if (!earth?.done || earth.abandoned || completedEarthworks.has(earth.kind)) continue;
          const terrain = W.resource(TerrainRes);
          if ([0,1].every(dy => [0,1].every(dx => terrain.heightAt(earth.x+dx,earth.y+dy) === earth.height)) && structures(W).ladder(earth.x,earth.y+2,EdgeSide.North)) completedEarthworks.add(earth.kind);
        }
        const phase = fightAt !== undefined ? "fight" : nightAt !== undefined ? "night" : "day";
        for (const e of bots) {
          const m = W.getField(e as Entity, Stance, "mode") ?? 0; const k = `${phase}:${m}`; modes.set(k, (modes.get(k) ?? 0) + 1);
          const t = W.get(e as Entity, Transform)!; const pos = `${t.x.toFixed(3)},${t.y.toFixed(3)}`;
          if (m === StanceMode.Sleep) { if ((W.getField(e as Entity, Stance, "bedNetId") ?? 0) !== 0) sleptInBed++; if (prev.get(e as number)?.startsWith("S") && prev.get(e as number) !== `S${pos}`) movedAsleep++; prev.set(e as number, `S${pos}`); } else prev.set(e as number, pos);
        }
        if (z !== undefined && i % 10 === 0) { zDead = !W.has(z, Health) || (W.getField(z, Health, "hp") ?? 0) <= 0; botAlive = (W.getField(bots[0] as Entity, Health, "hp") ?? 0) > 0; }
      }
    } finally { await l.stop(); }
  }, 240_000);
  it("bots autonomously finish both a raised pad and underground room with entrance ladders", () => {
    expect(completedEarthworks).toEqual(new Set(["pad", "pit"]));
  });
  it("bots build the 2x2 base, the hearth and a bed", () => {
    expect(pieces.size).toBe(2);
    for (const s of pieces.values()) for (const k of ["foundation", "wall_corner_outer", "wall_doorway", "door", "roof_flat", "bed"]) expect(s.has(k), k).toBe(true);
  });
  it("at night they lie down in their bed (Sleep stance bound to a bed) and keep still while asleep", () => {
    expect(modes.get(`night:${StanceMode.Sleep}`) ?? 0).toBeGreaterThan(500); expect(sleptInBed).toBeGreaterThan(500); expect(movedAsleep).toBe(0);
  });
  it("a nearby zombie: the bot wakes, blocks between strikes and kills it", () => {
    expect(modes.get(`fight:${StanceMode.Block}`) ?? 0).toBeGreaterThan(0); expect(zDead).toBe(true); expect(botAlive).toBe(true);
  });
});
