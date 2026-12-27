/**
 * ADR-362: in-game guide — content model (data + loader).
 *
 * The guide's content lives in `data/guide.json`: 15 sections, one per game system, each with an id,
 * title, an icon reference (a key only — ADR-364 wires the art) and body items. Body items are one of:
 * - `{ text }` — short prose. Prose never carries a number: every duration, temperature, damage, cost or
 *   stat is a `{ fact, label, format }` entry instead, so the guide cannot drift from the game.
 * - `{ fact, label, format }` — a number rendered from the same data files and named constants the game
 *   itself reads. `resolveGuideFact` looks the path up in the registry below; an unknown path is a
 *   validation error, never a silent blank.
 * - `{ keys, label, action? | actions?, verify? }` — a controls row. `verify: "profile"` rows are checked
 *   against `packages/input/profiles/keyboardMouse.json` by the ADR-362 tests; the one `"client-menu"`
 *   row (the character-sheet hotkey) is checked against `apps/client/src/game-menus.ts`.
 * - `{ image, caption }` — an action image (ADR-364). `image` is an id in the client registry
 *   (`apps/client/src/task364-art.ts`, `GUIDE_ACTION_IMAGES`); the registry composes it from the game's own
 *   sprites and runtime-painted art, so the guide never invents art. The caption is prose: no digits.
 *
 * ADR-363 (UI) renders sections through `resolvedGuideSection`, which returns the same shape with every
 * fact already resolved to a display string. ADR-364 resolves the icon keys to art.
 */
import { DEFAULT_TICK_HZ } from "@engine/core";
import { REGION_SIZE } from "@engine/world";
import guideRaw from "../data/guide.json";
import farmingRaw from "../data/farming.json";
import petsRaw from "../data/pets.json";
import skillsRaw from "../data/skills.json";
import pvpRaw from "../data/pvp.json";
import dungRaw from "../data/dung.json";
import defenceRaw from "../data/ai_defence.json";
import journeyRaw from "../data/ai_journey.json";
import ropeRaw from "../data/rope.json";
import economyRaw from "../data/economy.json";
import fireRaw from "../data/fire.json";
import inputRaw from "../data/input.json";
import piecesRaw from "../data/pieces.json";
import powerRaw from "../data/power.json";
import floodRaw from "../data/flood.json";
import recipesRaw from "../data/recipes.json";
import itemsRaw from "../data/items.json";
import stanceRaw from "../data/stance.json";
import roadsRaw from "../data/roads.json";
import fishingRaw from "../data/fishing.json";
import movementRaw from "../data/movement.json";
import aiRaw from "../data/ai.json";
import zombiesRaw from "../data/zombies.json";
import { AUTO_SPRINT_SECONDS } from "./systems/auto-sprint.js";
import { QUALITY_DAMAGE_MUL, QUALITY_GEAR_MUL } from "./quality.js";
import { TERRAIN } from "./terrain_depth.js";
import { INVENTORY_SLOTS, PACK_SLOTS } from "./components.js";
import { defaultDefs } from "./data.js";
import { StationKind, WeatherKind } from "./defs.js";
import { CARE_CURE_SECONDS, FLU_AFTER_SECONDS, diseaseIcon } from "./diseases.js";
import { temperatureTier, wetnessStage } from "./exposure-stages.js";
import { FROST_KILL_F, LATE_FALL_DAYS } from "./farming.js";
import { MOUNT_SPECIES, MOUNT_TUNING, SADDLES, mountSpeciesOfKey } from "./mount_defs.js";
import { RAMP_MAX_DELTA, RAMP_MAX_EDITS } from "./ramp.js";
import { WANTED_ITEM_KEYS } from "./recruitment.js";
import { SAFE_SPAWN_RADIUS } from "./spawn_points.js";
import { FIRE_HEAT_MAX_C, FIRE_HEAT_TAU_S, FREEZING_C, WET_INSULATION_LOSS } from "./systems/environment.js";
import { FORECAST_OFFSETS_HOURS } from "./barometer.js";
import { SALT_CONSUME_TICKS } from "./systems/spoilage.js";
import { drawnSpeedCap, storageCapacity, VEHICLE_DEFS, vehicleDef, vehicleDefId } from "./vehicles.js";

// ---- content model ----------------------------------------------------------------------------------

/** Icon reference: a key only. The kind tells ADR-364 which table to resolve it against. */
export type GuideIconRef = `item:${string}` | `piece:${string}` | `vehicle:${string}` | `mount:${string}` | `pet:${string}`;

export type GuideFactFormat =
  | "duration" | "seconds" | "number" | "count" | "percent" | "multiplier"
  | "tempF" | "fahrenheit" | "tempRangeF" | "tempDelta" | "item" | "items" | "cost" | "text"
  | "tiles" | "slots" | "speed" | "durationRange";

export interface GuideFactItem { readonly fact: string; readonly label: string; readonly format: GuideFactFormat }
export interface GuideTextItem { readonly text: string }
export interface GuideKeysItem {
  readonly keys: readonly string[];
  readonly label: string;
  /** Input action(s) this row documents; the ADR-362 tests pin them to the default profile. */
  readonly action?: string;
  readonly actions?: readonly string[];
  /** "profile" (default): checked against packages/input/profiles/keyboardMouse.json. "client-menu":
   *  checked against the menu hotkeys in apps/client/src/game-menus.ts. */
  readonly verify?: "profile" | "client-menu";
}
/** An action image (ADR-364): `image` is an id in the client's GUIDE_ACTION_IMAGES registry; `caption`
 *  is prose (no digits), shown under the composed picture. */
export interface GuideImageItem { readonly image: string; readonly caption: string }
/** ADR-871: a compact Bestiary creature card backed by live stats from zombies.json / ai.json. */
export interface GuideCreatureItem {
  readonly creature: string;
  readonly name: string;
  readonly category: "Zombie" | "Predator" | "Defensive" | "Prey";
  readonly icon: GuideIconRef;
  readonly summary: string;
  readonly tip: string;
}
export type GuideItem = GuideTextItem | GuideFactItem | GuideKeysItem | GuideImageItem | GuideCreatureItem;
export interface GuideSection {
  readonly id: string;
  readonly title: string;
  readonly icon: GuideIconRef;
  readonly intro: string;
  readonly items: readonly GuideItem[];
  /** ADR-870: two or three short plain-English lines shown in the "At a glance" card. Prose: no digits. */
  readonly glance?: readonly string[];
  /** ADR-870: one short plain-English tip shown in the chapter's tip callout. Prose: no digits. */
  readonly tip?: string;
  /** ADR-870: ids of related chapters, rendered as "See also" jump links. */
  readonly related?: readonly string[];
}

/** ADR-870: one button in the "Start here" quick-start strip. */
export interface GuideQuickStart {
  readonly label: string;
  readonly section: string;
  readonly icon: GuideIconRef;
}

/** A section with every fact resolved to its display string, ready for ADR-363 to render. */
export type ResolvedGuideItem =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "fact"; readonly label: string; readonly value: string; readonly icon: GuideRowIcon | undefined }
  | { readonly kind: "keys"; readonly keys: readonly string[]; readonly label: string; readonly action?: string; readonly actions?: readonly string[]; readonly verify?: "profile" | "client-menu" }
  | { readonly kind: "image"; readonly image: string; readonly caption: string }
  | {
      readonly kind: "creature";
      readonly key: string;
      readonly name: string;
      readonly category: GuideCreatureItem["category"];
      readonly icon: GuideIconRef;
      readonly stats: readonly { readonly label: string; readonly value: string }[];
      readonly summary: string;
      readonly tip: string;
    };

/**
 * ADR-387: the icon a fact row shows before its label — the row's subject, never invented art.
 * Three shapes, rendered by the client: `guide` is a GuideIconRef (a `[data-icon]` span via
 * guideIconKey, the same hook section icons use); `condition` is a diseaseIcon() result (the HUD's
 * own status art, rendered via conditionIconImg — the broken-leg UI-atlas key or an ic_ file);
 * `file` is one of the game's embedded ic_ icons (rendered via iconImg).
 *
 * Derivation, in order — the first rule that matches wins:
 * 1. `diseases.<key>.durationSeconds|cure` -> the disease's own status icon (diseaseIcon): the
 *    broken-leg art for broken_leg, the infected art for wound_infection, the snowflake for a cold,
 *    the thermometer for the flu, the generic health icon for the rest. The same icon the HUD
 *    disease chips show for that condition — so the guide and the HUD agree about what ails you.
 * 2. `animals.treats.<species>` -> pet:<species> (the pet the row is about); `mounts.<species>.*`
 *    -> mount:<species> (the horse's walk/gallop rows).
 * 3. format "item" (and not a disease row) -> item:<the resolved item key> (the harness, the coin).
 * 4. the explicit map below, one row at a time: the piece the row is about (claim totem, campfire,
 *    ore/crop/salt stores, stalls, feeding trough), the item the row is about (fur coat/hat, salt,
 *    rope), or an ic_ file icon where that icon IS the row's subject (the backpack for the inventory
 *    rows, the fire for the fire rows, the snowflake/thermometer for the freezing/heat rows, the
 *    plant for the crops row, the HUD season icons for the season rows).
 * Anything else has no icon: aggregate counts, durations, zombie rates, seasons lengths and the
 * like describe a number, not a thing with art — and controls rows describe keybindings, prose
 * describes nothing picturable. A row with no icon renders text-only, never a placeholder, and the
 * gaps are listed in the ADR-387 report (pet cat/fox/owl have no CSS rule yet; fox/owl have no
 * pet atlas at all; spring has no HUD season icon).
 */
export type GuideRowIcon =
  | { readonly kind: "guide"; readonly key: GuideIconRef }
  | { readonly kind: "condition"; readonly icon: string }
  | { readonly kind: "file"; readonly file: string };

const guide = (key: GuideIconRef): GuideRowIcon => ({ kind: "guide", key });
const file = (fileName: string): GuideRowIcon => ({ kind: "file", file: fileName });

/** One-off fact paths whose icon is a single named thing (see guideFactIcon). */
const FACT_ICONS: Readonly<Record<string, GuideRowIcon>> = {
  // the item the row is about
  "temperature.furCoatInsulation": guide("item:fur_coat"),
  // ADR-870
  "weather.windsockCost": guide("piece:windsock"),
  "weather.copperBarometerCost": guide("piece:barometer_copper"),
  "weather.poweredBarometerCost": guide("piece:barometer_powered"),
  "weather.poweredBarometerWatts": guide("piece:barometer_powered"),
  "flood.sandbagsPerCraft": guide("item:sandbag"),
  "flood.sandbagHp": guide("piece:sandbag"),
  "power.generatorFuelWatts": guide("piece:generator_fuel"),
  "power.solarPanelWatts": guide("piece:solar_panel"),
  "power.windTurbineWatts": guide("piece:wind_turbine"),
  "power.batteryLargeStore": guide("piece:battery_large"),
  "power.pylonReachTiles": guide("piece:power_pylon"),
  "power.electricFurnaceWatts": guide("piece:electric_furnace"),
  "food.jerkySpoilSeconds": guide("item:jerky"),
  "temperature.furHatInsulation": guide("item:fur_hat"),
  "food.saltConsumeSeconds": guide("item:salt"),
  "animals.ropeAttachRangeTiles": guide("item:rope"),
  "animals.ropeBreakDistanceTiles": guide("item:rope"),
  // the piece the row is about
  "cooking.campfireRecipeCount": guide("piece:campfire"),
  "building.claimCost": guide("piece:claim_totem"),
  "building.claimRadiusTiles": guide("piece:claim_totem"),
  "building.dockCost": guide("piece:dock"),
  "building.shipyardCost": guide("piece:shipyard"),
  "animals.troughRangeTiles": guide("piece:feeding_trough"),
  "storage.oreAccepts": guide("piece:ore_store"),
  "storage.cropAcceptsCount": guide("piece:crop_store"),
  "storage.saltBarrelMul": guide("piece:salt_barrel"),
  "storage.curingBoxMul": guide("piece:curing_box"),
  "storage.coldStoreMul": guide("piece:cold_store"),
  "trade.stallBlanketListings": guide("piece:stall_blanket"),
  "trade.stallCartListings": guide("piece:stall_cart"),
  "trade.stallBoothListings": guide("piece:stall_booth"),
  "trade.stallPavilionListings": guide("piece:clan_pavilion"),
  "trade.stallCounterListings": guide("piece:market_counter"),
  // the vehicle the row is about (ADR-361 runtime-painted kit icons)
  "vehicles.chariotGallopCap": guide("vehicle:chariot"),
  "vehicles.wagonLargeGallopCap": guide("vehicle:wagon_large"),
  "vehicles.carriageSeats": guide("vehicle:carriage"),
  "vehicles.wagonLargeStorageSlots": guide("vehicle:wagon_large"),
  // an ic_ file icon that IS the row's subject (the game's own embedded icons, Task 25)
  "inventory.packSlots": file("ic_backpack.png"),
  "inventory.hotbarSlots": file("ic_backpack.png"),
  "inventory.totalSlots": file("ic_backpack.png"),
  "farming.plantableCount": file("ic_plant.png"),
  "temperature.bodyFreezingC": file("ic_snowflake.png"),
  "temperature.bodyOverheatingC": file("ic_temp.png"),
  "temperature.freezingC": file("ic_snowflake.png"),
  "temperature.fireHeatMaxC": file("ic_fire.png"),
  "temperature.fireHeatTauSeconds": file("ic_fire.png"),
  "food.frozenBelowC": file("ic_snowflake.png"),
  "combat.fireDps": file("ic_fire.png"),
  "combat.fireSpreadChance": file("ic_fire.png"),
  "combat.fireSpreadRadiusTiles": file("ic_fire.png"),
  "seasons.summer.tempRange": file("ic_sun.png"),
  "seasons.summer.heatWaveRange": file("ic_sun.png"),
  "seasons.fall.tempRange": file("ic_leaf.png"),
  "seasons.winter.tempRange": file("ic_snowflake.png"),
  "seasons.spring.tempRange": file("ic_blossom.png"), // ADR-400: Art's dedicated spring icon (5f1ccfa1)
};

/** The icon for one fact row, or undefined when the row describes no thing with art. */
export function guideFactIcon(fact: string, format: GuideFactFormat): GuideRowIcon | undefined {
  const disease = /^diseases\.([a-z_]+)\.(durationSeconds|cure)$/.exec(fact);
  if (disease) return { kind: "condition", icon: diseaseIcon(disease[1]!) };
  const treats = /^animals\.treats\.([a-z_]+)$/.exec(fact);
  if (treats) return guide(`pet:${treats[1]}` as GuideIconRef);
  const mount = /^mounts\.([a-z_]+)\./.exec(fact);
  if (mount) return guide(`mount:${mount[1]}` as GuideIconRef);
  if (format === "item") {
    const raw = GUIDE_FACTS[fact]?.();
    if (typeof raw === "string" && raw) return guide(`item:${raw}` as GuideIconRef);
    return undefined;
  }
  return FACT_ICONS[fact];
}
export interface ResolvedGuideSection {
  readonly id: string;
  readonly title: string;
  readonly icon: GuideIconRef;
  readonly intro: string;
  readonly items: readonly ResolvedGuideItem[];
  readonly glance: readonly string[];
  readonly tip: string | undefined;
  readonly related: readonly string[];
}

// ---- raw JSON shapes (narrow: only the fields the fact registry reads) -------------------------------

interface RawPiece { readonly key: string; readonly container?: number; readonly spoilMul?: number; readonly privilegeRadius?: number; readonly accepts?: readonly string[]; readonly stall?: { readonly listings: number }; readonly cost?: readonly { readonly resource: string; readonly amount: number }[] }
interface RawPetSpecies { readonly key: string; readonly treats: Record<string, string> }

const pieces = (piecesRaw as unknown as { pieces: RawPiece[] }).pieces;
const pieceByKey = (key: string): RawPiece | undefined => pieces.find((p) => p.key === key);
const pets = (petsRaw as unknown as { species: RawPetSpecies[] }).species;
const farming = farmingRaw as unknown as {
  readonly plantables: readonly { readonly growSeconds: number }[];
  readonly wateredSeconds: number; readonly fertilizerSeconds: number; readonly fertilizerMul: number;
  readonly unwateredMul: number; readonly dungFertilizerSeconds: number; readonly plantReach: number; readonly waterRadius: number;
};
const pvp = pvpRaw as unknown as {
  readonly bagOwnerOnlySeconds: number; readonly respawnSeconds: number; readonly respawnHealthFrac: number;
  readonly combatTagSeconds: number; readonly guestSafeSeconds: number;
  readonly despawn: { readonly deathBagSeconds: number; readonly droppedSeconds: number };
};
const dung = dungRaw as unknown as { readonly despawnSeconds: number; readonly perDay: number };
const defence = defenceRaw as unknown as { readonly maxTurrets: number; readonly maxWire: number };
const journey = journeyRaw as unknown as { readonly longTripTiles: number; readonly minPrepTiles: number };
const rope = ropeRaw as unknown as { readonly tuning: { readonly attachRange: number; readonly breakDistance: number } };
const economy = economyRaw as unknown as { readonly currency: string; readonly stallNameMax: number; readonly tillSlots: number; readonly ledgerSize: number };
const fire = fireRaw as unknown as { readonly dps: number; readonly spreadRadius: number; readonly spreadChance: number; readonly flammableTiers: readonly number[] };
const input = inputRaw as unknown as { readonly hotbarSlots: number };
const farmAnimals = Object.keys((skillsRaw as unknown as { husbandry: { animals: Record<string, unknown> } }).husbandry.animals);

// ---- formatting -------------------------------------------------------------------------------------

export const celsiusToFahrenheit = (c: number): number => Math.round((c * 9) / 5 + 32);

/** Seconds as a short human duration: "45 s", "5 min", "1 hour". */
export function formatDuration(seconds: number): string {
  if (seconds >= 3600 && seconds % 3600 === 0) { const h = seconds / 3600; return `${h} hour${h === 1 ? "" : "s"}`; }
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

function formatTempRangeC(range: readonly [number, number]): string {
  return `${celsiusToFahrenheit(range[0])}–${celsiusToFahrenheit(range[1])} °F`;
}

/** Display name for an item key. Throws on an unknown key: the guide must never name an item that does not exist. */
function itemName(key: string): string {
  const defs = defaultDefs();
  const name = defs.items.get(defs.itemId(key))?.name;
  if (!name) throw new Error(`guide fact: unknown item ${key}`);
  return name;
}

/** Render one resolved fact value. `raw` is what the registry returned for the fact's path. */
export function formatGuideValue(raw: unknown, format: GuideFactFormat): string {
  switch (format) {
    case "duration": if (typeof raw !== "number") throw new Error(`duration fact needs a number, got ${typeof raw}`); return formatDuration(raw);
    case "seconds": if (typeof raw !== "number") throw new Error(`seconds fact needs a number, got ${typeof raw}`); return `${raw} s`;
    case "number": case "count": if (typeof raw !== "number") throw new Error(`${format} fact needs a number, got ${typeof raw}`); return String(raw);
    case "percent": if (typeof raw !== "number") throw new Error(`percent fact needs a number, got ${typeof raw}`); return `${Math.round(raw * 100)}%`;
    case "multiplier": if (typeof raw !== "number") throw new Error(`multiplier fact needs a number, got ${typeof raw}`); return `×${raw}`;
    case "tempF": if (typeof raw !== "number") throw new Error(`tempF fact needs °C, got ${typeof raw}`); return `${celsiusToFahrenheit(raw)} °F`;
    case "fahrenheit": if (typeof raw !== "number") throw new Error(`fahrenheit fact needs °F, got ${typeof raw}`); return `${raw} °F`;
    case "tempRangeF": {
      if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== "number" || typeof raw[1] !== "number") throw new Error("tempRangeF fact needs [min, max] °C");
      return formatTempRangeC([raw[0], raw[1]]);
    }
    case "tempDelta": if (typeof raw !== "number") throw new Error(`tempDelta fact needs °C, got ${typeof raw}`); return `+${raw} °C (+${Math.round((raw * 9) / 5)} °F)`;
    case "item": {
      if (raw === null || raw === undefined) return "Rest";
      if (typeof raw !== "string") throw new Error(`item fact needs an item key, got ${typeof raw}`);
      return itemName(raw);
    }
    case "items": {
      if (!Array.isArray(raw) || raw.some((k) => typeof k !== "string")) throw new Error("items fact needs an array of item keys");
      return (raw as string[]).map(itemName).join(", ");
    }
    case "cost": {
      if (!Array.isArray(raw)) throw new Error("cost fact needs a cost array");
      return (raw as readonly { resource: string; amount: number }[]).map((c) => `${c.amount} ${itemName(c.resource)}`).join(", ");
    }
    case "text": return String(raw);
    case "tiles": if (typeof raw !== "number") throw new Error(`tiles fact needs a number, got ${typeof raw}`); return `${raw} tile${raw === 1 ? "" : "s"}`;
    case "slots": if (typeof raw !== "number") throw new Error(`slots fact needs a number, got ${typeof raw}`); return `${raw} slot${raw === 1 ? "" : "s"}`;
    case "speed": if (typeof raw !== "number") throw new Error(`speed fact needs a number, got ${typeof raw}`); return `${raw} tiles/s`;
    case "durationRange": {
      if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== "number" || typeof raw[1] !== "number") throw new Error("durationRange fact needs [min, max] seconds");
      const [lo, hi] = raw as [number, number];
      if (lo % 60 === 0 && hi % 60 === 0) return `${lo / 60}–${hi / 60} min`;
      return `${formatDuration(lo)}–${formatDuration(hi)}`;
    }
  }
}


// ADR-870: data for the new chapters, read from the same files the game reads.
const power = powerRaw as unknown as {
  readonly pieces: Readonly<Record<string, { readonly watts?: number; readonly produce?: number; readonly store?: number; readonly reach?: number; readonly thermostat?: { readonly minF: number; readonly maxF: number } }>>;
  readonly poweredTier: { readonly holdC: number };
};
const flood = floodRaw as unknown as { readonly maxDistance: number; readonly rainChance: number; readonly drainAfterSeconds: number; readonly siltDays: number };
const recipes = (recipesRaw as unknown as { recipes: { key: string; output: { item: string; count: number } }[] }).recipes;
const skills = skillsRaw as unknown as {
  readonly categories: readonly unknown[]; readonly nodes: readonly unknown[];
  readonly treeLevels: { readonly pointsPerLevel: number; readonly maxLevel: number };
  readonly respec: { readonly base: number };
};

// ---- fact registry: every path the guide may reference, resolved from the game's own data -------------

type FactResolver = () => unknown;
const disease = (key: string) => {
  const defs = defaultDefs();
  const d = defs.diseases.find((x) => x.key === key);
  if (!d) throw new Error(`guide fact: unknown disease ${key}`);
  return d;
};
const season = (key: "summer" | "fall" | "winter" | "spring") => {
  const seasons = defaultDefs().environment.seasons;
  if (!seasons) throw new Error("guide fact: seasons are off");
  const s = seasons.seasons.find((x) => x.key === key);
  if (!s) throw new Error(`guide fact: unknown season ${key}`);
  return s;
};
/**
 * Body-temperature tier boundaries (°C), derived by probing the game's own `temperatureTier` in 0.1°
 * steps — the thresholds live inside that function, not in a data file, so the guide reads them from
 * the code instead of copying the numbers.
 */
const bodyTierBoundary = (tier: "freezing" | "overheating"): number => {
  if (tier === "freezing") {
    let boundary = 30;
    for (let i = 300; i <= 370; i++) if (temperatureTier(i / 10) === "freezing") boundary = i / 10;
    return boundary;
  }
  for (let i = 370; i <= 420; i++) if (temperatureTier(i / 10) === "overheating") return i / 10;
  throw new Error("guide fact: no overheating boundary found in temperatureTier");
};
const horseGallopCap = (vehicleId: string): number => {
  const def = VEHICLE_DEFS[vehicleDefId(vehicleId) - 1];
  if (!def) throw new Error(`guide fact: unknown vehicle ${vehicleId}`);
  return drawnSpeedCap(def, mountSpeciesOfKey("horse"), true);
};
const loveTreats = (speciesKey: string): string[] => {
  const s = pets.find((p) => p.key === speciesKey);
  if (!s) throw new Error(`guide fact: unknown pet species ${speciesKey}`);
  return Object.entries(s.treats).filter(([, pref]) => pref === "love").map(([key]) => key);
};

// ADR-871: live data wrappers for expanded guide facts & bestiary creature cards.
const stanceData = stanceRaw as unknown as {
  readonly blockArcDeg: number; readonly blockMeleeReduction: number;
  readonly crouchNoiseMul: number; readonly crouchSightMul: number;
  readonly timeSkipMul: number; readonly sleepQuality: { readonly goodHours: number };
};
const roadsData = roadsRaw as unknown as {
  readonly roads: { readonly surfaces: readonly { readonly key: string; readonly speedMul: number; readonly vehicleMul: number }[] };
  readonly hordes: { readonly graceDaysDefault: number; readonly lowLevelGraceMul: number };
};
const fishingData = fishingRaw as unknown as {
  readonly runSeason: number;
  readonly species: Readonly<Record<string, unknown>>;
};
const movementData = movementRaw as unknown as { readonly encumberedFrom: number; readonly encumberedMinMul: number };
const zombiesData = zombiesRaw as unknown as {
  readonly zombies: readonly {
    readonly key: string; readonly hp: number; readonly speed: number; readonly damage: number;
    readonly structureDamage: number; readonly sightRange: number; readonly minPlayerLevel?: number;
    readonly light?: { readonly targetsLights?: boolean };
  }[];
};
const aiArchetypes = (aiRaw as unknown as {
  readonly archetypes: Readonly<Record<string, { readonly hp?: number; readonly speed?: number; readonly lifespanYears?: number; readonly pack?: boolean; readonly predator?: unknown }>>;
}).archetypes;

const CREATURE_CATEGORIES = ["Zombie", "Predator", "Defensive", "Prey"] as const;

export function resolveGuideCreature(item: GuideCreatureItem): {
  readonly key: string;
  readonly name: string;
  readonly category: GuideCreatureItem["category"];
  readonly icon: GuideIconRef;
  readonly stats: readonly { readonly label: string; readonly value: string }[];
  readonly summary: string;
  readonly tip: string;
} {
  const z = zombiesData.zombies.find((x) => x.key === item.creature);
  if (z) {
    const stats: { label: string; value: string }[] = [
      { label: "Health", value: String(z.hp) },
      { label: "Speed", value: formatGuideValue(z.speed, "speed") },
      { label: "Hit", value: String(z.damage) },
      { label: "Wall hit", value: String(z.structureDamage) },
    ];
    if (z.minPlayerLevel) stats.push({ label: "Appears", value: `Lv ${z.minPlayerLevel}+` });
    return { key: item.creature, name: item.name, category: item.category, icon: item.icon, stats, summary: item.summary, tip: item.tip };
  }
  const a = aiArchetypes[item.creature];
  if (a) {
    const stats: { label: string; value: string }[] = [];
    if (a.hp !== undefined) stats.push({ label: "Health", value: String(a.hp) });
    if (a.speed !== undefined) stats.push({ label: "Speed", value: formatGuideValue(a.speed, "speed") });
    if (a.pack) stats.push({ label: "Group", value: "Pack" });
    if (a.lifespanYears !== undefined) stats.push({ label: "Lifespan", value: `${a.lifespanYears} yr` });
    return { key: item.creature, name: item.name, category: item.category, icon: item.icon, stats, summary: item.summary, tip: item.tip };
  }
  throw new Error(`guide creature: unknown creature ${item.creature}`);
}

/** Every fact path in guide.json, resolved from the data files / named constants the game reads. */
export const GUIDE_FACTS: Readonly<Record<string, FactResolver>> = {

  // ADR-870: weather stations (pieces.json costs, power.json draw, barometer.ts forecast slots)
  "weather.windsockCost": () => pieceByKey("windsock")?.cost,
  "weather.copperBarometerCost": () => pieceByKey("barometer_copper")?.cost,
  "weather.poweredBarometerCost": () => pieceByKey("barometer_powered")?.cost,
  "weather.poweredBarometerWatts": () => power.pieces["barometer_powered"]?.watts,
  "weather.forecastSegments": () => FORECAST_OFFSETS_HOURS.length,
  // ADR-870: floods and sandbags (flood.ts FLOOD tuning from flood.json, sandbag recipe + piece)
  "flood.maxDistanceTiles": () => flood.maxDistance,
  "flood.rainChance": () => flood.rainChance,
  "flood.drainAfterSeconds": () => flood.drainAfterSeconds,
  "flood.siltDays": () => flood.siltDays,
  "flood.sandbagsPerCraft": () => recipes.find((r) => r.key === "sandbag")?.output.count,
  "flood.sandbagHp": () => (pieces as readonly (RawPiece & { hp?: number })[]).find((p) => p.key === "sandbag")?.hp,
  // ADR-870: electricity (power.json)
  "power.generatorFuelWatts": () => power.pieces["generator_fuel"]?.produce,
  "power.solarPanelWatts": () => power.pieces["solar_panel"]?.produce,
  "power.windTurbineWatts": () => power.pieces["wind_turbine"]?.produce,
  "power.batteryLargeStore": () => power.pieces["battery_large"]?.store,
  "power.pylonReachTiles": () => power.pieces["power_pylon"]?.reach,
  "power.electricFurnaceWatts": () => power.pieces["electric_furnace"]?.watts,
  "power.poweredRoomHoldC": () => power.poweredTier.holdC,
  "power.electricHeaterRangeC": () => { const t = power.pieces["electric_heater"]?.thermostat; return t ? [((t.minF - 32) * 5) / 9, ((t.maxF - 32) * 5) / 9] : undefined; },
  "power.airConditionerRangeC": () => { const t = power.pieces["air_conditioner"]?.thermostat; return t ? [((t.minF - 32) * 5) / 9, ((t.maxF - 32) * 5) / 9] : undefined; },
  // ADR-870: preserved food
  "food.jerkySpoilSeconds": () => (itemsRaw as unknown as { items: { key: string; spoilSeconds?: number }[] }).items.find((i) => i.key === "jerky")?.spoilSeconds,
  // ADR-870: skills (skills.json)
  "skills.categoryCount": () => skills.categories.length,
  "skills.nodeCount": () => skills.nodes.length,
  "skills.pointsPerLevel": () => skills.treeLevels.pointsPerLevel,
  "skills.maxLevel": () => skills.treeLevels.maxLevel,
  "skills.respecBase": () => skills.respec.base,
  // diseases (data/diseases.json; care/flu constants in src/diseases.ts)
  "diseases.count": () => defaultDefs().diseases.length,
  "diseases.food_poisoning.durationSeconds": () => disease("food_poisoning").durationSeconds,
  "diseases.food_poisoning.cure": () => disease("food_poisoning").cure,
  "diseases.dysentery.durationSeconds": () => disease("dysentery").durationSeconds,
  "diseases.dysentery.cure": () => disease("dysentery").cure,
  "diseases.common_cold.durationSeconds": () => disease("common_cold").durationSeconds,
  "diseases.common_cold.cure": () => disease("common_cold").cure,
  "diseases.heatstroke.durationSeconds": () => disease("heatstroke").durationSeconds,
  "diseases.heatstroke.cure": () => disease("heatstroke").cure,
  "diseases.wound_infection.durationSeconds": () => disease("wound_infection").durationSeconds,
  "diseases.wound_infection.cure": () => disease("wound_infection").cure,
  "diseases.influenza.durationSeconds": () => disease("influenza").durationSeconds,
  "diseases.influenza.cure": () => disease("influenza").cure,
  "diseases.broken_leg.durationSeconds": () => disease("broken_leg").durationSeconds,
  "diseases.broken_leg.cure": () => disease("broken_leg").cure,
  "diseases.bleeding.cure": () => disease("bleeding").cure,
  "diseases.bruising.durationSeconds": () => disease("bruising").durationSeconds, // ADR-861
  "diseases.bruising.cure": () => disease("bruising").cure ?? "Time alone", // ADR-861: no cure item — the text format carries the words
  "diseases.cut.cure": () => disease("cut").cure, // ADR-861
  "diseases.exhaustion.cure": () => disease("exhaustion").cure,
  "diseases.transmission.radiusTiles": () => defaultDefs().diseaseTuning.transmission.radiusTiles,
  "diseases.transmission.contactSeconds": () => defaultDefs().diseaseTuning.transmission.contactSeconds,
  "diseases.transmission.chance": () => defaultDefs().diseaseTuning.transmission.chance,
  "diseases.exposure.coldSeconds": () => defaultDefs().diseaseTuning.exposure.coldSeconds,
  "diseases.exposure.heatSeconds": () => defaultDefs().diseaseTuning.exposure.heatSeconds,
  "diseases.careCureSeconds": () => CARE_CURE_SECONDS,
  "diseases.fluAfterSeconds": () => FLU_AFTER_SECONDS,
  // temperature (src/systems/environment.ts, src/exposure-stages.ts, items.json wear)
  "temperature.fireHeatMaxC": () => FIRE_HEAT_MAX_C,
  "temperature.fireHeatTauSeconds": () => FIRE_HEAT_TAU_S,
  "temperature.freezingC": () => FREEZING_C,
  "temperature.frostKillF": () => FROST_KILL_F,
  "temperature.wetInsulationLoss": () => WET_INSULATION_LOSS,
  "temperature.furCoatInsulation": () => (defaultDefs().items.get(defaultDefs().itemId("fur_coat")) as unknown as { wear?: { insulation?: number } } | undefined)?.wear?.insulation,
  "temperature.furHatInsulation": () => (defaultDefs().items.get(defaultDefs().itemId("fur_hat")) as unknown as { wear?: { insulation?: number } } | undefined)?.wear?.insulation,
  "temperature.bodyFreezingC": () => bodyTierBoundary("freezing"),
  "temperature.bodyOverheatingC": () => bodyTierBoundary("overheating"),
  // seasons + weather (data/environment.json)
  "seasons.lengthDays": () => defaultDefs().environment.seasons?.lengthDays,
  "seasons.dayLengthSeconds": () => defaultDefs().environment.dayLengthSeconds,
  "seasons.summer.tempRange": () => season("summer").tempRange,
  "seasons.fall.tempRange": () => season("fall").tempRange,
  "seasons.winter.tempRange": () => season("winter").tempRange,
  "seasons.spring.tempRange": () => season("spring").tempRange,
  "seasons.summer.heatWaveRange": () => season("summer").heatWaveRange,
  "weather.rain.durationSeconds": () => defaultDefs().environment.weather.find((w) => w.kind === WeatherKind.Rain)?.durationSeconds,
  // inventory (src/components.ts, data/input.json)
  "inventory.packSlots": () => PACK_SLOTS,
  "inventory.hotbarSlots": () => input.hotbarSlots,
  "inventory.totalSlots": () => INVENTORY_SLOTS,
  // cooking + food (data/recipes.json via defs, data/environment.json spoilage, src/systems/spoilage.ts)
  "cooking.recipeCount": () => defaultDefs().recipes.size,
  "cooking.campfireRecipeCount": () => [...defaultDefs().recipes.values()].filter((r) => r.station === StationKind.Campfire).length,
  "food.spoilageStages": () => (defaultDefs().environment.spoilage.stages ?? []).map((s) => s.key).join(", "),
  "food.saltConsumeSeconds": () => SALT_CONSUME_TICKS / DEFAULT_TICK_HZ,
  "food.frozenBelowC": () => FREEZING_C,
  // building (data/pieces.json, data/tiers.json via defs)
  "building.claimRadiusTiles": () => pieceByKey("claim_totem")?.privilegeRadius,
  "building.claimCost": () => pieceByKey("claim_totem")?.cost,
  "building.maxPiecesPerZone": () => defaultDefs().building.maxPiecesPerZone,
  "building.maxLevel": () => defaultDefs().building.maxLevel,
  "building.containerReachTiles": () => defaultDefs().building.containerReach,
  "building.repairBlockedSeconds": () => defaultDefs().building.repairBlockedSeconds,
  "building.demolishRefund": () => defaultDefs().building.demolishRefund,
  "building.dockCost": () => pieceByKey("dock")?.cost,
  "building.shipyardCost": () => pieceByKey("shipyard")?.cost,
  // terrain ramps (src/ramp.ts, ADR-419)
  "terrain.rampMaxDelta": () => RAMP_MAX_DELTA,
  "terrain.rampMaxEdits": () => RAMP_MAX_EDITS,
  // world size (world/generator.ts, ADR-423)
  "world.regionSizeTiles": () => REGION_SIZE,
  // AI humans (src/recruitment.ts, data/ai_journey.json, data/ai_defence.json, src/spawn_points.ts)
  "ai.wantedPoolCount": () => WANTED_ITEM_KEYS.length,
  "ai.travelLongTripTiles": () => journey.longTripTiles,
  "ai.travelMinPrepTiles": () => journey.minPrepTiles,
  "ai.defenceMaxTurrets": () => defence.maxTurrets,
  "ai.defenceMaxWire": () => defence.maxWire,
  // safety (shared safe-spawn radius, src/spawn_points.ts)
  "safety.safeRadiusTiles": () => SAFE_SPAWN_RADIUS,
  // animals (data/pets.json, data/skills.json husbandry, data/dung.json, data/rope.json, data/mounts.json)
  "animals.petSpeciesCount": () => pets.length,
  "animals.petSkillMaxLevel": () => defaultDefs().animalSkillsTuning.xp.maxLevel,
  "animals.farmSpeciesCount": () => farmAnimals.length,
  "animals.dungDespawnSeconds": () => dung.despawnSeconds,
  "animals.dungPerDay": () => dung.perDay,
  "animals.dungFertilizerSeconds": () => farming.dungFertilizerSeconds,
  "animals.fertilizerSeconds": () => farming.fertilizerSeconds,
  "animals.ropeAttachRangeTiles": () => rope.tuning.attachRange,
  "animals.ropeBreakDistanceTiles": () => rope.tuning.breakDistance,
  "animals.troughRangeTiles": () => MOUNT_TUNING.troughRange,
  "animals.mountFedSeconds": () => MOUNT_TUNING.fedSeconds,
  "animals.treats.dog_lab": () => loveTreats("dog_lab"),
  "animals.treats.cat_tabby": () => loveTreats("cat_tabby"),
  "animals.treats.fox": () => loveTreats("fox"),
  "animals.treats.owl": () => loveTreats("owl"),
  // mounts + vehicles (data/mounts.json, data/vehicles.json via src/vehicles.ts)
  "mounts.speciesCount": () => MOUNT_SPECIES.length,
  "mounts.horse.walkSpeed": () => MOUNT_SPECIES[mountSpeciesOfKey("horse") - 1]?.walk,
  "mounts.horse.gallopSpeed": () => MOUNT_SPECIES[mountSpeciesOfKey("horse") - 1]?.gallop,
  "mounts.saddleCount": () => SADDLES.length,
  "mounts.saddleSlots": () => SADDLES.map((s) => `${s.name} ${s.slots}`).join(", "),
  "mounts.harnessItem": () => "harness",
  "vehicles.drawnCount": () => VEHICLE_DEFS.filter((d) => d.drawn).length,
  "vehicles.chariotGallopCap": () => horseGallopCap("chariot"),
  "vehicles.wagonLargeGallopCap": () => horseGallopCap("wagon_large"),
  "vehicles.carriageSeats": () => VEHICLE_DEFS[vehicleDefId("carriage") - 1]?.seats,
  "vehicles.wagonLargeStorageSlots": () => VEHICLE_DEFS[vehicleDefId("wagon_large") - 1]?.storage.slots,
  // boats (data/vehicles.json + data/vehicle_storage.json, ADR-421)
  "vehicles.boatCount": () => VEHICLE_DEFS.filter((d) => d.class === "boat").length,
  "vehicles.canoeSpeed": () => vehicleDef(vehicleDefId("canoe"))?.maxSpeed,
  "vehicles.raftStorageSlots": () => storageCapacity(vehicleDef(vehicleDefId("raft"))!).slots,
  "vehicles.rowboatSeats": () => vehicleDef(vehicleDefId("rowboat"))?.seats,
  // tier-2 motorboats (ADR-422)
  "vehicles.motorboatSpeed": () => vehicleDef(vehicleDefId("motorboat"))?.maxSpeed,
  "vehicles.pontoonStorageSlots": () => storageCapacity(vehicleDef(vehicleDefId("pontoon"))!).slots,
  "vehicles.speedboatSpeed": () => vehicleDef(vehicleDefId("speedboat"))?.maxSpeed,
  "vehicles.motorboatFuelCapacity": () => vehicleDef(vehicleDefId("motorboat"))?.fuel?.capacity,
  // farming (data/farming.json, src/farming.ts)
  "farming.plantableCount": () => farming.plantables.length,
  "farming.growMinSeconds": () => Math.min(...farming.plantables.map((p) => p.growSeconds)),
  "farming.growMaxSeconds": () => Math.max(...farming.plantables.map((p) => p.growSeconds)),
  "farming.wateredSeconds": () => farming.wateredSeconds,
  "farming.fertilizerSeconds": () => farming.fertilizerSeconds,
  "farming.fertilizerMul": () => farming.fertilizerMul,
  "farming.unwateredMul": () => farming.unwateredMul,
  "farming.dungFertilizerSeconds": () => farming.dungFertilizerSeconds,
  "farming.lateFallDormantDays": () => LATE_FALL_DAYS,
  "farming.plantReachTiles": () => farming.plantReach,
  "farming.waterRadiusTiles": () => farming.waterRadius,
  // storage (data/pieces.json, data/pvp.json)
  "storage.storeCount": () => ["ore_store", "log_store", "stick_store", "crop_store", "stone_store"].filter((k) => pieceByKey(k)).length,
  "storage.storeSlots": () => pieceByKey("ore_store")?.container,
  "storage.oreAccepts": () => pieceByKey("ore_store")?.accepts,
  "storage.cropAcceptsCount": () => pieceByKey("crop_store")?.accepts?.length,
  "storage.saltBarrelMul": () => pieceByKey("salt_barrel")?.spoilMul,
  "storage.curingBoxMul": () => pieceByKey("curing_box")?.spoilMul,
  "storage.coldStoreMul": () => pieceByKey("cold_store")?.spoilMul,
  "storage.genericBoxSlots": () => pieceByKey("basic_storage_box")?.container,
  "storage.deathBagSeconds": () => pvp.despawn.deathBagSeconds,
  "storage.droppedSeconds": () => pvp.despawn.droppedSeconds,
  "storage.bagOwnerOnlySeconds": () => pvp.bagOwnerOnlySeconds,
  // combat + defence (data/zombies.json + data/fire.json via defs/raw, data/pvp.json)
  "combat.zombieNightRate": () => defaultDefs().spawning.ratePerMinute.night,
  "combat.zombieNightCap": () => defaultDefs().spawning.cap.night,
  "combat.zombieMinDistanceTiles": () => defaultDefs().spawning.minDistance,
  "combat.zombieMaxDistanceTiles": () => defaultDefs().spawning.maxDistance,
  "combat.fireDps": () => fire.dps,
  "combat.fireSpreadChance": () => fire.spreadChance,
  "combat.fireSpreadRadiusTiles": () => fire.spreadRadius,
  "combat.flammableTiers": () => fire.flammableTiers.map((i) => defaultDefs().tiers[i]?.key ?? `tier${i}`).join(", "),
  "combat.combatTagSeconds": () => pvp.combatTagSeconds,
  "combat.respawnSeconds": () => pvp.respawnSeconds,
  "combat.respawnHealthFrac": () => pvp.respawnHealthFrac,
  "combat.guestSafeSeconds": () => pvp.guestSafeSeconds,
  // multiplayer + trade (data/pieces.json stalls, data/economy.json)
  "trade.stallBlanketListings": () => pieceByKey("stall_blanket")?.stall?.listings,
  "trade.stallCartListings": () => pieceByKey("stall_cart")?.stall?.listings,
  "trade.stallBoothListings": () => pieceByKey("stall_booth")?.stall?.listings,
  "trade.stallPavilionListings": () => pieceByKey("clan_pavilion")?.stall?.listings,
  "trade.stallCounterListings": () => pieceByKey("market_counter")?.stall?.listings,
  "trade.stallNameMax": () => economy.stallNameMax,
  "trade.tillSlots": () => economy.tillSlots,
  "trade.ledgerSize": () => economy.ledgerSize,
  "trade.currency": () => economy.currency,
  // ADR-871: accuracy fixes & complete system coverage
  "building.ownDemolishRefund": () => 1,
  "building.undergroundDepth": () => TERRAIN.undergroundDepth,
  "building.undergroundTemp": () => TERRAIN.undergroundTempC,
  "building.wellCapacity": () => defaultDefs().environment.wells?.capacity ?? 12,
  "building.roadPavedSpeed": () => roadsData.roads.surfaces.find((s) => s.key === "paved")?.speedMul,
  "building.roadPavedVehicleSpeed": () => roadsData.roads.surfaces.find((s) => s.key === "paved")?.vehicleMul,
  "building.tierCount": () => defaultDefs().tiers.length,
  "crafting.fineDamageMul": () => QUALITY_DAMAGE_MUL[1],
  "crafting.fineGearMul": () => QUALITY_GEAR_MUL[1],
  "crafting.masterworkDamageMul": () => QUALITY_DAMAGE_MUL[2],
  "crafting.masterworkGearMul": () => QUALITY_GEAR_MUL[2],
  "crafting.repairCostFrac": () => defaultDefs().tiers[1]?.repairMul ?? 0.3,
  "combat.blockArcDeg": () => stanceData.blockArcDeg,
  "combat.blockMeleeReduction": () => stanceData.blockMeleeReduction,
  "combat.crouchNoiseMul": () => stanceData.crouchNoiseMul,
  "combat.crouchSightMul": () => stanceData.crouchSightMul,
  "combat.encumberedFrom": () => movementData.encumberedFrom,
  "combat.encumberedMinMul": () => movementData.encumberedMinMul,
  "combat.snufferMinLevel": () => zombiesData.zombies.find((z) => z.key === "zombie_snuffer")?.minPlayerLevel,
  "combat.hordeGraceDays": () => roadsData.hordes.graceDaysDefault,
  "combat.hordeLowLevelMul": () => roadsData.hordes.lowLevelGraceMul,
  "movement.autoSprintSeconds": () => AUTO_SPRINT_SECONDS,
  "sleep.timeSkipMul": () => stanceData.timeSkipMul,
  "sleep.goodHours": () => stanceData.sleepQuality.goodHours,
  "farming.soilRepeatPenalty": () => (farming as unknown as { soil: { sameKindPenalty: number } }).soil.sameKindPenalty,
  "farming.soilRotationBonus": () => (farming as unknown as { soil: { rotationBonus: number } }).soil.rotationBonus,
  "farming.soilFertilizerRestore": () => (farming as unknown as { soil: { fertilizerRestore: number } }).soil.fertilizerRestore,
  "farming.pollinationRadiusTiles": () => (farming as unknown as { pollination?: { radius: number } }).pollination?.radius ?? 15,
  "farming.pollinationBonus": () => (farming as unknown as { pollination?: { bonus: number } }).pollination?.bonus ?? 1,
  "fishing.speciesCount": () => Object.keys(fishingData.species).length,
  "fishing.filletRecipeCount": () => recipes.filter((r) => r.key.includes("fillet")).length,
  "fishing.runSeason": () => (["Summer", "Fall", "Winter", "Spring"][fishingData.runSeason] ?? "Fall"),
  "weather.regionCellTiles": () => defaultDefs().environment.weatherRegions?.cellTiles ?? 128,
  "weather.iceFreezeTemp": () => FREEZING_C,
  // HUD icons (src/exposure-stages.ts wetness stages; body-temp tiers share the temperature paths)
  "icons.wetnessStages": () => [0.1, 0.5, 0.9].map((w) => wetnessStage(w)).join(", "),
};

/** Resolve one fact path to its display string. Throws on an unknown path, format or value. */
export function resolveGuideFact(path: string, format: GuideFactFormat): string {
  const resolver = GUIDE_FACTS[path];
  if (!resolver) throw new Error(`guide fact: unknown path ${path}`);
  const raw = resolver();
  if (raw === undefined) throw new Error(`guide fact: ${path} resolved to undefined`);
  return formatGuideValue(raw, format);
}

// ---- validation + accessors ---------------------------------------------------------------------------

const GUIDE_FORMATS: readonly GuideFactFormat[] = [
  "duration", "seconds", "number", "count", "percent", "multiplier", "tempF", "fahrenheit",
  "tempRangeF", "tempDelta", "item", "items", "cost", "text", "tiles", "slots", "speed", "durationRange",
];
const ICON_KINDS = ["item", "piece", "vehicle", "mount", "pet"] as const;
const ID_RE = /^[a-z][a-z0-9-]*$/;
const DIGIT_RE = /\d/;

function iconResolves(icon: string): boolean {
  const [kind, key] = icon.split(":", 2);
  if (!kind || !key || !(ICON_KINDS as readonly string[]).includes(kind)) return false;
  try {
    switch (kind) {
      case "item": defaultDefs().itemId(key); return true;
      case "piece": defaultDefs().pieceId(key); return true;
      case "vehicle": return vehicleDefId(key) > 0;
      case "mount": return mountSpeciesOfKey(key) > 0;
      case "pet": return pets.some((p) => p.key === key);
    }
  } catch { return false; }
  return false;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Validate a guide document (defaults to the shipped `data/guide.json`). Returns every problem found;
 * empty means the guide is well-formed, every fact resolves and every icon key exists. Prose must carry
 * no digits: any number a player reads comes from a fact entry, so it stays in step with the game.
 */
export function validateGuide(doc: unknown = guideRaw): string[] {
  const errs: string[] = [];
  if (!isRecord(doc) || !Array.isArray(doc.sections)) return ["guide: needs a sections array"];
  const seen = new Set<string>();
  const sectionIds = new Set<string>(doc.sections.map((x) => (isRecord(x) && typeof x.id === "string" ? x.id : "")));
  doc.sections.forEach((raw, si) => {
    const where = `sections[${si}]`;
    if (!isRecord(raw)) { errs.push(`${where}: not an object`); return; }
    if (typeof raw.id !== "string" || !ID_RE.test(raw.id)) errs.push(`${where}.id: needs a kebab-case id`);
    else if (seen.has(raw.id)) errs.push(`${where}.id: duplicate section ${raw.id}`);
    else seen.add(raw.id);
    if (typeof raw.title !== "string" || raw.title.length === 0) errs.push(`${where}.title: needs a non-empty title`);
    if (typeof raw.icon !== "string" || !iconResolves(raw.icon)) errs.push(`${where}.icon: unresolvable icon key ${String(raw.icon)}`);
    if (typeof raw.intro !== "string" || raw.intro.length === 0) errs.push(`${where}.intro: needs a non-empty intro`);
    else if (DIGIT_RE.test(raw.intro)) errs.push(`${where}.intro: prose must not contain digits (use a fact entry)`);
    if (!Array.isArray(raw.items) || raw.items.length === 0) { errs.push(`${where}.items: needs at least one body item`); return; }
    // ADR-870: optional "At a glance" lines, tip and related-chapter links.
    if (raw.glance !== undefined) {
      if (!Array.isArray(raw.glance) || raw.glance.length === 0 || raw.glance.some((g) => typeof g !== "string" || g.length === 0)) errs.push(`${where}.glance: needs a non-empty array of prose lines`);
      else for (const g of raw.glance as string[]) if (DIGIT_RE.test(g)) errs.push(`${where}.glance: prose must not contain digits (use a fact entry)`);
    }
    if (raw.tip !== undefined) {
      if (typeof raw.tip !== "string" || raw.tip.length === 0) errs.push(`${where}.tip: needs non-empty prose`);
      else if (DIGIT_RE.test(raw.tip)) errs.push(`${where}.tip: prose must not contain digits (use a fact entry)`);
    }
    if (raw.related !== undefined) {
      if (!Array.isArray(raw.related) || raw.related.some((r) => typeof r !== "string")) errs.push(`${where}.related: needs an array of section ids`);
      else for (const r of raw.related as string[]) {
        if (!sectionIds.has(r)) errs.push(`${where}.related: unknown section ${r}`);
        if (r === raw.id) errs.push(`${where}.related: a section cannot link to itself`);
      }
    }
    raw.items.forEach((item, ii) => {
      const iw = `${where}.items[${ii}]`;
      if (!isRecord(item)) { errs.push(`${iw}: not an object`); return; }
      const kinds = ["text", "fact", "keys", "image", "creature"].filter((k) => k in item);
      if (kinds.length !== 1) { errs.push(`${iw}: needs exactly one of text/fact/keys/image/creature`); return; }
      if ("creature" in item) {
        if (typeof item.creature !== "string" || item.creature.length === 0) errs.push(`${iw}.creature: needs a creature key`);
        if (typeof item.name !== "string" || item.name.length === 0) errs.push(`${iw}.name: needs a non-empty name`);
        else if (DIGIT_RE.test(item.name)) errs.push(`${iw}.name: prose must not contain digits`);
        if (typeof item.category !== "string" || !(CREATURE_CATEGORIES as readonly string[]).includes(item.category)) errs.push(`${iw}.category: invalid category ${String(item.category)}`);
        if (typeof item.icon !== "string" || !iconResolves(item.icon)) errs.push(`${iw}.icon: unresolvable icon key ${String(item.icon)}`);
        if (typeof item.summary !== "string" || item.summary.length === 0) errs.push(`${iw}.summary: needs non-empty prose`);
        else if (DIGIT_RE.test(item.summary)) errs.push(`${iw}.summary: prose must not contain digits`);
        if (typeof item.tip !== "string" || item.tip.length === 0) errs.push(`${iw}.tip: needs non-empty prose`);
        else if (DIGIT_RE.test(item.tip)) errs.push(`${iw}.tip: prose must not contain digits`);
        if (typeof item.creature === "string" && item.creature.length > 0) {
          try { resolveGuideCreature(item as unknown as GuideCreatureItem); } catch (e) { errs.push(`${iw}: ${String((e as Error).message)}`); }
        }
      } else if ("image" in item) {
        // An image id is a registry key, not a fact path: kebab-case, and the client (ADR-364 tests)
        // pins it to a GUIDE_ACTION_IMAGES entry — gameplay cannot import the client registry.
        if (typeof item.image !== "string" || !ID_RE.test(item.image)) errs.push(`${iw}.image: needs a kebab-case registry id`);
        if (typeof item.caption !== "string" || item.caption.length === 0) errs.push(`${iw}.caption: needs a non-empty caption`);
        else if (DIGIT_RE.test(item.caption)) errs.push(`${iw}.caption: prose must not contain digits (use a fact entry)`);
      } else if ("text" in item) {
        if (typeof item.text !== "string" || item.text.length === 0) errs.push(`${iw}.text: needs non-empty prose`);
        else if (DIGIT_RE.test(item.text)) errs.push(`${iw}.text: prose must not contain digits (use a fact entry)`);
      } else if ("fact" in item) {
        if (typeof item.fact !== "string" || !(item.fact in GUIDE_FACTS)) errs.push(`${iw}.fact: unknown fact path ${String(item.fact)}`);
        if (typeof item.label !== "string" || item.label.length === 0) errs.push(`${iw}.label: needs a non-empty label`);
        else if (DIGIT_RE.test(item.label)) errs.push(`${iw}.label: prose must not contain digits`);
        if (typeof item.format !== "string" || !(GUIDE_FORMATS as readonly string[]).includes(item.format)) errs.push(`${iw}.format: unknown format ${String(item.format)}`);
        if (typeof item.fact === "string" && item.fact in GUIDE_FACTS && typeof item.format === "string" && (GUIDE_FORMATS as readonly string[]).includes(item.format)) {
          try { resolveGuideFact(item.fact, item.format as GuideFactFormat); } catch (e) { errs.push(`${iw}: ${String((e as Error).message)}`); }
        }
      } else {
        if (!Array.isArray(item.keys) || item.keys.length === 0 || item.keys.some((k) => typeof k !== "string" || k.length === 0)) errs.push(`${iw}.keys: needs a non-empty array of key labels`);
        if (typeof item.label !== "string" || item.label.length === 0) errs.push(`${iw}.label: needs a non-empty label`);
        else if (DIGIT_RE.test(item.label)) errs.push(`${iw}.label: prose must not contain digits`);
        if (item.verify !== undefined && item.verify !== "profile" && item.verify !== "client-menu") errs.push(`${iw}.verify: must be "profile" or "client-menu"`);
        if (item.action !== undefined && typeof item.action !== "string") errs.push(`${iw}.action: must be an action name`);
        if (item.actions !== undefined && (!Array.isArray(item.actions) || item.actions.some((a) => typeof a !== "string"))) errs.push(`${iw}.actions: must be an array of action names`);
      }
    });
  });
  // ADR-870: the optional "Start here" quick-start strip.
  const qs = (doc as Record<string, unknown>).quickStart;
  if (qs !== undefined) {
    if (!Array.isArray(qs)) errs.push("quickStart: needs an array");
    else qs.forEach((q, qi) => {
      const qw = `quickStart[${qi}]`;
      if (!isRecord(q)) { errs.push(`${qw}: not an object`); return; }
      if (typeof q.label !== "string" || q.label.length === 0) errs.push(`${qw}.label: needs a non-empty label`);
      else if (DIGIT_RE.test(q.label)) errs.push(`${qw}.label: prose must not contain digits`);
      if (typeof q.section !== "string" || !sectionIds.has(q.section)) errs.push(`${qw}.section: unknown section ${String(q.section)}`);
      if (typeof q.icon !== "string" || !iconResolves(q.icon)) errs.push(`${qw}.icon: unresolvable icon key ${String(q.icon)}`);
    });
  }
  return errs;
}

/** ADR-870: the "Start here" quick-start strip entries (empty when the guide has none). */
export function getGuideQuickStart(): readonly GuideQuickStart[] {
  const qs = (guideRaw as unknown as { quickStart?: GuideQuickStart[] }).quickStart;
  return qs ?? [];
}

let cached: readonly GuideSection[] | undefined;

/** All guide sections, validated. Throws when the shipped guide is malformed. */
export function getGuideSections(): readonly GuideSection[] {
  if (cached) return cached;
  const errs = validateGuide();
  if (errs.length) throw new Error(`guide.json invalid:\n${errs.join("\n")}`);
  cached = (guideRaw as unknown as { sections: GuideSection[] }).sections;
  return cached;
}

/** One section by id, or undefined. */
export function guideSection(id: string): GuideSection | undefined {
  return getGuideSections().find((s) => s.id === id);
}

/** One section with every fact resolved to its display string, for ADR-363 to render. */
export function resolvedGuideSection(id: string): ResolvedGuideSection | undefined {
  const s = guideSection(id);
  if (!s) return undefined;
  return {
    id: s.id, title: s.title, icon: s.icon, intro: s.intro,
    glance: s.glance ?? [], tip: s.tip, related: s.related ?? [],
    items: s.items.map((item): ResolvedGuideItem => {
      if ("text" in item) return { kind: "text", text: item.text };
      if ("fact" in item) return { kind: "fact", label: item.label, value: resolveGuideFact(item.fact, item.format), icon: guideFactIcon(item.fact, item.format) };
      if ("creature" in item) return { kind: "creature", ...resolveGuideCreature(item) };
      if ("image" in item) return { kind: "image", image: item.image, caption: item.caption };
      return { kind: "keys", keys: item.keys, label: item.label, ...(item.action ? { action: item.action } : {}), ...(item.actions ? { actions: item.actions } : {}), ...(item.verify ? { verify: item.verify } : {}) };
    }),
  };
}
