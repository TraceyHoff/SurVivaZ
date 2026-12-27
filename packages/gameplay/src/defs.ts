/**
 * Data-driven definitions. JSON tables use string keys; numeric ids come from core StableIdRegistry +
 * data/ids.lock.json (append-only, so old ids never move). loadDefs() validates everything, resolves every
 * cross-reference to numeric ids and returns the updated lock. Build pieces go through @engine/world
 * loadBuildPieces (engine fields) plus gameplay extras.
 *
 * Visuals are owned by Art & Assets: defs only carry a manifest key (`sprite`, default = key) and an
 * optional resolved numeric visualId (from an @engine/assets registry via opts.resolveSprite).
 */
import { fnv1a, StableIdRegistry } from "@engine/core";
import { loadBuildPieces, type BuildPieceDef, type BuildPieceRegistry, type RawBuildPiece } from "@engine/world";

/** Weather kind ids (u8 in core Weather.kind). Owned by gameplay; append-only. */
export const enum WeatherKind { Clear = 0, Rain = 1, Storm = 2, Snow = 3, Fog = 4,
  /** ADR-239 seasonal kinds */ Overcast = 5, Heat = 6, Blizzard = 7, Windy = 8,
  /** ADR-645: a short, much-colder spell (fall/winter only). */ ColdSnap = 9,
  /** ADR-796: heat lightning — lightning with no rain at all (wetnessPerSec 0). Only rolls in
   *  extended hot dry weather (see systems/environment.ts heatLightningEligible). */ HeatLightning = 10,
  /** Three fog densities: Fog (4) is Light Fog, so legacy "fog" saves / data stay Light Fog.
   *  MediumFog and HeavyFog are thicker, appended ids; HeavyFog has the original fog's density. */ MediumFog = 11, HeavyFog = 12 }
/** Any of the three fog densities (Light = Fog 4, Medium 11, Heavy 12). */
export const isFogKind = (kind: number): boolean => kind === WeatherKind.Fog || kind === WeatherKind.MediumFog || kind === WeatherKind.HeavyFog;
/** Fog density tier: 0 = light (also every non-fog kind), 1 = medium, 2 = heavy. */
export const fogDensityTier = (kind: number): 0 | 1 | 2 => kind === WeatherKind.HeavyFog ? 2 : kind === WeatherKind.MediumFog ? 1 : 0;
/** Kinds that drop snow (render snow particles + snow cover; never in summer). */
export const isSnowing = (kind: number): boolean => kind === WeatherKind.Snow || kind === WeatherKind.Blizzard;

export const enum ItemCategory { Resource = 0, Food = 1, Tool = 2, Placeable = 3, Weapon = 4, Clothing = 5, Armor = 6, Ammo = 7, Explosive = 8 }
/** Worn slots (Worn component index). Append only. */
export const enum WearSlot { Head = 0, Torso = 1, Legs = 2, Feet = 3, Hands = 4, Back = 5, OffHand = 6, Accessory = 7 }
/** ADR-135: 8 wear slots (6 clothing/armor + off hand + accessory). Waterproof still averages over the 6 body slots. */
export const WEAR_SLOTS = 8;
export const BODY_WEAR_SLOTS = 6;
export const enum ToolKind { None = 0, Axe = 1, Pickaxe = 2, Shovel = 3, Knife = 4, Brush = 5, Fishing = 6,
  /** ADR-868: the barometer — a readable instrument, not a work tool (no gather / build action). */ Barometer = 7 }
/** ADR-861: weapon damage types. Resolved ONCE per item in loadDefs from family / tool kind (see
 * FAMILY_DAMAGE_TYPE below) with an optional per-item `damageType` override in items.json; carried on
 * the resolved Weapon/Ranged/Thrown/Ammo/Explosive defs and threaded through applyDamage onto the
 * Damaged event. None = the hit has no weapon type (falls, starvation, disease, weather, spikes) and
 * rolls no typed injury. This is the one damage-type taxonomy — skills keep their separate
 * weaponClassOf for mastery, which is about learning, not about what a hit does to a body. */
export const enum DamageType { None = 0, Blunt = 1, Piercing = 2, Slashing = 3, Blast = 4, Fire = 5 }
const DAMAGE_TYPE_BY_KEY: Record<string, DamageType> = { blunt: DamageType.Blunt, piercing: DamageType.Piercing, slashing: DamageType.Slashing, blast: DamageType.Blast, fire: DamageType.Fire };
/** ADR-861: family -> damage type. Ammo families included: a sling stone is Blunt, every other
 * projectile Piercing; ignite ammo/explosives resolve to Fire in the loader, not here. */
const FAMILY_DAMAGE_TYPE: Record<string, DamageType> = {
  mace: DamageType.Blunt, maul: DamageType.Blunt, bat: DamageType.Blunt, staff: DamageType.Blunt, flail: DamageType.Blunt, sling: DamageType.Blunt, sling_stone: DamageType.Blunt,
  spear: DamageType.Piercing, pike: DamageType.Piercing, halberd: DamageType.Piercing, javelin: DamageType.Piercing, bow: DamageType.Piercing, crossbow: DamageType.Piercing, blowgun: DamageType.Piercing,
  pistol: DamageType.Piercing, shotgun: DamageType.Piercing, rifle: DamageType.Piercing, autorifle: DamageType.Piercing, bayonet: DamageType.Piercing, war_pick: DamageType.Piercing, pickaxe: DamageType.Piercing,
  arrow: DamageType.Piercing, bolt: DamageType.Piercing, dart: DamageType.Piercing, musket_ball: DamageType.Piercing, pistol_round: DamageType.Piercing, rifle_round: DamageType.Piercing, shotgun_shell: DamageType.Piercing,
  sword: DamageType.Slashing, dagger: DamageType.Slashing, knife: DamageType.Slashing, machete: DamageType.Slashing, sickle: DamageType.Slashing, axe: DamageType.Slashing, tomahawk: DamageType.Slashing, throwing_axe: DamageType.Slashing,
  throwing_knife: DamageType.Slashing, smg: DamageType.Piercing, flamethrower: DamageType.Fire, shock_baton: DamageType.Blunt, arc_prod: DamageType.Blunt,
};
const TOOL_DAMAGE_TYPE: Partial<Record<ToolKind, DamageType>> = { [ToolKind.Axe]: DamageType.Slashing, [ToolKind.Pickaxe]: DamageType.Piercing, [ToolKind.Knife]: DamageType.Slashing, [ToolKind.Shovel]: DamageType.Blunt };
/** ADR-861: the family/tool resolution shared by every combat def kind on an item. An unmapped
 * family with no tool kind defaults to Blunt (any held object swung at someone is, at worst, a club). */
export function damageTypeFor(family: string, toolKind: ToolKind): DamageType {
  return FAMILY_DAMAGE_TYPE[family] ?? TOOL_DAMAGE_TYPE[toolKind] ?? DamageType.Blunt;
}
export const enum StationKind { None = 0, Campfire = 1, Workbench = 2, Furnace = 3, Anvil = 4, Garage = 5,
  /** ADR-420: deep-water boatbuilding stations (dock tier 1, shipyard tier 2). */
  Dock = 6, Shipyard = 7,
  /** Electricity tier: the Electrician's Workstation crafts every powered kit (data/power.json). */
  Electrician = 8,
  /** ADR-702: the Tailor's Bench — every clothing / armor recipe lives here; needs no power. */
  TailorBench = 9 }
export const enum Placement { Cell = 0, Edge = 1, Opening = 2, Free = 3, Tri = 4 }
/** BuildingGrid socket kinds. */
export const enum SocketKind { Edge = 1, Door = 2, Window = 3, Hatch = 4 }

const CATEGORY: Record<string, ItemCategory> = { resource: ItemCategory.Resource, food: ItemCategory.Food, tool: ItemCategory.Tool, placeable: ItemCategory.Placeable, weapon: ItemCategory.Weapon, clothing: ItemCategory.Clothing, armor: ItemCategory.Armor, ammo: ItemCategory.Ammo, explosive: ItemCategory.Explosive };
const WEAR: Record<string, WearSlot> = { head: WearSlot.Head, torso: WearSlot.Torso, legs: WearSlot.Legs, feet: WearSlot.Feet, hands: WearSlot.Hands, back: WearSlot.Back, offhand: WearSlot.OffHand, accessory: WearSlot.Accessory };
const TOOL: Record<string, ToolKind> = { none: ToolKind.None, axe: ToolKind.Axe, pickaxe: ToolKind.Pickaxe, shovel: ToolKind.Shovel, knife: ToolKind.Knife, brush: ToolKind.Brush, fishing: ToolKind.Fishing, barometer: ToolKind.Barometer };
const STATION: Record<string, StationKind> = { none: StationKind.None, campfire: StationKind.Campfire, workbench: StationKind.Workbench, furnace: StationKind.Furnace, anvil: StationKind.Anvil, garage: StationKind.Garage, dock: StationKind.Dock, shipyard: StationKind.Shipyard, electrician: StationKind.Electrician, tailor_bench: StationKind.TailorBench };
const WEATHER: Record<string, WeatherKind> = { clear: WeatherKind.Clear, rain: WeatherKind.Rain, storm: WeatherKind.Storm, snow: WeatherKind.Snow, fog: WeatherKind.Fog, overcast: WeatherKind.Overcast, heat: WeatherKind.Heat, blizzard: WeatherKind.Blizzard, windy: WeatherKind.Windy, coldsnap: WeatherKind.ColdSnap, heatlightning: WeatherKind.HeatLightning,
  lightfog: WeatherKind.Fog, light_fog: WeatherKind.Fog, mediumfog: WeatherKind.MediumFog, medium_fog: WeatherKind.MediumFog,
  heavyfog: WeatherKind.HeavyFog, heavy_fog: WeatherKind.HeavyFog, densefog: WeatherKind.HeavyFog, dense_fog: WeatherKind.HeavyFog };
export const WEATHER_KEYS: readonly string[] = Object.keys(WEATHER);
const PLACEMENT: Record<string, Placement> = { cell: Placement.Cell, edge: Placement.Edge, opening: Placement.Opening, free: Placement.Free, tri: Placement.Tri };
const OPENING: Record<string, SocketKind> = { door: SocketKind.Door, window: SocketKind.Window, hatch: SocketKind.Hatch };

// ---- resolved definitions -------------------------------------------------------------------------

export interface FoodDef { readonly hunger: number; readonly thirst: number; readonly health: number }
export interface ToolDef { readonly kind: ToolKind; readonly tier: number }
export interface WeaponDef { readonly damage: number; readonly range: number; readonly cooldownSeconds: number; readonly staminaCost: number; readonly structureMul: number; /** ADR-861: resolved damage type (family-derived, see damageTypeFor). */ readonly damageType: DamageType; /** Shock melee weapons apply shock slow + brief stun/interrupt on hit (seconds; 0 = none). */ readonly shockSeconds?: number }
/** Wearable (clothing / armor): insulation in deg C added to felt temperature, waterproof 0..1 (fraction of rain
 * wetting blocked; worn slots average), armor points (combat/explosion damage x 100/(100+armor)), carryBonus kg. */
export interface WearDef { readonly slot: WearSlot; readonly insulation: number; readonly waterproof: number; readonly armor: number; readonly carryBonus: number; /** Extra melee block reduction (0..1) granted by offhand shields while blocking. */ readonly blockBonus?: number }
/** Ranged mode: shots need loaded ammo (Reload), chargeSeconds > 0 = draw weapon (Charge hold scales damage minChargeMul..1). */
export interface RangedDef { readonly ammo: readonly number[]; readonly damage: number; readonly range: number; readonly magazine: number; readonly reloadSeconds: number; readonly cooldownSeconds: number; readonly staminaCost: number; readonly chargeSeconds: number; readonly minChargeMul: number; readonly structureMul: number; /** ADR-861: the weapon's own damage type; the loaded ammo's type overrides it per shot. */ readonly damageType: DamageType; /** True for flamethrowers: ignites living targets and structures on hit. */ readonly ignite?: boolean }
/** Throwable weapon (spears, axes): Attack beyond melee reach throws it; it lands in a loot bag at the target. */
export interface ThrownDef { readonly damage: number; readonly range: number; /** ADR-861: resolved damage type of the thrown weapon. */ readonly damageType: DamageType }
export interface AmmoDef { readonly damageMul: number; readonly structureMul: number; readonly armorPierce: number; readonly ignite: boolean; /** ADR-778: a fired round can be recovered (sticks in creatures / lands on a miss) instead of vanishing — arrows, bolts, darts, sling stones; never gun ammo. */ readonly recoverable: boolean; /** ADR-861: this round's damage type — overrides the firing weapon's (bullets Piercing, sling stones Blunt, ignite rounds Fire). */ readonly damageType: DamageType; readonly poisonSeconds?: number; readonly poisonDps?: number; readonly blastRadius?: number; readonly blastDamage?: number; readonly blastStructureDamage?: number }
/** Thrown charge: detonates fuseSeconds after the throw; linear falloff to 25% at radius. */
export type ExplosiveMode = "fuse" | "proximity" | "remote";
export interface ExplosiveDef { readonly damage: number; readonly radius: number; readonly structureDamage: number; readonly fuseSeconds: number; readonly throwRange: number; readonly ignite: boolean; /** ADR-861: Blast, or Fire when the charge ignites. */ readonly damageType: DamageType; readonly mode: ExplosiveMode; readonly triggerRadius: number; readonly smokeSeconds: number; readonly stunSeconds: number; readonly slowSeconds: number; readonly bleedSeconds: number; readonly bleedDps: number; readonly empSeconds: number }
export interface Visual { readonly spriteKey: string; readonly visualId: number }
export interface ItemDef extends Visual {
  readonly id: number; readonly key: string; readonly name: string; readonly category: ItemCategory;
  readonly maxStack: number; readonly weight: number; readonly food: FoodDef | null; readonly tool: ToolDef | null;
  readonly weapon: WeaponDef | null; readonly fuelSeconds: number;
  /** 0 = never spoils. Freshness = core decayAt(createdTick, 1/spoilTicks x spoilMul, tick). */
  readonly spoilSeconds: number;
  /** Durability for tools/weapons (data `durability`, default 200; 0 = n/a). */
  readonly maxDurability: number;
  /** May be traded (default true). */
  readonly tradeable: boolean;
  /** Liquid container (water_flask): sips when full; current fill lives in the slot's durability (0..sips). 0 = n/a. */
  readonly sips: number;
  /** Boiled-water container: its contents are treated, so drinking never rolls dysentery. Raw containers become their
   * boiled variant via the Boil action at a lit campfire; refilling a boiled container at untreated water reverts it. */
  readonly boiled: boolean;
  /** Item id this container becomes when boiled (0 = cannot be boiled). */
  readonly boilTarget: number;
  /** Item id this boiled container reverts to when refilled with untreated water (0 = n/a). */
  readonly boilSource: number;
  /** ADR-471: well-water container — its contents are treated (drawn from a well), so drinking never
   *  rolls dysentery. Raw containers become their well variant by drawing at a well; refilling a
   *  well container at untreated water reverts it to its raw variant (wellSource). */
  readonly safeWater: boolean;
  /** Item id this container becomes when drawn at a well (0 = cannot draw well water). */
  readonly wellTarget: number;
  /** Item id this well-water container reverts to when refilled with untreated water (0 = n/a). */
  readonly wellSource: number;
  /** Disease keys this item cures when consumed (data/diseases.json keys); [] = no cure. */
  readonly cures: readonly string[];
  /** Raw meat: eating rolls food_poisoning (data/diseases.json causes.rawMeatChance). */
  readonly rawMeat: boolean;
  /** Face covering (cloth_mask): worn, it fully blocks disease transmission in both directions. */
  readonly mask: boolean;
  /** Progression tier (1 primitive, 2 bronze, 3 iron, 4 steel, 5 advanced; 0 = untiered) and balance family. */
  readonly tier: number; readonly family: string;
  readonly wear: WearDef | null; readonly ranged: RangedDef | null; readonly thrown: ThrownDef | null; readonly ammo: AmmoDef | null; readonly explosive: ExplosiveDef | null;
  /** ADR-217: light radius (tiles) while held in the main hand or worn in the off hand; zombies shy away like from placed lights. 0 / absent = no light. */
  readonly heldLight?: number;
}
export interface SpoilStage { readonly key: string; readonly minFresh: number; readonly nutritionMul: number; readonly sick: boolean }
/** One disease (data/diseases.json): effects apply every second while active. durationSeconds 0 = no auto-expiry
 * (exhaustion clears on rest only). cure = item key that clears it when consumed, null = no cure item. */
export interface DiseaseDef {
  readonly key: string; readonly name: string; readonly short: string; readonly color: string; readonly contagious: boolean;
  readonly durationSeconds: number; readonly hpDps: number; readonly hungerMul: number; readonly thirstMul: number;
  readonly staminaDrainPerSec: number; readonly moveMul: number; readonly cure: string | null;
}
/** ADR-861: one typed-injury roll table (data/diseases.json `injuries`). */
export interface InjuryTuning { readonly minDamage: number; readonly chance: number; readonly perDamage: number; readonly maxChance: number }
/** Disease tuning (data/diseases.json): roll chances per cause event, transmission and exposure thresholds. */
export interface DiseasesTuning {
  readonly causes: { readonly rawMeatChance: number; readonly sickFoodChance: number; readonly rottenFoodChance: number; readonly rawWaterChance: number; readonly woundChance: number; /** ADR-471: river water is riskier than a lake, isolated (elevated / great) lakes are safest. */ readonly riverWaterChance: number; readonly isolatedWaterChance: number };
  /** ADR-492: bleeding — chance per heavy hit, and the post-armor damage that counts as heavy.
   * ADR-861: the roll now fires only for Piercing-typed hits (see combat.ts). */
  readonly bleed: { readonly chance: number; readonly minDamage: number };
  /** ADR-861: typed injuries (bruising / cut) — a typed hit at/above minDamage rolls
   * chance + perDamage for each post-armor damage point above minDamage, capped at maxChance. */
  readonly injuries: { readonly bruising: InjuryTuning; readonly cut: InjuryTuning };
  /** ADR-861: animal bleeding — mechanical, not a disease (animals hold no Diseases): a piercing
   * hit at/above minDamage starts a dps drain lasting durationSeconds (combat/animal_bleed.ts). */
  readonly animalBleed: { readonly dps: number; readonly durationSeconds: number; readonly minDamage: number };
  readonly transmission: { readonly radiusTiles: number; readonly contactSeconds: number; readonly chance: number; readonly scanEveryTicks: number;
    /** ADR-726: enclosed-space spread — carriers in the same enclosed space expose at roomRadiusTiles
     *  and accumulate contact roomMul times faster. Absent = room spread off. */
    readonly roomRadiusTiles?: number; readonly roomMul?: number };
  readonly exposure: { readonly coldSeconds: number; readonly heatSeconds: number; readonly sprintSeconds: number; readonly restSeconds: number;
    /** ADR-811: at/above this ambient air temperature (deg C; 23.9 = 75F) wetness alone accrues no
     * cold/flu exposure — only a sustained cold body or prolonged immersion can sicken. Absent = 23.9. */
    readonly warmAmbientC?: number;
    /** ADR-811: continuous immersion (seconds in a water tile, hot springs excluded) after which a
     * common cold is contracted even in warm weather. Absent = 600. */
    readonly immersionSeconds?: number };
}
export interface ItemCount { readonly item: number; readonly count: number }
export interface RecipeDef { readonly id: number; readonly key: string; readonly station: StationKind; readonly seconds: number; readonly ingredients: readonly ItemCount[]; readonly output: ItemCount; readonly skill: { readonly key: string; readonly level: number } | null; /** ADR-262: also craftable while holding the beginning torch */ readonly torch?: boolean }
export interface YieldDef { readonly item: number; readonly min: number; readonly max: number; readonly chance: number; /** ADR-491: yields nothing while crops are dormant (last day of Fall + Winter). */ readonly seasonal: boolean }
export interface ResourceDef extends Visual {
  readonly id: number; readonly key: string; readonly requiredTool: ToolKind; readonly minTier: number; readonly capacity: number;
  readonly respawnSeconds: number; readonly cooldownSeconds: number; readonly staminaCost: number; readonly bonusPerTier: number; readonly yields: readonly YieldDef[]; /** ADR-110: removed when depleted (harvested crops) */ readonly oneShot: boolean;
}
export interface WeatherDef {
  readonly kind: WeatherKind; readonly weight: number; readonly durationSeconds: readonly [number, number]; readonly intensity: readonly [number, number];
  readonly tempOffset: number; readonly wetnessPerSec: number; readonly thirstMul: number; readonly staminaRegenMul: number;
  /** Wind speed range (tiles/s) rolled with the weather; direction is uniform. */
  readonly windSpeed: readonly [number, number];
  /** ADR-867: cloud cover range (0..1) — each spell's cloud target is picked inside it
   *  (deterministically, off the spell's start tick, so the weather rng stream is untouched). */
  readonly cloud: readonly [number, number];
}
export interface VitalsTuning {
  readonly maxHealth: number; readonly maxStamina: number; readonly hungerDecayPerSec: number; readonly thirstDecayPerSec: number;
  readonly starvationDps: number; readonly dehydrationDps: number; readonly healthRegenPerSec: number; readonly wellFedThreshold: number;
  readonly lowNeedsThreshold: number; readonly lowNeedsStaminaRegenMul: number; readonly staminaRegenPerSec: number;
  readonly sprintStaminaDrainPerSec: number; readonly staminaRegenDelaySeconds: number; readonly bodyTempNormal: number;
  /** ADR-489: swimming drains stamina at swimStaminaDrainPerSec; an exhausted swimmer (0 stamina) in
   * deep water drowns at drownDps. */
  readonly swimStaminaDrainPerSec: number; readonly drownDps: number;
  readonly bodyTempMin: number; readonly bodyTempMax: number; readonly bodyTempChangePerDegreePerSec: number; readonly bodyTempRecoverPerSec: number;
  /** ADR-472: cold bites — when felt is below env.coldBuffBelow AND wetness >= wetMin AND windSpeed >=
   * windMin, body temperature drains mul x faster toward the cold. All three conditions, not any one. */
  readonly coldDrain: { readonly wetMin: number; readonly windMin: number; readonly mul: number };
  readonly hypothermiaBelow: number; readonly hyperthermiaAbove: number; readonly exposureDps: number; readonly comfortMin: number;
  readonly comfortMax: number; readonly coldHungerMul: number; readonly heatThirstMul: number;
  /** ADR-458: hot meals by the fire — item keys that count as a cooked meal, Insulation bonus, duration in seconds. */
  readonly hotMeals: { readonly items: readonly string[]; readonly insulation: number; readonly seconds: number };
  /** ADR-470: varied diet — food groups (item keys per group, in DIET_GROUPS order). Eating from 4+ groups
   * in the last 8 eats gives a 1.1x nutrition bonus; eating the same food in a row carries no penalty.
   * Drinks, medicines and pet treats are not listed and never count. */
  readonly dietGroups: { readonly [group: string]: readonly string[] };
}
/** ADR-239: one season's climate + weather table (entries are full WeatherDefs: base kind def + season overrides). */
export interface SeasonDef {
  readonly key: "summer" | "fall" | "winter" | "spring"; readonly meanTemp: number; readonly dayNightAmplitude: number; readonly dailyVariation: number;
  readonly tempRange: readonly [number, number]; readonly weather: readonly WeatherDef[];
  /** Task 23: when set, Heat weather clamps into this band (deg C) instead of the season range (summer heat waves 89-100F). */
  readonly heatWaveRange?: readonly [number, number];
}
export interface SeasonsTuning {
  /** In-game days per season (0 = seasons off: base weather table + baseTemp). */
  readonly lengthDays: number; readonly blendDays: number; readonly startSeason: number;
  /** How much of a biome band's temperature offset (band temp - baseTemp) carries over to seasonal temperatures. */
  readonly bandScale: number;
  /** [summer, fall, winter, spring]. */
  readonly seasons: readonly [SeasonDef, SeasonDef, SeasonDef, SeasonDef];
}
export interface EnvironmentTuning {
  readonly dayLengthSeconds: number; readonly startTimeOfDay: number; readonly baseTemp: number; readonly dayNightAmplitude: number;
  readonly nightThreatMul: number; readonly wetChill: number; readonly dryPerSec: number; readonly heatDryMul: number;
  /** ADR-811: drying-rate sun factor — rate x (1 + drySunMul x sunLevel), sunLevel 0..1 from the
   * clear-sky daylight curve times the spot's sun exposure. Absent = 1. */
  readonly drySunMul?: number;
  /** ADR-708: extra felt-temperature chill while standing in a water tile (deep water full, shallows
   *  half) — immersion strips heat far faster than wet clothes. Absent = 10. */
  readonly immersionChill?: number;
  /** ADR-725: ice is THIN (can break under weight) while the blended season mean temperature sits
   *  within this many deg C below freezing; colder = solid. Absent = 3. */
  readonly iceThinBandC?: number;
  /** ADR-723: hot springs — felt-temperature bonus while immersed in spring water (replaces the
   *  ADR-708 immersion chill), and the slow heal rate (hp/s) while bathing. Absent = 22 / 0.5. */
  readonly springHeat?: number;
  readonly springHealPerSec?: number;
  readonly shelterTempBonus: number; readonly weather: readonly WeatherDef[];
  /** ADR-239 seasons (absent = seasons off). */
  readonly seasons?: SeasonsTuning;
  /** ADR-627: seconds over which a rolled weather spell's intensity / wind ease from the previous
   *  spell's values to the new spell's targets (~95% of the way). Absent = 90. */
  readonly weatherRampSeconds?: number;
  /** ADR-866: intra-spell weather dynamics (W1 staggered arrival + W2 gusts / storm envelope).
   *  All knobs optional; absent fields take the shipped defaults in weatherDynamicsOf. Tau
   *  multipliers scale the ADR-627 ramp tau (weatherRampSeconds / 3) per channel and direction:
   *  rising wind eases with tau x windLeadTauMul (wind arrives first), falling wind with
   *  tau x windLingerTauMul (wind outlasts the rain), falling intensity with tau x precipDecayTauMul
   *  (precipitation dies first); rising intensity keeps tau exactly (the ADR-627 pin). Gusts wander
   *  the live wind around its eased value by a factor in [1 - gustDown, 1 + gustUp] with direction
   *  veer within ±gustVeerRad; Storm / Blizzard live intensity follows a build-peak-decay envelope
   *  that never drops below stormEnvelopeFloor x the rolled target. Live values only — spell
   *  targets, the spell log and WeatherChanged are untouched. */
  readonly weatherDynamics?: { readonly windLeadTauMul?: number; readonly windLingerTauMul?: number; readonly precipDecayTauMul?: number; readonly gustUp?: number; readonly gustDown?: number; readonly gustVeerRad?: number; readonly stormEnvelopeFloor?: number };
  /** ADR-867: cloud cover + humidity-with-memory tuning (W4 / W5). All knobs optional; absent
   *  fields take the shipped defaults in weatherAtmosphereOf. Cloud eases toward its per-spell
   *  target with tau x cloudLeadTauMul (the ADR-866 lead family — cloud arrives ahead of the
   *  rain) and feeds temperature (shade by day up to cloudTempShadeC, blanket by night up to
   *  cloudTempBlanketC). The air-humidity contribution eases toward its wet-weather target with
   *  humidityRiseSeconds in wet weather and humidityDecaySeconds after. Fog's roll weight is
   *  multiplied by fogWeightMul at spell boundaries when the reference humidity (0.5 band default
   *  + the live contribution) reaches fogHumidityMin, the wind target is at most fogCalmWindMax,
   *  and the day curve is on its falling (night-cooling) half. */
  readonly weatherAtmosphere?: { readonly cloudLeadTauMul?: number; readonly cloudTempShadeC?: number; readonly cloudTempBlanketC?: number; readonly humidityRiseSeconds?: number; readonly humidityDecaySeconds?: number; readonly fogHumidityMin?: number; readonly fogCalmWindMax?: number; readonly fogWeightMul?: number };
  /** ADR-868: regional weather (W7) + barometer pressure (W8). All knobs optional; absent fields
   *  take the shipped defaults in weatherRegionsOf (weather_field.ts). The world is divided into
   *  square cells of cellTiles; each cell runs its own spell machine and fronts cross one cell in
   *  frontCrossMinutes game minutes, scaled by wind alignment (delay multiplier clamped to
   *  [windDelayMin, windDelayMax]). pressureByKind maps a WeatherKind id (string key in JSON) to
   *  its pressure target in hPa; pressure eases toward it with pressureTauSeconds. Tendency
   *  thresholds are hPa per game hour. A cell with no reads for sleepAfterSeconds stops ticking. */
  readonly weatherRegions?: { readonly cellTiles?: number; readonly frontCrossMinutes?: number; readonly windFrontFactor?: number; readonly windDelayMin?: number; readonly windDelayMax?: number; readonly pressureTauSeconds?: number; readonly pressureByKind?: Readonly<Record<string, number>>; readonly risingHpa?: number; readonly fallingHpa?: number; readonly fallingFastHpa?: number; readonly sleepAfterSeconds?: number };
  /** ADR-701: multi-day weather patterns, rolled once per day. A drought holds Clear weather (no
   *  precipitation of any kind) for droughtDays; a wet spell holds constant Rain — or Snow when snow
   *  is seasonally allowed — for wetDays. Absent = patterns off. */
  readonly patterns?: { readonly droughtChancePerDay: number; readonly droughtDays: readonly [number, number]; readonly wetChancePerDay: number; readonly wetDays: readonly [number, number]; /** ADR-722: spring snowmelt window in days (0/absent = melt off). */ readonly meltDays?: number; /** ADR-789: while a drought pattern runs, stored soil moisture dries at this multiple of the normal rate (absent/≤1 = no acceleration). */ readonly droughtDryMul?: number; /** ADR-796: seconds between heat-lightning breaks inside a drought (the drought's Clear hold is interrupted by one heat-lightning spell per gap). */ readonly heatLightningGapSeconds?: readonly [number, number] };
  readonly altitudeLapse: number;
  /** ADR-530 / ADR-830: caps on the total altitude-lapse effect (°C) — cold cap at altitude, warm cap below
   *  sea level. Absent = the world defaults (45 / 2); environment.json carries the knobs. `altitudeLapse` is
   *  °C per level up to `altitudeLapseKneeLevel` (the snow line); above it `altitudeLapseUpperRate`; below
   *  sea level `altitudeLapseWarmRate` (ADR-830). */
  readonly altitudeLapseColdCap?: number; readonly altitudeLapseWarmCap?: number;
  readonly altitudeLapseKneeLevel?: number; readonly altitudeLapseUpperRate?: number; readonly altitudeLapseWarmRate?: number;
  readonly humidityPerIntensity: number; readonly windChillPerSpeed: number;
  /** ADR-472: wet x wind synergy — the extra felt penalty multiplier on top of the additive wet/wind terms. */
  readonly windWetSynergyMul: number;
  readonly surface: { readonly rainPerSec: number; readonly dryPerSec: number; readonly windDryMul: number; readonly windDryRefSpeed: number; readonly sunDryMul: number; /** ADR-466 snow: u8 units/s (0..255 = 0..~30 cm) at intensity 1; melt releases meltWetMul wetness units per melted snow unit. */ readonly snowPerSec: number; readonly meltPerSec: number; readonly meltWetMul: number };
  /** ADR-471: wells run low — a well holds this many sips when full; rain recharges +1 sip per
   *  rainSecondsPerSip of rain; past the 2-day drought clock (droughtTicks, shared with crops) a
   *  well loses dryDrainSipsPerDay per further dry day. */
  readonly wells: { readonly capacity: number; readonly rainSecondsPerSip: number; readonly dryDrainSipsPerDay: number };
  readonly wetBuffThreshold: number; readonly coldBuffBelow: number;
  /** ADR-452: seconds of unsheltered rain per +1 sip into a carried liquid container. */
  readonly rainFillSecondsPerSip: number;
  /** ADR-456: smoke in a sealed room — a roaring fire (heat >= heatC, i.e. close to a lit campfire or
   *  fireplace; a torch at 4 never counts) in a room with openness <= openness hurts at
   *  hpPerSec * (1 - openness) hp/s, via a HealthRegen Add modifier (stateless v1). */
  readonly smoke: { readonly heatC: number; readonly openness: number; readonly hpPerSec: number };
  /** ADR-455: footprints in snow and mud (CLIENT-SIDE ONLY — the net client never steps the sim, so a
   *  sim-side store would be invisible; see apps/client/src/footprints.ts). A mover near a player stamps
   *  its tile when the ground snow cover >= snowCover or the chunk wetness >= wetness; the print fades
   *  after fadeSeconds. sampleTicks = how often the client samples mover positions (5 ticks = 0.25 s);
   *  maxFootprints caps the transient store (oldest evicted first). */
  readonly footprints: { readonly fadeSeconds: number; readonly snowCover: number; readonly wetness: number; readonly nearPlayerTiles: number; readonly sampleTicks: number; readonly maxFootprints: number; /** ADR-861: blood drips only below this fraction of max hp (0.25), and for survivors only while a piercing bleed is active. */ readonly bloodBelowFrac: number };
  readonly spoilage: { readonly tempRefC: number; readonly mulPerDegree: number; readonly minMul: number; readonly maxMul: number; readonly rebaseThreshold: number; readonly sickSeconds: number; readonly spoiledItem: string; readonly staleFreshness: number;
    /** Four freshness stages, descending minFresh (fresh, stale, spoiling, rotten). */
    readonly stages?: readonly SpoilStage[] };
}
export interface TierDef { readonly id: number; readonly key: string; readonly hpMul: number; readonly vertLoss: number; readonly horizLoss: number; readonly repairMul: number; readonly cost: readonly ItemCount[];
  /** Raid damage multipliers for player-caused damage to pieces of this tier (ADR-104); 1 when omitted. */
  readonly raid: RaidMuls }
export interface RaidMuls { readonly melee: number; readonly explosive: number; readonly fire: number }
export interface BuildingTuning {
  readonly buildReach: number; readonly playerMaxSpeed: number; readonly levelHeight: number; readonly maxLevel: number;
  readonly minStability: number; readonly groundStability: number; readonly maxPiecesPerZone: number; readonly repairBlockedSeconds: number;
  readonly demolishRefund: number; readonly damageStages: readonly number[]; readonly freeSnapSubtiles: number; readonly freeRotSteps: number;
  readonly maxSlope: number; readonly maxContainerViewers: number; readonly containerReach: number;
}
/** Engine BuildPieceDef + gameplay rules. */
export interface PieceDef extends BuildPieceDef, Visual {
  readonly placement: Placement; readonly tiered: boolean; readonly costScale: number; readonly fixedTier: number;
  readonly groundOnly: boolean; readonly ground: boolean; readonly minLevel: number; readonly needsDeck: boolean;
  readonly supportsAbove: boolean; readonly roof: boolean; readonly blocksPath: boolean; readonly opening: SocketKind | 0;
  readonly fits: SocketKind | 0; readonly door: boolean; readonly station: StationKind; readonly fired: boolean;
  readonly heat: number; readonly heatRadius: number; readonly light: boolean; readonly container: number;
  /** ADR-355: item ids this container accepts (resolved from RawPiece `accepts`). Empty = unrestricted: the
   *  container takes anything (every pre-ADR-355 piece). Non-empty = deposit of any other item fails. */
  readonly accepts: readonly number[];
  /** ADR-250: starter pieces are never skill-gated; pickup pieces refund their full cost (x hp fraction) on Demolish ("Pick up"). */
  readonly starter: boolean; readonly pickup: boolean;
  /** ADR-216: light radius in tiles (gameplay light grid AND the rendered light; 0 = legacy max(heatRadius*2, 4)). */
  readonly lightRadius: number;
  readonly privilegeRadius: number; readonly paintable: boolean; readonly variants: number; readonly spoilMul: number;
  /** Task 28: the piece's spoilMul applies only while its container holds salt (salt-preserved food storage); false = spoilMul always applies. */
  readonly saltFuel: boolean;
  /** Art skin name per variant index (`<piece>@<name>` sprite lookup); empty = unnamed. */
  readonly variantNames: readonly string[];
  /** ADR-112 build-menu category (structure|crafting|defense|furniture|lighting|decor|plants|wall|rugs|outdoor). */
  readonly category: string;
  /** Fuel efficiency: each fuel item burns fuelSeconds x fuelMul here (1 = campfire). */
  readonly fuelMul: number;
  /** Trade stall: listing slots (= stock Container slots) and whether only a clan may own it. null = not a stall. */
  readonly stall: { readonly listings: number; readonly clanOnly: boolean } | null;
  /** Feature data (windsock, contact damage, alarm, gate breach, clan lock, sight bonus); {} when none. */
  readonly features: PieceFeatures;
  /** Modular set (ADR-104). rotSteps: rotation steps (0 = placement default: 4, free freeRotSteps, tri 12). */
  readonly rotSteps: number;
  /** ADR-162: small decor can sit on a surface piece; surfaceHeight > 0 = flat top (world z above its level) that holds small decor. */
  readonly small: boolean; readonly surfaceHeight: number;
  /** Snap hint for free pieces: "" (sub-tile grid) or "vertex" (tile corners, corner pieces). */
  readonly snap: "" | "vertex";
  /** ADR-420: water this piece must stand in ("" = land rules; "deep" = every footprint tile deep water, "any" = any water). */
  readonly requiresWater: "" | "deep" | "any";
  /** Ground slope tolerance override (raised/stilted foundations); -1 = building.maxSlope. */
  readonly maxSlope: number;
  /** Lowest material tier allowed (new modular pieces: 1 = wood, no twig). */
  readonly minTier: number;
  /** ADR-211: "L" = a vertex-snapped corner wall whose two full-length arms claim the two edges of the deck corner it wraps. */
  readonly shape: "" | "L";
  /** Extra per-piece ingredients on top of the tier cost, banded to [fromTier, toTier] (ADR-634: toTier -1 = no upper bound), e.g. glass for windows. */
  readonly extraCost: readonly (ItemCount & { readonly fromTier: number; readonly toTier: number })[];
  /** Modular family for art/menus ("foundation" | "wall" | "floor" | "corner" | "roof" | ""). */
  readonly family: string;
}
export interface PieceFeatures {
  readonly windsock?: boolean;
  /** 3-tier buildable barometer / weather station: 1 = Wind Sock, 2 = Copper Barometer, 3 = Powered Barometer. */
  readonly weatherStation?: 1 | 2 | 3; readonly clanTint?: boolean; readonly clanLock?: boolean; readonly breachAt?: number; readonly sightBonus?: number;
  /** Mirror / wardrobe: players in range may re-edit their look (data/cosmetics.json wardrobeRange). */
  readonly wardrobe?: boolean;
  /** ADR-763: Crew Station — Interact opens the crew roster (manage / give orders to hired AI humans). */
  readonly crewStation?: boolean;
  /** ADR-112 wall mount: Edge piece hung on one face (rot & 2) of an existing wall; supported by (and destroyed with) it. */
  readonly mount?: boolean;
  /** Terrain face traversal, independent of a wall mounted at this edge. */
  readonly terrainLadder?: boolean;
  /** ADR-299: ground hatch over a dug shaft; use rides between the live rim and bottom. */
  readonly shaftHatch?: boolean;
  /** ADR-112 planter: placing spawns tilled soil (Crop kind 0) on the piece; crops planted there ignore the terrain tile rule. */
  readonly planter?: boolean;
  /** ADR-597/598: `powered` = the spikes / wires only bite while the piece's grid state is powered AND switched on (electric fence). */
  readonly contact?: { readonly dps: number; readonly radius: number; readonly slowMul: number; readonly slowSeconds: number; readonly powered?: boolean };
  readonly alarm?: { readonly radius: number; readonly cooldownSeconds: number };
  /** ADR-108 auto turret: shoots the nearest hostile in range every cooldownSeconds, using one `ammo` item (any listed key)
   *  from its Container per shot. igniteChance > 0 = flame turret (ignites the target). */
  readonly turret?: { readonly range: number; readonly damage: number; readonly cooldownSeconds: number; readonly ammo: readonly string[]; readonly igniteChance?: number };
  /** ADR-108 one-shot trap (bear trap): springs on the first hostile within radius, damage + root (MoveSpeed x0) for rootSeconds, re-arms after rearmSeconds. */
  readonly trap?: { readonly radius: number; readonly damage: number; readonly rootSeconds: number; readonly rearmSeconds: number;
    /** Pair 2 tiered traps (optional): slow (MoveSpeed x slowMul for slowSeconds), bleed DoT, limited triggers (uses; the piece breaks after the last), alert cue, explosive blast, shock stun / slow / arc, armor pierce 0..1, powered (tesla turret needs grid power), chain (tesla arcs to this many hostiles). */
    readonly slowMul?: number; readonly slowSeconds?: number; readonly bleedSeconds?: number; readonly bleedDps?: number; readonly uses?: number; readonly alert?: boolean;
    readonly blastRadius?: number; readonly blastDamage?: number; readonly blastStructure?: number; readonly shockStun?: number; readonly shockSlow?: number; readonly shockArc?: number; readonly armorPierce?: number; readonly powered?: boolean; readonly chain?: number };
  /** ADR-784 snare: holds the first wild animal of a listed kind that wanders within radius
   *  (MoveSpeed x0, refreshed while held) until it dies or the snare is removed. No damage —
   *  the catch is taken alive, unlike the bear trap's hostile-only bite. */
  readonly snare?: { readonly radius: number; readonly kinds: readonly string[] };
  /** ADR-784 bait pile: wild animals of the listed kinds walk to it on their think tick
   *  (within radius) and eat it, destroying the piece. */
  readonly bait?: { readonly radius: number; readonly kinds: readonly string[] };
  /** ADR-597 (data/placeables.json): rain collector - sips held (Well component) and drawn with an empty water container. */
  readonly waterStore?: { readonly capacity: number };
  /** ADR-597/598: crops on this planter ignore winter dormancy and frost (cold frame). */
  readonly coldFrame?: boolean;
  /** ADR-597/598: powered irrigation - waters crops within placeables.json sprinkler.radius while it has water. */
  readonly sprinkler?: boolean;
  /** ADR-597/598: motion sensor / tripwire - a hostile inside radius fires the alarm (RaidAlarm) and rings the piece. */
  readonly sensor?: { readonly radius: number };
  /** ADR-597/598: poultry house - tame fowl nearby lay into its container faster. */
  readonly poultryNest?: boolean;
  /** ADR-597/598: door that opens for its tribe while powered. */
  readonly autoDoor?: boolean;
  /** ADR-608: a powered gate — while powered it swings on its motor (the `<key>_swing_powered` art) and
   *  auto-closes after `autoCloseSeconds`; unpowered it opens by hand (the plain `<key>_swing` art). */
  readonly poweredGate?: { readonly autoCloseSeconds: number };
  /** Flood-blocking barrier (sandbag): impermeable to storm/seasonal floods, reclaims flooded tiles on place, and displays wet/flood-bracing art beside active flood water. */
  readonly floodBarrier?: boolean;
}
/** ADR-108 light behaviour of a zombie kind (zombies.json `light`). Absent = avoids lit areas at night. */
export interface ZombieLightDef { readonly ignoresLight: boolean; readonly targetsLights: boolean; readonly seekRange: number; readonly snuffDamage: number; readonly extinguishChance: number }
/** ADR-108 night light avoidance tuning (zombies.json `lightAvoid`). */
export interface LightAvoidTuning { readonly phases: readonly ("night" | "dawn" | "day" | "dusk")[]; readonly gridCell: number; readonly rebuildTicks: number; readonly edgeMargin: number; readonly paceSeconds: number; readonly headlightRadius: number; readonly minRadius: number }
export interface ZombieDef extends Visual {
  readonly id: number; readonly key: string; readonly hp: number; readonly speed: number; readonly damage: number; readonly structureDamage: number;
  readonly attackRange: number; readonly attackCooldownSeconds: number; readonly sightRange: number; readonly hearingMul: number; readonly variants: number;
  /** ADR-108: render tint (rgb 0..1) for visually distinct kinds; light behaviour (absent = light-shy). */
  readonly tint?: readonly [number, number, number]; readonly light?: ZombieLightDef;
  /** ADR-226: spawns only when a human player within levelRadius (default 64) has a skill tree at >= this level. */
  readonly minPlayerLevel?: number; readonly levelRadius?: number;
}
export const DEFAULT_LIGHT_AVOID: LightAvoidTuning = { phases: ["night", "dusk"], gridCell: 8, rebuildTicks: 10, edgeMargin: 0.75, paceSeconds: 3, headlightRadius: 9, minRadius: 2 };
export type PhaseTable<T> = { readonly night: T; readonly dawn: T; readonly day: T; readonly dusk: T };
export interface SpawnTuning {
  readonly checkSeconds: number; readonly ratePerMinute: PhaseTable<number>; readonly cap: PhaseTable<number>; readonly capRadius: number;
  readonly minDistance: number; readonly maxDistance: number; readonly noiseRateMul: number; readonly weights: PhaseTable<readonly number[]>;
}
export interface AiTuning {
  readonly thinkTicks: number; readonly repathTicks: number; readonly maxSearchRadius: number; readonly maxExpandedNodes: number;
  readonly breakCostMul: number; readonly wanderRadius: number; readonly loseTargetMul: number; readonly investigateSeconds: number;
  /** ADR-194 aggression window (time-of-day fractions) + per-zombie stagger; calm zombies retaliate for retaliateSeconds. */ readonly aggroStartT: number; readonly aggroEndT: number; readonly aggroStaggerT: number; readonly retaliateSeconds: number; readonly despawnDistance: number; readonly corpseSeconds: number;
  /** Task 15: max chase distance from a zombie's spawn anchor (homeX/homeY), in tiles. Beyond it a chasing zombie gives up and wanders (horde members and light/structure chasing are exempt). */
  readonly chaseLimitTiles: number;
  /** ADR-461: moon boldness — sight range multiplier at full moon (sight x(1 + moonSightMul) at full moon, x1 at new moon). */
  readonly moonSightMul: number;
  /** ADR-487: fog that blinds — sight-range multiplier per weather kind (sight x fog in Fog, x blizzard in Blizzard, x1 otherwise). */
  readonly sightFogMul: { readonly fog: number; readonly blizzard: number };
  /** ADR-486: smell — a zombie investigates a smell whose sampled contribution reaches `threshold`
   * (see strongestSmell in combat/zombies.ts). One radius/strength pair per source: carcass is the
   * strongest and shortest, fire the widest, carried rot and a fresh kill's loot bag in between.
   * ADR-537: `meat` — a ground loot bag holding uncooked meat smells as strongly as a carcass;
   * carried meat never smells (the Inventory branch of the spoilage pass only ever attaches rot). */
  readonly smell: { readonly threshold: number; readonly carcass: SmellSpec; readonly rot: SmellSpec; readonly kill: SmellSpec; readonly fire: SmellSpec; readonly meat: SmellSpec };
}

/** ADR-486: one smell source's field shape — radius in tiles, strength at the source (linear falloff). */
export interface SmellSpec { readonly radius: number; readonly strength: number }
export interface NoiseTuning { readonly gather: number; readonly build: number; readonly attack: number; readonly structureHit: number; readonly door: number; readonly walk: number; readonly sprint: number; readonly swim: number; readonly decayPerSec: number }
export interface WorldgenBand { readonly max: number; readonly tile: number; readonly nodes: readonly number[]; readonly nodeChance: number; readonly temp: number; readonly humidity: number }
export interface WorldgenDef { readonly bands: readonly WorldgenBand[]; readonly unbuildableTiles: ReadonlySet<number>; readonly unwalkableTiles: ReadonlySet<number>; /** ADR-500: per-deep-water-tile chance a sunken cache is scattered (generator placement exception). */ readonly sunkenCacheChance: number }

export interface MovementTuning { readonly walkSpeed: number; readonly sprintMul: number; readonly encumberedFrom: number; readonly encumberedMinMul: number; readonly wetSlowMul: number; readonly bodyRadius: number;
  /** ADR-212: walker stand height on a foundation deck / an upper floor (z above the level floor), step-up ease rate (z/s); ADR-511 stepCatchUp (1/s): the ease also closes this fraction of the remaining gap per second, so a walker keeps up with a 5-level stair ramp. */ readonly deckStandHeight: number; readonly floorStandHeight: number; readonly stepRate: number; readonly stepCatchUp: number;
  /** ADR-107 swimming: terrain ids players may swim in, and the speed multiplier there. */ readonly swimTiles: ReadonlySet<number>; readonly swimSpeedMul: number;
  /** ADR-489: an exhausted swimmer (zero stamina) crawls at this multiplier of swim speed in deep water. */ readonly exhaustedSwimMul: number;
  /** ADR-490: downstream push (tiles/s) a forced river gives a swimmer/wader or a paddle/motor boat. A swimmer swims ~1.45 tiles/s, so 0.3 is noticeable but fightable; a boat feels a gentle push. */ readonly riverCurrentTilesPerSec: number;
  /** ADR-181 depths: shallow water (shore band within shallowRadius tiles of land) is wadeable for everyone at wadeSpeedMul; deep water is swim-only (swimSpeedMul, no sprint). */ readonly wadeSpeedMul: number; readonly shallowRadius: number;
  /** ADR-125: tiles/s the character walk art was authored at (render playback = walkSpeed / this). */ readonly walkAnimRefSpeed: number;
  /** ADR-449 mud: wet ground (chunk wetness >= threshold) slows walking off-path by mudSlowMul; road tiles stay fast. */
  readonly mudSlowMul: number; readonly mudWetnessThreshold: number;
  /** ADR-466 snow: deep snow (chunk snow depth >= threshold, u8 units 0..255) slows walking off-path; road tiles stay fast, frozen water is exempt (already walk speed). */
  readonly snowSlowThreshold: number; readonly snowSlowMul: number; readonly snowDeepThreshold: number; readonly snowDeepMul: number }

export interface IdLock { items: Record<string, number>; resources: Record<string, number>; recipes: Record<string, number>; pieces: Record<string, number>; zombies: Record<string, number> }

export interface GameDefs {
  readonly items: ReadonlyMap<number, ItemDef>;
  readonly recipes: ReadonlyMap<number, RecipeDef>;
  readonly resources: ReadonlyMap<number, ResourceDef>;
  /** Unarmed gathering of low-tier tool nodes (resources.json bareHands, ADR-107). */
  readonly bareHands: BareHandsDef;
  /** ADR-134 depletion/regrow tuning (resources.json `depletion`). */
  readonly depletion: DepletionDef;
  readonly pieces: ReadonlyMap<number, PieceDef>;
  readonly pieceRegistry: BuildPieceRegistry;
  readonly tiers: readonly TierDef[];
  readonly building: BuildingTuning;
  readonly zombies: ReadonlyMap<number, ZombieDef>;
  /** Zombie ids in data order (spawning.weights index). */
  readonly zombieKinds: readonly number[];
  /** Item id that spoiled food turns into (0 = none). */
  readonly spoiledItem: number;
  readonly spawning: SpawnTuning;
  readonly ai: AiTuning;
  readonly noise: NoiseTuning;
  /** ADR-108 night light avoidance. */ readonly lightAvoid: LightAvoidTuning;
  readonly vitals: VitalsTuning;
  /** Diseases (data/diseases.json, order-stable: the Diseases component stores index + 1). */
  readonly diseases: readonly DiseaseDef[];
  readonly diseaseTuning: DiseasesTuning;
  /** 0-based index of a disease key, or -1 when unknown. */
  diseaseIndex(key: string): number;
  /** Per-animal skill trees (data/animal_skills.json), keyed by animal kind (e.g. animal_cow). */
  readonly animalSkills: ReadonlyMap<string, AnimalSkillTree>;
  readonly animalSkillsTuning: AnimalSkillsTuning;
  animalSkillTree(kind: string): AnimalSkillTree | undefined;
  readonly environment: EnvironmentTuning;
  readonly movement: MovementTuning;
  /** ADR-493: fishing tuning (data/fishing.json). */
  readonly fishing: FishingTuning;
  readonly worldgen: WorldgenDef;
  /** Updated id lock (persist to data/ids.lock.json when it changes). */
  readonly lock: IdLock;
  /** Hashes of (key,id) tables, embedded in saves and mixed into the world schema hash. */
  readonly hashes: { readonly items: number; readonly pieces: number; readonly all: number };
  itemId(key: string): number; recipeId(key: string): number; resourceId(key: string): number; pieceId(key: string): number; zombieId(key: string): number;
  piece(key: string): PieceDef;
}

export interface FishingTuning {
  readonly biteDelaySeconds: readonly [number, number];
  readonly biteChance: number; readonly dawnDuskBonus: number; readonly dawnDuskDelayMul: number;
  readonly rainBonus: number; readonly deepWaterBonus: number; readonly deepWaterExtraFish: number;
  readonly staminaCost: number; readonly fishMin: number; readonly fishMax: number;
  /** ADR-785: the seasonal fish run — in `runSeason` (SeasonId; -1 = no run), river casts
   *  gain runBiteBonus bite chance and runExtraFish extra fish per catch. */
  readonly runSeason: number; readonly runBiteBonus: number; readonly runExtraFish: number;
  /** ADR-806: catch tables by water class (river > deep > lake). One weighted roll per bite:
   *  weight x seasons[SeasonId]; a class with no positive total yields the generic fish. */
  readonly species: { readonly lake: readonly FishSpeciesDef[]; readonly river: readonly FishSpeciesDef[]; readonly deep: readonly FishSpeciesDef[] };
  /** ADR-858: water-body size + fish stock. A body under `bodySmallMaxTiles` connected water
   *  tiles is SMALL (the flood count is bounded by `bodyMeasureCap`); a body's stock capacity
   *  is one slot per `stockTilesPerFish` measured tiles, clamped to [stockMin, stockMax];
   *  the stock regrows one fish per `stockRegrowSeconds`, computed lazily at cast time. */
  readonly bodySmallMaxTiles: number; readonly bodyMeasureCap: number;
  readonly stockTilesPerFish: number; readonly stockMin: number; readonly stockMax: number;
  readonly stockRegrowSeconds: number;
}

/** ADR-806: one catch-table row (item id resolved; seasons are per-SeasonId multipliers).
 *  ADR-858: `largeOnly` rows never roll in a SMALL water body. */
export interface FishSpeciesDef { readonly item: number; readonly weight: number; readonly seasons: readonly [number, number, number, number]; readonly largeOnly: boolean }

/** resources.json `depletion` (ADR-134): respawn delay multiplier, tree stump time, and relocation rules (tiles). */
export interface DepletionDef { respawnMul: number; stumpSeconds: number; minRadius: number; maxRadius: number; attempts: number; retrySeconds: number; maxTries: number; clearStructures: number; clearRoads: number; clearPlayers: number; clearNodes: number }
export const DEFAULT_DEPLETION: DepletionDef = { respawnMul: 1, stumpSeconds: 45, minRadius: 3, maxRadius: 12, attempts: 24, retrySeconds: 30, maxTries: 10, clearStructures: 6, clearRoads: 2, clearPlayers: 10, clearNodes: 1.5 };
/** resources.json `bareHands`: which tool nodes fists can work, and how poorly (ADR-107). */
export interface BareHandsDef { readonly maxMinTier: number; readonly tools: ReadonlySet<ToolKind>; readonly yieldMul: number; readonly minYield: number; readonly cooldownMul: number }

// ---- raw JSON shapes ----------------------------------------------------------------------------

interface RawVisual { sprite?: string }
export interface RawItem extends RawVisual { key: string; name: string; category: string; maxStack: number; weight: number; food?: FoodDef; tool?: { kind: string; tier: number }; weapon?: Omit<WeaponDef, "damageType">; fuelSeconds?: number; spoilSeconds?: number; durability?: number; tradeable?: boolean; sips?: number;
  tier?: number; family?: string; heldLight?: number; wear?: { slot: string; insulation?: number; waterproof?: number; armor?: number; carryBonus?: number; blockBonus?: number };
  boiled?: boolean; boilTo?: string; safeWater?: boolean; wellTo?: string; cures?: string[]; rawMeat?: boolean; mask?: boolean;
  /** ADR-861: per-item damage-type override (blunt|piercing|slashing|blast|fire) for items whose
   * family misleads; absent = resolved from family / tool kind (damageTypeFor). */
  damageType?: string;
  ranged?: Omit<RangedDef, "ammo" | "chargeSeconds" | "minChargeMul" | "staminaCost" | "structureMul" | "damageType" | "ignite"> & { ammo: string[]; chargeSeconds?: number; minChargeMul?: number; staminaCost?: number; structureMul?: number; ignite?: boolean };
  thrown?: Omit<ThrownDef, "damageType">; ammo?: { damageMul: number; structureMul?: number; armorPierce?: number; ignite?: boolean; recoverable?: boolean; poisonSeconds?: number; poisonDps?: number; blastRadius?: number; blastDamage?: number; blastStructureDamage?: number }; explosive?: Omit<ExplosiveDef, "ignite" | "damageType" | "mode" | "triggerRadius" | "smokeSeconds" | "stunSeconds" | "slowSeconds" | "bleedSeconds" | "bleedDps" | "empSeconds"> & { ignite?: boolean; mode?: ExplosiveMode; triggerRadius?: number; smokeSeconds?: number; stunSeconds?: number; slowSeconds?: number; bleedSeconds?: number; bleedDps?: number; empSeconds?: number } }
export interface RawRecipe { key: string; station: string; seconds: number; ingredients: { item: string; count: number }[]; output: { item: string; count: number }; skill?: { key: string; level: number }; torch?: boolean }
/** ADR-806: one raw catch-table row (item key; seasons = per-SeasonId multipliers, default all 1). */
export interface RawFishSpecies { item: string; weight: number; seasons?: number[]; largeOnly?: boolean }
export interface RawResource extends RawVisual { key: string; requiredTool: string; minTier: number; capacity: number; respawnSeconds: number; cooldownSeconds: number; staminaCost: number; bonusPerTier: number; yields: { item: string; min: number; max: number; chance: number; seasonal?: boolean }[]; oneShot?: boolean }
export interface RawWeather { kind: string; weight: number; durationSeconds: number[]; intensity: number[]; tempOffset: number; wetnessPerSec: number; thirstMul: number; staminaRegenMul: number; windSpeed?: number[]; /** ADR-867: cloud cover range [lo, hi] 0..1 (absent = the per-kind code default). */ cloud?: number[] }
export interface RawSeasonWeather { kind: string; weight: number; durationSeconds?: number[]; intensity?: number[]; tempOffset?: number; windSpeed?: number[]; /** ADR-867: cloud range override (absent = the base kind's range). */ cloud?: number[] }
export interface RawSeason { meanTemp: number; dayNightAmplitude: number; dailyVariation: number; tempRange: number[]; heatWaveRange?: number[]; weather: RawSeasonWeather[] }
export interface RawSeasons { $comment?: string; lengthDays: number; blendDays: number; startSeason?: string; bandScale?: number; summer: RawSeason; fall: RawSeason; winter: RawSeason; spring: RawSeason }
export interface RawPiece extends RawVisual {
  key: string; placement: string; layer?: number; footprint?: { w: number; h: number }; levels?: number; solid?: boolean; hp: number;
  sockets?: { x: number; y: number; z?: number; kind: number }[]; cost?: { resource: string; amount: number }[];
  tiered?: boolean; costScale?: number; tier?: number; groundOnly?: boolean; ground?: boolean; minLevel?: number; needsDeck?: boolean;
  supportsAbove?: boolean; roof?: boolean; blocksPath?: boolean; opening?: string; fits?: string; door?: boolean; station?: string;
  fired?: boolean; heat?: number; heatRadius?: number; light?: boolean; lightRadius?: number; container?: number; privilegeRadius?: number; paintable?: boolean; variants?: number; variantNames?: string[]; spoilMul?: number; saltFuel?: boolean; fuelMul?: number;
  /** ADR-355: item keys this container accepts (data/pieces.json `accepts`). Only on containers; every key must be
   *  a real item id. Absent = the container takes anything (all pre-ADR-355 pieces). */
  accepts?: string[];
  /** ADR-250: never skill-gated (pieceGates = []); pickup: Demolish refunds the full cost (x hp fraction). */
  starter?: boolean; pickup?: boolean;
  stall?: { listings: number; clanOnly?: boolean };
  features?: PieceFeatures;
  rotSteps?: number; small?: boolean; surface?: { height: number }; category?: string; snap?: "vertex"; shape?: "L"; maxSlope?: number; minTier?: number; extraCost?: { item: string; count: number; fromTier?: number; toTier?: number }[]; family?: string;
  /** ADR-420: "deep" | "any" — the piece stands in water instead of on land (placement must be "free", ground true). */
  requiresWater?: "deep" | "any";
}
export interface RawZombie extends RawVisual { key: string; hp: number; speed: number; damage: number; structureDamage: number; attackRange: number; attackCooldownSeconds: number; sightRange: number; hearingMul: number; variants: number; tint?: [number, number, number]; light?: ZombieLightDef }
export interface RawDisease { key: string; name: string; short: string; color: string; contagious?: boolean; durationSeconds: number; hpDps?: number; hungerMul?: number; thirstMul?: number; staminaDrainPerSec?: number; moveMul?: number; cure?: string | null }
export interface RawDiseases { $comment?: string; diseases: RawDisease[]; causes: DiseasesTuning["causes"]; transmission: DiseasesTuning["transmission"]; exposure: DiseasesTuning["exposure"]; bleed: DiseasesTuning["bleed"]; /** ADR-861: typed-injury rolls + animal bleed (absent in old data = defaults in the loader). */ injuries?: DiseasesTuning["injuries"]; animalBleed?: DiseasesTuning["animalBleed"] }
/** One animal skill node (data/animal_skills.json). `requires` names the previous rank in the same tree (null = no prereq). */
export type AnimalSkillEffectType = "produce" | "produceSpeed" | "fertility" | "damage" | "health" | "speed";
export interface RawAnimalSkillNode { key: string; name: string; desc: string; cost: number; requires?: string; effect: { type: AnimalSkillEffectType; value: number } }
export interface RawAnimalSkills { $comment?: string; pointsEvery: number; trees: Record<string, { nodes: RawAnimalSkillNode[] }>; xp: { base: number; growth: number; maxLevel: number; produceXp: number; feedXp: number } }
export interface AnimalSkillNode { key: string; name: string; desc: string; cost: number; requires: string | null; effect: { type: AnimalSkillEffectType; value: number } }
export interface AnimalSkillTree { kind: string; nodes: readonly AnimalSkillNode[] }
export interface AnimalSkillsTuning { pointsEvery: number; xp: { base: number; growth: number; maxLevel: number; produceXp: number; feedXp: number } }
export interface RawDefs {
  items: { items: RawItem[] };
  recipes: { recipes: RawRecipe[] };
  resources: { resources: RawResource[]; bareHands?: { maxMinTier: number; tools: string[]; yieldMul: number; minYield: number; cooldownMul: number }; depletion?: Partial<DepletionDef> & { $comment?: string } };
  vitals: VitalsTuning & { $comment?: string };
  diseases: RawDiseases;
  animalSkills: RawAnimalSkills;
  environment: Omit<EnvironmentTuning, "weather" | "seasons"> & { weather: RawWeather[]; seasons?: RawSeasons; $comment?: string };
  pieces: { pieces: RawPiece[] };
  tiers: { tiers: (Omit<TierDef, "id" | "cost" | "raid"> & { cost: { item: string; count: number }[]; raid?: Partial<RaidMuls> })[]; building: BuildingTuning };
  zombies: { zombies: RawZombie[]; spawning: SpawnTuning; ai: AiTuning; noise: NoiseTuning; lightAvoid?: LightAvoidTuning };
  movement: Omit<MovementTuning, "swimTiles" | "swimSpeedMul" | "walkAnimRefSpeed" | "wadeSpeedMul" | "shallowRadius" | "deckStandHeight" | "floorStandHeight" | "stepRate" | "stepCatchUp"> & { deckStandHeight?: number; floorStandHeight?: number; stepRate?: number; stepCatchUp?: number; $comment?: string; swimTiles?: number[]; swimSpeedMul?: number; walkAnimRefSpeed?: number; wadeSpeedMul?: number; shallowRadius?: number; exhaustedSwimMul?: number; riverCurrentTilesPerSec?: number };
  worldgen: { bands: { max: number; tile: number; nodes: string[]; nodeChance: number; temp?: number; humidity?: number }[]; unbuildableTiles: number[]; unwalkableTiles: number[]; sunkenCacheChance?: number };
  fishing: Omit<FishingTuning, "runSeason" | "runBiteBonus" | "runExtraFish" | "species"> & { runSeason?: number; runBiteBonus?: number; runExtraFish?: number; $comment?: string; species?: { lake?: RawFishSpecies[]; river?: RawFishSpecies[]; deep?: RawFishSpecies[] } };
}

export class DefsError extends Error {
  constructor(readonly issues: string[]) { super(`Invalid gameplay data:\n  - ${issues.join("\n  - ")}`); }
}

export interface LoadDefsOptions {
  lock?: Partial<IdLock>;
  /** Maps a manifest key to a numeric sprite id (e.g. AssetRegistry.ids.tryId). Unresolved -> visualId 0. */
  resolveSprite?: (key: string) => number | undefined;
}

const KEY = /^[a-z0-9_]+$/;

/** ADR-867: cloud cover ranges per kind, used only when environment data predates the `cloud`
 *  field (environment.json carries the same values; the adr867 test keeps them in step). */
export const CLOUD_RANGE_DEFAULTS: Readonly<Record<number, readonly [number, number]>> = {
  [WeatherKind.Clear]: [0.05, 0.25], [WeatherKind.Rain]: [0.9, 1], [WeatherKind.Storm]: [1, 1],
  [WeatherKind.Snow]: [0.85, 0.95], [WeatherKind.Fog]: [0.4, 0.6], [WeatherKind.Overcast]: [0.8, 0.9],
  [WeatherKind.Heat]: [0, 0.1], [WeatherKind.Blizzard]: [0.85, 0.95], [WeatherKind.Windy]: [0.25, 0.45],
  [WeatherKind.ColdSnap]: [0.1, 0.3], [WeatherKind.HeatLightning]: [0.2, 0.4],
  [WeatherKind.MediumFog]: [0.4, 0.6], [WeatherKind.HeavyFog]: [0.4, 0.6],
};

export function loadDefs(raw: RawDefs, opts: LoadDefsOptions = {}): GameDefs {
  const issues: string[] = [];
  const err = (m: string): void => { issues.push(m); };
  const lockIn = opts.lock ?? {};

  function registry(name: keyof IdLock, keys: string[], maxId = 0xffff): { reg: StableIdRegistry; lock: Record<string, number> } {
    const seen = new Set<string>();
    for (const k of keys) { if (!KEY.test(k)) err(`${name}: bad key "${k}"`); if (seen.has(k)) err(`${name}: duplicate key ${k}`); seen.add(k); }
    const reg = new StableIdRegistry(name, maxId);
    try { return { reg, lock: reg.assign(keys, lockIn[name] ?? {}) }; } catch (e) { err(String((e as Error).message)); return { reg, lock: {} }; }
  }
  const itemsR = registry("items", raw.items.items.map((i) => i.key));
  const resR = registry("resources", raw.resources.resources.map((r) => r.key));
  const recR = registry("recipes", raw.recipes.recipes.map((r) => r.key));
  const zomR = registry("zombies", raw.zombies.zombies.map((z) => z.key), 0xff);

  const visual = (key: string, sprite?: string): Visual => { const s = sprite ?? key; return { spriteKey: s, visualId: opts.resolveSprite?.(s) ?? 0 }; };
  const enumOf = <E>(map: Record<string, E>, v: string, where: string): E => {
    const r = map[v]; if (r === undefined) { err(`${where}: unknown value "${v}" (expected ${Object.keys(map).join("|")})`); return map[Object.keys(map)[0]!]!; }
    return r;
  };
  const itemRef = (key: string, where: string): number => { const id = itemsR.reg.tryId(key); if (id === undefined) { err(`${where}: unknown item "${key}"`); return 0; } return id; };
  const posInt = (n: number, where: string): void => { if (!Number.isInteger(n) || n < 1) err(`${where}: must be a positive integer (got ${n})`); };

  // diseases (parsed before items: item `cures` entries validate against these keys)
  const diseases: DiseaseDef[] = [];
  {
    const rd = raw.diseases; const where = "diseases";
    if (!rd || !Array.isArray(rd.diseases) || rd.diseases.length === 0 || rd.diseases.length > 16) err(`${where}: need 1..16 diseases (kind index fits in the u8 slot encoding; MAX_DISEASES = 8 still caps concurrent diseases per entity)`);
    const seen = new Set<string>();
    for (const d of rd?.diseases ?? []) {
      if (!KEY.test(d.key)) err(`${where}: bad key "${d.key}"`); if (seen.has(d.key)) err(`${where}: duplicate key ${d.key}`); seen.add(d.key);
      if (!(d.durationSeconds >= 0)) err(`${where}.${d.key}.durationSeconds must be >= 0`);
      if (!((d.hpDps ?? 0) >= 0) || !((d.hungerMul ?? 1) >= 1) || !((d.thirstMul ?? 1) >= 1) || !((d.staminaDrainPerSec ?? 0) >= 0)) err(`${where}.${d.key}: hpDps/staminaDrainPerSec must be >= 0, hungerMul/thirstMul >= 1`);
      if (!((d.moveMul ?? 1) > 0 && (d.moveMul ?? 1) <= 1)) err(`${where}.${d.key}.moveMul must be in (0, 1]`);
      diseases.push({ key: d.key, name: d.name, short: d.short, color: d.color, contagious: d.contagious === true, durationSeconds: d.durationSeconds, hpDps: d.hpDps ?? 0, hungerMul: d.hungerMul ?? 1, thirstMul: d.thirstMul ?? 1, staminaDrainPerSec: d.staminaDrainPerSec ?? 0, moveMul: d.moveMul ?? 1, cure: d.cure ?? null });
    }
    const chance = (v: number | undefined, name: string): void => { if (!(v !== undefined && v >= 0 && v <= 1)) err(`${where}.causes.${name} must be in [0, 1]`); };
    for (const [k, v] of Object.entries(rd?.causes ?? {})) chance(v, k);
    const bl = rd?.bleed; if (!(bl && bl.chance >= 0 && bl.chance <= 1 && bl.minDamage >= 0)) err(`${where}.bleed: need chance in [0, 1], minDamage >= 0`);
    // ADR-861: typed-injury rolls + animal bleed (absent in old data = the shipped defaults below).
    const inj = rd?.injuries;
    if (inj !== undefined) for (const k of ["bruising", "cut"] as const) { const t = inj[k]; if (!(t && t.minDamage >= 0 && t.chance >= 0 && t.chance <= 1 && t.perDamage >= 0 && t.maxChance >= t.chance && t.maxChance <= 1)) err(`${where}.injuries.${k}: need minDamage >= 0, chance in [0, 1], perDamage >= 0, maxChance in [chance, 1]`); }
    const ab = rd?.animalBleed;
    if (ab !== undefined && !(ab.dps > 0 && ab.durationSeconds > 0 && ab.minDamage >= 0)) err(`${where}.animalBleed: need dps > 0, durationSeconds > 0, minDamage >= 0`);
    const tr = rd?.transmission; if (!(tr && tr.radiusTiles > 0 && tr.contactSeconds > 0 && tr.chance >= 0 && tr.chance <= 1 && Number.isInteger(tr.scanEveryTicks) && tr.scanEveryTicks >= 1)) err(`${where}.transmission: need radiusTiles > 0, contactSeconds > 0, chance in [0, 1], scanEveryTicks >= 1`);
    const ex = rd?.exposure; if (!(ex && ex.coldSeconds > 0 && ex.heatSeconds > 0 && ex.sprintSeconds > 0 && ex.restSeconds > 0)) err(`${where}.exposure: cold/heat/sprint/rest seconds must be > 0`);
  }
  const diseaseTuning: DiseasesTuning = { causes: { ...raw.diseases.causes }, transmission: { ...raw.diseases.transmission }, exposure: { ...raw.diseases.exposure }, bleed: { chance: raw.diseases.bleed.chance, minDamage: raw.diseases.bleed.minDamage },
    injuries: raw.diseases.injuries ?? { bruising: { minDamage: 6, chance: 0.25, perDamage: 0.015, maxChance: 0.8 }, cut: { minDamage: 8, chance: 0.2, perDamage: 0.012, maxChance: 0.7 } },
    animalBleed: raw.diseases.animalBleed ?? { dps: 0.3, durationSeconds: 90, minDamage: 5 } };
  const diseaseKeys = new Set(diseases.map((d) => d.key));

  // animal skill trees (Task 15): one small tree per tameable/farmable animal kind.
  const animalSkills = new Map<string, AnimalSkillTree>(); let animalSkillsTuning: AnimalSkillsTuning = { pointsEvery: 5, xp: { base: 20, growth: 1.35, maxLevel: 20, produceXp: 2, feedXp: 1 } };
  {
    const ra = raw.animalSkills; const where = "animalSkills";
    if (!ra || !Number.isInteger(ra.pointsEvery) || ra.pointsEvery < 1) err(`${where}.pointsEvery must be a positive integer`);
    const xp = ra?.xp;
    if (!xp || !(xp.base > 0) || !(xp.growth >= 1) || !Number.isInteger(xp.maxLevel) || xp.maxLevel < 1 || xp.maxLevel > 255 || !Number.isInteger(xp.produceXp) || xp.produceXp < 0 || !Number.isInteger(xp.feedXp) || xp.feedXp < 0) err(`${where}.xp: need base > 0, growth >= 1, maxLevel 1..255, produceXp/feedXp >= 0 integers`);
    animalSkillsTuning = { pointsEvery: ra.pointsEvery, xp: { base: xp.base, growth: xp.growth, maxLevel: xp.maxLevel, produceXp: xp.produceXp, feedXp: xp.feedXp } };
    const EFFECTS: readonly string[] = ["produce", "produceSpeed", "fertility", "damage", "health", "speed"];
    for (const [kind, tree] of Object.entries(ra?.trees ?? {})) {
      if (!KEY.test(kind)) err(`${where}: bad tree kind "${kind}"`);
      const nodes = tree?.nodes ?? [];
      if (nodes.length < 1 || nodes.length > 32) err(`${where}.${kind}: need 1..32 nodes (AnimalSkills bitmask width)`);
      const seen = new Set<string>(); const out: AnimalSkillNode[] = [];
      for (const n of nodes) {
        if (!KEY.test(n.key)) err(`${where}.${kind}: bad node key "${n.key}"`); if (seen.has(n.key)) err(`${where}.${kind}: duplicate node ${n.key}`); seen.add(n.key);
        if (!Number.isInteger(n.cost) || n.cost < 1) err(`${where}.${kind}.${n.key}: cost must be a positive integer`);
        if (n.requires !== undefined && !out.some((o) => o.key === n.requires)) err(`${where}.${kind}.${n.key}: requires "${n.requires}" must be an earlier node in the same tree`);
        if (!EFFECTS.includes(n.effect?.type)) err(`${where}.${kind}.${n.key}: unknown effect type "${n.effect?.type}"`);
        if (n.effect.type === "produce") { if (!Number.isInteger(n.effect.value) || n.effect.value < 1) err(`${where}.${kind}.${n.key}: produce value must be a positive integer`); }
        else if (!(n.effect.value > 0) || (n.effect.type === "fertility" && n.effect.value >= 1)) err(`${where}.${kind}.${n.key}: effect value must be > 0 (fertility < 1)`);
        out.push({ key: n.key, name: n.name, desc: n.desc, cost: n.cost, requires: n.requires ?? null, effect: { type: n.effect.type, value: n.effect.value } });
      }
      animalSkills.set(kind, { kind, nodes: out });
    }
  }

  const items = new Map<number, ItemDef>();
  for (const r of raw.items.items) {
    const where = `item ${r.key}`;
    posInt(r.maxStack, `${where}.maxStack`); if (r.maxStack > 0xffff) err(`${where}.maxStack exceeds u16`);
    if (!(r.weight >= 0)) err(`${where}.weight must be >= 0`);
    const category = enumOf(CATEGORY, r.category, `${where}.category`);
    if (category === ItemCategory.Food && !r.food) err(`${where}: food item needs "food"`);
    if (category === ItemCategory.Tool && !r.tool) err(`${where}: tool item needs "tool"`);
    if (category === ItemCategory.Weapon && !r.weapon) err(`${where}: weapon item needs "weapon"`);
    if (r.sips && (r.maxStack !== 1 || r.durability !== r.sips)) err(`${where}: liquid containers need maxStack 1 and durability = sips`);
    if ((r.tool || r.weapon) && r.maxStack !== 1) err(`${where}: tools/weapons are non-stackable (maxStack 1)`);
    const isWear = category === ItemCategory.Clothing || category === ItemCategory.Armor;
    const handWear = !!r.wear && (r.wear.slot === "offhand" || r.wear.slot === "accessory");
    if (isWear ? !r.wear : (!!r.wear && !handWear)) err(`${where}: clothing/armor items (only) need "wear" (others may only use offhand/accessory)`);
    if ((category === ItemCategory.Ammo) !== !!r.ammo) err(`${where}: ammo items (only) need "ammo"`);
    if ((category === ItemCategory.Explosive) !== !!r.explosive) err(`${where}: explosive items (only) need "explosive"`);
    if ((r.ranged || r.thrown) && !r.weapon) err(`${where}: ranged/thrown weapons also need melee "weapon" stats`);
    if (isWear && r.maxStack !== 1) err(`${where}: wearables are non-stackable`);
    if (r.tier !== undefined && !(Number.isInteger(r.tier) && r.tier >= 0 && r.tier <= 5)) err(`${where}.tier must be 0..5`);
    if (r.wear && !((r.wear.waterproof ?? 0) >= 0 && (r.wear.waterproof ?? 0) <= 1)) err(`${where}.wear.waterproof must be 0..1`);
    if (r.ranged) { posInt(r.ranged.magazine, `${where}.ranged.magazine`); if (r.ranged.magazine > 255) err(`${where}.ranged.magazine > 255`); if (!r.ranged.ammo.length) err(`${where}.ranged.ammo empty`); }
    if (r.heldLight !== undefined && !(r.heldLight >= 0 && r.heldLight <= 12)) err(`${where}.heldLight must be 0..12 tiles`);
    if (r.boiled && r.boilTo) err(`${where}: a boiled variant cannot itself boil`);
    if (r.boilTo && !r.sips) err(`${where}.boilTo needs sips (only liquid containers boil)`);
    if (r.wellTo && !r.sips) err(`${where}.wellTo needs sips (only liquid containers draw well water)`);
    if (r.safeWater && r.boiled) err(`${where}: a well-water variant cannot also be boiled`);
    if (r.safeWater && r.wellTo) err(`${where}: a well-water variant cannot itself draw well water`);
    if (r.safeWater && !r.sips) err(`${where}.safeWater needs sips (only liquid containers hold well water)`);
    for (const c of r.cures ?? []) if (!diseaseKeys.has(c)) err(`${where}.cures: unknown disease "${c}"`);
    if (r.explosive && !(r.explosive.radius > 0 && r.explosive.fuseSeconds >= 0)) err(`${where}.explosive: radius > 0, fuseSeconds >= 0`);
    const id = itemsR.reg.tryId(r.key) ?? 0;
    const rg = r.ranged;
    // ADR-861: resolve the item's damage type once — explicit override, else family / tool kind.
    // Ammo overrides per round (ignite rounds burn); explosives are Blast, or Fire when they ignite.
    const toolKind = r.tool ? enumOf(TOOL, r.tool.kind, `${where}.tool.kind`) : ToolKind.None;
    const typeOverride = r.damageType !== undefined ? DAMAGE_TYPE_BY_KEY[r.damageType] : undefined;
    if (r.damageType !== undefined && typeOverride === undefined) err(`${where}.damageType: unknown value "${r.damageType}" (expected blunt|piercing|slashing|blast|fire)`);
    const baseType = typeOverride ?? damageTypeFor(r.family ?? "", toolKind);
    items.set(id, {
      id, key: r.key, name: r.name, category, maxStack: r.maxStack, weight: r.weight, ...visual(r.key, r.sprite),
      food: r.food ? { ...r.food } : null, tool: r.tool ? { kind: toolKind, tier: r.tool.tier } : null,
      weapon: r.weapon ? { ...r.weapon, damageType: baseType } : null, fuelSeconds: r.fuelSeconds ?? 0, spoilSeconds: r.spoilSeconds ?? 0, maxDurability: r.durability ?? (r.tool || r.weapon ? 200 : 0), tradeable: r.tradeable ?? true, sips: r.sips ?? 0,
      tier: r.tier ?? 0, family: r.family ?? "",
      wear: r.wear ? { slot: enumOf(WEAR, r.wear.slot, `${where}.wear.slot`), insulation: r.wear.insulation ?? 0, waterproof: r.wear.waterproof ?? 0, armor: r.wear.armor ?? 0, carryBonus: r.wear.carryBonus ?? 0, ...(r.wear.blockBonus ? { blockBonus: r.wear.blockBonus } : {}) } : null,
      ranged: rg ? { ammo: rg.ammo.map((k, i) => itemRef(k, `${where}.ranged.ammo[${i}]`)), damage: rg.damage, range: rg.range, magazine: rg.magazine, reloadSeconds: rg.reloadSeconds, cooldownSeconds: rg.cooldownSeconds, staminaCost: rg.staminaCost ?? 0, chargeSeconds: rg.chargeSeconds ?? 0, minChargeMul: rg.minChargeMul ?? 1, structureMul: rg.structureMul ?? 0.1, damageType: baseType, ...(rg.ignite ? { ignite: true } : {}) } : null,
      thrown: r.thrown ? { ...r.thrown, damageType: baseType } : null,
      ammo: r.ammo ? { damageMul: r.ammo.damageMul, structureMul: r.ammo.structureMul ?? 1, armorPierce: r.ammo.armorPierce ?? 0, ignite: r.ammo.ignite ?? false, recoverable: r.ammo.recoverable ?? false, damageType: typeOverride ?? (r.ammo.ignite ? DamageType.Fire : damageTypeFor(r.family ?? "", ToolKind.None)), ...(r.ammo.poisonSeconds ? { poisonSeconds: r.ammo.poisonSeconds, poisonDps: r.ammo.poisonDps ?? 4 } : {}), ...(r.ammo.blastRadius ? { blastRadius: r.ammo.blastRadius, blastDamage: r.ammo.blastDamage ?? 35, blastStructureDamage: r.ammo.blastStructureDamage ?? 100 } : {}) } : null,
      explosive: r.explosive ? { ...r.explosive, ignite: r.explosive.ignite ?? false, damageType: typeOverride ?? (r.explosive.ignite ? DamageType.Fire : DamageType.Blast), mode: r.explosive.mode ?? "fuse", triggerRadius: r.explosive.triggerRadius ?? 0, smokeSeconds: r.explosive.smokeSeconds ?? 0, stunSeconds: r.explosive.stunSeconds ?? 0, slowSeconds: r.explosive.slowSeconds ?? 0, bleedSeconds: r.explosive.bleedSeconds ?? 0, bleedDps: r.explosive.bleedDps ?? 0, empSeconds: r.explosive.empSeconds ?? 0 } : null,
      heldLight: r.heldLight ?? 0,
      boiled: r.boiled === true, boilTarget: 0, boilSource: 0, safeWater: r.safeWater === true, wellTarget: 0, wellSource: 0, cures: [...(r.cures ?? [])], rawMeat: r.rawMeat === true, mask: r.mask === true,
    });
  }

  const FUEL_AMMO_KEYS = new Set(["lamp_oil", "crude_oil"]);
  for (const d of items.values()) for (const a of d.ranged?.ammo ?? []) {
    const ad = a ? items.get(a) : undefined;
    if (ad && ad.category !== ItemCategory.Ammo && !(d.ranged?.ignite && FUEL_AMMO_KEYS.has(ad.key))) err(`item ${d.key}.ranged.ammo: ${ad.key} is not ammo`);
  }
  // boil pairs resolve after the full items table exists (boiled variants are listed after their raw form)
  for (const r of raw.items.items) {
    if (!r.boilTo) continue;
    const src = items.get(itemsR.reg.tryId(r.key) ?? 0); const tgt = items.get(itemsR.reg.tryId(r.boilTo) ?? 0);
    if (!src || !tgt) { err(`item ${r.key}.boilTo: unknown item "${r.boilTo}"`); continue; }
    if (tgt.sips !== src.sips) { err(`item ${r.key}.boilTo: sips differ (${src.sips} vs ${tgt.sips})`); continue; }
    if (!tgt.boiled) { err(`item ${r.key}.boilTo: "${r.boilTo}" is not flagged boiled`); continue; }
    items.set(src.id, { ...src, boilTarget: tgt.id });
    items.set(tgt.id, { ...tgt, boilSource: src.id });
  }
  // ADR-471: well pairs resolve the same way (well variants are listed after their raw form)
  for (const r of raw.items.items) {
    if (!r.wellTo) continue;
    const src = items.get(itemsR.reg.tryId(r.key) ?? 0); const tgt = items.get(itemsR.reg.tryId(r.wellTo) ?? 0);
    if (!src || !tgt) { err(`item ${r.key}.wellTo: unknown item "${r.wellTo}"`); continue; }
    if (tgt.sips !== src.sips) { err(`item ${r.key}.wellTo: sips differ (${src.sips} vs ${tgt.sips})`); continue; }
    if (!tgt.safeWater) { err(`item ${r.key}.wellTo: "${r.wellTo}" is not flagged safeWater`); continue; }
    items.set(src.id, { ...src, wellTarget: tgt.id });
    items.set(tgt.id, { ...tgt, wellSource: src.id });
  }
  // every disease cure must name an item that actually cures it
  for (const d of diseases) {
    if (d.cure === null) continue;
    const it = items.get(itemsR.reg.tryId(d.cure) ?? 0);
    if (!it) err(`diseases.${d.key}.cure: unknown item "${d.cure}"`);
    else if (!it.cures.includes(d.key)) err(`diseases.${d.key}.cure: item "${d.cure}" does not list "${d.key}" in cures`);
  }
  const recipes = new Map<number, RecipeDef>();
  for (const r of raw.recipes.recipes) {
    const where = `recipe ${r.key}`;
    if (!(r.seconds > 0)) err(`${where}.seconds must be > 0`);
    if (r.ingredients.length === 0) err(`${where}: needs at least one ingredient`);
    const ingredients = r.ingredients.map((g, i) => { posInt(g.count, `${where}.ingredients[${i}].count`); return { item: itemRef(g.item, `${where}.ingredients[${i}]`), count: g.count }; });
    posInt(r.output.count, `${where}.output.count`);
    if (r.skill && !(KEY.test(r.skill.key) && Number.isInteger(r.skill.level) && r.skill.level >= 1)) err(`${where}.skill needs a key and level >= 1`);
    const id = recR.reg.tryId(r.key) ?? 0;
    recipes.set(id, { id, key: r.key, station: enumOf(STATION, r.station, `${where}.station`), seconds: r.seconds, ingredients, output: { item: itemRef(r.output.item, `${where}.output`), count: r.output.count }, skill: r.skill ? { ...r.skill } : null, ...(r.torch === true ? { torch: true } : {}) });
  }

  const resources = new Map<number, ResourceDef>();
  for (const r of raw.resources.resources) {
    const where = `resource ${r.key}`;
    posInt(r.capacity, `${where}.capacity`);
    if (!(r.respawnSeconds > 0)) err(`${where}.respawnSeconds must be > 0`);
    if (!(r.cooldownSeconds >= 0)) err(`${where}.cooldownSeconds must be >= 0`);
    const yields = r.yields.map((y, i) => {
      const w = `${where}.yields[${i}]`;
      if (!(Number.isInteger(y.min) && Number.isInteger(y.max) && y.min >= 0 && y.max >= y.min)) err(`${w}: need integers 0 <= min <= max`);
      if (!(y.chance > 0 && y.chance <= 1)) err(`${w}.chance must be in (0,1]`);
      return { item: itemRef(y.item, w), min: y.min, max: y.max, chance: y.chance, seasonal: y.seasonal === true };
    });
    if (yields.length === 0) err(`${where}: needs at least one yield`);
    const id = resR.reg.tryId(r.key) ?? 0;
    resources.set(id, { id, key: r.key, ...visual(r.key, r.sprite), requiredTool: enumOf(TOOL, r.requiredTool, `${where}.requiredTool`), minTier: r.minTier, capacity: r.capacity, respawnSeconds: r.respawnSeconds, cooldownSeconds: r.cooldownSeconds, staminaCost: r.staminaCost, bonusPerTier: r.bonusPerTier, yields, oneShot: r.oneShot === true });
  }

  const env = raw.environment;
  if (!(env.dayLengthSeconds > 0)) err("environment.dayLengthSeconds must be > 0");
  if (env.footprints && !(env.footprints.bloodBelowFrac > 0 && env.footprints.bloodBelowFrac <= 1)) err("environment.footprints.bloodBelowFrac must be in (0, 1]");
  const weather: WeatherDef[] = env.weather.map((w, i) => {
    const where = `environment.weather[${i}]`;
    const pair = (a: number[], name: string): [number, number] => { if (a.length !== 2 || !(a[0]! <= a[1]!)) err(`${where}.${name} must be [min, max]`); return [a[0] ?? 0, a[1] ?? 0]; };
    const kind = enumOf(WEATHER, w.kind, `${where}.kind`);
    // ADR-867: cloud range per kind; data carries it, the code default only covers data that predates it.
    const cloud = w.cloud ? pair(w.cloud, "cloud") : CLOUD_RANGE_DEFAULTS[kind] ?? [0, 0];
    if (!(cloud[0] >= 0 && cloud[1] <= 1)) err(`${where}.cloud must be inside [0, 1]`);
    return { kind, weight: w.weight, durationSeconds: pair(w.durationSeconds, "durationSeconds"), intensity: pair(w.intensity, "intensity"), tempOffset: w.tempOffset, wetnessPerSec: w.wetnessPerSec, thirstMul: w.thirstMul, staminaRegenMul: w.staminaRegenMul, windSpeed: w.windSpeed ? pair(w.windSpeed, "windSpeed") : [0, 0], cloud };
  });
  if (!weather.some((w) => w.weight > 0)) err("environment.weather: at least one entry needs weight > 0");
  const SEASON_KEYS = ["summer", "fall", "winter", "spring"] as const;
  let seasons: SeasonsTuning | undefined;
  if (env.seasons) {
    const rs = env.seasons; const where = "environment.seasons";
    if (!(rs.lengthDays >= 0) || !(rs.blendDays >= 0) || rs.blendDays > rs.lengthDays) err(`${where}: need lengthDays >= 0 and 0 <= blendDays <= lengthDays`);
    const start = SEASON_KEYS.indexOf((rs.startSeason ?? "summer") as typeof SEASON_KEYS[number]); if (start < 0) err(`${where}.startSeason: unknown season ${rs.startSeason}`);
    const defs = SEASON_KEYS.map((key): SeasonDef => {
      const r = rs[key]; const w = `${where}.${key}`;
      if (!r) { err(`${w}: missing`); return { key, meanTemp: env.baseTemp, dayNightAmplitude: env.dayNightAmplitude, dailyVariation: 0, tempRange: [-50, 60], weather }; }
      const range: [number, number] = [r.tempRange?.[0] ?? -50, r.tempRange?.[1] ?? 60]; if (!(range[0] < range[1])) err(`${w}.tempRange must be [min, max]`);
      let heatWaveRange: [number, number] | undefined;
      if (r.heatWaveRange !== undefined) {
        heatWaveRange = [r.heatWaveRange[0] ?? 0, r.heatWaveRange[1] ?? 0];
        if (!(heatWaveRange[0] < heatWaveRange[1])) err(`${w}.heatWaveRange must be [min, max]`);
      }
      const table = r.weather.map((e, i): WeatherDef => {
        const kind = enumOf(WEATHER, e.kind, `${w}.weather[${i}].kind`); const base = weather.find((b) => b.kind === kind);
        if (!base) { err(`${w}.weather[${i}]: kind ${e.kind} has no environment.weather entry`); }
        const b = base ?? weather[0]!;
        const pair = (a: number[] | undefined, d: readonly [number, number]): [number, number] => (a && a.length === 2 && a[0]! <= a[1]! ? [a[0]!, a[1]!] : [d[0], d[1]]);
        return { ...b, kind, weight: e.weight, durationSeconds: pair(e.durationSeconds, b.durationSeconds), intensity: pair(e.intensity, b.intensity), windSpeed: pair(e.windSpeed, b.windSpeed), tempOffset: e.tempOffset ?? b.tempOffset, cloud: pair(e.cloud, b.cloud) };
      });
      if (!table.some((t) => t.weight > 0)) err(`${w}.weather: at least one entry needs weight > 0`);
      if ((key === "summer" || key === "spring") && table.some((t) => t.weight > 0 && isSnowing(t.kind))) err(`${w}.weather: snow is not allowed in ${key}`);
      if (key === "spring" && table.some((t) => t.weight > 0 && t.kind === WeatherKind.Heat)) err(`${w}.weather: heat waves are not allowed in spring`);
      if ((key === "summer" || key === "spring") && table.some((t) => t.weight > 0 && t.kind === WeatherKind.ColdSnap)) err(`${w}.weather: cold snaps are not allowed in ${key}`);
      return { key, meanTemp: r.meanTemp, dayNightAmplitude: r.dayNightAmplitude, dailyVariation: r.dailyVariation, tempRange: range, ...(heatWaveRange ? { heatWaveRange } : {}), weather: table };
    });
    seasons = { lengthDays: rs.lengthDays, blendDays: rs.blendDays, startSeason: Math.max(0, start), bandScale: rs.bandScale ?? 0.35, seasons: defs as unknown as [SeasonDef, SeasonDef, SeasonDef, SeasonDef] };
  }

  // tiers
  const tiers: TierDef[] = raw.tiers.tiers.map((t, i) => ({ id: i, key: t.key, hpMul: t.hpMul, vertLoss: t.vertLoss, horizLoss: t.horizLoss, repairMul: t.repairMul, cost: t.cost.map((c) => ({ item: itemRef(c.item, `tier ${t.key}`), count: c.count })),
    raid: { melee: t.raid?.melee ?? 1, explosive: t.raid?.explosive ?? 1, fire: t.raid?.fire ?? 1 } }));
  if (tiers.length === 0 || tiers.length > 8) err("tiers: need 1..8 tiers");

  // pieces: engine validation + gameplay extras
  let pieceRegistry: BuildPieceRegistry | undefined; let pieceLock: Record<string, number> = {};
  const pieces = new Map<number, PieceDef>();
  try {
    const engineRaw: RawBuildPiece[] = raw.pieces.pieces.map((p) => ({
      key: p.key, hp: p.hp, ...(p.footprint && { footprint: p.footprint }), ...(p.levels !== undefined && { levels: p.levels }),
      layer: p.layer ?? (p.placement === "edge" || p.placement === "opening" ? 1 : 2), solid: p.solid ?? (p.blocksPath ?? true),
      ...(p.sockets && { sockets: p.sockets }), ...(p.cost && { cost: p.cost }), sprite: p.sprite ?? p.key,
    }));
    const res = loadBuildPieces(engineRaw, {
      lock: lockIn.pieces ?? {},
      resolveResource: (k) => itemsR.reg.tryId(k),
      ...(opts.resolveSprite && { resolveSprite: opts.resolveSprite }),
    });
    pieceRegistry = res.registry; pieceLock = res.lock;
  } catch (e) { err(String((e as Error).message)); }
  if (pieceRegistry) for (const p of raw.pieces.pieces) {
    const where = `piece ${p.key}`; const base = pieceRegistry.byKey(p.key);
    const placement = enumOf(PLACEMENT, p.placement, `${where}.placement`);
    const station = enumOf(STATION, p.station ?? "none", `${where}.station`);
    if (placement === Placement.Opening && !p.fits) err(`${where}: opening piece needs "fits"`);
    if (!p.tiered && p.tier === undefined) err(`${where}: needs "tiered" or a fixed "tier"`);
    if (p.tier !== undefined && !(p.tier >= 0 && p.tier < tiers.length)) err(`${where}.tier out of range`);
    if ((p.container ?? 0) > 96) err(`${where}.container exceeds 96 slots (CONTAINER_MAX_SLOTS)`);
    if (p.variantNames && p.variantNames.length !== Math.max(1, p.variants ?? 1)) err(`${where}.variantNames must have one name per variant`);
    pieces.set(base.id, {
      ...base, ...visual(p.key, p.sprite), placement, tiered: p.tiered ?? false, costScale: p.costScale ?? 1, fixedTier: p.tier ?? 1,
      groundOnly: p.groundOnly ?? false, ground: p.ground ?? false, minLevel: p.minLevel ?? 0, needsDeck: p.needsDeck ?? false,
      supportsAbove: p.supportsAbove ?? false, roof: p.roof ?? false, blocksPath: p.blocksPath ?? false,
      opening: p.opening ? enumOf(OPENING, p.opening, `${where}.opening`) : 0, fits: p.fits ? enumOf(OPENING, p.fits, `${where}.fits`) : 0,
      door: p.door ?? false, station, fired: p.fired ?? false, heat: p.heat ?? 0, heatRadius: p.heatRadius ?? 0, light: p.light ?? false, lightRadius: p.lightRadius ?? 0,
      container: p.container ?? 0, privilegeRadius: p.privilegeRadius ?? 0, paintable: p.paintable ?? false, variants: Math.max(1, p.variants ?? 1), variantNames: p.variantNames ?? [], category: p.category ?? defaultPieceCategory(p), spoilMul: p.spoilMul ?? 1, saltFuel: p.saltFuel ?? false, fuelMul: p.fuelMul ?? 1,
      accepts: (p.accepts ?? []).map((k) => itemRef(k, `${where}.accepts`)),
      stall: p.stall ? { listings: p.stall.listings, clanOnly: p.stall.clanOnly ?? false } : null, features: p.features ?? {},
      rotSteps: p.rotSteps ?? 0, small: p.small ?? false, surfaceHeight: p.surface?.height ?? 0, snap: p.snap ?? "", shape: p.shape ?? "", maxSlope: p.maxSlope ?? -1, minTier: p.minTier ?? 0, family: p.family ?? "", starter: p.starter ?? false, pickup: p.pickup ?? false,
      requiresWater: p.requiresWater ?? "",
      extraCost: (p.extraCost ?? []).map((c) => ({ item: itemRef(c.item, where), count: c.count, fromTier: c.fromTier ?? 0, toTier: c.toTier ?? -1 })),
    });
    if (placement === Placement.Tri && (p.footprint && (p.footprint.w !== 1 || p.footprint.h !== 1))) err(`${where}: tri pieces are 1x1`);
    if (p.surface !== undefined && !(p.surface.height > 0 && p.surface.height < 1.5)) err(`${where}.surface.height must be in (0, 1.5)`);
    if (p.rotSteps !== undefined && !(Number.isInteger(p.rotSteps) && p.rotSteps >= 1 && p.rotSteps <= 16)) err(`${where}.rotSteps must be 1..16`);
    if (p.minTier !== undefined && !(p.minTier >= 0 && p.minTier < tiers.length)) err(`${where}.minTier out of range`);
    if (p.stall && (p.stall.listings !== (p.container ?? 0))) err(`${where}.stall.listings must equal container`);
    // ADR-420: water pieces stand on the surface (free placement, ground support) instead of on land.
    if (p.requiresWater !== undefined && p.requiresWater !== "deep" && p.requiresWater !== "any") err(`${where}.requiresWater must be "deep" or "any"`);
    if (p.requiresWater && p.placement !== "free") err(`${where}.requiresWater needs placement "free"`);
    if (p.requiresWater && !p.ground) err(`${where}.requiresWater needs ground true (water-surface support)`);
    // ADR-355: accepts is a container-only allow-list; each key is resolved (and validated) by itemRef above.
    if (p.accepts?.length && !(p.container ?? 0)) err(`${where}.accepts needs a container`);
    for (const a of p.features?.turret?.ammo ?? []) itemRef(a, `${where}.features.turret.ammo`);
    if (p.features?.turret && !(p.container ?? 0)) err(`${where}.features.turret needs a container (ammo)`);
  }

  const zombies = new Map<number, ZombieDef>();
  for (const z of raw.zombies.zombies) {
    if (!(z.hp > 0 && z.speed > 0 && z.attackCooldownSeconds > 0)) err(`zombie ${z.key}: hp, speed, attackCooldownSeconds must be > 0`);
    const id = zomR.reg.tryId(z.key) ?? 0;
    zombies.set(id, { ...z, id, ...visual(z.key, z.sprite), variants: Math.max(1, z.variants) });
  }
  const zk = raw.zombies.zombies.length;
  for (const ph of ["night", "dawn", "day", "dusk"] as const) if (raw.zombies.spawning.weights[ph].length !== zk) err(`zombies.spawning.weights.${ph} needs ${zk} entries`);

  const bands: WorldgenBand[] = raw.worldgen.bands.map((b, i) => ({
    max: b.max, tile: b.tile, nodeChance: b.nodeChance, temp: b.temp ?? 15, humidity: b.humidity ?? 0.5,
    nodes: b.nodes.map((k) => { const id = resR.reg.tryId(k); if (id === undefined) err(`worldgen.bands[${i}]: unknown resource "${k}"`); return id ?? 0; }),
  }));
  // ADR-500: per-deep-water-tile sunken-cache chance (0.02 = ~2 per lake; 1,287 deep tiles in the 49-chunk
  // seed-42 grid give ~26 caches). Absent = the default; outside [0, 1] is a data error.
  const sunkenCacheChance = raw.worldgen.sunkenCacheChance ?? 0.02;
  if (!(sunkenCacheChance >= 0 && sunkenCacheChance <= 1)) err("worldgen.sunkenCacheChance must be in [0, 1]");

  const spoiledItem = itemsR.reg.tryId(env.spoilage.spoiledItem); if (spoiledItem === undefined) err(`environment.spoilage.spoiledItem: unknown item "${env.spoilage.spoiledItem}"`);
  if (issues.length) throw new DefsError(issues);

  const bh = raw.resources.bareHands;
  const bareHands: BareHandsDef = bh ? { maxMinTier: bh.maxMinTier, tools: new Set(bh.tools.map((t, i) => enumOf(TOOL, t, `resources.bareHands.tools[${i}]`))), yieldMul: bh.yieldMul, minYield: bh.minYield, cooldownMul: bh.cooldownMul }
    : { maxMinTier: -1, tools: new Set(), yieldMul: 0, minYield: 0, cooldownMul: 1 };
  const { $comment: _dc, ...depRaw } = raw.resources.depletion ?? {}; const depletion: DepletionDef = { ...DEFAULT_DEPLETION, ...depRaw };
  if (!(depletion.respawnMul > 0) || !(depletion.stumpSeconds >= 0) || !(depletion.maxRadius > depletion.minRadius) || !(depletion.minRadius >= 0) || !(depletion.attempts >= 1) || !(depletion.maxTries >= 1)) err("resources.depletion: bad values");
  if (!(bareHands.yieldMul >= 0 && bareHands.yieldMul <= 1) || !(bareHands.cooldownMul >= 1)) err("resources.bareHands: yieldMul must be 0..1 and cooldownMul >= 1");
  const strip = <T extends { $comment?: string }>(o: T): Omit<T, "$comment"> => { const { $comment: _c, ...rest } = o; return rest; };
  const { weather: _w, seasons: _s, ...envRest } = strip(env);
  const lock: IdLock = { items: itemsR.lock, resources: resR.lock, recipes: recR.lock, pieces: pieceLock, zombies: zomR.lock };
  // ADR-493: fishing tuning (data/fishing.json) — a cast is a wait + a bite roll, so the numbers are all here.
  const f = raw.fishing;
  if (!f || !Array.isArray(f.biteDelaySeconds) || f.biteDelaySeconds.length !== 2 || !(f.biteDelaySeconds[0] > 0) || !(f.biteDelaySeconds[1] >= f.biteDelaySeconds[0])) err("fishing.biteDelaySeconds must be [min, max] with 0 < min <= max");
  if (!(f.biteChance > 0 && f.biteChance <= 1)) err("fishing.biteChance must be in (0, 1]");
  for (const [k, v] of [["dawnDuskBonus", f.dawnDuskBonus], ["rainBonus", f.rainBonus], ["deepWaterBonus", f.deepWaterBonus]] as const) if (!(v >= 0 && v <= 1)) err(`fishing.${k} must be in [0, 1]`);
  if (!(f.dawnDuskDelayMul > 0 && f.dawnDuskDelayMul <= 1)) err("fishing.dawnDuskDelayMul must be in (0, 1]");
  if (!Number.isInteger(f.deepWaterExtraFish) || f.deepWaterExtraFish < 0) err("fishing.deepWaterExtraFish must be a non-negative integer");
  if (!(f.staminaCost >= 0)) err("fishing.staminaCost must be >= 0");
  if (!Number.isInteger(f.fishMin) || f.fishMin < 1 || !Number.isInteger(f.fishMax) || f.fishMax < f.fishMin) err("fishing.fishMin/fishMax must be integers with 1 <= min <= max");
  if (!Number.isInteger(f.bodySmallMaxTiles) || f.bodySmallMaxTiles < 1) err("fishing.bodySmallMaxTiles must be a positive integer");
  if (!Number.isInteger(f.bodyMeasureCap) || f.bodyMeasureCap < f.bodySmallMaxTiles) err("fishing.bodyMeasureCap must be an integer >= bodySmallMaxTiles (the class must be decidable below the cap)");
  if (!Number.isInteger(f.stockTilesPerFish) || f.stockTilesPerFish < 1) err("fishing.stockTilesPerFish must be a positive integer");
  if (!Number.isInteger(f.stockMin) || f.stockMin < 0 || !Number.isInteger(f.stockMax) || f.stockMax < f.stockMin) err("fishing.stockMin/stockMax must be integers with 0 <= min <= max");
  if (!(f.stockRegrowSeconds > 0)) err("fishing.stockRegrowSeconds must be > 0");
  const lookup = (r: StableIdRegistry) => (key: string): number => r.id(key);
  const pieceHash = pieceRegistry!.hash;
  const diseaseHash = fnv1a(diseases.map((d) => d.key).join(";"));
  const all = [itemsR.reg.hash, resR.reg.hash, recR.reg.hash, pieceHash, zomR.reg.hash, diseaseHash].reduce((h, x) => fnv1a(`${x};`, h), 0x811c9dc5);
  return {
    items, recipes, resources, pieces, pieceRegistry: pieceRegistry!, tiers, building: { ...raw.tiers.building }, zombies,
    diseases, diseaseTuning, diseaseIndex: (key: string): number => diseases.findIndex((d) => d.key === key),
    animalSkills, animalSkillsTuning, animalSkillTree: (kind: string): AnimalSkillTree | undefined => animalSkills.get(kind),
    zombieKinds: raw.zombies.zombies.map((z) => zomR.reg.id(z.key)), spoiledItem: spoiledItem ?? 0,
    spawning: raw.zombies.spawning, ai: raw.zombies.ai, noise: raw.zombies.noise, lightAvoid: raw.zombies.lightAvoid ?? DEFAULT_LIGHT_AVOID,
    vitals: strip(raw.vitals), environment: { ...envRest, weather, ...(seasons ? { seasons } : {}) }, movement: { ...strip(raw.movement), deckStandHeight: raw.movement.deckStandHeight ?? 0.75, floorStandHeight: raw.movement.floorStandHeight ?? 0.3125, stepRate: raw.movement.stepRate ?? 6, stepCatchUp: raw.movement.stepCatchUp ?? 8, swimTiles: new Set(raw.movement.swimTiles ?? []), swimSpeedMul: raw.movement.swimSpeedMul ?? 1, wadeSpeedMul: raw.movement.wadeSpeedMul ?? 1, shallowRadius: raw.movement.shallowRadius ?? 2, exhaustedSwimMul: raw.movement.exhaustedSwimMul ?? 0.5, riverCurrentTilesPerSec: raw.movement.riverCurrentTilesPerSec ?? 0.3, walkAnimRefSpeed: raw.movement.walkAnimRefSpeed ?? raw.movement.walkSpeed },
    fishing: { ...strip(raw.fishing), runSeason: raw.fishing.runSeason ?? -1, runBiteBonus: raw.fishing.runBiteBonus ?? 0, runExtraFish: raw.fishing.runExtraFish ?? 0, species: (() => {
      // ADR-806: resolve the catch tables (item keys -> ids) with the same strictness as the
      // rest of the loader; an absent table is an empty one (the catch falls back to fish).
      const table = (rows: RawFishSpecies[] | undefined, where: string): FishSpeciesDef[] => (rows ?? []).map((r, i) => {
        if (!(r.weight > 0)) err(`${where}[${i}].weight must be > 0`);
        const seasons = r.seasons ?? [1, 1, 1, 1];
        if (seasons.length !== 4 || seasons.some((s) => !(s >= 0))) err(`${where}[${i}].seasons must be 4 non-negative multipliers`);
        return { item: itemRef(r.item, `${where}[${i}]`), weight: r.weight, seasons: seasons as [number, number, number, number], largeOnly: r.largeOnly === true };
      });
      const sp = raw.fishing.species;
      return { lake: table(sp?.lake, "fishing.species.lake"), river: table(sp?.river, "fishing.species.river"), deep: table(sp?.deep, "fishing.species.deep") };
    })() },
    worldgen: { bands, unbuildableTiles: new Set(raw.worldgen.unbuildableTiles), unwalkableTiles: new Set(raw.worldgen.unwalkableTiles), sunkenCacheChance },
    lock, hashes: { items: itemsR.reg.hash, pieces: pieceHash, all }, bareHands, depletion,
    itemId: lookup(itemsR.reg), recipeId: lookup(recR.reg), resourceId: lookup(resR.reg), zombieId: lookup(zomR.reg),
    pieceId: (key) => pieceRegistry!.byKey(key).id,
    piece: (key) => pieces.get(pieceRegistry!.byKey(key).id)!,
  };
}

/** Seconds -> whole ticks (at least 1) for the fixed dt the system was called with. */
export const secondsToTicks = (seconds: number, dt: number): number => Math.max(1, Math.ceil(seconds / dt - 1e-9));

/** All manifest keys gameplay references (for Art & Assets). */
export function manifestKeys(defs: GameDefs): { items: string[]; resources: string[]; pieces: string[]; zombies: string[] } {
  const k = <T extends Visual>(m: ReadonlyMap<number, T>) => [...m.values()].map((d) => d.spriteKey);
  return { items: k(defs.items), resources: k(defs.resources), pieces: k(defs.pieces), zombies: k(defs.zombies) };
}

/** ADR-355: does this piece's container accept `item`? An empty accepts list = unrestricted (any item). */
export const pieceAccepts = (def: PieceDef | undefined, item: number): boolean => !def || !def.accepts.length || def.accepts.includes(item);

/** ADR-112: build-menu category when pieces.json omits one. */
export function defaultPieceCategory(p: { layer?: number; station?: string; placement?: string; fired?: boolean; light?: boolean }): string {
  if (p.station) return "crafting";
  if ((p.layer ?? 1) >= 2) return p.light ? "lighting" : (p.layer ?? 0) >= 3 ? "decor" : "furniture";
  return "structure";
}
