/**
 * ADR-590 electricity tier: power data (data/power.json) and the per-piece power spec lookup.
 * Kept import-light (json + types only) so building/place.ts and systems can read it without import cycles.
 */
import raw from "../../data/power.json";

export type PowerRole = "source" | "battery" | "consumer" | "pylon";
export type PowerSourceKind = "fuel" | "solar" | "wind" | "water";
/** "work" (ADR-597/598): in use only while the piece's Working flag is on (a powered machine mid-batch, a sprinkler spraying, a camera ringing). */
export type PowerUse = "switch" | "craft" | "food" | "grow" | "always" | "work";
export type ThermostatMode = "heat" | "cool";
export interface ThermostatSpec {
  readonly mode: ThermostatMode;
  readonly minF: number;
  readonly maxF: number;
  readonly defaultF: number;
  readonly radius: number;
}
export interface PowerSpec {
  readonly role: PowerRole; readonly kind?: PowerSourceKind; readonly produce?: number; readonly watts?: number;
  /** battery / solar-generator capacity (Wh of sim time) and max charge / discharge (W) */
  readonly store?: number; readonly rate?: number;
  /** link reach in tiles (see power.json $comment) */
  readonly reach: number;
  readonly use?: PowerUse; readonly speed?: number; readonly heat?: number; readonly heatRadius?: number;
  /** water mills: "on" = stands in water, "adjacent" = beside a water tile */
  readonly water?: "on" | "adjacent";
  /** fridge / freezer: food temperature while powered (C) */
  readonly coldC?: number;
  /** ADR-596: powered building tier — holds its interior at poweredTier.holdC while powered */
  readonly room?: boolean;
  /** Player-settable thermostat climate control (electric_heater 65..90 F, air_conditioner 0..65 F). */
  readonly thermostat?: ThermostatSpec;
}
export interface PowerData {
  everyTicks: number; topologyEveryTicks: number; standbyFraction: number;
  solar: { seasonMul: Record<string, number>; weatherMul: Record<string, number>; shadeRadius: number; shadePerTree: number; shadeMax: number };
  wind: { cutIn: number; rated: number; cutOut: number; largeHubMul: number; shelterRadius: number; shelterPerTree: number; shelterMax: number };
  water: { riverMul: number; shallowRiverMul: number; stillMul: number };
  fuel: { liquidSeconds: Record<string, number>; solidMul: number; minLoad: number };
  hydroponics: { growMul: number; yieldMul: number; tempMinC: number; tempMaxC: number; diseaseResist: number; spots: number; fertilizerItems: Record<string, number> };
  poweredTier: { tier: string; watts: Record<string, number>; lightRadius: number; heat: number; heatRadius: number; pieces: string[]; holdC: number; holdTauS: number; driftTauS: number; roomRadius: number };
  battery: { warmC: number; coldC: number; warmPerDay: number; coldPerDay: number; coldWarnC: number; tempEverySolves: number };
  heatFromDraw: { wattsPerC: number; minC: number; maxC: number; radius: number; bigRadius: number; bigWatts: number; generatorC: number };
  pieces: Record<string, PowerSpec>;
}
export const POWER: PowerData = raw as unknown as PowerData;
/** Tier index of the powered building tier in tiers.json (resolved lazily by key; -1 = absent). */
let poweredTierIdx: number | undefined;
export function poweredTierIndex(tiers: readonly { key: string }[]): number {
  if (poweredTierIdx === undefined) poweredTierIdx = tiers.findIndex((t) => t.key === POWER.poweredTier.tier);
  return poweredTierIdx;
}
const TIER_PIECES = new Set(POWER.poweredTier.pieces);
/** ADR-590: may this tiered piece be built in the powered tier? */
export const poweredTierAllowed = (key: string): boolean => TIER_PIECES.has(key);
const tierSpecs = new Map<string, PowerSpec>();
/** Spec of a powered-tier piece: always-on consumer (light + heat while powered). */
function tierSpec(key: string, family: string): PowerSpec {
  let s = tierSpecs.get(key); if (s) return s;
  const fam = key === "pillar" ? "pillar" : family === "foundation" ? "foundation" : family === "floor" ? "floor" : "wall";
  s = { role: "consumer", watts: POWER.poweredTier.watts[fam] ?? 20, reach: 0, use: "always", heat: POWER.poweredTier.heat, heatRadius: POWER.poweredTier.heatRadius, room: true };
  tierSpecs.set(key, s); return s;
}
/** Power spec of a piece def at a tier (undefined = not part of the grid). `tiers` = defs.tiers. */
export function powerSpecFor(def: { key?: string; family?: string; tiered?: boolean } | undefined, tier: number, tiers: readonly { key: string }[]): PowerSpec | undefined {
  const key = def?.key; if (!key) return undefined;
  const s = POWER.pieces[key]; if (s) return s;
  if (def.tiered && tier === poweredTierIndex(tiers) && TIER_PIECES.has(key)) return tierSpec(key, def.family ?? "");
  return undefined;
}
/** True for any electricity-tier piece key (fixed pieces only; powered-tier pieces are tier-dependent). */
export const isPowerPieceKey = (key: string | undefined): boolean => !!key && key in POWER.pieces;

/**
 * ADR-596: why a source makes what it makes (PowerInfo.why). Weather reasons are WEATHER + the Weather kind id
 * (1 rain, 2 storm, 3 snow, 4 fog, 5 overcast, 7 blizzard). Plain numbers (not a const enum) so the client reads them too.
 */
export const POWER_WHY = {
  none: 0, off: 1, night: 2, lowSun: 3, underground: 4, calm: 5, lightWind: 6, tooWindy: 7, frozen: 8, noFlow: 9,
  noFuel: 10, idle: 11, shallow: 12, sunny: 13, strongWind: 14, flowing: 15, running: 16, shaded: 17, sheltered: 18, weather: 32,
} as const;
const WEATHER_WHY: Record<number, string> = { 1: "Rain", 2: "Storm", 3: "Snow", 4: "Light fog", 5: "Cloudy", 6: "Heat haze", 7: "Blizzard", 8: "Windy", 9: "Cold snap", 11: "Medium fog", 12: "Heavy fog" };
const WHY_TEXT: Record<number, string> = {
  1: "Off", 2: "Night", 3: "Low sun", 4: "No sky above", 5: "Calm", 6: "Light wind", 7: "Too windy", 8: "Frozen",
  9: "No flowing water", 10: "No fuel", 11: "Idle", 12: "Slow stream", 13: "Sunny", 14: "Strong wind", 15: "Flowing", 16: "Running",
  17: "Shaded by trees", 18: "Sheltered by trees",
};
/** Short label for a PowerInfo.why code ("" = nothing to say). */
export function powerWhyText(why: number): string {
  if (why >= POWER_WHY.weather) return WEATHER_WHY[why - POWER_WHY.weather] ?? "Cloudy";
  return WHY_TEXT[why] ?? "";
}

/** ADR-596: heat (deg C at the centre, radius tiles) a powered piece gives off while active. Pieces with their own heat keep
 *  it (heater 16 C; the powered tier 0 — its thermostat sets the room instead); others scale with their draw. */
export function powerHeatOf(spec: PowerSpec): { c: number; r: number } {
  const h = POWER.heatFromDraw;
  if (spec.heat !== undefined) return { c: spec.heat, r: spec.heatRadius ?? 3 };
  if (spec.role === "source") return spec.kind === "fuel" ? { c: h.generatorC, r: h.bigRadius } : { c: 0, r: 0 };
  if ((spec.role !== "consumer" && spec.role !== "pylon") || !spec.watts) return { c: 0, r: 0 };
  return { c: Math.max(h.minC, Math.min(h.maxC, spec.watts / h.wattsPerC)), r: spec.watts >= h.bigWatts ? h.bigRadius : h.radius };
}
/** ADR-596: battery self-discharge, fraction of capacity per in-game day at an air temperature (deg C). */
export function batteryLossPerDay(tempC: number): number {
  const b = POWER.battery;
  if (tempC >= b.warmC) return b.warmPerDay;
  if (tempC <= b.coldC) return b.coldPerDay;
  return b.warmPerDay + (b.coldPerDay - b.warmPerDay) * (b.warmC - tempC) / (b.warmC - b.coldC);
}

/** Exact Fahrenheit <-> Celsius helpers for thermostat climate regulation. */
export const fToC = (f: number): number => ((f - 32) * 5) / 9;
export const cToF = (c: number): number => (c * 9) / 5 + 32;
/** Clamp a requested target temperature (deg F) into a thermostat piece's authoritative integer range. */
export function clampThermostatF(spec: ThermostatSpec, f: number): number {
  if (!Number.isFinite(f)) return spec.defaultF;
  return Math.max(spec.minF, Math.min(spec.maxF, Math.round(f)));
}
