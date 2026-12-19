/**
 * ADR-828 world-sound travel distances. One centralised table maps every bank key (by dotted prefix, longest match wins, like
 * SoundBank.lookup) to a loudness TIER; each tier has a refDistance (full volume inside it) and a maxDistance (true silence at
 * and beyond it, in world tiles; 1 tile ~ 1 m). Pure: no WebAudio, unit-tested without a mixer.
 *
 *   intimate  ref 1.0  max  9   eating, bandaging, pickup, sleeping, farm chores, weapon handling
 *   quiet     ref 1.5  max 13   walking footsteps, campfires, crafting hum, small animals, bicycle, fishing
 *   normal    ref 2.5  max 22   running steps, doors, chopping/mining, melee, zombie groans, animals, workbenches, generators
 *   loud      ref 5    max 40   engines, horns, alarms, heavy impacts (tree fall, collapse), bear/wolf calls
 *   veryLoud  ref 10   max 64   gunshots, explosions (64 = the guaranteed replication radius: server loadRadius 2 chunks)
 *   global    -        -        UI, music, weather/biome beds, thunder: listener-centred, never attenuated or culled
 *
 * Explicit PlayOpts.tier (e.g. a running footstep is "normal", a crouched one "intimate") beats the table; PlayOpts.maxDist
 * or a bank def.maxDist pins an explicit max for one key. Keys with no rule fall back by bus (ui/music/ambient: global, else normal).
 */
export type SoundTier = "intimate" | "quiet" | "normal" | "loud" | "veryLoud" | "global";
export interface DistanceProfile { tier: SoundTier; /** Full volume inside this many tiles. */ refDistance: number; /** True silence at and beyond this many tiles (Infinity = global). */ maxDistance: number }

export const TIER_PROFILES: Readonly<Record<SoundTier, DistanceProfile>> = {
  intimate: { tier: "intimate", refDistance: 1, maxDistance: 9 },
  quiet: { tier: "quiet", refDistance: 1.5, maxDistance: 13 },
  normal: { tier: "normal", refDistance: 2.5, maxDistance: 22 },
  loud: { tier: "loud", refDistance: 5, maxDistance: 40 },
  veryLoud: { tier: "veryLoud", refDistance: 10, maxDistance: 64 },
  global: { tier: "global", refDistance: 0, maxDistance: Infinity },
};
export const TIER_ORDER: readonly SoundTier[] = ["intimate", "quiet", "normal", "loud", "veryLoud", "global"];

const T = (tier: SoundTier, ...keys: string[]): [string, SoundTier][] => keys.map((k) => [k, tier]);
/** Dotted-prefix -> tier. Longest matching prefix wins ("weapon.fire.bow" beats "weapon.fire"). */
const RULES: ReadonlyMap<string, SoundTier> = new Map<string, SoundTier>([
  ...T("global", "ui", "music", "horde", "amb", "weather", "build.ghost_invalid", "build.rotate"),
  ...T("intimate", "sleep", "consume", "medical", "item.pickup", "item.drop", "preserve", "rope", "trade.coin", "player.cough", "farm", "pet.tame",
    "door.locked", "power.switch", "weapon.dry", "weapon.draw", "weapon.reload.bow", "weapon.reload.crossbow", "weapon.reload.sling", "well", "gather.pick", "gather.harvest"),
  ...T("quiet", "footstep", "mount.mount", "mount.dismount", "water.wade", "craft.loop", "craft.complete", "cook", "fire", "explosive.fuse", "vehicle.bicycle.ride",
    "vehicle.boat.paddle", "vehicle.headlights", "fishing", "container", "placeable", "item.repair", "gather.dig", "power.sprinkler", "player.hurt.cold",
    "player.exhausted", "combat.swing.fists", "combat.punch", "combat.block.raise", "animal.rabbit", "animal.hare", "animal.squirrel", "animal.snake", "animal.fox"),
  ...T("normal", "mount.hoof", "mount.gallop", "combat", "weapon.fire.bow", "weapon.fire.crossbow", "weapon.fire.sling", "weapon.throw", "weapon.reload", "gather.chop",
    "gather.mine", "build", "craft.start", "door", "trap", "zombie", "animal", "player", "vehicle.door", "vehicle.hitch", "vehicle.bicycle", "vehicle.wagon",
    "vehicle.boat.wake", "water.splash", "power", "trade.stall_bell", "pet.whistle", "structure.burn.creak", "wildfire.ember", "wildfire.sizzle_rain"),
  ...T("loud", "vehicle.engine", "vehicle.car", "vehicle.truck", "vehicle.van", "vehicle.camper", "vehicle.semi", "vehicle.boat.motor", "vehicle.horn", "vehicle.crash",
    "vehicle.skid", "alarm", "explosion.debris", "structure.burn.collapse", "wildfire.roar", "wildfire.ignite_tree", "gather.tree_fall", "gather.rock_break",
    "animal.bear", "animal.wolf.idle", "turret.fire"),
  ...T("veryLoud", "weapon.fire.pistol", "weapon.fire.rifle", "weapon.fire.autorifle", "weapon.fire.shotgun", "weapon.fire.musket", "explosion", "turret.fire.gun"),
]);
// "weapon.fire" itself (unknown firearm class) is conservatively loud; "explosion.debris" stays loud (longest prefix beats "explosion").
const FALLBACK_BY_PREFIX = new Map<string, SoundTier>([["weapon.fire", "veryLoud"]]);

/** Explicit table tier for a key (dotted-parent walk), or undefined when no rule matches. */
export function explicitTier(key: string): SoundTier | undefined {
  for (let k = key; k; k = k.includes(".") ? k.slice(0, k.lastIndexOf(".")) : "") { const t = RULES.get(k) ?? FALLBACK_BY_PREFIX.get(k); if (t) return t; }
  return undefined;
}
const cache = new Map<string, SoundTier>();
/** Tier for a key; keys the table does not name fall back by bus (ui/music/ambient: global, sfx/voice/unknown: normal). */
export function tierOf(key: string, bus?: string): SoundTier {
  const ck = bus ? key + "|" + bus : key; const hit = cache.get(ck); if (hit) return hit;
  const t = explicitTier(key) ?? (bus === "ui" || bus === "music" || bus === "ambient" ? "global" : "normal");
  cache.set(ck, t); return t;
}
/** Profile for a key. maxDist pins an explicit audible limit (ref scales down so ref < max/2 always holds). */
export function profileOf(key: string, bus?: string, tier?: SoundTier, maxDist?: number): DistanceProfile {
  const base = TIER_PROFILES[tier ?? tierOf(key, bus)];
  if (maxDist === undefined || !(maxDist > 0)) return base;
  return { tier: base.tier === "global" ? "normal" : base.tier, refDistance: Math.min(base.refDistance === 0 ? 2 : base.refDistance, maxDist * 0.5), maxDistance: maxDist };
}
/** True when a sound of this key/tier is audible (strictly inside maxDistance) at distance dist. Global is always audible. */
export function isAudibleAt(key: string, dist: number, bus?: string, tier?: SoundTier): boolean { return dist < TIER_PROFILES[tier ?? tierOf(key, bus)].maxDistance; }
