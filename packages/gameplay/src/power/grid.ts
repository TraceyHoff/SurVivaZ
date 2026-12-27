/**
 * ADR-590 electricity tier: the power grid (authority). Cheap by construction:
 *  - the solve runs every POWER.everyTicks (20 = 1 Hz), never per frame;
 *  - topology (which nodes form a network) is rebuilt only when the set of powered pieces changes
 *    (count + id signature) or every topologyEveryTicks as a safety net — union-find over a spatial hash;
 *  - Power fields are written only when a value changes, so replication stays quiet in steady state.
 * Networks: nodes of the same tribe link when their distance <= max(reachA, reachB) (power.json $comment).
 * Solve per network: renewables (solar / wind / water) + fuel generators (load-following) meet demand;
 * surplus charges batteries (rate- and capacity-capped), a deficit discharges them; anything still short
 * browns out consumers in a deterministic (entity id) order. Clients only read Power (view + UI).
 */
import { DEFAULT_TICK_HZ, entityIndex, timeOfDay, Transform, Weather, seasonAt, type CommandHandlers, type Entity, type World } from "@engine/core";
import { installSpatialIndex, waterDepthAt, WaterDepth } from "@engine/world";
import { AttachKind, BuildPiece, Container, CraftQueue, Crafter, CraftingStation, Crop, Dead, Emitter, PieceLink, Power, PoweredRoom, PowerInfo, PowerStore, Thermostat, ResourceNode, Tribe, Working } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { StationKind, type GameDefs, type PieceDef } from "../defs.js";
import { attachmentsOf, resolveAttachment } from "../building/links.js";
import { ensurePowerHeat, hasPrivilege } from "../building/place.js";
import { ambientTemperature, emitterHeatAt, shelteredAirTemp } from "../systems/environment.js";
import { roomVentRetention, structuralRoomOpennessAt } from "../building/shelter.js";
import { approachTemp, invalidateThermostats } from "./thermal.js";
import { readSlots, removeItem } from "../inventory.js";
import { runningQueueStation } from "../systems/craft_queue.js";
import { isWaterFrozen } from "../frozen.js";
import { isFlowingWaterAt } from "./water.js";
import { isUnderground } from "../terrain_depth.js";
import { TerrainRes } from "../world.js";
import { batteryLossPerDay, clampThermostatF, POWER, POWER_WHY, powerHeatOf, powerSpecFor, type PowerSpec } from "./data.js";
export { addPowerState } from "./state.js";
import { PowerToggleCmd, SetThermostatCmd } from "./commands.js";
import { cellCoordsAt, regionsOf, weatherAt } from "../weather_field.js"; // ADR-868: per-cell weather for sources

const DT = POWER.everyTicks / DEFAULT_TICK_HZ; // seconds of sim time per solve
const WH = DT / 3600; // watt -> watt-hours per solve
const LINK_CELL = 16;

interface Node {
  readonly e: Entity; readonly spec: PowerSpec; readonly def: PieceDef; readonly x: number; readonly y: number; readonly tribe: number;
  /** water mills: flow multiplier from the site (computed at topology build) */ water: number;
}
interface GridState { sig: string; builtTick: number; nets: Node[][]; nodes: Map<Entity, Node> }
const STATE = new WeakMap<World, GridState>();

/** Power spec of a placed piece entity (undefined = not on the grid). */
export function pieceSpec(world: World, e: Entity, defs: GameDefs = gameplayDefs(world)): PowerSpec | undefined {
  const t = world.getField(e, BuildPiece, "type"); if (t === undefined) return undefined;
  return powerSpecFor(defs.pieces.get(t), world.getField(e, BuildPiece, "tier") ?? 0, defs.tiers);
}
/** ADR-596: site flow of a water mill — only FLOWING water counts (deep 1.0 / shallow 0.7); still water gives 0. */
function waterSite(world: World, n: { x: number; y: number; spec: PowerSpec }): number {
  const terrain = world.getResource(TerrainRes); if (!terrain || !n.spec.water) return 0;
  const shallowR = gameplayDefs(world).movement.shallowRadius;
  const tx = Math.floor(n.x), ty = Math.floor(n.y); let best = 0;
  const r = n.spec.water === "on" ? 0 : 2;
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const x = tx + dx, y = ty + dy; if (!isFlowingWaterAt(world, x, y)) continue;
    const m = waterDepthAt(terrain.tileAt, x, y, shallowR) === WaterDepth.Deep ? POWER.water.riverMul : POWER.water.shallowRiverMul;
    if (m > best) best = m;
  }
  return best;
}

/** ADR-596: a switched-off pylon stops relaying (reach 0); every other node keeps its reach while off. */
const reachOf = (world: World, n: { e: Entity; spec: PowerSpec }): number => n.spec.role === "pylon" && (world.getField(n.e, Power, "on") ?? 1) === 0 ? 0 : n.spec.reach;
function buildTopology(world: World, defs: GameDefs, list: Entity[], sig: string): GridState {
  const tf = world.store(Transform); const nodes: Node[] = [];
  for (const e of list) {
    const spec = pieceSpec(world, e, defs); if (!spec) continue;
    const s = tf.slot(entityIndex(e)); if (s < 0) continue;
    const def = defs.pieces.get(world.getField(e, BuildPiece, "type")!)!;
    const n: Node = { e, spec, def, x: tf.data.x[s]!, y: tf.data.y[s]!, tribe: world.getField(e, Tribe, "id") ?? 0, water: 0 };
    if (spec.kind === "water") n.water = waterSite(world, n);
    if (powerHeatOf(spec).c !== 0) ensurePowerHeat(world, e); // ADR-596: pieces placed before draw heat gain their heat sibling; ADR-598: chillers too
    if (spec.thermostat && world.isRegistered(Thermostat) && !world.has(e, Thermostat)) world.add(e, Thermostat, { targetF: spec.thermostat.defaultF });
    nodes.push(n);
  }
  // union-find over a spatial hash (cell = LINK_CELL; max reach 16 => neighbours within the 3x3 / 5x5 block)
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  const cells = new Map<string, number[]>();
  nodes.forEach((n, i) => { const k = `${Math.floor(n.x / LINK_CELL)},${Math.floor(n.y / LINK_CELL)}`; (cells.get(k) ?? cells.set(k, []).get(k)!).push(i); });
  const maxReach = Math.max(1, ...nodes.map((n) => n.spec.reach)); const span = Math.ceil(maxReach / LINK_CELL);
  nodes.forEach((a, i) => {
    if (reachOf(world, a) <= 0) return; // consumers (and switched-off pylons, ADR-596) link only from a node with reach
    const cx = Math.floor(a.x / LINK_CELL), cy = Math.floor(a.y / LINK_CELL);
    for (let dy = -span; dy <= span; dy++) for (let dx = -span; dx <= span; dx++) for (const j of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
      if (j === i) continue; const b = nodes[j]!; if (b.tribe !== a.tribe) continue;
      if (Math.hypot(a.x - b.x, a.y - b.y) <= Math.max(reachOf(world, a), reachOf(world, b))) { const ra = find(i), rb = find(j); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); }
    }
  });
  const groups = new Map<number, Node[]>();
  nodes.forEach((n, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(n); });
  return { sig, builtTick: world.tick, nets: [...groups.values()], nodes: new Map(nodes.map((n) => [n.e, n])) };
}

/** Per-solve globals: solar factor (sun elevation x season x weather), wind speed, the reasons behind them, and the freeze. */
/** ADR-868: solar / wind are sampled per position (cached per weather cell per solve) —
 *  a panel under a storm cell and a turbine in the clear cell beside it solve differently. */
interface Env { solarAt: (x: number, y: number) => { solar: number; kind: number; weatherMul: number }; windAt: (x: number, y: number) => number; sun: number; frozen: boolean; outside: (x: number, y: number) => number; trees: { x: number; y: number }[] }
/** ADR-698: tree resource kinds (def key "tree" or "*_tree"; a stump is not a tree), resolved once per world. */
const treeKindsByWorld = new WeakMap<World, Set<number>>();
function treeKinds(world: World): Set<number> {
  let s = treeKindsByWorld.get(world);
  if (!s) {
    s = new Set();
    for (const [id, def] of gameplayDefs(world).resources) if (def.key === "tree" || def.key.endsWith("_tree")) s.add(id);
    treeKindsByWorld.set(world, s);
  }
  return s;
}
/** ADR-698: standing trees within `r` tiles of a point (positions collected once per solve in environment()). */
function treesNear(env: Env, x: number, y: number, r: number): number {
  let n = 0; const r2 = r * r;
  for (const t of env.trees) { const dx = t.x - x, dy = t.y - y; if (dx * dx + dy * dy <= r2) n++; }
  return n;
}
function environment(world: World): Env {
  let sun = 1;
  const tod = timeOfDay(world);
  if (tod.dayLengthTicks > 0 && tod.sun) {
    const { sunrise, sunset } = tod.sun; const h = tod.hours;
    sun = h >= sunrise && h < sunset ? Math.sin(Math.PI * (h - sunrise) / (sunset - sunrise)) : 0;
  }
  const w = seasonAt(world).weights; const sm = POWER.solar.seasonMul;
  const season = (w[0] ?? 1) * (sm.summer ?? 1) + (w[1] ?? 0) * (sm.fall ?? 1) + (w[2] ?? 0) * (sm.winter ?? 1) + (w[3] ?? 0) * (sm.spring ?? 1);
  // ADR-868: per-position weather for sources, cached per weather cell for the solve.
  const cellSamples = new Map<string, { solar: number; wind: number; kind: number; weatherMul: number }>();
  const sampleAt = (x: number, y: number): { solar: number; wind: number; kind: number; weatherMul: number } => {
    let regions; try { regions = regionsOf(world); } catch { regions = undefined; }
    const { cx, cy } = regions ? cellCoordsAt(regions, x, y) : { cx: 0, cy: 0 };
    const k = `${cx},${cy}`; let v = cellSamples.get(k);
    if (v === undefined) {
      try {
        const wx = weatherAt(world, x, y, regions); const m = POWER.solar.weatherMul[String(wx.kind)] ?? 1;
        const weatherMul = 1 + (m - 1) * Math.min(1, Math.max(0.5, wx.intensity || 1));
        v = { solar: Math.max(0, sun * season * weatherMul), wind: wx.windSpeed, kind: wx.kind, weatherMul };
      } catch { v = { solar: Math.max(0, sun * season), wind: 0, kind: 0, weatherMul: 1 }; /* no weather field: clear, calm */ }
      cellSamples.set(k, v);
    }
    return v;
  };
  const solarAt = (x: number, y: number) => sampleAt(x, y);
  const windAt = (x: number, y: number) => sampleAt(x, y).wind;
  let frozen = false; try { frozen = isWaterFrozen(world); } catch { frozen = false; }
  const cells = new Map<string, number>(); // outdoor air per 8-tile cell, sampled lazily once per solve (powered-tier rooms)
  const outside = (x: number, y: number): number => { const k = `${Math.floor(x / 8)},${Math.floor(y / 8)}`; let v = cells.get(k); if (v === undefined) { try { v = ambientTemperature(world, x, y); } catch { v = POWER.poweredTier.holdC; } cells.set(k, v); } return v; };
  // ADR-698: one pass over standing tree nodes per solve (the solve is 1 Hz; sources then count locally).
  const kinds = treeKinds(world); const trees: { x: number; y: number }[] = [];
  for (const e of world.query([ResourceNode, Transform])) {
    if (!kinds.has(world.getField(e, ResourceNode, "kind") ?? -1)) continue;
    const t = world.get(e, Transform); if (t) trees.push({ x: t.x, y: t.y });
  }
  return { solarAt, windAt, sun: sun * season, frozen, outside, trees };
}
/** Wind turbine output fraction for a hub wind speed (tiles/s): cubic-ish ramp from cutIn to rated, 0 above cutOut. */
export function windFraction(speed: number): number {
  const { cutIn, rated, cutOut } = POWER.wind;
  if (speed < cutIn || speed >= cutOut) return 0;
  if (speed >= rated) return 1;
  const f = (speed - cutIn) / (rated - cutIn); return f * f;
}
/** ADR-596: a source's output (W) and why (POWER_WHY) — solar by sun x season x weather, wind by the weather's wind
 *  speed, water by site flow and the winter freeze (ice stops the wheel; it turns again on the thaw). */
function sourceOutput(world: World, n: Node, env: Env): { w: number; why: number } {
  const p = n.spec.produce ?? 0;
  switch (n.spec.kind) {
    case "solar": {
      if (isUnderground(world, n.x, n.y)) return { w: 0, why: POWER_WHY.underground };
      // ADR-698: canopy shade — trees close to a panel cut its light.
      const shade = Math.min(POWER.solar.shadeMax, treesNear(env, n.x, n.y, POWER.solar.shadeRadius) * POWER.solar.shadePerTree);
      const sol = env.solarAt(n.x, n.y); // ADR-868: the panel's own cell
      const w = p * sol.solar * (1 - shade);
      const why = env.sun <= 0 ? POWER_WHY.night : shade >= 0.35 ? POWER_WHY.shaded : sol.weatherMul < 0.9 ? POWER_WHY.weather + sol.kind : env.sun < 0.5 ? POWER_WHY.lowSun : POWER_WHY.sunny;
      return { w, why };
    }
    case "wind": {
      // ADR-698: shelter — trees close to a turbine bleed off the wind before it reaches the hub.
      const shelter = Math.min(POWER.wind.shelterMax, treesNear(env, n.x, n.y, POWER.wind.shelterRadius) * POWER.wind.shelterPerTree);
      const localWind = env.windAt(n.x, n.y); // ADR-868: the turbine's own cell
      const v = localWind * (n.spec.reach >= 10 ? POWER.wind.largeHubMul : 1) * (1 - shelter); const f = windFraction(v);
      const why = v >= POWER.wind.cutOut ? POWER_WHY.tooWindy : f <= 0 && shelter >= 0.3 && localWind >= POWER.wind.cutIn ? POWER_WHY.sheltered : f <= 0 ? POWER_WHY.calm : f < 0.5 ? POWER_WHY.lightWind : POWER_WHY.strongWind;
      return { w: p * f, why };
    }
    case "water": {
      if (n.water <= 0) return { w: 0, why: POWER_WHY.noFlow };
      if (env.frozen) return { w: 0, why: POWER_WHY.frozen };
      return { w: p * n.water, why: n.water < 1 ? POWER_WHY.shallow : POWER_WHY.flowing };
    }
    default: return { w: 0, why: POWER_WHY.none };
  }
}

/** Fuel seconds one item gives a generator (0 = not a generator fuel). */
function fuelSecondsOf(defs: GameDefs, item: number): number {
  const d = defs.items.get(item); if (!d) return 0;
  const l = POWER.fuel.liquidSeconds[d.key]; if (l) return l;
  return d.fuelSeconds > 0 ? d.fuelSeconds * POWER.fuel.solidMul : 0;
}
/** Seconds of fuel left in a generator's tank (current item + container). */
function fuelReserve(world: World, defs: GameDefs, n: Node): number {
  let s = world.getField(n.e, PowerStore, "fuel") ?? 0;
  const st = resolveAttachment(world, n.e, AttachKind.Storage); if (st === undefined) return s;
  const v = readSlots(world, st); for (let i = 0; i < v.slotCount; i++) s += v.count(i) * fuelSecondsOf(defs, v.item(i));
  return s;
}
/** Burn `seconds` of full-rate fuel, pulling the next fuel item from the container when the current one runs out. */
function burnFuel(world: World, defs: GameDefs, n: Node, seconds: number): void {
  let f = world.getField(n.e, PowerStore, "fuel") ?? 0; f -= seconds;
  while (f <= 0) {
    const st = resolveAttachment(world, n.e, AttachKind.Storage); if (st === undefined) break;
    const v = readSlots(world, st); let took = 0;
    for (let i = 0; i < v.slotCount && !took; i++) { const it = v.item(i); const fs = it ? fuelSecondsOf(defs, it) : 0; if (fs > 0 && removeItem(world, st, it, 1)) took = fs; }
    if (!took) { f = 0; break; }
    f += took;
  }
  world.setField(n.e, PowerStore, "fuel", Math.max(0, f));
}

interface UseCtx { crafting: { x: number; y: number; kind: StationKind }[] }
function inUse(world: World, n: Node, ctx: UseCtx): boolean {
  switch (n.spec.use) {
    case "always": return true;
    case "work": return (world.getField(n.e, Working, "on") ?? 0) !== 0; // ADR-597/598
    case "switch": case undefined: return true; // the on switch gates draw already
    case "food": {
      const st = resolveAttachment(world, n.e, AttachKind.Storage); if (st === undefined) return false;
      const v = readSlots(world, st); for (let i = 0; i < v.slotCount; i++) if (v.count(i)) return true; return false;
    }
    case "craft": {
      const kind = world.getField(n.e, CraftingStation, "kind") ?? StationKind.None; const range = world.getField(n.e, CraftingStation, "range") ?? 3;
      return ctx.crafting.some((c) => c.kind === kind && Math.hypot(c.x - n.x, c.y - n.y) <= range);
    }
    case "grow": {
      const found: Entity[] = [];
      for (const c of installSpatialIndex(world).queryRadius(n.x, n.y, 1.25, found)) if (world.has(c, Crop) && (world.getField(c, Crop, "kind") ?? 0) > 0) return true;
      return false;
    }
  }
  return true;
}
function craftingNow(world: World): UseCtx["crafting"] {
  const out: UseCtx["crafting"] = []; const defs = gameplayDefs(world); const tf = world.store(Transform);
  const push = (e: Entity, kind: StationKind): void => { const s = tf.slot(entityIndex(e)); if (s >= 0 && kind !== StationKind.None) out.push({ x: tf.data.x[s]!, y: tf.data.y[s]!, kind }); };
  for (const e of world.query([Crafter, Transform])) { const r = world.getField(e, Crafter, "recipe") ?? 0; if (r) push(e, defs.recipes.get(r)?.station ?? StationKind.None); }
  for (const e of world.query([CraftQueue, Transform])) { const k = runningQueueStation(world, e); if (k !== StationKind.None) push(e, k); }
  return out;
}

const pct = (v: number): number => Math.max(0, Math.min(100, Math.round(v * 100)));
const q10 = (w: number): number => Math.min(0xffff, Math.round(w / 10)); // tens of watts
type InfoField = "out" | "inW" | "why" | "stored" | "gStored" | "gCap" | "gIn" | "gOut" | "cold";
const daySeconds = (world: World): number => { const d = timeOfDay(world).dayLengthTicks; return d > 0 ? d / DEFAULT_TICK_HZ : 3600; };
/** Air at a battery (deg C), refreshed every battery.tempEverySolves solves: sheltered / indoor air + nearby heat (capped). */
const BTEMP = new WeakMap<World, Map<Entity, { at: number; t: number }>>();
function batteryTempC(world: World, n: Node): number {
  let m = BTEMP.get(world); if (!m) BTEMP.set(world, (m = new Map()));
  const c = m.get(n.e); if (c && world.tick - c.at < POWER.everyTicks * POWER.battery.tempEverySolves) return c.t;
  const z = world.getField(n.e, Transform, "z") ?? 0;
  let t: number; try { t = shelteredAirTemp(world, n.x, n.y, z).temp + Math.min(15, emitterHeatAt(world, n.x, n.y, z)); } catch { t = POWER.battery.warmC; }
  m.set(n.e, { at: world.tick, t }); return t;
}
/** Exact interior temperatures (server-side; PoweredRoom.tempC is the networked copy, written on a >= 0.1 C move). */
const ROOM = new WeakMap<World, Map<Entity, number>>();
function roomTemp(world: World, n: Node, powered: boolean, outside: (x: number, y: number) => number): void {
  let m = ROOM.get(world); if (!m) ROOM.set(world, (m = new Map()));
  const pt = POWER.poweredTier; const out = outside(n.x, n.y);
  let cur = m.get(n.e);
  if (cur === undefined) { const net = world.getField(n.e, PoweredRoom, "tempC"); const vt = gameplayDefs(world).vitals; cur = net !== undefined && !Number.isNaN(net) ? net : Math.min(vt.comfortMax, Math.max(vt.comfortMin, out)); }
  const z = world.getField(n.e, Transform, "z") ?? 0;
  // Edge walls sit on tile boundaries (e.g. x = 10.0 or y = 10.0); sample both adjacent tiles and take the most-enclosed interior side.
  let open = structuralRoomOpennessAt(world, n.x, n.y, z);
  if (Math.abs(n.x - Math.round(n.x)) < 0.05) open = Math.min(structuralRoomOpennessAt(world, n.x - 0.5, n.y, z), structuralRoomOpennessAt(world, n.x + 0.5, n.y, z));
  else if (Math.abs(n.y - Math.round(n.y)) < 0.05) open = Math.min(structuralRoomOpennessAt(world, n.x, n.y - 0.5, z), structuralRoomOpennessAt(world, n.x, n.y + 0.5, z));
  const ret = roomVentRetention(open);
  const holdTarget = out + (pt.holdC - out) * ret;
  cur = powered ? approachTemp(cur, holdTarget, DT, pt.holdTauS * ret) : approachTemp(cur, out, DT, pt.driftTauS * ret);
  m.set(n.e, cur);
  const prev = world.getField(n.e, PoweredRoom, "tempC");
  if (prev === undefined || Number.isNaN(prev) || Math.abs(prev - cur) >= 0.1) world.setField(n.e, PoweredRoom, "tempC", Math.round(cur * 10) / 10);
}
function writeInfo(world: World, e: Entity, f: InfoField, v: number): void { if (world.getField(e, PowerInfo, f) !== v) world.setField(e, PowerInfo, f, v); }
function write(world: World, e: Entity, f: "on" | "powered" | "active" | "level" | "supply" | "demand", v: number): boolean {
  if (world.getField(e, Power, f) === v) return false; world.setField(e, Power, f, v); return true;
}
/** Network totals (UI only): rewritten when they move by >= 50 W (or to / from 0), so a drifting solar output stays off the wire. */
function writeTotal(world: World, e: Entity, f: "supply" | "demand", v: number): void {
  const cur = world.getField(e, Power, f) ?? 0;
  if (cur !== v && (Math.abs(cur - v) >= 5 || v === 0 || cur === 0)) world.setField(e, Power, f, v);
}
/** Light / heat attachments follow `active` (ADR-590: lamps, heater, powered building tier). */
export function setPowerEmitters(world: World, piece: Entity, spec: PowerSpec, active: boolean): void {
  for (const a of attachmentsOf(world, piece)) {
    if (!world.has(a, Emitter)) continue;
    const kind = world.getField(a, PieceLink, "kind");
    const want = kind === AttachKind.Light ? (active ? 1 : 0) : kind === AttachKind.Heat ? (active && !spec.thermostat ? powerHeatOf(spec).c : 0) : undefined; // ADR-596: draw heat (thermostat pieces regulate via applyThermostatAt)
    if (want !== undefined && world.getField(a, Emitter, "strength") !== want) world.setField(a, Emitter, "strength", want);
  }
}

/** One network's solve. Exported for tests. */
function solveNet(world: World, defs: GameDefs, net: Node[], env: Env, ctx: UseCtx, force: boolean): void {
  const standby = POWER.standbyFraction;
  let renew = 0, demand = 0;
  const out = new Map<Entity, number>(); const draw = new Map<Entity, number>(); const use = new Map<Entity, boolean>(); const why = new Map<Entity, number>();
  const batteries: Node[] = []; const gens: Node[] = []; const loads: Node[] = [];
  for (const n of net) {
    const on = (world.getField(n.e, Power, "on") ?? 1) !== 0;
    if (n.spec.store && on) batteries.push(n); // ADR-596: a switched-off battery is disconnected (no charge, no discharge)
    if (n.spec.role === "source") {
      if (!on) { out.set(n.e, 0); why.set(n.e, POWER_WHY.off); continue; }
      if (n.spec.kind === "fuel") gens.push(n);
      else { const r = sourceOutput(world, n, env); out.set(n.e, r.w); why.set(n.e, r.why); renew += r.w; }
    } else if (n.spec.role === "consumer" || n.spec.role === "pylon") {
      if (!on) { draw.set(n.e, 0); use.set(n.e, false); continue; }
      const u = inUse(world, n, ctx); use.set(n.e, u);
      const w = (n.spec.watts ?? 0) * (u ? 1 : standby); draw.set(n.e, w); demand += w; loads.push(n);
    }
  }
  // battery headroom (W) and available discharge (W)
  let charge = 0, discharge = 0, stored = 0, cap = 0;
  for (const b of batteries) {
    const s = world.getField(b.e, PowerStore, "stored") ?? 0; const c = b.spec.store!; stored += s; cap += c;
    charge += Math.min(b.spec.rate ?? 0, (c - s) / WH); discharge += Math.min(b.spec.rate ?? 0, s / WH);
  }
  // fuel generators follow load: cover the deficit, and top the batteries up while they are below half
  let need = Math.max(0, demand - renew) + (cap > 0 && stored / cap < 0.5 ? charge : 0);
  for (const g of gens) {
    const p = g.spec.produce ?? 0; const w = need > 0 && fuelReserve(world, defs, g) > 0 ? Math.min(p, need) : 0;
    out.set(g.e, w); need -= w; renew += w; why.set(g.e, w > 0 ? POWER_WHY.running : fuelReserve(world, defs, g) > 0 ? POWER_WHY.idle : POWER_WHY.noFuel);
    if (w > 0) burnFuel(world, defs, g, DT * Math.max(POWER.fuel.minLoad, w / p));
  }
  const supply = renew;
  // balance
  let flow = supply - demand; // >0 charge, <0 discharge
  let poweredSet: Set<Entity>;
  if (flow >= 0 || -flow <= discharge) poweredSet = new Set(loads.map((n) => n.e));
  else {
    // brownout: power loads in entity order while the budget lasts
    let budget = supply + discharge; poweredSet = new Set();
    for (const n of [...loads].sort((a, b) => a.e - b.e)) { const w = draw.get(n.e)!; if (w <= budget) { poweredSet.add(n.e); budget -= w; } }
    let used = 0; for (const n of loads) if (poweredSet.has(n.e)) used += draw.get(n.e)!;
    flow = supply - used;
  }
  // distribute the flow over batteries (each rate / capacity capped), in entity order
  const bflow = new Map<Entity, number>();
  let rem = flow;
  for (const b of [...batteries].sort((a, c) => a.e - c.e)) {
    const s = world.getField(b.e, PowerStore, "stored") ?? 0; const c = b.spec.store!; const rate = b.spec.rate ?? 0;
    let w = 0;
    if (rem > 0) w = Math.min(rem, rate, (c - s) / WH);
    else if (rem < 0) w = -Math.min(-rem, rate, s / WH);
    rem -= w; bflow.set(b.e, w);
    world.setField(b.e, PowerStore, "stored", Math.max(0, Math.min(c, s + w * WH)));
  }
  const energised = supply > 0 || discharge > 0;
  // ADR-596: bank totals for the battery readout (switched-on batteries only)
  let gStored = 0, gIn = 0, gOut = 0;
  for (const b of batteries) { gStored += world.getField(b.e, PowerStore, "stored") ?? 0; const f = bflow.get(b.e) ?? 0; if (f > 0) gIn += f; else gOut -= f; }
  const sup10 = q10(supply), dem10 = q10(demand);
  for (const n of net) {
    const e = n.e; let powered = false, active = false, level = 0;
    const on = (world.getField(e, Power, "on") ?? 1) !== 0;
    switch (n.spec.role) {
      case "source": {
        const w = out.get(e) ?? 0; powered = on && (w > 0 || energised); active = on && w > 0;
        if (n.spec.kind === "fuel") level = pct(Math.min(1, fuelReserve(world, defs, n) / Math.max(1, POWER.fuel.liquidSeconds.lamp_oil ?? 600) / 4));
        break;
      }
      case "battery": powered = on && energised; active = on && Math.abs(bflow.get(e) ?? 0) > 1; break;
      default: powered = on && poweredSet.has(e); active = powered && (use.get(e) ?? false);
    }
    if (n.spec.store) level = pct((world.getField(e, PowerStore, "stored") ?? 0) / n.spec.store);
    const wasActive = (world.getField(e, Power, "active") ?? 0) !== 0;
    write(world, e, "powered", powered ? 1 : 0); write(world, e, "active", active ? 1 : 0);
    write(world, e, "level", level); writeTotal(world, e, "supply", sup10); writeTotal(world, e, "demand", dem10);
    if (force || wasActive !== active || world.tick < POWER.everyTicks * 2) { setPowerEmitters(world, e, n.spec, active); if (n.spec.thermostat) invalidateThermostats(world); }
    let cold = 0;
    if (n.spec.role === "battery") { // ADR-596: self-discharge, faster in the cold (air at the battery, indoors / heated rooms count)
      const t = batteryTempC(world, n); const loss = batteryLossPerDay(t);
      const s = world.getField(e, PowerStore, "stored") ?? 0;
      if (s > 0) world.setField(e, PowerStore, "stored", Math.max(0, s - n.spec.store! * loss * DT / daySeconds(world)));
      cold = t < POWER.battery.coldWarnC ? Math.min(255, Math.round(loss * 100)) : 0;
    }
    if (n.spec.room) roomTemp(world, n, powered, env.outside); // ADR-596 thermostat
    if (world.has(e, PowerInfo)) { // ADR-596 readout (sources + batteries)
      writeInfo(world, e, "cold", cold);
      const f = bflow.get(e) ?? 0; const isSrc = n.spec.role === "source";
      const o = isSrc ? (out.get(e) ?? 0) + (f < 0 ? -f : 0) : f < 0 ? -f : 0;
      writeInfo(world, e, "out", q10(o)); writeInfo(world, e, "inW", q10(f > 0 ? f : 0));
      writeInfo(world, e, "why", isSrc ? why.get(e) ?? POWER_WHY.none : on ? POWER_WHY.none : POWER_WHY.off);
      writeInfo(world, e, "stored", Math.round(world.getField(e, PowerStore, "stored") ?? 0));
      writeInfo(world, e, "gStored", Math.round(gStored)); writeInfo(world, e, "gCap", Math.round(cap));
      writeInfo(world, e, "gIn", q10(gIn)); writeInfo(world, e, "gOut", q10(gOut));
    }
  }
}

/** The grid system (authority; scheduled every POWER.everyTicks by install.ts). */
export function powerGridSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying || !world.isRegistered(Power)) return;
  const list = [...world.query([Power, BuildPiece, Transform])].filter((e) => !world.has(e, Dead)).sort((a, b) => a - b);
  if (!list.length) { STATE.delete(world); return; }
  const defs = gameplayDefs(world);
  let off = ""; // ADR-596: a pylon switch changes the topology (an off pylon does not relay)
  for (const e of list) if ((world.getField(e, Power, "on") ?? 1) === 0 && pieceSpec(world, e, defs)?.role === "pylon") off += `,${e}`;
  const sig = `${list.length}:${list.join(",")}|${off}`;
  let st = STATE.get(world); let force = false;
  if (!st || st.sig !== sig || world.tick - st.builtTick >= POWER.topologyEveryTicks) { force = !st || st.sig !== sig; st = buildTopology(world, defs, list, sig); STATE.set(world, st); }
  const env = environment(world); const ctx: UseCtx = { crafting: craftingNow(world) };
  for (const net of st.nets) solveNet(world, defs, net, env, ctx, force); // force: emitters re-synced after a load / topology change
}
/** Force a topology rebuild next solve (tests; tribe changes). */
export function invalidatePowerGrid(world: World): void { STATE.delete(world); }
/** Network members of a piece (UI / tests): same network list, or [] when not on the grid. */
export function powerNetworkOf(world: World, e: Entity): Entity[] {
  const st = STATE.get(world); if (!st) return [];
  return st.nets.find((n) => n.some((x) => x.e === e))?.map((x) => x.e) ?? [];
}

/** ADR-590: why a power toggle is refused (undefined = ok). */
export function checkPowerToggle(world: World, actor: Entity, piece: Entity): string | undefined {
  if (!world.isAlive(piece)) return "not_found";
  if (!world.has(piece, Power) || world.has(piece, Dead)) return "not_powered_piece";
  // ADR-596: every electricity piece switches; the powered building tier (walls / floors) is always on while powered
  const key = gameplayDefs(world).pieces.get(world.getField(piece, BuildPiece, "type") ?? 0)?.key;
  if (!key || !(key in POWER.pieces)) return "not_powered_piece";
  const tf = world.store(Transform); const a = tf.slot(entityIndex(actor)), b = tf.slot(entityIndex(piece)); if (a < 0 || b < 0) return "not_found";
  const x = tf.data.x[b]!, y = tf.data.y[b]!;
  if (Math.hypot(tf.data.x[a]! - x, tf.data.y[a]! - y) > 4) return "too_far";
  if (!hasPrivilege(world, actor, x, y)) return "no_privilege";
  return undefined;
}
/** Why a SetThermostatCmd is refused (undefined = ok). */
export function checkSetThermostat(world: World, actor: Entity, piece: Entity): string | undefined {
  const err = checkPowerToggle(world, actor, piece);
  if (err) return err;
  const key = gameplayDefs(world).pieces.get(world.getField(piece, BuildPiece, "type") ?? 0)?.key;
  if (!key || !POWER.pieces[key]?.thermostat) return "not_thermostat_piece";
  return undefined;
}
export function installPowerCommands(world: World, handlers: CommandHandlers): void {
  handlers.on(PowerToggleCmd, {
    validate: (v, c) => checkPowerToggle(world, c.actor, v.target as Entity),
    handle: (v) => { world.setField(v.target as Entity, Power, "on", v.on ? 1 : 0); invalidateThermostats(world); },
  });
  handlers.on(SetThermostatCmd, {
    validate: (v, c) => checkSetThermostat(world, c.actor, v.target as Entity),
    handle: (v) => {
      const target = v.target as Entity;
      const key = gameplayDefs(world).pieces.get(world.getField(target, BuildPiece, "type") ?? 0)?.key;
      const spec = key ? POWER.pieces[key]?.thermostat : undefined;
      if (!spec || !world.isRegistered(Thermostat)) return;
      const clamped = clampThermostatF(spec, v.targetF);
      if (world.has(target, Thermostat)) world.setField(target, Thermostat, "targetF", clamped);
      else world.add(target, Thermostat, { targetF: clamped });
      invalidateThermostats(world);
    },
  });
}
void Container;
