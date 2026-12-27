/**
 * Arms & wearables (content expansion): worn clothing/armor, ranged reload/charge, thrown weapons, explosives.
 * Server-authoritative and deterministic: inventory/ammo/damage only change on the authority; clients may predict
 * timers (reloadUntilTick / chargeStartTick) from the owner-scoped WeaponState.
 *  - gameplay.wear (before exposure): Wear intent toggles the wearable in an inventory slot; derives
 *    Exposure.insulation, Worn.waterproof (mean over 6 slots, read by exposure wetting), Worn.armor, carryBonus->maxWeight.
 *  - gameplay.weapons (before combat): unload on main-hand switch, Reload intent -> timer -> rounds from inventory, Charge hold.
 *  - combat (combat.ts) calls resolveAttack() to pick melee / ranged / thrown / explosive throw.
 *  - gameplay.explosives (after combat): fuse -> radial damage (falloff), structures via damagePiece (raid attribution),
 *    own-tribe structures x pvp.explosives.ownTribeStructureMul, RaidRule hook, ignite; Exploded (reliable).
 */
import { refundOrDrop } from "../overflow.js";
import { LootSource, tagLootSource } from "../loot_labels.js";
import { lootBagInit } from "../loot_despawn.js";
import { defineResource, entityIndex, Membership, Permissions, PlayerId, Transform, type Entity, type World } from "@engine/core";
import { BuildPiece, Container, DamageCause, ContainerViewers, Dead, Equipment, Exposure, Health, ExplosiveOwner, IntentAction, Inventory, LiveExplosive, LootBag, NO_SLOT, Pet, PlayerIntent, Tamed, Tribe, WeaponState, Worn, Zombie } from "../components.js";
import { partyOf } from "../party.js";
import { applyDot, applyEmpDisable, applyShock, spawnSmokeCloud, tickCombatEffects } from "./effects.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { BODY_WEAR_SLOTS, ItemCategory, secondsToTicks, WearSlot, WEAR_SLOTS, type DamageType, type ExplosiveDef, type ItemDef } from "../defs.js";
import { emit, ev } from "../events.js";
import { countItem, moveSlotTuples, readSlots, removeItem, slotItem, takeFromSlot } from "../inventory.js";
import { embedShot, isProjectileCarrier, rollProjectileBreak } from "./projectiles.js";
import { QUALITY_DAMAGE_MUL, QUALITY_GEAR_MUL, slotQuality } from "../quality.js";
import { applyDamage } from "./combat.js";
import { Anim, AnimState } from "../components.js";
import { indexEntity } from "../spawn.js";
import { PVP, hasPlayerId } from "./pvp.js";
import { ignite } from "./pvp_pieces.js";
import { saddleArmorOf } from "../mount_defs.js";

export const Exploded = ev<{ entity: Entity; item: number; owner: Entity; x: number; y: number; radius: number }>("gameplay.Exploded");
export const Reloaded = ev<{ entity: Entity; item: number; ammo: number; rounds: number }>("gameplay.Reloaded");
export const ARMS_EVENT_RELIABILITY = { "gameplay.Exploded": "reliable", "gameplay.Reloaded": "reliable" } as const;

/** Optional raid-window rule (server): false = this explosion may not damage that piece. Absent = allowed. */
export type RaidRule = (attacker: Entity, piece: Entity) => boolean;
export const RaidRuleRes = defineResource<{ fn: RaidRule | undefined }>("gameplay.RaidRule");
export function setRaidRule(world: World, fn: RaidRule | undefined): void { world.setResource(RaidRuleRes, { fn }); }

const canMutate = (world: World): boolean => isAuthority(world) && !world.isReplaying;
const itemDef = (world: World, id: number): ItemDef | undefined => gameplayDefs(world).items.get(id);

// ---- wear ------------------------------------------------------------------------------------------------
export function wornItems(world: World, e: Entity): number[] {
  const st = world.store(Worn); const s = st.slot(entityIndex(e)); if (s < 0) return [];
  const out: number[] = []; for (let i = 0; i < WEAR_SLOTS; i++) out.push(st.data.item[s * WEAR_SLOTS + i]!); return out;
}
/** Worn armor plus ADR-320 saddle defense (a saddled mount, or a rider on one). */
export const armorOf = (world: World, e: Entity): number => (world.getField(e, Worn, "armor") ?? 0) + saddleArmorOf(world, e);
export const waterproofOf = (world: World, e: Entity): number => world.getField(e, Worn, "waterproof") ?? 0;
/** Extra melee block mitigation (0..1) from an equipped offhand shield, scaled by slot quality. */
export function offhandBlockBonus(world: World, e: Entity): number {
  if (!world.isRegistered(Worn) || !world.has(e, Worn)) return 0;
  const st = world.store(Worn); const s = st.slot(entityIndex(e)); if (s < 0) return 0;
  const k = s * WEAR_SLOTS + WearSlot.OffHand;
  const sl = st.data.slot[k]!; const it = st.data.item[k]!;
  if (!sl || !it) return 0;
  const b = itemDef(world, it)?.wear?.blockBonus ?? 0;
  if (b <= 0) return 0;
  return b * (QUALITY_GEAR_MUL[slotQuality(world, e, sl - 1)] ?? 1);
}

/** Toggle-wear the item in inventory `slot` (authority). Returns false if not wearable. */
export function wearSlot(world: World, e: Entity, slot: number): boolean {
  if (!canMutate(world) || !world.has(e, Worn) || !world.has(e, Inventory)) return false;
  const { item } = slotItem(world, e, slot); const w = item ? itemDef(world, item)?.wear : undefined; if (!w) return false;
  const st = world.store(Worn); const s = st.slot(entityIndex(e)); const k = s * WEAR_SLOTS + w.slot;
  if (st.data.slot[k] === slot + 1) { st.data.slot[k] = 0; st.data.item[k] = 0; }
  else if (w.slot === WearSlot.OffHand && world.getField(e, Equipment, "mainHandSlot") === slot) return false;
  else { st.data.slot[k] = slot + 1; st.data.item[k] = item; }
  st.markChanged(entityIndex(e)); refreshWorn(world, e); return true;
}
/** Drops worn entries whose inventory slot no longer holds that item, then re-derives totals. */
export function refreshWorn(world: World, e: Entity): void {
  const st = world.store(Worn); const idx = entityIndex(e); const s = st.slot(idx); if (s < 0) return;
  let ins = 0, wp = 0, armor = 0, carry = 0, changed = false;
  for (let i = 0; i < WEAR_SLOTS; i++) {
    const k = s * WEAR_SLOTS + i; const sl = st.data.slot[k]!; if (!sl) continue;
    const it = st.data.item[k]!;
    if (slotItem(world, e, sl - 1).item !== it || (i === WearSlot.OffHand && world.has(e, Equipment) && world.getField(e, Equipment, "mainHandSlot") === sl - 1)) { st.data.slot[k] = 0; st.data.item[k] = 0; changed = true; continue; }
    const w = itemDef(world, it)?.wear; if (!w) continue;
    // ADR-714: a fine/masterwork piece insulates and protects better (quality of its home slot).
    const qm = QUALITY_GEAR_MUL[slotQuality(world, e, sl - 1)] ?? 1;
    ins += w.insulation * qm; wp += w.waterproof; armor += w.armor * qm; carry += w.carryBonus;
  }
  wp /= BODY_WEAR_SLOTS;
  const oldCarry = st.data.carryBonus[s]!;
  if (oldCarry !== carry && world.has(e, Inventory)) world.setField(e, Inventory, "maxWeight", world.getField(e, Inventory, "maxWeight")! + carry - oldCarry);
  if (changed || oldCarry !== carry || st.data.waterproof[s] !== Math.fround(wp) || st.data.armor[s] !== armor) {
    st.data.carryBonus[s] = carry; st.data.waterproof[s] = wp; st.data.armor[s] = armor; st.markChanged(idx);
  }
  if (world.has(e, Exposure) && world.getField(e, Exposure, "insulation") !== ins) world.setField(e, Exposure, "insulation", ins);
}
export function wearSystem(world: World): void {
  if (!canMutate(world)) return;
  const it = world.store(PlayerIntent);
  for (const e of world.query([Worn, Inventory])) {
    const s = it.slot(entityIndex(e));
    if (s >= 0 && it.data.action[s] === IntentAction.Wear) wearSlot(world, e, it.data.slot[s]!);
    else refreshWorn(world, e);
  }
}
/** Armor: damage x 100 / (100 + armor x (1 - pierce)). */
export function armorReduce(world: World, target: Entity, amount: number, pierce = 0): number {
  const a = armorOf(world, target) * (1 - Math.min(1, Math.max(0, pierce))); return a > 0 ? (amount * 100) / (100 + a) : amount;
}

// ---- ranged weapons ---------------------------------------------------------------------------------------
/** True when `e`'s main hand holds a ranged weapon (networked Equipment.mainHandItem): gates the touch Reload button (ADR-133). */
export function holdsRangedWeapon(world: World, e: Entity | undefined): boolean {
  if (e === undefined || !world.isRegistered(Equipment) || !world.has(e, Equipment)) return false;
  const item = world.getField(e, Equipment, "mainHandItem"); if (!item) return false;
  try { return !!itemDef(world, item)?.ranged; } catch { return false; }
}
function heldDef(world: World, e: Entity): { slot: number; item: number; def: ItemDef | undefined } {
  const slot = world.getField(e, Equipment, "mainHandSlot");
  if (slot === undefined || slot === NO_SLOT || !world.has(e, Inventory)) return { slot: NO_SLOT, item: 0, def: undefined };
  const item = slotItem(world, e, slot).item; return { slot, item, def: item ? itemDef(world, item) : undefined };
}
function pickAmmo(world: World, e: Entity, def: ItemDef, loaded: number, current: number): number {
  if (loaded > 0) return current;
  for (const a of def.ranged!.ammo) if (countItem(world, e, a) > 0) return a; return 0;
}
export function weaponsSystem(world: World, dt: number): void {
  const it = world.store(PlayerIntent); const auth = canMutate(world);
  for (const e of world.query([WeaponState, PlayerIntent], [Dead])) {
    const ws = world.get(e, WeaponState)!; const h = heldDef(world, e); const s = it.slot(entityIndex(e));
    const want = h.def?.ranged ? h.slot + 1 : 0;
    if (ws.slot !== want) { // switched weapon: return rounds to inventory
      if (auth && ws.loaded > 0 && ws.ammoItem) refundOrDrop(world, e, [{ item: ws.ammoItem, count: ws.loaded }]); // ADR-516: a full pack drops them in a bag
      world.set(e, WeaponState, { slot: want, loaded: 0, ammoItem: 0, reloadUntilTick: 0, chargeStartTick: 0 }); continue;
    }
    const r = h.def?.ranged; if (!r) continue;
    if (ws.reloadUntilTick > 0 && world.tick >= ws.reloadUntilTick) {
      if (auth) {
        const ammo = pickAmmo(world, e, h.def!, ws.loaded, ws.ammoItem);
        const n = ammo ? Math.min(r.magazine - ws.loaded, countItem(world, e, ammo)) : 0;
        if (n > 0 && removeItem(world, e, ammo, n)) { world.set(e, WeaponState, { loaded: ws.loaded + n, ammoItem: ammo, reloadUntilTick: 0 }); emit(world, Reloaded, { entity: e, item: h.item, ammo, rounds: ws.loaded + n }); }
        else world.setField(e, WeaponState, "reloadUntilTick", 0);
      } else world.setField(e, WeaponState, "reloadUntilTick", 0);
    } else if (s >= 0 && it.data.action[s] === IntentAction.Reload && ws.reloadUntilTick === 0 && ws.loaded < r.magazine && pickAmmo(world, e, h.def!, ws.loaded, ws.ammoItem)) {
      world.setField(e, WeaponState, "reloadUntilTick", world.tick + Math.max(1, secondsToTicks(r.reloadSeconds, dt)));
    }
    if (r.chargeSeconds > 0) {
      const charging = s >= 0 && it.data.charge[s] === 1; const st = world.getField(e, WeaponState, "chargeStartTick")!;
      if (charging && st === 0) { world.setField(e, WeaponState, "chargeStartTick", world.tick + 1); aimAnim(world, e, true); }
      else if (!charging && st !== 0 && (s < 0 || it.data.action[s] !== IntentAction.Attack)) { world.setField(e, WeaponState, "chargeStartTick", 0); aimAnim(world, e, false); }
    }
  }
}
/** ADR-241: drawing a bow/crossbow plays Aim (bow_draw -> bow_hold / gun_aim); releasing without a shot drops back to Idle (a shot's Attack wins). */
function aimAnim(world: World, e: Entity, on: boolean): void {
  if (!world.has(e, AnimState)) return; const cur = world.getField(e, AnimState, "anim");
  if (on && cur !== Anim.Aim && cur !== Anim.Attack) world.set(e, AnimState, { anim: Anim.Aim, startTick: world.tick });
  else if (!on && cur === Anim.Aim) world.set(e, AnimState, { anim: Anim.Idle, startTick: world.tick });
}
/** Draw multiplier minChargeMul..1 (1 for weapons without a draw). */
export function chargeMul(world: World, e: Entity, def: ItemDef, dt: number): number {
  const r = def.ranged!; if (r.chargeSeconds <= 0) return 1;
  const st = world.getField(e, WeaponState, "chargeStartTick") ?? 0; if (!st) return r.minChargeMul;
  const f = Math.min(1, (world.tick + 1 - st) / Math.max(1, secondsToTicks(r.chargeSeconds, dt)));
  return r.minChargeMul + (1 - r.minChargeMul) * f;
}

export type AttackMode =
  | { kind: "melee" }
  | { kind: "ranged"; reach: number; damage: number; structureMul: number; pierce: number; ignite: boolean; cooldownSeconds: number; staminaCost: number; /** ADR-861: the loaded round's damage type (the ammo overrides the weapon's). */ damageType: DamageType; poisonSeconds: number; poisonDps: number; blastRadius: number; blastDamage: number; blastStructureDamage: number }
  | { kind: "thrown"; reach: number; damage: number; slot: number; /** ADR-861: the thrown weapon's damage type. */ damageType: DamageType }
  | { kind: "explosive"; reach: number; slot: number; item: number }
  | { kind: "detonator"; slot: number; item: number };

/** Picks the attack mode for the held item given the target distance and melee reach. */
export function resolveAttack(world: World, e: Entity, dist: number, meleeReach: number, slack: number, dt: number): AttackMode {
  const h = heldDef(world, e); const d = h.def; if (!d) return { kind: "melee" };
  if (d.key === "remote_detonator" || d.family === "detonator") return { kind: "detonator", slot: h.slot, item: h.item };
  if (d.category === ItemCategory.Explosive && d.explosive) return { kind: "explosive", reach: d.explosive.throwRange + slack, slot: h.slot, item: h.item };
  const closeEnough = dist <= meleeReach;
  if (d.ranged && !closeEnough) {
    const ws = world.get(e, WeaponState);
    if (ws && ws.slot === h.slot + 1 && ws.loaded > 0 && ws.reloadUntilTick === 0) {
      const a = itemDef(world, ws.ammoItem)?.ammo; const mul = chargeMul(world, e, d, dt) * (a?.damageMul ?? 1);
      return {
        kind: "ranged", reach: d.ranged.range + slack,
        damage: d.ranged.damage * mul * (QUALITY_DAMAGE_MUL[slotQuality(world, e, h.slot)] ?? 1),
        structureMul: d.ranged.structureMul * (a?.structureMul ?? 1), pierce: a?.armorPierce ?? 0,
        ignite: (a?.ignite ?? false) || (d.ranged.ignite ?? false),
        cooldownSeconds: d.ranged.cooldownSeconds, staminaCost: d.ranged.staminaCost,
        damageType: a?.damageType ?? d.ranged.damageType,
        poisonSeconds: a?.poisonSeconds ?? 0, poisonDps: a?.poisonDps ?? 0,
        blastRadius: a?.blastRadius ?? 0, blastDamage: a?.blastDamage ?? 0, blastStructureDamage: a?.blastStructureDamage ?? 0,
      };
    }
  }
  if (d.thrown && !closeEnough) return { kind: "thrown", reach: d.thrown.range + slack, damage: d.thrown.damage, slot: h.slot, damageType: d.thrown.damageType };
  return { kind: "melee" };
}
/** Authority: spend one loaded round (after the shot is validated). */
export function spendRound(world: World, e: Entity): void {
  if (!canMutate(world)) return; const n = world.getField(e, WeaponState, "loaded") ?? 0;
  world.set(e, WeaponState, { loaded: Math.max(0, n - 1), chargeStartTick: 0, ...(n <= 1 && { ammoItem: 0 }) });
}
export const igniteTarget = (world: World, target: Entity): boolean => (world.has(target, BuildPiece) || (world.has(target, Health) && !world.has(target, Dead))) && ignite(world, target);

/** Authority: the thrown weapon (1 unit, durability/crafter kept) lands in a loot bag at the target; thrower has the owner-only window. */
export function landThrown(world: World, e: Entity, slot: number, target: Entity): Entity | undefined {
  if (!canMutate(world)) return undefined;
  const t = world.get(target, Transform); if (!t) return undefined;
  const bag = world.create(); const ownerId = (hasPlayerId(world, e) ? world.getField(e, PlayerId, "id") : undefined) ?? 0;
  world.add(bag, Transform, { x: t.x, y: t.y, z: t.z }).add(bag, Container, { slotCount: 1 }).add(bag, ContainerViewers)
    .add(bag, LootBag, lootBagInit(world, ownerId, "thrown", LootSource.Dropped));
  moveSlotTuples(world, e, bag, [{ slot, count: 1 }]); tagLootSource(world, bag, LootSource.Dropped); indexEntity(world, bag);
  if (world.getField(e, Equipment, "mainHandSlot") === slot && slotItem(world, e, slot).count === 0) world.set(e, Equipment, { mainHandSlot: NO_SLOT, mainHandItem: 0 });
  return bag;
}
/** ADR-778: the thrown weapon in `slot` broke — remove it for good and clear the hand if emptied. */
function destroyThrown(world: World, e: Entity, slot: number): void {
  takeFromSlot(world, e, slot);
  if (world.getField(e, Equipment, "mainHandSlot") === slot && slotItem(world, e, slot).count === 0) world.set(e, Equipment, { mainHandSlot: NO_SLOT, mainHandItem: 0 });
}
/** ADR-778: settle a throw that connected. On a creature the weapon sticks in it — its full
 * tuple (durability / crafter / quality) is kept in the embedded store and comes back in the
 * creature's death loot. On a piece it lands at the piece, as throws always have. Either way
 * the tier-scaled break roll comes first: a broken weapon is destroyed instead. */
export function settleThrownHit(world: World, e: Entity, slot: number, target: Entity): void {
  if (!canMutate(world)) return;
  const { item } = slotItem(world, e, slot); const def = item ? itemDef(world, item) : undefined; if (!def) return;
  if (rollProjectileBreak(world, e, def, true)) { destroyThrown(world, e, slot); return; }
  if (isProjectileCarrier(world, target)) {
    const v = readSlots(world, e);
    const tuple = { item, count: 1, created: v.created(slot), durability: v.durability(slot), crafter: v.crafter(slot), quality: v.quality(slot) };
    if (!takeFromSlot(world, e, slot)) return;
    if (world.getField(e, Equipment, "mainHandSlot") === slot && slotItem(world, e, slot).count === 0) world.set(e, Equipment, { mainHandSlot: NO_SLOT, mainHandItem: 0 });
    embedShot(world, target, tuple);
    return;
  }
  landThrown(world, e, slot, target);
}
/** ADR-778: settle a throw that missed its target — the weapon leaves the hand and lands at
 * the target (or breaks in flight). Before this ADR a rejected throw silently stayed in hand. */
export function settleThrownMiss(world: World, e: Entity, slot: number, target: Entity): void {
  if (!canMutate(world)) return;
  const { item } = slotItem(world, e, slot); const def = item ? itemDef(world, item) : undefined; if (!def) return;
  if (rollProjectileBreak(world, e, def, true)) { destroyThrown(world, e, slot); return; }
  landThrown(world, e, slot, target);
}

// ---- explosives -------------------------------------------------------------------------------------------
/** Authority: remove one explosive from `slot` and arm it at the target point. */
export function throwExplosive(world: World, e: Entity, slot: number, item: number, x: number, y: number, dt: number): Entity | undefined {
  if (!canMutate(world)) return undefined; const d = itemDef(world, item)?.explosive; if (!d) return undefined;
  if (slotItem(world, e, slot).item !== item || !takeFromSlot(world, e, slot)) return undefined;
  const live = world.create();
  world.add(live, Transform, { x, y }).add(live, LiveExplosive, { item, detonateTick: world.tick + Math.max(1, secondsToTicks(d.fuseSeconds, dt)) })
    .add(live, ExplosiveOwner, { owner: e, ownerTribe: world.getField(e, Tribe, "id") ?? 0 });
  return live;
}
/** True when `candidate` is hostile to an explosive owned by `owner` / `ownerTribe` (skips owner, same tribe, party, clan, and owner's pets). */
export function isHostileToExplosive(world: World, candidate: Entity, owner: Entity, ownerTribe: number): boolean {
  if (candidate === owner || !world.isAlive(candidate) || !world.has(candidate, Health) || world.has(candidate, Dead) || world.has(candidate, BuildPiece)) return false;
  if (world.isRegistered(Zombie) && world.has(candidate, Zombie)) return true;
  if (ownerTribe !== 0 && world.isRegistered(Tribe) && world.getField(candidate, Tribe, "id") === ownerTribe) return false;
  if (world.isRegistered(Pet) && world.has(candidate, Pet) && world.getField(candidate, Pet, "owner") === owner) return false;
  if (world.isRegistered(Tamed) && world.has(candidate, Tamed) && world.getField(candidate, Tamed, "owner") === owner) return false;
  const ownerPid = owner && world.isAlive(owner) && hasPlayerId(world, owner) ? world.getField(owner, PlayerId, "id") ?? 0 : 0;
  const candPid = hasPlayerId(world, candidate) ? world.getField(candidate, PlayerId, "id") ?? 0 : 0;
  if (ownerPid && candPid) {
    if (ownerPid === candPid) return false;
    const party = world.getResource(Permissions) ? partyOf(world, ownerPid) : 0;
    if (party && partyOf(world, candPid) === party) return false;
    if (world.isRegistered(Membership)) {
      const oc = world.has(owner, Membership) ? world.getField(owner, Membership, "clanId") ?? 0 : 0;
      if (oc && world.has(candidate, Membership) && (world.getField(candidate, Membership, "clanId") ?? 0) === oc) return false;
    }
  }
  return true;
}

/** Shared area detonation for thrown explosives, mines, remote C4, and explosive arrows/bolts. */
export function detonateArea(world: World, owner: Entity, ownerTribe: number, item: number, x: number, y: number, d: Pick<ExplosiveDef, "damage" | "radius" | "structureDamage" | "ignite" | "damageType" | "smokeSeconds" | "stunSeconds" | "slowSeconds" | "bleedSeconds" | "bleedDps" | "empSeconds">, dt: number, entity: Entity = 0 as Entity): void {
  if (!canMutate(world)) return;
  const tf = world.store(Transform); const cfg = PVP.explosives;
  const rule = world.getResource(RaidRuleRes)?.fn;
  const hits: [Entity, number][] = [];
  for (const t of world.query([Transform])) {
    if (!(world.has(t, Health) || world.has(t, BuildPiece)) || world.has(t, Dead)) continue;
    const s = tf.slot(entityIndex(t)); const dist = Math.hypot(tf.data.x[s]! - x, tf.data.y[s]! - y); if (dist > d.radius) continue;
    hits.push([t, 1 - (1 - cfg.edgeFalloff) * (dist / d.radius)]);
  }
  hits.sort((a, c) => a[0] - c[0]);
  for (const [t, f] of hits) {
    if (world.has(t, BuildPiece)) {
      if (rule && !rule(owner, t)) continue;
      const own = ownerTribe !== 0 && world.getField(t, Tribe, "id") === ownerTribe;
      const amt = d.structureDamage * f * (own ? cfg.ownTribeStructureMul : 1);
      if (amt > 0) applyDamage(world, t, amt, owner, DamageCause.Explosion, 0, false, d.damageType);
      if (d.ignite && f >= 1 - (1 - cfg.edgeFalloff) * cfg.igniteRadiusFrac) ignite(world, t);
    } else {
      if (d.damage > 0) {
        const amt = d.damage * f * (hasPlayerId(world, t) ? cfg.playerDamageMul : 1);
        applyDamage(world, t, amt, owner, DamageCause.Explosion, 0, false, d.damageType);
      }
      if (d.ignite && !world.has(t, Dead) && f >= 1 - (1 - cfg.edgeFalloff) * cfg.igniteRadiusFrac) ignite(world, t);
      if ((d.stunSeconds > 0 || d.slowSeconds > 0) && t !== owner && !world.has(t, Dead)) {
        applyShock(world, t, d.slowSeconds, d.stunSeconds, dt);
      }
      if (d.bleedSeconds > 0 && d.bleedDps > 0 && !world.has(t, Dead)) {
        applyDot(world, t, owner, "bleed", d.bleedSeconds, d.bleedDps, dt);
      }
    }
  }
  if (d.smokeSeconds > 0) spawnSmokeCloud(world, x, y, d.radius, d.smokeSeconds, dt);
  if (d.empSeconds > 0) applyEmpDisable(world, x, y, d.radius, d.empSeconds, dt);
  emit(world, Exploded, { entity, item, owner, x, y, radius: d.radius });
}

export const REMOTE_DETONATOR_RANGE = 32;
/** Authority: detonate all armed remote_c4 charges owned by `owner` within `range` tiles. Returns count detonated. */
export function triggerRemoteDetonator(world: World, owner: Entity, range = REMOTE_DETONATOR_RANGE, dt = 1 / 20): number {
  if (!canMutate(world)) return 0;
  const ot = world.get(owner, Transform); if (!ot) return 0;
  let fired = 0;
  for (const b of [...world.query([LiveExplosive, Transform])].sort((a, c) => a - c)) {
    const lx = world.get(b, LiveExplosive)!;
    if (world.tick < lx.detonateTick) continue; // still arming
    const ow = world.get(b, ExplosiveOwner);
    if (!ow || (ow.owner as Entity) !== owner) continue;
    const d = itemDef(world, lx.item)?.explosive;
    if (!d || d.mode !== "remote") continue;
    const p = world.get(b, Transform)!;
    if (Math.hypot(p.x - ot.x, p.y - ot.y) > range) continue;
    world.destroy(b);
    detonateArea(world, owner, ow.ownerTribe, lx.item, p.x, p.y, d, dt, b);
    fired++;
  }
  return fired;
}

export function explosivesSystem(world: World, dt = 1 / 20): void {
  if (!canMutate(world)) return;
  tickCombatEffects(world, dt);
  const tf = world.store(Transform);
  for (const b of [...world.query([LiveExplosive, Transform])].sort((a, c) => a - c)) {
    const lx = world.get(b, LiveExplosive)!;
    if (world.tick < lx.detonateTick) continue; // fuse ticking or still arming
    const d = itemDef(world, lx.item)?.explosive;
    if (!d) { world.destroy(b); continue; }
    if (d.mode === "remote") continue; // stays armed indefinitely until triggerRemoteDetonator()
    const ow = world.get(b, ExplosiveOwner) ?? { owner: 0, ownerTribe: 0 };
    const owner = ow.owner as Entity;
    const p = world.get(b, Transform)!;
    if (d.mode === "proximity") {
      const trigR = d.triggerRadius > 0 ? d.triggerRadius : 1.8;
      let triggered = false;
      for (const t of world.query([Health, Transform])) {
        if (!isHostileToExplosive(world, t, owner, ow.ownerTribe)) continue;
        const s = tf.slot(entityIndex(t));
        if (Math.hypot(tf.data.x[s]! - p.x, tf.data.y[s]! - p.y) <= trigR) { triggered = true; break; }
      }
      if (!triggered) continue;
    }
    world.destroy(b);
    detonateArea(world, owner, ow.ownerTribe, lx.item, p.x, p.y, d, dt, b);
  }
}
