/**
 * ADR-604: unattended-processor run state (current rule, batch progress seconds, fuel left), shared leaf:
 * placeables/processors.ts advances it, building/persist.ts saves and restores it through the STRC codec (v8),
 * so a part-finished batch survives a reload instead of restarting. Import-light (core types only) so neither
 * side creates an import cycle.
 */
import type { Entity, World } from "@engine/core";

export interface ProcessorRun { progress: number; fuel: number; rule: number }
const runs = new WeakMap<World, Map<Entity, ProcessorRun>>();

/** The entity's run state, created idle on first use. */
export function processorRunOf(world: World, e: Entity): ProcessorRun {
  let m = runs.get(world); if (!m) runs.set(world, (m = new Map()));
  let r = m.get(e); if (!r) m.set(e, (r = { progress: 0, fuel: 0, rule: -1 })); return r;
}
/** The entity's run state if one exists (save path: a processor that never ran has nothing worth saving). */
export const processorRunPeek = (world: World, e: Entity): ProcessorRun | undefined => runs.get(world)?.get(e);
/** Restore a saved run state onto a freshly decoded piece (STRC v8). */
export function restoreProcessorRun(world: World, e: Entity, run: ProcessorRun): void {
  let m = runs.get(world); if (!m) runs.set(world, (m = new Map()));
  m.set(e, { progress: Math.max(0, run.progress), fuel: Math.max(0, run.fuel), rule: run.rule });
}
/** The world's whole run map (processorSystem prunes dead entities from it). */
export const processorRunMap = (world: World): Map<Entity, ProcessorRun> | undefined => runs.get(world);
