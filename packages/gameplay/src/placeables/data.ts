/**
 * ADR-597/598 new placeables: data (data/placeables.json) + cached piece lists. Import-light (json + core + defs) so
 * ai/storage_api, farming and wells can read it without import cycles.
 */
import type { Entity, World } from "@engine/core";
import { Transform } from "@engine/core";
import { BuildPiece, Dead } from "../components.js";
import { gameplayDefs } from "../config.js";
import { StructureIndexRes } from "../building/structure.js";
import type { PieceDef } from "../defs.js";
import raw from "../../data/placeables.json";

export interface RuleIn { readonly items: readonly string[]; readonly count: number }
export interface RuleOut { readonly item: string; readonly count: number }
export interface ProcRule { readonly ins: readonly RuleIn[]; readonly outs: readonly RuleOut[]; readonly seconds: number }
export interface ProcFuel { readonly items: readonly string[]; readonly seconds?: number; readonly uses?: number }
export interface ProcessorSpec {
  readonly env?: "open_air"; readonly nightMul?: number; readonly power?: boolean; readonly speed?: number; readonly fuel?: ProcFuel;
  readonly rules?: readonly ProcRule[]; readonly rulesFrom?: string; readonly water?: boolean; readonly seconds?: number;
}
export interface PlaceablesData {
  everyTicks: number; processors: Record<string, ProcessorSpec>; water: Record<string, { rainSecondsPerSip: number }>;
  sprinkler: { radius: number; waterTileRange: number; storeRange: number; storeSecondsPerSip: number; scanSeconds: number };
  sensor: { rearmSeconds: number; ringSeconds: number; scanEveryTicks: number };
  autoDoor: { openRadius: number; closeAfterSeconds: number; doorRange: number };
  poultry: { kinds: string[]; radius: number; layMul: number };
}
export const PLACEABLES: PlaceablesData = raw as unknown as PlaceablesData;
/** A processor's rules (resolving rulesFrom). */
export function rulesOf(key: string): readonly ProcRule[] {
  const s = PLACEABLES.processors[key]; if (!s) return [];
  return s.rules ?? (s.rulesFrom ? rulesOf(s.rulesFrom) : []);
}
export const isProcessorKey = (key: string | undefined): boolean => !!key && key in PLACEABLES.processors;
/** Pieces that hold machine / product stock, never random loot (the AI storage routines skip them). */
export const isMachineKey = (key: string | undefined): boolean => isProcessorKey(key) || key === "chicken_coop";

const cache = new WeakMap<World, Map<string, { version: number; list: Entity[] }>>();
/** Placed pieces whose def matches `pred` (sorted by entity id), cached on the StructureIndex version (bumped by every
 *  piece add / remove) so a 1 Hz system does not scan every piece per pass. Dead pieces are filtered on read. */
export function piecesWhere(world: World, tag: string, pred: (d: PieceDef) => boolean): Entity[] {
  const si = world.getResource(StructureIndexRes); const defs = gameplayDefs(world); const ver = si ? si.version : -1;
  let m = cache.get(world); if (!m) { m = new Map(); cache.set(world, m); }
  let e = m.get(tag);
  if (!e || !si || e.version !== ver) {
    const list: Entity[] = [];
    for (const p of world.query([BuildPiece, Transform])) { const d = defs.pieces.get(world.getField(p, BuildPiece, "type") ?? 0); if (d && pred(d)) list.push(p); }
    list.sort((a, b) => a - b); e = { version: ver, list }; m.set(tag, e);
  }
  return e.list.filter((p) => world.isAlive(p) && !world.has(p, Dead));
}
