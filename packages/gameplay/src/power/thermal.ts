/**
 * ADR-596: powered-tier interiors (thermostat). Each powered-tier piece carries PoweredRoom.tempC (the grid eases it toward
 * poweredTier.holdC while powered and lets it drift toward the outside air when not). An ENCLOSED spot reads the mean of
 * the powered-tier pieces within poweredTier.roomRadius on its level; shelteredAirTemp, the exposure system (felt) and
 * the HUD gauge all use this one lookup. Import-light (core + components + data) so systems/environment.ts can use it.
 * Cost: a per-world cell bucket of PoweredRoom pieces rebuilt at most once a second (pieces do not move); a lookup is a
 * 3x3 cell scan.
 */
import { Transform, type Entity, type World } from "@engine/core";
import { Dead, PoweredRoom } from "../components.js";
import { POWER } from "./data.js";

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
/** Interior temperature of the powered-tier room at (x, y, z), or undefined when no powered-tier piece is near. */
export function poweredRoomTempAt(world: World, x: number, y: number, z = 0): number | undefined {
  if (!world.isRegistered(PoweredRoom)) return undefined;
  const b = bucket(world); if (!b.cells.size) return undefined;
  const r = POWER.poweredTier.roomRadius; const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
  let sum = 0, n = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const e of b.cells.get(`${cx + dx},${cy + dy}`) ?? []) {
    const t = world.getField(e, PoweredRoom, "tempC"); if (t === undefined || Number.isNaN(t)) continue;
    const ex = world.getField(e, Transform, "x")!, ey = world.getField(e, Transform, "y")!, ez = world.getField(e, Transform, "z") ?? 0;
    if (Math.abs(ez - z) > 1.5 || Math.hypot(ex - x, ey - y) > r) continue;
    sum += t; n++;
  }
  return n ? sum / n : undefined;
}
/** Exponential approach (pure). */
export const approachTemp = (cur: number, target: number, dt: number, tau: number): number => cur + (target - cur) * (1 - Math.exp(-dt / Math.max(1e-6, tau)));
