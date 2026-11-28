/**
 * ADR-597/598 farm hooks read by farming.ts: cold frames (a planter whose crop ignores winter dormancy and frost) and the
 * sprinklers that are spraying right now (published by the 1 Hz sprinkler pass in water.ts). Import-light on purpose.
 */
import { Transform, type Entity, type World } from "@engine/core";
import { piecesWhere, PLACEABLES } from "./data.js";

export interface Spot { readonly x: number; readonly y: number }
/** Placed cold frames (positions), cached on the structure version; empty on most worlds. */
export function coldFrames(world: World): Spot[] {
  const out: Spot[] = [];
  for (const e of piecesWhere(world, "coldframe", (d) => !!d.features.coldFrame)) { const t = world.get(e, Transform); if (t) out.push({ x: t.x, y: t.y }); }
  return out;
}
/** Crop spot inside a cold frame (the frame spawns its crop at the piece centre). */
export const inColdFrame = (frames: readonly Spot[], x: number, y: number): boolean => frames.some((f) => Math.hypot(f.x - x, f.y - y) <= 0.75);

const spraying = new WeakMap<World, Spot[]>();
export function setSpraying(world: World, list: Spot[]): void { spraying.set(world, list); }
/** True when a live sprinkler reaches (x, y). */
export function sprayedAt(world: World, x: number, y: number): boolean {
  const l = spraying.get(world); if (!l || l.length === 0) return false;
  const r = PLACEABLES.sprinkler.radius;
  for (const s of l) if (Math.hypot(s.x - x, s.y - y) <= r) return true;
  return false;
}
export type { Entity };
