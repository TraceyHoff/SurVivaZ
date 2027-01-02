import { dampSteerStep, type SteerScratch } from "./systems/steering.js";
const _popSteer: SteerScratch = { dx: 0, dy: 0, facing: 0 };
/**
 * Gameplay side of the ambient population: the spawn table (data/spawns.json via toSpawnEntries), animal defs (ai.json) + an
 * idle/wander/flee/attack AI with loot drops, and installPopulation(), which wires @engine/world's PopulationSpawner to gameplay rules
 * (walkable tiles, no structures, no land claims / safe zones). Authority only. Human bots are spawned through
 * a host callback (virtual players join through the normal client path; see agents.ts / docs/AI_AGENTS.md).
 */
import { LootSource, tagLootSource } from "./loot_labels.js";
import { lootBagInit } from "./loot_despawn.js";
import { Mount, Pet } from "./components.js";
import { weatherAt } from "./weather_field.js"; // ADR-868
import { luresMount, mountSpeciesOfAnimal } from "./mount_defs.js";
import { isTameableAnimalKey } from "./tameable_defs.js";
import { DEFAULT_TICK_HZ, Permissions, Season, SeasonId, Transform, Weather, defineResource, entityIndex, seasonAt, timeOfDay, type Entity, type World } from "@engine/core";
import { PopulationSpawner, type BuildingGrid, type ChunkKey, type PhaseKey, type PopulationHost, type SpawnEntry, type PopulationViewpoint } from "@engine/world";
import { Zombie } from "./components.js";
import { applyGenetics, rollGenetics } from "./genetics.js";
import { Anim, AnimState, Animal, BuildPiece, Carrion, DamageCause, GrazedTile, Grazing, PackMember, Tamed, Container, ContainerViewers, Dead, Health, LootBag, NoiseLevel, RopeLead, Survival } from "./components.js";
import { gameplayDefs, isAuthority } from "./config.js";
import { indexEntity } from "./spawn.js";
import { currentPhaseKey, fogSightFactor, PopulationZombies, spawnZombie, strongestSmell } from "./combat/zombies.js";
import { worldRules } from "./hordes.js"; // ADR-535: zombies-off filters the zombie spawn entries out
import { zombieKindAllowed } from "./combat/zombie_gate.js";
import { applyDamage, lastAttacker, setAnim } from "./combat/combat.js";
import { detectionMul } from "./combat/gear_sets.js";
import { addItem, readSlots, slotsAdd, writeSlots } from "./inventory.js";
import { takeEmbeddedShots, type EmbeddedShot } from "./combat/projectiles.js";
import { structures } from "./building/structure.js";
import { TerrainRes } from "./world.js";
import { swimSpeedMulAt, isDrawnDriven } from "./systems/movement.js";
import { nearWater } from "./systems/vitals.js";
import { shelterAt } from "./building/shelter.js";
import { isRaining, setSmellEmitter } from "./realism.js";
import { weatherPatternState } from "./systems/environment.js"; // ADR-800: the ADR-701 drought pattern, for animal weather goals
import { WeatherKind, DamageType } from "./defs.js";
import { biteBlocked, biteBlockerPiece, creatureStep, navReachable, walledOff, type TileBlocked } from "./systems/creature_nav.js";
import { makeNoise } from "./systems/noise.js";
import { nearestClaimHostile, tamedOwnerTribe, TERRITORY_BITE, TERRITORY_DEFEND_RANGE } from "./territory.js";
import { installSpatialIndex } from "@engine/world";
import { populationData, resolveBehavior, toSpawnEntries, applyZombiesOffPredatorBoost, type ActivityWindow, type AggroMode, type GameMode, type LootEntry } from "./ai/population.js";
import scalesRaw from "../data/animal_scales.json";
import { DestroyCause, Died, emit } from "./events.js";
import { destroyPiece } from "./building/integrity.js"; // ADR-784: an eaten bait pile goes through the piece destroy path
import { inSpawnSafeRadius } from "./spawn_points.js";
import { isCreativePlayer } from "./creative.js";
import { isUiShielded } from "./ui_shield.js";

/** Task 33: "aggressive" for the spawn safe radius — zombies plus animals whose ai.json aggro mode is hostile
 * (today: the wolf). Territorial / defensive animals only engage when provoked or approached, so they may spawn
 * near a spawn point; they still will not engage a survivor standing inside the radius (see animalAISystem).
 * ADR-354: tameable species never count as aggressive here either, whatever ai.json says — a tameable
 * animal must not count as a hostile anywhere (the animalAI initiation guard is the enforcement point). */
export function isAggressiveSpawnKind(kind: string, category: string, zombiesOff = false): boolean {
  if (category === "zombie") return true;
  if (category !== "animal") return false;
  if (isTameableAnimalKey(kind)) return false;
  // ADR-536: with zombies off, a species whose zombiesOff override turns it hostile (today: the
  // bear) counts as aggressive too, so boosted bears never spawn inside the safe radius either.
  const def = animalDefs().find((a) => a.key === kind);
  const mode = zombiesOff && def?.zombiesOff ? def.zombiesOff.aggro.mode : def?.aggro.mode;
  return mode === "hostile";
}

/** Animal def resolved from ai.json (kind "animal"); key = art key (animal_*), spawn rows in spawns.json. */
export interface AnimalDef {
  key: string; spriteKey: string; hp: number; speed: number; fleeSpeed: number; fleeRange: number; fleeHpFrac: number; wanderRadius: number;
  aggro: { mode: AggroMode; range: number; leashRange: number }; attack: { damage: number; range: number; cooldownSeconds: number; structureDamage?: number } | null;
  /** ADR-861: the damage type of this species' attack (bite = Piercing, claws = Slashing,
   * ram/hooves = Blunt) — resolved from ANIMAL_ATTACK_TYPE below, default Piercing (most animal
   * attacks are bites). Rides into applyDamage so a wolf's bite can bleed a survivor and a
   * pierced-by-nothing ram cannot. */
  attackType: DamageType;
  loot: readonly LootEntry[]; drops: string[];
  /** ADR-495: per-phase activity window from ai.json (undefined = unwindowed, 1.0 at every phase). */
  activity?: ActivityWindow;
  /** ADR-538: per-phase aggro-range window from ai.json (undefined = fall back to `activity`). */
  aggroActivity?: ActivityWindow;
  /** ADR-538: flee threshold used at night instead of `fleeHpFrac` (undefined = same as day). */
  nightFleeHpFrac?: number;
  /** ADR-496: extra loot rows rolled only for old variants of this species (empty when the species
   * can never be old). `oldScaleMul` is the view-side draw scale for an old animal of this species. */
  oldLoot: readonly LootEntry[]; oldScaleMul: number;
  /** ADR-537: hearing multiplier from ai.json `perception.hearingMul` — until this slice the
   * perception block was dead data gameplay never read; now the hearing sense reads it (wolf 1.4,
   * bear 1.2). A survivor is heard at NoiseLevel x hearingMul tiles. */
  hearingMul: number;
  /** ADR-494: pack hunter — a target-less animal of this species joins a packmate's hunt. */
  pack: boolean;
  /** ADR-536: behaviour override while WorldRules.zombies is off (ai.json `zombiesOff`), with
   * absent fields already defaulted to the base values. Undefined = the species behaves the same
   * with zombies on or off. */
  zombiesOff?: { aggro: { mode: AggroMode; range: number; leashRange: number }; fleeHpFrac: number };
  /** ADR-777: the species' typical real-life lifespan in years (ai.json `lifespanYears`, validated
   * present for every animal). Individuals roll ±25% around it (see initAnimalAge). */
  lifespanYears: number;
  /** ADR-785: beds down at home through winter (ai.json `hibernates`). */
  hibernates: boolean;
  /** ADR-812: predator ecology (ai.json `predator`), prey kinds resolved to Animal.kind indices.
   * Undefined = not a hunting predator: the animal never hungers, hunts or proximity-defends. */
  predator?: PredatorDef;
}
/** ADR-812: resolved predator data — `preyKinds` are Animal.kind indices into animalDefs(). */
export interface PredatorDef {
  preyKeys: readonly string[]; preyKinds: ReadonlySet<number>;
  fullHours: number; huntRadius: number; proxRadius: number; proxChance: number; proxLeash: number;
}
/** ADR-495: the activity multiplier for this animal in this phase — 1.0 when the species has no
 * window. Multipliers are soft: a sluggish animal can still flee (flee is never windowed) and an
 * already-engaged one keeps its fight; only new engagements and wandering are windowed. */
export const activityMul = (def: AnimalDef, phase: PhaseKey): number => def.activity?.[phase] ?? 1;
/** ADR-538: the aggro-range multiplier for this animal in this phase. A species with its own
 * aggro window uses it; every other species falls back to its activity window, so defensive /
 * passive animals keep today's behaviour exactly (their 0.4 night activity still shrinks their
 * defensive range at night, and an unwindowed species is still 1.0 at every phase). */
export const aggroActivityMul = (def: AnimalDef, phase: PhaseKey): number => def.aggroActivity?.[phase] ?? activityMul(def, phase);
/** ADR-861: species attack types by archetype key. Bites, fangs, tusks, beaks and stings pierce;
 * cat claws slash; horned/hooved charges and body slams are blunt. Unlisted attackers default to
 * Piercing (the generic animal attack in this game is a bite — see TERRITORY_BITE). */
const ANIMAL_ATTACK_TYPE: Record<string, DamageType> = {
  animal_cat_tabby: DamageType.Slashing, animal_cat_siamese: DamageType.Slashing, animal_cat_black: DamageType.Slashing,
  animal_elk: DamageType.Blunt, animal_moose: DamageType.Blunt, animal_cow: DamageType.Blunt, animal_bison: DamageType.Blunt, animal_yak: DamageType.Blunt, animal_goat: DamageType.Blunt,
};
export const animalAttackType = (key: string): DamageType => ANIMAL_ATTACK_TYPE[key] ?? DamageType.Piercing;
let animalsCache: AnimalDef[] | undefined;
export const animalDefs = (): readonly AnimalDef[] => (animalsCache ??= buildAnimalDefs());
function buildAnimalDefs(): AnimalDef[] {
  const defs: AnimalDef[] = Object.entries(populationData().ai.archetypes)
  .filter(([, a]) => a.kind === "animal").map(([key]) => {
    const b = resolveBehavior(key);
    return { key, spriteKey: key, hp: b.hp, speed: b.speed * 0.45, fleeSpeed: b.speed, fleeRange: b.flee.range, fleeHpFrac: b.flee.hpFrac, wanderRadius: b.wander.radius,
      aggro: b.aggro, attack: b.attack, attackType: animalAttackType(key), loot: b.loot, drops: b.loot.map((l) => l.item),
      hearingMul: b.perception.hearingMul,
      ...(b.activity === undefined ? {} : { activity: b.activity }),
      ...(b.aggroActivity === undefined ? {} : { aggroActivity: b.aggroActivity }),
      ...(b.nightFleeHpFrac === undefined ? {} : { nightFleeHpFrac: b.nightFleeHpFrac }),
      ...(b.zombiesOff === undefined ? {} : { zombiesOff: { aggro: b.zombiesOff.aggro ?? b.aggro, fleeHpFrac: b.zombiesOff.fleeHpFrac ?? b.flee.hpFrac } }),
      oldLoot: b.oldLoot ?? [], oldScaleMul: oldVariantTuning().scaleMul, pack: b.pack === true, lifespanYears: b.lifespanYears ?? 10, hibernates: b.hibernates === true };
  });
  // ADR-812: resolve each predator's prey kind keys to Animal.kind indices (this array's order).
  const idx = new Map(defs.map((d, i) => [d.key, i] as const));
  for (const d of defs) {
    const raw = resolveBehavior(d.key).predator; if (!raw) continue;
    d.predator = { preyKeys: raw.prey, preyKinds: new Set(raw.prey.map((k) => idx.get(k)!).filter((i) => i !== undefined)),
      fullHours: raw.fullHours, huntRadius: raw.huntRadius, proxRadius: raw.proxRadius, proxChance: raw.proxChance, proxLeash: raw.proxLeash };
  }
  return defs;
}
export const animalKindOf = (key: string): number => { const i = animalDefs().findIndex((a) => a.key === key); if (i < 0) throw new Error(`unknown animal ${key}`); return i; };
let boostedAnimalsCache: AnimalDef[] | undefined;
/** ADR-536: the animal defs with each species' `zombiesOff` override applied (today only the bear:
 * hostile, range 8, leash 20, never flees). Cached like animalDefs(); the base defs are untouched,
 * so zombies-on behaviour is byte-identical — animalAISystem picks one array or the other per run. */
export const animalDefsZombiesOff = (): readonly AnimalDef[] => (boostedAnimalsCache ??= animalDefs().map((d) => d.zombiesOff ? { ...d, aggro: d.zombiesOff.aggro, fleeHpFrac: d.zombiesOff.fleeHpFrac } : d));
/** ADR-485: live-art draw scales (data/animal_scales.json) — view-side only, no sim change. */
export interface AnimalScaleData { scales: Record<string, number> }
export const ANIMAL_SCALES = scalesRaw as unknown as AnimalScaleData;
/** ADR-485: the configured live-art scale for an animal key, or undefined when the table has no entry. */
export function animalScale(key: string | undefined): number | undefined {
  if (!key) return undefined;
  const s = ANIMAL_SCALES.scales[key];
  return typeof s === "number" && Number.isFinite(s) && s > 0 ? s : undefined;
}
/** ADR-485: the effective live-art draw scale for an animal key (1 = no correction). */
export function animalDrawScale(key: string | undefined): number {
  return animalScale(key) ?? 1;
}
/** Data-driven defaults (data/spawns.json). */
export const POPULATION_DATA = { get intervalSeconds(): number { return populationData().spawns.intervalSeconds; }, spawns: (mode: GameMode) => toSpawnEntries(mode) };

export const enum AnimalState { Idle = 0, Wander = 1, Flee = 2, Attack = 3, Dead = 4, Drink = 5, Investigate = 6, /** ADR-812: feeding on a carcass (appended value in the existing u8 field — no schema change). */ Feed = 7 }
/** ADR-537: Investigate is a new enum value in the existing u8 `state` field — the component schema
 * is unchanged (same fields, same types), so no migration: an investigating animal walks to a heard
 * noise or a smelled source at wander speed and only bites through its own `wants` check once the
 * prey is in aggro range, the way a zombie's Investigate works. */
/** Corpse lingers this long (death anim) before the animal entity is removed; loot stays in a LootBag. */
export const ANIMAL_CORPSE_SECONDS = 3;
export function spawnAnimal(world: World, kind: number | string, x: number, y: number): Entity {
  const k = typeof kind === "string" ? animalKindOf(kind) : kind; const def = animalDefs()[k]; if (!def) throw new Error(`unknown animal ${kind}`);
  const e = world.create();
  world.add(e, Transform, { x, y }).add(e, Health, { hp: def.hp, max: def.hp }).add(e, Animal, { kind: k, homeX: x, homeY: y, goalX: x, goalY: y, thinkAt: world.tick })
    .add(e, AnimState, { anim: Anim.Idle, startTick: world.tick });
  // ADR-719: wild genetics roll per spawn. Spawn HP stays species-exact (ADR-496's
  // contract: only the old-mark scales HP, after spawn) — the health trait expresses
  // itself in bred offspring (husbandry sets the newborn max) and in pet stats.
  applyGenetics(world, e, rollGenetics(world, e));
  // ADR-777: every animal is born with an individually rolled lifespan, at age zero — the wild
  // spawn paths back-date it to a mixed adult age via applyWildAge.
  initAnimalAge(world, e, 0);
  // ADR-812: a fresh predator starts somewhere on the fed→hungry road (never starving, never just-fed)
  // so hunts begin staggered rather than in a world-wide wave. Seeded per entity; no other stream moves.
  if (def.predator) {
    const full = predatorFullTicks(world, def);
    const frac = 0.15 + 0.5 * world.rngFor("pred.hunger", e).next();
    world.setField(e, Animal, "fedTick", Math.max(0, world.tick - Math.floor(full * frac)));
  }
  indexEntity(world, e); return e;
}
/** ADR-462: wild-animal drink/shade tuning (ai.json tuning.animalDrink; defaults when absent). */
export interface AnimalDrinkTuning { chance: number; radius: number; nearPlayerTiles: number; drinkSeconds: [number, number] }
export function animalDrinkTuning(): AnimalDrinkTuning {
  const t = populationData().ai.tuning?.animalDrink;
  return { chance: t?.chance ?? 0.2, radius: t?.radius ?? 12, nearPlayerTiles: t?.nearPlayerTiles ?? 40, drinkSeconds: t?.drinkSeconds ?? [3, 6] };
}

/** Indoor pack give-up tuning (ai.json tuning.packIndoorGiveUpSeconds / DisengageCooldown / WanderTiles). */
export interface PackIndoorGiveUpTuning { giveUpSeconds: number; disengageCooldownSeconds: number; wanderTiles: number }
export function packIndoorGiveUpTuning(): PackIndoorGiveUpTuning {
  const t = populationData().ai.tuning;
  return {
    giveUpSeconds: t?.packIndoorGiveUpSeconds ?? 45,
    disengageCooldownSeconds: t?.packIndoorDisengageCooldownSeconds ?? 20,
    wanderTiles: t?.packIndoorWanderTiles ?? 16,
  };
}
interface IndoorHuntEntry { target: Entity; sinceTick: number }
interface IndoorDisengageEntry { target: Entity; untilTick: number }
export class IndoorHuntStore {
  /** Wild predator/pack-hunter -> indoor target & start tick. */
  readonly hunting = new Map<Entity, IndoorHuntEntry>();
  /** ADR-539 pack id -> indoor prey & start tick (shared by all members of the pack). */
  readonly packHunting = new Map<number, IndoorHuntEntry>();
  /** Animal -> post-give-up cooldown so it wanders away without immediately re-locking. */
  readonly cooldown = new Map<Entity, IndoorDisengageEntry>();
}
const IndoorHuntRes = defineResource<IndoorHuntStore>("gameplay.IndoorHunt");
export function indoorHuntStore(world: World): IndoorHuntStore {
  let s = world.getResource(IndoorHuntRes);
  if (!s) world.setResource(IndoorHuntRes, (s = new IndoorHuntStore()));
  return s;
}
export function isIndoorDisengaged(world: World, animal: Entity, target: Entity): boolean {
  const store = world.getResource(IndoorHuntRes); if (!store) return false;
  const c = store.cooldown.get(animal); if (!c) return false;
  if (world.tick >= c.untilTick) { store.cooldown.delete(animal); return false; }
  return c.target === target;
}
function hasActiveIndoorCooldown(world: World, animal: Entity): boolean {
  const store = world.getResource(IndoorHuntRes); if (!store) return false;
  const c = store.cooldown.get(animal); if (!c) return false;
  if (world.tick >= c.untilTick) { store.cooldown.delete(animal); return false; }
  return true;
}
/** Compute a wander-away goal `wanderTiles` away from (px, py) starting at (tx, ty). */
function wanderAwayGoal(tx: number, ty: number, px: number, py: number, homeX: number, homeY: number, wanderTiles: number): { x: number; y: number } {
  const dx = tx - px, dy = ty - py, d = Math.hypot(dx, dy);
  if (d > 0.05) return { x: tx + (dx / d) * wanderTiles, y: ty + (dy / d) * wanderTiles };
  const hdx = homeX - px, hdy = homeY - py, hd = Math.hypot(hdx, hdy);
  if (hd > 0.05) return { x: tx + (hdx / hd) * wanderTiles, y: ty + (hdy / hd) * wanderTiles };
  return { x: tx + wanderTiles, y: ty };
}
/** Advance an animal's indoor-hunt timer; returns true once `giveUpSeconds` has elapsed while `target` stays indoors. */
function stepIndoorHuntTimer(world: World, e: Entity, target: Entity, targetIndoors: boolean, giveUpTicks: number): boolean {
  const store = indoorHuntStore(world);
  if (!targetIndoors) { store.hunting.delete(e); return false; }
  const cur = store.hunting.get(e);
  if (!cur || cur.target !== target) { store.hunting.set(e, { target, sinceTick: world.tick }); return false; }
  return world.tick - cur.sinceTick >= giveUpTicks;
}
/** Give up on an indoor target: set cooldown, clear hunt trackers, and return a wander-away goal. */
function triggerIndoorGiveUp(world: World, e: Entity, target: Entity, tx: number, ty: number, px: number, py: number, homeX: number, homeY: number, cfg: PackIndoorGiveUpTuning, cooldownTicks: number): { x: number; y: number } {
  const store = indoorHuntStore(world);
  store.hunting.delete(e);
  clearHuntRecord(world, e);
  store.cooldown.set(e, { target, untilTick: world.tick + cooldownTicks });
  const away = wanderAwayGoal(tx, ty, px, py, homeX, homeY, cfg.wanderTiles);
  world.setField(e, Animal, "state", AnimalState.Wander);
  world.setField(e, Animal, "goalX", away.x);
  world.setField(e, Animal, "goalY", away.y);
  world.setField(e, Animal, "thinkAt", world.tick + cooldownTicks);
  return away;
}
/** Disband nearby wild packmates (e.g. wolves) sharing a hunt on the same indoor target so the whole pack wanders off together. */
function disengageIndoorPackMates(world: World, self: Entity, kind: number, target: Entity, px: number, py: number, animals: readonly Entity[], cfg: PackIndoorGiveUpTuning, cooldownTicks: number): void {
  const aStore = world.store(Animal), tfStore = world.store(Transform);
  const r2 = 24 * 24;
  for (const o of animals) {
    if (o === self) continue;
    const os = aStore.slot(entityIndex(o)); if (os < 0 || aStore.data.kind[os] !== kind) continue;
    if (aStore.data.state[os] !== AnimalState.Attack) continue;
    const gx = aStore.data.goalX[os]!, gy = aStore.data.goalY[os]!;
    if ((gx - px) * (gx - px) + (gy - py) * (gy - py) > 9) continue; // not hunting this indoor target
    const ots = tfStore.slot(entityIndex(o)); if (ots < 0) continue;
    const ox = tfStore.data.x[ots]!, oy = tfStore.data.y[ots]!;
    if ((ox - px) * (ox - px) + (oy - py) * (oy - py) > r2) continue;
    triggerIndoorGiveUp(world, o, target, ox, oy, px, py, aStore.data.homeX[os]!, aStore.data.homeY[os]!, cfg, cooldownTicks);
  }
}

/** ADR-496: rare old animals (ai.json tuning.old; defaults when absent). `chance` is per spawn, not
 * per standing animal — how often a player meets one depends on spawn turnover, so the knob may
 * need tuning after play-testing. `eligible` is the only species list: real-art species only
 * (boar/wolf in the live pack; deer has real art too but is a mount species, so the tameable
 * exclusion removes it), never a tameable species. */
export interface OldVariantTuning { chance: number; scaleMul: number; hpMul: number; eligible: readonly string[] }
export function oldVariantTuning(): OldVariantTuning {
  const t = populationData().ai.tuning?.old;
  return { chance: t?.chance ?? 0.02, scaleMul: t?.scaleMul ?? 1.25, hpMul: t?.hpMul ?? 1.5, eligible: t?.eligible ?? [] };
}
/** ADR-496: roll one freshly spawned wild adult for the old variant. Only the spawner host path
 * calls this — husbandry babies are born normal (spawnAnimal itself never rolls), and only
 * eligible species can roll (tameables are excluded twice: the data list plus this guard, so a
 * bad data edit can never make an old horse). Returns true when the animal was marked old. */
export function maybeMarkOld(world: World, e: Entity): boolean {
  const a = world.get(e, Animal); if (!a) return false;
  const def = animalDefs()[a.kind]; if (!def) return false;
  const t = oldVariantTuning();
  if (!t.eligible.includes(def.key) || isTameableAnimalKey(def.key)) return false;
  if (world.rngFor("pop.old", e).next() >= t.chance) return false;
  world.setField(e, Animal, "old", 1);
  const max = Math.round(def.hp * t.hpMul);
  world.set(e, Health, { hp: max, max });
  return true;
}
/** ADR-777: ticks in one in-game year, from the world's own calendar — day length x days per
 * season x 4 seasons. A seasons-off world (lengthDays 0) falls back to the shipped 15-day
 * season so aging still runs; a world with no clock falls back like the dung system does. */
export function ticksPerYear(world: World): number {
  const day = timeOfDay(world).dayLengthTicks;
  const dayTicks = day > 0 ? day : 3600 * DEFAULT_TICK_HZ;
  let seasonDays = 15;
  if (world.isRegistered(Season) && world.has(world.environment, Season)) { const len = world.env(Season).lengthDays; if (len > 0) seasonDays = len; }
  return dayTicks * seasonDays * 4;
}
/** ADR-777: an individual's lifespan in ticks — the species' real-life lifespanYears with
 * ±25% variation (0.75x–1.25x), rolled on the animal's own deterministic stream. */
export function rollLifeTicks(world: World, e: Entity, def: AnimalDef): number {
  const years = def.lifespanYears * (0.75 + 0.5 * world.rngFor("animal.life", e).next());
  return Math.max(1, Math.round(years * ticksPerYear(world)));
}
/** ADR-777: give an animal its birth tick + rolled lifespan. `ageFrac` back-dates the birth so
 * the animal starts partway through its life; 0 = newborn (bred / born in play). An animal
 * that already has a lifespan keeps it — this only fills unrolled (legacy) animals. */
export function initAnimalAge(world: World, e: Entity, ageFrac: number): void {
  const a = world.get(e, Animal); if (!a) return;
  const def = animalDefs()[a.kind]; if (!def) return;
  const life = a.lifeTicks > 0 ? a.lifeTicks : rollLifeTicks(world, e, def);
  world.setField(e, Animal, "lifeTicks", life);
  world.setField(e, Animal, "bornTick", world.tick - Math.round(ageFrac * life)); // may go negative in a young world (bornTick is i32)
}
/** ADR-777: wild spawns start at a mixed adult age (15–60% of the lifespan), so a wild
 * population holds young, prime and old animals and old-age deaths happen in play. Only the
 * wild spawn paths call this (the spawner host, the pack director) — husbandry babies and
 * carrion visitors stay newborn. */
export function applyWildAge(world: World, e: Entity): void {
  initAnimalAge(world, e, 0.15 + 0.45 * world.rngFor("animal.age", e).next());
}
/** ADR-777: life stage by fraction of the lifespan lived. */
export const lifeStageOf = (frac: number): string => frac < 0.25 ? "Young" : frac < 0.7 ? "Adult" : frac < 0.9 ? "Old" : "Elderly";
export interface AnimalAge { years: number; frac: number; stage: string }
/** ADR-777: an animal's age right now (undefined = not an animal). An unrolled legacy animal
 * (saved before aging existed) is rolled on first sight at a wild-style mixed age. */
export function animalAge(world: World, e: Entity): AnimalAge | undefined {
  const a = world.get(e, Animal); if (!a) return undefined;
  if (!(a.lifeTicks > 0)) { applyWildAge(world, e); return animalAge(world, e); }
  const lived = Math.max(0, world.tick - a.bornTick);
  const frac = Math.min(1, lived / a.lifeTicks);
  return { years: lived / ticksPerYear(world), frac, stage: lifeStageOf(frac) };
}
/** ADR-782: old-age decline — the multipliers an animal's life stage applies to its speed,
 * damage, produce and fertility. ADR-777 shipped aging with no decline (a stated v1 cut);
 * this closes it: Young and Adult are untouched, Old fades, Elderly fades hard.
 * animalSkillMods folds these over the ADR-719 genetics, so movement, combat, breeding and
 * husbandry produce inherit with no new plumbing. Tuning: ai.json tuning.ageDecline, with
 * these defaults when absent. */
export interface AgeDecline { speed: number; damage: number; produce: number; fertility: number }
const AGE_DECLINE_IDENTITY: AgeDecline = { speed: 1, damage: 1, produce: 1, fertility: 1 };
const AGE_DECLINE_DEFAULTS: Record<string, AgeDecline> = {
  Old: { speed: 0.9, damage: 0.9, produce: 0.75, fertility: 0.75 },
  Elderly: { speed: 0.75, damage: 0.8, produce: 0.45, fertility: 0.4 },
};
export function ageDecline(world: World, e: Entity): AgeDecline {
  const age = animalAge(world, e); if (!age) return AGE_DECLINE_IDENTITY;
  const base = AGE_DECLINE_DEFAULTS[age.stage]; if (!base) return AGE_DECLINE_IDENTITY;
  const rows = populationData().ai.tuning?.ageDecline;
  const over = age.stage === "Old" ? rows?.old : rows?.elderly;
  if (!over) return base;
  return { speed: over.speed ?? base.speed, damage: over.damage ?? base.damage, produce: over.produce ?? base.produce, fertility: over.fertility ?? base.fertility };
}
/** ADR-777: how often the aging sweep runs (ticks) — once a minute at 20 Hz; an old-age death
 * can land up to a sweep late, which at year scales is nothing. */
export const AGING_EVERY = 1200;
/** ADR-777: the aging sweep. Any living animal past its rolled lifespan dies of old age —
 * hp 0 + Dead{OldAge} + Died, exactly the state a combat death leaves, so the animal AI dead
 * sweep drops its loot and lingers its corpse as usual, and no killer is credited. */
export function agingSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  for (const e of world.query([Animal, Health], [Dead])) {
    const a = world.get(e, Animal)!;
    if (!(a.lifeTicks > 0)) { initAnimalAge(world, e, 0.15 + 0.45 * world.rngFor("animal.age", e).next()); continue; }
    if (world.tick - a.bornTick >= a.lifeTicks) {
      world.setField(e, Health, "hp", 0);
      world.add(e, Dead, { cause: DamageCause.OldAge, tick: world.tick, killer: 0 });
      emit(world, Died, { entity: e, cause: DamageCause.OldAge });
    }
  }
}
/** ADR-494: find an attacking packmate's target for a target-less pack wolf to share. Scans the
 * already-built live list (no query, no spatial index) with a squared-distance early-out; the
 * caller runs it on think ticks only, staggered 2–6 s per wolf. The radius is measured from the
 * SHARING wolf to the packmate's GOAL (the prey's position) — a wolf joins a hunt whose prey is
 * within its leashRange of IT, not one whose packmate is nearby. Returns the prey's position. */
export function packShareTarget(world: World, self: Entity, kind: number, tx: number, ty: number, radius: number, animals: readonly Entity[]): { x: number; y: number } | undefined {
  const aStore = world.store(Animal); const aD = aStore.data; const r2 = radius * radius;
  for (const o of animals) {
    if (o === self) continue;
    const s = aStore.slot(entityIndex(o)); if (s < 0) continue;
    if (aD.kind[s] !== kind || aD.state[s] !== AnimalState.Attack) continue;
    const dx = aD.goalX[s]! - tx, dy = aD.goalY[s]! - ty;
    if (dx * dx + dy * dy <= r2) return { x: aD.goalX[s]!, y: aD.goalY[s]! };
  }
  return undefined;
}

/** ADR-463: carrion-crow tuning (ai.json tuning.carrion; defaults when absent). */
export interface CarrionTuning { crowsPerKill: number; circleRadius: number; maxSeconds: number; nearPlayerTiles: number }
export function carrionTuning(): CarrionTuning {
  const t = populationData().ai.tuning?.carrion;
  return { crowsPerKill: t?.crowsPerKill ?? 2, circleRadius: t?.circleRadius ?? 2.5, maxSeconds: t?.maxSeconds ?? 120, nearPlayerTiles: t?.nearPlayerTiles ?? 40 };
}

// ── ADR-812: predator/prey dynamics ────────────────────────────────────────────────────────────────
// Hunger lives on the predator itself (Animal.fedTick — the tick it last ate its fill; 0 = never
// recorded, which lazily reads as normally fed, never starving: no entity is minted or migrated for
// the absence, per the ADR-798 lesson). Population state is runtime-only (migration precedent —
// WeakMap keyed by world): the daily director re-derives it from the spawner's live tracked counts,
// so a reload loses nothing but a day of smoothing. Per-animal decisions ride the existing think
// slot only; the director runs on the day-change check inside a 1 Hz system — no per-tick coupling.

/** ADR-812 tuning from ai.json (all optional with code defaults). */
export function predationTuning() {
  const t = populationData().ai.tuning?.predation;
  return { hungryAt: t?.hungryAt ?? 0.55, winterMul: t?.winterMul ?? 0.7, feedSecondsPerHp: t?.feedSecondsPerHp ?? 0.3,
    floorFrac: t?.floorFrac ?? 0.18, recoverFrac: t?.recoverFrac ?? 0.35, preyBoost: t?.preyBoost ?? 1.6,
    preyTrim: t?.preyTrim ?? 0.6, springMul: t?.springMul ?? 1.3, immigrants: t?.immigrants ?? 3 };
}

/** ADR-812: ticks for this predator to go from fully fed to starving (winter shortens it — prey is
 * leaner then, so hunger returns faster). The current season's multiplier applies to the whole span;
 * a deliberate one-number approximation, not a per-day integral. */
export function predatorFullTicks(world: World, def: AnimalDef): number {
  const t = predationTuning();
  const mul = seasonAt(world).index === SeasonId.Winter ? t.winterMul : 1;
  return Math.max(1, Math.round((def.predator?.fullHours ?? 30) * 3600 * DEFAULT_TICK_HZ * mul));
}

/** ADR-812: hunger fraction 0 (just fed) → 1 (starving). A predator with no recorded feed (fedTick 0)
 * is lazily initialised to a normal 0.35 on first read — the absence default, never starving. */
export function hungerFrac(world: World, e: Entity, def: AnimalDef): number {
  if (!def.predator) return 0;
  const full = predatorFullTicks(world, def);
  let fed = world.getField(e, Animal, "fedTick") ?? 0;
  if (fed <= 0 || fed > world.tick) { fed = Math.max(0, world.tick - Math.floor(full * 0.35)); world.setField(e, Animal, "fedTick", fed); }
  return Math.min(1.5, Math.max(0, (world.tick - fed) / full));
}

/** ADR-812 runtime hunt state (WeakMap like migrant drives — forgotten on reload, which is fine: a
 * reloaded predator simply re-decides on its next think from its persisted fedTick). */
export interface HuntRecord {
  /** prey = hungry hunt of an animal; food = STARVING unified-pool hunt (nearest edible creature,
   * human or animal — user ruling 2026-12-18); prox = fed predator's close-range defensive
   * reaction; feed = eating a killed prey animal's carcass. */
  mode: "prey" | "food" | "prox" | "feed";
  target: Entity;
  /** prox: the point the reaction triggered at (the leash is measured from here). */
  anchorX: number; anchorY: number;
  /** feed: the carcass loot bag being eaten (0 = bag gone/never found) and where it lies. */
  bag: Entity; feedX: number; feedY: number;
  feedStartTick: number; feedUntilTick: number; fracBefore: number;
  /** hunt modes: the target's max hp (sizes the feed that follows a kill), whether the target is
   * an animal (people satiate directly — they leave no animal carcass), and its last seen spot. */
  preyMaxHp: number; targetAnimal: boolean; lastX: number; lastY: number;
}
const huntRecords = new WeakMap<World, Map<Entity, HuntRecord>>();
export const huntRecordOf = (world: World, e: Entity): HuntRecord | undefined => huntRecords.get(world)?.get(e);
export function setHuntRecord(world: World, e: Entity, rec: HuntRecord): void {
  let m = huntRecords.get(world); if (!m) { m = new Map(); huntRecords.set(world, m); } m.set(e, rec);
}
export function clearHuntRecord(world: World, e: Entity): void { huntRecords.get(world)?.delete(e); }

/** ADR-812 director state (runtime-only, migration precedent). `mul`/`baseDensity` are per spawn
 * kind; `kills` tallies Animal deaths since the last daily update (the Died subscription below). */
export interface PredationState {
  lastDay: number; mul: Map<string, number>; baseDensity: Map<string, number>;
  protectedKinds: Set<string>; kills: Map<string, number>;
}
const predationStates = new WeakMap<World, PredationState>();
export function predationStateOf(world: World): PredationState {
  let s = predationStates.get(world);
  if (!s) { s = { lastDay: -1, mul: new Map(), baseDensity: new Map(), protectedKinds: new Set(), kills: new Map() }; predationStates.set(world, s); }
  return s;
}
/** ADR-812: the kinds predators currently may NOT select (daily director floor protection). */
export const predationProtectedKinds = (world: World): ReadonlySet<string> => predationStateOf(world).protectedKinds;

const predationInstalled = new WeakSet<World>();
/** ADR-812: tally animal deaths per kind for the daily director (one Died subscription per world). */
export function installPredation(world: World): void {
  if (predationInstalled.has(world)) return; predationInstalled.add(world);
  world.events.on(Died, (p: { entity: Entity }) => {
    if (!world.has(p.entity, Animal)) return;
    const kind = world.getField(p.entity, Animal, "kind"); if (kind === undefined) return;
    const def = animalDefs()[kind]; if (!def) return;
    const s = predationStateOf(world); s.kills.set(def.key, (s.kills.get(def.key) ?? 0) + 1);
  });
}

/** ADR-812: one row of the daily population update. Pure — the soak test drives this directly. */
export interface PredationRow { kind: string; alive: number; cap: number; kills: number; isPrey: boolean; isPredator: boolean }
export interface PredationDayResult { mul: number; protected: boolean }
/** ADR-812: the daily population model. Prey under the floor (or being killed faster than they can
 * stand) are protected and their spawn density boosted until they recover past recoverFrac; prey
 * over carrying level are trimmed; predators lag toward the level prey abundance supports (with a
 * floor-boost so a crashed predator kind also recovers). Multipliers only ever scale densities —
 * the spawner's caps (the spawns.json envelope) are never touched. */
export function predationDailyUpdate(rows: readonly PredationRow[], prevMul: ReadonlyMap<string, number>, prevProtected: ReadonlySet<string>, t: ReturnType<typeof predationTuning>): Map<string, PredationDayResult> {
  const out = new Map<string, PredationDayResult>();
  const preyRows = rows.filter((r) => r.isPrey);
  const preyMean = preyRows.length ? preyRows.reduce((s, r) => s + (r.cap > 0 ? r.alive / r.cap : 0), 0) / preyRows.length : 0.5;
  for (const r of rows) {
    let mul = prevMul.get(r.kind) ?? 1; let prot = false;
    const ratio = r.cap > 0 ? r.alive / r.cap : 0;
    if (r.isPrey) {
      const overhunted = r.alive > 0 && r.kills > r.alive * 0.34;
      if (ratio < t.floorFrac || overhunted || (prevProtected.has(r.kind) && ratio < t.recoverFrac)) { prot = true; mul = t.preyBoost; }
      else { const target = ratio < 0.45 ? 1.25 : ratio > 0.95 ? t.preyTrim : 1; mul += (target - mul) * 0.5; mul = Math.min(t.preyBoost, Math.max(t.preyTrim, mul)); }
    } else if (r.isPredator) {
      const target = 0.55 + 0.75 * preyMean;
      mul += (target - mul) * 0.25;
      if (ratio < t.floorFrac) mul = Math.max(mul, 1.2);
      mul = Math.min(1.6, Math.max(0.4, mul));
    } else mul = 1;
    out.set(r.kind, { mul, protected: prot });
  }
  return out;
}

/** ADR-812: a small immigration group walks in from the resident area's edge (the ADR-800 migration
 * machinery's pattern) so a kind at zero is never permanently gone from the world. */
export function spawnImmigrantGroup(world: World, kindKey: string, vp: { x: number; y: number }, buildings: BuildingGrid | undefined, count: number): number {
  const def = animalDefs().find((d) => d.key === kindKey); if (!def || count <= 0) return 0;
  const dayN = timeOfDay(world).day;
  const h = migrationHash(world.seed, dayN * 131 + 17, kindKey.length * 7919 + kindKey.charCodeAt(0));
  const ang = (h % 628) / 100, edge = 44;
  const sx = Math.round(vp.x + Math.cos(ang) * edge), sy = Math.round(vp.y + Math.sin(ang) * edge);
  const gx = Math.round(vp.x - Math.cos(ang) * edge), gy = Math.round(vp.y - Math.sin(ang) * edge);
  let spawned = 0;
  for (let i = 0; i < count; i++) {
    const x = sx + (i % 3) - 1, y = sy + Math.floor(i / 3);
    if (populationBlocked(world, x, y, buildings)) continue;
    const e = spawnAnimal(world, kindKey, x, y);
    applyWildAge(world, e);
    maybeMarkOld(world, e);
    setMigrantDrive(world, e, { gx, gy, untilTick: world.tick + Math.round(timeOfDay(world).dayLengthTicks / 12) });
    spawned++;
  }
  return spawned;
}

/** ADR-812: the daily director — runs on day change only (checked inside the 1 Hz predation system,
 * the migrationTick pattern). Reads the spawner's live tracked tallies, adjusts per-kind spawn
 * densities within the existing caps, and immigrates any animal kind that has hit zero. */
export function predationDirectorDay(world: World, sp: PopulationSpawner, viewpoints: readonly { x: number; y: number }[], buildings?: BuildingGrid): void {
  const state = predationStateOf(world);
  const t = predationTuning();
  const defs = animalDefs();
  const preyKeys = new Set<string>(); const predKeys = new Set<string>();
  for (const d of defs) if (d.predator) { predKeys.add(d.key); for (const k of d.predator.preyKeys) preyKeys.add(k); }
  const rows: PredationRow[] = [];
  for (const en of sp.entries) {
    if (en.category !== "animal") continue;
    rows.push({ kind: en.kind, alive: sp.count(en.kind), cap: en.globalCap, kills: state.kills.get(en.kind) ?? 0, isPrey: preyKeys.has(en.kind), isPredator: predKeys.has(en.kind) });
  }
  const results = predationDailyUpdate(rows, state.mul, state.protectedKinds, t);
  state.protectedKinds = new Set([...results].filter(([, r]) => r.protected).map(([k]) => k));
  const spring = seasonAt(world).index === SeasonId.Spring;
  for (const en of sp.entries) {
    if (en.category !== "animal") continue;
    if (!state.baseDensity.has(en.kind)) state.baseDensity.set(en.kind, en.density);
    const r = results.get(en.kind); const mul = r?.mul ?? 1;
    state.mul.set(en.kind, mul);
    en.density = (state.baseDensity.get(en.kind) ?? en.density) * mul * (spring && preyKeys.has(en.kind) ? t.springMul : 1);
    if (sp.count(en.kind) === 0 && viewpoints.length) spawnImmigrantGroup(world, en.kind, viewpoints[0]!, buildings, Math.min(t.immigrants, Math.max(1, en.group?.[1] ?? 1)));
  }
  state.kills.clear();
}

/** ADR-812: pick a prey animal for a hungry predator (think ticks only, over the already-built live
 * list — the packShareTarget precedent). Weak first: wounded (+2), old or young (+1); then nearest;
 * then lowest entity id. Director-protected kinds are never selected — the predator switches prey
 * instead of finishing a kind off. Tamed animals and mounts are not prey. */
export function predatorPreyTarget(world: World, self: Entity, def: AnimalDef, tx: number, ty: number, animals: readonly Entity[]): { target: Entity; x: number; y: number; d2: number; maxHp: number } | undefined {
  const pd = def.predator; if (!pd) return undefined;
  const protectedKinds = predationProtectedKinds(world);
  const defs = animalDefs();
  const r2 = pd.huntRadius * pd.huntRadius;
  let best: { target: Entity; x: number; y: number; d2: number; maxHp: number } | undefined; let bestScore = -1;
  for (const o of animals) {
    if (o === self) continue;
    const ok = world.getField(o, Animal, "kind"); if (ok === undefined || !pd.preyKinds.has(ok)) continue;
    const odef = defs[ok]; if (!odef || protectedKinds.has(odef.key)) continue;
    if (world.has(o, Tamed) || (world.isRegistered(Mount) && world.has(o, Mount))) continue;
    const ot = world.get(o, Transform); if (!ot) continue;
    const ddx = ot.x - tx, ddy = ot.y - ty; const d2 = ddx * ddx + ddy * ddy; if (d2 > r2) continue;
    const oh = world.get(o, Health); if (!oh || oh.hp <= 0) continue;
    let score = 0;
    if (oh.hp < oh.max) score += 2; // already wounded — the classic weak target
    const age = animalAge(world, o); if (age) { if (age.frac >= 0.7 || age.frac < 0.25) score += 1; } // old, or young
    if (!best || score > bestScore || (score === bestScore && (d2 < best.d2 || (d2 === best.d2 && o < best.target)))) { best = { target: o, x: ot.x, y: ot.y, d2, maxHp: oh.max }; bestScore = score; }
  }
  return best;
}

/** ADR-812: nearest person a predator may treat as food / a proximity threat — same validity rules
 * as the existing hostile path: Creative players are ignored (standing ruling), UI-shielded and
 * spawn-safe-radius survivors are never targets, the dead are not food. */
export function nearestFoodSurvivor(world: World, tx: number, ty: number, radius: number, few: boolean, index: ReturnType<typeof installSpatialIndex>): { target: Entity; x: number; y: number; d2: number } | undefined {
  let best: { target: Entity; x: number; y: number; d2: number } | undefined;
  const consider = (p: Entity, px: number, py: number): void => {
    if (isCreativePlayer(world, p) || isUiShielded(world, p) || inSpawnSafeRadius(world, px, py)) return;
    const ddx = px - tx, ddy = py - ty; const d2 = ddx * ddx + ddy * ddy;
    if (d2 > radius * radius) return;
    if (!best || d2 < best.d2 || (d2 === best.d2 && p < best.target)) best = { target: p, x: px, y: py, d2 };
  };
  if (few) { for (let i = 0; i < THREATS.length; i += 3) consider(THREATS[i]! as Entity, THREATS[i + 1]!, THREATS[i + 2]!); }
  else for (const p of index.queryRadius(tx, ty, radius)) { if (!world.has(p, Survival) || world.has(p, Dead)) continue; const pt = world.get(p, Transform)!; consider(p, pt.x, pt.y); }
  return best;
}

/** ADR-812: finish a feed — satiation returns in proportion to how much of the carcass the predator
 * actually got through (fracBefore × the uneaten share remains), and the bag's spoilable (meat)
 * items are eaten down by the same share, so a fed-on carcass yields less loot. Other hungry
 * predators may share the same bag (competition = shared feeding; owner-defence was cut — see
 * DECISIONS ADR-812). */
export function finishFeeding(world: World, e: Entity, def: AnimalDef, rec: HuntRecord, earned: number): void {
  const full = predatorFullTicks(world, def);
  const newFrac = Math.min(1, Math.max(0, rec.fracBefore * (1 - earned)));
  world.setField(e, Animal, "fedTick", Math.max(0, world.tick - Math.round(newFrac * full)));
  if (rec.bag !== 0 && world.isAlive(rec.bag) && earned > 0) {
    const defs = gameplayDefs(world);
    const slots = readSlots(world, rec.bag);
    let changed = false;
    for (let i = 0; i < slots.slotCount; i++) {
      const id = slots.item(i); if (!id || defs.items.get(id)?.spoilSeconds === undefined) continue;
      const eat = Math.round(slots.count(i) * earned); if (eat <= 0) continue;
      slots.put(i, id, slots.count(i) - eat); changed = true;
    }
    if (changed) writeSlots(world, rec.bag, slots, defs);
  }
}

function predationDirectorTick(world: World, sp: PopulationSpawner, viewpoints: () => readonly { x: number; y: number }[], buildings?: BuildingGrid): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const day = timeOfDay(world).day;
  const state = predationStateOf(world);
  if (state.lastDay === day) return;
  const first = state.lastDay < 0;
  state.lastDay = day;
  if (first) return; // first contact only anchors the day — densities start at the data values
  predationDirectorDay(world, sp, viewpoints(), buildings);
}

/** ADR-475: wild-deer herds graze and move on when the patch is bare. The scope's migrationSystem /
 * migrationDirectionFor / wildlife.ts do not exist in this tree — the real system is this file's
 * animalAISystem (wander around homeX/homeY) plus the tamed graze path (husbandry.ts GrazedTile /
 * Grazing). So a herd is a spawn-centre cohort (no Herd component): deer share a home, graze the grass
 * tiles around it, and when the patch is bare the shared home shifts deterministically (the same new
 * home for every deer with the same old home, so the cohort moves as a group) and each deer wanders
 * toward it. The move is a drift, not a forced march: the deer reach the new home by wandering around
 * it, like any other wander goal. No new per-tick scan: the graze runs inside the existing
 * animalAISystem loop, and the bare-patch check runs only on graze completions and think ticks. */
/** Cervid grazers v1 — only deer (not rabbits, boars, horses, or other animals). */
export const HERD_DEER_KEYS: ReadonlySet<string> = new Set(["animal_deer", "animal_red_deer", "animal_elk", "animal_stag", "animal_moose"]);
/** Grass terrain tile id — the same tile husbandry.ts calls GRASS_TILE. Duplicated, not imported:
 * husbandry imports population, so population cannot import husbandry (import cycle). */
export const HERD_GRASS_TILE = 3;
/** Wild-graze timing — the same 20 s graze / 180 s regrow as the tamed path (husbandry.ts
 * GRAZE_SECONDS / GRASS_REGROW_SECONDS). A wild graze depletes the same shared GrazedTile, so the
 * timings must match; duplicated for the same cycle reason as HERD_GRASS_TILE. */
export const HERD_GRAZE_SECONDS = 20, HERD_GRASS_REGROW_SECONDS = 180;
/** ADR-475: herd tuning (ai.json tuning.herd; defaults when absent). */
export interface HerdTuning { grazeCooldownSeconds: number; bareRadius: number; bareFrac: number; moveMinTiles: number; moveMaxTiles: number }
export function herdTuning(): HerdTuning {
  const t = populationData().ai.tuning?.herd;
  return { grazeCooldownSeconds: t?.grazeCooldownSeconds ?? 30, bareRadius: t?.bareRadius ?? 5, bareFrac: t?.bareFrac ?? 0.5, moveMinTiles: t?.moveMinTiles ?? 40, moveMaxTiles: t?.moveMaxTiles ?? 100 };
}
/** Tick of the last graze START per deer (sim-local; the 30 s rate cap). */
const lastGrazeStart = new WeakMap<World, Map<Entity, number>>();
const lastGrazeStartOf = (w: World): Map<Entity, number> => { let m = lastGrazeStart.get(w); if (!m) lastGrazeStart.set(w, (m = new Map())); return m; };
/** Grass terrain tiles and live (not yet regrown) grazed tiles within `radius` of the herd centre. */
export function herdPatchState(world: World, homeX: number, homeY: number, radius: number): { grass: number; grazed: number } {
  const terrain = world.getResource(TerrainRes);
  let grass = 0;
  if (terrain) {
    const cx = Math.floor(homeX), cy = Math.floor(homeY);
    for (let ty = cy - radius; ty <= cy + radius; ty++) for (let tx = cx - radius; tx <= cx + radius; tx++) {
      if (Math.hypot(tx + 0.5 - homeX, ty + 0.5 - homeY) > radius) continue;
      if (terrain.tileAt(tx, ty) === HERD_GRASS_TILE) grass++;
    }
  }
  let grazed = 0;
  for (const g of world.query([GrazedTile])) {
    const v = world.get(g, GrazedTile)!;
    if (v.regrowTick <= world.tick) continue; // regrown: grass again, not bare
    if (Math.hypot(v.tx + 0.5 - homeX, v.ty + 0.5 - homeY) <= radius) grazed++;
  }
  return { grass, grazed };
}
/** Deterministic new home for a herd at (homeX, homeY): moveMinTiles..moveMaxTiles in the seasonal
 * direction (winter west, summer east; spring/fall pick a cardinal by hash), preferring a grass tile
 * and falling back to any walkable tile (up to 4 rotations, 90 degrees each). Deterministic from the
 * old home + season, so every deer sharing a home computes the same new home and the cohort moves as
 * a group. Undefined when no walkable target exists (the herd stays). */
export function herdNewHome(world: World, homeX: number, homeY: number, tuning: HerdTuning = herdTuning()): { x: number; y: number } | undefined {
  const season = seasonAt(world).index;
  const hx = Math.floor(homeX), hy = Math.floor(homeY);
  const hash = ((hx * 73856093) ^ (hy * 19349663) ^ (season * 83492791)) >>> 0;
  const dist = tuning.moveMinTiles + (hash % (tuning.moveMaxTiles - tuning.moveMinTiles + 1));
  let dx = 0, dy = 0;
  if (season === SeasonId.Winter) dx = -1;
  else if (season === SeasonId.Summer) dx = 1;
  else { const d = hash % 4; dx = [1, -1, 0, 0][d]!; dy = [0, 0, 1, -1][d]!; }
  const terrain = world.getResource(TerrainRes);
  const unwalk = gameplayDefs(world).worldgen.unwalkableTiles;
  const tileAt = (x: number, y: number): number => (terrain ? terrain.tileAt(Math.floor(x), Math.floor(y)) : -1);
  const walkable = (x: number, y: number): boolean => { const t = tileAt(x, y); return t >= 0 && !unwalk.has(t); };
  // Prefer a grass target (a meadow to graze); fall back to any walkable target.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < 4; i++) {
      const ang = Math.atan2(dy, dx) + (i * Math.PI) / 2;
      const nx = homeX + Math.cos(ang) * dist, ny = homeY + Math.sin(ang) * dist;
      if (!walkable(nx, ny)) continue;
      if (pass === 0 && tileAt(nx, ny) !== HERD_GRASS_TILE) continue;
      return { x: nx, y: ny };
    }
  }
  return undefined;
}
/** If the patch around this deer's home is bare (> bareFrac of grass tiles grazed), shift the shared
 * home to the deterministic new home and set this deer walking toward it. A deer whose patch is not
 * bare (or has no grass at all) stays put. */
function maybeMoveHerdOn(world: World, e: Entity, tuning: HerdTuning): void {
  const a = world.get(e, Animal); if (!a) return;
  const { grass, grazed } = herdPatchState(world, a.homeX, a.homeY, tuning.bareRadius);
  if (grass <= 0 || grazed / grass <= tuning.bareFrac) return;
  const next = herdNewHome(world, a.homeX, a.homeY, tuning);
  if (!next) return;
  world.set(e, Animal, { homeX: next.x, homeY: next.y, goalX: next.x, goalY: next.y, state: AnimalState.Wander });
}
/** One tick of wild-deer grazing for a deer already processed by the main loop (state/goal written
 * back). Start: an Idle deer on ungrazed grass starts a 20 s graze (at most one start per deer per
 * 30 s). Completion: the tile becomes a bare GrazedTile (180 s regrow, shared with the tamed path)
 * and the patch is checked for the move-on. A deer that walked off its tile abandons the graze. */
function herdGrazeTick(world: World, e: Entity, def: AnimalDef, tame: boolean, grazed: Map<string, number>): void {
  if (tame || !HERD_DEER_KEYS.has(def.key)) return;
  const tuning = herdTuning();
  const now = world.tick;
  const t = world.get(e, Transform); if (!t) return;
  const tx = Math.floor(t.x), ty = Math.floor(t.y); const key = `${tx},${ty}`;
  const g = world.get(e, Grazing);
  if (g) {
    if (g.tx !== tx || g.ty !== ty) { world.remove(e, Grazing); return; } // walked off the tile — restart elsewhere
    if (g.doneTick > now) return; // still grazing
    world.remove(e, Grazing);
    const old = grazed.get(key);
    const regrowTick = now + Math.round(HERD_GRASS_REGROW_SECONDS * DEFAULT_TICK_HZ);
    if (old !== undefined && old > now) {
      // Already grazed and still bare (another deer got there first): refresh the bare timer.
      for (const ge of world.query([GrazedTile])) { const v = world.get(ge, GrazedTile)!; if (v.tx === tx && v.ty === ty) { world.set(ge, GrazedTile, { regrowTick }); break; } }
      grazed.set(key, regrowTick);
    } else {
      const ge = world.create(); world.add(ge, GrazedTile, { tx, ty, regrowTick }); indexEntity(world, ge); grazed.set(key, regrowTick);
    }
    maybeMoveHerdOn(world, e, tuning);
    return;
  }
  if (world.getField(e, Animal, "state") !== AnimalState.Idle) return;
  const last = lastGrazeStartOf(world).get(e) ?? -1e9;
  if (now - last < Math.round(tuning.grazeCooldownSeconds * DEFAULT_TICK_HZ)) return;
  const terrain = world.getResource(TerrainRes); if (!terrain) return;
  if (terrain.tileAt(tx, ty) !== HERD_GRASS_TILE) return;
  const old = grazed.get(key);
  if (old !== undefined && old > now) return; // already bare
  world.add(e, Grazing, { tx, ty, doneTick: now + Math.round(HERD_GRAZE_SECONDS * DEFAULT_TICK_HZ) });
  lastGrazeStartOf(world).set(e, now);
}

/** ADR-463: subscribe to Died (every creature death) — a fresh animal or zombie kill near a survivor
 *  draws 2 crows that circle the kill on the ground (no flight logic; Wander goals on a circle, reuse
 *  of creatureStep). Player deaths and tame-pet deaths do not (a dead survivor is not carrion, and a
 *  pet is family). The loot bag is not guaranteed to exist when Died delivers — the dead sweep in
 *  animalAISystem runs after gameplay.death in the same tick, so the bag is normally there already,
 *  but the crow adopts one later on its own think ticks if it appears then. Crows are spawned directly
 *  (not through the spawner), so they bypass the crow globalCap and are never distance-despawned —
 *  they are destroyed explicitly when their cap expires or their adopted bag is gone. */
export function installCarrion(world: World): void {
  world.events.on(Died, (p: { entity: Entity; cause: number }) => {
    if (!isAuthority(world) || world.isReplaying) return;
    const dead = p.entity;
    if (!world.isAlive(dead)) return;
    if (!world.has(dead, Animal) && !world.has(dead, Zombie)) return; // animal / zombie kills only
    if (world.has(dead, Pet)) return; // not a tame pet
    const t = world.get(dead, Transform);
    if (!t) return;
    const cfg = carrionTuning();
    const index = installSpatialIndex(world);
    let nearPlayer = false;
    for (const q of index.queryRadius(t.x, t.y, cfg.nearPlayerTiles)) if (world.has(q, Survival) && !world.has(q, Dead)) { nearPlayer = true; break; }
    if (!nearPlayer) return;
    const rng = world.rngFor("carrion", dead);
    for (let i = 0; i < cfg.crowsPerKill; i++) {
      const a = rng.next() * Math.PI * 2, r = 1 + rng.next() * 2;
      const crow = spawnAnimal(world, "animal_crow", t.x + Math.cos(a) * r, t.y + Math.sin(a) * r);
      // Circle the kill itself, not the crow's spawn spot: home is the death position.
      world.setField(crow, Animal, "homeX", t.x);
      world.setField(crow, Animal, "homeY", t.y);
      // Adopt the kill's loot bag now if it is already here (animalAI's dead sweep runs before delivery).
      let bag = 0;
      for (const q of index.queryRadius(t.x, t.y, 4)) if (world.has(q, LootBag)) { bag = q; break; }
      world.add(crow, Carrion, { bag, untilTick: world.tick + Math.round(cfg.maxSeconds * DEFAULT_TICK_HZ), angle: Math.floor((i / cfg.crowsPerKill) * 256) });
    }
  });
}
/**
 * ADR-462: nearest land tile adjacent to water within `radius` of (x,y), or undefined. Expanding
 * square rings (step 1, so 1-wide streams are never stepped over), first hit wins — bounded by the
 * radius square (≤ 625 tiles at radius 12) and only called on a successful drink roll on a think
 * tick, never per tick. The goal is always land: water tiles are unwalkable for animals, so the
 * drink goal is the shore, never the water itself.
 */
/** ADR-784: the widest bait radius in the piece data (the scan bound for nearestBait);
 *  computed once — piece defs are process-global data. */
let baitScanRadiusCache: number | undefined;
function baitScanRadius(world: World): number {
  if (baitScanRadiusCache === undefined) {
    baitScanRadiusCache = 0;
    for (const def of gameplayDefs(world).pieces.values()) if (def.features.bait) baitScanRadiusCache = Math.max(baitScanRadiusCache, def.features.bait.radius);
  }
  return baitScanRadiusCache;
}
/** ADR-784: the nearest bait pile (pieces.json features.bait) listing this species, within
 *  the pile's own radius. One spatial-index query on the animal's think tick — the same
 *  cadence and cost shape as the drink/shade scan, never per tick. */
export function nearestBait(world: World, kindKey: string, x: number, y: number): { e: Entity; x: number; y: number; d2: number } | undefined {
  const scan = baitScanRadius(world); if (scan <= 0) return undefined;
  const index = installSpatialIndex(world);
  let best: { e: Entity; x: number; y: number; d2: number } | undefined;
  for (const q of index.queryRadius(x, y, scan)) {
    if (!world.has(q, BuildPiece)) continue;
    const t = world.getField(q, BuildPiece, "type"); const def = t === undefined ? undefined : gameplayDefs(world).pieces.get(t);
    const bait = def?.features.bait; if (!bait || !bait.kinds.includes(kindKey)) continue;
    const pt = world.get(q, Transform)!; const dx = pt.x - x, dy = pt.y - y; const d2 = dx * dx + dy * dy;
    if (d2 > bait.radius * bait.radius) continue;
    if (!best || d2 < best.d2 || (d2 === best.d2 && q < best.e)) best = { e: q, x: pt.x, y: pt.y, d2 };
  }
  return best;
}
export function findDrinkShore(world: World, x: number, y: number, radius: number): { x: number; y: number } | undefined {
  const terrain = world.getResource(TerrainRes); if (!terrain) return undefined;
  const defs = gameplayDefs(world); const swim = defs.movement.swimTiles; const unwalk = defs.worldgen.unwalkableTiles;
  const shoreAt = (cx: number, cy: number): { x: number; y: number } | undefined => {
    if (!swim.has(terrain.tileAt(cx, cy))) return undefined; // need a water tile
    let best: { x: number; y: number; d2: number } | undefined;
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const tx = cx + ox, ty = cy + oy; const t = terrain.tileAt(tx, ty);
      if (swim.has(t) || unwalk.has(t)) continue;
      const d2 = (tx + 0.5 - x) ** 2 + (ty + 0.5 - y) ** 2;
      if (!best || d2 < best.d2) best = { x: tx + 0.5, y: ty + 0.5, d2 };
    }
    return best === undefined ? undefined : { x: best.x, y: best.y };
  };
  for (let r = 0; r <= radius; r++) {
    for (let dx = -r; dx <= r; dx++) for (const dy of [-r, r]) { const hit = shoreAt(Math.floor(x) + dx, Math.floor(y) + dy); if (hit) return hit; }
    for (let dy = -r + 1; dy <= r - 1; dy++) for (const dx of [-r, r]) { const hit = shoreAt(Math.floor(x) + dx, Math.floor(y) + dy); if (hit) return hit; }
  }
  return undefined;
}
/**
 * ADR-462: does an animal at (x,y) linger in shade right now — raining or a heat wave, and already
 * standing under cover (roof/walls point query; no directed shade search exists to reuse). Rain cover
 * is `rain < 1`, heat shade is `sun < 1`.
 */
export function shadeLingerAt(world: World, x: number, y: number): boolean {
  const w = weatherAt(world, x, y); // ADR-868: the animal's own sky
  if (!isRaining(w.kind) && w.kind !== WeatherKind.Heat) return false;
  const sh = shelterAt(world, x, y, 0, w.windDir);
  return isRaining(w.kind) ? sh.rain < 1 : sh.sun < 1;
}
/** ADR-800: the forest tile id in spawns.json `biomes` (canopy cover), duplicated beside
 *  HERD_GRASS_TILE for the same cycle reason. */
export const FOREST_TILE = 4;
/**
 * ADR-800 (item 7): nearest forest (tree-canopy) tile within `radius` — the directed cover
 * search ADR-462's shade linger never had. Same expanding-ring walk as findDrinkShore,
 * called only on an animal's think tick: bounded at (2r+1)^2 tile reads, no per-tick cost.
 */
export function findCoverTile(world: World, x: number, y: number, radius: number): { x: number; y: number } | undefined {
  const terrain = world.getResource(TerrainRes); if (!terrain) return undefined;
  const unwalk = gameplayDefs(world).worldgen.unwalkableTiles;
  const at = (cx: number, cy: number): { x: number; y: number } | undefined => {
    const t = terrain.tileAt(cx, cy);
    return t === FOREST_TILE && !unwalk.has(t) ? { x: cx + 0.5, y: cy + 0.5 } : undefined;
  };
  for (let r = 0; r <= radius; r++) {
    for (let dx = -r; dx <= r; dx++) for (const dy of [-r, r]) { const hit = at(Math.floor(x) + dx, Math.floor(y) + dy); if (hit) return hit; }
    for (let dy = -r + 1; dy <= r - 1; dy++) for (const dx of [-r, r]) { const hit = at(Math.floor(x) + dx, Math.floor(y) + dy); if (hit) return hit; }
  }
  return undefined;
}
/** Roll an animal's loot (deterministic per entity) into an ownerless LootBag at its body. */
export function dropAnimalLoot(world: World, e: Entity): Entity | undefined {
  const a = world.get(e, Animal); const def = a && animalDefs()[a.kind]; const t = world.get(e, Transform); if (!def || !t) return undefined;
  const rng = world.rngFor("animal.loot", e); const defs = gameplayDefs(world);
  const roll = (rows: readonly LootEntry[]): { item: number; n: number }[] => rows.map((l) => ({ item: defs.itemId(l.item), n: rng.next() < l.chance ? rng.int(l.min, l.max + 1) : 0 })).filter((r) => r.n > 0);
  const rolled = roll(def.loot);
  // ADR-496: an old animal's extra roll — on top of the normal table, never replacing it. The
  // extra draws continue the same "animal.loot" stream (after the base draws), so a normal
  // animal's loot is byte-identical to before.
  if (world.getField(e, Animal, "old") === 1) rolled.push(...roll(def.oldLoot));
  // ADR-778: projectiles stuck in the animal come back with its loot — the bag exists for
  // them even when the table itself rolls empty.
  const stuck = takeEmbeddedShots(world, e);
  if (!rolled.length && !stuck.length) return undefined;
  const bag = world.create();
  world.add(bag, Transform, { x: t.x, y: t.y, z: t.z }).add(bag, Container, { slotCount: Math.max(4, rolled.length + stuck.length) }).add(bag, ContainerViewers)
    .add(bag, LootBag, lootBagInit(world, 0, "creature", LootSource.Animal));
  // ADR-486: a fresh kill smells — the loot bag carries the kill smell while it holds spoilable
  // meat (the spoilage pass keeps it honest as the bag is emptied; a bag of only bone/hide never smells).
  if (rolled.some((r) => defs.items.get(r.item)?.spoilSeconds)) setSmellEmitter(world, bag, defs.ai.smell.kill);
  for (const r of rolled) addItem(world, bag, r.item, r.n);
  addEmbeddedToBag(world, bag, stuck);
  tagLootSource(world, bag, LootSource.Animal); indexEntity(world, bag); return bag;
}
/** ADR-778: write the projectiles stuck in a dead creature into its loot bag as full
 * tuples — a thrown weapon keeps the durability / crafter / quality it was thrown with. */
export function addEmbeddedToBag(world: World, bag: Entity, shots: readonly EmbeddedShot[]): void {
  if (!shots.length) return;
  const defs = gameplayDefs(world); const v = readSlots(world, bag);
  for (const s of shots) slotsAdd(v, s.item, s.count, defs, s.created, s.durability, s.crafter, s.quality);
  writeSlots(world, bag, v, defs);
}

/** ADR-160: roll a dead zombie's ai.json archetype loot (the zombie def key) into an ownerless, hand-lootable LootBag. */
export function dropZombieLoot(world: World, e: Entity): Entity | undefined {
  const z = world.get(e, Zombie); const t = world.get(e, Transform); if (!z || !t) return undefined;
  const defs = gameplayDefs(world); const key = defs.zombies.get(z.kind)?.key; if (!key) return undefined;
  let loot: readonly { item: string; min: number; max: number; chance: number }[];
  try { loot = resolveBehavior(key).loot; } catch { return undefined; }
  const rng = world.rngFor("zombie.loot", e);
  const rolled = loot.map((l) => ({ item: defs.itemId(l.item), n: rng.next() < l.chance ? rng.int(l.min, l.max + 1) : 0 })).filter((r) => r.n > 0);
  // ADR-778: projectiles stuck in the zombie come back with its loot, like an animal's.
  const stuck = takeEmbeddedShots(world, e);
  if (!rolled.length && !stuck.length) return undefined;
  const bag = world.create();
  world.add(bag, Transform, { x: t.x, y: t.y, z: t.z }).add(bag, Container, { slotCount: Math.max(4, rolled.length + stuck.length) }).add(bag, ContainerViewers)
    .add(bag, LootBag, lootBagInit(world, 0, "creature", LootSource.Zombie));
  // ADR-486: a zombie's bag smells while it holds spoilable loot, like an animal kill's (same
  // spoilage-pass maintenance; zombie loot is often rot already, which smells on its own).
  if (rolled.some((r) => defs.items.get(r.item)?.spoilSeconds || r.item === defs.spoiledItem)) setSmellEmitter(world, bag, defs.ai.smell.kill);
  for (const r of rolled) addItem(world, bag, r.item, r.n);
  addEmbeddedToBag(world, bag, stuck);
  tagLootSource(world, bag, LootSource.Zombie); indexEntity(world, bag); return bag;
}

/** Tile lookup used by population when the world has no TerrainRes (the server reads ChunkManager directly). */
export const PopulationTiles = defineResource<(tx: number, ty: number) => number>("gameplay.PopulationTiles");
export function populationTile(world: World, tx: number, ty: number): number {
  const t = world.getResource(TerrainRes); if (t) return t.tileAt(tx, ty);
  return world.getResource(PopulationTiles)?.(tx, ty) ?? 0;
}
const animAt = (world: World, e: Entity, anim: Anim): void => { if (world.has(e, AnimState) && world.getField(e, AnimState, "anim") !== Anim.Hurt) setAnim(world, e, anim); };


/** Bear structure damage (twig / wood). Highest material tier a bear can claw through: 0 = twig, 1 = wood.
 *  Stone (2), metal (3), reinforced (4) and powered (5) pieces are never damaged by bears. */
export const BEAR_STRUCTURE_MAX_TIER = 1;
/** Twig is flimsy: a bear's claw does this much more to a twig piece than to a wood one. */
export const BEAR_TWIG_DAMAGE_MUL = 1.5;
/** Extra reach (tiles) on a structure swing, matching the zombie structure reach slack. */
const BEAR_STRUCTURE_REACH_SLACK = 0.7;

/**
 * A wild bear hunting a survivor that a structure blocks from its prey claws the blocking piece when that piece is
 * twig or wood and the prey cannot be reached by walking around (a sealed wall / closed door). Stone and higher
 * tiers are left alone, and so is any piece the bear can simply walk around. Pack members (ADR-539) never damage
 * structures: they watch the doors and give up after the ADR-872 indoor timer. Returns true while the bear is at a
 * clawable piece (even between swings), so the caller holds position. Uses the bear's own attack cooldown (`thinkAt`).
 */
function bearStructureAttack(world: World, e: Entity, def: AnimalDef, tx: number, ty: number, px: number, py: number, pz: number, dt: number, tileBlocked: TileBlocked, thinkAt: number): boolean {
  if (def.key !== "animal_bear" || !def.attack || world.has(e, PackMember) || world.has(e, Tamed)) return false;
  const dmg = def.attack.structureDamage ?? 0; if (dmg <= 0) return false;
  if (!biteBlocked(world, tx, ty, px, py, pz, tileBlocked)) return false;
  const piece = biteBlockerPiece(world, tx, ty, px, py, pz);
  if (!piece || !world.isAlive(piece) || !world.has(piece, BuildPiece)) return false;
  const tier = world.getField(piece, BuildPiece, "tier") ?? 1;
  if (tier > BEAR_STRUCTURE_MAX_TIER) return false;
  const pt = world.get(piece, Transform); if (!pt) return false;
  const reach = def.attack.range + BEAR_STRUCTURE_REACH_SLACK;
  if (Math.hypot(pt.x - tx, pt.y - ty) > reach) return false;
  // Walk around when a route exists; only claw when the prey is sealed off from this bear.
  if (navReachable(world, e, tx, ty, px, py)) return false;
  if (world.tick >= thinkAt) {
    const amount = tier === 0 ? dmg * BEAR_TWIG_DAMAGE_MUL : dmg;
    applyDamage(world, piece, amount, e, DamageCause.Combat, 0, false, DamageType.Slashing);
    makeNoise(world, e, gameplayDefs(world).noise.structureHit);
    animAt(world, e, Anim.Attack);
    world.setField(e, Animal, "thinkAt", world.tick + Math.max(1, Math.round(def.attack.cooldownSeconds / dt)));
  }
  return true;
}

/** ADR-539: a way into a structure — a hung door (open iff its DoorState is open) or a doorway
 * frame with no door hung (an open way in, by definition). */
export interface PackOpening { x: number; y: number; open: boolean }
/** Doors / open doorways within `radius` of (x, y), nearest first. Only ever called from
 * packMemberTick on its 20-tick decision cadence, and only while the prey is indoors — never
 * a per-tick scan, and never while the pack hunts in the open. */
export function packOpeningsNear(world: World, x: number, y: number, radius = 12): PackOpening[] {
  const idx = structures(world);
  const doors: PackOpening[] = []; const frames: PackOpening[] = [];
  for (const e of world.query([BuildPiece, Transform], [Dead])) {
    const def = gameplayDefs(world).pieces.get(world.getField(e, BuildPiece, "type")!);
    if (!def) continue;
    const t = world.get(e, Transform)!; if (Math.hypot(t.x - x, t.y - y) > radius) continue;
    // A hung door is its own piece (def.door) with a DoorState attachment; a doorway frame
    // (opening Door) never carries one — the door hangs beside it in the same slot, so a frame
    // counts as an open way in only when no door piece sits in its slot.
    if (def.door) doors.push({ x: t.x, y: t.y, open: idx.doorOpen(e) });
    else if (def.opening === 2 /* SocketKind.Door — a const enum, erased at runtime across modules */) frames.push({ x: t.x, y: t.y, open: true });
  }
  const out = [...doors];
  for (const f of frames) if (!doors.some((dr) => Math.hypot(dr.x - f.x, dr.y - f.y) < 1)) out.push(f);
  return out.sort((a, b) => (Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y)));
}
/** ADR-539 pack steering — the predator version of hordeSteer, driving Animal goals instead of
 * ZombieBrain. One tick of a pack member's hunt (called from animalAISystem, which skips the
 * normal loop for pack members entirely):
 * - prey gone (dead / destroyed) -> disband to a plain animal (drop PackMember, wander home),
 *   mirroring hordeSteer's disband when its target piece is gone.
 * - prey in the open -> Attack the prey itself. The safe-radius acquisition ban, the leash /
 *   chase limit and fleeing do NOT apply: a directed pack is exempt, the same exemption horde
 *   members get (otherwise a pack could never reach a player standing at home, and a hurt wolf
 *   would break off a directed hunt). The bite is the normal animal bite, on the prey only —
 *   never on a wall, door or any other piece: there is no structure-attack path here at all,
 *   and the bite is refused while a wall stands between member and prey.
 * - prey sheltered (shelterAt().enclosed, or walled off from this member — a roofless pen
 *   counts too) -> WATCH: hold at the nearest door / open doorway in Investigate (walk in,
 *   do not attack) and re-check on the 20-tick decision cadence; the moment a way in is open,
 *   the goal becomes the prey and creatureStep routes the member through the opening — its A*
 *   only ever passes open doors / doorways, never closed doors or walls, so a closed door is
 *   a hard stop. No door at all -> hold at the pack watch point (the prey's base centroid, or
 *   the prey's position when there is no base). A member hunting sheltered prey may only bite
 *   once it is under the roof itself — roof coverage, not enclosure, decides "indoors" for the
 *   bite, because opening the door breaks the enclosure while the prey is still under the roof.
 * Decisions run every 20 ticks (the horde repath cadence); between decisions the member keeps
 * its goal and keeps moving, so a door opening is acted on within ~1 s. */
function packMemberTick(world: World, e: Entity, def: AnimalDef, tx: number, ty: number, dt: number, tileBlocked: TileBlocked, unwalk: ReadonlySet<number>): void {
  const pm = world.get(e, PackMember)!;
  const a = world.get(e, Animal)!;
  const prey = pm.prey as Entity;
  const store = indoorHuntStore(world);
  if (!world.isAlive(prey) || world.has(prey, Dead) || isCreativePlayer(world, prey) || isUiShielded(world, prey)) {
    store.packHunting.delete(pm.pack);
    world.remove(e, PackMember);
    world.setField(e, Animal, "state", AnimalState.Wander);
    world.setField(e, Animal, "goalX", a.homeX); world.setField(e, Animal, "goalY", a.homeY);
    return;
  }
  const pt = world.get(prey, Transform)!;
  const preyIndoors = shelterAt(world, pt.x, pt.y, pt.z ?? 0).enclosed;
  // Indoor give-up rule: when a pack hunts a player inside an enclosed building for 45 s
  // (ai.json tuning.packIndoorGiveUpSeconds), the pack gives up, disbands, and wanders away
  // with a disengage cooldown so members do not immediately re-lock. Stepping outside resets it.
  if (preyIndoors) {
    const cfg = packIndoorGiveUpTuning();
    const giveUpTicks = Math.max(1, Math.round(cfg.giveUpSeconds / dt));
    const entry = store.packHunting.get(pm.pack);
    if (!entry || entry.target !== prey) {
      store.packHunting.set(pm.pack, { target: prey, sinceTick: world.tick });
    } else if (world.tick - entry.sinceTick >= giveUpTicks) {
      const cdTicks = Math.max(1, Math.round(cfg.disengageCooldownSeconds / dt));
      const packId = pm.pack;
      store.packHunting.delete(packId);
      for (const m of [...world.query([PackMember, Animal, Transform], [Dead])]) {
        if (world.getField(m, PackMember, "pack") !== packId) continue;
        const mt = world.get(m, Transform)!;
        const ma = world.get(m, Animal)!;
        world.remove(m, PackMember);
        triggerIndoorGiveUp(world, m, prey, mt.x, mt.y, pt.x, pt.y, ma.homeX, ma.homeY, cfg, cdTicks);
      }
      return;
    }
  } else {
    store.packHunting.delete(pm.pack);
  }
  const blocked = walledOff(world, tx, ty, pt.x, pt.y, pt.z ?? 0, tileBlocked);
  const sheltered = preyIndoors || blocked;
  let state = a.state, gx = a.goalX, gy = a.goalY;
  if (world.tick >= a.thinkAt) {
    if (!sheltered) { state = AnimalState.Attack; gx = pt.x; gy = pt.y; }
    else {
      const openings = packOpeningsNear(world, pt.x, pt.y, 12);
      const open = openings.find((o) => o.open);
      if (open) { state = AnimalState.Attack; gx = pt.x; gy = pt.y; }
      else if (openings.length) { state = AnimalState.Investigate; gx = openings[0]!.x; gy = openings[0]!.y; }
      else { state = AnimalState.Investigate; gx = pm.watchX; gy = pm.watchY; }
    }
    world.setField(e, Animal, "thinkAt", world.tick + 20);
  }
  // The bite is the normal animal bite, on the prey only — and only when the prey is not walled
  // off from this member (a prey standing against the inside of a wall is never bitten through
  // it). Roof coverage, not enclosure, decides "indoors" here: opening the door breaks the
  // room's enclosure, but the prey is still under the roof — so a member hunting roofed prey
  // may only bite once it is under the roof itself (it must cross the threshold, never bite
  // from the doorway).
  const preyRoofed = shelterAt(world, pt.x, pt.y, pt.z ?? 0).covered;
  const memberRoofed = shelterAt(world, tx, ty, world.get(e, Transform)?.z ?? 0).covered;
  if (state === AnimalState.Attack && def.attack && !biteBlocked(world, tx, ty, pt.x, pt.y, pt.z ?? 0, tileBlocked) && (!preyRoofed || memberRoofed)) {
    const ddx = pt.x - tx, ddy = pt.y - ty; const range = def.attack.range + 0.4;
    if (ddx * ddx + ddy * ddy <= range * range) {
      gx = tx; gy = ty;
      if (world.tick >= a.thinkAt) {
        applyDamage(world, prey, def.attack.damage, e, DamageCause.Combat, 0, false, def.attackType); animAt(world, e, Anim.Attack);
        world.setField(e, Animal, "thinkAt", world.tick + Math.max(1, Math.round(def.attack.cooldownSeconds / dt)));
      }
    }
  }
  let moving = false;
  if (state !== AnimalState.Idle && state !== AnimalState.Drink) {
    const dx = gx - tx, dy = gy - ty, d = Math.hypot(dx, dy);
    const sp = (state === AnimalState.Wander || state === AnimalState.Investigate ? def.speed : def.fleeSpeed) * swimSpeedMulAt(world, tx, ty) * dt;
    if (d < 0.1) { /* arrived: a watcher holds at the door, a hunter waits on the prey */ }
    else {
      const nav = creatureStep(world, e, gx, gy, sp, 0, tileBlocked, dt);
      if (nav !== undefined) { moving = nav; /* stalled at a wall/closed door: a watcher keeps watching */ }
      else {
        dampSteerStep(world.getField(e, Transform, "facing") ?? 0, dx, dy, d, sp, dt, _popSteer);
        const mv = Math.min(sp, d); let nx = tx + _popSteer.dx * mv, ny = ty + _popSteer.dy * mv;
        if (unwalk.has(populationTile(world, Math.floor(nx), Math.floor(ny)))) { nx = tx + (dx / d) * mv; ny = ty + (dy / d) * mv; }
        if (!unwalk.has(populationTile(world, Math.floor(nx), Math.floor(ny)))) { world.set(e, Transform, { x: nx, y: ny, facing: _popSteer.facing }); moving = true; }
        else state = AnimalState.Idle;
      }
    }
  }
  const curAnim = world.getField(e, AnimState, "anim");
  const want = moving ? (state === AnimalState.Wander || state === AnimalState.Investigate ? Anim.Walk : Anim.Run) : state === AnimalState.Attack ? (curAnim ?? Anim.Idle) : Anim.Idle;
  animAt(world, e, want);
  if (state !== a.state) world.setField(e, Animal, "state", state);
  if (gx !== a.goalX || gy !== a.goalY) { world.setField(e, Animal, "goalX", gx); world.setField(e, Animal, "goalY", gy); }
}
/**
 * Animal AI (authority, every tick). Idle/wander around home; flee from living survivors in fleeRange (or once hp <= fleeHpFrac);
 * aggressive kinds (ai.json aggro) chase + bite targets within aggro.range, leash back past leashRange: hostile = anyone close,
 * territorial = close to home, defensive = only after being hurt. Death: loot bag + corpse, then removal.
 * ADR-354: species with a taming path never initiate — a tameable animal only ever engages its actual attacker
 * (retaliation below), never a bystander who walks up to it. The moose's ai.json mode is defensive for the same
 * reason; the guard here is the structural rule, so a future tameable added to ai.json as territorial/hostile
 * still cannot attack on sight. Each species keeps its own non-combat behaviour (flee ranges, wander radii).
 */
const THREATS: number[] = []; const THREAT_LIST_MAX = 48;
/**
 * ADR-377: cached animal lists. animalAISystem used to spread + sort the dead sweep and spread the live
 * list out of the query generator every tick — a fresh array (+ sort) per tick for a set that only changes
 * when an animal spawns/dies, gains/loses Dead, or becomes a pet. Both lists rebuild only when a
 * membership counter of a store that gates membership moves (ComponentStore.membership bumps on
 * add/remove, never on field writes — the ADR-315 precedent), so this system's own field writes
 * (state/thinkAt/goal) never invalidate. The dead list stays sorted ascending by entity id, exactly as
 * the old `[...query].sort((x, y) => x - y)` produced; the live list is rebuilt with the same query
 * expression, so its order (reverse-dense of the Animal store, the query driver) is identical too.
 * Per-world (WeakMap): tests run many worlds through this module-level system. The live list is
 * re-validated after the dead sweep because the sweep's corpse destroys and loot-bag Transform adds
 * move the counters.
 */
interface AnimalListCache {
  dead: Entity[]; deadAnimal: number; deadDead: number;
  live: Entity[]; liveAnimal: number; liveTransform: number; liveDead: number; livePet: number;
  /** ADR-785: last season index seen by the AI pass (season-change migration trigger). */
  season?: number;
}
const animalListCaches = new WeakMap<World, AnimalListCache>();
export function animalAISystem(world: World, dt: number): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const index = installSpatialIndex(world); const unwalk = gameplayDefs(world).worldgen.unwalkableTiles;
  // ADR-536: with zombies off, species with a `zombiesOff` override use the boosted defs (the bear
  // hunts); with zombies on the base defs are used, so behaviour is byte-identical to before.
  const defs = worldRules(world).zombies ? animalDefs() : animalDefsZombiesOff();
  // Task 29: hoisted component stores + chase limit. world.get() copies the component into a fresh
  // object per call (~0.8us for Animal alone); the loops below read store data directly instead.
  const aStore = world.store(Animal); const tfStore = world.store(Transform); const deadStore = world.store(Dead);
  const chaseLimit = populationData().ai.tuning?.chaseLimitTiles ?? 18;
  const fog = fogSightFactor(world); // ADR-487: one Weather read per run — the aggro/flee factors below reuse it
  const phase = currentPhaseKey(world); // ADR-495: one phase read per run — the activity window below reuses it
  const drinkCfg = animalDrinkTuning(); // ADR-462 (constant per run; the think + arrival branches share it)
  const tileBlocked: TileBlocked = (tx, ty) => unwalk.has(populationTile(world, tx, ty));
  let cache = animalListCaches.get(world);
  if (cache === undefined) {
    cache = { dead: [], deadAnimal: -1, deadDead: -1, live: [], liveAnimal: -1, liveTransform: -1, liveDead: -1, livePet: -1 };
    animalListCaches.set(world, cache);
  }
  if (cache.deadAnimal !== aStore.membership || cache.deadDead !== deadStore.membership) {
    cache.dead = [...world.query([Animal, Dead])].sort((x, y) => x - y);
    cache.deadAnimal = aStore.membership; cache.deadDead = deadStore.membership;
  }
  for (const e of cache.dead) {
    const as = aStore.slot(entityIndex(e)); const aD = aStore.data;
    if (aD.state[as]! !== AnimalState.Dead) {
      dropAnimalLoot(world, e); world.setField(e, Animal, "state", AnimalState.Dead);
      world.setField(e, Animal, "thinkAt", world.tick + Math.round(ANIMAL_CORPSE_SECONDS / dt)); if (world.has(e, AnimState)) setAnim(world, e, Anim.Die);
    } else if (world.tick >= aD.thinkAt[as]!) world.destroy(e);
  }
  // Task 29: Health/AnimState are only read by the main loop below; resolve them after confirming
  // there is an animal to process, so a world with no animals (and those components unregistered)
  // behaves exactly like before (no throw). THREATS is only consumed by that loop, so skipping its
  // fill here is unobservable.
  // ADR-377: cached live list, rebuilt only when Animal/Transform/Dead/Pet membership moves (see the
  // cache note above). Re-validated here, after the dead sweep, because the sweep's corpse destroys
  // and loot-bag Transform adds move the counters.
  const petStore = world.store(Pet);
  if (cache.liveAnimal !== aStore.membership || cache.liveTransform !== tfStore.membership || cache.liveDead !== deadStore.membership || cache.livePet !== petStore.membership) {
    cache.live = [...world.query([Animal, Transform], [Dead, Pet])]; // ADR-145: pets are driven by petSystem
    cache.liveAnimal = aStore.membership; cache.liveTransform = tfStore.membership; cache.liveDead = deadStore.membership; cache.livePet = petStore.membership;
  }
  const animals = cache.live;
  if (animals.length === 0) return;
  // ADR-785: seasonal migration — when the season turns, most of each wild herd cohort moves
  // on to the season's deterministic new home (herdNewHome biases direction by season:
  // winter west, summer east), whether or not the old patch was grazed bare. Animals sharing
  // a home compute the same target, so the cohort travels together. Runs once per season
  // change over the live list; the first pass only records the season (no load-in stampede).
  const seasonNow = seasonAt(world).index;
  if (cache.season !== seasonNow) {
    const firstPass = cache.season === undefined; cache.season = seasonNow;
    if (!firstPass) for (const e of animals) {
      const a = world.get(e, Animal); if (!a) continue;
      const mdef = defs[a.kind]; if (!mdef || !HERD_DEER_KEYS.has(mdef.key)) continue;
      if (world.has(e, Tamed) || world.has(e, Pet)) continue;
      if (a.state === AnimalState.Flee || a.state === AnimalState.Attack) continue;
      if (world.rngFor("herd.migrate", e).next() >= 0.7) continue;
      const next = herdNewHome(world, a.homeX, a.homeY);
      if (next) world.set(e, Animal, { homeX: next.x, homeY: next.y, goalX: next.x, goalY: next.y, state: AnimalState.Wander });
    }
  }
  // ADR-475: live grazed tiles (key "tx,ty" -> regrowTick), one query per run, shared by the herd
  // graze checks below (the map is updated in place when a wild graze creates/refreshes a tile).
  const grazed = new Map<string, number>();
  const grazedStore = world.isRegistered(GrazedTile) ? world.store(GrazedTile) : null;
  if (grazedStore && grazedStore.size > 0) for (const g of world.query([GrazedTile])) {
    const gi = grazedStore.slot(entityIndex(g));
    grazed.set(String(grazedStore.data.tx[gi]) + "," + String(grazedStore.data.ty[gi]), grazedStore.data.regrowTick[gi]!);
  }
  const hStore = world.store(Health); const anStore = world.store(AnimState);
  const mountReg = world.isRegistered(Mount);
  // ADR-368: the living-zombie list, built once per run (lazily, on the first tame defender that needs
  // it) for nearestClaimHostile — it used to run a spatial radius query per tame animal per tick. The
  // list path scans with the same exact-distance nearest rule (petSystem's Task 29 precedent); ties
  // resolve in query order rather than spatial-index order.
  let zombies: readonly Entity[] | undefined;
  // ADR-215: threat candidates (living survivors) gathered once; a short list beats a radius query over every piece
  // and animal in a village. Same set as the radius query (exact distance on the current Transform).
  THREATS.length = 0; let few = true;
  for (const p of world.query([Survival, Transform], [Dead])) { if (THREATS.length >= 3 * THREAT_LIST_MAX) { few = false; break; } const ps = tfStore.slot(entityIndex(p)); THREATS.push(p, tfStore.data.x[ps]!, tfStore.data.y[ps]!); }
  for (const e of animals) {
    // Task 29: store-direct snapshot at loop top — same staleness as the old world.get() copies
    // (later setFields in this iteration do not change these locals).
    const ei = entityIndex(e); const aSlot = aStore.slot(ei); const aD = aStore.data;
    const aKind = aD.kind[aSlot]!; const def = defs[aKind]; if (!def) continue;
    const owned = mountReg && world.has(e, Mount); // ADR-319: a tamed mount behaves like a domesticated animal
    if (owned && (world.getField(e, Mount, "riderNetId") ?? 0) !== 0) continue; // ridden: mountSystem moves it with its rider
    if (owned && isDrawnDriven(world, e)) continue; // ADR-360: driven from a wagon — the driver steers, the AI must not wander it off
    if (world.isRegistered(RopeLead) && world.has(e, RopeLead)) continue; // ADR-351: led — ropeSystem owns its movement
    const lureable = !owned && mountSpeciesOfAnimal(def.key) > 0; // ADR-319: food in hand calms a wild mount species
    const aState = aD.state[aSlot]!; const aHomeX = aD.homeX[aSlot]!; const aHomeY = aD.homeY[aSlot]!; const aGoalX = aD.goalX[aSlot]!; const aGoalY = aD.goalY[aSlot]!; const aThinkAt = aD.thinkAt[aSlot]!;
    const tSlot = tfStore.slot(ei); const tfD = tfStore.data; const tx = tfD.x[tSlot]!; const ty = tfD.y[tSlot]!;
    const hSlot = hStore.slot(ei); const hD = hStore.data; const hp = hSlot >= 0 ? hD.hp[hSlot]! : undefined; const maxHp = hSlot >= 0 ? hD.max[hSlot]! : undefined;
    const hurt = hp !== undefined && maxHp !== undefined && hp < maxHp;
    // ADR-538: night flee — a species with a nightFleeHpFrac uses it at night instead of
    // flee.hpFrac (0 = a wolf that never breaks off at night). Flee is still never windowed by
    // `activity`: a bedded deer still runs, and this override is night-only, never by day.
    const fleeHpFrac = phase === "night" && def.nightFleeHpFrac !== undefined ? def.nightFleeHpFrac : def.fleeHpFrac;
    const scared = hurt && hp! <= maxHp! * fleeHpFrac;
    const anSlot = anStore.slot(ei); const anD = anStore.data;
    // ADR-539: pack members are driven by packMemberTick, not the normal animal loop — no
    // wandering, fleeing, drinking, sharing or herd behaviour while on a pack hunt (the bite,
    // the safe-radius / leash exemptions and the door-watching all live there).
    if (world.has(e, PackMember)) { packMemberTick(world, e, def, tx, ty, dt, tileBlocked, unwalk); continue; }
    const aggressive = !!def.attack && def.aggro.mode !== "passive" && !scared;
    // ADR-495: night-activity window — a sluggish animal engages at a shorter range and wanders
    // less (bedding down = the Idle pose it falls back to when it doesn't wander). Flee is never
    // windowed: a bedded deer still runs. Already-engaged/retaliating animals keep their fight
    // (the leash branch below), so only *new* engagements are windowed.
    // ADR-538: the engagement range uses the aggro window, not the activity window — a predator
    // with an aggroActivity above 1.0 at night engages further out at night without wandering
    // more (the wander roll below still uses `activity`). Species without an aggro window use
    // their activity window here, exactly as before.
    const activity = activityMul(def, phase);
    const aggroActivity = aggroActivityMul(def, phase);
    // ADR-377: squared home distance — homeD is only ever compared against ranges, never used as a value.
    const homeDx = tx - aHomeX, homeDy = ty - aHomeY; const homeD2 = homeDx * homeDx + homeDy * homeDy;
    let threat: { e: Entity; x: number; y: number; d2: number } | undefined;
    const tame = owned || world.has(e, Tamed); // ADR-113 / ADR-319: domesticated animals neither flee nor attack
    const tr = Math.max(def.fleeRange, aggressive ? def.aggro.leashRange : 0);
    if (!tame && few) for (let i = 0; i < THREATS.length; i += 3) {
      const p = THREATS[i]! as Entity, px = THREATS[i + 1]!, py = THREATS[i + 2]!; const ddx = px - tx, ddy = py - ty; if (ddx * ddx + ddy * ddy > tr * tr) continue;
      if (lureable && luresMount(world, def.key, p)) continue;
      const d2 = ddx * ddx + ddy * ddy; if (!threat || d2 < threat.d2 || (d2 === threat.d2 && p < threat.e)) threat = { e: p, x: px, y: py, d2 };
    }
    else if (!tame) for (const p of index.queryRadius(tx, ty, tr)) {
      if (!world.has(p, Survival) || world.has(p, Dead) || (lureable && luresMount(world, def.key, p))) continue; const pt = world.get(p, Transform)!; const pdx = pt.x - tx, pdy = pt.y - ty; const d2 = pdx * pdx + pdy * pdy;
      if (!threat || d2 < threat.d2 || (d2 === threat.d2 && p < threat.e)) threat = { e: p, x: pt.x, y: pt.y, d2 };
    }
    let state = aState, gx = aGoalX, gy = aGoalY;
    // Task 15: chase limit — an engaged animal gives up once it is farther than this from home (tighter than
    // the old 2x leashRange rule when the limit is smaller). Territory defenders below are exempt: they use
    // their own claim-range branch, not this one.
    const pressHome = Math.min(def.aggro.leashRange * 2, chaseLimit); const pressHome2 = pressHome * pressHome; const leash2 = def.aggro.leashRange * def.aggro.leashRange;
    // Task 15: retaliation — a hurt wild animal engages its recent attacker even outside aggro.range, as long
    // as the attacker is close (within leashRange) and recent (retaliateSeconds). The attacker overrides the
    // scanned threat (defending yourself takes priority over a bystander). Scared animals never retaliate
    // (aggressive already excludes them). This keeps a calmer moose (range 2) defending itself.
    let retaliating = false;
    if (!tame && aggressive && hurt) {
      const la = lastAttacker(world, e);
      if (la && !isCreativePlayer(world, la.e) && !isUiShielded(world, la.e) && world.tick - la.tick <= gameplayDefs(world).ai.retaliateSeconds * DEFAULT_TICK_HZ) {
        const at = world.get(la.e, Transform);
        if (at && world.has(la.e, Survival) && !world.has(la.e, Dead)) {
          const rdx = at.x - tx, rdy = at.y - ty; const d2 = rdx * rdx + rdy * rdy;
          if (d2 <= leash2) { threat = { e: la.e, x: at.x, y: at.y, d2 }; retaliating = true; }
        }
      }
    }
    // ADR-812: prey flees its PREDATOR attacker — until now animals only ever fled survivors
    // (the threat scan above), so a hunted deer stood still for a wolf. A non-aggressive animal
    // whose recent attacker is a predator kind runs from it; herd deer also take the alarm from
    // a fleeing herd-mate whose attacker is a predator (bunch-and-flee instead of scattering —
    // the flee direction is each animal's own away-vector from the same threat point).
    let predFlee: { x: number; y: number } | undefined;
    if (!tame && !aggressive) {
      const fleeR2 = (def.fleeRange * fog) * (def.fleeRange * fog);
      const recent = gameplayDefs(world).ai.retaliateSeconds * DEFAULT_TICK_HZ;
      const predAt = (ent: Entity): { x: number; y: number } | undefined => {
        if (!world.has(ent, Animal)) return undefined;
        const k = world.getField(ent, Animal, "kind"); const kd = k === undefined ? undefined : defs[k];
        if (!kd?.predator) return undefined;
        const at = world.get(ent, Transform); if (!at) return undefined;
        const ddx = at.x - tx, ddy = at.y - ty; if (ddx * ddx + ddy * ddy > fleeR2) return undefined;
        return { x: at.x, y: at.y };
      };
      const la = lastAttacker(world, e);
      if (la && world.tick - la.tick <= recent) predFlee = predAt(la.e);
      if (!predFlee && HERD_DEER_KEYS.has(def.key) && world.tick >= aThinkAt) {
        for (const o of animals) {
          if (o === e) continue;
          const os = aStore.slot(entityIndex(o)); if (os < 0 || aD.kind[os] !== aKind || aD.state[os] !== AnimalState.Flee) continue;
          const ots = tfStore.slot(entityIndex(o)); if (ots < 0) continue;
          const odx = tfD.x[ots]! - tx, ody = tfD.y[ots]! - ty; if (odx * odx + ody * ody > 64) continue;
          const ola = lastAttacker(world, o); if (!ola || world.tick - ola.tick > recent) continue;
          const p = predAt(ola.e); if (p) { predFlee = p; break; }
        }
      }
    }
    const engaged = state === AnimalState.Attack;
    // Task 33: aggressive animals do not engage survivors standing inside a spawn safe radius. Retaliation
    // (the attacker overrides the scanned threat above) still applies, so the zone is not a free shooting
    // gallery; fleeing from a safe-zone survivor still works (only the attack decision is gated).
    // ADR-354: a tameable species never initiates — the mode conditions below (hostile / territorial /
    // defensive-when-hurt) only apply to non-tameables. An engaged or retaliating tameable still presses
    // its actual attacker (the branch above), so self-defence is unchanged.
    const safeTarget = threat !== undefined && !retaliating && inSpawnSafeRadius(world, threat.x, threat.y);
    const indoorCooled = threat !== undefined && !retaliating && isIndoorDisengaged(world, e, threat.e);
    const wants = aggressive && threat && !safeTarget && !indoorCooled && !isCreativePlayer(world, threat.e) && !isUiShielded(world, threat.e) && ((engaged || retaliating) ? threat.d2 <= leash2 && homeD2 <= pressHome2
      : !isTameableAnimalKey(def.key) && threat.d2 <= (def.aggro.range * fog * aggroActivity * detectionMul(world, threat.e)) * (def.aggro.range * fog * aggroActivity * detectionMul(world, threat.e)) /* Pair 2: Ghillie */ && (def.aggro.mode === "hostile" || (def.aggro.mode === "territorial" && homeD2 <= leash2) || (def.aggro.mode === "defensive" && hurt)));
    // Task 14: tame animals defend their owner's claim. Passive farm animals have no species attack, so they
    // get a generic bite; goat/cow reuse their own attack. Movement still goes through creatureStep, so a
    // fenced-in defender strains at the fence instead of teleporting through it.
    let territory: { e: Entity; x: number; y: number; d2: number } | undefined;
    if (tame) {
      const tribe = tamedOwnerTribe(world, e);
      if (tribe) {
        if (zombies === undefined) zombies = [...world.query([Zombie, Transform], [Dead])];
        const z = nearestClaimHostile(world, tx, ty, TERRITORY_DEFEND_RANGE, tribe, zombies);
        if (z !== undefined) { const zt = world.get(z, Transform)!; const zdx = zt.x - tx, zdy = zt.y - ty; territory = { e: z, x: zt.x, y: zt.y, d2: zdx * zdx + zdy * zdy }; }
      }
    }
    if (territory) {
      state = AnimalState.Attack; gx = territory.x; gy = territory.y;
      const range = def.attack?.range ?? TERRITORY_BITE.range, damage = def.attack?.damage ?? TERRITORY_BITE.damage, cd = def.attack?.cooldownSeconds ?? TERRITORY_BITE.cooldownSeconds;
      if (territory.d2 <= (range + 0.4) * (range + 0.4)) {
        gx = tx; gy = ty;
        if (world.tick >= aThinkAt) {
          applyDamage(world, territory.e, damage, e, DamageCause.Combat, 0, false, def.attack ? def.attackType : DamageType.Piercing); animAt(world, e, Anim.Attack);
          world.setField(e, Animal, "thinkAt", world.tick + Math.max(1, Math.round(cd / dt)));
        }
      }
    } else if (wants && threat && def.attack) {
      const tPos = world.get(threat.e, Transform);
      const targetIndoors = !!tPos && shelterAt(world, tPos.x, tPos.y, tPos.z ?? 0).enclosed;
      const indoorCfg = packIndoorGiveUpTuning();
      const giveUpTicks = Math.max(1, Math.round(indoorCfg.giveUpSeconds / dt));
      if (stepIndoorHuntTimer(world, e, threat.e, targetIndoors, giveUpTicks)) {
        const cdTicks = Math.max(1, Math.round(indoorCfg.disengageCooldownSeconds / dt));
        const away = triggerIndoorGiveUp(world, e, threat.e, tx, ty, threat.x, threat.y, aHomeX, aHomeY, indoorCfg, cdTicks);
        if (def.pack) disengageIndoorPackMates(world, e, aKind, threat.e, threat.x, threat.y, animals, indoorCfg, cdTicks);
        state = AnimalState.Wander; gx = away.x; gy = away.y;
      } else {
        state = AnimalState.Attack; gx = threat.x; gy = threat.y;
        if (bearStructureAttack(world, e, def, tx, ty, threat.x, threat.y, tPos?.z ?? 0, dt, tileBlocked, aThinkAt)) {
          gx = tx; gy = ty; // clawing a twig / wood piece: hold at the wall
        } else if (threat.d2 <= (def.attack.range + 0.4) * (def.attack.range + 0.4) && !biteBlocked(world, tx, ty, threat.x, threat.y, tPos?.z ?? 0, tileBlocked)) {
          gx = tx; gy = ty;
          if (world.tick >= aThinkAt) {
            applyDamage(world, threat.e, def.attack.damage, e, DamageCause.Combat, 0, false, def.attackType); animAt(world, e, Anim.Attack);
            world.setField(e, Animal, "thinkAt", world.tick + Math.max(1, Math.round(def.attack.cooldownSeconds / dt)));
          }
        }
      }
    } else if (threat && threat.d2 <= (def.fleeRange * fog) * (def.fleeRange * fog) && (!aggressive || scared || def.aggro.mode === "passive" || !def.attack)) {
      state = AnimalState.Flee; const ang = Math.atan2(ty - threat.y, tx - threat.x); gx = tx + Math.cos(ang) * 4; gy = ty + Math.sin(ang) * 4;
    } else if (predFlee) { // ADR-812: run from the predator (direction away from it, like the survivor flee)
      state = AnimalState.Flee; const ang = Math.atan2(ty - predFlee.y, tx - predFlee.x); gx = tx + Math.cos(ang) * 4; gy = ty + Math.sin(ang) * 4;
    } else if (scared && state === AnimalState.Flee) { /* keep running to the last goal */ }
    else if (world.tick >= aThinkAt || state === AnimalState.Flee || state === AnimalState.Attack || state === AnimalState.Feed) {
      const rng = world.rngFor("animal.think", e);
      // ADR-463: carrion crows circle the kill on the ground (no flight logic) — successive points on
      // a circle around the kill's loot bag (or the death spot when there is no bag). Expiry is checked
      // here, on the crow's own think ticks, never by a global scan: the cap (untilTick), or the
      // adopted bag being gone (looted / despawned). A crow that never adopted a bag circles the spot
      // until the cap. Carrion crows do not drink or linger (this branch runs first).
      if (world.has(e, Carrion)) {
        const cfg = carrionTuning();
        const c = world.get(e, Carrion)!;
        if (world.tick >= c.untilTick) { world.destroy(e); continue; }
        let bag = c.bag;
        if (bag !== 0 && !world.isAlive(bag)) { world.destroy(e); continue; }
        if (bag === 0) {
          for (const q of index.queryRadius(aHomeX, aHomeY, 4)) if (world.has(q, LootBag)) { bag = q; break; }
          if (bag !== 0) world.setField(e, Carrion, "bag", bag);
        }
        const anchor = bag !== 0 ? world.get(bag, Transform)! : { x: aHomeX, y: aHomeY };
        const nextAngle = (c.angle + 43) % 256; // ~60° per think: a full circle every ~6 thinks
        const ang = (nextAngle / 256) * Math.PI * 2;
        world.setField(e, Carrion, "angle", nextAngle);
        state = AnimalState.Wander; gx = anchor.x + Math.cos(ang) * cfg.circleRadius; gy = anchor.y + Math.sin(ang) * cfg.circleRadius;
        world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(2, 6) * DEFAULT_TICK_HZ));
      } else {
      // ADR-537: predator senses — hearing + smell, zombie-style. A hostile-mode animal (the wolf;
      // the zombies-off bear, whose ADR-536 override makes it hostile) with no target investigates a
      // heard survivor or the strongest nearby smell on its think tick, instead of wandering.
      // Hearing reuses NoiseLevel (ai.json perception.hearingMul — today 1.4 wolf, 1.2 bear) over the
      // already-built THREATS list, so a walking player is heard at ~17 tiles and a sprinter at ~25;
      // a heard-but-unseen target is Investigated (walk to the noise), never instantly chased — the
      // bite still goes through the animal's own `wants` check once the prey is in aggro range.
      // Smell reuses strongestSmell() (max 8 emitters, threshold 0.25): carcasses, rot, kill loot
      // bags, lit fires — and, from this slice, dropped uncooked meat. A heard/smelt goal never
      // bypasses the safe radius (a survivor inside it is never a heard target, a smell inside it
      // is never a goal), the tameable-initiation guard (ADR-354), or the leash/chase limit (the
      // goal must sit within pressHome of home, the same bound an engaged animal keeps). Between
      // thinks an investigating animal keeps its goal without re-scanning (the think branch only
      // runs at thinkAt for Investigate, unlike Attack); the next think re-samples, and a stale
      // goal falls through to the drink/wander re-roll below. Per-think cost: one scan of the
      // small survivor list + one bounded smell query, only for hostile-mode animals with no
      // target — no new per-tick scan.
      const onIndoorCooldown = hasActiveIndoorCooldown(world, e);
      let sensed = false;
      if (!tame && !wants && !scared && !onIndoorCooldown && def.aggro.mode === "hostile" && !isTameableAnimalKey(def.key) && state !== AnimalState.Flee && world.tick >= aThinkAt) {
        // Hearing: the nearest heard survivor outside the safe radius (THREATS; the spatial-index
        // fallback covers the capped-list case — radius 40 bounds the loudest noise, an explosion
        // at 27 x the wolf's 1.4 hearingMul = 37.8).
        let heard: { x: number; y: number; d2: number } | undefined;
        const hear = (px: number, py: number, noise: number): void => {
          if (inSpawnSafeRadius(world, px, py)) return;
          const ddx = px - tx, ddy = py - ty; const d2 = ddx * ddx + ddy * ddy;
          const hearD2 = (noise * def.hearingMul) * (noise * def.hearingMul);
          if (d2 > hearD2) return;
          if (!heard || d2 < heard.d2) heard = { x: px, y: py, d2 };
        };
        if (few) { for (let i = 0; i < THREATS.length; i += 3) { const p = THREATS[i]! as Entity; const noise = world.getField(p, NoiseLevel, "value") ?? 0; if (noise > 0) hear(THREATS[i + 1]!, THREATS[i + 2]!, noise); } }
        else for (const p of index.queryRadius(tx, ty, 40)) {
          if (!world.has(p, Survival) || world.has(p, Dead)) continue;
          const noise = world.getField(p, NoiseLevel, "value") ?? 0; if (noise <= 0) continue;
          const pt = world.get(p, Transform)!; hear(pt.x, pt.y, noise);
        }
        // The goal must sit within pressHome of home (the chase-limit bound) and outside the safe radius.
        const senseGoal = (x: number, y: number): boolean => {
          if (inSpawnSafeRadius(world, x, y)) return false;
          const hdx = x - aHomeX, hdy = y - aHomeY;
          return hdx * hdx + hdy * hdy <= pressHome2;
        };
        let gx2: number | undefined, gy2: number | undefined;
        if (heard && senseGoal(heard.x, heard.y)) { gx2 = heard.x; gy2 = heard.y; }
        else {
          const smell = strongestSmell(world, tx, ty);
          if (smell && senseGoal(smell.x, smell.y)) { gx2 = smell.x; gy2 = smell.y; }
        }
        if (gx2 !== undefined) {
          state = AnimalState.Investigate; gx = gx2; gy = gy2!;
          world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(2, 6) * DEFAULT_TICK_HZ));
          sensed = true;
        }
      }
      // ADR-812: predation — hunger-driven hunting, carcass feeding, and the fed predator's
      // close-range defensive reaction (the user's proximity ruling). All of it rides this think
      // slot: NEW targets are chosen only on real think ticks; an active hunt/feed record re-pins
      // its goal every pass (the pack-share keep-alive pattern), so between thinks the predator
      // simply keeps walking at its quarry. A hibernating animal in winter abandons any hunt to
      // den (the denning block below owns its idle decisions). Scared predators never hunt.
      let hunted = false;
      if (!tame && !scared && def.predator) {
        const pd = def.predator;
        const denningNow = def.hibernates && seasonNow === SeasonId.Winter;
        const rec = huntRecordOf(world, e);
        if (denningNow) { if (rec) clearHuntRecord(world, e); }
        else if (rec?.mode === "feed") {
          const bagGone = rec.bag !== 0 && !world.isAlive(rec.bag);
          if (world.tick >= rec.feedUntilTick || bagGone) {
            const total = rec.feedUntilTick - rec.feedStartTick;
            const earned = total > 0 ? Math.min(1, Math.max(0, (Math.min(world.tick, rec.feedUntilTick) - rec.feedStartTick) / total)) : 1;
            finishFeeding(world, e, def, rec, earned);
            clearHuntRecord(world, e);
            state = AnimalState.Idle; gx = tx; gy = ty; hunted = true;
          } else { state = AnimalState.Feed; gx = rec.feedX; gy = rec.feedY; hunted = true; }
        } else if (rec) {
          const tgt = rec.target;
          const alive = world.isAlive(tgt);
          const tPos = alive ? world.get(tgt, Transform) : undefined;
          const dead = !alive || world.has(tgt, Dead) || (world.getField(tgt, Health, "hp") ?? 1) <= 0;
          if (dead) {
            if (rec.mode === "prox") clearHuntRecord(world, e); // the person is gone — the reaction is over
            else if (rec.targetAnimal) {
              // Prey killed (or its corpse already swept): feed on the carcass where it fell. The
              // carcass IS the loot bag the dead sweep just dropped — no new entity is invented.
              const fx = tPos?.x ?? rec.lastX, fy = tPos?.y ?? rec.lastY;
              let bag: Entity = 0; for (const q of index.queryRadius(fx, fy, 4)) if (world.has(q, LootBag)) { bag = q; break; }
              const feedTicks = Math.max(1, Math.round(rec.preyMaxHp * predationTuning().feedSecondsPerHp * DEFAULT_TICK_HZ));
              setHuntRecord(world, e, { mode: "feed", target: tgt, anchorX: rec.anchorX, anchorY: rec.anchorY, bag, feedX: fx, feedY: fy, feedStartTick: world.tick, feedUntilTick: world.tick + feedTicks, fracBefore: hungerFrac(world, e, def), preyMaxHp: rec.preyMaxHp, targetAnimal: true, lastX: fx, lastY: fy });
              state = AnimalState.Feed; gx = fx; gy = fy; hunted = true;
            } else {
              // A person was killed: the predator ate — satiation directly (people leave no animal
              // carcass to linger over; their own death handling owns what they drop).
              world.setField(e, Animal, "fedTick", world.tick);
              clearHuntRecord(world, e);
              state = AnimalState.Idle; gx = tx; gy = ty; hunted = true;
            }
          } else if (tPos) {
            rec.lastX = tPos.x; rec.lastY = tPos.y;
            const ddx = tPos.x - tx, ddy = tPos.y - ty; const d2 = ddx * ddx + ddy * ddy;
            let drop = false;
            if (rec.mode === "prox") { const adx = tPos.x - rec.anchorX, ady = tPos.y - rec.anchorY; if (adx * adx + ady * ady > pd.proxLeash * pd.proxLeash) drop = true; }
            else if (d2 > (pd.huntRadius * 1.75) * (pd.huntRadius * 1.75) || homeD2 > pressHome2) drop = true;
            const indoorCfg = packIndoorGiveUpTuning();
            const giveUpTicks = Math.max(1, Math.round(indoorCfg.giveUpSeconds / dt));
            const predIndoors = !rec.targetAnimal && shelterAt(world, tPos.x, tPos.y, tPos.z ?? 0).enclosed;
            if (!drop && !rec.targetAnimal && isIndoorDisengaged(world, e, tgt)) drop = true;
            if (drop) { clearHuntRecord(world, e); indoorHuntStore(world).hunting.delete(e); }
            else if (!rec.targetAnimal && stepIndoorHuntTimer(world, e, tgt, predIndoors, giveUpTicks)) {
              const cdTicks = Math.max(1, Math.round(indoorCfg.disengageCooldownSeconds / dt));
              const away = triggerIndoorGiveUp(world, e, tgt, tx, ty, tPos.x, tPos.y, aHomeX, aHomeY, indoorCfg, cdTicks);
              if (def.pack) disengageIndoorPackMates(world, e, aKind, tgt, tPos.x, tPos.y, animals, indoorCfg, cdTicks);
              state = AnimalState.Wander; gx = away.x; gy = away.y; hunted = true;
            } else {
              state = AnimalState.Attack; gx = tPos.x; gy = tPos.y; hunted = true;
              if (!rec.targetAnimal && bearStructureAttack(world, e, def, tx, ty, tPos.x, tPos.y, tPos.z ?? 0, dt, tileBlocked, aThinkAt)) {
                gx = tx; gy = ty;
              } else if (def.attack && d2 <= (def.attack.range + 0.4) * (def.attack.range + 0.4) && world.tick >= aThinkAt && (rec.targetAnimal || !biteBlocked(world, tx, ty, tPos.x, tPos.y, tPos.z ?? 0, tileBlocked))) {
                applyDamage(world, tgt, def.attack.damage, e, DamageCause.Combat, 0, false, def.attackType); animAt(world, e, Anim.Attack);
                world.setField(e, Animal, "thinkAt", world.tick + Math.max(1, Math.round(def.attack.cooldownSeconds / dt)));
              }
            }
          }
        } else if (world.tick >= aThinkAt && !onIndoorCooldown) {
          const pt = predationTuning();
          const frac = hungerFrac(world, e, def);
          let chosen: { target: Entity; x: number; y: number; maxHp: number; animal: boolean; mode: "prey" | "food" } | undefined;
          if (frac >= 1) {
            // STARVING — the unified pool (user ruling, 2026-12-18): prey animals, AI humans and
            // players are all simply food; the CLOSEST one wins, no preference either way.
            const prey = predatorPreyTarget(world, e, def, tx, ty, animals);
            const surv = nearestFoodSurvivor(world, tx, ty, pd.huntRadius, few, index);
            if (prey && surv) chosen = prey.d2 <= surv.d2 ? { target: prey.target, x: prey.x, y: prey.y, maxHp: prey.maxHp, animal: true, mode: "food" } : { target: surv.target, x: surv.x, y: surv.y, maxHp: 0, animal: false, mode: "food" };
            else if (prey) chosen = { target: prey.target, x: prey.x, y: prey.y, maxHp: prey.maxHp, animal: true, mode: "food" };
            else if (surv) chosen = { target: surv.target, x: surv.x, y: surv.y, maxHp: 0, animal: false, mode: "food" };
          } else if (frac >= pt.hungryAt) {
            // Merely hungry: prey first (weak first, inside predatorPreyTarget); people are taken
            // only by the ordinary hostile rules above, never by hunger.
            const prey = predatorPreyTarget(world, e, def, tx, ty, animals);
            if (prey) chosen = { target: prey.target, x: prey.x, y: prey.y, maxHp: prey.maxHp, animal: true, mode: "prey" };
          } else {
            // FED — no hunting at range. But a person who comes too close may still get snapped
            // at: a chance roll per think while they stay inside the close radius; the leash in
            // the record handling above ends it when they back away.
            const surv = nearestFoodSurvivor(world, tx, ty, pd.proxRadius, few, index);
            if (surv && world.rngFor("pred.prox", e).next() < pd.proxChance) {
              setHuntRecord(world, e, { mode: "prox", target: surv.target, anchorX: tx, anchorY: ty, bag: 0, feedX: 0, feedY: 0, feedStartTick: 0, feedUntilTick: 0, fracBefore: 0, preyMaxHp: 0, targetAnimal: false, lastX: surv.x, lastY: surv.y });
              state = AnimalState.Attack; gx = surv.x; gy = surv.y; hunted = true;
              world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(2, 4) * DEFAULT_TICK_HZ));
            }
          }
          if (chosen) {
            setHuntRecord(world, e, { mode: chosen.mode, target: chosen.target, anchorX: tx, anchorY: ty, bag: 0, feedX: 0, feedY: 0, feedStartTick: 0, feedUntilTick: 0, fracBefore: 0, preyMaxHp: chosen.maxHp, targetAnimal: chosen.animal, lastX: chosen.x, lastY: chosen.y });
            state = AnimalState.Attack; gx = chosen.x; gy = chosen.y; hunted = true;
            world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(2, 4) * DEFAULT_TICK_HZ));
          }
        }
      }
      // ADR-494: pack share — a target-less pack wolf joins a packmate's hunt. The scan runs only
      // on a real think tick (over `animals`, the already-built live list). The share sets state
      // Attack + the packmate's goal, so the wolf closes at attack speed and bites through its own
      // `wants` check once in range — the share is a walk-to, not a guaranteed joint attack. The
      // think branch runs every tick for Attack wolves (guard disjunct above), so between thinks a
      // sharing wolf keeps its Attack state and goal WITHOUT re-scanning; the next think
      // re-validates the share, and a wolf whose pack has stopped hunting falls through to the
      // drink/wander re-roll below and gives up. A wolf with its own target never reaches this
      // branch (the attack branch above takes it), so only target-less wolves share.
      let shared = false;
      if (def.pack && !tame && !wants && !sensed && !hunted && !onIndoorCooldown && state !== AnimalState.Flee) {
        if (world.tick >= aThinkAt) {
          const mate = packShareTarget(world, e, aKind, tx, ty, def.aggro.leashRange, animals);
          if (mate) {
            state = AnimalState.Attack; gx = mate.x; gy = mate.y;
            world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(2, 6) * DEFAULT_TICK_HZ));
            shared = true;
          }
        } else if (state === AnimalState.Attack) {
          shared = true; // keep-alive between thinks (no re-scan)
        }
      }
      // ADR-462: wild animals drink and linger in shade — cosmetic only (no thirst stat, no survival
      // benefit), on the think tick only, only near a survivor (THREATS, already built this pass; the
      // spatial-index fallback covers the capped-list case). A separate rng stream ("animal.drink") so
      // the existing wander rolls are untouched. Tame / ridden / led animals were skipped above.
      // Drink: roll per think; water beside the animal -> Drink in place for a few seconds, else walk
      // to the nearest shore within the nav radius and drink on arrival (arrival triggers the drink,
      // below — the roll only gates the trip). Shade: in rain or a heat wave, an animal already under
      // cover lingers there — point query only, no directed shade search (none exists to reuse).
      // ADR-784: bait — a wild animal of a bait-listed kind walks to the nearest pile on its
      // think tick and eats it on arrival (the pile is destroyed through the piece path).
      // Runs before the drink roll, only when nothing else owns this think (no threat
      // response, pack share or sensed target), and tame animals never take bait.
      // ADR-785: hibernation — in winter a hibernating species (bear, turtle) heads home to
      // its den and beds down. Threat, flee and retaliation decisions are made above this
      // branch, so a disturbed animal still defends itself; only its idle decisions are
      // replaced, and it takes no bait and does not drink while denning.
      let denning = false;
      if (!tame && def.hibernates && seasonAt(world).index === SeasonId.Winter) {
        denning = true;
        if (homeD2 > 9) { state = AnimalState.Wander; gx = aHomeX; gy = aHomeY; }
        else { state = AnimalState.Idle; gx = tx; gy = ty; }
        world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(4, 8) * DEFAULT_TICK_HZ));
      }
      let baited = false;
      if (!tame && !shared && !sensed && !denning && !hunted) {
        const bait = nearestBait(world, def.key, tx, ty);
        if (bait) {
          baited = true;
          if (bait.d2 <= 1.7 * 1.7) {
            destroyPiece(world, bait.e, DestroyCause.Damage);
            state = AnimalState.Idle; gx = tx; gy = ty;
            world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(3, 6) * DEFAULT_TICK_HZ));
          } else {
            state = AnimalState.Wander; gx = bait.x; gy = bait.y;
            world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(2, 4) * DEFAULT_TICK_HZ));
          }
        }
      }
      // ADR-800 (item 9): a migrant on its crossing keeps walking its shared heading. The
      // drive claims only the idle decision — threat, flee, fight, pack share, senses, bait
      // and denning were all decided above it, exactly like the weather goals below. Arrival
      // (or the window closing near survivors) settles the animal as a normal wild animal
      // with its home here; the window closing far from every survivor despawns it — it
      // walked off the resident area for good. Checked on the animal's own think tick only.
      let migrated = false;
      if (!tame && !shared && !sensed && !baited && !denning && !hunted) {
        const drv = migrantDriveOf(world, e);
        if (drv) {
          const ddx = drv.gx - tx, ddy = drv.gy - ty;
          if (world.tick < drv.untilTick && ddx * ddx + ddy * ddy > 16) {
            state = AnimalState.Wander; gx = drv.gx; gy = drv.gy; migrated = true;
            world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(2, 4) * DEFAULT_TICK_HZ));
          } else {
            clearMigrantDrive(world, e);
            if (world.tick >= drv.untilTick) {
              let nearSurvivor = false;
              if (few) { for (let i = 0; i < THREATS.length; i += 3) { const dx = THREATS[i + 1]! - tx, dy = THREATS[i + 2]! - ty; if (dx * dx + dy * dy <= 3600) { nearSurvivor = true; break; } } }
              else for (const p of index.queryRadius(tx, ty, 60)) if (world.has(p, Survival) && !world.has(p, Dead)) { nearSurvivor = true; break; }
              if (!nearSurvivor) { world.destroy(e); continue; }
            }
            world.set(e, Animal, { homeX: tx, homeY: ty }); // settled emigrant: this is home now
          }
        }
      }
      let decided = false;
      if (!tame && !shared && !sensed && !baited && !denning && !migrated && !hunted) {
        const near2 = drinkCfg.nearPlayerTiles * drinkCfg.nearPlayerTiles;
        let nearPlayer = false;
        if (few) { for (let i = 0; i < THREATS.length; i += 3) { const dx = THREATS[i + 1]! - tx, dy = THREATS[i + 2]! - ty; if (dx * dx + dy * dy <= near2) { nearPlayer = true; break; } } }
        else for (const p of index.queryRadius(tx, ty, drinkCfg.nearPlayerTiles)) if (world.has(p, Survival) && !world.has(p, Dead)) { nearPlayer = true; break; }
        if (nearPlayer) {
          const drinkRng = world.rngFor("animal.drink", e);
          // ADR-800 (item 7): weather goals — deterministic at the think tick (no chance
          // roll), below flee / fight / bait / denning (all decided above) and above the
          // cosmetic ADR-462 drink roll below. Drought (the ADR-701 pattern) or a hot kind
          // (Heat / HeatLightning) sends the animal to water to drink at the shore; a storm
          // sends it to tree-canopy cover to wait the storm out (the directed search
          // findCoverTile; an animal already under canopy or a roof stays put). Lookups run
          // only here, on the think tick, over the same bounded radii as the drink search.
          const wkind = weatherAt(world, tx, ty).kind; // ADR-868: the animal's own sky
          if (wkind === WeatherKind.Storm) {
            if (populationTile(world, Math.floor(tx), Math.floor(ty)) === FOREST_TILE || shadeLingerAt(world, tx, ty)) {
              state = AnimalState.Idle; gx = tx; gy = ty; // under cover: wait it out
              world.setField(e, Animal, "thinkAt", world.tick + Math.round(drinkRng.range(3, 6) * DEFAULT_TICK_HZ));
              decided = true;
            } else {
              const cover = findCoverTile(world, tx, ty, 14);
              if (cover) {
                state = AnimalState.Wander; gx = cover.x; gy = cover.y;
                world.setField(e, Animal, "thinkAt", world.tick + Math.round(drinkRng.range(2, 4) * DEFAULT_TICK_HZ));
                decided = true;
              }
            }
          }
          if (!decided && (wkind === WeatherKind.Heat || wkind === WeatherKind.HeatLightning || weatherPatternState(world).pattern === 1)) {
            if (nearWater(world, tx, ty)) {
              state = AnimalState.Drink; gx = tx; gy = ty;
              world.setField(e, Animal, "thinkAt", world.tick + Math.round(drinkRng.range(drinkCfg.drinkSeconds[0], drinkCfg.drinkSeconds[1]) * DEFAULT_TICK_HZ));
              decided = true;
            } else {
              const shore = findDrinkShore(world, tx, ty, drinkCfg.radius);
              if (shore) {
                state = AnimalState.Wander; gx = shore.x; gy = shore.y; // walk to the shore; drink on arrival (the arrival branch below)
                world.setField(e, Animal, "thinkAt", world.tick + Math.round(drinkRng.range(2, 6) * DEFAULT_TICK_HZ));
                decided = true;
              }
            }
          }
          if (!decided && shadeLingerAt(world, tx, ty)) {
            state = AnimalState.Idle; gx = tx; gy = ty; // linger in the shade
            world.setField(e, Animal, "thinkAt", world.tick + Math.round(drinkRng.range(2, 4) * DEFAULT_TICK_HZ));
            decided = true;
          } else if (!decided && drinkRng.next() < drinkCfg.chance) {
            if (nearWater(world, tx, ty)) {
              state = AnimalState.Drink; gx = tx; gy = ty;
              world.setField(e, Animal, "thinkAt", world.tick + Math.round(drinkRng.range(drinkCfg.drinkSeconds[0], drinkCfg.drinkSeconds[1]) * DEFAULT_TICK_HZ));
              decided = true;
            } else {
              const shore = findDrinkShore(world, tx, ty, drinkCfg.radius);
              if (shore) {
                state = AnimalState.Wander; gx = shore.x; gy = shore.y; // walk to the shore; drink on arrival
                world.setField(e, Animal, "thinkAt", world.tick + Math.round(drinkRng.range(2, 6) * DEFAULT_TICK_HZ));
                decided = true;
              }
            }
          }
        }
      }
      if (!wants && !hunted) world.getResource(IndoorHuntRes)?.hunting.delete(e);
      if (!shared && !decided && !sensed && !baited && !denning && !migrated && !hunted) {
        // ADR-475: a wild deer standing on bare ground checks whether the patch is grazed out (the
        // completion check below cannot fire when no graze can start — e.g. a tame herd stripped it).
        if (!tame && HERD_DEER_KEYS.has(def.key)) {
          const gk = `${Math.floor(tx)},${Math.floor(ty)}`;
          const gr = grazed.get(gk);
          if (gr !== undefined && gr > world.tick) maybeMoveHerdOn(world, e, herdTuning());
        }
        // ADR-475: a grazing deer stays put until the graze finishes (threats still override above).
        if (!tame && HERD_DEER_KEYS.has(def.key) && world.has(e, Grazing)) state = AnimalState.Idle;
        // ADR-495: wander chance is windowed — a sluggish animal beds down (Idle) instead of
        // wandering. The roll is Idle-first, so the wander share is 0.5 * activity: 0.5 today,
        // 0.2 when sluggish (activity 0.4), i.e. the Idle branch below takes 1 - 0.5 * activity.
        // ADR-800 (item 7): morning graze bias — at dawn a herd deer mostly beds down instead
        // of wandering, and herdGrazeTick turns that Idle on grass into a graze. Only herd
        // deer have a graze behaviour; other kinds keep the plain ADR-495 roll.
        else if (rng.next() < 1 - 0.5 * activity * (phase === "dawn" && HERD_DEER_KEYS.has(def.key) ? 0.25 : 1)) state = AnimalState.Idle;
        else { state = AnimalState.Wander; const ang = rng.range(-Math.PI, Math.PI), r = rng.range(1, tame ? Math.min(2.5, def.wanderRadius) : def.wanderRadius); gx = aHomeX + Math.cos(ang) * r; gy = aHomeY + Math.sin(ang) * r; }
        world.setField(e, Animal, "thinkAt", world.tick + Math.round(rng.range(2, 6) * DEFAULT_TICK_HZ));
      }
      } // end else (not a carrion crow)
    }
    let moving = false;
    if (state !== AnimalState.Idle && state !== AnimalState.Drink && state !== AnimalState.Feed) { // ADR-462: drinking animals stand still; ADR-812: feeding animals stand at the carcass
      const dx = gx - tx, dy = gy - ty, d = Math.hypot(dx, dy); const sp = (state === AnimalState.Wander || state === AnimalState.Investigate ? def.speed : def.fleeSpeed) * swimSpeedMulAt(world, tx, ty) * dt; // ADR-537: Investigate walks, like Wander — a cautious approach, not a charge
      if (d < 0.1) {
        // ADR-462: arrived at the shore on a wander — drink (one drink per trip; the next think resumes
        // normal behaviour). Near-player gate, same as the think branch (THREATS / spatial fallback).
        const near2 = drinkCfg.nearPlayerTiles * drinkCfg.nearPlayerTiles;
        let nearPlayer = false;
        if (few) { for (let i = 0; i < THREATS.length; i += 3) { const pdx = THREATS[i + 1]! - tx, pdy = THREATS[i + 2]! - ty; if (pdx * pdx + pdy * pdy <= near2) { nearPlayer = true; break; } } }
        else for (const p of index.queryRadius(tx, ty, drinkCfg.nearPlayerTiles)) if (world.has(p, Survival) && !world.has(p, Dead)) { nearPlayer = true; break; }
        if (state === AnimalState.Wander && !world.has(e, Carrion) && nearPlayer && nearWater(world, tx, ty)) { // ADR-463: circling crows never stop to drink
          state = AnimalState.Drink;
          const drinkRng = world.rngFor("animal.drink", e);
          world.setField(e, Animal, "thinkAt", world.tick + Math.round(drinkRng.range(drinkCfg.drinkSeconds[0], drinkCfg.drinkSeconds[1]) * DEFAULT_TICK_HZ));
        } else if (state !== AnimalState.Attack) state = AnimalState.Idle;
      }
      else {
        const nav = creatureStep(world, e, gx, gy, sp, 0, tileBlocked, dt); // ADR-215: collide with / path around structures
        if (nav !== undefined) { moving = nav; if (!nav && state !== AnimalState.Attack) state = AnimalState.Idle; }
        else {
          dampSteerStep(world.getField(e, Transform, "facing") ?? 0, dx, dy, d, sp, dt, _popSteer);
          const mv = Math.min(sp, d); let nx = tx + _popSteer.dx * mv, ny = ty + _popSteer.dy * mv;
          if (unwalk.has(populationTile(world, Math.floor(nx), Math.floor(ny)))) { nx = tx + (dx / d) * mv; ny = ty + (dy / d) * mv; }
          if (!unwalk.has(populationTile(world, Math.floor(nx), Math.floor(ny)))) { world.set(e, Transform, { x: nx, y: ny, facing: _popSteer.facing }); moving = true; }
          else state = AnimalState.Idle;
        }
      }
    }
    // Task 29: store-direct anim write — same rules as animAt/setAnim (never override Hurt, only
    // write on change, add the component if missing), without the per-call getField/store lookups.
    const curAnim = anSlot >= 0 ? anD.anim[anSlot]! : undefined;
    if (curAnim !== Anim.Attack || !moving) {
      const want = moving ? (state === AnimalState.Wander || state === AnimalState.Investigate ? Anim.Walk : Anim.Run) : state === AnimalState.Attack ? (curAnim as Anim) : state === AnimalState.Drink ? Anim.Drink : state === AnimalState.Feed ? Anim.Feed : Anim.Idle;
      if (anSlot >= 0) { if (curAnim !== Anim.Hurt && curAnim !== want) { anD.anim[anSlot] = want; anD.startTick[anSlot] = world.tick; anStore.markChanged(ei); } }
      else animAt(world, e, want);
    }
    if (state !== aState) world.setField(e, Animal, "state", state);
    if (gx !== aGoalX || gy !== aGoalY) { world.setField(e, Animal, "goalX", gx); world.setField(e, Animal, "goalY", gy); }
    // ADR-475: wild-deer grazing + the bare-patch move-on (after the state/goal write-backs).
    herdGrazeTick(world, e, def, tame, grazed);
  }
}

/**
 * ADR-800 (item 9): migration day. Once or twice a season, rolled deterministically on the
 * day boundary (never a per-tick check — the director runs at 1 Hz and only reads the
 * clock), a herd or flock crosses the resident area: it enters at the load-area edge on a
 * shared heading (per-animal jitter only — no flocking sim, no neighbour scans), passes
 * near a viewpoint without ever spawning on it or inside buildings / claims / water, and
 * leaves. Each migrant is an ordinary animal carrying a runtime-only drive (WeakMap,
 * never saved, never an entity): the animal AI pass walks it at its normal think cadence.
 * On unload a migrant persists by the normal animal rules; after a reload its drive is
 * simply gone and it lives where it was. No UI banner — the crossing is diegetic.
 */
export const MIGRATION = { groupMin: 8, groupMax: 14, edgeTiles: 44 } as const;
/** Land herds from the ADR-785 herd cohort (minus the moose, a mount species) and the one
 *  wild flock bird in the spawn tables (the goose). */
const MIGRANT_HERDS: readonly string[] = ["animal_deer", "animal_red_deer", "animal_elk", "animal_stag"];
const MIGRANT_FLOCKS: readonly string[] = ["animal_goose"];
export interface MigrantDrive { gx: number; gy: number; untilTick: number }
const migrantDrives = new WeakMap<World, Map<Entity, MigrantDrive>>();
export function migrantDriveOf(world: World, e: Entity): MigrantDrive | undefined { return migrantDrives.get(world)?.get(e); }
export function setMigrantDrive(world: World, e: Entity, d: MigrantDrive): void { let m = migrantDrives.get(world); if (!m) migrantDrives.set(world, (m = new Map())); m.set(e, d); }
export function clearMigrantDrive(world: World, e: Entity): void { migrantDrives.get(world)?.delete(e); }
const migrationHash = (seed: number, season: number, salt: number): number => { let h = (seed ^ Math.imul(season + 1, 0x9e3779b9) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0; return (h ^ (h >>> 12)) >>> 0; };
/** Absolute season number for the current clock (stable all season, distinct per season). */
export function migrationSeasonNumber(world: World): number {
  const si = seasonAt(world); if (si.lengthDays <= 0) return 0;
  return Math.floor((timeOfDay(world).day - Math.floor(si.into)) / si.lengthDays);
}
/** The migration days of a season (day-in-season indices, ascending): always 1–2 of them.
 *  Pure in (seed, seasonNumber, lengthDays) — the same seed migrates on the same days. */
export function migrationDaysForSeason(seed: number, seasonNumber: number, lengthDays: number): number[] {
  if (lengthDays < 2) return [];
  const h = migrationHash(seed, seasonNumber, 11);
  const lo = lengthDays >= 5 ? 1 : 0, hi = lengthDays >= 5 ? lengthDays - 1 : lengthDays; // keep off the season-turn day when the season is long enough (ADR-785 owns that day)
  const span = hi - lo; if (span < 1) return [];
  const first = lo + (h % span);
  if (lengthDays < 6 || h % 3 === 0) return [first];
  let second = lo + (Math.floor(h / span) % span); if (second === first) second = lo + ((first - lo + 1) % span);
  return first < second ? [first, second] : [second, first];
}
/** Species + group size for a season's migration, from the same hash family (bounded 8–14). */
export function migrationPlan(seed: number, seasonNumber: number): { kind: string; count: number } {
  const h = migrationHash(seed, seasonNumber, 29);
  const pool = h % 3 === 0 ? MIGRANT_FLOCKS : MIGRANT_HERDS;
  return { kind: pool[Math.floor(h / 3) % pool.length]!, count: MIGRATION.groupMin + (Math.floor(h / 7) % (MIGRATION.groupMax - MIGRATION.groupMin + 1)) };
}
/**
 * Spawn one migration group crossing near `vp`: entry at the resident-area edge, a shared
 * heading through a crossing point offset from the viewpoint (the group passes near the
 * player, never on them), per-animal jitter on both ends. Blocked tiles (buildings /
 * claims / water / structures, via populationBlocked) are skipped, never forced.
 * Returns the number spawned.
 */
export function launchMigration(world: World, vp: { x: number; y: number }, buildings?: BuildingGrid): number {
  const si = seasonAt(world); if (si.lengthDays <= 0) return 0;
  const plan = migrationPlan(world.seed, migrationSeasonNumber(world));
  const h = migrationHash(world.seed, migrationSeasonNumber(world), 47);
  const ang = (h % 628) / 100; // entry bearing around the viewpoint
  const ex = vp.x + Math.cos(ang) * MIGRATION.edgeTiles, ey = vp.y + Math.sin(ang) * MIGRATION.edgeTiles;
  const off = 10 + (Math.floor(h / 628) % 9); // crossing point passes 10–18 tiles from the viewpoint
  const cxp = vp.x - Math.sin(ang) * off, cyp = vp.y + Math.cos(ang) * off;
  const txp = 2 * cxp - ex, typ = 2 * cyp - ey; // exit point: the entry mirrored through the crossing point
  const untilTick = world.tick + Math.round(timeOfDay(world).dayLengthTicks / 12); // ~2 game hours to cross
  let spawned = 0;
  for (let i = 0; i < plan.count; i++) {
    const jx = ((migrationHash(world.seed, migrationSeasonNumber(world), 100 + i) % 41) - 20) / 8, jy = ((migrationHash(world.seed, migrationSeasonNumber(world), 200 + i) % 41) - 20) / 8;
    const sx = ex + jx, sy = ey + jy;
    if (populationBlocked(world, Math.floor(sx), Math.floor(sy), buildings)) continue;
    const e = spawnAnimal(world, plan.kind, sx, sy);
    applyWildAge(world, e); maybeMarkOld(world, e);
    setMigrantDrive(world, e, { gx: txp + jx, gy: typ + jy, untilTick });
    spawned++;
  }
  return spawned;
}
interface MigrationState { lastDay: number }
const migrationStates = new WeakMap<World, MigrationState>();
/** Day-boundary director (registered by installPopulation at 1 Hz): a clock read per call;
 *  the roll itself happens only when the day actually turns. */
export function migrationTick(world: World, viewpoints: () => PopulationViewpoint[], buildings?: BuildingGrid): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const si = seasonAt(world); if (si.lengthDays <= 0) return;
  const tod = timeOfDay(world);
  let st = migrationStates.get(world); if (!st) migrationStates.set(world, (st = { lastDay: tod.day }));
  if (tod.day === st.lastDay) return;
  st.lastDay = tod.day;
  if (!migrationDaysForSeason(world.seed, migrationSeasonNumber(world), si.lengthDays).includes(Math.floor(si.into))) return;
  const vps = viewpoints(); if (vps.length === 0) return;
  launchMigration(world, vps[0]!, buildings);
}

/** Set while a PopulationSpawner owns zombie spawning (the legacy per-player zombieSpawner then stands down). */
export const PopulationRes = defineResource<PopulationSpawner>("gameplay.Population");

export interface InstallPopulationOptions {
  chunks: () => Iterable<ChunkKey>;
  /** Real (human) players: spawn distance + despawn reference. */
  viewpoints: () => PopulationViewpoint[];
  /** Enables the human_bot table entry; spawn is async (virtual players join through the client path). */
  humanBots?: { spawn(x: number, y: number, kind: string): boolean; despawn(e: Entity): void } | undefined;
  /** ADR-110: scales animal perChunk / global caps (mobile / lowend hosts pass < 1). Default 1. */
  animalCapMul?: number;
  buildings?: BuildingGrid;
  /** Override/extend the data table (tests, mods); default toSpawnEntries(mode) from data/spawns.json. */
  spawns?: readonly SpawnEntry[];
  /** Spawn-table mode; default "sp" when humanBots is set, else "mp". */
  mode?: GameMode;
  intervalSeconds?: number;
  tickHz?: number;
  /** Tile lookup when the world has no TerrainRes (e.g. the server's ChunkManager.getTile). */
  tileAt?: (tx: number, ty: number) => number;
  /** Tracked entities that must not be despawned for being far from every viewpoint (e.g. bots at a far spawn point). */
  persistent?: (e: Entity) => boolean;
}
/** Is (tx,ty) off-limits for ambient spawns: unwalkable, under a structure, building grid, or inside a claim. */
export function populationBlocked(world: World, tx: number, ty: number, buildings?: BuildingGrid): boolean {
  if (gameplayDefs(world).worldgen.unwalkableTiles.has(populationTile(world, tx, ty))) return true;
  if (structures(world).deck(tx, ty, 0)) return true;
  if (buildings?.isBlocked(tx, ty)) return true;
  const perms = world.getResource(Permissions); if (perms?.claims.claimAt(tx, ty)) return true;
  return false;
}
/** ADR-110: animal caps * mul (at least 1 each; group clamped to the per-chunk cap). */
export function scaleAnimalCaps<T extends { category: string; perChunkCap: number; globalCap: number; group?: [number, number] }>(entries: T[], mul: number): T[] {
  if (mul === 1) return entries;
  return entries.map((e) => { if (e.category !== "animal") return e; const per = Math.max(1, Math.floor(e.perChunkCap * mul));
    return { ...e, perChunkCap: per, globalCap: Math.max(1, Math.floor(e.globalCap * mul)), ...(e.group ? { group: [Math.min(e.group[0], per), Math.min(e.group[1], per)] as [number, number] } : {}) }; });
}
export function installPopulation(world: World, o: InstallPopulationOptions): PopulationSpawner {
  if (o.tileAt) world.setResource(PopulationTiles, o.tileAt);
  // ADR-535: with zombies off, the zombie entries never reach the spawner — PopulationZombies is never set
  // (so the legacy spawner has no population owner) and no ambient zombie can spawn. Animals are untouched.
  // ADR-536: with zombies off, predators fill the gap — the wolf/bear entries are scaled up by the
  // spawns.json `zombiesOff.predators` tunables (density + caps x3), so the spawner actually fills
  // the raised caps. With zombies on the table is exactly the pre-ADR-536 table.
  const zombiesOn = worldRules(world).zombies;
  const base = scaleAnimalCaps((o.spawns ?? toSpawnEntries(o.mode ?? (o.humanBots ? "sp" : "mp"))).filter((s) => s.category !== "human_bot" || o.humanBots).filter((s) => zombiesOn || s.category !== "zombie"), o.animalCapMul ?? 1);
  const spawns = zombiesOn ? base : applyZombiesOffPredatorBoost(base);
  const host: PopulationHost = {
    chunks: o.chunks, viewpoints: o.viewpoints,
    phase: (): PhaseKey => currentPhaseKey(world),
    tileAt: (tx, ty) => populationTile(world, tx, ty),
    blocked: (tx, ty) => populationBlocked(world, tx, ty, o.buildings),
    spawn: (entry, x, y) => {
      // Task 33: no aggressive creature spawns inside the safe radius around spawn points. The spawner
      // retries other positions in the chunk, so the radius only ever costs a spawn attempt, never a crash.
      // ADR-536: the zombiesOff flag makes boosted bears count as aggressive here too (they hunt now).
      if (isAggressiveSpawnKind(entry.kind, entry.category, !zombiesOn) && inSpawnSafeRadius(world, x, y)) return undefined;
      if (entry.category === "zombie") { if (!zombieKindAllowed(world, entry.kind, x, y)) return undefined; /* ADR-226 */ const rng = world.rngFor(`pop.variant:${entry.kind}`); return spawnZombie(world, entry.kind, x, y, rng.int(0, 255)); }
      if (entry.category === "animal") { const e = spawnAnimal(world, entry.kind, x, y); applyWildAge(world, e); maybeMarkOld(world, e); return e; }
      if (entry.category === "human_bot") return o.humanBots?.spawn(x, y, entry.kind) ? "pending" : undefined;
      return undefined;
    },
    despawn: (e) => { if (world.isAlive(e) && !world.has(e, Tamed) && !(world.isRegistered(Mount) && world.has(e, Mount))) world.destroy(e); }, // ADR-113 / ADR-319: tamed animals and mounts stay
    persistent: (e) => world.has(e, Tamed) || (world.isRegistered(Mount) && world.has(e, Mount)) || (o.persistent?.(e) ?? false),
    position: (e) => { if (!world.isAlive(e) || world.has(e, Dead)) return undefined; const t = world.get(e, Transform); return t ? { x: t.x, y: t.y } : undefined; },
  };
  // Human bots are despawned by their host (session leave), not by destroying the entity.
  const sp = new PopulationSpawner(world, spawns, { ...host, despawn: (e, entry) => { if (entry.category === "human_bot") o.humanBots?.despawn(e); else host.despawn(e, entry); } });
  world.setResource(PopulationRes, sp);
  if (spawns.some((s) => s.category === "zombie")) world.setResource(PopulationZombies, true);
  const every = Math.max(1, Math.round((o.intervalSeconds ?? POPULATION_DATA.intervalSeconds) * (o.tickHz ?? DEFAULT_TICK_HZ)));
  world.addSystem("simulation", "gameplay.population", () => { if (isAuthority(world) && !world.isReplaying) sp.step(); }, { every });
  world.addSystem("simulation", "gameplay.animalAI", animalAISystem);
  world.addSystem("simulation", "gameplay.migration", () => migrationTick(world, o.viewpoints, o.buildings), { every: DEFAULT_TICK_HZ }); // ADR-800: day-boundary migration director (1 Hz clock read)
  // ADR-812: kill tallies + the daily predation director (day-change checked inside a 1 Hz system —
  // the migrationTick pattern; nothing per-tick).
  installPredation(world);
  world.addSystem("simulation", "gameplay.predation", () => predationDirectorTick(world, sp, o.viewpoints, o.buildings), { every: DEFAULT_TICK_HZ });
  return sp;
}
