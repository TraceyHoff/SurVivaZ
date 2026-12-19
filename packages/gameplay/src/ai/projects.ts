/**
 * ADR-804 (item 11): self-set projects. Each bot may hold ONE current project from the
 * small catalogue in ai_life.json (lifeData().projects) — the ADR-336/445 wants and
 * aspirations deepened into worked, multi-day undertakings. A project adds no new
 * behaviour machinery: its steps ARE the existing planner / life behaviours, steered —
 *
 * - furnish: fillPlanSensors passes makePlan's focusFurnish while the project lives, so
 *   the ladder's furnish goals jump ahead of the progression tail (they still run after
 *   the shelter core: a project never starves the bot of its bed or its fire);
 * - defences: fillPlanSensors raises the planner's threat input to the defence build
 *   threshold, so planDefence runs on the bot's OWN claimed parcel (ADR-803: ownClaim
 *   or nothing — a project never sends a bot to build on land it has not claimed);
 * - keepsake: the ADR-336 keepsake want, worked on purpose — pickWithMood boosts the
 *   craft_keepsake want while the project lives (life.ts);
 * - stockpile: the bot's own chosen instance of item 10's machinery — fillPlanSensors
 *   injects stockpileTargets as priority goals in ANY season while the project lives
 *   (fall prep is the calendar's instance; this one is the bot's);
 * - gift: crafted through the same keepsake hand-craft path (the gift item stands in
 *   for the bot's own keepsake in life.ts), carried to a high-affinity person by the
 *   deliver_gift behaviour, and transferred by the world-side gift system below.
 * - gear (ADR-805): the next tier of the bot's weakest primary tool, worked through
 *   the same priority-goal steering as stockpile (fillPlanSensors injects the target
 *   item); the fingerprint is the best tier of that kind in hand (ai/gear.ts).
 *
 * Lifecycle (fillProjectSensors, think cadence, from buildAgentView): a project is
 * picked at a slow cadence — on completion, on abandonment, or when the daily-scale
 * re-roll window (PROJECTS.rerollTicks) has passed since the last roll — never every
 * think. Selection is situation-gated (needsHome projects are never offered to a
 * homeless bot; a gift needs a remembered friend) and personality-weighted with the
 * life layer's own traitAffinity. Progress is a per-project fingerprint re-derived
 * each think from the world (pieces standing, stores held, gift stage); completion is
 * recorded in LifeState.projectsDone and stamps lastProjectTick, which deriveMood
 * already reads as an accomplishment. A project whose situation vanishes (home lost,
 * claim lost, the friendship soured) or whose fingerprint has not moved for
 * PROJECTS.giveUpTicks is abandoned and replaced no sooner than the next roll window.
 * While a bot is on a hire task the project PAUSES: the planner steering rides the
 * stashed own-life plan (restored only when the worker is idle), the keepsake boost
 * rides the idle-gated life layer, deliver_gift scores 0 on duty, and the gift system
 * skips on-duty givers. Progress is kept; nothing is lost by working for someone else.
 *
 * The gift transfer is split exactly like ADR-801's mutual aid, because item use has
 * no on-another path: the sensor (agent-side) publishes a GiftIntent into a world
 * resource while the bot carries the gift; the registered system (install.ts
 * "gameplay.gift", the aid cadence) performs the transferItem at reach, re-validating
 * everything; the session GiftLog then feeds both bots' social memory
 * (observeGiftMemory: the receiver notes "gifted", the giver "gave_aid") and the
 * giver's project completion. Unlike aid, a gift is NOT group-gated: it goes to the
 * one remembered person the project named, clanmate, party mate or the player.
 *
 * Bot-chat surface: deliver_gift carries chatOnStart "give_gift" (agents.json lines,
 * the ADR-442/801 wants-surface precedent). The other projects execute inside
 * base_work / life_want, which have no per-project chat hook — there is no existing
 * surface that could show "working on: …" for them without inventing UI, so they are
 * not surfaced; view.project carries the current project for any future reader.
 */
import { defineResource, fnv1a, PlayerId, Transform, type Agent, type AgentContext, type Entity, type World } from "@engine/core";
import { installSpatialIndex } from "@engine/world";
import { BuildPiece, Dead, Worker, WorkerJob } from "../components.js";
import { GameplayConfig, isAuthority } from "../config.js";
import { countItem, transferItem } from "../inventory.js";
import { playerEntity } from "../pets.js";
import type { GameDefs } from "../defs.js";
import { lifeData, lifeStateOf, markAiLifeDirty, personalityOf, traitAffinity, type LifeProject, type LifeState } from "./life.js";
import { noteSocialEvent, socialMemoryOf, SOCIAL_AFFINITY } from "./social_memory.js";
import { countDefences, ownClaim, DEFENCE_DATA } from "./defence_plan.js";
import { RUIN_DATA } from "./planner.js";
import { householdOf, stockpileTargets } from "./seasonal.js";
import { bestToolTier, gearComplete, gearTarget } from "./gear.js"; // ADR-805: the gear project's target + fingerprint
import { bestFriend } from "./bonds.js";
import { personalityProjectWeight } from "./personalities.js"; // ADR-805: the gift project's target is the bot's best friend, named as such
import { goTo } from "./base_behaviors.js";
import { stuckOn } from "./autonomy.js";
import type { AgentWorldView, GameBehavior } from "../agents.js";

export const PROJECTS = {
  /** Selection re-roll window: a day. A bot with no project rolls at most this often. */
  rerollTicks: 72000,
  /** A project whose progress fingerprint has not moved in this long is abandoned. */
  giveUpTicks: 144000,
  /** deliver_gift starts walking when the target is inside this range. */
  giftSenseTiles: 16,
  /** The gift system transfers at this reach (the aid system's reach). */
  giftReachTiles: 2.5,
  /** A gift intent the sensor has not refreshed within this window is stale. */
  intentFreshTicks: 600,
  /** Gift-log entries older than this are not newly remembered (the aid window). */
  memoryWindowTicks: 7200,
  logCap: 128,
} as const;

/** The planner ladder's furnish keys (planner.ts GOAL_LADDER), in ladder order. */
export const FURNISH_KEYS: readonly string[] = ["table", "torch_stand", "shelf_rustic", "feeding_trough", "salt_barrel"];

export interface ProjectSensors {
  /** ADR-804: the bot's current project (id + catalogue label), when it has one. */
  project?: { id: string; label: string };
  /** ADR-804: the gift project's target, resolved + in range while the bot carries the gift. */
  projectTarget?: { id: number; x: number; y: number };
}

// ---------------- gift handoff (sensor intent -> world system -> log -> memory) ----------------

export interface GiftIntent { giverPid: number; targetPid: number; item: number; tick: number }
export const GiftIntentRes = defineResource<Map<number, GiftIntent>>("gameplay.GiftIntents");
export interface GiftEntry { seq: number; giverPid: number; receiverPid: number; item: number; tick: number }
export interface GiftLog { seq: number; entries: GiftEntry[] }
export const GiftLogRes = defineResource<GiftLog>("gameplay.GiftLog");

/** Append an executed gift to the world log (both bots' memories consume it agent-side). */
export function noteGift(world: World, giverPid: number, receiverPid: number, item: number, tick: number): void {
  if (!giverPid || !receiverPid || giverPid === receiverPid) return;
  let log = world.getResource(GiftLogRes);
  if (!log) { log = { seq: 0, entries: [] }; world.setResource(GiftLogRes, log); }
  log.entries.push({ seq: ++log.seq, giverPid, receiverPid, item, tick });
  if (log.entries.length > PROJECTS.logCap) log.entries.splice(0, log.entries.length - PROJECTS.logCap);
}

const pidOf = (world: World, e: Entity): number => (world.isRegistered(PlayerId) && world.has(e, PlayerId) ? world.getField(e, PlayerId, "id") ?? 0 : 0);
/** Resolve a persistent pid to its live entity (players and bots alike are PlayerId entities). */
function entityByPid(world: World, pid: number, workerOnly: boolean): Entity | undefined {
  const e = playerEntity(world, pid);
  if (e !== undefined && pidOf(world, e) === pid && (!workerOnly || world.has(e, Worker))) return e;
  for (const c of world.query([PlayerId, Transform])) {
    if (pidOf(world, c) !== pid) continue;
    if (workerOnly && !world.has(c, Worker)) continue;
    return c;
  }
  return undefined;
}

/**
 * Note gifts from the world log into this bot's social memory (think cadence, from
 * buildAgentView, next to observeAidMemory): as receiver the bot warms toward its
 * giver ("gifted"); as giver it warms a little toward the receiver ("gave_aid").
 * Deduped by log seq on the blackboard.
 */
export function observeGiftMemory(world: World, self: Entity, agent: Agent): void {
  const log = world.getResource(GiftLogRes); if (!log || !log.entries.length) return;
  const me = pidOf(world, self); if (!me) return;
  const seen = agent.bb.num("giftSeenSeq", 0);
  for (const e of log.entries) {
    if (e.seq <= seen || world.tick - e.tick > PROJECTS.memoryWindowTicks) continue;
    if (e.receiverPid === me) noteSocialEvent(agent, e.giverPid, "gifted", e.tick);
    else if (e.giverPid === me) noteSocialEvent(agent, e.receiverPid, "gave_aid", e.tick);
  }
  if (log.seq > seen) agent.bb.set("giftSeenSeq", log.seq);
}

// ---------------- fingerprints (progress, re-derived from the world each think) ----------------

const itemIds = new WeakMap<GameDefs, Map<string, number>>();
function itemIdOf(defs: GameDefs, key: string): number {
  let m = itemIds.get(defs);
  if (!m) { m = new Map(); for (const d of defs.items.values()) m.set(d.key, d.id); itemIds.set(defs, m); }
  return m.get(key) ?? 0;
}

/** Furnish pieces standing at the home anchor — the planner furnish goal's own check
 *  (spatial query around anchor+1, the ruin radius for ruin homes). */
function furnishCount(world: World, defs: GameDefs, view: AgentWorldView): number {
  const anchor = view.base ?? view.ruinBase; if (!anchor) return 0;
  const fr = view.ruinBase ? RUIN_DATA.furnishRadius : 6;
  const keys = new Set<string>();
  for (const e of installSpatialIndex(world).queryRadius(anchor.x + 1, anchor.y + 1, fr)) {
    if (!world.has(e, BuildPiece)) continue;
    const t = world.getField(e, BuildPiece, "type");
    const k = t !== undefined ? defs.pieces.get(t)?.key : undefined;
    if (k && FURNISH_KEYS.includes(k)) keys.add(k);
  }
  return keys.size;
}

/** Bag + home-storage count of one item (the planner's avail semantics). */
const heldCount = (world: World, self: Entity, view: AgentWorldView, item: number): number =>
  countItem(world, self, item) + (view.bs?.storage?.counts.get(item) ?? 0);

interface Fingerprint { fp: number; complete: boolean }
/** The project's progress fingerprint, or undefined when its situation is gone
 *  (home / claim / storage lost, friendship soured) and it must be abandoned. */
function fingerprint(world: World, self: Entity, view: AgentWorldView, agent: Agent, defs: GameDefs, proj: LifeProject, delivered: boolean): Fingerprint | undefined {
  const st = lifeStateOf(agent, world.tick);
  switch (proj.id) {
    case "furnish": {
      if (!view.base && !view.ruinBase) return undefined;
      const n = furnishCount(world, defs, view);
      return { fp: n, complete: n >= FURNISH_KEYS.length };
    }
    case "defences": {
      const anchor = view.base ?? view.ruinBase; if (!anchor) return undefined;
      const claim = ownClaim(world, self, anchor.x + 1, anchor.y + 1);
      if (!claim) return undefined; // the parcel is gone: defences have nowhere lawful to stand
      const counts = countDefences(world, defs, claim, claim.radius);
      const turrets = [...counts.turrets.values()].reduce((a, b) => a + b, 0);
      return { fp: counts.wire + turrets, complete: counts.wire >= DEFENCE_DATA.maxWire && turrets >= DEFENCE_DATA.maxTurrets };
    }
    case "stockpile": {
      if (!view.bs?.storage) return undefined;
      const household = householdOf((view.clanMembers?.length ?? 0) + (view.partyMates?.length ?? 0));
      let fp = 0, complete = true;
      for (const g of stockpileTargets(household)) {
        const id = itemIdOf(defs, g.key); if (!id) continue;
        const have = heldCount(world, self, view, id);
        fp += Math.min(have, g.count);
        if (have < g.count) complete = false;
      }
      return { fp, complete };
    }
    case "keepsake": {
      const id = itemIdOf(defs, personalityOf(agent).keepsake);
      const owned = id !== 0 && countItem(world, self, id) > 0;
      return { fp: owned ? 1 : 0, complete: owned };
    }
    case "gear": {
      // ADR-805: progress is the best tier of the target kind in hand; the project
      // completes when the target tool itself is held (or already bettered). No
      // home in the view = the situation is gone (the steering needs the ladder).
      if (!view.base && !view.ruinBase) return undefined;
      if (!proj.itemKey) return undefined;
      const id = itemIdOf(defs, proj.itemKey);
      const d = id !== 0 ? defs.items.get(id) : undefined;
      if (!d?.tool) return undefined;
      return { fp: bestToolTier(world, self, view, defs, d.tool.kind), complete: gearComplete(world, self, view, defs, id) };
    }
    case "gift": {
      if (delivered) return { fp: 2, complete: true };
      if (!proj.targetPid || !proj.itemKey) return undefined;
      const rel = socialMemoryOf(agent).relationships[String(proj.targetPid)];
      if (rel && rel.affinity < SOCIAL_AFFINITY.grudgeBelow) return undefined; // they fell out: the gift is off
      const id = itemIdOf(defs, proj.itemKey);
      return { fp: id !== 0 && countItem(world, self, id) > 0 ? 1 : 0, complete: false };
    }
    default:
      void st; return undefined;
  }
}

function completeProject(agent: Agent, st: LifeState, tick: number): void {
  const proj = st.project; if (!proj) return;
  const prev = st.projectsDone[proj.id];
  st.projectsDone[proj.id] = { tick, count: (prev?.count ?? 0) + 1 };
  st.lastProjectTick = tick;
  st.projectRollTick = tick;
  delete st.project;
  markAiLifeDirty(agent, tick);
}
function abandonProject(agent: Agent, st: LifeState, tick: number): void {
  delete st.project;
  st.projectRollTick = tick; // replaced no sooner than the next roll window
  markAiLifeDirty(agent, tick);
}

// ---------------- selection (slow cadence, situation-gated, personality-weighted) ----------------

/** The gift target: the bot's best friend (ADR-805 names what ADR-804 picked —
 *  the highest remembered affinity at or above the friend line). */
function giftTargetFor(agent: Agent, me: number): { pid: number; itemKey: string } | undefined {
  const bf = bestFriend(agent, me);
  if (!bf) return undefined;
  const keepsakes = lifeData().keepsakes;
  const itemKey = keepsakes[fnv1a(`${agent.identity.id}:gift:${bf.pid}`) % keepsakes.length]!;
  return { pid: bf.pid, itemKey };
}

/** Is this catalogue entry open to the bot right now? (Situation gates only — the
 *  fingerprint pass owns completion, so an already-finished project is never re-picked.) */
function projectEligible(world: World, self: Entity, view: AgentWorldView, agent: Agent, defs: GameDefs, id: string): { targetPid?: number; itemKey?: string } | undefined {
  const home = !!(view.base || view.ruinBase);
  switch (id) {
    case "furnish": return home && furnishCount(world, defs, view) < FURNISH_KEYS.length ? {} : undefined;
    case "defences": {
      const anchor = view.base ?? view.ruinBase; if (!anchor) return undefined;
      const claim = ownClaim(world, self, anchor.x + 1, anchor.y + 1); if (!claim) return undefined;
      const counts = countDefences(world, defs, claim, claim.radius);
      const turrets = [...counts.turrets.values()].reduce((a, b) => a + b, 0);
      return counts.wire < DEFENCE_DATA.maxWire || turrets < DEFENCE_DATA.maxTurrets ? {} : undefined;
    }
    case "stockpile": return home && view.bs?.storage ? {} : undefined;
    case "keepsake": {
      const id2 = itemIdOf(defs, personalityOf(agent).keepsake);
      return id2 !== 0 && countItem(world, self, id2) === 0 ? {} : undefined;
    }
    case "gear": {
      // ADR-805: open only to a homeowner (the catalogue's needsHome gate agrees)
      // with a reachable next tier below the cap; the target item is pinned on the
      // project so the fingerprint and the steering read the same goal.
      if (!view.base && !view.ruinBase) return undefined;
      const t = gearTarget(world, self, view, defs);
      return t ? { itemKey: t.itemKey } : undefined;
    }
    case "gift": {
      const me = pidOf(world, self); if (!me) return undefined;
      const g = giftTargetFor(agent, me);
      return g ? { targetPid: g.pid, itemKey: g.itemKey } : undefined;
    }
    default: return undefined;
  }
}

function rollProject(world: World, self: Entity, view: AgentWorldView, agent: Agent, defs: GameDefs, tick: number): void {
  const st = lifeStateOf(agent, tick);
  st.projectRollTick = tick; markAiLifeDirty(agent, tick);
  const p = personalityOf(agent);
  const options: { id: string; score: number; targetPid?: number; itemKey?: string }[] = [];
  for (const def of lifeData().projects) {
    if (def.needsHome && !view.base && !view.ruinBase) continue; // ADR-803: no home projects for a homeless bot
    const el = projectEligible(world, self, view, agent, defs, def.id);
    if (!el) continue;
    options.push({ id: def.id, score: def.weight * personalityProjectWeight(agent, def.id) * (0.35 + 0.65 * traitAffinity(p, def)), ...el });
  }
  if (!options.length) return;
  const doneTotal = Object.values(st.projectsDone).reduce((a, c) => a + c.count, 0);
  const total = options.reduce((a, o) => a + o.score, 0);
  let roll = (fnv1a(`${agent.identity.id}:project:${Math.floor(tick / PROJECTS.rerollTicks)}:${doneTotal}`) / 4294967296) * total;
  let pick = options[options.length - 1]!;
  for (const o of options) { roll -= o.score; if (roll <= 0) { pick = o; break; } }
  st.project = { id: pick.id, since: tick, progress: 0, progressTick: tick, ...(pick.targetPid ? { targetPid: pick.targetPid } : {}), ...(pick.itemKey ? { itemKey: pick.itemKey } : {}) };
  markAiLifeDirty(agent, tick);
}

// ---------------- sensors ----------------

/**
 * Fill the project sensors (think cadence, from buildAgentView — after the life
 * sensors, so view.bs / view.base / view.ruinBase / view.hire are final). Owns the
 * project lifecycle in LifeState and the gift intent handoff; the steering itself
 * lives in fillPlanSensors / life.ts, which read the same LifeState next think
 * (the one-think lag every sensor here already lives with).
 */
export function fillProjectSensors(world: World, self: Entity, view: AgentWorldView & ProjectSensors, agent: Agent): void {
  delete view.project; delete view.projectTarget;
  const defs = world.getResource(GameplayConfig)?.defs; if (!defs) return;
  const tick = world.tick;
  const st = lifeStateOf(agent, tick);
  const me = pidOf(world, self);
  // A gift this bot gave has landed when the log says so (its own seq, like grief's).
  let delivered = false;
  const glog = world.getResource(GiftLogRes);
  if (glog && glog.entries.length) {
    const seen = agent.bb.num("giftDoneSeq", 0);
    if (glog.seq > seen) {
      if (me) for (const e of glog.entries) if (e.seq > seen && e.giverPid === me) delivered = true;
      agent.bb.set("giftDoneSeq", glog.seq);
    }
  }
  if (st.project) {
    const fp = fingerprint(world, self, view, agent, defs, st.project, delivered);
    if (!fp) abandonProject(agent, st, tick);
    else if (fp.complete) completeProject(agent, st, tick);
    else if (fp.fp !== st.project.progress) { st.project.progress = fp.fp; st.project.progressTick = tick; markAiLifeDirty(agent, tick); }
    else if (tick - st.project.progressTick > PROJECTS.giveUpTicks) abandonProject(agent, st, tick); // no movement in two days: not retried forever
  }
  if (!st.project && tick - Math.max(st.lastProjectTick, st.projectRollTick, st.bornTick) >= PROJECTS.rerollTicks) {
    rollProject(world, self, view, agent, defs, tick);
    const np = st.project as LifeProject | undefined; // (fresh read: rollProject assigned it behind the narrowing)
    if (np) { // seed the fingerprint now, so the give-up clock measures from real progress
      const fp = fingerprint(world, self, view, agent, defs, np, false);
      if (fp) { np.progress = fp.fp; np.progressTick = tick; markAiLifeDirty(agent, tick); }
    }
  }
  const proj = st.project;
  if (proj) {
    const def = lifeData().projects.find((d) => d.id === proj.id);
    if (def) view.project = { id: proj.id, label: def.label };
    // Gift handoff: while the bot carries the gift, publish / refresh its intent for
    // the world system; the deliver_gift behaviour walks it into reach.
    let intents = world.getResource(GiftIntentRes);
    if (proj.id === "gift" && proj.targetPid && proj.itemKey && me) {
      const item = itemIdOf(defs, proj.itemKey);
      const carrying = item !== 0 && countItem(world, self, item) > 0;
      if (carrying) {
        if (!intents) { intents = new Map(); world.setResource(GiftIntentRes, intents); }
        intents.set(me, { giverPid: me, targetPid: proj.targetPid, item, tick });
        const onDuty = view.hire !== undefined && view.hire.job !== WorkerJob.None;
        if (!onDuty && tick >= agent.bb.num("giftSnoozeUntil", 0)) {
          const target = entityByPid(world, proj.targetPid, false);
          const tt = target !== undefined ? world.get(target, Transform) : undefined;
          const t = world.get(self, Transform);
          if (target !== undefined && tt && t && Math.hypot(tt.x - t.x, tt.y - t.y) <= PROJECTS.giftSenseTiles) {
            view.projectTarget = { id: target, x: tt.x, y: tt.y };
          }
        }
      } else if (intents) intents.delete(me);
    } else if (intents && me) intents.delete(me);
  }
}

// ---------------- behaviour: carry the gift over (the system performs the transfer) ----------------

type Ctx = AgentContext<AgentWorldView & ProjectSensors>;
const step01 = { type: "step" as const, at: 0.5 };

export function projectBehaviors(): GameBehavior[] {
  return [
    { name: "deliver_gift", chatOnStart: "give_gift", scheduleBonus: 0.3,
      considerations: [
        { name: "target", curve: step01, input: (c: Ctx) => (c.world.projectTarget ? 1 : 0) },
        // Player orders outrank a personal project: any assigned hire job zeroes this
        // behaviour (ADR-800 pattern) — the project pauses, progress kept.
        { name: "notOnDuty", curve: step01, input: (c: Ctx) => (c.world.hire && c.world.hire.job !== WorkerJob.None ? 0 : 1) },
        { name: "safe", curve: step01, input: (c: Ctx) => (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3) ? 0 : 1) },
      ],
      run: (c: Ctx, o) => {
        const g = c.world.projectTarget; if (!g) return false;
        const d = Math.hypot(g.x - c.self.x, g.y - c.self.y);
        if (d <= PROJECTS.giftReachTiles) { o.moveX = 0; o.moveY = 0; return; } // in reach: the gift system performs the gift
        goTo(c, o, g.x, g.y);
        if (stuckOn(c, g.x, g.y, 100)) { c.bb.set("giftSnoozeUntil", c.self.tick + 1200); return false; }
        return;
      } },
  ];
}

// ---------------- execution (world-side system) ----------------

/**
 * One gift pass (giftSystem gates it to the aid cadence; tests call it directly).
 * Every sensor-side fact is re-validated here — the giver is off duty, alive, still
 * carrying the gift; the receiver is alive and in reach — because the world may have
 * moved on since the giver's last think. A bot on a hire job is skipped, not failed:
 * its project is paused and its intent stays fresh for when it is its own again.
 */
export function observeGifts(world: World): void {
  if (!world.isRegistered(PlayerId) || !world.isRegistered(Worker)) return; // worlds with no people have no gifts
  const intents = world.getResource(GiftIntentRes);
  if (!intents || !intents.size) return;
  for (const [giverPid, intent] of [...intents]) {
    if (world.tick - intent.tick > PROJECTS.intentFreshTicks) { intents.delete(giverPid); continue; }
    const giver = entityByPid(world, intent.giverPid, true);
    if (!giver || world.has(giver, Dead)) { intents.delete(giverPid); continue; }
    const w = world.get(giver, Worker)!;
    if (w.owner !== 0 && w.job !== WorkerJob.None) continue; // on a hire job: the employer's orders own its hands
    if (countItem(world, giver, intent.item) === 0) { intents.delete(giverPid); continue; }
    const target = entityByPid(world, intent.targetPid, false);
    if (!target || world.has(target, Dead)) { intents.delete(giverPid); continue; }
    const gt = world.get(giver, Transform); const tt = world.get(target, Transform);
    if (!gt || !tt) continue;
    if (Math.hypot(tt.x - gt.x, tt.y - gt.y) > PROJECTS.giftReachTiles) continue;
    if (transferItem(world, giver, target, intent.item, 1) > 0) {
      noteGift(world, intent.giverPid, intent.targetPid, intent.item, world.tick);
      intents.delete(giverPid);
    }
  }
}

/** The registered system (install.ts runs it on the aid cadence). */
export function giftSystem(world: World): void {
  if (!isAuthority(world)) return;
  observeGifts(world);
}
