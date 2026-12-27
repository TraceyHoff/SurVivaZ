/**
 * Pair 2 theme armor sets (authority + UI): damage-type resistances per worn piece and 3-piece / 5-piece set bonuses.
 *  - Hardened Hide (T1): slash / pierce mitigation, warmth; 3pc stamina regen, 5pc stamina regen + sprint efficiency.
 *  - Scrap / Road-Warrior (T2): blunt / slash mitigation; 3pc reduced melee damage taken, 5pc + melee thorns.
 *  - Ghillie Camouflage (T3): smaller detection radius for zombies, wildlife and AI humans (extra while crouched);
 *    3pc stronger stealth, 5pc + ambush bonus (extra ranged damage and crit chance while crouched).
 *  - Salvaged Riot (T4): blunt / ballistic / blast mitigation + stun resistance; 3pc blast resistance, 5pc + shield block synergy.
 *  - Hazmat / Insulated Electrician (T5): shock / poison / fire resistance; 3pc stronger, 5pc near-immunity to shock stun and poison DoT + strong fire mitigation.
 * Keyed by item key so the item tables stay untouched; Worn is networked, so client prediction reads the same bonuses.
 */
import { entityIndex, Transform, type Entity, type World } from "@engine/core";
import { DamageCause, Equipment, Worn } from "../components.js";
import { gameplayDefs } from "../config.js";
import { DamageType, WEAR_SLOTS } from "../defs.js";
import { isCrouched } from "../stance.js";

export type ResistKind = "slash" | "pierce" | "blunt" | "ballistic" | "blast" | "fire" | "shock" | "poison";
export type ArmorSetId = "hide" | "scrap" | "ghillie" | "riot" | "hazmat";

export interface PieceResist { readonly set: ArmorSetId; readonly resist: Partial<Record<ResistKind, number>>; readonly stunResist?: number }

export const ARMOR_SET_PIECES: Readonly<Record<ArmorSetId, readonly string[]>> = {
  hide: ["hide_helmet", "hide_cuirass", "hide_greaves", "hide_boots", "hide_gauntlets"],
  scrap: ["scrap_helmet", "scrap_cuirass", "scrap_greaves", "scrap_boots", "scrap_gauntlets"],
  ghillie: ["ghillie_hood", "ghillie_cloak", "ghillie_greaves", "ghillie_boots", "ghillie_gauntlets"],
  riot: ["riot_helmet", "riot_vest", "riot_greaves", "riot_boots", "riot_gauntlets"],
  hazmat: ["hazmat_hood", "hazmat_suit", "hazmat_greaves", "hazmat_boots", "insulated_gloves"],
};
export const ARMOR_SET_NAMES: Readonly<Record<ArmorSetId, string>> = { hide: "Hardened Hide", scrap: "Scrap Road-Warrior", ghillie: "Ghillie Camouflage", riot: "Salvaged Riot", hazmat: "Hazmat Insulated" };

const PIECE: Record<string, PieceResist> = {};
const put = (set: ArmorSetId, resist: Partial<Record<ResistKind, number>>, stunResist = 0): void => { for (const k of ARMOR_SET_PIECES[set]) PIECE[k] = { set, resist, ...(stunResist ? { stunResist } : {}) }; };
put("hide", { slash: 0.05, pierce: 0.05 });
put("scrap", { blunt: 0.07, slash: 0.06 });
put("ghillie", { pierce: 0.03, slash: 0.03 });
put("riot", { blunt: 0.08, ballistic: 0.08, blast: 0.06 }, 0.08);
put("hazmat", { shock: 0.1, poison: 0.1, fire: 0.08 });

export const pieceResist = (key: string | undefined): PieceResist | undefined => (key ? PIECE[key] : undefined);

export interface SetProfile {
  counts: Record<ArmorSetId, number>;
  resist: Record<ResistKind, number>;
  stunResist: number;
  staminaRegenMul: number;
  sprintDrainMul: number;
  meleeTakenMul: number;
  thornsFrac: number;
  detectMul: number;
  crouchDetectMul: number;
  ambushRangedMul: number;
  ambushCritChance: number;
  blockBonus: number;
  shockStunMul: number;
  poisonDotMul: number;
}

const GUNS = new Set(["pistol", "shotgun", "rifle", "autorifle", "smg", "bayonet"]);

/** Worn item keys of `e` (empty when nothing is worn). */
export function wornKeys(world: World, e: Entity): string[] {
  if (!world.isRegistered(Worn) || !world.has(e, Worn)) return [];
  const st = world.store(Worn); const s = st.slot(entityIndex(e)); if (s < 0) return [];
  const defs = gameplayDefs(world); const out: string[] = [];
  for (let i = 0; i < WEAR_SLOTS; i++) { const it = st.data.item[s * WEAR_SLOTS + i]!; if (it) { const k = defs.items.get(it)?.key; if (k) out.push(k); } }
  return out;
}

export function setProfileFor(keys: readonly string[]): SetProfile {
  const counts: Record<ArmorSetId, number> = { hide: 0, scrap: 0, ghillie: 0, riot: 0, hazmat: 0 };
  const resist: Record<ResistKind, number> = { slash: 0, pierce: 0, blunt: 0, ballistic: 0, blast: 0, fire: 0, shock: 0, poison: 0 };
  let stunResist = 0;
  for (const k of keys) {
    const p = PIECE[k]; if (!p) continue; counts[p.set]++;
    for (const [r, v] of Object.entries(p.resist)) resist[r as ResistKind] += v ?? 0;
    stunResist += p.stunResist ?? 0;
  }
  const p: SetProfile = { counts, resist, stunResist, staminaRegenMul: 1, sprintDrainMul: 1, meleeTakenMul: 1, thornsFrac: 0, detectMul: 1, crouchDetectMul: 1, ambushRangedMul: 1, ambushCritChance: 0, blockBonus: 0, shockStunMul: 1, poisonDotMul: 1 };
  const gh = counts.ghillie;
  if (gh > 0) { p.detectMul *= 1 - 0.05 * gh; p.crouchDetectMul *= 1 - 0.08 * gh; }
  if (gh >= 3) { p.detectMul *= 0.85; p.crouchDetectMul *= 0.8; }
  if (gh >= 5) { p.detectMul *= 0.85; p.crouchDetectMul *= 0.75; p.ambushRangedMul = 1.25; p.ambushCritChance = 0.25; }
  if (counts.hide >= 3) p.staminaRegenMul *= 1.2;
  if (counts.hide >= 5) { p.staminaRegenMul *= 1.15; p.sprintDrainMul = 0.8; }
  if (counts.scrap >= 3) p.meleeTakenMul = 0.88;
  if (counts.scrap >= 5) { p.meleeTakenMul = 0.8; p.thornsFrac = 0.2; }
  if (counts.riot >= 3) resist.blast += 0.15;
  if (counts.riot >= 5) { resist.blast += 0.1; p.blockBonus = 0.15; p.stunResist += 0.2; }
  if (counts.hazmat >= 3) { resist.shock += 0.15; resist.poison += 0.15; resist.fire += 0.1; p.shockStunMul *= 0.5; p.poisonDotMul *= 0.5; }
  if (counts.hazmat >= 5) { resist.shock += 0.2; resist.poison += 0.2; resist.fire += 0.2; p.shockStunMul = 0.05; p.poisonDotMul = 0.05; }
  for (const r of Object.keys(resist) as ResistKind[]) resist[r] = Math.min(0.9, resist[r]);
  p.stunResist = Math.min(0.9, p.stunResist);
  return p;
}

export function setProfile(world: World, e: Entity): SetProfile { return setProfileFor(wornKeys(world, e)); }

const heldFamily = (world: World, source: Entity): string => {
  if (!source || !world.isAlive(source) || !world.isRegistered(Equipment) || !world.has(source, Equipment)) return "";
  const it = world.getField(source, Equipment, "mainHandItem") ?? 0; return it ? gameplayDefs(world).items.get(it)?.family ?? "" : "";
};
const isMelee = (world: World, a: Entity, b: Entity): boolean => { const ta = world.get(a, Transform), tb = world.get(b, Transform); return !!ta && !!tb && Math.hypot(ta.x - tb.x, ta.y - tb.y) <= 2.5; };

/** Damage multiplier from typed resistances for one hit on `target`. `shock` marks electric hits (shock mines, tesla arcs, live fences). */
export function resistMul(world: World, target: Entity, source: Entity, cause: DamageCause, damageType: DamageType, shock = false): number {
  if (!world.isRegistered(Worn) || !world.has(target, Worn)) return 1;
  const p = setProfile(world, target); const r = p.resist;
  let cut = 0;
  if (shock) cut = r.shock;
  else if (cause === DamageCause.Fire || damageType === DamageType.Fire) cut = r.fire;
  else if (cause === DamageCause.Explosion || damageType === DamageType.Blast) cut = r.blast;
  else if (damageType === DamageType.Slashing) cut = r.slash;
  else if (damageType === DamageType.Blunt) cut = r.blunt;
  else if (damageType === DamageType.Piercing) cut = GUNS.has(heldFamily(world, source)) || cause === DamageCause.Turret ? Math.max(r.pierce, r.ballistic) : r.pierce;
  else if (cause === DamageCause.Trap) cut = r.pierce;
  const melee = cause === DamageCause.Combat && damageType !== DamageType.Piercing && !!source && source !== target && isMelee(world, source, target);
  if (p.meleeTakenMul < 1 && melee) cut = 1 - (1 - cut) * p.meleeTakenMul;
  return Math.max(0.05, 1 - cut);
}

/** Shock stun / slow duration multiplier (stun resistance + hazmat set bonus). */
export function shockStunMul(world: World, target: Entity): number { if (!world.isRegistered(Worn) || !world.has(target, Worn)) return 1; const p = setProfile(world, target); return Math.max(0, (1 - p.stunResist) * p.shockStunMul); }
/** Poison DoT multiplier. */
export function poisonMul(world: World, target: Entity): number { if (!world.isRegistered(Worn) || !world.has(target, Worn)) return 1; const p = setProfile(world, target); return Math.max(0, (1 - p.resist.poison) * p.poisonDotMul); }
/** Multiplier on the distance at which zombies, wildlife and AI humans notice `target` (Ghillie). */
export function detectionMul(world: World, target: Entity): number {
  if (!world.isRegistered(Worn) || !world.has(target, Worn)) return 1;
  const p = setProfile(world, target); return isCrouched(world, target) ? p.detectMul * p.crouchDetectMul : p.detectMul;
}

/** Human-readable resistance + set bonus lines for inventory tooltips. */
export function gearTooltipLines(world: World, e: Entity | undefined, itemKey: string): string[] {
  const pr = PIECE[itemKey]; if (!pr) return [];
  const pct = (v: number): string => `${Math.round(v * 100)}%`;
  const label: Record<ResistKind, string> = { slash: "Slash", pierce: "Pierce", blunt: "Blunt", ballistic: "Ballistic", blast: "Blast", fire: "Fire", shock: "Shock", poison: "Poison" };
  const lines: string[] = [];
  const rs = (Object.entries(pr.resist) as [ResistKind, number][]).map(([k, v]) => `${label[k]} -${pct(v)}`);
  if (pr.stunResist) rs.push(`Stun -${pct(pr.stunResist)}`);
  if (rs.length) lines.push(`Resists: ${rs.join(", ")}`);
  const worn = e !== undefined ? wornKeys(world, e) : [];
  const n = worn.filter((k) => PIECE[k]?.set === pr.set).length;
  lines.push(`${ARMOR_SET_NAMES[pr.set]} set: ${n}/5 worn`);
  const bonus: Record<ArmorSetId, [string, string]> = {
    hide: ["3pc: stamina regen +20%", "5pc: stamina regen +38%, sprint stamina -20%"],
    scrap: ["3pc: melee damage taken -12%", "5pc: melee damage taken -20%, thorns 20%"],
    ghillie: ["3pc: stronger stealth", "5pc: ambush ranged +25%, crit chance 25%"],
    riot: ["3pc: blast resist +15%", "5pc: blast resist +25%, shield block +15%"],
    hazmat: ["3pc: shock stun & poison halved", "5pc: shock stun & poison near-immune, fire resist up"],
  };
  lines.push(`${n >= 3 ? "[on] " : ""}${bonus[pr.set][0]}`);
  lines.push(`${n >= 5 ? "[on] " : ""}${bonus[pr.set][1]}`);
  return lines;
}
