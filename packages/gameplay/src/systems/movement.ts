import { autoSprintReady } from "./auto-sprint.js";
import { applyDamage } from "../combat/combat.js";
import { ladderBetween, terrainMoveBlocked } from "../building/terrain-ladder.js";
export { ladderBetween };
import { shaftAwareHeight, updateShaftOccupancy } from "../building/terrain-hatch.js";
/**
 * Player movement (moved from apps/server protocol.ts). Same function on the server and in client prediction:
 * screen-aligned iso directions from action bits (GameplayActions MoveUp/Down/Left/Right/Sprint occupy bits 0..4,
 * identical to the demo protocol), speed = walkSpeed x sprintMul (sprinting with stamina) x encumbrance x wetness x
 * MoveSpeed buffs. Sprint stamina drain happens in vitalsSystem from PlayerIntent.moving/sprint. Movement is blocked
 * by edge walls/closed doors, solid cell pieces at the player's level and unwalkable terrain (per-axis slide).
 */
import { roadSpeedMul, roadSurfaceAt } from "../roads.js";
import { breakIce, iceState, isFrozenWaterAt } from "../frozen.js"; // ADR-450: frozen still water is walkable land
import { riverCurrentAt } from "../river_current.js"; // ADR-490: forced rivers push swimmers downstream
import { entityIndex, evaluate, defineResource, Transform, type Entity, type World } from "@engine/core";
import { contractDisease, diseaseMoveMul, hasDisease } from "../diseases.js";
import { Anim, AnimState, DamageCause, Health, LootBag, Buffs, Dead, Driver, EdgeSide, Inventory, Mount, PlayerIntent, Riding, RoadSurface, Stat, Survival, Vehicle, Wetness } from "../components.js";
import { fitsDoorway, fitsUnderCeiling, mountBodyRadius, mountOfRider, mountSpecies, MOUNT_TUNING } from "../mount_defs.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { skillMul } from "../skills/tree.js";
import { GameplayHoldBits as A, INPUT } from "../input_hooks.js";
import { isLCorner, rotParts, StructureIndexRes, type StructureIndex } from "../building/structure.js";
import { stairRampHeight } from "../building/stairs.js";
import type { PieceDef } from "../defs.js";
import { TerrainRes, chunkSnowAt, chunkWetnessAt } from "../world.js";
import { WaterDepth, waterDepthAt, installSpatialIndex } from "@engine/world";
import { STANCE_ANIM, stanceAllowsSprint, stanceMode, stanceMoveMul } from "../stance.js";
import { makeNoise } from "./noise.js";

/**
 * World-space (tile) move vector from screen-space input, |v| <= 1 (ADR-127). Screen axes sx (right +) / sy (down +)
 * come from the analog stick (moveX/moveY, clamped to magnitude 1, proportional below that) when it is past the
 * deadzone, else from the 4 digital bits (normalized, so diagonals are not faster). The screen->iso mapping is a pure
 * 45 deg rotation (dx = (sx + sy) / sqrt2, dy = (sy - sx) / sqrt2), so it preserves length: every one of the 8 key
 * directions is exactly 1 and a stick at magnitude m is exactly m. W = up-screen = -x -y.
 */
export function moveVector(actions: number, analog?: { x?: number | undefined; y?: number | undefined }): { dx: number; dy: number } {
  let sx: number, sy: number;
  const ax = analog?.x ?? 0, ay = analog?.y ?? 0;
  if (analog && (analog.x !== undefined || analog.y !== undefined) && Math.hypot(ax, ay) > INPUT.moveDeadzone) { sx = ax; sy = ay; }
  else { sx = (actions & A.MoveRight ? 1 : 0) - (actions & A.MoveLeft ? 1 : 0); sy = (actions & A.MoveDown ? 1 : 0) - (actions & A.MoveUp ? 1 : 0); }
  const l = Math.hypot(sx, sy); if (l > 1) { sx /= l; sy /= l; }
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) return { dx: 0, dy: 0 };
  const k = Math.SQRT1_2; const dx = (sx + sy) * k, dy = (sy - sx) * k;
  return { dx: Math.abs(dx) < 1e-12 ? 0 : dx, dy: Math.abs(dy) < 1e-12 ? 0 : dy };
}
/** Unit iso direction from the 4 digital move bits (|v| = 1 in all 8 directions, 0 when idle / opposing). */
export function moveDirection(actions: number): { dx: number; dy: number } { return moveVector(actions); }

/** Current speed multiplier from sprint/encumbrance/wetness/buffs (tiles/s = walkSpeed x this). */
export function speedMultiplier(world: World, e: Entity, sprint: boolean): number {
  const mv = gameplayDefs(world).movement; let m = 1;
  if (sprint && stanceAllowsSprint(world, e) && (world.getField(e, Survival, "stamina") ?? 0) > 0) m *= mv.sprintMul;
  m *= stanceMoveMul(world, e); // ADR-244 block / aim / crouch / carry
  const max = (world.getField(e, Inventory, "maxWeight") ?? 0) * skillMul(world, e, "carry"); const w = world.getField(e, Inventory, "weight") ?? 0;
  if (max > 0) { const f = w / max; if (f > mv.encumberedFrom) m *= 1 - (1 - mv.encumberedMinMul) * Math.min(1, (f - mv.encumberedFrom) / (1 - mv.encumberedFrom)); }
  m *= 1 - mv.wetSlowMul * ((world.getField(e, Wetness, "level") ?? 0) / 255);
  m *= diseaseMoveMul(world, e); // Task 13: active diseases slow the carrier (replicated Diseases component)
  const t = world.get(e, Transform);
  if (t) {
    m *= roadSpeedMul(world, t.x, t.y); // ADR-119 road surface bonus
    // ADR-449: mud after rain — wet ground slows walking off-path; worn dirt paths stay fast.
    if (roadSurfaceAt(world, t.x, t.y) === RoadSurface.None) {
      const wet = chunkWetnessAt(world, t.x, t.y);
      if (wet >= mv.mudWetnessThreshold) m *= mv.mudSlowMul;
      // ADR-466: deep snow slows walking off-path (two tiers); frozen water is already walk
      // speed, so the snow multiplier skips tiles where the water is frozen (no double slow).
      if (!isFrozenWaterAt(world, Math.floor(t.x), Math.floor(t.y))) {
        const snow = chunkSnowAt(world, t.x, t.y);
        if (snow >= mv.snowDeepThreshold) m *= mv.snowDeepMul;
        else if (snow >= mv.snowSlowThreshold) m *= mv.snowSlowMul;
      }
    }
  }
  return evaluate(world, e, Buffs, Stat.MoveSpeed, m, world.simTick(e)); // ADR-191: server-frame expiry while predicting
}

/** Movement collision query (terrain, edge walls/doors, solid cells); vehicles reuse it per footprint corner. */
export function movementBlocked(world: World, x0: number, y0: number, x1: number, y1: number, level: number, swim = false, traveler?: Entity): boolean {
  const defs = gameplayDefs(world); const terrain = world.getResource(TerrainRes);
  const tx0 = Math.floor(x0), ty0 = Math.floor(y0), tx1 = Math.floor(x1), ty1 = Math.floor(y1);
  if (terrain) { const tile = terrain.tileAt(tx1, ty1); if (defs.worldgen.unwalkableTiles.has(tile) && !(swim && defs.movement.swimTiles.has(tile)) && waterDepthAt(terrain.tileAt, tx1, ty1, defs.movement.shallowRadius) !== WaterDepth.Shallow && !isFrozenWaterAt(world, tx1, ty1)) return true; } // ADR-450: frozen still water is walkable
  if (level === 0 && terrainMoveBlocked(world, tx0, ty0, tx1, ty1, false, traveler)) return true;
  const idx = world.getResource(StructureIndexRes); if (!idx || idx.count === 0) return false;
  if (tx1 !== tx0 && idx.edgeBlocker(Math.max(tx0, tx1), ty0, level, EdgeSide.West)) return true;
  if (ty1 !== ty0 && idx.edgeBlocker(tx1, Math.max(ty0, ty1), level, EdgeSide.North)) return true;
  // ADR-210: vertex-snapped corner posts sit on the tile corner, so they do not block the whole tile
  if (tx1 !== tx0 || ty1 !== ty0) return solidCell(idx, tx1, ty1, level);
  return false;
}
// Task 29: reused scratch for solidCell's layer scan (single-threaded sim; solidCell is a leaf).
const SOLID_IDS: number[] = [];
export const solidCell = (idx: StructureIndex, tx: number, ty: number, level: number): boolean => {
  // Task 29: one chunk-layer resolution for layers 1..3 (grid.cellsIn) instead of a full at() per
  // layer — same checks, same order. Empty tiles (the common case) cost one cells.get trio.
  SOLID_IDS.length = 0; idx.grid.cellsIn(tx, ty, level, 1, 3, SOLID_IDS);
  for (const id of SOLID_IDS) {
    const c = idx.byGrid.get(id) ?? 0; if (!c) continue; const d = idx.def(c);
    // Task 14: an OPEN free-placement gate (garden gate, clan gate) is passable — its DoorState attachment says so.
    // Edge doors were already handled by edgeBlocker; this is the grid-cell half, which used to block open gates too.
    if (d?.solid && d.snap !== "vertex" && !(d.door && idx.doorOpen(c))) return true;
  }
  return false;
};

/**
 * ADR-212 body collision for walkers (players, AI humans: same function on the server and in client prediction).
 * The body is a square of half-size bodyRadius: one axis moves at a time; the leading face is tested against edge
 * walls / closed doors (at the centre and both sides, so a body cannot clip half-way into a wall end or squeeze
 * past a doorway jamb) and against solid cell pieces (stations, furniture, pillars...) it would newly overlap.
 * Terrain keeps the centre-point test (shorelines). Returns the allowed coordinate along the axis.
 */
export function bodyAxisMove(world: World, x: number, y: number, n: number, axis: 0 | 1, level: number, swim: boolean, radius?: number, traveler?: Entity): number {
  const nx = axis === 0 ? n : x, ny = axis === 0 ? y : n;
  if (movementBlocked(world, x, y, nx, ny, level, swim, traveler)) return axis === 0 ? x : y; // centre point (terrain + legacy rules)
  const idx = world.getResource(StructureIndexRes); if (!idx || idx.count === 0) return n;
  const r = radius ?? gameplayDefs(world).movement.bodyRadius; if (!(r > 0)) return n;
  const m = edgeAxisMove(idx, x, y, n, axis, level, r);
  return idx.vertexPosts > 0 ? postAxisMove(idx, x, y, m, axis, level, r) : m;
}
function edgeAxisMove(idx: StructureIndex, x: number, y: number, n: number, axis: 0 | 1, level: number, r: number): number {
  const cur = axis === 0 ? x : y, lat = axis === 0 ? y : x; const s = Math.sign(n - cur); if (!s) return n;
  const lead0 = cur + s * r, lead1 = n + s * r; const b0 = Math.floor(lead0), b1 = Math.floor(lead1);
  if (b0 === b1) return n;
  const k = r * 0.8; const side = axis === 0 ? EdgeSide.West : EdgeSide.North; const edgeT = Math.max(b0, b1);
  const inSolid = solidCell(idx, Math.floor(x), Math.floor(y), level); // escape hatch: never trap a body already inside a solid
  // a wall end perpendicular to the move inside the newly entered row/column (T-junction, doorway jamb) also blocks
  let perp = false; const pside = axis === 0 ? EdgeSide.North : EdgeSide.West;
  for (let bl = Math.floor(lat - r) + 1; bl <= Math.floor(lat + r) && !perp; bl++) perp = !!(axis === 0 ? idx.edgeBlocker(b1, bl, level, pside) : idx.edgeBlocker(bl, b1, level, pside));
  for (const l of perp ? [lat] : [lat - k, lat, lat + k]) {
    if (perp) { const stop = s > 0 ? edgeT - r - 1e-4 : edgeT + r + 1e-4; return s > 0 ? Math.max(cur, Math.min(n, stop)) : Math.min(cur, Math.max(n, stop)); }
    const lt = Math.floor(l);
    const blocked = (axis === 0 ? idx.edgeBlocker(edgeT, lt, level, side) : idx.edgeBlocker(lt, edgeT, level, side))
      || (!inSolid && (axis === 0 ? solidCell(idx, b1, lt, level) : solidCell(idx, lt, b1, level)));
    if (blocked) { const stop = s > 0 ? edgeT - r - 1e-4 : edgeT + r + 1e-4; return s > 0 ? Math.max(cur, Math.min(n, stop)) : Math.min(cur, Math.max(n, stop)); }
  }
  return n;
}

// ---- ADR-215 vertex corner posts ------------------------------------------------------------------------------
/** Half-size of the square post on a tile corner (placement keeps a +-0.15 creature box clear there too). */
export const POST_HALF = 0.15;
/** Inner-corner stub half-length: the stub reaches 0.19 along its arm (art 0.22), so a body walking through the middle of
 *  the neighbouring edge (0.5 - bodyRadius = 0.2 of clearance) never snags on it. */
export const STUB_HALF = 0.095;
/** Collision boxes [cx, cy, hx, hy] (tile units, world axes) of a free-standing vertex corner at (vx, vy):
 *  the post, plus for wall_corner_inner (4 steps) two short stubs along the art row's +x/+y arms, and for
 *  wall_corner_angled (8 steps) the 45 deg wall run (to 0.48, 0.48 diagonally) as a chain of overlapping boxes.
 *  Art row as the renderer picks it (pieceArtRow: rot % 4 for 4 steps, round(rot * 4 / steps) % 4 otherwise);
 *  a row turns the art (x, y) -> (-y, x). ADR-211 L corners are edges, not posts. */
export function cornerPostBoxes(def: PieceDef, rot: number, vx: number, vy: number, out: number[] = []): number[] {
  out.length = 0; out.push(vx, vy, POST_HALF, POST_HALF);
  const rp = rotParts(def, rot); const row = rp.steps === 4 ? ((rp.rot % 4) + 4) % 4 : ((Math.round((rp.rot * 4) / Math.max(1, rp.steps)) % 4) + 4) % 4;
  const turn = (ax: number, ay: number): [number, number] => { let a = ax, b = ay; for (let i = 0; i < row; i++) { const t = a; a = -b; b = t; } return [a, b]; };
  if (rp.steps === 8) {
    for (let k = 0; k < 4; k++) { const c = 0.06 + 0.12 * k; const [cx, cy] = turn(c, -c); out.push(vx + cx, vy + cy, 0.08, 0.08); }
  } else {
    for (const [ax, ay] of [[1, 0], [0, 1]] as const) { const [dx, dy] = turn(ax, ay); out.push(vx + dx * STUB_HALF, vy + dy * STUB_HALF, Math.abs(dx) * STUB_HALF + Math.abs(dy) * 0.05, Math.abs(dy) * STUB_HALF + Math.abs(dx) * 0.05); }
  }
  return out;
}
const POST_REACH = 0.6; const boxScratch: number[] = [];
/** Clamps a one-axis move against corner post boxes the body would newly overlap (a body already overlapping one is let out). */
function postAxisMove(idx: StructureIndex, x: number, y: number, n: number, axis: 0 | 1, level: number, r: number): number {
  const cur = axis === 0 ? x : y, lat = axis === 0 ? y : x; const s = Math.sign(n - cur); if (!s) return n;
  const a0 = Math.min(cur, n) - r - POST_REACH, a1 = Math.max(cur, n) + r + POST_REACH, l0 = lat - r - POST_REACH, l1 = lat + r + POST_REACH;
  let out = n;
  for (let va = Math.ceil(a0); va <= Math.floor(a1); va++) for (let vl = Math.ceil(l0); vl <= Math.floor(l1); vl++) {
    const vx = axis === 0 ? va : vl, vy = axis === 0 ? vl : va;
    const e = idx.cell(vx, vy, level, 3); if (!e) continue; const d = idx.def(e);
    if (!d || d.snap !== "vertex" || !d.solid || isLCorner(d)) continue;
    const b = cornerPostBoxes(d, idx.info.get(e)?.slot.rot ?? 0, vx, vy, boxScratch);
    for (let i = 0; i < b.length; i += 4) {
      const bA = axis === 0 ? b[i]! : b[i + 1]!, bL = axis === 0 ? b[i + 1]! : b[i]!, hA = axis === 0 ? b[i + 2]! : b[i + 3]!, hL = axis === 0 ? b[i + 3]! : b[i + 2]!;
      if (Math.abs(lat - bL) >= r + hL) continue; // no lateral overlap
      if (Math.abs(cur - bA) < r + hA - 1e-6) continue; // already overlapping: escape hatch
      const stop = s > 0 ? bA - hA - r - 1e-4 : bA + hA + r + 1e-4;
      if (s > 0 ? stop < cur - 1e-6 : stop > cur + 1e-6) continue; // box is behind the body
      out = s > 0 ? Math.max(cur, Math.min(out, stop)) : Math.min(cur, Math.max(out, stop));
    }
  }
  return out;
}

/** ADR-212: stand height above the level floor on (x, y): foundation decks (art top 12 px / zStep 16), ramps/steps half. */
export function standHeightAt(world: World, x: number, y: number, level: number): number {
  const idx = world.getResource(StructureIndexRes); const mv = gameplayDefs(world).movement;
  const base = level * gameplayDefs(world).building.levelHeight; if (!idx || idx.count === 0) return base;
  const tx = Math.floor(x), ty = Math.floor(y);
  // ADR-372: the layer-1 cell is fetched once here (the foundation ramp below reuses it); a stairs piece
  // underfoot is a ramp between levels (walk to climb, walk back to descend) — no extra lookup when absent.
  const struct = idx.cell(tx, ty, level, 1); const sd = struct ? idx.def(struct) : undefined;
  const stairH = stairRampHeight(world, idx, x, y, tx, ty, level, struct, sd?.key);
  if (stairH !== undefined) return stairH;
  const d = idx.deck(tx, ty, level); const dd = d ? idx.def(d) : undefined;
  if (dd && !dd.roof) return base + (dd.family === "foundation" ? mv.deckStandHeight : mv.floorStandHeight);
  for (const t of idx.trisInTile(tx, ty, level)) { const td = idx.def(t); if (td?.roof) continue; const tt = world.get(t, Transform); if (tt && Math.hypot(tt.x - x, tt.y - y) < 0.5) return base + (td?.family === "foundation" ? mv.deckStandHeight : mv.floorStandHeight); }
  if (sd && sd.family === "foundation") return base + mv.deckStandHeight * 0.5;
  return base;
}
/** ADR-212: ease Transform.z toward the stand height (smooth step-up / step-down, stepRate z units per second).
 *  ADR-511: or stepCatchUp x the remaining gap per second when that is faster: a deck step (0.75) eases exactly as before
 *  (0.75 x 8 x dt = stepRate x dt), but a walker crossing a stair tile (now a 5-level / 80 px ramp in ~0.35 s) keeps up
 *  with it and clears the half-floor mark before stepping onto the landing. */
export function settleStandZ(world: World, e: Entity, dt: number): void {
  const t = world.get(e, Transform); if (!t) return;
  const lh = gameplayDefs(world).building.levelHeight; const level = Math.max(0, Math.round(t.z / lh));
  const target = standHeightAt(world, t.x, t.y, level); const z = t.z ?? 0; if (Math.abs(target - z) < 1e-4) return;
  const mv = gameplayDefs(world).movement; const step = Math.max(mv.stepRate, Math.abs(target - z) * mv.stepCatchUp) * dt;
  world.set(e, Transform, { z: Math.abs(target - z) <= step ? target : z + Math.sign(target - z) * step });
}

/** Three tiles are safe; each extra tile costs 4 HP, with a gentle quadratic increase.
 * 4 / 6 / 10 / 14-tile falls cost 4 / 15 / 49 / 99 HP. Armor does not cushion gravity. */
export function terrainFallDamage(tiles: number): number {
  const extra = Math.max(0, tiles - 3); return extra * (extra + 7) / 2;
}
/** Ground height is rendered separately from Transform.z (the building floor). Apply each crossed face once,
 * on the authority only via applyDamage; a full-height ladder protects both ascent and descent. */
export function applyTerrainFall(world: World, e: Entity, x: number, y: number, nx: number, ny: number, dt = 1 / 20): void {
  if (!isAuthority(world) || world.isReplaying || world.has(e, Dead)) return;
  const terrain = world.getResource(TerrainRes); if (!terrain) return;
  let tx = Math.floor(x), ty = Math.floor(y); const ux = Math.floor(nx), uy = Math.floor(ny);
  const idx = world.getResource(StructureIndexRes);
  // ADR-319: a mount cannot use a ladder, so a mounted rider takes the drop (less on a sure-footed species) and so does the mount
  const riding = world.isRegistered(Riding) && world.has(e, Riding); const mount = riding ? mountOfRider(world, e) : undefined;
  const safe = riding ? mountSpecies(world.getField(e, Riding, "species") ?? 0)?.fallSafeBonus ?? 0 : 0;
  const cross = (bx: number, by: number): void => {
    if (riding || !ladderBetween(idx, tx, ty, bx, by)) {
      const drop = shaftAwareHeight(world, terrain, tx, ty, e, bx, by) - shaftAwareHeight(world, terrain, bx, by, e, tx, ty);
      const damage = terrainFallDamage(drop - safe);
      if (damage > 0 && mount !== undefined && !world.has(mount, Dead)) applyDamage(world, mount, damage, 0 as Entity, DamageCause.Fall);
      if (damage > 0) {
        const before = world.getField(e, Health, "hp") ?? 0;
        applyDamage(world, e, damage, 0 as Entity, DamageCause.Fall);
        const after = world.getField(e, Health, "hp") ?? 0;
        // The shared human input path serves players and AI humans. Lethal falls never injure corpses.
        if (drop >= 5 && after > 0 && after < before && world.has(e, Survival) && contractDisease(world, e, "broken_leg", dt)) {
          // ADR-281: only this actual surviving fracture event rolls infection, never a generic Broken Leg cure/source.
          const chance = gameplayDefs(world).diseaseTuning.causes.woundChance;
          if (chance > 0 && world.rngFor("disease.fall_wound", e).next() < chance) contractDisease(world, e, "wound_infection", dt);
        }
      }
    }
    tx = bx; ty = by;
  };
  while (tx !== ux) cross(tx + Math.sign(ux - tx), ty);
  while (ty !== uy) cross(tx, ty + Math.sign(uy - ty));
}

/** Applies one tick of movement input (server authority + client prediction). Writes PlayerIntent.moving/sprint. */
/**
 * ADR-490: push (x, y) downstream by the river current for one tick, when the tile is a forced
 * river and the entity is actually in water at ground level. The river lookup runs first (cheap:
 * a cached layout + ~30 flops) and the water check only runs on a river tile, so land entities
 * pay almost nothing. Applied through the same per-axis blocked moves as steering, so a drift
 * step into a bank slides or stops instead of clipping. Returns the (possibly unchanged) position.
 */
function driftDownstream(world: World, e: Entity, x: number, y: number, level: number, dt: number): [number, number] {
  if (level !== 0) return [x, y];
  const cur = riverCurrentAt(world, x, y); if (!cur) return [x, y];
  if (waterDepth(world, x, y) === WaterDepth.None) return [x, y]; // edited dry tile: a river on the map, not in the world
  const cs = gameplayDefs(world).movement.riverCurrentTilesPerSec * dt;
  const nx = bodyAxisMove(world, x, y, x + cur.x * cs, 0, level, true, undefined, e);
  const ny = bodyAxisMove(world, nx, y, y + cur.y * cs, 1, level, true, undefined, e);
  return [nx, ny];
}

export function applyMovementInput(world: World, e: Entity, actions: number, dt: number, analog?: { x?: number | undefined; y?: number | undefined }): void {
  const t = world.get(e, Transform); if (!t) return;
  if (world.has(e, Driver)) {
    autoSprintReady(world, e, 0, 0, dt);
    if (world.has(e, PlayerIntent)) world.set(e, PlayerIntent, { moving: 0, sprint: 0 });
    world.getResource(DrawnDriveRes)?.(world, e, actions, dt, analog); // ADR-360: a wagon driver steers the pulling mount
    return;
  } // riders move with their vehicle (gameplay.vehicles)
  if (world.isRegistered(Riding) && world.has(e, Riding)) { applyRidingInput(world, e, actions, dt, analog); return; } // ADR-319
  const dead = world.has(e, Dead);
  const { dx, dy } = dead ? { dx: 0, dy: 0 } : moveVector(actions, analog);
  const moving = dx || dy ? 1 : 0; const ready = autoSprintReady(world, e, dx, dy, dt);
  const sprint = ready && (world.getField(e, Survival, "stamina") ?? 0) > 0 && stanceAllowsSprint(world, e) && !(t.z < 0.5 && inDeepWater(world, t.x, t.y)) && !hasDisease(world, e, "broken_leg") ? 1 : 0; // ADR-181: no sprint while swimming; ADR-387: no sprint with a broken leg (walk speed only, disease moveMul still applies; the AutoSprint latch is untouched, so sprint resumes the moment the leg heals)
  // ADR-147: PlayerIntent is not networked, so a client replica has none and its predicted vitals never drained sprint
  // stamina (the replica's stamina lagged the server by the snapshot delay, sprint ended a tick apart: a rubber-band).
  // The predicting client keeps a local PlayerIntent on its own entity so movement + vitals replay like the server.
  if (!world.has(e, PlayerIntent) && world.predicted.has(e)) world.add(e, PlayerIntent);
  if (world.has(e, PlayerIntent)) {
    const st = world.store(PlayerIntent); const i = entityIndex(e); const s = st.slot(i);
    if (st.data.moving[s] !== moving || st.data.sprint[s] !== sprint) { st.data.moving[s] = moving; st.data.sprint[s] = sprint; st.markChanged(i); }
  }
  const level = Math.max(0, Math.round(t.z / gameplayDefs(world).building.levelHeight)); // hoisted: the river drift below needs it even when idle
  if (moving) {
    const swim = level === 0; // ground level only: no swimming off a deck
    // ADR-489: an exhausted swimmer crawls at half swim speed (exhaustedSwimMul, deep water only).
    const sp = gameplayDefs(world).movement.walkSpeed * speedMultiplier(world, e, sprint === 1) * (swim ? swimSpeedMulAt(world, t.x, t.y) * exhaustedSwimMul(world, e) : 1) * dt;
    let x = t.x, y = t.y;
    x = bodyAxisMove(world, x, y, x + dx * sp, 0, level, swim, undefined, e);
    if (level === 0) applyTerrainFall(world, e, t.x, t.y, x, y, dt);
    const beforeY = y;
    y = bodyAxisMove(world, x, y, y + dy * sp, 1, level, swim, undefined, e);
    if (level === 0) applyTerrainFall(world, e, x, beforeY, x, y, dt);
    // ADR-212 doorway assist: pushing straight into a wall beside an opening slides the body toward the opening's centre
    const assistX = x, assistY = y;
    if (x === t.x && dx && !dy) y = doorAssist(world, x, y, dx, 0, sp, level, swim, e);
    else if (y === t.y && dy && !dx) x = doorAssist(world, x, y, dy, 1, sp, level, swim, e);
    if (level === 0) applyTerrainFall(world, e, assistX, assistY, x, y, dt);
    // ADR-490: river current — the river pushes the swimmer downstream on top of their steering.
    if (!dead) [x, y] = driftDownstream(world, e, x, y, level, dt);
    // ADR-305: turn toward the move even when a wall or ledge blocks the step, and never reset facing on idle.
    const nextFacing = turnFacing(t.facing ?? 0, Math.atan2(dy, dx), dt);
    if (x !== t.x || y !== t.y) {
      world.set(e, Transform, { x, y, facing: nextFacing });
      updateShaftOccupancy(world, e, t.x, t.y, x, y);
      // ADR-388: walking / sprinting / swimming raise NoiseLevel (zombies hear it). Crouch multiplies inside makeNoise.
      if (world.isRegistered(Survival) && world.has(e, Survival)) {
        const n = gameplayDefs(world).noise;
        const wet = (t.z < 0.5) && inDeepWater(world, x, y);
        makeNoise(world, e, wet ? n.swim : sprint ? n.sprint : n.walk);
      }
    } else world.set(e, Transform, { facing: nextFacing });
  } else if (!dead && level === 0) {
    // ADR-490: an idle swimmer treads water — and drifts downstream with the river.
    const [nx, ny] = driftDownstream(world, e, t.x, t.y, level, dt);
    if (nx !== t.x || ny !== t.y) world.set(e, Transform, { x: nx, y: ny });
  }
  settleStandZ(world, e, dt); // ADR-212: decks are walked on at deck-top height
}
/** Lateral nudge (up to `sp`) toward the centre of the neighbouring row whose centre line is free along `axis`. */
function doorAssist(world: World, x: number, y: number, d: number, axis: 0 | 1, sp: number, level: number, swim: boolean, traveler?: Entity): number {
  const lat = axis === 0 ? y : x; const c = Math.floor(lat) + 0.5; if (Math.abs(c - lat) < 1e-6) return lat;
  const probe = Math.sign(d) * (gameplayDefs(world).movement.bodyRadius + sp + 0.05);
  const free = axis === 0 ? bodyAxisMove(world, x, c, x + probe, 0, level, swim, undefined, traveler) !== x : bodyAxisMove(world, c, y, y + probe, 1, level, swim, undefined, traveler) !== y;
  if (!free) return lat;
  const nl = lat + Math.sign(c - lat) * Math.min(sp, Math.abs(c - lat));
  return bodyAxisMove(world, axis === 0 ? x : lat, axis === 0 ? lat : y, nl, axis === 0 ? 1 : 0, level, swim, undefined, traveler);
}

/** Player turn rate (rad/s): facing eases toward the move direction instead of snapping to it in one tick, so
 * turning while walking looks smooth. Position still moves in the input direction at full speed at once (responsive);
 * only the sprite's facing lags, at most ~0.16 s for a 90° turn. */
export const PLAYER_TURN_RATE = 10;
/** Wrap a world facing into (-π, π] so 8-bit net quantization does not clamp a spun-around angle. */
export function normalizeFacing(a: number): number {
  const x = ((a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return x === -Math.PI ? Math.PI : x;
}
/**
 * ADR-305: visual facing while moving stays `curFacing` (the sim heading, so walk frames keep matching
 * prediction). When the body stops, keep `last` travel heading instead of a stored pose that can snap
 * to north. A zero delta does not clear `last`.
 */
export function facingAfterTravel(curFacing: number, dx: number, dy: number, last?: number): { facing: number; last: number | undefined } {
  if (dx * dx + dy * dy > 1e-6) return { facing: curFacing, last: Math.atan2(dy, dx) };
  return { facing: last ?? curFacing, last };
}
/** Facing after `dt` seconds of turning from `cur` toward `target`, at most PLAYER_TURN_RATE rad/s, shortest way round. */
export function turnFacing(cur: number, target: number, dt: number): number {
  let d = (target - cur) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2; else if (d < -Math.PI) d += Math.PI * 2;
  const step = PLAYER_TURN_RATE * dt;
  return normalizeFacing(cur + Math.max(-step, Math.min(step, d)));
}
export function walkAnimRate(world: World): number { const mv = gameplayDefs(world).movement; return mv.walkAnimRefSpeed > 0 ? mv.walkSpeed / mv.walkAnimRefSpeed : 1; }

// ---- swimming (ADR-107) -------------------------------------------------------------------------------------
/** True when (x, y) is on a swim tile (movement.json swimTiles) — frozen still water is not water (ADR-450). */
export function inWater(world: World, x: number, y: number): boolean {
  const terrain = world.getResource(TerrainRes); if (!terrain) return false;
  const tx = Math.floor(x), ty = Math.floor(y);
  return gameplayDefs(world).movement.swimTiles.has(terrain.tileAt(tx, ty)) && !isFrozenWaterAt(world, tx, ty);
}
/** ADR-181: 0 land, 1 shallow (wade), 2 deep (swim) at (x, y). Same function the renderers use. Frozen still water reads as land (ADR-450): walk speed, no swim anim, no wetness, boats beach. */
export function waterDepth(world: World, x: number, y: number): WaterDepth {
  const terrain = world.getResource(TerrainRes); if (!terrain) return WaterDepth.None;
  const tx = Math.floor(x), ty = Math.floor(y);
  if (isFrozenWaterAt(world, tx, ty)) return WaterDepth.None;
  return waterDepthAt(terrain.tileAt, tx, ty, gameplayDefs(world).movement.shallowRadius);
}
export function inDeepWater(world: World, x: number, y: number): boolean { return waterDepth(world, x, y) === WaterDepth.Deep; }
/** ADR-489: deep-water swim at ground level with hoisted terrain (the animSettleSystem pattern — no
 * per-call getResource/gameplayDefs, so landlubbers cost one tile lookup, not a resource read per
 * entity per tick). Treading water counts; frozen water reads as land. */
export function isSwimmingAt(world: World, x: number, y: number, z: number, terrain: { tileAt: (tx: number, ty: number) => number } | undefined, shallowRadius: number): boolean {
  if (!terrain || z >= 0.5) return false;
  const tx = Math.floor(x), ty = Math.floor(y);
  return waterDepthAt(terrain.tileAt, tx, ty, shallowRadius) === WaterDepth.Deep && !isFrozenWaterAt(world, tx, ty);
}
/** ADR-489: an exhausted swimmer (zero stamina, Survival) crawls at exhaustedSwimMul of swim speed in
 * deep water. Gated on the stamina read first, so the depth lookup only runs for entities already at
 * zero stamina. Entities without Survival (mounts, animals) never crawl. */
export function exhaustedSwimMul(world: World, e: Entity): number {
  if ((world.getField(e, Survival, "stamina") ?? 1) > 0) return 1;
  const t = world.get(e, Transform); if (!t || t.z >= 0.5) return 1;
  return inDeepWater(world, t.x, t.y) ? gameplayDefs(world).movement.exhaustedSwimMul : 1;
}
/** Speed multiplier at (x, y): swimSpeedMul in deep water, wadeSpeedMul in shallow, else 1 (players, zombies, animals). */
export function swimSpeedMulAt(world: World, x: number, y: number): number {
  const d = waterDepth(world, x, y); const mv = gameplayDefs(world).movement;
  return d === WaterDepth.Deep ? mv.swimSpeedMul : d === WaterDepth.Shallow ? mv.wadeSpeedMul : 1;
}
/** ADR-181: terrain blocks non-swimmers (AI pathing, zombies, hordes) at tile (tx, ty): unwalkable tiles except shallow water. Frozen still water does not block (ADR-450) — animals and zombies cross the ice. */
export function terrainBlocksWalker(world: World, tx: number, ty: number): boolean {
  const terrain = world.getResource(TerrainRes); if (!terrain) return false; const defs = gameplayDefs(world);
  return defs.worldgen.unwalkableTiles.has(terrain.tileAt(tx, ty)) && waterDepthAt(terrain.tileAt, tx, ty, defs.movement.shallowRadius) !== WaterDepth.Shallow && !isFrozenWaterAt(world, tx, ty);
}

const SWIM_OVER: ReadonlySet<number> = new Set([Anim.Idle, Anim.Walk, Anim.Run, Anim.Shamble, Anim.Crawl, Anim.Graze, Anim.Sit]);
/** One-shot anims on players (Punch/Attack/Hurt/Gather/Build) settle back to Idle after this many ticks (players have no AI to reset them). */
export const PLAYER_ONE_SHOT_TICKS = 8;
/** ADR-151: Punch/Attack settle sooner so the swing fits the fastest melee cooldown (0.3 s = 6 ticks). */
export const PLAYER_SWING_TICKS = 6;
const ONE_SHOT: ReadonlySet<number> = new Set([Anim.Attack, Anim.Punch, Anim.Hurt, Anim.Gather, Anim.Build, Anim.Eat, Anim.Harvest, Anim.Chop, Anim.Mine, Anim.Drink, Anim.BlockHit]);
/**
 * gameplay.animSettle (authority, ADR-107): locomotion anims become Swim on a swim tile at ground level and Swim reverts
 * to Idle on land; players' one-shot anims revert to Idle after PLAYER_ONE_SHOT_TICKS.
 */
export function animSettleSystem(world: World): void {
  const terrain = world.getResource(TerrainRes);
  // Task 29: store-direct reads — the old world.get() copies (AnimState + Transform per entity per
  // tick) were the whole cost of this loop. ONE_SHOT is checked before the Survival store lookup
  // (most entities are not mid-one-shot), and the water depth is computed inline with the hoisted
  // shallow radius instead of via inDeepWater's per-call getResource/gameplayDefs.
  const tfStore = world.store(Transform); const anStore = world.store(AnimState);
  // Task 29: Survival is only consulted for entities mid-one-shot; in a world where it is not
  // registered no entity can have it, so the check is simply false (the old code threw here instead).
  const svStore = world.isRegistered(Survival) ? world.store(Survival) : undefined;
  const shallowR = terrain ? gameplayDefs(world).movement.shallowRadius : 0;
  for (const e of world.query([AnimState, Transform], [Dead])) {
    const ei = entityIndex(e); const ts = tfStore.slot(ei); const ans = anStore.slot(ei);
    const x = tfStore.data.x[ts]!, y = tfStore.data.y[ts]!, z = tfStore.data.z[ts]!;
    let cur = anStore.data.anim[ans]!;
    if (ONE_SHOT.has(cur) && svStore?.has(ei) && world.tick - anStore.data.startTick[ans]! >= (cur === Anim.Attack || cur === Anim.Punch ? PLAYER_SWING_TICKS : PLAYER_ONE_SHOT_TICKS)) { cur = STANCE_ANIM[stanceMode(world, e)] ?? Anim.Idle; world.set(e, AnimState, { anim: cur, startTick: world.tick }); } // ADR-244: back to the held stance
    if (!terrain) continue;
    const wet = z < 0.5 && waterDepthAt(terrain.tileAt, Math.floor(x), Math.floor(y), shallowR) === WaterDepth.Deep && !isFrozenWaterAt(world, Math.floor(x), Math.floor(y)); // ADR-181: wading keeps walk anims; ADR-450: frozen water is walked, not swum
    if (wet && SWIM_OVER.has(cur)) world.set(e, AnimState, { anim: Anim.Swim, startTick: world.tick });
    else if (!wet && cur === Anim.Swim) world.set(e, AnimState, { anim: Anim.Idle, startTick: world.tick });
  }
  floatLootAshore(world);
}

/** ADR-181: dropped loot bags float: in deep water they drift (1 tile/s) to the nearest wadeable/land tile within
 * FLOAT_SEARCH tiles so items stay reachable without swimming; with no shore in range they stay afloat where they fell. */
const FLOAT_SEARCH = 8;
export function floatLootAshore(world: World): void {
  if (world.tick % 10 !== 0 || !world.getResource(TerrainRes) || !world.isRegistered(LootBag)) return;
  for (const e of world.query([LootBag, Transform])) {
    const t = world.get(e, Transform)!; if ((t.z ?? 0) >= 0.5 || !inDeepWater(world, t.x, t.y)) continue;
    const tx = Math.floor(t.x), ty = Math.floor(t.y); let best: [number, number] | undefined; let bd = Infinity;
    for (let r = 1; r <= FLOAT_SEARCH && !best; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue; const x = tx + dx + 0.5, y = ty + dy + 0.5;
      if (!inDeepWater(world, x, y)) { const d = Math.hypot(x - t.x, y - t.y); if (d < bd) { bd = d; best = [x, y]; } }
    }
    if (!best) continue; const k = Math.min(1, 0.5 / bd);
    const x = t.x + (best[0] - t.x) * k, y = t.y + (best[1] - t.y) * k;
    world.set(e, Transform, { x, y }); installSpatialIndex(world).hash.insert(e, x, y);
  }
}

/** ADR-358: optional cap on a mount's target speed from a towed drawn vehicle — vehicles.ts registers
 * drawnTowCap as the resource (installVehicleCraft); movement stays free of the vehicle module (no import cycle).
 * ADR-360: the cap is keyed by the MOUNT, not the rider — a wagon driver steers the same mount a rider would. */
export type RideTowCap = (world: World, mount: Entity, galloping: boolean) => number | undefined;
export const RideTowCapRes = defineResource<RideTowCap>("gameplay.RideTowCap");

/** ADR-360: seat-0 driver of a hitched drawn vehicle steering its mount (vehicles.ts registers the hook in
 * installVehicleCraft, like RideTowCap). True when the input drove the mount; movement stays free of the vehicle
 * module. Called from applyMovementInput's Driver branch — the same funnel players, bots and tests share. */
export type DrawnDrive = (world: World, driver: Entity, actions: number, dt: number, analog?: { x?: number | undefined; y?: number | undefined }) => boolean;
export const DrawnDriveRes = defineResource<DrawnDrive>("gameplay.DrawnDrive");
/** ADR-360: true when `mount` is currently driven from a drawn vehicle's driver seat (seat 0 occupied) — the
 * animal AI must not wander it while a driver steers. Registered by vehicles.ts alongside DrawnDrive. */
export type DrawnDriven = (world: World, mount: Entity) => boolean;
export const DrawnDrivenRes = defineResource<DrawnDriven>("gameplay.DrawnDriven");
/** The DrawnDriven check, or false when no vehicle module registered one (no drawn vehicles in this world). */
export const isDrawnDriven = (world: World, mount: Entity): boolean => world.getResource(DrawnDrivenRes)?.(world, mount) ?? false;

// ---- ADR-319 riding ----------------------------------------------------------------------------------------
const angleDiff = (a: number, b: number): number => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; else if (d < -Math.PI) d += Math.PI * 2; return d; };
/**
 * ADR-319 riders (players and AI humans, server and client prediction alike): the mount carries its own speed in
 * Riding.speed. Input steers the heading at the species turn rate; speed eases toward walk (or gallop with sprint /
 * auto-sprint) at the species acceleration and brakes at accel x decelMul; turning back on yourself (> reverseAngleDeg)
 * slows to a pivot. No rider stamina. Collision uses the species' real body width; tall riders cannot pass a doorway
 * or a floor above (only species whose seated rider fits, i.e. donkeys); non-swimmers stop at deep water; ladders are
 * refused (terrain-ladder.ts) and falls hurt rider and mount (applyTerrainFall).
 */
export function applyRidingInput(world: World, e: Entity, actions: number, dt: number, analog?: { x?: number | undefined; y?: number | undefined }): void {
  const r = world.get(e, Riding); if (!r) return;
  const speed = applyRidingMotion(world, e, r.species, r.speed, r.hurt !== 0, actions, dt, analog);
  if (Math.abs(speed - r.speed) > 1e-6) world.set(e, Riding, { speed });
}
/**
 * Shared mount-motion core (ADR-319 riding + ADR-360 wagon driving): steers `mover` — a rider's own Transform, or
 * the mount itself when a wagon driver steers it — at the species' walk/gallop with the tow cap applied. `owner`
 * is the entity the input belongs to (the rider, or the wagon driver); only when owner === mover do AutoSprint /
 * PlayerIntent apply — a wagon driver never builds an on-foot run-up and never drains stamina (ADR-289: driving
 * never auto-boosts; Sprint is the gallop, like a motor vehicle's boost). Returns the new ground speed; the caller
 * stores it (Riding.speed for a rider, the DrawnDriveSpeeds map for a driven mount).
 */
export function applyRidingMotion(world: World, mover: Entity, species: number, speed: number, hurt: boolean, actions: number, dt: number, analog?: { x?: number | undefined; y?: number | undefined }, owner: Entity = mover): number {
  const t = world.get(mover, Transform); if (!t) return speed;
  const sp = mountSpecies(species); const tune = MOUNT_TUNING;
  const { dx, dy } = world.has(owner, Dead) || !sp ? { dx: 0, dy: 0 } : moveVector(actions, analog);
  const mag = Math.min(1, Math.hypot(dx, dy));
  const autoReady = owner === mover ? autoSprintReady(world, owner, dx, dy, dt) : false;
  const ready = autoReady || (mag > 0 && (actions & A.Sprint) !== 0); // hold Sprint to gallop at once
  if (owner === mover) {
    if (!world.has(owner, PlayerIntent) && world.predicted.has(owner)) world.add(owner, PlayerIntent);
    if (world.has(owner, PlayerIntent)) world.set(owner, PlayerIntent, { moving: mag > 0 ? 1 : 0, sprint: mag > 0 && ready ? 1 : 0 });
  }
  if (!sp) return speed;
  const level = Math.max(0, Math.round(t.z / gameplayDefs(world).building.levelHeight));
  const swim = level === 0 && sp.swims;
  let facing = t.facing ?? 0; let target = 0;
  if (mag > 0) {
    const want = Math.atan2(dy, dx); const diff = angleDiff(facing, want);
    target = (ready ? sp.gallop : sp.walk) * mag * (hurt ? tune.lowHpSpeedMul : 1) * roadSpeedMul(world, t.x, t.y) * (swim ? swimSpeedMulAt(world, t.x, t.y) : 1);
    if (Math.abs(diff) > (tune.reverseAngleDeg * Math.PI) / 180) target = Math.min(target, sp.walk * tune.pivotSpeedMul);
    const step = sp.turn * dt; facing = normalizeFacing(facing + Math.max(-step, Math.min(step, diff)));
  }
  const towMount = world.has(mover, Mount) ? mover : mountOfRider(world, mover);
  const towCap = towMount === undefined ? undefined : world.getResource(RideTowCapRes)?.(world, towMount, ready); // ADR-358: a laden wagon slows its mount
  if (towCap !== undefined) target = Math.min(target, towCap);
  if (speed < target) speed = Math.min(target, Math.max(speed, sp.walk * tune.startSpeedMul * mag) + sp.accel * dt);
  else speed = Math.max(target, speed - sp.accel * tune.decelMul * dt);
  if (speed < 1e-3) speed = 0;
  const v = speed * dt; const mx = Math.cos(facing) * v, my = Math.sin(facing) * v; const rad = mountBodyRadius(species);
  let x = t.x, y = t.y;
  if (v > 0) {
    let nx = bodyAxisMove(world, x, y, x + mx, 0, level, swim, rad, mover);
    if (rideClearanceBlocked(world, species, x, y, nx, y, level)) nx = x;
    if (level === 0) applyTerrainFall(world, mover, x, y, nx, y, dt); x = nx;
    let ny = bodyAxisMove(world, x, y, y + my, 1, level, swim, rad, mover);
    if (rideClearanceBlocked(world, species, x, y, x, ny, level)) ny = y;
    if (level === 0) applyTerrainFall(world, mover, x, y, x, ny, dt); y = ny;
    const moved = Math.hypot(x - t.x, y - t.y); if (moved < v * 0.25) speed = Math.min(speed, moved / Math.max(dt, 1e-6)); // blocked: lose momentum
  }
  if (x !== t.x || y !== t.y) { world.set(mover, Transform, { x, y, facing }); updateShaftOccupancy(world, mover, t.x, t.y, x, y); }
  else if (facing !== t.facing) world.set(mover, Transform, { facing });
  settleStandZ(world, mover, dt);
  return speed;
}
/** ADR-319 clearance: a seated rider taller than a doorway cannot ride through an edge piece's opening, nor under a deck one level up. */
export function rideClearanceBlocked(world: World, species: number, x0: number, y0: number, x1: number, y1: number, level: number): boolean {
  const tx0 = Math.floor(x0), ty0 = Math.floor(y0), tx1 = Math.floor(x1), ty1 = Math.floor(y1); if (tx0 === tx1 && ty0 === ty1) return false;
  const idx = world.getResource(StructureIndexRes); if (!idx || idx.count === 0) return false;
  if (!fitsDoorway(species)) {
    if (tx1 !== tx0 && idx.edge(Math.max(tx0, tx1), ty1, level, EdgeSide.West)) return true;
    if (ty1 !== ty0 && idx.edge(tx1, Math.max(ty0, ty1), level, EdgeSide.North)) return true;
  }
  return !fitsUnderCeiling(species) && !!idx.deck(tx1, ty1, level + 1) && !idx.deck(tx0, ty0, level + 1);
}

/**
 * ADR-725: thin ice. While the ice is THIN (season-edge: the blended mean within iceThinBandC
 * below freezing — see frozen.ts iceState), standing on frozen still water risks a break-through:
 * characters/creatures roll 5%/s, vehicles 40%/s. A break opens the tile (frozen.breakIce,
 * ~90 s to refreeze) — the victim is suddenly in open water: deep = swimming (with the ADR-708
 * chill), shallow = wading — and the crack makes noise. Solid mid-winter ice never breaks.
 * Runs on the 20-tick schedule; only movers standing on frozen tiles roll.
 */
export function thinIceSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  if (iceState(world) !== "thin") return;
  const check = (e: Entity, perSecond: number): void => {
    const t = world.get(e, Transform); if (!t || t.z >= 0.5) return;
    const tx = Math.floor(t.x), ty = Math.floor(t.y);
    if (!isFrozenWaterAt(world, tx, ty)) return;
    if (world.rngFor("ice.break", e).next() >= perSecond) return;
    breakIce(world, tx, ty, 90);
    makeNoise(world, e, gameplayDefs(world).noise.sprint);
  };
  for (const e of [...world.query([Transform, Survival])].sort((a, b) => a - b)) {
    if (world.has(e, Dead)) continue;
    check(e, 0.05);
  }
  if (world.isRegistered(Vehicle)) {
    for (const e of [...world.query([Transform, Vehicle])].sort((a, b) => a - b)) check(e, 0.4);
  }
}
