/**
 * ADR-597 sensors and the automatic door. Authority.
 *  - Tripwire / security camera (features.sensor): a hostile (same rules as turrets and traps: zombies, and raiders the
 *    raid rule allows; never the owner, party, clan or tribe) inside the radius fires the alarm once per rearm period:
 *    a RaidAlarm event for the piece's tribe and the piece rings (Working on for ringSeconds). A camera needs grid power.
 *  - Automatic door opener (features.autoDoor, wall-mounted): while powered it opens every door of its tribe within
 *    doorRange when a tribe-mate (and past any lock) is within openRadius of the door, and closes closeAfterSeconds
 *    after they leave. Unpowered, those doors work by hand as usual.
 */
import { DEFAULT_TICK_HZ, Transform, type Entity, type World } from "@engine/core";
import { installSpatialIndex } from "@engine/world";
import { AttachKind, BuildPiece, Dead, Defense, DoorState, Health, PlayerIntent, Power, Tribe } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { DoorToggled, emit, RaidAlarm } from "../events.js";
import { resolveAttachment } from "../building/links.js";
import { tribeOf } from "../building/place.js";
import { structures } from "../building/structure.js";
import { DOOR_BREACHED } from "../combat/pvp_pieces.js";
import { hostilesNear } from "../combat/defenses.js";
import { isEmpDisabled, smokeSightMul } from "../combat/effects.js";
import { piecesWhere, PLACEABLES } from "./data.js";
import { setWorking } from "./processors.js";

const ringUntil = new WeakMap<World, Map<Entity, number>>();

export function sensorSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const cfg = PLACEABLES.sensor; let ring = ringUntil.get(world); if (!ring) ringUntil.set(world, (ring = new Map()));
  for (const e of piecesWhere(world, "sensor", (d) => !!d.features.sensor)) {
    const until = ring.get(e) ?? 0;
    const powerless = world.has(e, Power) && (!world.getField(e, Power, "powered") || isEmpDisabled(world, e));
    if (powerless) { setWorking(world, e, false); continue; }
    if (world.tick >= until && world.has(e, Defense) && world.tick >= (world.getField(e, Defense, "readyTick") ?? 0)) {
      const t = world.get(e, Transform)!;
      const radius = sensorRadius(world, e);
      const hit = hostilesNear(world, e, t.x, t.y, radius).find((v) => { const q = world.get(v, Transform); return !q || smokeSightMul(world, t.x, t.y, q.x, q.y) >= 1; });
      if (hit !== undefined) {
        world.setField(e, Defense, "readyTick", world.tick + Math.round(cfg.rearmSeconds * DEFAULT_TICK_HZ)); world.setField(e, Defense, "target", hit);
        ring.set(e, world.tick + Math.round(cfg.ringSeconds * DEFAULT_TICK_HZ));
        emit(world, RaidAlarm, { bell: e, piece: e, tribe: world.getField(e, Tribe, "id") ?? 0 });
      }
    }
    setWorking(world, e, world.tick < (ring.get(e) ?? 0));
  }
}
const sensorRadius = (world: World, e: Entity): number => gameplayDefs(world).pieces.get(world.getField(e, BuildPiece, "type") ?? 0)?.features.sensor?.radius ?? 1;

const gateOpenAt = new WeakMap<World, Map<Entity, number>>();
/**
 * ADR-608: powered gates (features.poweredGate) close themselves while powered: once a gate has
 * stood open with grid power for autoCloseSeconds, the motor shuts it (DoorToggled, like a hand
 * toggle). The clock only runs while the gate is powered and switched on — an unpowered gate is
 * opened and closed by hand and stays exactly as the player left it, and the deadline slides
 * while power is out, so a gate never slams the moment power returns.
 */
export function poweredGateSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  let openAt = gateOpenAt.get(world); if (!openAt) gateOpenAt.set(world, (openAt = new Map()));
  for (const e of piecesWhere(world, "poweredGate", (d) => !!d.features.poweredGate)) {
    const d = resolveAttachment(world, e, AttachKind.Door); if (d === undefined) { openAt.delete(e); continue; }
    const st = world.get(d, DoorState)!;
    if (st.open !== 1) { openAt.delete(e); continue; }
    const powered = world.has(e, Power) && world.getField(e, Power, "on") === 1 && world.getField(e, Power, "powered") === 1 && world.getField(e, Power, "active") === 1;
    if (!powered) { openAt.set(e, world.tick); continue; } // deadline slides while unpowered
    const since = openAt.get(e); if (since === undefined) { openAt.set(e, world.tick); continue; }
    const secs = gameplayDefs(world).pieces.get(world.getField(e, BuildPiece, "type") ?? 0)?.features.poweredGate?.autoCloseSeconds ?? 6;
    if (world.tick - since >= Math.round(secs * DEFAULT_TICK_HZ)) {
      world.setField(d, DoorState, "open", 0); structures(world).version++;
      emit(world, DoorToggled, { door: d, open: 0 });
      openAt.delete(e);
    }
  }
}

const lastNear = new WeakMap<World, Map<Entity, number>>();
export function autoDoorSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const cfg = PLACEABLES.autoDoor;
  const openers = piecesWhere(world, "autodoor", (d) => !!d.features.autoDoor).filter((e) => !!world.getField(e, Power, "powered"));
  if (openers.length === 0) return;
  const doors = piecesWhere(world, "doors", (d) => d.door); if (doors.length === 0) return;
  let seen = lastNear.get(world); if (!seen) lastNear.set(world, (seen = new Map()));
  const idx = installSpatialIndex(world); idx.update(); const found: Entity[] = [];
  const closeTicks = Math.round(cfg.closeAfterSeconds * DEFAULT_TICK_HZ); const r2 = cfg.doorRange * cfg.doorRange;
  for (const door of doors) {
    const dt = world.get(door, Transform); if (!dt) continue;
    const tribe = world.getField(door, Tribe, "id") ?? 0; if (!tribe) continue;
    let covered = false;
    for (const o of openers) {
      const ot = world.get(o, Transform)!;
      if ((ot.x - dt.x) ** 2 + (ot.y - dt.y) ** 2 <= r2 && (world.getField(o, Tribe, "id") ?? 0) === tribe) { covered = true; break; }
    }
    if (!covered) continue;
    const d = resolveAttachment(world, door, AttachKind.Door); if (d === undefined) continue;
    const st = world.get(d, DoorState)!; if (st.open === DOOR_BREACHED) continue;
    found.length = 0; let friend = false;
    for (const v of idx.queryRadius(dt.x, dt.y, cfg.openRadius, found)) {
      if (!world.has(v, PlayerIntent) || !world.has(v, Health) || world.has(v, Dead)) continue;
      const vt = tribeOf(world, v);
      if (vt === tribe && (st.lockTribe === 0 || st.lockTribe === vt)) { friend = true; break; }
    }
    if (friend) {
      seen.set(door, world.tick);
      if (!st.open) { world.setField(d, DoorState, "open", 1); structures(world).version++; emit(world, DoorToggled, { door: d, open: 1 }); }
    } else if (st.open === 1 && world.tick - (seen.get(door) ?? (seen.set(door, world.tick), world.tick)) >= closeTicks) {
      world.setField(d, DoorState, "open", 0); structures(world).version++; emit(world, DoorToggled, { door: d, open: 0 });
    }
  }
}
