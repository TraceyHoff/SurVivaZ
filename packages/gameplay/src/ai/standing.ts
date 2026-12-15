/**
 * ADR-791: standing with AI survivor groups. Where ADR-444's social memory is one bot's
 * personal trust in a player, standing is the whole group's view: a per-player, per-tribe
 * (tribe = clan id) score in -100..100, stored on the player in the Standing component
 * (networked + persistent — it rides the player save path).
 *
 * Movers, all observed on this system's slow cadence from records the sim already keeps —
 * no new per-tick scans:
 *   hit a member (combat's lastAttacker, ADR-194) ......... -3 per landed hit observed
 *   kill a member (VitalsState.lastDamageSource) ......... -25
 *   kill the group's tamed mount ......................... -12
 *   hire a member (recruitment.ts calls addStanding) ...... +12
 *   time .................................................. 1 point per game day toward 0
 * Effects: recruitment prices / refuses hires by standing on top of per-bot trust, and a
 * group at hostile standing lets its turrets and traps target the player (combat/defenses.ts).
 * Deliberate cuts: group members do not hunt the player down themselves (their defence is
 * their turrets, traps and refusal to deal), and there is no gift / quest / diplomacy UI.
 */
import { entityIndex, PlayerId, type Entity, type World } from "@engine/core";
import { DamageCause, Dead, Mount, STANDING_MAX, Standing, VitalsState, Worker } from "../components.js";
import { addStanding, noteStandingAttacker, standingAttackerOf, STANDING } from "../standing.js";
import { Damaged } from "../events.js";
import { gameplayDefs, isAuthority } from "../config.js";

const installed = new WeakSet<World>();
/**
 * Damaged subscription (called from installGameplay, once per world): records the last
 * human attacker of every bot and tamed mount, so kills can be attributed even though
 * animals carry no VitalsState damage record. Authority only; replay discards events.
 */
export function installStanding(world: World): void {
  if (installed.has(world)) return;
  installed.add(world);
  world.events.on(Damaged, (p: { target: Entity; source: Entity; cause: number }) => {
    if (!isAuthority(world) || p.cause !== DamageCause.Combat) return;
    if (!p.source || !isHumanPlayer(world, p.source)) return;
    if (world.has(p.target, Worker) || (world.isRegistered(Mount) && world.has(p.target, Mount)))
      noteStandingAttacker(world, p.target, p.source);
  });
}
import { tribeOf } from "../building/place.js";
import { lastAttacker } from "../combat/combat.js";
import { DEFAULT_TICK_HZ } from "@engine/core";

// ---- the observer ----------------------------------------------------------------------------

interface StandingWatch { hits: Map<Entity, number>; kills: Set<Entity>; day: number }
const watches = new WeakMap<World, StandingWatch>();
const watchOf = (w: World): StandingWatch => { let s = watches.get(w); if (!s) watches.set(w, (s = { hits: new Map(), kills: new Set(), day: -1 })); return s; };

const isHumanPlayer = (world: World, e: Entity): boolean =>
  world.isRegistered(PlayerId) && world.has(e, PlayerId) && !world.has(e, Worker);

/** One observation pass (standingSystem gates it to a 20-tick cadence; tests call it directly). */
export function observeStanding(world: World): void {
  const watch = watchOf(world);
  // Kills and hits on group members, and kills of their tamed mounts.
  for (const bot of world.query([Worker])) {
    const tribe = tribeOf(world, bot);
    if (!tribe) continue;
    if (world.has(bot, Dead)) {
      if (watch.kills.has(bot)) continue;
      watch.kills.add(bot);
      const src = (world.has(bot, VitalsState) ? (world.getField(bot, VitalsState, "lastDamageSource") ?? 0) : 0) || (standingAttackerOf(world, bot) ?? 0);
      if (src && isHumanPlayer(world, src as Entity) && tribeOf(world, src as Entity) !== tribe)
        addStanding(world, src as Entity, tribe, STANDING.kill);
      continue;
    }
    const hit = lastAttacker(world, bot);
    if (hit && hit.tick > (watch.hits.get(bot) ?? -1)) {
      watch.hits.set(bot, hit.tick);
      if (isHumanPlayer(world, hit.e) && tribeOf(world, hit.e) !== tribe)
        addStanding(world, hit.e, tribe, STANDING.hit);
    }
  }
  // (Killed mounts are NOT observed here: mountDied strips the Mount component a tick after
  // death, long before this cadence could see one — mounts.ts hooks the death itself instead.)
  if (watch.kills.size > 1024) watch.kills.clear(); // corpses are long gone by then; the cap is a safety valve
  // Decay: a point a day toward 0 for everyone, on the day boundary.
  const dayTicks = Math.max(1, Math.round(gameplayDefs(world).environment.dayLengthSeconds * DEFAULT_TICK_HZ));
  const day = Math.floor(world.tick / dayTicks);
  if (watch.day < 0) watch.day = day;
  while (watch.day < day) {
    watch.day++;
    for (const p of world.query([Standing])) {
      const st = world.store(Standing); const s = st.slot(entityIndex(p)); if (s < 0) continue;
      const data = st.data as unknown as Record<string, number[]>; const scores = data.score!;
      let changed = false;
      for (let i = 0; i < STANDING_MAX; i++) {
        const v = scores[s * STANDING_MAX + i]!;
        if (v > 0) { scores[s * STANDING_MAX + i] = v - STANDING.decayPerDay; changed = true; }
        else if (v < 0) { scores[s * STANDING_MAX + i] = v + STANDING.decayPerDay; changed = true; }
      }
      if (changed) st.markChanged(entityIndex(p));
    }
  }
}

/** The registered system (install.ts runs it on a 20-tick cadence). */
export function standingSystem(world: World): void {
  observeStanding(world);
}
