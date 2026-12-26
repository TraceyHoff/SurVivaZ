/**
 * Vehicles (engine foundation, docs/VEHICLES.md, ADR-096). Data: data/vehicles.json (schema data/vehicles.schema.json).
 *  - Defs: loadVehicleDefs/validateVehicleDefs; Vehicle.defId = index + 1 (append-only).
 *  - Components (components.ts, appended): Vehicle, VehicleSeats, Driver, Hitch; storage = Container on the vehicle.
 *  - Input: drivers reuse moveX/moveY (or move bits) + Sprint (boost) via applyGameplayInput -> setDriveInput, so bots
 *    (AgentOutput) and every device drive the same way. Enter/exit/hitch/unhitch/station use are validated commands
 *    (installVehicleCommands on the server CommandHandlers, ADR-092 path; Interact -> vehicleInteractCommand).
 *  - gameplay.vehicles (simulation, every peer): deterministic arcade kinematic bicycle model with drift, footprint
 *    collision against movementBlocked (or setVehicleBlocker), trailer pin-joint articulation, riders follow seats.
 *  - Camper interior: usableVehicleStations / addVehicleStationHook; stations usable only while parked.
 *  - Passengers (ADR-371): seat 254 = first free *passenger* seat (never the driver seat); a safe dismount search
 *    (findSafeDismountTile) so nobody is ever dropped inside a solid or deep water; forced ejection
 *    (forceExitVehicle / ejectVehicleOccupants) when a ridden vehicle's entity is gone.
 */
import { roadVehicleMul } from "./roads.js";
import { AnimState as Anim, defineCommand, defineResource, fnv1a, NetId, Transform, Weather, type CommandHandlers, type Entity, type World } from "@engine/core";
import { weatherAt } from "./weather_field.js"; // ADR-868
import { WaterDepth } from "@engine/world";
import raw from "../data/vehicles.json";
import passengersRaw from "../data/vehicle_passengers.json";
import stationsRaw from "../data/stations.json";
import storageRaw from "../data/vehicle_storage.json";
import { AnimState, Container, CONTAINER_MAX_SLOTS, Dead, Driver, Health, Hitch, Mount, Survival, Vehicle, VehicleSeats, VehicleState, VEHICLE_ENGINE_ON, VEHICLE_HEADLIGHTS, VEHICLE_MAX_SEATS } from "./components.js";
import { applyRidingMotion, DrawnDriveRes, DrawnDrivenRes, movementBlocked, waterDepth } from "./systems/movement.js";
import { riverCurrentAt } from "./river_current.js"; // ADR-490: forced rivers push paddle/motor boats downstream
import { isHarnessed, MOUNT_TUNING, mountSpecies } from "./mount_defs.js";
import { GameplayConfig, gameplayDefs, isAuthority } from "./config.js";
import { spendStamina } from "./systems/vitals.js";
import { netIdEntity } from "./vehicle_net.js";
import { hasKeyFor, keyIssueSystem } from "./vehicle_keys.js";
import { Riding, VehicleLock } from "./components.js";

export const VEHICLE_CLASSES = ["bicycle", "car", "truck", "van", "camper", "semi", "trailer", "wagon", "cart", "carriage", "chariot", "boat"] as const;
export type VehicleClass = (typeof VEHICLE_CLASSES)[number];
/** ADR-421: paddle boats — no engine, no fuel; paddling drains the driver's stamina (bicycle-style). */
export const BOAT_CLASSES = ["boat"] as const;
export const isBoatClass = (c: string): boolean => c === "boat";
/** ADR-358: animal-drawn classes — no engine, no fuel, never self-propelled; pulled by a harnessed mount (see below). */
export const DRAWN_CLASSES = ["wagon", "cart", "carriage", "chariot"] as const;
export type DrawnClass = (typeof DRAWN_CLASSES)[number];
export const isDrawnClass = (c: string): boolean => (DRAWN_CLASSES as readonly string[]).includes(c);
export const VEHICLE_SIZES = ["xs", "s", "m", "l", "xl"] as const;
export type VehicleSize = (typeof VEHICLE_SIZES)[number];
/** Vehicle-local offset (ADR-101): x along the heading (+ front), y left (+ = exit side), z up (world z units). */
export interface VehicleAnchor { x: number; y: number; z: number }
/** anchor.x = +offset (front) / -offset (rear); render reads it instead of recomputing (VEHICLES_RENDER.md). */
export interface HitchPoint { at: "front" | "rear"; offset: number; accepts: VehicleClass[]; anchor: VehicleAnchor }
export interface VehicleDef {
  id: string; class: VehicleClass; size: VehicleSize; seats: number; /** one per seat, seat 0 = driver */ seatAnchors: VehicleAnchor[]; mass: number;
  maxSpeed: number; accel: number; brake: number; turn: number; grip: number;
  fuel: { capacity: number; perSecond: number } | null; stamina: { perSecond: number } | null; health: number;
  storage: { slots: number; maxWeight: number }; hitches: HitchPoint[]; interior: { stations: string[] };
  footprint: { length: number; width: number }; collider: { radius: number };
  /** ADR-358: canvas cover on a wagon (same footprint as its uncovered twin); only class wagon may set it true. */
  covered?: boolean;
  /** ADR-358: animal-drawn vehicles only. pullMul multiplies the pulling mount's current gait speed (walk/gallop);
   * the result is capped by maxSpeed (see drawnSpeedCap). */
  drawn?: { pullMul: number };
  /** ADR-479: wind-driven sailboat (class boat, no fuel, no stamina). Only class boat may set it true. */
  sail?: boolean;
}
/** True for an animal-drawn def (class wagon/cart/carriage/chariot). */
export const isDrawnDef = (d: VehicleDef): boolean => isDrawnClass(d.class);
/** True for a paddle-boat def (class boat, ADR-421). */
/** ADR-422: a boat is exactly one of motor (fuel, no stamina) or paddle (stamina, no fuel) — never both, never neither. */
/** ADR-479: a sailboat is the third boat kind (sail, no fuel, no stamina) — wind-driven, with a paddle crawl as the floor. */
export const isSailBoatDef = (d: VehicleDef): boolean => isBoatClass(d.class) && d.sail === true;
export const isBoatDef = (d: VehicleDef): boolean => isBoatClass(d.class);
/** ADR-422: motorboat def (class boat with a fuel tank: motorboat, pontoon, speedboat). */
export const isMotorBoatDef = (d: VehicleDef): boolean => isBoatClass(d.class) && !!d.fuel;
/** ADR-422: paddle-boat def (class boat with stamina, no tank: raft, canoe, rowboat). ADR-479: a sailboat is not a paddle boat. */
export const isPaddleBoatDef = (d: VehicleDef): boolean => isBoatClass(d.class) && !d.fuel && !d.sail;
const STATIONS: Record<string, number> = (stationsRaw as { stations: Record<string, number> }).stations;

export function validateVehicleDefs(defs: readonly VehicleDef[]): string[] {
  const errs: string[] = []; const ids = new Set<string>();
  for (const d of defs) {
    const p = `vehicle ${d.id}`;
    if (ids.has(d.id)) errs.push(`${p}: duplicate id`); ids.add(d.id);
    if (!VEHICLE_CLASSES.includes(d.class)) errs.push(`${p}: class`);
    if (!VEHICLE_SIZES.includes(d.size)) errs.push(`${p}: size`);
    if (!(d.seats >= 0 && d.seats <= VEHICLE_MAX_SEATS) || !Number.isInteger(d.seats)) errs.push(`${p}: seats`);
    if (d.class === "trailer" ? d.seats !== 0 : d.seats < 1) errs.push(`${p}: seats for class`);
    if (d.class === "bicycle" && (d.fuel || !d.stamina)) errs.push(`${p}: bicycles use stamina, not fuel`);
    if (d.class === "boat") {
      const kinds = [d.fuel ? 1 : 0, d.stamina ? 1 : 0, d.sail === true ? 1 : 0].reduce((a, b) => a + b, 0);
      if (kinds !== 1) errs.push(`${p}: boats use exactly one of fuel (motor), stamina (paddling), sail (wind)`);
      if (d.sail === true && (d.fuel || d.stamina)) errs.push(`${p}: sailboats have no fuel or stamina`);
    }
    if (d.sail === true && d.class !== "boat") errs.push(`${p}: sail is only for boats`);
    if (d.class !== "bicycle" && d.class !== "trailer" && d.class !== "boat" && !isDrawnDef(d) && !d.fuel) errs.push(`${p}: motor vehicles need fuel`);
    if (isDrawnDef(d)) {
      if (d.fuel || d.stamina) errs.push(`${p}: drawn vehicles have no engine or stamina drain`);
      if (!d.drawn || !(d.drawn.pullMul > 0 && d.drawn.pullMul <= 2)) errs.push(`${p}: drawn needs pullMul in (0, 2]`);
      if (!(d.maxSpeed > 0)) errs.push(`${p}: drawn needs maxSpeed > 0 (the pull cap)`);
      if (!d.hitches.some((h) => h.at === "front")) errs.push(`${p}: drawn vehicle needs a front hitch (the drawbar pin)`);
    } else if (d.drawn !== undefined) errs.push(`${p}: drawn is only for wagon/cart/carriage/chariot`);
    if (d.covered === true && d.class !== "wagon") errs.push(`${p}: covered is only for wagons`);
    if (!(d.mass > 0) || !(d.health > 0) || !(d.collider.radius > 0) || !(d.footprint.length > 0) || !(d.footprint.width > 0)) errs.push(`${p}: mass/health/footprint/collider`);
    if (!(d.grip >= 0 && d.grip <= 1)) errs.push(`${p}: grip`);
    if (!(d.storage.slots >= 0 && d.storage.slots <= CONTAINER_MAX_SLOTS) || !(d.storage.maxWeight >= 0)) errs.push(`${p}: storage (slots <= ${CONTAINER_MAX_SLOTS})`);
    const fin = (a: VehicleAnchor | undefined): boolean => !!a && [a.x, a.y, a.z].every(Number.isFinite);
    if (!Array.isArray(d.seatAnchors) || d.seatAnchors.length !== d.seats || !d.seatAnchors.every(fin)) errs.push(`${p}: seatAnchors (one {x,y,z} per seat)`);
    const ats = new Set<string>();
    for (const h of d.hitches) {
      if (ats.has(h.at)) errs.push(`${p}: duplicate ${h.at} hitch`); ats.add(h.at);
      if (!fin(h.anchor) || Math.abs(h.anchor.x - (h.at === "front" ? h.offset : -h.offset)) > 1e-6) errs.push(`${p}: ${h.at} hitch anchor.x must be ${h.at === "front" ? "+" : "-"}offset`);
      for (const c of h.accepts) if (!VEHICLE_CLASSES.includes(c)) errs.push(`${p}: hitch accepts ${c}`);
    }
    if (d.class === "trailer" && !d.hitches.some((h) => h.at === "front")) errs.push(`${p}: trailer needs a front hitch`);
    for (const s of d.interior.stations) if (!(s in STATIONS)) errs.push(`${p}: unknown station ${s}`);
  }
  if (defs.length > 0xfffe) errs.push("too many vehicles (u16)");
  return errs;
}
/** Loads (and validates) a vehicles.json document. Throws on errors. */
export function loadVehicleDefs(doc: unknown): VehicleDef[] {
  const defs = (doc as { vehicles: VehicleDef[] }).vehicles; const errs = validateVehicleDefs(defs);
  if (errs.length) throw new Error(`vehicles.json: ${errs.join("; ")}`); return defs;
}
export const VEHICLE_DEFS: readonly VehicleDef[] = loadVehicleDefs(raw);
/** Mixed into the world schema hash (installGameplay) so peers with different vehicles.json refuse to connect. */
export const VEHICLE_DEFS_HASH: number = fnv1a(JSON.stringify(VEHICLE_DEFS)) >>> 0;
export const vehicleDefId = (id: string): number => VEHICLE_DEFS.findIndex((d) => d.id === id) + 1;
export const vehicleDef = (defId: number): VehicleDef | undefined => VEHICLE_DEFS[defId - 1];
export const vehicleDefOf = (world: World, e: Entity): VehicleDef | undefined => vehicleDef(world.getField(e, Vehicle, "defId") ?? 0);
/** ADR-098 class scaling (data/vehicle_storage.json): bike (<= 6) ... semi trailer (96). */
export const VEHICLE_STORAGE = storageRaw as { scale: Record<VehicleClass, number>; max: Record<VehicleClass, number> };
for (const c of VEHICLE_CLASSES) {
  const sc = VEHICLE_STORAGE.scale[c], mx = VEHICLE_STORAGE.max[c];
  if (!(sc > 0) || !(mx >= 1 && mx <= CONTAINER_MAX_SLOTS && Number.isInteger(mx))) throw new Error(`vehicle_storage.json: bad ${c}`);
}
/** Container capacity for a def: base slots scaled by class, clamped to the class max (<= CONTAINER_MAX_SLOTS). Weight unchanged. */
export const storageCapacity = (d: VehicleDef): { slots: number; maxWeight: number } => {
  if (d.storage.slots <= 0) return { slots: 0, maxWeight: d.storage.maxWeight };
  const slots = Math.max(1, Math.min(VEHICLE_STORAGE.max[d.class], CONTAINER_MAX_SLOTS, Math.round(d.storage.slots * VEHICLE_STORAGE.scale[d.class])));
  return { slots, maxWeight: d.storage.maxWeight };
};

// ---- tuning ---------------------------------------------------------------------------------------
export const VEHICLE_TUNING = {
  /** |speed| below this counts as parked (enter, hitch, interior stations). */
  parkedSpeed: 0.25, enterReach: 2, hitchRange: 1.5, stationReach: 2.5,
  boostMul: 1.3, reverseMul: 0.35, rollingDrag: 0.6, exhaustedThrottle: 0.35,
  /** Max trailer angle relative to its tow (rad) before the joint clamps (jackknife limit). */
  maxArticulation: 1.75, impactDamagePerSpeedTon: 4, bounce: 0.2,
  /** ADR-465: wind on boats — a following wind (within 45° of the heading) adds up to windTailMul to
   * maxSpeed at windRefSpeed; motorboats get windMotorMul of it (the engine dominates). Any wind adds a
   * leeward drift of windDriftPerSpeed * windSpeed tiles/s while underway. */
  windTailMul: 0.25, windRefSpeed: 12, windDriftPerSpeed: 0.02, windMotorMul: 0.5, windAlignCos: 0.7071,
  /** ADR-479: sail factor — a sailboat's speed-target multiplier from the wind. A tailwind at windRefSpeed
   * multiplies maxSpeed by (sailPaddleFloor + sailTailMul) = 2.0; headwind, beam wind or calm leaves only
   * the sailPaddleFloor paddle crawl, so the driver is never stranded. */
  sailTailMul: 1.75, sailPaddleFloor: 0.25,
} as const;
/** ADR-465: pure wind bonus for a boat underway (exported for tests; ADR-479 sailboat reuses the drift). */
export function boatWindBonus(windDir: number, windSpeed: number, heading: number, isMotor: boolean): { mul: number; driftX: number; driftY: number } {
  const T = VEHICLE_TUNING;
  const align = Math.cos(windDir - heading);
  const tail = align > T.windAlignCos ? T.windTailMul * Math.min(1, Math.max(0, windSpeed) / T.windRefSpeed) * (isMotor ? T.windMotorMul : 1) : 0;
  const drift = Math.max(0, windSpeed) * T.windDriftPerSpeed;
  return { mul: 1 + tail, driftX: Math.cos(windDir) * drift, driftY: Math.sin(windDir) * drift };
}
/** ADR-479: pure sail factor for a sailboat underway (exported for tests). The sail's drive scales with
 * how much the wind is behind the boat: a full tailwind at windRefSpeed doubles the paddle-equivalent
 * maxSpeed (floor + tail = 2.0); a headwind, beam wind or calm leaves only the 0.25x paddle crawl, so
 * the driver can always limp home. Leeward drift comes from boatWindBonus, shared with every boat. */
export function sailFactor(windDir: number, windSpeed: number, heading: number): number {
  const T = VEHICLE_TUNING;
  const align = Math.cos(windDir - heading);
  return T.sailPaddleFloor + T.sailTailMul * Math.max(0, align) * Math.min(1, Math.max(0, windSpeed) / T.windRefSpeed);
}
/** ADR-371: seat 254 = first free *passenger* seat (seat 255 = first free seat, which is the driver seat for a
 * key-holder). 254 never takes seat 0, so a key-holder can ride as a passenger without stealing the drive. */
export const PASSENGER_SEAT = 254;
/** ADR-371 passenger tunables (data/vehicle_passengers.json — the numbers live in data, never in code). */
export interface VehiclePassengerTuning { dismountSearchRadiusTiles: number; dismountFallbackRadiusTiles: number }
export function loadVehiclePassengerTuning(doc: unknown): VehiclePassengerTuning {
  const d = doc as Partial<VehiclePassengerTuning>;
  if (!(d.dismountSearchRadiusTiles! >= 1 && Number.isInteger(d.dismountSearchRadiusTiles)) || !(d.dismountFallbackRadiusTiles! >= d.dismountSearchRadiusTiles! && Number.isInteger(d.dismountFallbackRadiusTiles))) {
    throw new Error("vehicle_passengers.json: dismountSearchRadiusTiles >= 1 and dismountFallbackRadiusTiles >= it, both integers");
  }
  return { dismountSearchRadiusTiles: d.dismountSearchRadiusTiles!, dismountFallbackRadiusTiles: d.dismountFallbackRadiusTiles! };
}
export const VEHICLE_PASSENGER_TUNING: VehiclePassengerTuning = loadVehiclePassengerTuning(passengersRaw);

// ---- spawn / lookup -------------------------------------------------------------------------------
/** Spawns a vehicle (server). NetId is assigned by net; standalone tests add it themselves. */
/** ADR-519: paint picks stored on Vehicle.paint (1..240). 240 is a multiple of Art's tint-set sizes (12 car, 10 bike), so
 *  (paint - 1) % size is uniform over each set. */
export const VEHICLE_PAINT_PICKS = 240;
/** Deterministic paint pick for a vehicle placed at (x, y) now (world seed + tick + tile): varied, same on every peer. */
export function paintPick(world: World, x: number, y: number): number {
  return 1 + world.rngFor(`vehicle_paint:${Math.floor(x * 4)},${Math.floor(y * 4)}`).int(0, VEHICLE_PAINT_PICKS);
}
export function spawnVehicle(world: World, def: number | string, x: number, y: number, heading = 0): Entity {
  const defId = typeof def === "string" ? vehicleDefId(def) : def; const d = vehicleDef(defId); if (!d) throw new Error(`unknown vehicle ${def}`);
  const e = world.create(); const cap = storageCapacity(d);
  world.add(e, Transform, { x, y, facing: heading })
    .add(e, Vehicle, { defId, heading, fuel: d.fuel?.capacity ?? 0, health: d.health, paint: paintPick(world, x, y) })
    .add(e, Container, { slotCount: cap.slots, maxWeight: cap.maxWeight });
  if (d.seats > 0) world.add(e, VehicleSeats);
  if (d.hitches.length) world.add(e, Hitch);
  if (d.class !== "trailer" && !isDrawnDef(d) && !isPaddleBoatDef(d) && !isSailBoatDef(d)) world.add(e, VehicleState); // trailers, drawn vehicles, paddle boats and sailboats have no engine/lights; motorboats do
  return e;
}
export const netIdOf = (world: World, e: Entity): number => world.getField(e, NetId, "id") ?? 0;
/** Vehicle entity for a NetId (0 / unknown -> undefined). */
export function vehicleByNetId(world: World, id: number): Entity | undefined {
  const e = netIdEntity(world, id); return e !== undefined && world.has(e, Vehicle) ? e : undefined; // O(1) (vehicle_net.ts)
}
const entityByNetId = (world: World, id: number): Entity | undefined => netIdEntity(world, id);
export const isParked = (world: World, v: Entity): boolean => Math.abs(world.getField(v, Vehicle, "speed") ?? 0) < VEHICLE_TUNING.parkedSpeed;
export const ridingVehicle = (world: World, rider: Entity): Entity | undefined => world.has(rider, Driver) ? vehicleByNetId(world, world.getField(rider, Driver, "vehicleNetId")!) : undefined;
const seatsOf = (world: World, v: Entity): ArrayLike<number> | undefined => world.has(v, VehicleSeats) ? (world.get(v, VehicleSeats)!.occupant as ArrayLike<number>) : undefined;
const writeSeat = (world: World, v: Entity, seat: number, id: number): void => {
  const occ = Array.from(world.get(v, VehicleSeats)!.occupant as ArrayLike<number>); occ[seat] = id; world.set(v, VehicleSeats, { occupant: occ });
};

// ---- drive input ------------------------------------------------------------------------------------
export interface DriveInput { x: number; y: number; boost: boolean }
/** Latest drive input per rider entity (sim-local; written in the input phase on every peer). */
export const DriveInputs = defineResource<Map<Entity, DriveInput>>("gameplay.DriveInputs");
export function setDriveInput(world: World, rider: Entity, x: number, y: number, boost: boolean): void {
  let m = world.getResource(DriveInputs); if (!m) world.setResource(DriveInputs, (m = new Map()));
  const len = Math.hypot(x, y); const k = len > 1 ? 1 / len : 1; m.set(rider, { x: x * k, y: y * k, boost });
}
/** Move bits (GameplayActions MoveUp..Right = bits 0..3, Sprint = bit 4) to a screen-iso direction, same as walking. */
export function driveFromBits(actions: number): DriveInput {
  let dx = 0, dy = 0;
  if (actions & 1) { dx -= 1; dy -= 1; } if (actions & 2) { dx += 1; dy += 1; } if (actions & 4) { dx -= 1; dy += 1; } if (actions & 8) { dx += 1; dy -= 1; }
  const l = Math.hypot(dx, dy) || 1; return { x: dx / l, y: dy / l, boost: (actions & 16) !== 0 };
}

// ---- collision --------------------------------------------------------------------------------------
export type VehicleBlocker = (world: World, x0: number, y0: number, x1: number, y1: number) => boolean;
export const VehicleBlockerRes = defineResource<VehicleBlocker>("gameplay.VehicleBlocker");
/** Override world collision for vehicles (tests, custom worlds). Default: movementBlocked at level 0. */
export function setVehicleBlocker(world: World, fn: VehicleBlocker): void { world.setResource(VehicleBlockerRes, fn); }
const blockerOf = (world: World): VehicleBlocker => world.getResource(VehicleBlockerRes) ?? ((w, a, b, c, d) => movementBlocked(w, a, b, c, d, 0));
/** Footprint corners + center for a pose. */
function footprintPoints(d: VehicleDef, x: number, y: number, h: number): [number, number][] {
  const c = Math.cos(h), s = Math.sin(h), hl = d.footprint.length / 2, hw = d.footprint.width / 2;
  return [[x, y], [x + c * hl - s * hw, y + s * hl + c * hw], [x + c * hl + s * hw, y + s * hl - c * hw], [x - c * hl - s * hw, y - s * hl + c * hw], [x - c * hl + s * hw, y - s * hl - c * hw]];
}
function poseBlocked(world: World, d: VehicleDef, x0: number, y0: number, h0: number, x1: number, y1: number, h1: number): boolean {
  const b = blockerOf(world); const a = footprintPoints(d, x0, y0, h0), n = footprintPoints(d, x1, y1, h1);
  for (let i = 0; i < n.length; i++) if (b(world, a[i]![0], a[i]![1], n[i]![0], n[i]![1])) return true;
  return false;
}

// ---- boats on water (ADR-421) -----------------------------------------------------------------------
/** Water drag for a boat at (x, y): 0 on land (beached — cannot move), 0.55 in shallows, 1 in deep water.
 *  Boats never take the road bonus (roadVehicleMul): water is their only surface. */
export const BOAT_WATER_MUL = { shallow: 0.55, deep: 1 } as const;
export function boatWaterMul(world: World, x: number, y: number): number {
  const d = waterDepth(world, x, y);
  return d === WaterDepth.Deep ? BOAT_WATER_MUL.deep : d === WaterDepth.Shallow ? BOAT_WATER_MUL.shallow : 0;
}
/**
 * Boat collision: every footprint point of the destination pose must sit on water (waterDepth != None) —
 * a boat that reaches the shore stops (beaching), it never clips onto land — and must clear the same
 * terrain-height / edge / solid blockers a land vehicle clears, with the water tiles passable (swim = true
 * in movementBlocked, so swimTiles do not block). A custom VehicleBlocker override (tests) is honoured
 * as-is, plus the water check. No sinking in this slice: a boat at rest on water stays afloat.
 */
export function boatPoseBlocked(world: World, d: VehicleDef, x0: number, y0: number, h0: number, x1: number, y1: number, h1: number): boolean {
  const a = footprintPoints(d, x0, y0, h0), n = footprintPoints(d, x1, y1, h1);
  const custom = world.getResource(VehicleBlockerRes);
  for (let i = 0; i < n.length; i++) {
    if (waterDepth(world, n[i]![0], n[i]![1]) === WaterDepth.None) return true;
    if (custom ? custom(world, a[i]![0], a[i]![1], n[i]![0], n[i]![1]) : movementBlocked(world, a[i]![0], a[i]![1], n[i]![0], n[i]![1], 0, true)) return true;
  }
  return false;
}

// ---- physics ----------------------------------------------------------------------------------------
const wrap = (a: number): number => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const hitchOf = (d: VehicleDef, at: "front" | "rear"): HitchPoint | undefined => d.hitches.find((h) => h.at === at);
/** World position of a hitch point for a pose. */
export function hitchPoint(d: VehicleDef, at: "front" | "rear", x: number, y: number, heading: number): { x: number; y: number } | undefined {
  const h = hitchOf(d, at); if (!h) return undefined; const s = at === "front" ? 1 : -1;
  return { x: x + Math.cos(heading) * h.offset * s, y: y + Math.sin(heading) * h.offset * s };
}

// ---- animal-drawn vehicles (ADR-358) ----------------------------------------------------------------------
/** Gap (tiles) between a mount's rear and the drawbar pin its drawn vehicle hitches to. */
export const DRAWN_HITCH_GAP = 0.3;
/** Rear hitch pin of a mount at (x, y, facing): behind it by half its body length (mounts.json size.lengthM) + the gap. */
export function mountRearPinPos(x: number, y: number, facing: number, species: number): { x: number; y: number } {
  const r = (mountSpecies(species)?.size.lengthM ?? 2) / 2 + DRAWN_HITCH_GAP;
  return { x: x - Math.cos(facing) * r, y: y - Math.sin(facing) * r };
}
/**
 * Pose a mount tows from. A ridden mount's rider already moved in the input phase (applyRidingInput) and mountSystem
 * snaps the mount to the rider later this tick, so the rider's Transform is the mount's pose for this tick; an
 * unridden mount tows from its own Transform (one tick of lag while it wanders, as with any trailer).
 */
export function mountTowPose(world: World, m: Entity): { x: number; y: number; facing: number; species: number } | undefined {
  const t = world.get(m, Transform); if (!t) return undefined;
  const species = world.getField(m, Mount, "species") ?? 0;
  const rider = riderOfMount(world, m);
  if (rider !== undefined) { const rt = world.get(rider, Transform); if (rt) return { x: rt.x, y: rt.y, facing: rt.facing ?? t.facing ?? 0, species }; }
  return { x: t.x, y: t.y, facing: t.facing ?? 0, species };
}
/** The rider currently linked both ways to mount `m` (Mount.riderNetId <-> Riding.mountNetId), else undefined. */
export function riderOfMount(world: World, m: Entity): Entity | undefined {
  const riderId = world.getField(m, Mount, "riderNetId") ?? 0; if (!riderId) return undefined;
  const rider = netIdEntity(world, riderId);
  return rider !== undefined && world.getField(rider, Riding, "mountNetId") === netIdOf(world, m) ? rider : undefined;
}
/** Rear hitch pin of mount `m` (undefined when it has no Transform). */
export const mountRearPin = (world: World, m: Entity): { x: number; y: number } | undefined => {
  const pose = mountTowPose(world, m); return pose ? mountRearPinPos(pose.x, pose.y, pose.facing, pose.species) : undefined;
};
/** A mount counts as parked when its rider (if any) is stopped; an unridden mount is parked. */
export const mountParked = (world: World, m: Entity): boolean => {
  const rider = riderOfMount(world, m);
  return rider === undefined || Math.abs(world.getField(rider, Riding, "speed") ?? 0) < VEHICLE_TUNING.parkedSpeed;
};
/**
 * Speed cap (tiles/s) for a drawn vehicle pulled by a mount species at its current gait: the mount's walk/gallop
 * speed times the def's data-driven pullMul, capped by the def's maxSpeed. A galloping horse (9.6) pulls a chariot
 * (x1.2) at 11.5 but a large wagon (x0.55) at 5.0; a walking horse (5.4) pulls that wagon at 2.97.
 */
export function drawnSpeedCap(d: VehicleDef, species: number, galloping: boolean): number {
  const sp = mountSpecies(species); if (!sp || !d.drawn) return 0;
  return Math.min(d.maxSpeed, (galloping ? sp.gallop : sp.walk) * d.drawn.pullMul);
}
/**
 * RideTowCap hook (registered by installVehicleCraft): the cap a mount must hold to while it tows a drawn
 * vehicle, so the pin joint never has to drag a wagon faster than its cap. Undefined when nothing is towed.
 * ADR-360: keyed by the mount itself (a wagon driver steers the same mount a rider would).
 */
export function drawnTowCap(world: World, mount: Entity, galloping: boolean): number | undefined {
  const towId = world.getField(mount, Hitch, "towNetId") ?? 0; if (!towId) return undefined;
  const v = netIdEntity(world, towId); if (v === undefined) return undefined;
  const d = vehicleDefOf(world, v); if (!d || !isDrawnDef(d)) return undefined;
  return drawnSpeedCap(d, world.getField(mount, Mount, "species") ?? 0, galloping);
}

// ---- ADR-360: driver-seat riding ------------------------------------------------------------------------
/** Sim-local ground speed of a mount driven from a wagon's driver seat (like DriveInputs: rebuilt from inputs,
 * never replicated or persisted — a reload or a rejoin ramps back up from 0). */
export const DrawnDriveSpeeds = defineResource<Map<Entity, number>>("gameplay.DrawnDriveSpeeds");
const drawnSpeeds = (world: World): Map<Entity, number> => { let m = world.getResource(DrawnDriveSpeeds); if (!m) world.setResource(DrawnDriveSpeeds, (m = new Map())); return m; };
/** Forget a driven mount's speed (driver left, hitch removed, mount died) so the next drive ramps up from 0. */
export function clearDrawnDriveSpeed(world: World, mount: Entity): void { world.getResource(DrawnDriveSpeeds)?.delete(mount); }
/**
 * ADR-360: the DrawnDrive hook — the seat-0 driver of a hitched drawn vehicle steers the pulling mount with the
 * same riding motion a mounted rider gets (applyRidingMotion), and the vehicle follows on the pin joint exactly as
 * ADR-358 built it. Precedence: a mount with its own rider is steered by that rider, never by the wagon driver —
 * the rider is on the animal and their input runs first in the same input phase; the driver's input is dropped.
 * Sprint is the gallop (a motor vehicle's boost); driving never builds an auto-sprint run-up (ADR-289) and never
 * drains the driver's stamina. The drawnSpeedCap still applies (the tow cap inside applyRidingMotion).
 * Returns true when the driver drove the mount.
 */
export function driveDrawnVehicle(world: World, driver: Entity, actions: number, dt: number, analog?: { x?: number | undefined; y?: number | undefined }): boolean {
  if (!world.has(driver, Driver) || world.getField(driver, Driver, "seat") !== 0) return false;
  const v = ridingVehicle(world, driver); if (v === undefined) return false;
  const d = vehicleDefOf(world, v); if (!d || !isDrawnDef(d)) return false;
  const mount = entityByNetId(world, world.getField(v, Hitch, "parentNetId") ?? 0);
  if (mount === undefined || !world.has(mount, Mount) || world.has(mount, Dead)) { if (mount !== undefined) clearDrawnDriveSpeed(world, mount); return false; }
  if (riderOfMount(world, mount) !== undefined) { clearDrawnDriveSpeed(world, mount); return false; } // the mount's own rider steers
  const species = world.getField(mount, Mount, "species") ?? 0;
  const h = world.get(mount, Health); const hurt = !!h && h.hp < h.max * MOUNT_TUNING.lowHpFrac;
  const speeds = drawnSpeeds(world);
  const next = applyRidingMotion(world, mount, species, speeds.get(mount) ?? 0, hurt, actions, dt, analog, driver);
  if (next > 0) speeds.set(mount, next); else speeds.delete(mount);
  if (isAuthority(world)) { // the mount's gait anim follows its driven speed, like mountSystem does for ridden mounts
    const sp = mountSpecies(species);
    const want = next < 0.05 ? Anim.Idle : next > (sp?.walk ?? 5) + 0.3 ? Anim.Run : Anim.Walk;
    const cur = world.getField(mount, AnimState, "anim");
    if (cur !== undefined && cur !== want && cur !== Anim.Hurt && cur !== Anim.Eat) world.set(mount, AnimState, { anim: want, startTick: world.tick });
  }
  return true;
}
/** ADR-360: true when `mount` tows a drawn vehicle whose driver seat (seat 0) is occupied — the mount is being
 * steered from the wagon, so the animal AI must not wander it (population.ts skips it, like a ridden mount). */
export function drawnDriven(world: World, mount: Entity): boolean {
  const towId = world.getField(mount, Hitch, "towNetId") ?? 0; if (!towId) return false;
  const v = entityByNetId(world, towId); if (v === undefined || !world.has(v, VehicleSeats)) return false;
  return (seatsOf(world, v)?.[0] ?? 0) !== 0;
}

/** One tick of a powered vehicle (pure state step; exported for tests/tools). windMul scales the speed
 * target (ADR-465: a following wind on a boat); 1 = no wind effect. */
export function stepVehicleKinematics(d: VehicleDef, s: { x: number; y: number; speed: number; heading: number; drift: number; steer: number }, inp: DriveInput, throttleCap: number, dt: number, surfaceMul = 1, windMul = 1): void {
  const T = VEHICLE_TUNING; const mag = Math.min(1, Math.hypot(inp.x, inp.y));
  let target = 0, steerTarget = 0;
  if (mag > 1e-3) {
    const want = Math.atan2(inp.y, inp.x); const diff = wrap(want - s.heading);
    const reverse = Math.abs(diff) > 2.4 && s.speed <= 0.5; // pull back -> reverse
    target = (reverse ? -T.reverseMul : 1) * mag * Math.min(1, throttleCap) * d.maxSpeed * surfaceMul * windMul * (inp.boost ? T.boostMul : 1);
    steerTarget = clamp(reverse ? wrap(diff + Math.PI) * -1 : diff, -0.6, 0.6);
    if (!reverse && Math.abs(diff) > Math.PI / 2 && s.speed > 1) target = 0; // braking into a U-turn
  }
  // longitudinal: accelerate toward target, brake when opposing, drag otherwise
  const dv = target - s.speed;
  const rate = target === 0 ? Math.max(T.rollingDrag, d.brake * 0.25) : Math.sign(dv) !== Math.sign(s.speed) && s.speed !== 0 ? d.brake : d.accel;
  s.speed += clamp(dv, -rate * dt, rate * dt);
  // steering + kinematic bicycle yaw (wheelbase ~ 0.6 length), capped by def.turn
  s.steer += clamp(steerTarget - s.steer, -4 * dt, 4 * dt);
  const L = d.footprint.length * 0.6; const yaw = clamp((s.speed * Math.tan(s.steer)) / L, -d.turn, d.turn);
  s.heading = wrap(s.heading + yaw * dt);
  // drift: velocity direction lags heading by (1 - grip); boost at speed loosens grip
  const grip = clamp(d.grip - (inp.boost && Math.abs(s.speed) > d.maxSpeed * 0.7 ? 0.25 : 0), 0.05, 1);
  s.drift = clamp(wrap(s.drift - yaw * dt) * (1 - grip * Math.min(1, dt * 12)), -0.9, 0.9);
  const va = s.heading + s.drift;
  s.x += Math.cos(va) * s.speed * dt; s.y += Math.sin(va) * s.speed * dt;
}

function stepPowered(world: World, v: Entity, d: VehicleDef, dt: number, inputs: Map<Entity, DriveInput> | undefined, riders: Map<number, Entity>): void {
  const T = VEHICLE_TUNING; const t = world.get(v, Transform)!; const st = world.get(v, Vehicle)!;
  const seats = seatsOf(world, v); const driver = seats && seats[0] ? riders.get(seats[0]) : undefined;
  const inp = (driver !== undefined && !world.has(driver, Dead) && inputs?.get(driver)) || { x: 0, y: 0, boost: false };
  let cap = 1, fuel = st.fuel;
  const mag = Math.min(1, Math.hypot(inp.x, inp.y));
  if (d.fuel) { if (fuel <= 0) cap = 0; else fuel = Math.max(0, fuel - d.fuel.perSecond * mag * (inp.boost ? T.boostMul : 1) * dt); }
  if (d.stamina && driver !== undefined && world.has(driver, Survival)) {
    const sta = world.getField(driver, Survival, "stamina")!;
    if (sta <= 0) cap = T.exhaustedThrottle;
    else if (mag > 0) spendStamina(world, driver, Math.min(sta, d.stamina.perSecond * mag * (inp.boost ? 2 : 1) * dt), dt); // pedalling pauses regen
  }
  if (st.health <= 0) cap = 0;
  const s = { x: t.x, y: t.y, speed: st.speed, heading: st.heading, drift: st.drift, steer: st.steer };
  if (mag === 0 && s.speed === 0 && s.steer === 0 && s.drift === 0) return; // at rest: no writes
  const boat = isBoatDef(d);
  // ADR-465: wind on boats — following wind lifts the speed target, and any wind pushes the hull
  // leeward while underway (a parked boat does not drift: the early return above already fired).
  const wv = boat ? weatherAt(world, t.x, t.y) : undefined; // ADR-868: wind at the boat
  const wb = wv ? boatWindBonus(wv.windDir, wv.windSpeed, st.heading, isMotorBoatDef(d)) : undefined;
  // ADR-479: a sailboat's speed target comes from the sail, not the paddle/motor wind bonus — the
  // wind IS the engine. Leeward drift is shared with every boat (boatWindBonus above).
  const windMul = isSailBoatDef(d) && wv ? sailFactor(wv.windDir, wv.windSpeed, st.heading) : wb?.mul ?? 1;
  stepVehicleKinematics(d, s, inp, cap, dt, boat ? boatWaterMul(world, t.x, t.y) : roadVehicleMul(world, t.x, t.y), windMul); // ADR-421: boats take water drag, never the road bonus
  if (wb) { s.x += wb.driftX * dt; s.y += wb.driftY * dt; }
  let health = st.health;
  const blocked = boat ? boatPoseBlocked : poseBlocked;
  if (blocked(world, d, t.x, t.y, st.heading, s.x, s.y, s.heading)) {
    // per-axis slide (keeps the free component); if the slide keeps < half the step it is an impact: stop, bounce, damage
    const want = Math.hypot(s.x - t.x, s.y - t.y);
    if (!blocked(world, d, t.x, t.y, st.heading, s.x, t.y, s.heading)) s.y = t.y;
    else if (!blocked(world, d, t.x, t.y, st.heading, t.x, s.y, s.heading)) s.x = t.x;
    else { s.x = t.x; s.y = t.y; }
    if (Math.hypot(s.x - t.x, s.y - t.y) < want * 0.5) {
      s.x = t.x; s.y = t.y; if (blocked(world, d, t.x, t.y, st.heading, t.x, t.y, s.heading)) s.heading = st.heading;
      health = Math.max(0, health - Math.abs(s.speed) * (d.mass / 1000) * T.impactDamagePerSpeedTon);
      s.speed = -s.speed * T.bounce; s.drift = 0;
    } else s.speed *= 0.9; // scraping along a wall
  }
  // ADR-490: river current — a forced river pushes a paddle/motor boat downstream. It is applied
  // AFTER the propulsion blocked check, with its own slide, so a current pinning a boat against a
  // shore does not trip the scraping branch above (which damps s.speed 10% per tick — a boat
  // drifting downstream along a bank would crawl to a stop). A drift moves the hull; it never
  // damps the propulsion speed. A sailboat answers to wind only. A parked boat does not drift
  // (the early return above), like the wind drift. The water check only runs on a river tile
  // (edited dry riverbed: a river on the map, not in the world).
  if (boat && !isSailBoatDef(d)) {
    const cur = riverCurrentAt(world, s.x, s.y);
    if (cur && waterDepth(world, s.x, s.y) !== WaterDepth.None) {
      const cs = gameplayDefs(world).movement.riverCurrentTilesPerSec * dt;
      const nx = s.x + cur.x * cs, ny = s.y + cur.y * cs;
      if (!blocked(world, d, s.x, s.y, s.heading, nx, ny, s.heading)) { s.x = nx; s.y = ny; }
      else if (!blocked(world, d, s.x, s.y, s.heading, nx, s.y, s.heading)) s.x = nx;
      else if (!blocked(world, d, s.x, s.y, s.heading, s.x, ny, s.heading)) s.y = ny;
      // else fully blocked: the current holds the boat against the shore, no movement, no damage
    }
  }
  if (Math.abs(s.speed) < 1e-3 && mag === 0) s.speed = 0;
  if (Math.abs(s.steer) < 1e-3 && mag === 0) s.steer = 0;
  if (Math.abs(s.drift) < 1e-3) s.drift = 0;
  world.set(v, Vehicle, { speed: s.speed, heading: s.heading, drift: s.drift, steer: s.steer, fuel, health });
  world.set(v, Transform, { x: s.x, y: s.y, facing: s.heading });
}

/** Pin joint: the trailer's front hitch sits on the tow's rear hitch; heading follows the drawbar. A mount tow
 * (ADR-358) pins the drawn vehicle's front hitch to the mount's rear pin instead (no Vehicle def on the tow). */
function stepTrailer(world: World, tr: Entity, d: VehicleDef, tow: Entity, dt: number): void {
  const t = world.get(tr, Transform)!; const prevH = world.getField(tr, Vehicle, "heading")!;
  const front = hitchOf(d, "front"); if (!front) return;
  let pin: { x: number; y: number } | undefined; let towHeading: number; let towSpeed: number;
  if (world.has(tow, Mount)) {
    const pose = mountTowPose(world, tow); if (!pose) return;
    pin = mountRearPinPos(pose.x, pose.y, pose.facing, pose.species); towHeading = pose.facing; towSpeed = 1; // mount: speed from displacement below
  } else {
    const td = vehicleDefOf(world, tow); if (!td) return;
    const tt = world.get(tow, Transform)!; const th = world.getField(tow, Vehicle, "heading")!;
    pin = hitchPoint(td, "rear", tt.x, tt.y, th); towHeading = th; towSpeed = world.getField(tow, Vehicle, "speed")!;
  }
  if (!pin) return;
  let h = Math.atan2(pin.y - t.y, pin.x - t.x);
  const rel = wrap(h - towHeading); if (Math.abs(rel) > VEHICLE_TUNING.maxArticulation) h = wrap(towHeading + Math.sign(rel) * VEHICLE_TUNING.maxArticulation);
  const x = pin.x - Math.cos(h) * front.offset, y = pin.y - Math.sin(h) * front.offset;
  if (x === t.x && y === t.y && h === prevH) return;
  const moved = Math.hypot(x - t.x, y - t.y);
  // motor tows keep the legacy per-tick displacement (sign = tow direction); a mount tow reports true tiles/s
  const speed = world.has(tow, Mount) ? moved / Math.max(dt, 1e-6) : (towSpeed >= 0 ? moved : -moved);
  world.set(tr, Vehicle, { heading: h, speed });
  world.set(tr, Transform, { x, y, facing: h });
}

/** gameplay.vehicles: drive powered vehicles, then trailers in chain order, then seat riders. Deterministic on every peer. */
export function vehicleSystem(world: World, dt: number): void {
  if (world.tick % 20 === 0 && world.isRegistered(VehicleLock)) keyIssueSystem(world); // ADR-109 legacy migration + owed keys
  if (world.tick % 20 === 0 && world.getResource(GameplayConfig)?.role !== "client") for (const v of world.query([Vehicle, Transform])) { // ADR-519: saves from before Vehicle.paint load as 0
    if (world.getField(v, Vehicle, "paint") === 0) { const t = world.get(v, Transform)!; world.setField(v, Vehicle, "paint", paintPick(world, t.x, t.y)); }
  }
  const inputs = world.getResource(DriveInputs); const riders = new Map<number, Entity>();
  for (const r of world.query([Driver, NetId])) riders.set(world.getField(r, NetId, "id")!, r);
  const vs = [...world.query([Vehicle, Transform])];
  if (vs.length === 0) { // no vehicles at all: every rider is dangling (ADR-371) — eject them, don't strand them
    for (const [, r] of riders) if (!world.has(r, Dead)) forceExitVehicle(world, r);
    return;
  }
  const byNet = new Map<number, Entity>(); for (const v of vs) { const id = netIdOf(world, v); if (id) byNet.set(id, v); }
  const sorted = [...vs].sort((a, b) => netIdOf(world, a) - netIdOf(world, b) || a - b);
  const trailers: Entity[] = [];
  for (const v of sorted) {
    const d = vehicleDefOf(world, v); if (!d) continue;
    const parent = world.getField(v, Hitch, "parentNetId") ?? 0;
    // hitched vehicles are posed by their parent and never self-drive — a motor tow, or a mount tow (ADR-358 drawn)
    const parentEntity = parent ? entityByNetId(world, parent) : undefined;
    if (parentEntity !== undefined && (world.has(parentEntity, Vehicle) || world.has(parentEntity, Mount))) { trailers.push(v); continue; }
    if (d.class !== "trailer" && !isDrawnDef(d)) stepPowered(world, v, d, dt, inputs, riders);
    else if (world.getField(v, Vehicle, "speed")) world.setField(v, Vehicle, "speed", 0); // trailer / drawn, unhitched: stays put
  }
  // chain order: a trailer goes after its parent (depth-first from roots; cycles are refused at hitch time)
  const done = new Set<Entity>(); const depth = (e: Entity, n = 0): number => { const p = byNet.get(world.getField(e, Hitch, "parentNetId") ?? 0); return p !== undefined && n < 8 && trailers.includes(p) ? depth(p, n + 1) + 1 : 0; };
  for (const tr of [...trailers].sort((a, b) => depth(a) - depth(b) || netIdOf(world, a) - netIdOf(world, b))) {
    if (done.has(tr)) continue; done.add(tr); stepTrailer(world, tr, vehicleDefOf(world, tr)!, entityByNetId(world, world.getField(tr, Hitch, "parentNetId")!)!, dt);
  }
  // riders follow; a rider whose vehicle entity is gone (destroyed / despawned out from under them — no in-sim
  // path destroys a vehicle today, wrecked ones persist and are repairable) is ejected to a safe tile instead of
  // sitting frozen in limbo with a dangling Driver. O(riders), piggybacked on the loop that already runs.
  for (const [, r] of riders) {
    const v = byNet.get(world.getField(r, Driver, "vehicleNetId")!);
    if (v === undefined) { if (!world.has(r, Dead)) forceExitVehicle(world, r); continue; }
    const vt = world.get(v, Transform)!; const rt = world.get(r, Transform);
    if (rt && (rt.x !== vt.x || rt.y !== vt.y || rt.facing !== vt.facing)) world.set(r, Transform, { x: vt.x, y: vt.y, facing: vt.facing });
    if (world.has(r, AnimState) && !world.has(r, Dead) && world.getField(r, AnimState, "anim") !== Anim.Sit) world.set(r, AnimState, { anim: Anim.Sit, startTick: world.tick });
  }
}

// ---- commands (ADR-092: humans and bots both go through validate + handle) --------------------------
/** seat 255 = first free seat. */
export const VehicleEnterCmd = defineCommand("gameplay.vehicleEnter", { target: "u32", seat: "u8" });
export const VehicleExitCmd = defineCommand("gameplay.vehicleExit", {});
/** target = trailer, tow = vehicle whose rear hitch receives it. */
export const VehicleHitchCmd = defineCommand("gameplay.vehicleHitch", { target: "u32", tow: "u32" });
export const VehicleUnhitchCmd = defineCommand("gameplay.vehicleUnhitch", { target: "u32" });
/** Use interior station index (into def.interior.stations) of a parked vehicle. */
export const VehicleStationCmd = defineCommand("gameplay.vehicleStation", { target: "u32", station: "u8" });
export const VEHICLE_COMMANDS = [VehicleEnterCmd, VehicleExitCmd, VehicleHitchCmd, VehicleUnhitchCmd, VehicleStationCmd] as const;
/** Vehicle toggles (ADR-101), registered after VEHICLE_CRAFT_COMMANDS (append-only). on: 0 off, 1 on, 2 toggle. Driver only. */
export const VehicleEngineCmd = defineCommand("gameplay.vehicleEngine", { target: "u32", on: "u8" });
export const VehicleHeadlightsCmd = defineCommand("gameplay.vehicleHeadlights", { target: "u32", on: "u8" });
export const VEHICLE_STATE_COMMANDS = [VehicleEngineCmd, VehicleHeadlightsCmd] as const;
export const VEHICLE_ENTITY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  [VehicleEngineCmd.name]: ["target"], [VehicleHeadlightsCmd.name]: ["target"],
  [VehicleEnterCmd.name]: ["target"], [VehicleHitchCmd.name]: ["target", "tow"], [VehicleUnhitchCmd.name]: ["target"], [VehicleStationCmd.name]: ["target"],
};

const dist = (world: World, a: Entity, b: Entity): number => { const p = world.get(a, Transform), q = world.get(b, Transform); return p && q ? Math.hypot(p.x - q.x, p.y - q.y) : Infinity; };
const reachOf = (d: VehicleDef): number => d.footprint.length / 2 + VEHICLE_TUNING.enterReach;

export function validateEnter(world: World, actor: Entity, v: Entity, seat: number): string | undefined {
  if (world.has(actor, Dead)) return "dead";
  if (world.has(actor, Driver) || (world.isRegistered(Riding) && world.has(actor, Riding))) return "already_riding"; // ADR-319: not while on a mount
  if (!world.isAlive(v) || !world.has(v, Vehicle)) return "not_vehicle";
  const d = vehicleDefOf(world, v); if (!d || d.seats === 0) return "no_seats";
  if (!netIdOf(world, v) || !netIdOf(world, actor)) return "no_net_id";
  if ((world.getField(v, Vehicle, "health") ?? 0) <= 0) return "wrecked";
  if (dist(world, actor, v) > reachOf(d)) return "too_far";
  if (Math.abs(world.getField(v, Vehicle, "speed") ?? 0) > 1) return "moving";
  const occ = seatsOf(world, v)!;
  const key = hasKeyFor(world, actor, v); // ADR-109: the driver seat needs the matching key; passengers don't
  if (seat === 255) { for (let i = key ? 0 : 1; i < d.seats; i++) if (!occ[i]) return undefined; return key || d.seats > 1 ? "full" : "no_key"; }
  if (seat === PASSENGER_SEAT) { for (let i = 1; i < d.seats; i++) if (!occ[i]) return undefined; return d.seats > 1 ? "full" : "no_passenger_seats"; }
  if (seat >= d.seats) return "bad_seat";
  if (seat === 0 && !key) return "no_key";
  return occ[seat] ? "seat_taken" : undefined;
}
export function enterVehicle(world: World, actor: Entity, v: Entity, seat = 255): string | undefined {
  const r = validateEnter(world, actor, v, seat); if (r) return r;
  const d = vehicleDefOf(world, v)!; const occ = seatsOf(world, v)!;
  if (seat === 255) for (seat = hasKeyFor(world, actor, v) ? 0 : 1; seat < d.seats && occ[seat]; seat++);
  else if (seat === PASSENGER_SEAT) for (seat = 1; seat < d.seats && occ[seat]; seat++);
  writeSeat(world, v, seat, netIdOf(world, actor));
  world.add(actor, Driver, { vehicleNetId: netIdOf(world, v), seat });
  return undefined;
}
/** First free passenger seat (1..n-1), or undefined when the vehicle has none free. Never seat 0. */
export function firstFreePassengerSeat(world: World, v: Entity): number | undefined {
  const d = vehicleDefOf(world, v); const occ = seatsOf(world, v); if (!d || !occ) return undefined;
  for (let i = 1; i < d.seats; i++) if (!occ[i]) return i;
  return undefined;
}
/** True when seat 0 is occupied — the vehicle already has a driver (a passenger may board). */
export const vehicleHasDriver = (world: World, v: Entity): boolean => (seatsOf(world, v)?.[0] ?? 0) !== 0;
/** Board as a passenger: first free seat >= 1, never the driver seat. "full" when none is free,
 * "no_passenger_seats" on a single-seat vehicle. The command form is seat 254 (see PASSENGER_SEAT). */
export const enterVehicleAsPassenger = (world: World, actor: Entity, v: Entity): string | undefined => enterVehicle(world, actor, v, PASSENGER_SEAT);
/**
 * ADR-371 safe dismount search. Candidates, in order:
 *  1. the legacy exit point beside the vehicle (left side, width/2 + 0.6 — the ADR-360 spot), when it is safe;
 *  2. tile centres on expanding Chebyshev rings around the vehicle tile, out to `radius`, nearest the legacy
 *     point first (so the familiar side wins) — land and shallow water first, deep water only on a second pass
 *     (a rider at ground level can swim, but wading out beats swimming out).
 * A candidate is safe when it sits outside the vehicle's footprint and `movementBlocked` (terrain, walls/doors,
 * solid cells at the rider's level) does not block the step from the vehicle to it. Deterministic: fixed ring
 * order, ties broken by tile coords, no rng. O(local tiles) only — never a scan over entities; called on exit,
 * never per tick. Returns undefined when no safe tile exists inside `radius`.
 */
export function findSafeDismountTile(world: World, actor: Entity, cx: number, cy: number, heading: number, halfLength: number, halfWidth: number, level: number, radius: number): { x: number; y: number } | undefined {
  const side = halfWidth + 0.6;
  const lx = cx - Math.sin(heading) * side, ly = cy + Math.cos(heading) * side; // legacy left-side exit point
  const blocked = (x: number, y: number, swim: boolean): boolean => movementBlocked(world, cx, cy, x, y, level, swim, actor);
  if (!blocked(lx, ly, false) && waterDepth(world, lx, ly) !== WaterDepth.Deep) return { x: lx, y: ly };
  const tx0 = Math.floor(cx), ty0 = Math.floor(cy);
  const ch = Math.cos(heading), sh = Math.sin(heading);
  const outside = (x: number, y: number): boolean => {
    const dx = x - cx, dy = y - cy; const ax = ch * dx + sh * dy, ay = -sh * dx + ch * dy;
    return Math.abs(ax) > halfLength + 0.3 || Math.abs(ay) > halfWidth + 0.3;
  };
  // One pass per water tier (0 = land/shallow, 1 = deep): rings ascending, nearest the legacy point first.
  for (let tier = 0; tier < 2; tier++) {
    for (let r = 1; r <= radius; r++) {
      const ring: { x: number; y: number; d: number; tx: number; ty: number }[] = [];
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = tx0 + dx + 0.5, y = ty0 + dy + 0.5; if (!outside(x, y)) continue;
        const deep = waterDepth(world, x, y) === WaterDepth.Deep;
        if (tier === 0 ? deep : !deep) continue;
        ring.push({ x, y, d: Math.hypot(x - lx, y - ly), tx: tx0 + dx, ty: ty0 + dy });
      }
      ring.sort((a, b) => a.d - b.d || a.tx - b.tx || a.ty - b.ty);
      for (const c of ring) if (!blocked(c.x, c.y, tier === 1)) return { x: c.x, y: c.y };
    }
  }
  return undefined;
}
/** Building level of a rider (same rule movement applies: Transform.z / levelHeight, clamped to ground). */
const riderLevel = (world: World, actor: Entity): number => {
  const t = world.get(actor, Transform); if (!t) return 0;
  return Math.max(0, Math.round((t.z ?? 0) / gameplayDefs(world).building.levelHeight));
};
/** Safe spot beside vehicle `v` for `actor`, inside the normal search radius. Undefined when none exists. */
export function safeDismountTile(world: World, actor: Entity, v: Entity): { x: number; y: number } | undefined {
  const d = vehicleDefOf(world, v); const t = world.get(v, Transform); if (!d || !t) return undefined;
  return findSafeDismountTile(world, actor, t.x, t.y, world.getField(v, Vehicle, "heading") ?? 0, d.footprint.length / 2, d.footprint.width / 2, riderLevel(world, actor), VEHICLE_PASSENGER_TUNING.dismountSearchRadiusTiles);
}
export function exitVehicle(world: World, actor: Entity): string | undefined {
  if (!world.has(actor, Driver)) return "not_riding";
  const v = ridingVehicle(world, actor); const seat = world.getField(actor, Driver, "seat")!;
  // No safe tile, no exit: the rider stays seated (seat kept, Driver kept) and retries later — when the vehicle
  // has moved on, or a tile frees up. Never strand a rider inside a solid, a wall, or deep water. A moving
  // vehicle may still be left (the ADR-360 exit-while-driving case): the spot is found at the current pose.
  if (v !== undefined) {
    const spot = safeDismountTile(world, actor, v);
    if (!spot) return "no_safe_spot";
    world.remove(actor, Driver); world.getResource(DriveInputs)?.delete(actor);
    if (seat === 0) { // ADR-360: the wagon driver left — the mount's driven speed ramps up from 0 next time
      const m = entityByNetId(world, world.getField(v, Hitch, "parentNetId") ?? 0); if (m !== undefined) clearDrawnDriveSpeed(world, m);
    }
    if (world.getField(actor, AnimState, "anim") === Anim.Sit) world.set(actor, AnimState, { anim: Anim.Idle, startTick: world.tick });
    if (seatsOf(world, v)?.[seat] === netIdOf(world, actor)) writeSeat(world, v, seat, 0);
    world.set(actor, Transform, { x: spot.x, y: spot.y });
    return undefined;
  }
  // The vehicle entity is already gone: free the seat reference and leave the rider where they stand.
  world.remove(actor, Driver); world.getResource(DriveInputs)?.delete(actor);
  if (world.getField(actor, AnimState, "anim") === Anim.Sit) world.set(actor, AnimState, { anim: Anim.Idle, startTick: world.tick });
  return undefined;
}
/**
 * ADR-371 forced exit (vehicle destroyed / despawned, or a caller that must get a rider out now): always
 * succeeds. Tries the fallback radius around the vehicle's pose (or the rider's own position when the vehicle
 * is gone); when even that finds nothing, the rider stays exactly where they already stand — never moved onto
 * an unchecked tile. The seat is freed and the Driver component removed either way.
 */
export function forceExitVehicle(world: World, actor: Entity): string | undefined {
  if (!world.has(actor, Driver)) return "not_riding";
  const v = ridingVehicle(world, actor); const seat = world.getField(actor, Driver, "seat")!;
  world.remove(actor, Driver); world.getResource(DriveInputs)?.delete(actor);
  if (seat === 0 && v !== undefined) {
    const m = entityByNetId(world, world.getField(v, Hitch, "parentNetId") ?? 0); if (m !== undefined) clearDrawnDriveSpeed(world, m);
  }
  if (world.getField(actor, AnimState, "anim") === Anim.Sit) world.set(actor, AnimState, { anim: Anim.Idle, startTick: world.tick });
  if (v !== undefined && seatsOf(world, v)?.[seat] === netIdOf(world, actor)) writeSeat(world, v, seat, 0);
  const t = world.get(actor, Transform); if (!t) return undefined;
  const R = VEHICLE_PASSENGER_TUNING.dismountFallbackRadiusTiles;
  let spot: { x: number; y: number } | undefined;
  if (v !== undefined) spot = safeDismountTile(world, actor, v) ?? undefined;
  if (spot === undefined && v !== undefined) {
    const d = vehicleDefOf(world, v); const vt = world.get(v, Transform);
    if (d && vt) spot = findSafeDismountTile(world, actor, vt.x, vt.y, world.getField(v, Vehicle, "heading") ?? 0, d.footprint.length / 2, d.footprint.width / 2, riderLevel(world, actor), R);
  }
  if (spot === undefined) spot = findSafeDismountTile(world, actor, t.x, t.y, t.facing ?? 0, 0.5, 0.5, riderLevel(world, actor), R);
  if (spot) world.set(actor, Transform, { x: spot.x, y: spot.y });
  return undefined;
}
/** Force every occupant of `v` out to a safe tile (O(seats)). The API a vehicle-destruction path must call;
 * no in-sim path destroys a vehicle entity today — wrecked vehicles persist and are repairable, so the live
 * safety net for a vanished vehicle is the vehicleSystem dangling-rider ejection above. */
export function ejectVehicleOccupants(world: World, v: Entity): void {
  const occ = seatsOf(world, v); if (!occ) return;
  for (let seat = 0; seat < occ.length; seat++) {
    const id = occ[seat] ?? 0; if (!id) continue;
    const rider = entityByNetId(world, id);
    if (rider !== undefined && world.has(rider, Driver) && world.getField(rider, Driver, "vehicleNetId") === netIdOf(world, v)) forceExitVehicle(world, rider);
  }
}

/**
 * Hitch validation. Two tow kinds share the Hitch link (parentNetId on the trailer, towNetId on the tow):
 *  - motor tow: a Vehicle whose rear hitch accepts the trailer's class AND whose class the trailer's front hitch
 *    accepts (the ADR-096 allowlists);
 *  - mount tow (ADR-358): a tamed mount (Mount, never a Vehicle) pulling a drawn vehicle (wagon/cart/carriage/
 *    chariot). The drawn def's front hitch `accepts` is empty — mounts are not a vehicle class, so the rule is
 *    the drawn class itself, not the allowlist. Motor classes cannot tow drawn vehicles and mounts cannot tow
 *    motor trailers; both are "incompatible". A mount tow also needs a harness (ADR-359): an unharnessed mount
 *    is refused as "no_harness" — the Harness item is the hook-up, and unhitching (vehicleUnhitch) is the detach.
 */
export function validateHitch(world: World, actor: Entity, trailer: Entity, tow: Entity): string | undefined {
  if (world.has(actor, Dead)) return "dead";
  if (trailer === tow || !world.has(trailer, Vehicle)) return "not_vehicle";
  const td = vehicleDefOf(world, trailer); if (!td) return "not_vehicle";
  const towIsMount = world.has(tow, Mount), towIsVehicle = world.has(tow, Vehicle);
  if (!towIsMount && !towIsVehicle) return "not_vehicle";
  if (!netIdOf(world, trailer) || !netIdOf(world, tow)) return "no_net_id";
  if (isDrawnDef(td) && !towIsMount) return "incompatible"; // motor classes cannot tow drawn vehicles
  if (!isDrawnDef(td) && towIsMount) return "incompatible"; // mounts cannot tow motor trailers
  if (world.getField(trailer, Hitch, "parentNetId")) return "already_hitched";
  if (world.getField(tow, Hitch, "towNetId")) return "tow_busy";
  if (isDrawnDef(td)) {
    if (world.has(tow, Dead)) return "not_vehicle";
    if (!hitchOf(td, "front")) return "no_hitch";
    if (!isParked(world, trailer) || !mountParked(world, tow)) return "moving";
    if (!isHarnessed(world, tow)) return "no_harness"; // ADR-359: only a harnessed mount may tow a drawn vehicle
    const pin = mountRearPin(world, tow); const tt = world.get(trailer, Transform)!;
    const front = hitchPoint(td, "front", tt.x, tt.y, world.getField(trailer, Vehicle, "heading")!)!;
    if (!pin || !front) return "no_hitch";
    if (Math.hypot(pin.x - front.x, pin.y - front.y) > VEHICLE_TUNING.hitchRange) return "too_far";
    if (Math.min(dist(world, actor, trailer), dist(world, actor, tow)) > reachOf(td) + 2) return "actor_too_far";
    return undefined;
  }
  const wd = vehicleDefOf(world, tow); if (!wd) return "not_vehicle";
  const front = hitchOf(td, "front"), rear = hitchOf(wd, "rear");
  if (!front || !rear) return "no_hitch";
  if (!front.accepts.includes(wd.class) || !rear.accepts.includes(td.class)) return "incompatible";
  // no cycles: tow must not be (transitively) towed by trailer
  for (let p = tow, n = 0; n < 16; n++) { const pid = world.getField(p, Hitch, "parentNetId") ?? 0; if (!pid) break; if (pid === netIdOf(world, trailer)) return "cycle"; const q = vehicleByNetId(world, pid); if (q === undefined) break; p = q; }
  if (!isParked(world, trailer) || !isParked(world, tow)) return "moving";
  const tt = world.get(trailer, Transform)!, wt = world.get(tow, Transform)!;
  const a = hitchPoint(td, "front", tt.x, tt.y, world.getField(trailer, Vehicle, "heading")!)!, b = hitchPoint(wd, "rear", wt.x, wt.y, world.getField(tow, Vehicle, "heading")!)!;
  if (Math.hypot(a.x - b.x, a.y - b.y) > VEHICLE_TUNING.hitchRange) return "too_far";
  if (Math.min(dist(world, actor, trailer), dist(world, actor, tow)) > reachOf(td) + 2) return "actor_too_far";
  return undefined;
}
export function hitchVehicles(world: World, actor: Entity, trailer: Entity, tow: Entity): string | undefined {
  const r = validateHitch(world, actor, trailer, tow); if (r) return r;
  if (!world.has(tow, Hitch)) world.add(tow, Hitch); // mounts (ADR-358) carry Hitch only once they tow; legacy mounts may lack it
  world.setField(trailer, Hitch, "parentNetId", netIdOf(world, tow)); world.setField(tow, Hitch, "towNetId", netIdOf(world, trailer));
  return undefined;
}
export function validateUnhitch(world: World, actor: Entity, trailer: Entity): string | undefined {
  if (world.has(actor, Dead)) return "dead";
  if (!world.isAlive(trailer) || !world.has(trailer, Hitch)) return "not_vehicle";
  const pid = world.getField(trailer, Hitch, "parentNetId") ?? 0; if (!pid) return "not_hitched";
  const tow = entityByNetId(world, pid); // ADR-358: the tow may be a mount, not only a Vehicle
  if (tow !== undefined && world.has(tow, Vehicle) && !isParked(world, tow)) return "moving";
  if (tow !== undefined && world.has(tow, Mount) && !mountParked(world, tow)) return "moving";
  const d = vehicleDefOf(world, trailer); if (d && dist(world, actor, trailer) > reachOf(d) + 2 && (tow === undefined || dist(world, actor, tow) > reachOf(d) + 2)) return "actor_too_far";
  return undefined;
}
export function unhitchVehicle(world: World, actor: Entity, trailer: Entity): string | undefined {
  const r = validateUnhitch(world, actor, trailer); if (r) return r;
  const pid = world.getField(trailer, Hitch, "parentNetId")!; const tow = entityByNetId(world, pid);
  world.setField(trailer, Hitch, "parentNetId", 0); world.setField(trailer, Vehicle, "speed", 0);
  if (tow !== undefined && world.getField(tow, Hitch, "towNetId") === netIdOf(world, trailer)) world.setField(tow, Hitch, "towNetId", 0);
  if (tow !== undefined && world.has(tow, Mount)) clearDrawnDriveSpeed(world, tow); // ADR-360: detached — the next drive ramps up from 0
  return undefined;
}

// ---- engine / headlights (ADR-101) -------------------------------------------------------------------
export const vehicleFlags = (world: World, v: Entity): number => world.getField(v, VehicleState, "flags") ?? 0;
export const isEngineOn = (world: World, v: Entity): boolean => (vehicleFlags(world, v) & VEHICLE_ENGINE_ON) !== 0;
export const headlightsOn = (world: World, v: Entity): boolean => (vehicleFlags(world, v) & VEHICLE_HEADLIGHTS) !== 0;
/** Driver (seat 0) of a powered vehicle; the engine bit needs a motor (bicycles have lights but no engine). */
export function validateVehicleToggle(world: World, actor: Entity, v: Entity, bit: number, on: number): string | undefined {
  if (world.has(actor, Dead)) return "dead";
  if (!world.isAlive(v) || !world.has(v, Vehicle)) return "not_vehicle";
  if (on > 2) return "bad_value";
  const d = vehicleDefOf(world, v); if (!d) return "not_vehicle";
  if (d.class === "trailer" || isDrawnDef(d) || isPaddleBoatDef(d) || isSailBoatDef(d)) return "no_controls"; // trailers, drawn vehicles, paddle boats and sailboats have no engine/lights; motorboats do
  if (bit === VEHICLE_ENGINE_ON && !d.fuel) return "no_engine";
  if (!netIdOf(world, actor) || world.getField(actor, Driver, "vehicleNetId") !== netIdOf(world, v) || world.getField(actor, Driver, "seat") !== 0) return "not_driver";
  if (bit === VEHICLE_ENGINE_ON && on !== 0 && (world.getField(v, Vehicle, "health") ?? 0) <= 0) return "wrecked";
  if (bit === VEHICLE_ENGINE_ON && on !== 0 && !hasKeyFor(world, actor, v)) return "no_key";
  return undefined;
}
export function setVehicleToggle(world: World, actor: Entity, v: Entity, bit: number, on: number): string | undefined {
  const r = validateVehicleToggle(world, actor, v, bit, on); if (r) return r;
  if (!world.has(v, VehicleState)) world.add(v, VehicleState); // vehicles from pre-ADR-101 saves
  const f = vehicleFlags(world, v); const want = on === 2 ? !(f & bit) : on === 1;
  const nf = want ? f | bit : f & ~bit; if (nf !== f) world.setField(v, VehicleState, "flags", nf);
  return undefined;
}

/** Client helper (render cutaway): NetId of the vehicle `playerEid` rides, or null. */
export function localPlayerVehicle(world: World, playerEid: Entity): number | null {
  if (!world.isAlive(playerEid) || !world.has(playerEid, Driver)) return null;
  return world.getField(playerEid, Driver, "vehicleNetId") || null;
}

// ---- interior stations (camper hook API) ------------------------------------------------------------
export interface VehicleStation { index: number; key: string; kind: number }
/** Survival wires station behaviour here: onUse runs after validation (parked, in reach / seated). */
export interface VehicleStationHook { readonly name: string; onUse(world: World, player: Entity, vehicle: Entity, station: VehicleStation): void }
export const VehicleStationHooksRes = defineResource<VehicleStationHook[]>("gameplay.VehicleStationHooks");
export function addVehicleStationHook(world: World, hook: VehicleStationHook): void {
  let hs = world.getResource(VehicleStationHooksRes); if (!hs) world.setResource(VehicleStationHooksRes, (hs = []));
  if (hs.some((h) => h.name === hook.name)) throw new Error(`duplicate vehicle station hook ${hook.name}`); hs.push(hook);
}
/** Interior stations of a vehicle (empty for non-campers). */
export const vehicleStations = (world: World, v: Entity): VehicleStation[] => (vehicleDefOf(world, v)?.interior.stations ?? []).map((key, index) => ({ index, key, kind: STATIONS[key]! }));
/** Stations `player` can use right now: vehicle parked and player seated in it or within stationReach of it. */
export function usableVehicleStations(world: World, player: Entity, v: Entity): VehicleStation[] {
  if (!world.has(v, Vehicle) || world.has(player, Dead) || !isParked(world, v)) return [];
  const inside = world.getField(player, Driver, "vehicleNetId") === netIdOf(world, v) && netIdOf(world, v) !== 0;
  const d = vehicleDefOf(world, v)!;
  if (!inside && dist(world, player, v) > d.footprint.length / 2 + VEHICLE_TUNING.stationReach) return [];
  return vehicleStations(world, v);
}
export function useVehicleStation(world: World, player: Entity, v: Entity, index: number): string | undefined {
  if (!world.has(v, Vehicle)) return "not_vehicle";
  if (!isParked(world, v)) return vehicleStations(world, v).length ? "moving" : "no_station";
  const st = usableVehicleStations(world, player, v).find((s) => s.index === index); if (!st) return "no_station";
  for (const h of world.getResource(VehicleStationHooksRes) ?? []) h.onUse(world, player, v, st);
  return undefined;
}
/** CraftingStation-style lookup for Survival: station kinds usable by `player` from any nearby parked vehicle. */
export function nearbyVehicleStationKinds(world: World, player: Entity): Set<number> {
  const out = new Set<number>();
  for (const v of world.query([Vehicle, Transform])) for (const s of usableVehicleStations(world, player, v)) out.add(s.kind);
  return out;
}

/** What Interact does for a vehicle target: exit when riding, else enter (seat 255) - caller makes the command.
 * ADR-371: `asPassenger` enters with seat 254 (first free passenger seat, never the driver seat) — the client
 * sends that when the vehicle already has a driver, so a key-holder boards as a passenger instead of taking
 * the wheel. */
export function vehicleInteractCommand(world: World, player: Entity, target: Entity | undefined, opts?: { asPassenger?: boolean }): { def: typeof VehicleEnterCmd | typeof VehicleExitCmd; values: Record<string, number> } | undefined {
  if (world.has(player, Driver)) return { def: VehicleExitCmd, values: {} };
  if (target !== undefined && world.has(target, VehicleSeats)) return { def: VehicleEnterCmd, values: { target, seat: opts?.asPassenger ? PASSENGER_SEAT : 255 } };
  return undefined;
}

/** Server: register vehicle command handlers (validate -> rejection reason, same path as bots, ADR-092). */
export function installVehicleCommands(world: World, handlers: CommandHandlers): void {
  const run = (fn: () => string | undefined): void => { const r = fn(); if (r) throw new Error(r); };
  handlers.on(VehicleEnterCmd, { validate: (v, c) => validateEnter(world, c.actor, v.target as Entity, v.seat), handle: (v, c) => run(() => enterVehicle(world, c.actor, v.target as Entity, v.seat)) });
  handlers.on(VehicleExitCmd, { validate: (_v, c) => (world.has(c.actor, Driver) ? undefined : "not_riding"), handle: (_v, c) => run(() => exitVehicle(world, c.actor)) });
  handlers.on(VehicleHitchCmd, { validate: (v, c) => validateHitch(world, c.actor, v.target as Entity, v.tow as Entity), handle: (v, c) => run(() => hitchVehicles(world, c.actor, v.target as Entity, v.tow as Entity)) });
  handlers.on(VehicleUnhitchCmd, { validate: (v, c) => validateUnhitch(world, c.actor, v.target as Entity), handle: (v, c) => run(() => unhitchVehicle(world, c.actor, v.target as Entity)) });
  for (const [def, bit] of [[VehicleEngineCmd, VEHICLE_ENGINE_ON], [VehicleHeadlightsCmd, VEHICLE_HEADLIGHTS]] as const)
    handlers.on(def, { validate: (v, c) => validateVehicleToggle(world, c.actor, v.target as Entity, bit, v.on), handle: (v, c) => run(() => setVehicleToggle(world, c.actor, v.target as Entity, bit, v.on)) });
  handlers.on(VehicleStationCmd, { validate: (v, c) => (usableVehicleStations(world, c.actor, v.target as Entity).some((s) => s.index === v.station) ? undefined : "no_station"), handle: (v, c) => run(() => useVehicleStation(world, c.actor, v.target as Entity, v.station)) });
}
