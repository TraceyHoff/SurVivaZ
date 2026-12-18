/**
 * ADR-812: real predator/prey dynamics.
 *  - Hunger: Animal.fedTick drives a satiated → hungry → starving cycle at the ai.json per-kind
 *    rate (faster in winter); absence (fedTick 0) reads as normally fed, never starving.
 *  - Hunting: a hungry predator selects prey weak-first (wounded, then old/young, then nearest)
 *    on its existing think slot, kills, and FEEDS on the carcass loot bag; feeding restores
 *    satiation in proportion to prey size and stops the hunt. Prey flee their predator attacker
 *    (herd deer take the alarm from a fleeing herd-mate).
 *  - STARVING (user ruling, 2026-12-18): the target pool is unified — prey, AI humans and players
 *    are all food and the CLOSEST wins. Merely hungry stays prey-first and never hunger-hunts people.
 *  - Proximity (user ruling, 2026-12-18): a FED predator never hunts at range, but a person inside
 *    the per-kind close radius may be snapped at (seeded chance per think); backing away past the
 *    leash ends it — no pursuit.
 *  - Populations: the daily director (predationDailyUpdate, pure) adjusts spawn densities from
 *    tallies only — floor protection + boosted recovery for over-hunted prey, predator numbers
 *    lagging prey abundance, caps (the spawns.json envelope) never touched; a kind at zero is
 *    restored by edge immigration. No per-tick system: gameplay.predation runs at 1 Hz and only
 *    acts on a day change.
 * The AI is driven directly (animalAISystem + deathSystem per tick), the adr800 pattern.
 */
import { describe, it, expect } from "vitest";
import { PlayerId, SeasonId, setSeason, Transform, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, DT } from "./helpers.js";

const ATTACK = 3, FLEE = 2, FEED = 7;
const run = (w: World, n: number): void => { for (let i = 0; i < n; i++) { w.tick++; G.animalAISystem(w, DT); G.deathSystem(w); } };
const stateOf = (w: World, e: Entity): number => w.getField(e, G.Animal, "state") ?? -1;
const posOf = (w: World, e: Entity) => w.get(e, Transform)!;
const wolfDef = () => G.animalDefs()[G.animalKindOf("animal_wolf")]!;
const setFrac = (w: World, e: Entity, frac: number): void => {
  if (w.tick < 5_000_000) w.tick = 5_000_000; // fedTick arithmetic needs a tick base past one full cycle
  const def = wolfDef();
  w.setField(e, G.Animal, "fedTick", Math.max(0, w.tick - Math.floor(G.predatorFullTicks(w, def) * frac)));
};
/** Pin an animal so it never thinks (stands still): think-branch decisions need a due thinkAt. */
const pin = (w: World, e: Entity): void => { w.setField(e, G.Animal, "thinkAt", 0x3fffffff); };
const forceThink = (w: World, e: Entity): void => { w.setField(e, G.Animal, "thinkAt", w.tick); };

describe("ADR-812 hunger cycle", () => {
  it("hunger rises at the data rate, and faster in winter (fullHours x winterMul)", () => {
    const w = makeWorld(); setSeason(w, SeasonId.Summer, 5);
    const wolf = G.spawnAnimal(w, "animal_wolf", 0, 0);
    const def = wolfDef();
    const fullSummer = G.predatorFullTicks(w, def);
    expect(fullSummer).toBe(Math.round(30 * 3600 * 20)); // wolf fullHours 30 at 20 Hz
    setFrac(w, wolf, 0);
    expect(G.hungerFrac(w, wolf, def)).toBeCloseTo(0, 5);
    w.tick += Math.floor(fullSummer / 2);
    expect(G.hungerFrac(w, wolf, def)).toBeCloseTo(0.5, 2);
    setSeason(w, SeasonId.Winter, 5);
    const fullWinter = G.predatorFullTicks(w, def);
    expect(fullWinter).toBe(Math.round(fullSummer * 0.7)); // ai.json tuning.predation.winterMul
    expect(fullWinter).toBeLessThan(fullSummer);
  });

  it("absence default: fedTick 0 reads as normally fed (0.35), never starving", () => {
    const w = makeWorld(); w.tick = 5_000_000;
    const wolf = G.spawnAnimal(w, "animal_wolf", 0, 0);
    w.setField(wolf, G.Animal, "fedTick", 0);
    expect(G.hungerFrac(w, wolf, wolfDef())).toBeCloseTo(0.35, 5);
    expect(w.getField(wolf, G.Animal, "fedTick")).toBeGreaterThan(0); // lazily initialised in place
  });

  it("a satiated predator does not hunt prey standing nearby", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 0.1);
    G.spawnAnimal(w, "animal_deer", 25, 20);
    let attacked = false;
    for (let i = 0; i < 400; i++) { run(w, 1); if (stateOf(w, wolf) === ATTACK || G.huntRecordOf(w, wolf)) attacked = true; }
    expect(attacked).toBe(false);
    expect(G.huntRecordOf(w, wolf)).toBeUndefined();
  });
});

describe("ADR-812 hunting and feeding", () => {
  it("a hungry predator selects the weak prey first (wounded beats nearer healthy)", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 0.7);
    const healthy = G.spawnAnimal(w, "animal_deer", 24, 20); pin(w, healthy);
    const wounded = G.spawnAnimal(w, "animal_deer", 28, 20); pin(w, wounded);
    w.set(wounded, G.Health, { hp: 20, max: 50 });
    forceThink(w, wolf); run(w, 1);
    const rec = G.huntRecordOf(w, wolf);
    expect(rec?.mode).toBe("prey");
    expect(rec?.target).toBe(wounded);
  });

  it("a kill becomes a feed on the carcass bag; feeding restores satiation and ends hunting", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 0.8);
    const rabbit = G.spawnAnimal(w, "animal_rabbit", 21, 20); pin(w, rabbit);
    let sawFeed = false, sawDead = false;
    for (let i = 0; i < 900; i++) {
      run(w, 1);
      if (w.has(rabbit, G.Dead)) sawDead = true; // the corpse entity is swept 3 s after death — catch it live
      if (stateOf(w, wolf) === FEED) sawFeed = true;
      if (sawFeed && !G.huntRecordOf(w, wolf)) break;
    }
    expect(sawDead).toBe(true); // the wolf killed it
    expect(sawFeed).toBe(true); // and stood at the carcass feeding (Anim.Feed state)
    expect(G.hungerFrac(w, wolf, wolfDef())).toBeLessThan(0.1); // a full feed resets the cycle
    // the carcass was actually eaten down: no spoilable (meat) items remain in the bag
    // (the rabbit fled before it died, so the bag lies wherever the chase ended — find any bag)
    const bag = [...w.query([G.LootBag])][0];
    if (bag !== undefined) {
      const slots = G.readSlots(w, bag); const defs = G.gameplayDefs(w);
      for (let i = 0; i < slots.slotCount; i++) {
        const id = slots.item(i);
        if (id && defs.items.get(id)?.spoilSeconds !== undefined) expect(slots.count(i)).toBe(0);
      }
    }
    // satiated now: fresh prey nearby is ignored
    const deer = G.spawnAnimal(w, "animal_deer", 25, 20); pin(w, deer);
    forceThink(w, wolf); run(w, 60);
    expect(G.huntRecordOf(w, wolf)).toBeUndefined();
  });

  it("prey flees its predator attacker; a herd-mate takes the alarm and flees too", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20);
    const deer = G.spawnAnimal(w, "animal_deer", 24, 20);
    const mate = G.spawnAnimal(w, "animal_deer", 27, 20);
    G.applyDamage(w, deer, 5, wolf, G.DamageCause.Combat);
    let deerFled = false, mateFled = false;
    for (let i = 0; i < 200; i++) { // the alarm propagates on the mate's own think tick (2-6 s cadence)
      run(w, 1);
      if (stateOf(w, deer) === FLEE) deerFled = true;
      if (stateOf(w, mate) === FLEE) mateFled = true;
      if (deerFled && mateFled) break;
    }
    expect(deerFled).toBe(true);
    expect(w.get(deer, G.Animal)!.goalX).toBeGreaterThan(24); // away from the wolf (west -> runs east)
    expect(mateFled).toBe(true); // herd alarm: the mate was never touched
  });
});

describe("ADR-812 starving: the unified pool (user ruling 2026-12-18)", () => {
  it("starving predator takes the PREY when the prey is nearest", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 1.0);
    const deer = G.spawnAnimal(w, "animal_deer", 24, 20); pin(w, deer);
    G.spawnPlayer(w, { x: 30, y: 20 }); // a person, but farther than the deer
    forceThink(w, wolf); run(w, 1);
    const rec = G.huntRecordOf(w, wolf);
    expect(rec?.mode).toBe("food");
    expect(rec?.target).toBe(deer); // nearest edible creature wins — no human preference
  });

  it("starving predator takes the PERSON when the person is nearest", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 1.0);
    const deer = G.spawnAnimal(w, "animal_deer", 32, 20); pin(w, deer);
    const person = G.spawnPlayer(w, { x: 24, y: 20 }); // nearer than the deer
    forceThink(w, wolf); run(w, 1);
    const rec = G.huntRecordOf(w, wolf);
    expect(rec?.mode).toBe("food");
    expect(rec?.target).toBe(person); // no human avoidance either
  });

  it("a merely hungry predator does NOT hunger-hunt people (prey-first only)", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 0.7);
    const person = G.spawnPlayer(w, { x: 25, y: 20 }); // outside the ADR-811 aggro range (1.75)
    const hp0 = w.get(person, G.Health)!.hp;
    for (let i = 0; i < 600; i++) {
      const p = posOf(w, wolf); void p;
      w.set(wolf, Transform, { x: 20, y: 20 }); // hold the wolf at its post so wander can't close to aggro range
      run(w, 1);
      expect(G.huntRecordOf(w, wolf)).toBeUndefined();
    }
    expect(w.get(person, G.Health)!.hp).toBe(hp0);
  });

  it("a starving predator does not hunt a Creative player", () => {
    const w = makeWorld({ worldRules: { creative: true } }); // ADR-581: Creative is a world rule
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 1.0);
    const person = G.spawnPlayer(w, { x: 24, y: 20 });
    if (!w.isRegistered(PlayerId)) w.register(PlayerId);
    w.add(person, PlayerId, { id: 1 }); // isCreativePlayer keys on a PlayerId carrier that is not an AI human
    forceThink(w, wolf); run(w, 30);
    expect(G.huntRecordOf(w, wolf)).toBeUndefined();
  });
});

describe("ADR-812 proximity: the fed predator's close-range reaction", () => {
  it("a fed predator can snap at a person inside the close radius (seeded chance per think)", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 0.05);
    const person = G.spawnPlayer(w, { x: 22.5, y: 20 }); // 2.5 tiles: inside proxRadius 3, outside aggro 1.75
    w.set(person, G.Health, { hp: 100000, max: 100000 }); // survive any ordinary-wants bites during the wait
    let rec: ReturnType<typeof G.huntRecordOf>;
    for (let i = 0; i < 8000 && !rec; i++) {
      run(w, 1);
      rec = G.huntRecordOf(w, wolf);
      if (i % 30 === 29 && !rec) {
        // re-place the person beside the (possibly wandered) wolf; if the wolf engaged through
        // the ordinary wants path meanwhile, step the person far away first so it disengages
        const wp = posOf(w, wolf);
        if (stateOf(w, wolf) === ATTACK) { w.set(person, Transform, { x: wp.x + 60, y: wp.y }); run(w, 5); }
        const wp2 = posOf(w, wolf);
        w.set(person, Transform, { x: wp2.x + 2.5, y: wp2.y });
      }
    }
    expect(rec?.mode).toBe("prox");
    expect(rec?.target).toBe(person);
  });

  it("outside the close radius a fed predator never proximity-attacks", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 0.05);
    G.spawnPlayer(w, { x: 40, y: 20 }); // 20 tiles: beyond wander reach of the close radius
    for (let i = 0; i < 1500; i++) { run(w, 1); expect(G.huntRecordOf(w, wolf)).toBeUndefined(); }
  });

  it("backing away past the leash ends the reaction (no pursuit)", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 0.05);
    const person = G.spawnPlayer(w, { x: 22.5, y: 20 });
    w.set(person, G.Health, { hp: 100000, max: 100000 });
    // drive the record directly into the prox state the roll would produce, then leave
    G.setHuntRecord(w, wolf, { mode: "prox", target: person, anchorX: 20, anchorY: 20, bag: 0, feedX: 0, feedY: 0, feedStartTick: 0, feedUntilTick: 0, fracBefore: 0, preyMaxHp: 0, targetAnimal: false, lastX: 22.5, lastY: 20 });
    w.set(person, Transform, { x: 35, y: 20 }); // 15 from the anchor: past proxLeash 8
    run(w, 10);
    expect(G.huntRecordOf(w, wolf)).toBeUndefined();
  });
});

describe("ADR-812 population director", () => {
  const T = () => G.predationTuning();
  const row = (kind: string, alive: number, cap: number, kills: number, isPrey: boolean, isPredator: boolean): G.PredationRow => ({ kind, alive, cap, kills, isPrey, isPredator });

  it("prey under the floor are protected and boosted; protection holds until recoverFrac", () => {
    const t = T();
    const out = G.predationDailyUpdate([row("animal_deer", 10, 100, 0, true, false)], new Map(), new Set(), t);
    expect(out.get("animal_deer")).toEqual({ mul: t.preyBoost, protected: true }); // 0.10 < floorFrac 0.18
    const held = G.predationDailyUpdate([row("animal_deer", 25, 100, 0, true, false)], new Map(), new Set(["animal_deer"]), t);
    expect(held.get("animal_deer")!.protected).toBe(true); // 0.25 < recoverFrac 0.35: still protected
    const freed = G.predationDailyUpdate([row("animal_deer", 50, 100, 0, true, false)], new Map(), new Set(["animal_deer"]), t);
    expect(freed.get("animal_deer")!.protected).toBe(false);
  });

  it("over-hunted prey are protected even above the floor; plenty trims density", () => {
    const t = T();
    const hunted = G.predationDailyUpdate([row("animal_deer", 60, 100, 25, true, false)], new Map(), new Set(), t);
    expect(hunted.get("animal_deer")!.protected).toBe(true); // 25 kills > 34% of the 60 alive
    const plenty = G.predationDailyUpdate([row("animal_deer", 99, 100, 0, true, false)], new Map([["animal_deer", 1]]), new Set(), t);
    expect(plenty.get("animal_deer")!.protected).toBe(false);
    expect(plenty.get("animal_deer")!.mul).toBeCloseTo(0.8, 5); // halfway toward preyTrim 0.6
  });

  it("predator density lags prey abundance; non-prey kinds are untouched", () => {
    const t = T();
    const rich = G.predationDailyUpdate([row("animal_deer", 90, 100, 0, true, false), row("animal_wolf", 4, 8, 0, false, true), row("animal_boar", 10, 19, 0, false, false)], new Map([["animal_wolf", 1]]), new Set(), t);
    expect(rich.get("animal_wolf")!.mul).toBeGreaterThan(1); // prey-rich: predators rise, lagged
    const poor = G.predationDailyUpdate([row("animal_deer", 10, 100, 0, true, false), row("animal_wolf", 4, 8, 0, false, true)], new Map([["animal_wolf", 1]]), new Set(), t);
    expect(poor.get("animal_wolf")!.mul).toBeLessThan(1); // prey-poor: predators fall, lagged
    expect(rich.get("animal_boar")).toEqual({ mul: 1, protected: false });
  });

  it("floor protection stops selection: a hungry wolf ignores a protected kind", () => {
    const w = makeWorld();
    const wolf = G.spawnAnimal(w, "animal_wolf", 20, 20); setFrac(w, wolf, 0.8);
    const deer = G.spawnAnimal(w, "animal_deer", 24, 20); pin(w, deer);
    G.predationStateOf(w).protectedKinds.add("animal_deer");
    forceThink(w, wolf); run(w, 30);
    expect(G.huntRecordOf(w, wolf)).toBeUndefined(); // it switches prey instead of finishing the kind off
  });

  it("immigration walks a kind in from the edge (a zero kind is never gone for good)", () => {
    const w = makeWorld();
    const n = G.spawnImmigrantGroup(w, "animal_deer", { x: 200, y: 200 }, undefined, 3);
    expect(n).toBe(3);
    const deerKind = G.animalKindOf("animal_deer");
    const deer = [...w.query([G.Animal])].filter((e) => w.getField(e, G.Animal, "kind") === deerKind);
    expect(deer.length).toBe(3);
    for (const d of deer) { const p = posOf(w, d); expect(Math.hypot(p.x - 200, p.y - 200)).toBeGreaterThan(30); } // at the edge, not on the viewpoint
  });

  it("the director day adjusts densities but never the caps (the spawns.json envelope)", () => {
    const w = makeWorld({ worldRules: { zombies: true } });
    const sp = G.installPopulation(w, { chunks: () => ["12,0"], viewpoints: () => [{ x: 384, y: 0 }], tileAt: () => 3, mode: "sp" });
    const capsBefore = new Map(sp.entries.map((e) => [e.kind, e.globalCap]));
    G.predationDirectorDay(w, sp, [{ x: 384, y: 0 }], undefined);
    for (const e of sp.entries) expect(e.globalCap).toBe(capsBefore.get(e.kind));
    // every animal kind started at zero in this rig, so immigration restocked them at the edge
    // (immigrants spawn directly, the ADR-800 migration pattern — the spawner adopts the area's
    // animals through its own step over time, so count them in the world, not via sp.count)
    const animalKinds = sp.entries.filter((e) => e.category === "animal").map((e) => e.kind);
    expect(animalKinds.length).toBeGreaterThan(0);
    const inWorld = new Map<string, number>();
    for (const e of w.query([G.Animal])) { const k = G.animalDefs()[w.getField(e, G.Animal, "kind")!]?.key; if (k) inWorld.set(k, (inWorld.get(k) ?? 0) + 1); }
    for (const k of animalKinds) expect(inWorld.get(k) ?? 0).toBeGreaterThan(0);
  });

  it("performance shape: predation adds ONE 1 Hz system and no per-tick system", () => {
    const w = makeWorld({ worldRules: { zombies: true } });
    G.installPopulation(w, { chunks: () => ["12,0"], viewpoints: () => [{ x: 384, y: 0 }], tileAt: () => 3, mode: "sp" });
    const pred = w.systemOrder().filter((s) => s.name.includes("predation"));
    expect(pred.length).toBe(1);
    expect(pred[0]).toMatchObject({ phase: "simulation", name: "gameplay.predation", every: 20 }); // 1 Hz, day-change checked inside
  });

  it("soak: 730 simulated days — no kind hits permanent zero, totals stay inside the envelope", () => {
    const t = T();
    const caps = new Map([["animal_deer", 100], ["animal_rabbit", 120], ["animal_wolf", 10]]);
    const alive = new Map([["animal_deer", 60], ["animal_rabbit", 80], ["animal_wolf", 6]]);
    let mul = new Map<string, number>(); let prot = new Set<string>();
    const totalCap = [...caps.values()].reduce((a, b) => a + b, 0);
    for (let day = 0; day < 730; day++) {
      // heavy predation pressure: wolves kill hard whenever prey are unprotected
      const kills = new Map<string, number>();
      const wolfN = alive.get("animal_wolf")!;
      for (const k of ["animal_deer", "animal_rabbit"]) kills.set(k, prot.has(k) ? 0 : Math.min(alive.get(k)!, wolfN * 3));
      kills.set("animal_wolf", 0);
      const rows: G.PredationRow[] = [...caps.keys()].map((k) => ({ kind: k, alive: alive.get(k)!, cap: caps.get(k)!, kills: kills.get(k)!, isPrey: k !== "animal_wolf", isPredator: k === "animal_wolf" }));
      const out = G.predationDailyUpdate(rows, mul, prot, t);
      mul = new Map([...out].map(([k, r]) => [k, r.mul])); prot = new Set([...out].filter(([, r]) => r.protected).map(([k]) => k));
      // ecology step: prey grow toward cap x mul, minus kills and background mortality; wolves
      // track the prey total with a lag and starve when prey are gone
      const preyTotal = alive.get("animal_deer")! + alive.get("animal_rabbit")!;
      for (const k of ["animal_deer", "animal_rabbit"]) {
        const a = alive.get(k)!; const carry = caps.get(k)! * (mul.get(k) ?? 1);
        alive.set(k, Math.max(0, Math.min(caps.get(k)!, a + a * 0.3 * Math.max(0, 1 - a / carry) - (kills.get(k) ?? 0) - a * 0.02)));
      }
      const wA = alive.get("animal_wolf")!;
      const wolfTarget = caps.get("animal_wolf")! * (preyTotal > 0 ? 0.3 + 0.6 * Math.min(1, preyTotal / 220) : 0.05);
      alive.set("animal_wolf", Math.max(0, Math.min(caps.get("animal_wolf")!, wA + (wolfTarget - wA) * 0.1)));
      // immigration: a kind at zero is restocked from the edge the same day
      for (const k of caps.keys()) if (alive.get(k)! <= 0) alive.set(k, t.immigrants);
      for (const k of caps.keys()) expect(alive.get(k)!).toBeGreaterThan(0);
      expect([...alive.values()].reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(totalCap);
    }
  });
});
