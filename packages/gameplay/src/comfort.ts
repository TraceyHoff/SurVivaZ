/**
 * ADR-792: home comfort. ADR-473 scores a night by the bed itself (warm, dark, quiet);
 * comfort scores the HOME around the bed — but only the sleeper's own claimed home, and
 * only at wake time, so the one scan of the claim's pieces costs nothing per tick.
 *
 * Points: the bed's room enclosed + roofed 2 (enclosed only 1); a heat source anywhere in
 * the claim 1; a tier-2+ bed 1; furniture in the claim 1 per full set of pieces (capped);
 * decor and rugs 1 per full set. Levels: 1-2 points Cosy, 3-4 Comfortable, 5+ Homely.
 * stance.ts turns the level into a stronger, longer rested buff (and, from Comfortable
 * up, lets an otherwise ordinary night at home still count as rested). Sleeping anywhere
 * that is not your own claim — a friend's base, a ruin, the wild — earns no comfort.
 */
import raw from "../data/stance.json";
import { Transform, type Entity, type World } from "@engine/core";
import { BuildPiece, PrivilegeZone, Stance } from "./components.js";
import { gameplayDefs } from "./config.js";
import { shelterAt } from "./building/shelter.js";
import { zoneOwnedBy, zonesAt } from "./building/place.js";
import { netIdEntity } from "./vehicle_net.js";

export interface HomeComfortTuning {
  furniturePerPoint: number; furnitureMaxPoints: number; decorPerPoint: number;
  restedSecondsPerLevel: number; staminaMulPerLevel: number; healthRegenPerLevel: number;
  carryOrdinaryAtLevel: number;
}
export const COMFORT: HomeComfortTuning = (raw as { homeComfort: HomeComfortTuning }).homeComfort;
export const COMFORT_NAMES = ["No home", "Cosy", "Comfortable", "Homely"] as const;

export interface HomeComfort {
  level: number; points: number;
  enclosed: boolean; heated: boolean; furniture: number; decor: number;
}

const NONE: HomeComfort = { level: 0, points: 0, enclosed: false, heated: false, furniture: 0, decor: 0 };

/** The comfort of the home `e` is standing in (at wake time: lying in its bed). */
export function homeComfortAt(world: World, e: Entity): HomeComfort {
  const t = world.get(e, Transform); if (!t) return NONE;
  const zone = zonesAt(world, t.x, t.y).find((z) => zoneOwnedBy(world, z, e));
  if (!zone) return NONE;
  const zt = world.get(zone, Transform); if (!zt) return NONE;
  const radius = world.getField(zone, PrivilegeZone, "radius") ?? 0;
  let points = 0;
  const sh = shelterAt(world, t.x, t.y, t.z ?? 0);
  const enclosed = sh.enclosed;
  if (sh.enclosed && sh.covered) points += 2; else if (sh.enclosed) points += 1;
  const bedId = world.isRegistered(Stance) ? (world.getField(e, Stance, "bedNetId") ?? 0) : 0;
  const bed = bedId ? netIdEntity(world, bedId) : undefined;
  if (bed !== undefined && (world.getField(bed, BuildPiece, "tier") ?? 0) >= 2) points += 1;
  const defs = gameplayDefs(world);
  let furniture = 0, decor = 0, heated = false;
  for (const p of world.query([BuildPiece, Transform])) {
    if (p === bed) continue; // the bed being slept in scores its own tier point, not a furniture count
    const pt = world.get(p, Transform)!;
    if (Math.hypot(pt.x - zt.x, pt.y - zt.y) > radius) continue;
    const type = world.getField(p, BuildPiece, "type"); if (type === undefined) continue;
    const def = defs.pieces.get(type); if (!def) continue;
    if (def.heat > 0) heated = true;
    if (def.category === "furniture") furniture++;
    else if (def.category === "decor" || def.category === "rugs") decor++;
  }
  if (heated) points += 1;
  points += Math.min(COMFORT.furnitureMaxPoints, Math.floor(furniture / COMFORT.furniturePerPoint));
  points += Math.floor(decor / COMFORT.decorPerPoint);
  const level = points >= 5 ? 3 : points >= 3 ? 2 : points >= 1 ? 1 : 0;
  return { level, points, enclosed, heated, furniture, decor };
}
