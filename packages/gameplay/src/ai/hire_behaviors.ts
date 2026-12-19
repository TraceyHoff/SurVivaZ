import { type Agent } from "@engine/core";
import { aiMemoryOf, makePlan, markAiDirty } from "./planner.js";
import { planTerrainBase } from "./terrain_base.js";
/**
 * Task 22 hired-worker behavior: a recruited AI human is a bot whose owner is a player and whose behavior is
 * driven by its assigned job. `fillHireSensors` (called from buildAgentView after fillGoalSensors) re-anchors the
 * bot on the owner's base and clears the bot's own base plan — a hired bot stops building its own campfire, stops
 * planning trips, and works the owner's base instead. ADR-673 qualifies that: hiring is also what UNLOCKS the
 * bot's own settling life (claim / own base / defences / own mount), so when the worker is idle (no job work
 * pending, needs met — the ADR-327 rule) fillHireSensors restores the own-life plan fillPlanSensors stashed.
 * Survival basics (eat / drink / flee / sleep / greet) stay
 * active: a hired worker still eats, still runs from zombies, still sleeps at the owner's base.
 *
 * Jobs (WorkerJob):
 *  - Gather   — no new behavior: the existing gather + stash behaviors, with the owner's base as home/storage.
 *  - Defend   — work_defend: hold the anchor, attack zombies near it (claim hostiles first, else any zombie
 *    within 12 tiles of the anchor). Zombies only; the bot never chases a player.
 *  - Farm     — work_farm: harvest mature crop nodes near the anchor (gather), water thirsty crops and plant
 *    seeds on tilled soil (Use on the watering-can / seed slot). Task 23: till new soil too — with seeds and a
 *    hoe (withdrawn from the owner's storage if the worker carries none), till the nearest open tile, only while
 *    every tilled plot can still be planted (empty soil < seeds carried).
 *  - Craft    — work_craft: craft the next unowned goal tool (stone_axe -> stone_pickaxe -> stone_spear, the same
 *    Task 16 purpose gate) by hand at the owner's base; output is stashed by the existing stash behavior.
 *  - Maintain — work_maintain: repair the most damaged piece near the anchor (scanBase's repair target), withdrawing
 *    the missing materials from the owner's storage first. Only when the materials are carried or stored.
 *  - idle     — work_hold: a hired bot with no job target stays near the anchor instead of wandering off.
 */
import { Transform, evalCurve, type AgentContext, type AgentOutput, type Entity, type World } from "@engine/core";
import { installSpatialIndex } from "@engine/world";
import { BuildPiece, Crop, Dead, Health, ResourceNode, Survival, Worker, WorkerJob, WorkerOrder, Worn, Zombie } from "../components.js";
import { MOUNT_BOTS } from "../mount_defs.js";
import { GameplayConfig } from "../config.js";
import { countItem, exchangeItems, readSlots } from "../inventory.js";
import { pieceCost, tribeOf } from "../building/place.js";
import { maxHpOf } from "../building/integrity.js";
import { FARMING, FARM_TOOL, FarmFail, plantableBySeed, till } from "../farming.js";
import { GOAL_CRAFTS, banNode, instantChores, isNodeBanned, stuckOn } from "./autonomy.js";
import { navReachable } from "../systems/creature_nav.js";
import { crafterIdFor } from "../economy/provenance.js";
import { containerSeq, goTo, storageTargetFor } from "./base_behaviors.js";
import { storageWithdrawActions } from "./storage_api.js";
import { scanBase } from "./planner.js";
import { nearestClaimHostile } from "../territory.js";
import { affinityOf, SOCIAL_AFFINITY, trustOf } from "./social_memory.js"; // ADR-444: remembered trust in the owner scales follow / defend; ADR-478: affinity scales the guard radius too
import { workerAnchor, workerWorkAnchor, workerOrderTarget, workerSelections, workerRecipes } from "../recruitment.js";
import { PlaceItemCmd, playerEntity } from "../pets.js";
import { GatherCmd, UseCmd } from "../input.js";
import { StationKind, type GameDefs } from "../defs.js";
import type { AgentOutputWithCommands } from "./agent_output.js";
import type { AgentWorldView, GameBehavior } from "../agents.js";

type Ctx = AgentContext<AgentWorldView>;
type Out = { moveX: number; moveY: number; aimX: number; aimY: number; actions: string[] };
const toward = (o: Out, fx: number, fy: number, tx: number, ty: number, s = 1): number => {
  const dx = tx - fx, dy = ty - fy, d = Math.hypot(dx, dy) || 1; o.moveX = (dx / d) * s; o.moveY = (dy / d) * s; o.aimX = dx / d; o.aimY = dy / d; return d;
};
const stop = (o: { moveX: number; moveY: number }): void => { o.moveX = 0; o.moveY = 0; };
const cooled = (c: Ctx, k: string, n: number): boolean => c.self.tick - c.bb.num(k, -1e9) >= n;
const step01 = { type: "step" as const, at: 0.5 };
const FARM_R = 12, DEFEND_R = 12;
/** Task 23: nearest tile centre near `anchor` the bot may till (dry run): rings out to FARM_R, scan capped so a
 * bot with no open ground does not burn the sensor tick. Tile centres sit at floor + 0.5. */
function nearestTillSpot(world: World, self: Entity, anchor: { x: number; y: number }): { x: number; y: number } | undefined {
  const cx = Math.floor(anchor.x), cy = Math.floor(anchor.y);
  let checked = 0;
  for (let r = 0; r <= FARM_R && checked < 60; r++) {
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      if (++checked > 60) return undefined;
      const x = cx + dx + 0.5, y = cy + dy + 0.5;
      if (till(world, self, x, y, true) === FarmFail.None) return { x, y };
    }
  }
  return undefined;
}

/** First unowned goal tool whose hand recipe is affordable with room for the output (Task 16 room gate). */
export function hireCraftPick(world: World, self: Entity, defs: GameDefs): number | undefined {
  const selected = workerSelections(world, self);
  if (selected.length) {
    const cursor = world.getField(self, WorkerOrder, "craftCursor") ?? 0;
    const allowed = new Set(workerRecipes(world, self).map((r) => r.id));
    for (let i = 0; i < selected.length; i++) {
      const r = defs.recipes.get(selected[(cursor + i) % selected.length]!);
      if (!r || !allowed.has(r.id) || countItem(world, self, r.output.item) > 0) continue;
      if (exchangeItems(world, self, r.ingredients, [r.output], true, crafterIdFor(world, self, r.output.item))) return r.id;
    }
    return undefined;
  }
  for (const key of GOAL_CRAFTS) {
    const item = [...defs.items.values()].find((d) => d.key === key); if (!item || countItem(world, self, item.id) > 0) continue;
    const r = [...defs.recipes.values()].find((x) => x.output.item === item.id && x.station === StationKind.None); if (!r) continue;
    if (exchangeItems(world, self, r.ingredients, [r.output], true, crafterIdFor(world, self, r.output.item))) return r.id;
  }
  return undefined;
}

/**
 * Hired-worker sensors. Runs after fillGoalSensors, so it overrides what the planner computed for the bot's own
 * base: home/base/bs become the owner's, the plan is dropped, and surplus is recomputed against the owner's
 * storage. A bot that is not hired (owner 0) is left exactly as the planner left it.
 * ADR-327: the one exception to dropping the plan is an idle hired worker's saddle-material chain (see the
 * block at the end of this function): its plan is built here, on the employer's base scan.
 */
/** Task 28 (was the hired-Farm sensor; now shared): harvest / water / plant / till around `anchor`. Returns
 * undefined when there is nothing to do. Unhired bots garden their own base with the same sensor. */
export function computeFarmSensor(world: World, self: Entity, defs: GameDefs, anchor: { x: number; y: number }, bs: ReturnType<typeof scanBase>, target?: Entity, banned?: (id: number) => boolean): AgentWorldView["farm"] {
  let slots: ReturnType<typeof readSlots> | undefined; try { slots = readSlots(world, self); } catch { slots = undefined; }
  const canSlot = slots ? slots.items.findIndex((it, i) => it && slots.counts[i] && defs.items.get(it)?.key === FARM_TOOL.wateringCan) : -1;
  const seedSlot = slots ? slots.items.findIndex((it, i) => it && slots.counts[i] && plantableBySeed(defs.items.get(it)?.key ?? "") > 0) : -1;
  const hoeId = [...defs.items.values()].find((d) => d.key === FARM_TOOL.hoe)?.id ?? 0;
  const hoeSlot = hoeId && slots ? slots.items.findIndex((it, i) => it === hoeId && slots.counts[i]) : -1;
  const seedItem = seedSlot >= 0 ? slots!.items[seedSlot]! : 0;
  const seedCount = seedItem ? countItem(world, self, seedItem) : 0;
  const cropKeys = new Set(FARMING.plantables.map((p) => p.becomes));
  /** ADR-430: every plantable's `wild` nodes too — a hired farm worker (and an unhired gardener, who shares
   *  this sensor) harvests wild plants near the anchor, not just the farmed `becomes` nodes. Yields are
   *  unchanged: a wild node still drops only its own species' seed and produce (ADR-247); the farm path
   *  just stops skipping them. `wild_garden` belongs to no plantable's `wild` list (a mixed garden, no
   *  single species' seed), so it stays a general-gather target, not a farm one. */
  const wildKeys = new Set(FARMING.plantables.flatMap((p) => p.wild));
  // ADR-385: harvest candidates in anchor distance order (nearest first); the pick
  // below takes the first one the bot can actually reach from where it stands.
  const harvestCands: { id: number; x: number; y: number; d: number }[] = [];
  let water: { id: number; x: number; y: number; slot: number; kind: "water" } | undefined; let wd = Infinity;
  let soil: { id: number; x: number; y: number; slot: number; kind: "plant" } | undefined; let sd = Infinity;
  let emptySoil = 0;
  for (const e of installSpatialIndex(world).queryRadius(anchor.x, anchor.y, FARM_R)) {
    if (target !== undefined && e !== target) continue;
    const t = world.get(e, Transform); if (!t) continue; const d = (t.x - anchor.x) ** 2 + (t.y - anchor.y) ** 2;
    if (world.has(e, ResourceNode) && (world.getField(e, ResourceNode, "amount") ?? 0) > 0) {
      const key = defs.resources.get(world.getField(e, ResourceNode, "kind")!)?.key;
      // ADR-385: a banned harvest target (farmRun banned it after getting stuck) is never
      // re-picked while the ban holds; the nearest few are collected for the reachability
      // pick below instead of taking the nearest sight unseen.
      if (key && (cropKeys.has(key) || wildKeys.has(key)) && !banned?.(e)) {
        const c = { id: e, x: t.x, y: t.y, d }; let i = harvestCands.length;
        while (i > 0 && harvestCands[i - 1]!.d > d) i--;
        if (i < 4) harvestCands.splice(i, 0, c);
        if (harvestCands.length > 4) harvestCands.length = 4;
      }
    } else if (world.has(e, Crop)) {
      const c = world.get(e, Crop)!;
      if (c.kind === 0) { emptySoil++; if (seedSlot >= 0 && d < sd) { sd = d; soil = { id: e, x: t.x, y: t.y, slot: seedSlot, kind: "plant" }; } }
      else if (c.kind > 0 && c.growth < 1 && c.waterUntilTick <= world.tick && canSlot >= 0 && d < wd) { wd = d; water = { id: e, x: t.x, y: t.y, slot: canSlot, kind: "water" }; }
    }
  }
  // Task 23: till new soil when the worker has seeds — planting existing soil comes first, and only while every
  // tilled plot can still be planted (empty soil < seeds carried), so the field never outgrows the seed stock.
  let tillTarget: { x: number; y: number; slot: number; lack?: { item: number; count: number } } | undefined;
  if (target === undefined && seedSlot >= 0 && !soil && emptySoil < seedCount && (hoeSlot >= 0 || (hoeId && (bs?.storage?.counts?.get(hoeId) ?? 0) > 0))) {
    const spot = nearestTillSpot(world, self, anchor);
    if (spot) {
      if (hoeSlot >= 0) tillTarget = { ...spot, slot: hoeSlot };
      else tillTarget = { ...spot, slot: -1, lack: { item: hoeId, count: 1 } }; // hoe is in base storage: fetch it first
    }
  }
  // ADR-385: harvest the nearest candidate the bot can actually reach from where it
  // stands. The nearest bush by anchor distance may sit across a ridge the bot cannot
  // climb (ADR-384 gate: a berry bush at +6 over the max climb of 3 froze the bot for
  // 120 s while garden kept re-picking it) — take the next-nearest reachable one
  // instead. No position to check from (no Transform) means take the nearest as before.
  let harvest: { id: number; x: number; y: number } | undefined;
  const selfT = world.get(self, Transform);
  for (const c of harvestCands) {
    if (selfT && !navReachable(world, self, selfT.x, selfT.y, c.x, c.y)) continue;
    harvest = { id: c.id, x: c.x, y: c.y };
    break;
  }
  if (harvest || water || soil || tillTarget) return { ...(harvest ? { harvest } : {}), ...(water ?? soil ? { tend: water ?? soil! } : {}), ...(tillTarget ? { till: tillTarget } : {}) };
  return undefined;
}

/** ADR-327: pending employer job work for a hired worker, from the hire sensors just set. `saddleLeaves` =
 *  the leaves / hunt of the saddle plan being considered: a gather node wanted only for those is the saddle
 *  chain itself, not job work. A Follow worker always has pending work (its duty is proximity: any saddle
 *  trip would abandon the owner), so it never runs the chain. `view.plan` here is a Maintain shelter / earth
 *  plan or nothing — a saddle plan never sits there, it is built after this check. */
function hireWorkPending(world: World, self: Entity, view: AgentWorldView, defs: GameDefs, saddleLeaves?: ReadonlySet<number>): boolean {
  const job = view.hire?.job;
  if (job === WorkerJob.Follow) return true;
  if (view.defend !== undefined || view.farm !== undefined || view.repair !== undefined) return true;
  if (view.craftRecipe !== undefined || view.hire?.supply !== undefined) return true;
  const p = view.plan;
  if (p && (p.step !== undefined || p.leaves.length > 0 || p.hunt.length > 0)) return true;
  const gn = view.gatherNode;
  if (gn?.wanted && (job === WorkerJob.Gather || job === WorkerJob.Craft)) {
    const kind = world.getField(gn.id as Entity, ResourceNode, "kind");
    const yields = kind === undefined ? [] : (defs.resources.get(kind)?.yields.map((y) => y.item) ?? []);
    if (yields.some((item) => !(saddleLeaves?.has(item) ?? false))) return true; // yields a job / food item (or an unknown node): job work
  }
  return false;
}
/** ADR-327: survival needs met for the saddle chain — the same danger thresholds ADR-323 abandons on
 *  (mount_behaviors needsLow: hp < minHp, hunger / thirst < 30, zombie within safeTiles). Kept as a twin
 *  here because hire_behaviors cannot import mount_behaviors (import cycle via autonomy). */
function hireSaddleNeedsMet(world: World, self: Entity, agent: Agent): boolean {
  const hp = world.get(self, Health); const frac = hp ? hp.hp / Math.max(1, hp.max) : 1;
  if (frac < MOUNT_BOTS.minHp) return false;
  const sv = world.get(self, Survival); if (sv && (sv.hunger < 30 || sv.thirst < 30)) return false;
  const t = world.get(self, Transform); if (!t) return false;
  const z = agent.memory.nearest("zombie", t.x, t.y, 0.3);
  return !(z && Math.hypot(t.x - z.x, t.y - z.y) < MOUNT_BOTS.safeTiles);
}
/** ADR-327: may this hired worker run the saddle chain right now (low priority: no job work, needs met)? */
function hireSaddleIdle(world: World, self: Entity, view: AgentWorldView, agent: Agent, defs: GameDefs, saddleLeaves?: ReadonlySet<number>): boolean {
  return !hireWorkPending(world, self, view, defs, saddleLeaves) && hireSaddleNeedsMet(world, self, agent);
}

/** ADR-481: the spare full liquid container a hired worker may place at the home anchor — the item id of
 * the first full container once two or more full ones are carried (one stays for drinking, so a worker
 * with a single flask never places it). Undefined when fewer than two full containers are carried. */
function spareFullContainerId(world: World, self: Entity, defs: GameDefs): number | undefined {
  let slots: ReturnType<typeof readSlots>; try { slots = readSlots(world, self); } catch { return undefined; }
  let full = 0, first = 0;
  for (let i = 0; i < slots.slotCount; i++) {
    const it = slots.item(i); if (!it || !slots.count(i)) continue;
    const sips = defs.items.get(it)?.sips ?? 0;
    if (sips > 0 && slots.durability(i) >= sips) { if (!first) first = it; full += slots.count(i); if (full >= 2) return first; }
  }
  return undefined;
}

export function fillHireSensors(world: World, self: Entity, view: AgentWorldView, agent?: Agent): void {
  if (!world.has(self, Worker)) return;
  const w = world.get(self, Worker)!;
  const cfg = world.getResource(GameplayConfig); if (!cfg) return; const defs = cfg.defs;
  // ADR-385: the farm sensor skips harvest targets farmRun banned after getting stuck on
  // them (no agent here — e.g. a bare sensor call — means no ban to consult).
  const banned = agent ? (id: number): boolean => isNodeBanned(agent.bb, id, world.tick) : undefined;
  if (w.owner === 0) {
    // Task 28: unhired bots garden their own base (the same farm sensor as a hired Farm worker, anchored on
    // their own base from fillPlanSensors) — till, plant, water and harvest for winter stores and themselves.
    const base = view.base, bs = view.bs;
    if (base && bs) { const f = computeFarmSensor(world, self, defs, base, bs, undefined, banned); if (f) view.farm = f; else delete view.farm; }
    return;
  }
  const anchor = workerWorkAnchor(world, self);
  const base = workerAnchor(world, self); // work/follow anchor is not the deposit-storage anchor
  const target = workerOrderTarget(world, self);
  const hasTarget = world.getField(self, WorkerOrder, "kind") === 2;
  delete view.defend; delete view.farm; delete view.repair;
  // ADR-444: the bot's remembered trust in its owner (0 when no agent ran the sensors) — a distrusted
  // owner gets a reluctant guard (short defend radius) and a distant follower; a trusted owner gets the
  // full radius and a close shadow. ADR-478: remembered affinity (friendship) modulates the guard the
  // same way — a friend is guarded more keenly, a grudge only up close (see defendR below).
  const ownerTrust = agent ? trustOf(agent, w.owner) : 0;
  const ownerAffinity = agent ? affinityOf(agent, w.owner) : 0;
  view.hire = { job: w.job, owner: w.owner, ax: anchor.x, ay: anchor.y, trust: ownerTrust };
  // ADR-481: a spare full liquid container (two or more full — one stays for drinking) the worker may
  // place at the home anchor; the place_container behaviour reads this signal.
  const spare = spareFullContainerId(world, self, defs);
  if (spare !== undefined) view.hire.spareContainer = spare;
  view.home = anchor; view.base = base;
  const bs = scanBase(world, defs, base); view.bs = bs;
  delete view.plan; delete view.needs; delete view.buildPlan;
  // ADR-673 / ADR-346: a worker already out on a route keeps its local-trip signal — the
  // route gate lets a local trip interrupt an explore leg for the bot's own plan needs, and
  // that signal is computed from the personal plan this sensor otherwise replaces.
  if (!agent || !(aiMemoryOf(agent) as { travel?: unknown }).travel) delete view.tripWanted;
  if (w.job === WorkerJob.Follow) { delete view.craftRecipe; delete view.surplus; }
  // surplus vs the owner's storage (selected craft outputs may include tools)
  if (w.job !== WorkerJob.Follow && bs?.storage && bs.storage.free > 0) {
    let slots: ReturnType<typeof readSlots> | undefined; try { slots = readSlots(world, self); } catch { slots = undefined; }
    if (slots) {
      const worn = new Set<number>(); const wi = world.getArray(self, Worn, "item"); if (wi) for (const x of wi) if (x) worn.add(x);
      const wood = [...defs.items.values()].find((d) => d.key === "wood")?.id;
      const tot = new Map<number, number>(); for (let i = 0; i < slots.items.length; i++) { const it = slots.items[i]!; if (it && slots.counts[i]) tot.set(it, (tot.get(it) ?? 0) + slots.counts[i]!); }
      const outputs = new Set(w.job === WorkerJob.Craft ? workerSelections(world, self).map((id) => defs.recipes.get(id)?.output.item ?? 0) : []);
      const sur: { item: number; count: number }[] = [];
      for (const [it, n] of tot) { const d = defs.items.get(it); if (!d || worn.has(it)) continue;
        if (outputs.has(it)) { sur.push({ item: it, count: n }); continue; }
        if (d.tool || d.weapon || d.wear) continue;
        const keep = it === wood ? 12 : d.food && d.food.health >= 0 ? 6 : 0; if (n > keep) sur.push({ item: it, count: n - keep }); }
      if (sur.length) view.surplus = sur;
    }
  }
  if (w.job === WorkerJob.Defend || w.job === WorkerJob.Follow) {
    const owner = playerEntity(world, w.owner); const tribe = owner ? tribeOf(world, owner) : 0;
    // ADR-478: a friend (affinity >= friendAt) is guarded more keenly — wider radius, so the bot engages
    // threats further from the friend; a grudge (affinity < grudgeBelow) is guarded only up close. The
    // trust gate still applies: a distrusted owner is guarded up close no matter the affinity.
    const defendR = ownerTrust < 0 ? 4 : ownerAffinity < SOCIAL_AFFINITY.grudgeBelow ? 4 : ownerAffinity >= SOCIAL_AFFINITY.friendAt ? DEFEND_R + SOCIAL_AFFINITY.friendDefendBonus : DEFEND_R;
    let best: { id: number; x: number; y: number } | undefined;
    const claimed = tribe ? nearestClaimHostile(world, anchor.x, anchor.y, defendR, tribe) : undefined;
    if (claimed !== undefined) { const t = world.get(claimed, Transform)!; best = { id: claimed, x: t.x, y: t.y }; }
    else { let bd = defendR * defendR;
      for (const z of installSpatialIndex(world).queryRadius(anchor.x, anchor.y, defendR)) {
        if (!world.has(z, Zombie) || world.has(z, Dead)) continue; const t = world.get(z, Transform); if (!t) continue;
        const d = (t.x - anchor.x) ** 2 + (t.y - anchor.y) ** 2; if (d < bd) { bd = d; best = { id: z, x: t.x, y: t.y }; }
      }
    }
    if (best) view.defend = best;
  }
  if (w.job === WorkerJob.Farm) { const f = hasTarget && target === undefined ? undefined : computeFarmSensor(world, self, defs, anchor, bs, target, banned); if (f) view.farm = f; else delete view.farm; }
  if (w.job === WorkerJob.Maintain && agent && !hasTarget) {
    // Maintain an explicitly anchored NEW shelter only. Never terraform an existing owner's floor.
    const mem = aiMemoryOf(agent);
    if (mem.hireEarth && ((mem.hireEarth.anchor?.x ?? mem.hireEarth.x) !== Math.floor(base.x) || (mem.hireEarth.anchor?.y ?? mem.hireEarth.y) !== Math.floor(base.y))) delete mem.hireEarth;
    if (!mem.hireEarth && !bs.pieces.size) {
      for (const [dx, dy] of [[0, 0], [2, 2], [-3, 2], [2, -3]]) {
        const earth = planTerrainBase(world, self, { x: Math.floor(base.x) + dx!, y: Math.floor(base.y) + dy! }, (self & 1) ? "pit" : "pad");
        if (earth) { earth.anchor = { x: Math.floor(base.x), y: Math.floor(base.y) }; mem.hireEarth = earth; break; }
      }
    }
    if (mem.hireEarth && !mem.hireEarth.abandoned) {
      const earthBase = { x: mem.hireEarth.x, y: mem.hireEarth.y };
      const earthScan = scanBase(world, defs, earthBase);
      view.base = earthBase; view.bs = { ...earthScan, ...(earthScan.storage ? {} : bs.storage ? { storage: bs.storage } : {}) };
      view.plan = makePlan({ world, self, defs, base: earthBase, bs: view.bs, fails: mem.fails, earth: mem.hireEarth, shelterOnly: true });
      view.needs = view.plan.leaves;
      // Preserve Soil / planned materials, but let ordinary surplus stashing free
      // addable slots when earthworks pause on a full pack (wood keeps its 12 stock).
      if (view.surplus) {
        const keep = view.plan.keep;
        view.surplus = view.surplus.filter(({ item }) => defs.items.get(item)?.key === "wood" || !keep.has(item));
        if (!view.surplus.length) delete view.surplus;
      }
      const step = view.plan.step;
      if (step?.k === "craft" && step.station === StationKind.None) { view.craftRecipe = step.recipe; view.craftCount = step.count; view.craftTicks = step.ticks; }
      markAiDirty(agent, world.tick);
    }
  }
  if (w.job === WorkerJob.Maintain) {
    const rep = hasTarget ? target : scanBase(world, defs, anchor)?.repair;
    if (rep !== undefined) {
      const def = defs.pieces.get(world.getField(rep, BuildPiece, "type") ?? 0); const t = world.get(rep, Transform);
      if (def && t && (world.getField(rep, BuildPiece, "hp") ?? 0) < maxHpOf(world, rep)) {
        const tier = world.getField(rep, BuildPiece, "tier") ?? 0;
        const missing = 1 - (world.getField(rep, BuildPiece, "hp") ?? 0) / Math.max(1, maxHpOf(world, rep));
        const mul = defs.tiers[tier]?.repairMul ?? 0.3;
        const cost = pieceCost(defs, def, tier, mul * missing).map((c) => ({ item: c.item, count: Math.max(1, Math.ceil(c.count)) }));
        // only a repair the bot can actually do: every material carried, or in the owner's storage
        const storage = bs?.storage?.counts;
        let ok = true; let lack: { item: number; count: number } | undefined;
        for (const c of cost) { const have = countItem(world, self, c.item); if (have >= c.count) continue;
          const short = c.count - have; if ((storage?.get(c.item) ?? 0) < short) { ok = false; break; } lack ??= { item: c.item, count: short }; }
        if (ok) view.repair = { id: rep, x: t.x, y: t.y, ...(lack ? { lack } : {}) };
      }
    }
  }
  if (w.job === WorkerJob.Craft) {
    const r = hireCraftPick(world, self, defs); if (r !== undefined) view.craftRecipe = r;
    else {
      delete view.craftRecipe;
      const selected = workerSelections(world, self), cursor = world.getField(self, WorkerOrder, "craftCursor") ?? 0;
      const allowed = new Set(workerRecipes(world, self).map((r) => r.id));
      for (let i = 0; i < selected.length && !view.hire.supply; i++) {
        const recipe = defs.recipes.get(selected[(cursor + i) % selected.length]!); if (!recipe || !allowed.has(recipe.id) || countItem(world, self, recipe.output.item) > 0) continue;
        for (const g of recipe.ingredients) {
          const missing = g.count - countItem(world, self, g.item), stored = bs?.storage?.counts.get(g.item) ?? 0;
          if (missing > 0 && stored > 0) { view.hire.supply = { item: g.item, count: Math.min(missing, stored) }; break; }
        }
      }
    }
  }
  // ADR-327: the saddle-material chain for an idle hired worker (LOW priority: only when hireSaddleIdle
  // says no job work is pending and needs are met). The plan is built here, on the EMPLOYER's base scan
  // (view.base / view.bs were re-anchored above), so withdraw / craft / gather all read the employer's
  // stations and storage — the planner never sees the worker's own base, and storage access still goes
  // through mayTakeFromStorage (own / employer / clan only). view.hire.idle is the flag saddleGoalPass
  // (mount_behaviors, which runs after this in buildAgentView) reads when picking a new tier.
  if (agent) {
    const sg = agent.bb.get<{ key: string } | null>("saddleGoal");
    let saddlePlan: ReturnType<typeof makePlan> | undefined;
    if (sg && view.base && view.bs) {
      saddlePlan = makePlan({ world, self, defs, base: view.base, bs: view.bs, fails: aiMemoryOf(agent).fails, priority: [{ key: sg.key, count: 1 }], onlyPriority: true, maxDepth: MOUNT_BOTS.planMaxDepth });
    }
    const idle = hireSaddleIdle(world, self, view, agent, defs, saddlePlan ? new Set([...saddlePlan.leaves, ...saddlePlan.hunt]) : undefined);
    view.hire.idle = idle;
    if (idle && saddlePlan && saddlePlan.goal !== "idle") {
      view.plan = saddlePlan; view.needs = [...saddlePlan.leaves, ...saddlePlan.hunt];
      const step = saddlePlan.step;
      if (step?.k === "craft" && step.station === StationKind.None) { view.craftRecipe = step.recipe; view.craftCount = step.count; view.craftTicks = step.ticks; }
    }
    // ADR-673: a hired worker with a settling life of its own gets it back for any pass in
    // which this sensor installed no employer work — fillPlanSensors stashed the own-life
    // plan + anchors (ownLife) before this sensor wiped them for the employer's anchor. The
    // gate is "no plan installed", not the ADR-327 saddle idle flag: hunger or an active
    // route must not hide the bot's own plan from the sensors that read it (the journey
    // gate, noteTripWanted, the life layer), while a real job plan — or the saddle chain,
    // which keeps precedence as the narrower, older idle project — still wins the pass.
    // An active claim's materials (ADR-337) gather through needs again on the same passes,
    // whether the claim is a ruin rebuild (no planner base) or the bot's own hut site.
    // a job plan or the saddle chain owns this pass — and so does a duty post: a Follow or
    // Defend worker's anchor stays the employer's (ADR-259: guarding / following is the job,
    // and storage home does not move), so its own-life plan is not restored either.
    const employerPlanned = !!view.plan || w.job === WorkerJob.Follow || w.job === WorkerJob.Defend;
    if (!employerPlanned) {
      const own = agent.bb.get<{ plan: ReturnType<typeof makePlan>; base?: { x: number; y: number }; bs?: unknown; ruinBase?: { x: number; y: number } } | undefined>("ownLife");
      // ADR-327's abandon rule still binds when the own-life plan IS the saddle chain (the
      // planner builds it as a priority goal, ADR-339): low needs drop it like any saddle plan.
      const sgKey = agent.bb.get<{ key: string } | null>("saddleGoal")?.key;
      if (own?.plan && own.plan.goal !== "idle" && (own.plan.goal !== sgKey || idle)) {
        view.plan = own.plan; view.needs = [...own.plan.leaves, ...own.plan.hunt];
        // ADR-803 fix (CI #799): the anchor swap only applies when the own-life pass HAD an
        // anchor of its own — its base replaces the employer's, its ruin home clears it
        // (ADR-340: view.base stays unset for ruins). A baseless own life (no base, no ruin
        // home — a hired bot that has not claimed a ruin, the normal state under
        // ruin-anchored settling) restores its plan WITHOUT clearing the employer's anchor:
        // the plan was built baseless, so no step builds at view.base, and the anchor is
        // what noteTripWanted, storage and sleep read as the worker's working home
        // (ADR-259/355). Clearing it froze local trips (adr346) and stripped the hire
        // anchor from a claim-in-progress worker's view (adr337 claim wiring).
        if (own.base) view.base = own.base; else if (own.ruinBase) delete view.base;
        // the employer's storage scan stays the fallback until the bot's own base actually
        // holds something (ADR-355: a hired worker fetches from the employer's stores; a bare
        // picked site must not blank that out before its first box exists)
        const obs = own.bs as { storage?: unknown; stations: { size: number }; pieces: { size: number } } | undefined;
        if (obs && (obs.storage || obs.stations.size > 0 || obs.pieces.size > 0)) view.bs = own.bs as never;
        if (own.ruinBase) view.ruinBase = own.ruinBase; else delete view.ruinBase;
        // the employer's surplus rule (above) does not know the restored plan: without this
        // filter the worker deposits the very materials its own ladder just withdrew, forever
        // (the Maintain branch filters the same way for its earthworks plan).
        if (view.surplus?.length) {
          const keep = new Set([...own.plan.keep, ...own.plan.leaves, ...own.plan.hunt]);
          const kept = view.surplus.filter((s) => !keep.has(s.item));
          if (kept.length) view.surplus = kept; else delete view.surplus;
        }
        const step = own.plan.step;
        if (step?.k === "craft" && step.station === StationKind.None) { view.craftRecipe = step.recipe; view.craftCount = step.count; view.craftTicks = step.ticks; }
      }
    }
    if (!employerPlanned && view.claimPlan?.leaves.length) {
      const cur = view.needs ?? [];
      const extra = view.claimPlan.leaves.filter((x) => !cur.includes(x));
      if (extra.length) view.needs = [...cur, ...extra];
    }
    // ADR-673: mount forage needs (foodSensors' mountNeeds — tame-food prep, or feed for the
    // bot's mount) are folded into view.needs by computeGoalSensors, which runs BEFORE this
    // sensor's wipe of the view; re-add them here so a hired bot can still forage its mount's
    // food with the normal gather pick.
    const mn = agent.bb.get<number[]>("mountNeeds");
    if (mn?.length) {
      const cur = view.needs ?? [];
      const extra = mn.filter((x) => !cur.includes(x));
      if (extra.length) view.needs = [...cur, ...extra];
    }
  }
}

/** Follow is a duty, not a suggestion to the social/building scheduler. Do not let a scheduled
 * night sleep or a greeting beat catching up, guarding, or a concrete survival trip. Other jobs are unchanged. */
export function withHireDuty(b: GameBehavior): GameBehavior {
  if (b.name.startsWith("work_") || ["flee", "eat", "drink", "drink_water", "warm_up", "cool_down", "seek_shelter", "shelter_storm", "evacuate_fire", "seek_care", "tend_wound", "infection_rest"].includes(b.name)) return b; // ADR-442: a sick bot rests even on Follow duty; ADR-801: wound care likewise (survival outranks the job)
  const [first, ...rest] = b.considerations; if (!first) return b;
  // Preserve the consideration count/weight: adding a neutral factor would change core's compensation
  // and unintentionally rescore every unhired bot. Pre-evaluate just the first curve, or gate it to zero.
  return { ...b, considerations: [{ ...first, curve: { type: "linear", m: 1, b: 0 }, input: (c) => {
    const h = c.world.hire;
    if (h?.job === WorkerJob.Follow) {
      const catchingUp = c.self.hunger >= 0.55 && c.self.thirst >= 0.55 && Math.hypot(h.ax - c.self.x, h.ay - c.self.y) > 3;
      const foodTrip = c.self.hunger < 0.55 && c.world.food === undefined && c.world.gatherNode !== undefined;
      const waterTrip = c.self.thirst < 0.55 && c.world.water === undefined && c.world.waterAt !== undefined;
      if (catchingUp || foodTrip || waterTrip || c.world.defend) return 0;
    }
    return evalCurve(first.curve, first.input(c));
  } }, ...rest] };
}

/** Hired-worker behaviors (registered in survivorRegistry; unhired bots never see view.hire, so these score 0). */
/** The farm run shared by hired Farm workers and unhired gardeners (Task 28): till (harvest / tending first),
 * then harvest mature crop nodes or water / plant with the Use command on the slot's item. */
function farmRun(c: Ctx, o: AgentOutput): boolean | void { const f = c.world.farm; if (!f) return false;
  if (f.till && !f.harvest && !f.tend) { // till new soil (harvest / tending come first)
    const t = f.till;
    if (t.lack) { const sb = storageTargetFor(c, t.lack.item, true); if (!sb) return false; // ADR-355: fetch the hoe from the store that holds it first (a matching store, else the base box)
      if (goTo(c, o, sb.x, sb.y) > 2.2) { if (stuckOn(c, sb.x, sb.y)) return false; return; } stop(o);
      if (containerSeq(c, o, sb.id, storageWithdrawActions(sb.id as Entity, t.lack.item, t.lack.count))) return false; return; }
    if (goTo(c, o, t.x, t.y) > 0.9) { if (stuckOn(c, t.x, t.y)) return false; return; } stop(o);
    // Use the hoe on the tile in front (farmUseSystem tills it); the sensor plants a seed there next tick
    if (cooled(c, "farmTillAt", 20)) { const oc = o as unknown as AgentOutputWithCommands; (oc.commands ??= []).push({ type: UseCmd.name, payload: { slot: t.slot } }); c.bb.set("farmTillAt", c.self.tick); }
    return false; }
  const target = f.harvest ?? f.tend; if (!target) return false;
  // ADR-385: a harvest / tend target the bot cannot reach (or can no longer reach — a door shut,
  // terrain edited under it) is banned like a gather node, so the farm sensor re-picks the next
  // reachable one instead of freezing against the obstacle forever.
  if (goTo(c, o, target.x, target.y) > 1.2) { if (stuckOn(c, target.x, target.y)) { banNode(c, target.id); return false; } return; } stop(o);
  if (f.harvest) {
    // ADR-431: a harvest target worked for 240 ticks without depleting is banned like the gather
    // behaviour's (a tool-locked node the bot cannot cut, a node whose swings all fail) — the farm
    // sensor re-picks the next reachable candidate instead of pressing it forever.
    const hid = c.bb.num("farmGatherId", -1), hat = c.bb.num("farmGatherAt", -1);
    if (hid !== f.harvest.id || hat < 0) { c.bb.set("farmGatherId", f.harvest.id); c.bb.set("farmGatherAt", c.self.tick); }
    else if (c.self.tick - hat > 240) { banNode(c, f.harvest.id); c.bb.set("farmGatherId", -1); return false; }
    // ADR-431: gather the farm target itself, not whatever node is nearest. The bare Primary gather
    // resolves server-side to the nearest node in 2.25 tiles, so a nearer tool-locked node (an animal
    // carcass needing a knife, 0.41 tiles away) shadowed the farm target forever: WrongTool every tick,
    // 4,579 times in the ADR-252 probe, while the herb patch 1.07 tiles away never lost a point. The
    // GatherCmd goes through the same net-command path as the till UseCmd below (throttled to one per
    // 20 ticks: the fastest node cooldown, well under the 20/s command rate); the bare Primary bit stays
    // as the fallback when the command is dropped.
    if (cooled(c, "farmGatherCmdAt", 20)) { const oc = o as unknown as AgentOutputWithCommands; (oc.commands ??= []).push({ type: GatherCmd.name, payload: { target: f.harvest.id } }); c.bb.set("farmGatherCmdAt", c.self.tick); }
    o.actions.push("gather"); return false;
  } // mature crop node: gather it like any node
  const t = f.tend!; // water a thirsty crop / plant a seed on tilled soil (Use on the slot's item)
  if (cooled(c, "farmUseAt", 20)) { const oc = o as unknown as AgentOutputWithCommands; (oc.commands ??= []).push({ type: UseCmd.name, payload: { slot: t.slot } }); c.bb.set("farmUseAt", c.self.tick); }
  return false; }

export function hireBehaviors(): GameBehavior[] {
  const survivalBreak = (c: Ctx): boolean => c.self.hunger < 0.55 || c.self.thirst < 0.55;
  const hiredJob = (job: WorkerJob) => (c: Ctx): number => (c.world.hire?.job === job ? 1 : 0);
  return [
    { name: "work_defend", inertia: 0.5, traits: { bravery: 0.6 }, considerations: [
        { name: "job", curve: step01, input: (c) => ([WorkerJob.Defend, WorkerJob.Follow].includes(c.world.hire?.job ?? 0) ? 1 : 0) },
        { name: "hostile", curve: step01, input: (c) => (c.world.defend ? 1 : 0) }],
      run: (c, o) => { instantChores(c, o); const h = c.world.hire; if (!h) return false; const d = c.world.defend;
        if (!d) { if (Math.hypot(h.ax - c.self.x, h.ay - c.self.y) > 3) goTo(c, o, h.ax, h.ay); else stop(o); return false; }
        const dist = toward(o, c.self.x, c.self.y, d.x, d.y, 1); o.sprint = dist > 4 && c.self.stamina > 0.4; // urgency/stance hint only; shared movement owns on-foot auto-sprint (ADR-289)
        if (dist < 1.4) { stop(o); if (cooled(c, "hitAt", 10)) { o.actions.push(`attack:${d.id}`); c.bb.set("hitAt", c.self.tick); } } } },
    { name: "work_farm", inertia: 0.5, traits: { industriousness: 0.8 }, considerations: [
        { name: "job", curve: step01, input: hiredJob(WorkerJob.Farm) },
        { name: "target", curve: step01, input: (c) => (c.world.farm ? 1 : 0) }],
      run: farmRun },
    { name: "garden", inertia: 0.1, traits: { industriousness: 0.3 }, considerations: [
        // Task 28: gardening is background work for an unhired bot — it never outranks the ladder. A wild
        // berry bush near the base is a permanent harvest target (it regrows), so an ungated garden starves
        // the home build: the bot harvests instead of gathering foundation materials or building. Garden
        // only fills idle gaps (no plan step, no wanted gathering trip), e.g. blocked/snoozed goals or the
        // endgame — the home comes first, the garden second. ADR-431: a KNOWN wanted gather node is not an
        // idle gap either — the plan needs that node's yield, so gather (not garden) runs for it; without
        // this the garden outscored gather (0.98 vs 0.75) and the bot stood on its farm target forever.
        { name: "plot", curve: step01, input: (c) => (c.world.farm && !c.world.hire && !c.world.plan?.step && !c.world.tripWanted && !c.world.gatherNode?.wanted ? 1 : 0) },
        { name: "calm", curve: step01, input: (c) => (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3) ? 0 : 1) }],
      run: farmRun },
    { name: "work_maintain", inertia: 0.5, traits: { industriousness: 0.8 }, considerations: [
        { name: "job", curve: step01, input: hiredJob(WorkerJob.Maintain) },
        { name: "repair", curve: step01, input: (c) => (c.world.repair ? 1 : 0) }],
      run: (c, o) => { const r = c.world.repair; if (!r) return false;
        if (r.lack) { const sb = storageTargetFor(c, r.lack.item, true); if (!sb) return false; // ADR-355: fetch the missing material from the store that holds it first
          if (goTo(c, o, sb.x, sb.y) > 2.2) { if (stuckOn(c, sb.x, sb.y)) return false; return; } stop(o);
          if (containerSeq(c, o, sb.id, storageWithdrawActions(sb.id as Entity, r.lack.item, r.lack.count))) return false; return; }
        if (goTo(c, o, r.x, r.y) > 1.7) { if (stuckOn(c, r.x, r.y)) return false; return; } stop(o);
        if (cooled(c, "repairAt", 20)) { o.actions.push(`repair:${r.id}`); c.bb.set("repairAt", c.self.tick); } } },
    { name: "work_craft", inertia: 0.5, traits: { industriousness: 0.8 }, considerations: [
        { name: "job", curve: step01, input: hiredJob(WorkerJob.Craft) },
        { name: "recipe", curve: step01, input: (c) => (c.world.craftRecipe !== undefined || c.world.hire?.supply ? 1 : 0) }],
      run: (c, o) => { const h = c.world.hire; if (!h) return false;
        if (h.supply) { const sb = storageTargetFor(c, h.supply.item, true); if (!sb) return false; // ADR-355: fetch the supply from the store that holds it first
          if (goTo(c, o, sb.x, sb.y) > 2.2) { if (stuckOn(c, sb.x, sb.y)) return false; return; } stop(o);
          if (containerSeq(c, o, sb.id, storageWithdrawActions(sb.id as Entity, h.supply.item, h.supply.count))) return false; return; }
        if (c.world.craftRecipe === undefined) return false;
        if (goTo(c, o, h.ax, h.ay) > 3) return; stop(o); // hand recipes: craft at the base, stash via the stash behavior
        if (cooled(c, "craftedAt", 200)) { o.actions.push(`craft:${c.world.craftRecipe}`); c.bb.set("craftedAt", c.self.tick); } return false; } },
    { name: "work_forage", inertia: 0.1, considerations: [
        { name: "following", curve: step01, input: hiredJob(WorkerJob.Follow) },
        { name: "hungry", curve: step01, input: (c) => c.self.hunger < 0.55 && c.world.food === undefined && c.world.gatherNode && !c.world.defend ? 1 : 0 }],
      run: (c, o) => { instantChores(c, o); const n = c.world.gatherNode; if (!n) return false;
        if (goTo(c, o, n.x, n.y) > 1.2) { if (stuckOn(c, n.x, n.y)) return false; return; }
        stop(o); o.actions.push("gather"); return false; } },
    { name: "work_follow", inertia: 0.1, considerations: [
        { name: "following", curve: step01, input: hiredJob(WorkerJob.Follow) },
        { name: "fed", curve: step01, input: (c) => survivalBreak(c) ? 0 : 1 }],
      run: (c, o) => { instantChores(c, o); const h = c.world.hire; if (!h) return false;
        // ADR-444: trust sets how close the follower stays — a trusted owner gets a close shadow (1.5),
        // a distrusted one is followed at arm's length (6), a neutral one at the usual 2.5.
        const near = (h.trust ?? 0) >= 0.5 ? 1.5 : (h.trust ?? 0) < 0 ? 6 : 2.5;
        if (Math.hypot(h.ax - c.self.x, h.ay - c.self.y) > near) goTo(c, o, h.ax, h.ay); else stop(o); return false; } },
    { name: "work_hold", inertia: 0.3, considerations: [
        { name: "hired", curve: { type: "linear", m: 0.45, b: 0 }, input: (c) => (c.world.hire && !(c.world.hire.job === WorkerJob.Follow && survivalBreak(c)) ? 1 : 0) }],
      run: (c, o) => { instantChores(c, o); const h = c.world.hire; if (!h) return false;
        if (Math.hypot(h.ax - c.self.x, h.ay - c.self.y) > 4) { goTo(c, o, h.ax, h.ay); return; } stop(o); return false; } },
    // ADR-481: a hired worker carrying a spare full liquid container (two or more full — one stays for
    // drinking) places the spare at the home anchor, to the ground — no box needed (the stash behaviour
    // still handles ordinary surplus into storage). The PlaceItemCmd goes through the same net-command
    // path as the farm UseCmd above; the server re-validates item / container / cap.
    { name: "place_container", inertia: 0.3, traits: { industriousness: 0.5 }, considerations: [
        { name: "hired", curve: step01, input: (c) => (c.world.hire ? 1 : 0) },
        { name: "spare", curve: step01, input: (c) => (c.world.hire?.spareContainer ? 1 : 0) },
        { name: "nearBase", curve: { type: "inverse" }, input: (c) => { const h = c.world.hire; return h ? Math.min(1, Math.hypot(h.ax - c.self.x, h.ay - c.self.y) / 24) : 1; } }],
      run: (c, o) => { const h = c.world.hire; if (!h) return false;
        const item = h.spareContainer; if (!item) return false;
        if (goTo(c, o, h.ax, h.ay) > 2) { if (stuckOn(c, h.ax, h.ay)) return false; return; } stop(o);
        if (!cooled(c, "placeContainerAt", 100)) return;
        const oc = o as unknown as AgentOutputWithCommands;
        (oc.commands ??= []).push({ type: PlaceItemCmd.name, payload: { item } });
        c.bb.set("placeContainerAt", c.self.tick); return false; } },
  ];
}
