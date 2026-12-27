/**
 * ADR-596: powered-tier interiors (thermostat). Each powered-tier piece carries PoweredRoom.tempC (the grid eases it toward
 * poweredTier.holdC while powered and lets it drift toward the outside air when not). An ENCLOSED spot reads the mean of
 * the powered-tier pieces within poweredTier.roomRadius on its level; shelteredAirTemp, the exposure system (felt) and
 * the HUD gauge all use this one lookup. Import-light (core + components + data) so systems/environment.ts can use it.
 * Cost: a per-world cell bucket of PoweredRoom pieces rebuilt at most once a second (pieces do not move); a lookup is a
 * 3x3 cell scan.
 * ADR-602: the mean only counts pieces of the spot's OWN room (StructureIndex.roomBoundary, the same flood fill
 * that decides enclosure, cached per structure version). A floor / foundation counts when its tile is in the
 * room; a wall counts when it is on the room's boundary and the space across it is not a different enclosed
 * room — so the room next door no longer reads this room's temperature through the shared wall, while a wall
 * facing an open hall or the outdoors still counts. When the spot is in no enclosed room (an open region, or a
 * room too big for the fill), the plain radius mean is kept, as before.
 */
import { Transform, type Entity, type World } from "@engine/core";
import { BuildPiece, Dead, EdgeSide, Power, PoweredRoom, Thermostat } from "../components.js";
import { gameplayDefs } from "../config.js";
import { structures, type StructureIndex } from "../building/structure.js";
import { heatTransmitOfEdge, roomVentRetention, structuralRoomOpennessAt } from "../building/shelter.js";
import { clampThermostatF, fToC, POWER, type ThermostatSpec } from "./data.js";

const CELL = 8;
interface Bucket { at: number; cells: Map<string, Entity[]> }
const CACHE = new WeakMap<World, Bucket>();
function bucket(world: World): Bucket {
  const at = Math.floor(world.tick / 20); let b = CACHE.get(world);
  if (b && b.at === at) return b;
  const cells = new Map<string, Entity[]>();
  for (const e of world.query([PoweredRoom, Transform])) {
    if (world.has(e, Dead)) continue;
    const x = world.getField(e, Transform, "x")!, y = world.getField(e, Transform, "y")!;
    const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`; (cells.get(k) ?? cells.set(k, []).get(k)!).push(e);
  }
  b = { at, cells }; CACHE.set(world, b); return b;
}
/** Drop the cached buckets (tests; a placed piece shows up within a second anyway). */
export function invalidatePoweredRooms(world: World): void { CACHE.delete(world); }
type RoomBoundary = NonNullable<ReturnType<StructureIndex["roomBoundary"]>>;
/** ADR-602: is this powered piece part of the room `room` (the spot's own enclosed region)? */
function inRoom(idx: StructureIndex, room: RoomBoundary, edges: ReadonlySet<Entity>, e: Entity, ex: number, ey: number, level: number): boolean {
  if (edges.has(e)) { // a boundary wall of the room: counts unless another enclosed room lies across it
    for (const b of room.edges) {
      if (b.piece !== e) continue;
      const [ax, ay, bx, by] = b.side === EdgeSide.North ? [b.tx, b.ty - 1, b.tx, b.ty] : [b.tx - 1, b.ty, b.tx, b.ty];
      const other = idx.roomBoundary(ax, ay, level) === room ? idx.roomBoundary(bx, by, level) : idx.roomBoundary(ax, ay, level);
      return other === undefined || other === room;
    }
    return true;
  }
  return idx.roomBoundary(Math.floor(ex), Math.floor(ey), level) === room;
}
/** Interior temperature of the powered-tier room at (x, y, z), or undefined when no powered-tier piece is near. */
export function poweredRoomTempAt(world: World, x: number, y: number, z = 0): number | undefined {
  if (!world.isRegistered(PoweredRoom)) return undefined;
  const b = bucket(world); if (!b.cells.size) return undefined;
  const r = POWER.poweredTier.roomRadius; const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
  const idx = structures(world);
  const level = Math.max(0, Math.round(z / gameplayDefs(world).building.levelHeight));
  const room = idx.roomBoundary(Math.floor(x), Math.floor(y), level);
  const edges: ReadonlySet<Entity> = room ? new Set(room.edges.map((e) => e.piece)) : new Set();
  let sum = 0, n = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const e of b.cells.get(`${cx + dx},${cy + dy}`) ?? []) {
    const t = world.getField(e, PoweredRoom, "tempC"); if (t === undefined || Number.isNaN(t)) continue;
    const ex = world.getField(e, Transform, "x")!, ey = world.getField(e, Transform, "y")!, ez = world.getField(e, Transform, "z") ?? 0;
    if (Math.abs(ez - z) > 1.5 || Math.hypot(ex - x, ey - y) > r) continue;
    if (room && !inRoom(idx, room, edges, e, ex, ey, level)) continue; // ADR-602: not through walls
    sum += t; n++;
  }
  return n ? sum / n : undefined;
}
/** Exponential approach (pure). */
export const approachTemp = (cur: number, target: number, dt: number, tau: number): number => cur + (target - cur) * (1 - Math.exp(-dt / Math.max(1e-6, tau)));

/** Thermostat spec of a build piece (electric_heater / air_conditioner), or undefined. */
export function thermostatSpecOf(world: World, e: Entity): ThermostatSpec | undefined {
  if (!world.isAlive(e) || !world.has(e, BuildPiece)) return undefined;
  const key = gameplayDefs(world).pieces.get(world.getField(e, BuildPiece, "type") ?? 0)?.key;
  return key ? POWER.pieces[key]?.thermostat : undefined;
}

/** Effective integer target temperature (deg F) of a thermostat piece (clamped to its spec). */
export function thermostatTargetF(world: World, e: Entity): number | undefined {
  const spec = thermostatSpecOf(world, e);
  if (!spec) return undefined;
  const raw = world.isRegistered(Thermostat) && world.has(e, Thermostat) ? world.getField(e, Thermostat, "targetF") : undefined;
  return clampThermostatF(spec, raw ?? spec.defaultF);
}

interface ThermEntry { readonly e: Entity; readonly x: number; readonly y: number; readonly z: number; readonly spec: ThermostatSpec; readonly targetF: number }
interface ThermBucket { at: number; cells: Map<string, ThermEntry[]> }
const THERM_CACHE = new WeakMap<World, ThermBucket>();

/** Drop the cached thermostat spatial bucket (on thermostat setpoint / power state change or tests). */
export function invalidateThermostats(world: World): void { THERM_CACHE.delete(world); }

function thermBucket(world: World): ThermBucket {
  const at = Math.floor(world.tick / 20);
  let b = THERM_CACHE.get(world);
  if (b && b.at === at) return b;
  const cells = new Map<string, ThermEntry[]>();
  if (world.isRegistered(Power) && world.isRegistered(BuildPiece)) {
    const defs = gameplayDefs(world);
    for (const e of world.query([Power, BuildPiece, Transform])) {
      if (world.has(e, Dead)) continue;
      if ((world.getField(e, Power, "active") ?? 0) === 0) continue;
      const key = defs.pieces.get(world.getField(e, BuildPiece, "type") ?? 0)?.key;
      const spec = key ? POWER.pieces[key]?.thermostat : undefined;
      if (!spec) continue;
      const x = world.getField(e, Transform, "x")!, y = world.getField(e, Transform, "y")!, z = world.getField(e, Transform, "z") ?? 0;
      const raw = world.isRegistered(Thermostat) && world.has(e, Thermostat) ? world.getField(e, Thermostat, "targetF") : undefined;
      const targetF = clampThermostatF(spec, raw ?? spec.defaultF);
      const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
      (cells.get(k) ?? cells.set(k, []).get(k)!).push({ e, x, y, z, spec, targetF });
    }
  }
  b = { at, cells };
  THERM_CACHE.set(world, b);
  return b;
}

/** Thermal air transmission across edge walls along the segment (ax, ay) -> (bx, by) at floor level. */
function segmentHeatTransmit(world: World, idx: StructureIndex, ax: number, ay: number, bx: number, by: number, level: number): number {
  if (idx.edges.size === 0) return 1;
  const d = Math.hypot(bx - ax, by - ay);
  const n = Math.max(1, Math.ceil(d * 3));
  let f = 1;
  let px = Math.floor(ax), py = Math.floor(ay);
  for (let i = 1; i <= n; i++) {
    const x = Math.floor(ax + ((bx - ax) * i) / n), y = Math.floor(ay + ((by - ay) * i) / n);
    if (x !== px) { f *= heatTransmitOfEdge(world, idx, Math.max(x, px), py, level, EdgeSide.West); if (f === 0) return 0; }
    if (y !== py) { f *= heatTransmitOfEdge(world, idx, x, Math.max(y, py), level, EdgeSide.North); if (f === 0) return 0; }
    px = x; py = y;
  }
  return f;
}

/**
 * Apply active powered Heater (65..90 F, heating only) and Air Conditioner (0..65 F, cooling only)
 * thermostat regulation at (x, y, z) on top of baseTempC:
 *  - Inside a sealed room: holds the exact target setpoint (heaters never cool, ACs never warm).
 *  - When doors/windows are open: heated/cooled air escapes toward outside air proportional to room ventilation.
 *  - Outdoors: distance-tapered effect near the unit; solid walls & closed doors block cross-room bleed.
 *  - Multiple units combine without overshooting past their setpoints.
 */
export function applyThermostatAt(world: World, x: number, y: number, z: number, baseTempC: number): number {
  if (!world.isRegistered(Power)) return baseTempC;
  const b = thermBucket(world);
  if (!b.cells.size) return baseTempC;
  const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
  const idx = structures(world);
  const level = Math.max(0, Math.round(z / gameplayDefs(world).building.levelHeight));
  const tx = Math.floor(x), ty = Math.floor(y);
  const covered = idx.count > 0 && idx.grid.isCovered(tx, ty, level);
  const room = covered ? (idx.roomBoundary(tx, ty, level) ?? idx.structuralRoomBoundary(tx, ty, level)) : undefined;
  const retention = covered ? roomVentRetention(structuralRoomOpennessAt(world, x, y, z)) : 1;

  let heated = baseTempC;
  let cooled = baseTempC;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const list = b.cells.get(`${cx + dx},${cy + dy}`);
    if (!list) continue;
    for (const u of list) {
      if (Math.abs(u.z - z) > 1.5) continue;
      const d = Math.hypot(u.x - x, u.y - y);
      const uTx = Math.floor(u.x), uTy = Math.floor(u.y);
      const uCovered = idx.count > 0 && idx.grid.isCovered(uTx, uTy, level);
      const uRoom = uCovered ? (idx.roomBoundary(uTx, uTy, level) ?? idx.structuralRoomBoundary(uTx, uTy, level)) : undefined;

      let w = 0;
      if (room && uRoom === room) {
        if (d > Math.max(u.spec.radius * 2, 12)) continue;
        w = retention;
      } else {
        if (d > u.spec.radius) continue;
        const trans = segmentHeatTransmit(world, idx, u.x, u.y, x, y, level);
        if (trans <= 0) continue;
        const falloff = Math.max(0, 1 - d / u.spec.radius);
        w = 0.65 * falloff * trans;
      }
      if (w <= 0) continue;

      const targetC = fToC(u.targetF);
      if (u.spec.mode === "heat" && targetC > baseTempC) {
        const cand = baseTempC + (targetC - baseTempC) * w;
        if (cand > heated) heated = cand;
      } else if (u.spec.mode === "cool" && targetC < baseTempC) {
        const cand = baseTempC + (targetC - baseTempC) * w;
        if (cand < cooled) cooled = cand;
      }
    }
  }
  if (heated > baseTempC && cooled < baseTempC) {
    return Math.max(cooled, Math.min(heated, baseTempC + (heated - baseTempC) + (cooled - baseTempC)));
  }
  return heated > baseTempC ? heated : cooled;
}
