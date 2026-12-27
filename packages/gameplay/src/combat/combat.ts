/**
 * Basic combat (authority): Attack intent -> weapon from the held item (fists fallback), cooldown, range (+ slack),
 * stamina; damage to creatures (Health) or structures (batched piece damage x weapon.structureMul).
 * Death is handled by vitals deathSystem (hp <= 0 -> Dead); zombie corpses are removed after corpseSeconds.
 * The owning client may predict the swing (cooldown/stamina/AnimState) but never damage.
 */
import { blockMul, isCrouched, stanceMode, wake } from "../stance.js";
import { QUALITY_DAMAGE_MUL, slotQuality } from "../quality.js";
import { StanceMode } from "../components.js";
import { AimMode, entityIndex, NetId, Transform, type Entity, type World } from "@engine/core";
import { Anim, AnimState, Attacker, BuildPiece, DamageCause, Worn, Dead, Equipment, Health, HitReact, IntentAction, Inventory, NO_SLOT, PlayerIntent, Survival, VitalsState, WeaponState, Zombie } from "../components.js";
import { gameplayDefs, isAuthority, rangeSlack } from "../config.js";
import { secondsToTicks, DamageType, type WeaponDef } from "../defs.js";
import { AttackSwing, Damaged, emit } from "../events.js";
import { isBrokenSlot, slotItem, wearDurability } from "../inventory.js";
import { damagePiece } from "../building/integrity.js";
import { makeNoise } from "../systems/noise.js";
import { distance } from "../systems/fuel.js";
import { spendStamina } from "../systems/vitals.js";
import { checkHit, tagCombat } from "./pvp.js";
import { rollTypedInjuries } from "../diseases.js";
import { startAnimalBleed } from "./animal_bleed.js";
import { installSpatialIndex } from "@engine/world";
import { Animal, Driver, Mount, Pet, Riding } from "../components.js";
import { mountOfRider, MOUNT_TUNING } from "../mount_defs.js";
import { dropZombieLoot } from "../population.js";
import { damageMulFor } from "../skills/tree.js";
import { isCreativePlayer } from "../creative.js";
import { pendingReady } from "../ready.js";
import { isUiShielded } from "../ui_shield.js";
import { Progression } from "../components.js";
import { armorReduce, detonateArea, igniteTarget, REMOTE_DETONATOR_RANGE, resolveAttack, settleThrownHit, settleThrownMiss, spendRound, throwExplosive, triggerRemoteDetonator } from "./arms.js";
import { applyDot, applyShock, smokeSightMul } from "./effects.js";
import { resistMul, setProfile } from "./gear_sets.js";
import { Tribe } from "../components.js";
import { settleRangedShot } from "./projectiles.js";

export const FISTS: WeaponDef = { damage: 5, range: 1.0, cooldownSeconds: 0.4, staminaCost: 3, structureMul: 0.2, damageType: DamageType.Blunt };
/** ADR-714: damage multiplier from the held weapon's slot quality (1 for fists/empty). */
export function heldQualityMul(world: World, e: Entity): number {
  const slot = world.getField(e, Equipment, "mainHandSlot");
  if (slot === undefined || slot === NO_SLOT || !world.has(e, Inventory)) return 1;
  return QUALITY_DAMAGE_MUL[slotQuality(world, e, slot)] ?? 1;
}
export function heldWeapon(world: World, e: Entity): WeaponDef {
  const slot = world.getField(e, Equipment, "mainHandSlot");
  if (slot === undefined || slot === NO_SLOT || !world.has(e, Inventory)) return FISTS;
  // ADR-474: a broken weapon is unusable — the hand falls back to fists (the same fallback as an empty hand).
  if (isBrokenSlot(world, e, slot, gameplayDefs(world))) return FISTS;
  return gameplayDefs(world).items.get(slotItem(world, e, slot).item)?.weapon ?? FISTS;
}

/**
 * Primary-button melee target for a human (ADR-107): the nearest live zombie or animal within the held weapon's
 * melee reach (+0.4 + slack, the same reach combatSystem checks). Players, structures and pets (ADR-145) are never
 * auto-targeted (PvP / demolition / hurting a pet stay explicit), so a gathering bot or player does not swing at a pet. undefined -> the button falls back to gathering.
 */
export function nearestMeleeTarget(world: World, e: Entity): Entity | undefined {
  const t = world.get(e, Transform); if (!t) return undefined;
  const reach = heldWeapon(world, e).range + 0.4 + rangeSlack(world, e);
  let best: Entity | undefined; let bd = Infinity;
  for (const o of installSpatialIndex(world).queryRadius(t.x, t.y, reach)) {
    if (!autoTargetable(world, e, o)) continue;
    const d = distance(world, e, o); if (d <= reach && d < bd) { bd = d; best = o; }
  }
  return best;
}

/** ADR-755: may the attack button auto-target this entity? Live zombies / animals only — players,
 * structures, pets (ADR-145) and tamed mounts (ADR-319) stay explicit, never swung at by accident.
 * Exported for ADR-776: the target lock validates against the same test. */
export const autoTargetable = (world: World, e: Entity, o: Entity): boolean =>
  o !== e && world.isAlive(o) && world.has(o, Health) && !world.has(o, Dead) && (world.has(o, Zombie) || world.has(o, Animal)) && !world.has(o, Pet) && !(world.isRegistered(Mount) && world.has(o, Mount));

/**
 * ADR-755: extra distance (tiles) beyond the swing reach at which a melee target can be ACQUIRED,
 * and how far combatSystem will step the attacker in to land the blow. Chasing prey at a run, the
 * press almost never coincides with a tick where the gap is already inside the swing reach, so
 * attacks while moving whiffed even at touching distance; the target is now acquired a step early
 * and the swing lunges the shortfall.
 */
export const ATTACK_STEP = 1.0;

/** ADR-755: the held item's ranged def when the held item is an unbroken ranged weapon. */
function heldRanged(world: World, e: Entity): { range: number } | undefined {
  const slot = world.getField(e, Equipment, "mainHandSlot");
  if (slot === undefined || slot === NO_SLOT || !world.has(e, Inventory)) return undefined;
  if (isBrokenSlot(world, e, slot, gameplayDefs(world))) return undefined;
  return gameplayDefs(world).items.get(slotItem(world, e, slot).item)?.ranged ?? undefined;
}

/**
 * ADR-755: the attack button's target picker (the server's applyInput uses this for humans;
 * nearestMeleeTarget above stays the strict in-reach picker other callers rely on).
 *  - Melee weapon: the nearest auto-targetable creature within swing reach + ATTACK_STEP
 *    (combatSystem steps in for the shortfall).
 *  - Ranged weapon: creatures out to the weapon's ranged reach, chosen by the player's aim —
 *    a world-point aim (mouse) picks the creature nearest the aim point (within 4 tiles of it);
 *    a direction aim (stick / touch) picks the nearest creature inside the ±60° facing cone
 *    (the ADR-521 cone). Point-blank creatures are always eligible by nearness: at arm's length
 *    a ranged weapon melees (resolveAttack), so the closest thing is the right target there.
 */
/**
 * ADR-776: every creature the attack button could pick right now, in the picker's own
 * preference order — nearestAttackTarget is element 0, and the target lock cycles this list.
 * Scores are exactly ADR-755's (melee: distance; ranged: distance at point-blank, aim distance
 * + 3 for a world-point aim, distance + 3 inside the facing cone), and the sort is stable, so
 * ties keep the spatial index's order just like the old first-wins scan.
 */
export function attackTargetCandidates(world: World, e: Entity, aim?: { x: number; y: number; mode?: number }): Entity[] {
  const t = world.get(e, Transform); if (!t) return [];
  const slack = rangeSlack(world, e);
  const meleeReach = heldWeapon(world, e).range + 0.4 + slack;
  const ranged = heldRanged(world, e);
  const scored: { o: Entity; s: number }[] = [];
  if (!ranged) {
    const reach = meleeReach + ATTACK_STEP;
    for (const o of installSpatialIndex(world).queryRadius(t.x, t.y, reach)) {
      if (!autoTargetable(world, e, o)) continue;
      const d = distance(world, e, o); if (d <= reach) scored.push({ o, s: d });
    }
  } else {
    const reach = ranged.range + slack;
    const worldPoint = aim !== undefined && aim.mode === AimMode.WorldPoint;
    const dir = worldPoint ? undefined : aim && (Math.abs(aim.x) > 1e-6 || Math.abs(aim.y) > 1e-6) ? { x: aim.x, y: aim.y } : { x: Math.cos(t.facing ?? 0), y: Math.sin(t.facing ?? 0) };
    const dl = dir ? Math.hypot(dir.x, dir.y) || 1 : 1;
    for (const o of installSpatialIndex(world).queryRadius(t.x, t.y, reach)) {
      if (!autoTargetable(world, e, o)) continue;
      const oT = world.get(o, Transform)!; const dx = oT.x - t.x, dy = oT.y - t.y; const d = Math.hypot(dx, dy); if (d > reach) continue;
      if (d <= meleeReach + ATTACK_STEP) { scored.push({ o, s: d }); continue; } // point-blank: nearest wins
      if (worldPoint) { const ad = Math.hypot(oT.x - aim!.x, oT.y - aim!.y); if (ad <= 4) scored.push({ o, s: ad + 3 }); continue; }
      if (dir && d > 1e-6 && (dx * dir.x + dy * dir.y) / (d * dl) < 0.5) continue; // outside the ±60° cone
      scored.push({ o, s: d + 3 });
    }
  }
  scored.sort((a, b) => a.s - b.s);
  return scored.map((x) => x.o);
}

export function nearestAttackTarget(world: World, e: Entity, aim?: { x: number; y: number; mode?: number }): Entity | undefined {
  return attackTargetCandidates(world, e, aim)[0];
}

/** ADR-776: the distance (tiles) at which the attack button can ACQUIRE a target with the held
 * weapon — melee: swing reach + the ADR-755 step-in; ranged: the weapon's ranged reach + slack. */
export function attackAcquireReach(world: World, e: Entity): number {
  const slack = rangeSlack(world, e);
  const ranged = heldRanged(world, e);
  return ranged ? ranged.range + slack : heldWeapon(world, e).range + 0.4 + slack + ATTACK_STEP;
}

/** ADR-776: how far (tiles) a locked target may drift beyond the acquisition reach before the
 * lock drops — you keep your mark on a fleeing creature a little past bow range, not forever. */
export const TARGET_LOCK_GRACE = 2;
/** ADR-776: per-attacker target locks (sim-local, server — the WeakMap pattern of lastHits). */
const targetLocks = new WeakMap<World, Map<Entity, Entity>>();
const targetLocksOf = (w: World): Map<Entity, Entity> => { let m = targetLocks.get(w); if (!m) targetLocks.set(w, (m = new Map())); return m; };
/** The attacker's lock, validated: a dead attacker, or a target that died, stopped being
 * auto-targetable (tamed / petted), or drifted past acquisition reach + grace, drops it. */
export function targetLockOf(world: World, e: Entity): Entity | undefined {
  const m = targetLocks.get(world); const t = m?.get(e); if (t === undefined) return undefined;
  if (world.has(e, Dead) || !world.get(e, Transform) || !autoTargetable(world, e, t) || distance(world, e, t) > attackAcquireReach(world, e) + TARGET_LOCK_GRACE) { m!.delete(e); return undefined; }
  return t;
}
export function setTargetLock(world: World, e: Entity, t: Entity | undefined): void {
  if (t === undefined) targetLocks.get(world)?.delete(e); else targetLocksOf(world).set(e, t);
}
/** Cycle the lock to the next candidate in the picker's preference order (wrapping). With no
 * live lock it takes the first candidate — the same target an attack press would pick; with no
 * candidates at all it clears the lock. */
export function cycleTargetLock(world: World, e: Entity, aim?: { x: number; y: number; mode?: number }): Entity | undefined {
  const cands = attackTargetCandidates(world, e, aim);
  if (!cands.length) { setTargetLock(world, e, undefined); return undefined; }
  const cur = targetLockOf(world, e); const i = cur === undefined ? -1 : cands.indexOf(cur);
  const next = cands[(i + 1) % cands.length]!;
  setTargetLock(world, e, next); return next;
}
/** Any auto-targetable creature within r of the attacker (the touch Target button's context). */
export function hostileNear(world: World, e: Entity, r: number): Entity | undefined {
  const t = world.get(e, Transform); if (!t) return undefined;
  for (const o of installSpatialIndex(world).queryRadius(t.x, t.y, r)) if (autoTargetable(world, e, o) && distance(world, e, o) <= r) return o;
  return undefined;
}

export function setAnim(world: World, e: Entity, anim: Anim): void {
  const cur = world.getField(e, AnimState, "anim");
  if (cur === undefined) world.add(e, AnimState, { anim, startTick: world.tick });
  else if (cur !== anim) world.set(e, AnimState, { anim, startTick: world.tick });
}

/** Applies damage (authority): creatures lose hp now; structures get batched damage. */
/** Creature damage is reduced by worn armor (Combat / Explosion causes; `pierce` 0..1 ignores part of it). */
/** ADR-194: the last living attacker of each damaged entity (sim-local, server) — day-calm zombies retaliate against it. */
const lastHits = new WeakMap<World, Map<Entity, { e: Entity; tick: number }>>();
const lastHitsOf = (w: World): Map<Entity, { e: Entity; tick: number }> => { let m = lastHits.get(w); if (!m) lastHits.set(w, (m = new Map())); return m; };
export function lastAttacker(world: World, e: Entity): { e: Entity; tick: number } | undefined {
  const m = lastHits.get(world); const h = m?.get(e); if (h && !world.isAlive(e)) { m!.delete(e); return undefined; } return h;
}
/** ADR-244: blocks only stop melee: the attacker stands within 2.5 tiles. */
function isMeleeRange(world: World, a: Entity, b: Entity): boolean { const ta = world.get(a, Transform), tb = world.get(b, Transform); return !!ta && !!tb && Math.hypot(ta.x - tb.x, ta.y - tb.y) <= 2.5; }
export function applyDamage(world: World, target: Entity, amount: number, source: Entity, cause: DamageCause = DamageCause.Combat, pierce = 0, nested = false, damageType: DamageType = DamageType.None, shock = false): void {
  if (!isAuthority(world) || world.isReplaying || amount <= 0 || !world.isAlive(target)) return;
  if (cause === DamageCause.Combat && world.has(source, Progression)) { // ADR-113 weapon mastery / berserker
    const eq = world.get(source, Equipment); const held = eq && eq.mainHandSlot !== NO_SLOT ? slotItem(world, source, eq.mainHandSlot) : undefined;
    amount *= damageMulFor(world, source, held?.count ? gameplayDefs(world).items.get(held.item)?.key : undefined);
  }
  if (world.has(target, BuildPiece)) { damagePiece(world, target, amount, source, cause); return; }
  const hp = world.getField(target, Health, "hp"); if (hp === undefined || world.has(target, Dead)) return;
  // ADR-581: a Creative-world human player takes no damage of any cause — no hp loss, no Damaged
  // event (so no wound-infection or bleeding rolls), no hit react, no wake-up. Their mount is a
  // creature, not a player: it still takes its share below when the hit lands on it directly.
  if (isCreativePlayer(world, target)) return;
  // ADR-642: a joined player still loading in (Task 14's PlayerReady not yet flipped) takes no damage of
  // any cause — the vitals/disease/spoilage freeze extends to hits. The build-first entry flow can hold a
  // player in that state through character creation (minutes, not the old loading-screen seconds), and a
  // survivor who cannot see or act must not be killable. No Damaged event, no wake-up, no lastHit.
  if (pendingReady(world, target)) return;
  // ADR-691: a player with the pause menu, guide, or world map open cannot see or fight back,
  // so a zombie's or creature's hit does not land on them (their targeting already stands
  // down — this covers a swing already in flight). Environmental harm still applies.
  if ((cause === DamageCause.Combat || cause === DamageCause.Contact) && isUiShielded(world, target) && (world.has(source, Zombie) || world.has(source, Animal))) return;
  if ((cause === DamageCause.Combat || cause === DamageCause.Explosion) && world.isRegistered(Riding) && world.has(target, Riding)) {
    // ADR-319: the mount takes its share of a hit on its rider (each side then reduced by its own armor + saddle)
    const m = mountOfRider(world, target);
    if (m !== undefined && m !== source && !world.has(m, Dead)) { const share = MOUNT_TUNING.riderDamageShare; applyDamage(world, m, amount * (1 - share), source, cause, pierce, true, damageType); amount *= share; }
  }
  if (cause === DamageCause.Combat || cause === DamageCause.Explosion) amount = armorReduce(world, target, amount, pierce);
  // Pair 2: theme armor typed resistances + set bonuses (scrap melee reduction), and the Ghillie 5pc ambush bonus.
  if (!world.has(target, BuildPiece)) {
    amount *= resistMul(world, target, source, cause, damageType, shock);
    if (cause === DamageCause.Combat && source !== 0 && source !== target && world.isAlive(source) && isCrouched(world, source) && !isMeleeRange(world, target, source) && world.isRegistered(Worn)) {
      const sp = setProfile(world, source);
      if (sp.ambushRangedMul > 1) { amount *= sp.ambushRangedMul; if (sp.ambushCritChance > 0 && world.rngFor("gear.ambush", source).next() < sp.ambushCritChance) amount *= 1.5; }
    }
  }
  if (stanceMode(world, target) === StanceMode.Sleep) wake(world, target); // ADR-244: damage wakes a sleeper
  let blocked = false;
  if (cause === DamageCause.Combat && source !== 0 && source !== target && isMeleeRange(world, target, source)) {
    const mul = blockMul(world, target, source); if (mul < 1) blocked = true; amount *= mul; // ADR-244 / ADR-298
    if (blocked && world.isRegistered(Worn) && world.has(target, Worn)) amount *= 1 - setProfile(world, target).blockBonus; // Pair 2: Salvaged Riot 5pc shield block synergy
  }
  // Pair 2: Scrap Road-Warrior 5pc thorns — a melee attacker takes a share of the blow back (never chains).
  if (!nested && cause === DamageCause.Combat && source !== 0 && source !== target && world.isAlive(source) && world.has(source, Health) && !world.has(source, BuildPiece) && isMeleeRange(world, target, source) && world.isRegistered(Worn) && world.has(target, Worn)) {
    const thorns = setProfile(world, target).thornsFrac;
    if (thorns > 0 && amount > 0) applyDamage(world, source, amount * thorns, target, DamageCause.Combat, 0, true, DamageType.Piercing);
  }
  world.setField(target, Health, "hp", Math.max(0, hp - amount));
  if (world.has(target, VitalsState)) { world.setField(target, VitalsState, "lastDamageCause", cause); world.setField(target, VitalsState, "lastDamageSource", source); }
  emit(world, Damaged, { target, source, amount, cause, damageType });
  // ADR-861 (was ADR-492): typed injuries — the weapon's damage type decides the wound a landed hit
  // leaves (diseases.ts rollTypedInjuries): Piercing bleeds + cuts, Slashing cuts, Blunt/Blast bruises.
  // Outermost call only (nested = the mount-share recursion: a rider hit must not roll once for the
  // mount and once for the rider), only when the target survived, and only for typed hits — untyped
  // damage (falls, starvation, disease, weather) leaves no weapon wound. A pierced ANIMAL gets the
  // mechanical bleed instead (combat/animal_bleed.ts): animals hold no Diseases.
  if (!nested && hp - amount > 0 && damageType !== DamageType.None) {
    if (world.has(target, Survival)) rollTypedInjuries(world, target, amount, damageType);
    else if (damageType === DamageType.Piercing) startAnimalBleed(world, target, amount);
  }
  if (source !== 0 && source !== target && world.isAlive(source)) lastHitsOf(world).set(target, { e: source, tick: world.tick }); // ADR-194 retaliation
  if (cause === DamageCause.Combat || cause === DamageCause.Explosion) tagCombat(world, source, target);
  // ADR-193: sourceless hits (sunlight, a creature's own fire) carry no attacker: no Hurt anim / knockback flinch,
  // which read as being struck by an invisible force. The HitReact still goes out (hp bar + cause-coloured sizzle).
  // ADR-298: a blow that lands on a held guard plays block_hit instead of Hurt.
  const directed = source !== 0 && source !== target && world.isAlive(source);
  if (directed && hp - amount > 0) {
    if (blocked) setAnim(world, target, Anim.BlockHit);
    else if (world.has(target, AnimState)) setAnim(world, target, Anim.Hurt);
  }
  if (hp - amount > 0) markHit(world, target, source, amount, cause);
}

/**
 * ADR-134: stamp a broadcast HitReact on a damaged creature/player (flinch direction from the attacker, attacker NetId).
 * Cosmetic + targeting only: no stun or forced movement, so PvP stays fair; clients turn it into a ~0.3 s flinch.
 */
export function markHit(world: World, target: Entity, source: Entity, amount: number, cause: DamageCause = DamageCause.Combat): void {
  const tt = world.get(target, Transform); if (!tt) return;
  const st = world.isAlive(source) && source !== target ? world.get(source, Transform) : undefined;
  let dir = 0;
  if (st) { const a = Math.atan2(tt.y - st.y, tt.x - st.x); dir = Math.round(((a / (2 * Math.PI)) + 1) * 256) & 255; }
  const src = st ? world.getField(source, NetId, "id") ?? 0 : 0;
  const v = { startTick: world.tick, dir, src, amount: Math.min(255, Math.max(1, Math.round(amount))), cause };
  if (world.has(target, HitReact)) world.set(target, HitReact, v); else world.add(target, HitReact, v);
}
/** Radians of a HitReact.dir byte. */
export const hitDirRad = (dir: number): number => (dir / 256) * 2 * Math.PI;

export function combatSystem(world: World, dt: number): void {
  const it = world.store(PlayerIntent); const authority = isAuthority(world); const noise = gameplayDefs(world).noise;
  for (const e of world.query([PlayerIntent, Attacker, Transform], [Dead])) {
    const s = it.slot(entityIndex(e));
    const act = it.data.action[s]!;
    if (act !== IntentAction.Attack && act !== IntentAction.Use) continue;
    if (world.tick < world.getField(e, Attacker, "cooldownUntilTick")!) continue;
    // Remote detonator works on Attack or Use with no target required
    const eqSlot = world.getField(e, Equipment, "mainHandSlot");
    const heldId = eqSlot !== undefined && eqSlot !== NO_SLOT && world.has(e, Inventory) ? slotItem(world, e, eqSlot).item : 0;
    const heldItemDef = heldId ? gameplayDefs(world).items.get(heldId) : undefined;
    if (heldItemDef && (heldItemDef.key === "remote_detonator" || heldItemDef.family === "detonator")) {
      world.setField(e, Attacker, "cooldownUntilTick", world.tick + secondsToTicks(0.4, dt));
      if (authority) {
        const fired = triggerRemoteDetonator(world, e, REMOTE_DETONATOR_RANGE, dt);
        if (fired > 0) makeNoise(world, e, noise.attack);
      }
      continue;
    }
    if (act !== IntentAction.Attack) continue;
    const target = it.data.target[s]!;
    // Placed explosives (mines / remote C4) can be planted at the player's feet when no target is selected
    if (heldItemDef?.explosive && (heldItemDef.explosive.mode === "proximity" || heldItemDef.explosive.mode === "remote") && (!world.isAlive(target) || world.has(target, Dead))) {
      world.setField(e, Attacker, "cooldownUntilTick", world.tick + secondsToTicks(0.5, dt));
      if (authority && eqSlot !== undefined && eqSlot !== NO_SLOT) {
        const pos = world.get(e, Transform)!;
        throwExplosive(world, e, eqSlot, heldId, pos.x, pos.y, dt);
        makeNoise(world, e, noise.attack * 0.5);
      }
      continue;
    }
    if (!world.isAlive(target) || !(world.has(target, Health) || world.has(target, BuildPiece)) || world.has(target, Dead)) continue;
    const w = heldWeapon(world, e); const slack = rangeSlack(world, e); const piece = world.has(target, BuildPiece);
    const melee = w.range + (piece ? 0.6 : 0.4) + slack; let dist = distance(world, e, target);
    const mode = resolveAttack(world, e, dist, melee, slack, dt);
    const reach = mode.kind === "melee" || mode.kind === "detonator" ? melee : mode.reach;
    if (dist > reach) {
      // ADR-755: melee step-in — a target acquired within ATTACK_STEP beyond the swing reach is
      // still hit: the attacker lunges the shortfall. Melee mode only (never a ranged / thrown /
      // explosive shot), and never from a vehicle seat or a mount's back (the seat does the moving).
      if (mode.kind !== "melee" || dist > reach + ATTACK_STEP || world.has(e, Driver) || (world.isRegistered(Riding) && world.has(e, Riding))) continue;
      const a = world.get(e, Transform)!, b = world.get(target, Transform)!;
      const k = (dist - reach + 0.05) / dist;
      world.set(e, Transform, { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
      dist = reach - 0.05;
    }
    const stamina = mode.kind === "ranged" ? mode.staminaCost : w.staminaCost;
    if (world.has(e, Survival) && !spendStamina(world, e, stamina, dt)) continue;
    world.setField(e, Attacker, "cooldownUntilTick", world.tick + secondsToTicks(mode.kind === "ranged" ? mode.cooldownSeconds : w.cooldownSeconds, dt));
    if (authority || world.has(e, AnimState)) { const sw = w === FISTS && mode.kind === "melee" ? Anim.Punch : Anim.Attack; if (world.has(e, AnimState)) world.set(e, AnimState, { anim: sw, startTick: world.tick }); else setAnim(world, e, sw); } // ADR-151: every swing restarts the anim (fast weapons chain swings); // players get AnimState lazily (settled by gameplay.animSettle)
    emit(world, AttackSwing, { entity: e, target });
    if (!authority) continue;
    if (mode.kind === "explosive") { // lands at the target's position; no hit check (area effect resolves later)
      const t = world.get(target, Transform)!; throwExplosive(world, e, mode.slot, mode.item, t.x, t.y, dt); makeNoise(world, e, noise.attack); continue;
    }
    let ammoItem = 0;
    if (mode.kind === "ranged") { ammoItem = world.getField(e, WeaponState, "ammoItem") ?? 0; spendRound(world, e); } // the round is spent even on a rejected hit; ADR-778 captures which round before spending clears it
    if (!checkHit(world, e, target, reach)) {
      // ADR-778: a rejected shot / throw still goes somewhere — a recoverable projectile
      // lands at the target (or breaks); before this, the spent round simply vanished and
      // a rejected throw silently stayed in hand.
      if (mode.kind === "ranged") settleRangedShot(world, e, target, ammoItem, false);
      else if (mode.kind === "thrown") settleThrownMiss(world, e, mode.slot, target);
      continue;
    }
    if (mode.kind === "ranged") {
      const aPos = world.get(e, Transform)!, bPos = world.get(target, Transform)!;
      const smokeMul = smokeSightMul(world, aPos.x, aPos.y, bPos.x, bPos.y) < 1 ? 0.5 : 1;
      applyDamage(world, target, (piece ? mode.damage * mode.structureMul : mode.damage) * smokeMul, e, DamageCause.Combat, mode.pierce, false, mode.damageType);
      if (mode.ignite) igniteTarget(world, target);
      if (mode.poisonSeconds > 0 && !piece && !world.has(target, Dead)) applyDot(world, target, e, "poison", mode.poisonSeconds, mode.poisonDps, dt);
      if (mode.blastRadius > 0) {
        detonateArea(world, e, world.getField(e, Tribe, "id") ?? 0, ammoItem, bPos.x, bPos.y, {
          damage: mode.blastDamage, radius: mode.blastRadius, structureDamage: mode.blastStructureDamage,
          ignite: false, damageType: DamageType.Blast, smokeSeconds: 0, stunSeconds: 0, slowSeconds: 0, bleedSeconds: 0, bleedDps: 0, empSeconds: 0,
        }, dt);
      }
      settleRangedShot(world, e, target, ammoItem, true); // ADR-778: the round sticks in a creature / lands at a structure
      makeNoise(world, e, noise.attack * 3); continue;
    }
    if (mode.kind === "thrown") { applyDamage(world, target, piece ? mode.damage * w.structureMul : mode.damage, e, DamageCause.Combat, 0, false, mode.damageType); settleThrownHit(world, e, mode.slot, target); makeNoise(world, e, noise.attack); continue; }
    applyDamage(world, target, (piece ? w.damage * w.structureMul : w.damage) * heldQualityMul(world, e), e, DamageCause.Combat, 0, false, w.damageType); // ADR-714: quality scales melee damage
    if (w.shockSeconds && w.shockSeconds > 0 && !piece && !world.has(target, Dead)) applyShock(world, target, w.shockSeconds, 0.6, dt);
    // ADR-474: weapon wear — one durability per landed melee hit (creature or structure; attacking a wall with an
    // axe is a melee hit). Ranged / thrown / explosive never reach this line, so they wear nothing. A weapon that
    // reaches 0 here is broken but stays in the bag.
    const handSlot = world.getField(e, Equipment, "mainHandSlot");
    if (w !== FISTS && handSlot !== undefined && handSlot !== NO_SLOT) wearDurability(world, e, handSlot, gameplayDefs(world));
    makeNoise(world, e, noise.attack);
  }
}

const zombieLooted = new WeakMap<World, Set<Entity>>();
/** Drops zombie loot on death (ADR-160) and removes dead zombies after corpseSeconds (authority, postSim). */
export function corpseSystem(world: World, dt: number): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const ticks = secondsToTicks(gameplayDefs(world).ai.corpseSeconds, dt);
  for (const z of world.query([Zombie, Dead])) {
    const at = world.getField(z, Dead, "tick")!;
    if (world.getField(z, AnimState, "anim") !== Anim.Die) setAnim(world, z, Anim.Die);
    let done = zombieLooted.get(world); if (!done) zombieLooted.set(world, done = new Set());
    if (!done.has(z)) { done.add(z); dropZombieLoot(world, z); } // ADR-160: once per corpse
    if (world.tick >= at + ticks) { done.delete(z); world.destroy(z); }
  }
  for (const p of world.query([Survival, Dead, AnimState])) if (world.getField(p, AnimState, "anim") !== Anim.Die) setAnim(world, p, Anim.Die);
}
export { Health };
