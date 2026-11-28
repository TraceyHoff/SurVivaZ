/**
 * ADR-597/598 unattended processors (drying rack, smokehouse, compost bin, kilns, dehydrator, grain mill, water filters).
 * Authority, 1 Hz. Each processor piece owns a Container; per pass the piece looks for the first rule whose inputs are
 * in its slots, works on it (progress seconds, wood / charcoal fuel for fired machines, open-air + night rules for the
 * drying rack, grid power for electric ones) and on completion swaps inputs for outputs. A full container holds the
 * finished batch (never voids it). Progress / fuel are runtime-only (a reload restarts the current batch; nothing is
 * lost). Powered machines draw full watts only while `Working.on` (power.json use "work").
 */
import { DEFAULT_TICK_HZ, Transform, Weather, type Entity, type World } from "@engine/core";
import { AttachKind, BuildPiece, Power, Working } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { isSnowing, type GameDefs } from "../defs.js";
import { isSunUp } from "../farming.js";
import { readSlots, removeItem, slotsAdd, slotsCount, slotsRemove, writeSlots, type ScratchSlots } from "../inventory.js";
import { resolveAttachment } from "../building/links.js";
import { shelterAt } from "../building/shelter.js";
import { isRaining } from "../realism.js";
import { isProcessorKey, PLACEABLES, piecesWhere, rulesOf, type ProcessorSpec } from "./data.js";

interface CRule { readonly ins: readonly { ids: number[]; count: number }[]; readonly outs: readonly { id: number; count: number }[]; readonly seconds: number }
interface Compiled { readonly rules: readonly CRule[]; readonly fuelIds: number[]; readonly fuelSeconds: number; readonly fuelUses: number }
const compiled = new WeakMap<GameDefs, Map<string, Compiled>>();
function compile(defs: GameDefs, key: string, spec: ProcessorSpec): Compiled {
  let m = compiled.get(defs); if (!m) compiled.set(defs, (m = new Map()));
  let c = m.get(key); if (c) return c;
  c = {
    rules: rulesOf(key).map((r) => ({ ins: r.ins.map((g) => ({ ids: g.items.map((k) => defs.itemId(k)), count: g.count })), outs: r.outs.map((o) => ({ id: defs.itemId(o.item), count: o.count })), seconds: r.seconds })),
    fuelIds: (spec.fuel?.items ?? []).map((k) => defs.itemId(k)), fuelSeconds: spec.fuel?.seconds ?? 0, fuelUses: spec.fuel?.uses ?? 0,
  };
  m.set(key, c); return c;
}

interface Run { progress: number; fuel: number; rule: number }
const runs = new WeakMap<World, Map<Entity, Run>>();
const runOf = (world: World, e: Entity): Run => {
  let m = runs.get(world); if (!m) runs.set(world, (m = new Map()));
  let r = m.get(e); if (!r) m.set(e, (r = { progress: 0, fuel: 0, rule: -1 })); return r;
};

const groupCount = (v: ScratchSlots, ids: readonly number[]): number => { let n = 0; for (const id of ids) n += slotsCount(v, id); return n; };
function findRule(v: ScratchSlots, c: Compiled): number {
  for (let i = 0; i < c.rules.length; i++) if (c.rules[i]!.ins.every((g) => groupCount(v, g.ids) >= g.count)) return i;
  return -1;
}
/** Swap a rule's inputs for its outputs on `v`; false when the outputs do not fit (v is then discarded by the caller). */
function applyRule(world: World, defs: GameDefs, v: ScratchSlots, r: CRule): boolean {
  for (const g of r.ins) {
    let left = g.count;
    for (const id of g.ids) { const n = Math.min(left, slotsCount(v, id)); if (n > 0) { slotsRemove(v, id, n); left -= n; } }
    if (left > 0) return false;
  }
  for (const o of r.outs) if (slotsAdd(v, o.id, o.count, defs, world.tick) < o.count) return false;
  return true;
}

/** Speed factor of an open-air machine right now: 0 when rain / snow reaches it, nightMul after sunset. */
export function openAirFactor(world: World, x: number, y: number, spec: ProcessorSpec): number {
  const kind = world.env(Weather).kind;
  if ((isRaining(kind) || isSnowing(kind)) && shelterAt(world, x, y, 0).rain > 0.5) return 0;
  return isSunUp(world) ? 1 : spec.nightMul ?? 1;
}

/** Take one fuel item from the box (true = fuel now burning). */
function refuel(world: World, box: Entity, c: Compiled, run: Run): boolean {
  for (const id of c.fuelIds) if (removeItem(world, box, id, 1)) { run.fuel += c.fuelUses || c.fuelSeconds; return true; }
  return false;
}

/** One 1 Hz step of a processor piece; returns whether it is working (drives Working / power use). */
function step(world: World, defs: GameDefs, e: Entity, key: string, spec: ProcessorSpec, dt: number): boolean {
  const box = resolveAttachment(world, e, AttachKind.Storage); if (box === undefined) return false;
  const run = runOf(world, e); const c = compile(defs, key, spec);
  if (spec.power && !world.getField(e, Power, "powered")) return false;
  const tf = world.get(e, Transform)!;
  let speed = spec.speed ?? 1;
  if (spec.env === "open_air") { const f = openAirFactor(world, tf.x, tf.y, spec); if (f <= 0) return false; speed *= f; }
  const v = readSlots(world, box);
  if (spec.water) return stepWater(world, defs, box, v, spec, c, run, dt * speed);
  const ri = findRule(v, c);
  if (ri < 0) { run.progress = 0; run.rule = -1; return false; }
  if (ri !== run.rule) { run.rule = ri; run.progress = 0; }
  const rule = c.rules[ri]!;
  if (run.progress >= rule.seconds) { // batch done: finish when the outputs fit, else hold it
    if (!applyRule(world, defs, v, rule)) return false;
    writeSlots(world, box, v, defs); run.progress = 0; run.rule = -1; return false;
  }
  if (c.fuelSeconds > 0 && run.fuel <= 0 && !refuel(world, box, c, run)) return false;
  if (c.fuelSeconds > 0) run.fuel -= dt;
  run.progress += dt * speed;
  return true;
}

/** Water filters: a raw water container in the box becomes its safe (well-style) variant after `seconds`. */
function stepWater(world: World, defs: GameDefs, box: Entity, v: ScratchSlots, spec: ProcessorSpec, c: Compiled, run: Run, dt: number): boolean {
  let slot = -1;
  for (let i = 0; i < v.slotCount; i++) if (v.item(i) && (defs.items.get(v.item(i))?.wellTarget ?? 0) > 0) { slot = i; break; }
  if (slot < 0) { run.progress = 0; return false; }
  if (c.fuelUses > 0 && run.fuel <= 0 && !refuel(world, box, c, run)) return false;
  run.progress += dt;
  if (run.progress < (spec.seconds ?? 20)) return true;
  const idef = defs.items.get(v.item(slot))!;
  v.put(slot, idef.wellTarget, v.count(slot), v.created(slot), v.durability(slot));
  writeSlots(world, box, v, defs); run.progress = 0;
  if (c.fuelUses > 0) run.fuel -= 1;
  return true;
}

function setWorking(world: World, e: Entity, on: boolean): void {
  const cur = world.getField(e, Working, "on");
  if (cur === undefined) world.add(e, Working, { on: on ? 1 : 0 }); // every machine carries the flag so the client draws `unlit` from the start
  else if (cur !== (on ? 1 : 0)) world.setField(e, Working, "on", on ? 1 : 0);
}
export { setWorking };

export function processorSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const defs = gameplayDefs(world); const dt = PLACEABLES.everyTicks / DEFAULT_TICK_HZ;
  const runMap = runs.get(world);
  for (const e of piecesWhere(world, "processor", (d) => isProcessorKey(d.key))) {
    const key = defs.pieces.get(world.getField(e, BuildPiece, "type") ?? 0)!.key;
    setWorking(world, e, step(world, defs, e, key, PLACEABLES.processors[key]!, dt));
  }
  if (runMap && runMap.size > 256) for (const e of [...runMap.keys()]) if (!world.isAlive(e)) runMap.delete(e);
}
