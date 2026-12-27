/**
 * ADR-108 defensive structures (authority; all randomness via world.rngFor, no wall clock).
 *  - turret (arrow_turret, bolt_turret, flame_turret): every cooldownSeconds shoots the nearest hostile within range,
 *    spending one ammo item (features.turret.ammo, first match in slot order) from the piece's storage Container.
 *    Flame turrets burn crude_oil / lamp_oil and may ignite the target. No ammo = idle (Defense.target = 0).
 *  - trap (bear_trap): springs on the first hostile within radius: damage + MoveSpeed x0 root for rootSeconds; re-arms
 *    after rearmSeconds (Defense.readyTick).
 * Hostile = living zombie or animal-free creature with Health, never: the owner (Defense.owner PlayerId), the piece's
 * Tribe (clan bases carry the clan id), the owner's party or clan. Players are only targeted when the raid rule
 * (setRaidRule, combat/arms.ts) allows that player to raid this piece; with no rule set, DEFENSES.playersWithoutRaidRule.
 */
import { addModifier, Membership, ModOp, Permissions, PlayerId, Transform, type Entity, type World } from "@engine/core";
import { installSpatialIndex } from "@engine/world";
import { Animal, BuildPiece, Buffs, Power, Container, DamageCause, Dead, Defense, Health, Pet, PlayerIntent, Stat, Tamed, Tribe, Worker, Zombie } from "../components.js";
import { STANDING, standingOf } from "../standing.js"; // ADR-791: hostile-standing players are valid targets
import { animalDefs } from "../population.js"; // ADR-784: snare prey kinds resolve through the animal defs
import { gameplayDefs, isAuthority } from "../config.js";
import { secondsToTicks, DamageType, type PieceDef } from "../defs.js";
import { emit, ev } from "../events.js";
import { listSlots, removeItem } from "../inventory.js";
import { attachmentsOf } from "../building/links.js";
import { partyOf } from "../party.js";
import { RaidRuleRes } from "./arms.js";
import { isEmpDisabled, smokeSightMul } from "./effects.js";
import { applyDamage } from "./combat.js";
import { ignite } from "./pvp_pieces.js";
import { applyDot, applyShock } from "./effects.js";
import { destroyPiece } from "../building/integrity.js";
import { DestroyCause } from "../events.js";

export const DEFENSES = { checkEvery: 2, playersWithoutRaidRule: false };
export const TurretFired = ev<{ turret: Entity; target: Entity; ammo: number }>("gameplay.TurretFired");
export const TrapSprung = ev<{ trap: Entity; victim: Entity }>("gameplay.TrapSprung");
export const SnareCaught = ev<{ snare: Entity; animal: Entity }>("gameplay.SnareCaught");
export const DEFENSE_EVENT_RELIABILITY = { "gameplay.TurretFired": "unreliable", "gameplay.TrapSprung": "reliable", "gameplay.SnareCaught": "reliable" } as const;

const defOf = (world: World, e: Entity): PieceDef | undefined => { const t = world.getField(e, BuildPiece, "type"); return t === undefined ? undefined : gameplayDefs(world).pieces.get(t); };
/** Player identity: PlayerId when the world has one (net/server), else the entity itself for anything that takes player input. */
const hasPid = (world: World): boolean => world.isRegistered(PlayerId);
const pid = (world: World, e: Entity): number => (hasPid(world) && world.has(e, PlayerId) ? world.getField(e, PlayerId, "id") ?? 0 : world.has(e, PlayerIntent) ? (e as number) : 0);
const clanOf = (world: World, e: Entity): number => (world.isRegistered(Membership) ? world.getField(e, Membership, "clanId") ?? 0 : 0);

/** Adds Defense state to a freshly placed turret / trap piece (building/place.ts). */
export function initDefense(world: World, piece: Entity, def: PieceDef, builder: Entity | undefined): void {
  if (!def.features.turret && !def.features.trap && !def.features.sensor && !def.features.snare) return; // ADR-597/598: sensors (tripwire / camera) share the owner + hostile rules; ADR-784: snares share the Defense state
  world.add(piece, Defense, { readyTick: world.tick, owner: builder ? pid(world, builder) : 0, target: 0 });
}

/** May `piece` (turret/trap) hurt `v`? */
export function isHostileTo(world: World, piece: Entity, v: Entity): boolean {
  if (v === piece || !world.isAlive(v) || !world.has(v, Health) || world.has(v, Dead) || world.has(v, BuildPiece)) return false;
  if (world.has(v, Zombie)) return true;
  const p = pid(world, v); if (!p) return false; // animals / bots without a PlayerId are left alone
  const owner = world.getField(piece, Defense, "owner") ?? 0; if (p === owner) return false;
  const tribe = world.getField(piece, Tribe, "id") ?? 0; if (tribe !== 0 && world.getField(v, Tribe, "id") === tribe) return false;
  if (owner) {
    const party = hasPid(world) && world.getResource(Permissions) ? partyOf(world, owner) : 0; if (party && partyOf(world, p) === party) return false;
    const clan = ownerClan(world, owner); if (clan && clanOf(world, v) === clan) return false;
  }
  // ADR-791: a human player the piece's group holds at hostile standing is a valid target
  // even outside a raid — the group's own turrets and traps are how it answers. (Bots are
  // judged by tribe alone, never by standing; the owner / tribe / party / clan exclusions
  // above have already run.)
  if (tribe !== 0 && !world.has(v, Worker) && standingOf(world, v, tribe) <= STANDING.hostileAt) return true;
  const rule = world.getResource(RaidRuleRes)?.fn;
  return rule ? rule(v, piece) : DEFENSES.playersWithoutRaidRule;
}
function ownerClan(world: World, owner: number): number {
  if (!world.isRegistered(Membership) || !world.isRegistered(PlayerId)) return 0;
  for (const e of world.query([PlayerId, Membership])) if (world.getField(e, PlayerId, "id") === owner) return world.getField(e, Membership, "clanId") ?? 0;
  return 0;
}
const scratch: Entity[] = [];
export function hostilesNear(world: World, piece: Entity, x: number, y: number, r: number): Entity[] {
  const idx = installSpatialIndex(world); idx.update(); scratch.length = 0; idx.queryRadius(x, y, r, scratch);
  return scratch.filter((v) => isHostileTo(world, piece, v)).sort((a, b) => a - b);
}
/** ADR-784: the first wild, unowned animal of a snare-listed kind within radius (entity order, deterministic). */
const snareScratch: Entity[] = [];
export function snarePreyNear(world: World, x: number, y: number, r: number, kinds: readonly string[]): Entity | undefined {
  const idx = installSpatialIndex(world); idx.update(); snareScratch.length = 0; idx.queryRadius(x, y, r, snareScratch);
  const defs = animalDefs();
  for (const v of [...snareScratch].sort((a, b) => a - b)) {
    if (!world.has(v, Animal) || world.has(v, Dead) || world.has(v, Tamed) || world.has(v, Pet)) continue;
    const kind = world.getField(v, Animal, "kind"); const def = kind === undefined ? undefined : defs[kind];
    if (def && kinds.includes(def.key)) return v;
  }
  return undefined;
}
/** First ammo item (by slot order) in the turret's storage; 0 = none. */
export function turretAmmo(world: World, piece: Entity): { box: Entity; item: number } | undefined {
  const t = defOf(world, piece)?.features.turret; if (!t) return undefined; const defs = gameplayDefs(world);
  const ids = new Set(t.ammo.map((k) => defs.itemId(k)));
  for (const box of attachmentsOf(world, piece)) {
    if (!world.has(box, Container)) continue;
    for (const s of listSlots(world, box)) if (s.count > 0 && ids.has(s.item)) return { box, item: s.item };
  }
  return undefined;
}

export function defenseSystem(world: World, dt: number): void {
  if (!isAuthority(world) || world.isReplaying || world.tick % DEFENSES.checkEvery !== 0) return;
  const list = [...world.query([Defense, BuildPiece, Transform])].sort((a, b) => a - b);
  for (const d of list) {
    const def = defOf(world, d); if (!def) continue; if (world.tick < (world.getField(d, Defense, "readyTick") ?? 0)) continue;
    const p = world.get(d, Transform)!;
    if (def.features.turret) {
      if (isEmpDisabled(world, d)) { if (world.getField(d, Defense, "target")) world.setField(d, Defense, "target", 0); continue; }
      const t = def.features.turret; const ammo = turretAmmo(world, d);
      const targets = ammo ? hostilesNear(world, d, p.x, p.y, t.range).filter((v) => { const q = world.get(v, Transform); return !q || smokeSightMul(world, p.x, p.y, q.x, q.y) >= 1; }) : [];
      let best: Entity | undefined; let bd = Infinity;
      for (const v of targets) { const q = world.get(v, Transform)!; const dd = Math.hypot(q.x - p.x, q.y - p.y); if (dd <= t.range && dd < bd) { bd = dd; best = v; } }
      if (best === undefined || !ammo) { if (world.getField(d, Defense, "target")) world.setField(d, Defense, "target", 0); continue; }
      removeItem(world, ammo.box, ammo.item, 1);
      world.set(d, Defense, { readyTick: world.tick + secondsToTicks(t.cooldownSeconds, dt), target: best });
      applyDamage(world, best, t.damage, d, DamageCause.Turret, 0, false, gameplayDefs(world).items.get(ammo.item)?.ammo?.damageType ?? DamageType.Piercing); // ADR-861: a turret hit carries its round's type
      if ((t.igniteChance ?? 0) > 0 && world.rngFor("turret.ignite", d).next() < t.igniteChance!) ignite(world, best);
      emit(world, TurretFired, { turret: d, target: best, ammo: ammo.item });
    } else if (def.features.trap) {
      const tr = def.features.trap;
      if (tr.powered && (!world.has(d, Power) || !world.getField(d, Power, "powered") || !world.getField(d, Power, "on") || isEmpDisabled(world, d))) { if (world.getField(d, Defense, "target")) world.setField(d, Defense, "target", 0); continue; } // Pair 2: tesla turret needs grid power and respects EMP
      const v = hostilesNear(world, d, p.x, p.y, tr.radius)[0]; if (v === undefined) continue;
      world.set(d, Defense, { readyTick: world.tick + secondsToTicks(tr.rearmSeconds, dt), target: v });
      if (tr.blastRadius) {
        // Pair 2: hostile-triggered explosive tripwire — blast on hostiles and structures around the trap (never the owner's friends).
        for (const h of hostilesNear(world, d, p.x, p.y, tr.blastRadius)) {
          const q = world.get(h, Transform)!; const f = 1 - 0.5 * Math.min(1, Math.hypot(q.x - p.x, q.y - p.y) / tr.blastRadius);
          applyDamage(world, h, (tr.blastDamage ?? 0) * f, d, DamageCause.Explosion, 0, false, DamageType.Blast);
        }
        const idx = installSpatialIndex(world); idx.update(); const near: Entity[] = []; idx.queryRadius(p.x, p.y, tr.blastRadius, near);
        for (const b of near.sort((a, c) => a - c)) if (b !== d && world.has(b, BuildPiece) && !world.has(b, Dead)) applyDamage(world, b, tr.blastStructure ?? 0, d, DamageCause.Explosion, 0, false, DamageType.Blast);
      } else {
        const victims: Entity[] = [v];
        if (tr.chain && tr.chain > 1) { // Pair 2: tesla arc chains to the next nearest hostiles
          const q = world.get(v, Transform)!;
          for (const h of hostilesNear(world, d, q.x, q.y, tr.shockArc ?? 3)) if (h !== v && victims.length < tr.chain) victims.push(h);
        } else if (tr.shockArc && !tr.powered) { // Pair 2: shock mine arcs to hostiles around the mine
          for (const h of hostilesNear(world, d, p.x, p.y, tr.shockArc)) if (h !== v) victims.push(h);
        }
        for (const h of victims) {
          if (tr.damage > 0) applyDamage(world, h, tr.damage, d, tr.shockStun ? DamageCause.Trap : DamageCause.Trap, tr.armorPierce ?? 0, false, tr.shockStun ? DamageType.None : DamageType.Piercing, !!tr.shockStun); // ADR-861: a jaw trap bites
          if (tr.rootSeconds > 0) addModifier(world, h, Buffs, { stat: Stat.MoveSpeed, op: ModOp.Mul, value: 0, expiresAtTick: world.tick + secondsToTicks(tr.rootSeconds, dt) });
          if (tr.slowMul !== undefined && (tr.slowSeconds ?? 0) > 0) addModifier(world, h, Buffs, { stat: Stat.MoveSpeed, op: ModOp.Mul, value: tr.slowMul, expiresAtTick: world.tick + secondsToTicks(tr.slowSeconds!, dt) });
          if ((tr.bleedSeconds ?? 0) > 0 && (tr.bleedDps ?? 0) > 0) applyDot(world, h, d, "bleed", tr.bleedSeconds!, tr.bleedDps!, dt);
          if (tr.shockStun || tr.shockSlow) applyShock(world, h, tr.shockSlow ?? 0, tr.shockStun ?? 0, dt);
        }
      }
      emit(world, TrapSprung, { trap: d, victim: v });
      if (tr.uses !== undefined && tr.uses > 0) {
        const hp = world.getField(d, BuildPiece, "hp") ?? def.hp; const left = hp - def.hp / tr.uses;
        if (left <= 0.01 || tr.uses === 1) { destroyPiece(world, d, DestroyCause.Damage); continue; }
        world.setField(d, BuildPiece, "hp", left);
      }
    } else if (def.features.snare) {
      // ADR-784: hold the catch — refresh the root while the animal lives near the snare;
      // release silently when it dies (the dead sweep loots it) or gets beyond reach.
      const sn = def.features.snare;
      const held = world.getField(d, Defense, "target") ?? 0;
      if (held !== 0) {
        const ht = held !== 0 && world.isAlive(held) && !world.has(held, Dead) ? world.get(held, Transform) : undefined;
        if (!ht || Math.hypot(ht.x - p.x, ht.y - p.y) > sn.radius * 2) { world.setField(d, Defense, "target", 0); continue; }
        addModifier(world, held, Buffs, { stat: Stat.MoveSpeed, op: ModOp.Mul, value: 0, expiresAtTick: world.tick + secondsToTicks(1, dt) });
        continue;
      }
      const prey = snarePreyNear(world, p.x, p.y, sn.radius, sn.kinds);
      if (prey !== undefined) {
        world.setField(d, Defense, "target", prey);
        addModifier(world, prey, Buffs, { stat: Stat.MoveSpeed, op: ModOp.Mul, value: 0, expiresAtTick: world.tick + secondsToTicks(1, dt) });
        emit(world, SnareCaught, { snare: d, animal: prey });
      }
    }
  }
}
