/**
 * ADR-801 (item 2): grief and morale for AI humans.
 *
 * When a bot dies, its clanmates react through systems that already exist — no parallel
 * machinery:
 * - The death itself is recorded by a Died subscription (installGrief, the installStanding
 *   pattern: authority only, once per world) into a small world-side log resource — tribe,
 *   victim pid, killer pid (player OR bot, via VitalsState.lastDamageSource with the
 *   ADR-791 attacker record as fallback), place and tick. No new component, no schema
 *   change; the log is session state like ADR-791's attacker records.
 * - Each clanmate's next think (fillGriefSensors, from buildAgentView) consumes fresh
 *   same-tribe entries once: the mood term lands in the EXISTING life state
 *   (LifeState.lastGriefTick, read by deriveMood — ~1.5 days of the "weary" label with a
 *   social pull), and the killer is noted in the bot's personal social memory with the
 *   strong "killed" event (ADR-801 item 1), which can veto that killer's future hires.
 *   A bot that was itself killed notes its own killer the same way when it next thinks.
 * - The grief GOAL is a low-priority behaviour (mourn): walk to the death spot (where the
 *   death bag lies), linger briefly, resume. It scores 0 for a bot on any hire job (the
 *   ADR-800 head_home pattern — player orders outrank grief), is zeroed for sick bots by
 *   withSickRest (not in the exempt set), and yields to any zombie nearby; flee / fight /
 *   self-care all outrank it in the ordinary utility scoring.
 */
import { defineResource, PlayerId, Transform, type Agent, type AgentContext, type Entity, type World } from "@engine/core";
import { VitalsState, Worker, WorkerJob } from "../components.js";
import { Died } from "../events.js";
import { isAuthority } from "../config.js";
import { tribeOf } from "../building/place.js";
import { standingAttackerOf } from "../standing.js";
import { lifeStateOf, markAiLifeDirty } from "./life.js";
import { affinityOf, noteSocialEvent, SOCIAL_AFFINITY } from "./social_memory.js";
import { BONDS } from "./bonds.js"; // ADR-805: a friend's death tops the grief scale, across clan lines
import { goTo } from "./base_behaviors.js";
import { stuckOn } from "./autonomy.js";
import type { AgentWorldView, GameBehavior } from "../agents.js";

export const GRIEF = {
  /** Clanmates farther than this from the death spot feel the mood but gain no goal. */
  rangeTiles: 48,
  /** A death stays mournable this long after it happens (the mood lasts far longer). */
  goalWindowTicks: 36000,
  /** How long the bot stands at the spot before resuming (30 s at 20 tps). */
  lingerTicks: 600,
  /** Deaths remembered in the world log; older ones are pruned as new ones land. */
  logCap: 32,
} as const;

export interface GriefEntry { seq: number; tribe: number; victimPid: number; killerPid: number; x: number; y: number; tick: number }
export interface GriefLog { seq: number; entries: GriefEntry[] }
export const GriefLogRes = defineResource<GriefLog>("gameplay.GriefLog");

const pidOf = (world: World, e: Entity): number => (world.isRegistered(PlayerId) && world.has(e, PlayerId) ? world.getField(e, PlayerId, "id") ?? 0 : 0);

const installed = new WeakSet<World>();
/**
 * Died subscription (called from installGameplay, once per world): records AI-human deaths
 * in the grief log. Authority only; animals, zombies and tribeless bots leave no entry.
 */
export function installGrief(world: World): void {
  if (installed.has(world)) return;
  installed.add(world);
  world.events.on(Died, (p: { entity: Entity }) => {
    if (!isAuthority(world)) return;
    const e = p.entity;
    if (!world.has(e, Worker)) return;
    const tribe = tribeOf(world, e); const victimPid = pidOf(world, e);
    if (!tribe || !victimPid) return;
    const t = world.get(e, Transform); if (!t) return;
    let killerPid = 0;
    const src = ((world.has(e, VitalsState) ? (world.getField(e, VitalsState, "lastDamageSource") ?? 0) : 0) || (standingAttackerOf(world, e) ?? 0)) as Entity;
    if (src && src !== e) killerPid = pidOf(world, src);
    if (killerPid === victimPid) killerPid = 0;
    let log = world.getResource(GriefLogRes);
    if (!log) { log = { seq: 0, entries: [] }; world.setResource(GriefLogRes, log); }
    log.entries.push({ seq: ++log.seq, tribe, victimPid, killerPid, x: t.x, y: t.y, tick: world.tick });
    if (log.entries.length > GRIEF.logCap) log.entries.splice(0, log.entries.length - GRIEF.logCap);
  });
}

export interface GriefSensors {
  /** ADR-801: the death this bot is currently moved to mourn (nearest fresh, unmourned, in range). */
  grief?: { x: number; y: number; seq: number };
}

/**
 * Fill the grief sensor (think cadence, from buildAgentView). One-time effects (mood stamp,
 * killer affinity) are consumed once per death via the blackboard seq; the goal is re-derived
 * every think from fresh entries so a bot that comes into range — or comes off a hire job —
 * within the window still gets its chance to mourn.
 */
export function fillGriefSensors(world: World, self: Entity, view: AgentWorldView & GriefSensors, agent: Agent): void {
  delete view.grief;
  const log = world.getResource(GriefLogRes); if (!log || !log.entries.length) return;
  const tribe = tribeOf(world, self); if (!tribe) return;
  const me = pidOf(world, self); const tick = world.tick;
  const seen = agent.bb.num("griefSeenSeq", 0);
  // ADR-805: a death reaches this bot when the victim was its clanmate — or its
  // FRIEND, whatever clan the friend belonged to (bonds are per-person, cross-clan).
  // A friend's death also lands at the top of the grief scale: the mood stamp is
  // extended by BONDS.griefFriendBonusTicks, lengthening the same "weary" span
  // deriveMood already reads — no second grief system.
  const reaches = (e: GriefEntry): boolean => e.tribe === tribe || (e.victimPid !== me && affinityOf(agent, e.victimPid) >= SOCIAL_AFFINITY.friendAt);
  if (log.seq > seen) {
    const st = lifeStateOf(agent, tick);
    for (const e of log.entries) {
      if (e.seq <= seen || !reaches(e)) continue;
      if (e.victimPid === me) {
        if (e.killerPid) noteSocialEvent(agent, e.killerPid, "killed", e.tick); // I remember who killed me
        continue;
      }
      // The log is session-scoped and capped, so every unseen entry is recent history: stamp
      // the mood (its remaining span is measured from the death tick, so learning late just
      // shortens it) and record the killer.
      const friend = affinityOf(agent, e.victimPid) >= SOCIAL_AFFINITY.friendAt;
      const stamp = friend ? e.tick + BONDS.griefFriendBonusTicks : e.tick;
      if (stamp > st.lastGriefTick) { st.lastGriefTick = stamp; markAiLifeDirty(agent, tick); }
      if (e.killerPid && e.killerPid !== me) noteSocialEvent(agent, e.killerPid, "killed", e.tick);
    }
    agent.bb.set("griefSeenSeq", log.seq);
  }
  const t = world.get(self, Transform); if (!t) return;
  const mourned = agent.bb.num("griefMournedSeq", 0);
  for (const e of log.entries) {
    if (!reaches(e) || e.victimPid === me || e.seq <= mourned) continue;
    if (tick - e.tick > GRIEF.goalWindowTicks) continue;
    if (Math.hypot(t.x - e.x, t.y - e.y) > GRIEF.rangeTiles) continue;
    view.grief = { x: e.x, y: e.y, seq: e.seq }; // ascending seq: the latest death wins
  }
}

type Ctx = AgentContext<AgentWorldView & GriefSensors>;
const step01 = { type: "step" as const, at: 0.5 };

export function griefBehaviors(): GameBehavior[] {
  return [
    { name: "mourn", scheduleBonus: 0.3,
      considerations: [
        { name: "grieving", curve: step01, input: (c: Ctx) => (c.world.grief ? 1 : 0) },
        // Player orders outrank grief: any assigned hire job zeroes this behaviour (ADR-800 pattern).
        { name: "notOnDuty", curve: step01, input: (c: Ctx) => (c.world.hire && c.world.hire.job !== WorkerJob.None ? 0 : 1) },
        { name: "safe", curve: step01, input: (c: Ctx) => (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3) ? 0 : 1) },
      ],
      run: (c: Ctx, o) => {
        const g = c.world.grief; if (!g) return false;
        const d = Math.hypot(g.x - c.self.x, g.y - c.self.y);
        if (d > 2) {
          goTo(c, o, g.x, g.y);
          if (stuckOn(c, g.x, g.y, 100)) { c.bb.set("griefMournedSeq", g.seq); return false; }
          return;
        }
        o.moveX = 0; o.moveY = 0; // stand at the spot a while
        if (c.bb.num("griefLingerSeq", -1) !== g.seq) { c.bb.set("griefLingerSeq", g.seq); c.bb.set("griefLingerAt", c.self.tick); return; }
        if (c.self.tick - c.bb.num("griefLingerAt", c.self.tick) >= GRIEF.lingerTicks) { c.bb.set("griefMournedSeq", g.seq); return false; }
        return;
      } },
  ];
}
