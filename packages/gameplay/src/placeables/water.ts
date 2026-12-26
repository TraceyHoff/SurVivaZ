/**
 * ADR-597/598 water: rain barrels / cisterns collect rain into their Well level; sprinklers water crops from a nearby
 * water tile or (draining sips) a store. Authority, 1 Hz.
 */
import { DEFAULT_TICK_HZ, Transform, type Entity, type World } from "@engine/core";
import { weatherAt } from "../weather_field.js"; // ADR-868
import { BuildPiece, Power } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { shelterAt } from "../building/shelter.js";
import { isRaining } from "../realism.js";
import { tileIsWater } from "../systems/vitals.js";
import { setWellLevel, wellLevel } from "../wells.js";
import { piecesWhere, PLACEABLES } from "./data.js";
import { setSpraying, type Spot } from "./farm.js";
import { setWorking } from "./processors.js";

interface Acc { sec: number }
const rain = new WeakMap<World, Map<Entity, Acc>>();
const sprink = new WeakMap<World, Map<Entity, { drain: number; scanTick: number; water: boolean }>>();
const mapOf = <T>(m: WeakMap<World, Map<Entity, T>>, w: World): Map<Entity, T> => { let r = m.get(w); if (!r) m.set(w, (r = new Map())); return r; };

/** Rain barrels and cisterns fill while rain reaches them (open sky: shelter rain exposure above 0.5). */
export function rainCatchSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const defs = gameplayDefs(world); const dt = PLACEABLES.everyTicks / DEFAULT_TICK_HZ; const acc = mapOf(rain, world);
  for (const e of piecesWhere(world, "waterstore", (d) => !!d.features.waterStore)) {
    const key = defs.pieces.get(world.getField(e, BuildPiece, "type") ?? 0)!.key; const per = PLACEABLES.water[key]?.rainSecondsPerSip ?? 20;
    const t = world.get(e, Transform)!;
    if (!isRaining(weatherAt(world, t.x, t.y).kind)) continue; // ADR-868: rain at the catcher, not the home cell
    if (shelterAt(world, t.x, t.y, 0).rain <= 0.5) continue;
    const a = acc.get(e) ?? { sec: 0 }; a.sec += dt; acc.set(e, a);
    const sips = Math.floor(a.sec / per); if (sips <= 0) continue;
    a.sec -= sips * per; setWellLevel(world, e, wellLevel(world, e) + sips);
  }
}

function waterTileNear(world: World, x: number, y: number, range: number): boolean {
  const r = Math.ceil(range);
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= range * range && tileIsWater(world, Math.floor(x) + dx + 0.5, Math.floor(y) + dy + 0.5)) return true;
  return false;
}
/** A store with water within range of (x, y), nearest first; undefined when all are dry. */
function wetStoreNear(world: World, x: number, y: number, range: number): Entity | undefined {
  let best: Entity | undefined; let bd = range * range;
  for (const s of piecesWhere(world, "waterstore", (d) => !!d.features.waterStore)) {
    const t = world.get(s, Transform); if (!t) continue;
    const d = (t.x - x) ** 2 + (t.y - y) ** 2; if (d <= bd && wellLevel(world, s) > 0) { best = s; bd = d; }
  }
  return best;
}

/** Sprinklers: powered + water in reach = spraying (Working on, crops within radius count as watered). */
export function sprinklerSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const cfg = PLACEABLES.sprinkler; const dt = PLACEABLES.everyTicks / DEFAULT_TICK_HZ; const st = mapOf(sprink, world);
  const live: Spot[] = [];
  for (const e of piecesWhere(world, "sprinkler", (d) => !!d.features.sprinkler)) {
    const t = world.get(e, Transform)!; const s = st.get(e) ?? { drain: 0, scanTick: -1e9, water: false }; st.set(e, s);
    let on = !!world.getField(e, Power, "powered");
    if (on) {
      if (world.tick - s.scanTick >= cfg.scanSeconds * DEFAULT_TICK_HZ) { s.scanTick = world.tick; s.water = waterTileNear(world, t.x, t.y, cfg.waterTileRange); }
      if (!s.water) {
        const store = wetStoreNear(world, t.x, t.y, cfg.storeRange);
        if (store === undefined) on = false;
        else { s.drain += dt; if (s.drain >= cfg.storeSecondsPerSip) { s.drain -= cfg.storeSecondsPerSip; setWellLevel(world, store, wellLevel(world, store) - 1); } }
      }
    }
    setWorking(world, e, on);
    if (on) live.push({ x: t.x, y: t.y });
  }
  setSpraying(world, live);
}
