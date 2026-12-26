/**
 * ADR-110 farming: hoe -> tilled soil, seeds / saplings planted with Use (IntentAction.Use on the item's slot), growth
 * stages with watering + fertilizer, maturity -> a resource node (crop_* nodes are oneShot and may drop seeds back).
 * Seeds come only from gathering wild plants and harvesting crops (resources.json yields); there are no seed recipes.
 * ADR-247: a seed/sapling drops only from its OWN species (`wild` nodes, its `becomes` node, crop_<key>); see seedSourceIssues.
 * Authority-only and RNG-free; Crop is networked + persistent so fields survive restarts and replicate to clients.
 */
import { DEFAULT_TICK_HZ, SeasonId, timeOfDay, Transform, Weather, entityIndex, seasonAt, type Entity, type World } from "@engine/core";
import { installSpatialIndex , sampleMicroBiome, MicroBiomeId } from "@engine/world";
import raw from "../data/farming.json";
import { BuildPiece, Crop, Dead, Equipment, GrownPlant, IntentAction, PlayerIntent, ResourceNode, Silt, WorkerTarget } from "./components.js";
import { weatherAt } from "./weather_field.js"; // ADR-868: rain at the crop
import { gameplayDefs, isAuthority } from "./config.js";
import type { GameDefs } from "./defs.js";
import { takeSip } from "./food.js";
import { countItem, readSlots, slotItem, takeFromSlot } from "./inventory.js";
import { emit, FarmFailed, PlantDied, XpActivity } from "./events.js";
import { indexEntity, spawnResourceNode } from "./spawn.js";
import { hasPrivilege } from "./building/place.js";
import { populationTile } from "./population.js";
import { nearWater, tileIsWater } from "./systems/vitals.js";
import { siltAt } from "./flood.js"; // ADR-787: flood silt (flood.ts imports no farming module — no cycle)
import { HYDRO, hydroTableAt, hydroTables, takeTrayFertilizer } from "./power/hydro.js";
import { altitudeTempOffsetWith, droughtDryMul, surfaceTemperature } from "./systems/environment.js";
import { isRaining } from "./realism.js";
import { coldFrames, inColdFrame, sprayedAt } from "./placeables/farm.js"; // ADR-597/598
import { isUnderground } from "./terrain_depth.js";
import { lightAt } from "./systems/lights.js";
import { swapChunkNode, TerrainRes } from "./world.js"; // ADR-469: a wild sapling's matured node inherits its chunk tracking

export type PlantType = "crop" | "bush" | "tree";
export interface Plantable { seed: string; key: string; type: PlantType; growSeconds: number; stages: number; becomes: string; tiles: number[];
  /** ADR-247: world-spawned resource nodes of the same species (where the seed is first found). */
  wild: string[] }
export interface FarmingData { unwateredMul: number; wateredMul: number; wateredSeconds: number; fertilizerMul: number; fertilizerSeconds: number; /** ADR-352: dung fertilizer lasts this long (same 1.5x mul — longer, not stronger). */ dungFertilizerSeconds: number; /** ADR-460: compost (raw rot) lasts this long. */ compostFertilizerSeconds: number; waterRadius: number; fertilizeRadius: number; plantReach: number; minSpacing: number; tickSeconds: number; plantables: Plantable[]; /** ADR-715: soil depletion tuning. */ soil: { useCost: number; sameKindPenalty: number; rotationBonus: number; fertilizerRestore: number; regenPerDay: number; minMul: number }; /** ADR-787: water reach + riparian fertility + flood silt. */ irrigation: { reach: number; riparianSoilFloor: number; riparianRegenMul: number; siltRestore: number; siltWaterDays: number }; /** ADR-793: seed-line vigor tuning. */ seedLine: { gainHealthy: number; gainTired: number; healthySoil: number; droughtLoss: number; minVigor: number; maxVigor: number; seedBonusAt: number; seedBonus: number } }
export const FARMING: FarmingData = raw as unknown as FarmingData;
export const FARM_TOOL = { hoe: "hoe", wateringCan: "watering_can", fertilizer: "fertilizer", dungFertilizer: "dung_fertilizer" } as const;
/** Crop.kind -> plantable (kind 0 = tilled soil). */
export const plantableOf = (kind: number): Plantable | undefined => (kind > 0 ? FARMING.plantables[kind - 1] : undefined);
/** ADR-469: the sapling plantable kind (1-based) a wild tree of this resource key regrows through, or 0 when
 *  the species has no sapling (generic `tree`, `resin_tree` — those keep instant regrow in respawnSystem). */
export function wildSaplingKind(becomes: string): number {
  return FARMING.plantables.findIndex((p) => p.type === "tree" && p.becomes === becomes) + 1;
}
export const plantableBySeed = (seed: string): number => FARMING.plantables.findIndex((p) => p.seed === seed) + 1;
/** ADR-247: resource node keys allowed to yield `p.seed`: its wild nodes, its `becomes` node and crop_<key>. */
export function seedSourceNodes(p: Plantable): Set<string> { return new Set([...p.wild, p.becomes, `crop_${p.key}`]); }
/**
 * ADR-247 seed-source rules, checked against loaded defs (empty = OK):
 *  - a node may only yield seeds of its own species (no cross-species / generic seed drops);
 *  - every plantable has a wild node that worldgen actually places (some band lists it with nodeChance > 0),
 *    and that wild node yields its seed with chance > 0; every crop_<key> harvest yields its own seed back;
 *  - no recipe outputs a plantable seed.
 */
export function seedSourceIssues(defs: GameDefs, farming: FarmingData = FARMING): string[] {
  const out: string[] = []; const bySeed = new Map(farming.plantables.map((p) => [p.seed, p]));
  const resByKey = new Map([...defs.resources.values()].map((r) => [r.key, r]));
  const itemKey = (id: number): string => defs.items.get(id)?.key ?? `#${id}`;
  for (const r of defs.resources.values()) for (const y of r.yields) {
    const p = bySeed.get(itemKey(y.item)); if (p && !seedSourceNodes(p).has(r.key)) out.push(`${r.key} yields ${p.seed} (not a ${p.key} plant)`);
  }
  const placed = new Set<number>(); for (const b of defs.worldgen.bands) if (b.nodeChance > 0) for (const n of b.nodes) placed.add(n);
  const yieldsSeed = (key: string, seed: string): boolean => resByKey.get(key)?.yields.some((y) => itemKey(y.item) === seed && y.chance > 0 && y.max > 0) ?? false;
  for (const p of farming.plantables) {
    if (!p.wild?.length) { out.push(`${p.key}: no wild source listed`); continue; }
    const spawned = p.wild.filter((k) => { const r = resByKey.get(k); return r !== undefined && placed.has(r.id) && yieldsSeed(k, p.seed); });
    if (!spawned.length) out.push(`${p.key}: no world-spawned wild node yields ${p.seed}`);
    const crop = `crop_${p.key}`; if (resByKey.has(crop) && !yieldsSeed(crop, p.seed)) out.push(`${crop} harvest does not return ${p.seed}`);
    if (p.type !== "crop" && !yieldsSeed(p.becomes, p.seed)) out.push(`${p.becomes} (grown ${p.type}) does not yield ${p.seed}`);
  }
  for (const rc of defs.recipes.values()) { const k = itemKey(rc.output.item); if (bySeed.has(k)) out.push(`recipe ${rc.key} outputs ${k}`); }
  return out;
}

/** Render key for a crop entity: farm_soil, or crop_<key>_<stage> / sapling_<key>_<stage> / bush_<key>_<stage>. */
export function cropSpriteKey(kind: number, stage: number): string {
  const p = plantableOf(kind); if (!p) return "farm_soil";
  return p.type === "crop" ? `crop_${p.key}_${stage}` : `sapling_${p.key}_${stage}`;
}

export const enum FarmFail { None = 0, NoPrivilege = 1, BadTile = 2, Occupied = 3, NeedsSoil = 4, NothingToTend = 5, /** crop seed with no soil and no hoe to till it */ NeedsHoe = 6, /** ADR-286 status */ NeedsWater = 7, /** ADR-286 status */ TooDark = 8 }

/** Planting spot: one tile in front of the player, snapped to the tile centre. */
export function plantSpot(world: World, e: Entity): { x: number; y: number } {
  const t = world.get(e, Transform)!; const f = t.facing ?? 0;
  return { x: Math.floor(t.x + Math.cos(f)) + 0.5, y: Math.floor(t.y + Math.sin(f)) + 0.5 };
}
function near(world: World, x: number, y: number, r: number): Entity[] {
  return installSpatialIndex(world).queryRadius(x, y, r).filter((o) => { const t = world.get(o, Transform); return !!t && Math.hypot(t.x - x, t.y - y) <= r; }).sort((a, b) => a - b);
}
const tileOk = (world: World, x: number, y: number, tiles: readonly number[]): boolean => { const t = populationTile(world, Math.floor(x), Math.floor(y)); return t === 0 || tiles.includes(t); };

/** ADR-112: a planter piece (features.planter) within half a tile: its soil accepts crops on any terrain / deck. */
export function inPlanter(world: World, x: number, y: number): boolean {
  if (!world.isRegistered(BuildPiece)) return false; const defs = gameplayDefs(world);
  return near(world, x, y, 0.75).some((o) => { const t = world.getField(o, BuildPiece, "type"); return t !== undefined && !!defs.pieces.get(t)?.features.planter; });
}
export function spawnCrop(world: World, x: number, y: number, kind = 0): Entity {
  const e = world.create(); world.add(e, Transform, { x, y }).add(e, Crop, { kind, stage: 0, growth: 0, waterUntilTick: kind > 0 ? dryClock(world) : 0, fertilized: 0 }); indexEntity(world, e); return e;
}
/** Till the spot (hoe). */
export function till(world: World, e: Entity, x: number, y: number, dryRun = false): FarmFail {
  if (hasForeignZone(world, e, x, y)) return FarmFail.NoPrivilege;
  if (!tileOk(world, x, y, [3, 4])) return FarmFail.BadTile;
  if (near(world, x, y, FARMING.minSpacing).some((o) => world.has(o, Crop) || world.has(o, ResourceNode))) return FarmFail.Occupied;
  if (!dryRun) {
    const soil = spawnCrop(world, x, y, 0);
    // ADR-787: soil tilled on flood silt starts watered for the silt's remaining window (its
    // health is already full when fresh — the silt's gift here is the water, not the health).
    const silt = isUnderground(world, x, y) ? undefined : siltAt(world, x, y);
    if (silt) world.set(soil, Crop, { waterUntilTick: silt.until });
  }
  return FarmFail.None;
}
const hasForeignZone = (world: World, e: Entity, x: number, y: number): boolean => !hasPrivilege(world, e, x, y);
/** Plant `seed` (item key) at x,y. Crops need tilled soil there; trees / bushes need a free spot. */
export function plant(world: World, e: Entity, seed: string, x: number, y: number, dryRun = false): FarmFail {
  const kind = plantableBySeed(seed); const p = plantableOf(kind); if (!p) return FarmFail.BadTile;
  if (hasForeignZone(world, e, x, y)) return FarmFail.NoPrivilege;
  const around = near(world, x, y, FARMING.minSpacing);
  if (!(p.type === "crop" && inPlanter(world, x, y)) && !tileOk(world, x, y, p.tiles)) return FarmFail.BadTile;
  if (p.type === "crop") {
    const soil = around.find((o) => world.get(o, Crop)?.kind === 0); if (soil === undefined) return hasHoe(world, e) ? FarmFail.NeedsSoil : FarmFail.NeedsHoe;
    if (around.some((o) => world.has(o, ResourceNode))) return FarmFail.Occupied; // ADR-715: a ripe node still stands on this soil
    if (!dryRun) {
      // ADR-715: planting draws on the soil — same crop again is costly, rotating restores.
      const sc = world.get(soil, Crop)!;
      let health = sc.soilHealth;
      if (sc.lastKind === kind && sc.lastKind !== 0) health -= FARMING.soil.sameKindPenalty;
      else if (sc.lastKind !== 0) health = Math.min(100, health + FARMING.soil.rotationBonus) - FARMING.soil.useCost;
      else health -= FARMING.soil.useCost;
      // ADR-793: the seed line carries over only when the same kind follows itself; a new
      // kind starts a fresh line at vigor 0 (the line lives in the soil, not the seed stack).
      world.set(soil, Crop, { kind, stage: 0, growth: 0, fertilized: 0, fertilizerUntilTick: 0, waterUntilTick: Math.max(sc.waterUntilTick, dryClock(world)), soilHealth: Math.max(0, Math.min(100, health)), lastKind: kind, vigor: sc.lastKind === kind ? sc.vigor : 0 });
    }
    return FarmFail.None;
  }
  if (around.some((o) => world.has(o, Crop) || world.has(o, ResourceNode))) return FarmFail.Occupied;
  if (!dryRun) spawnCrop(world, x, y, kind); return FarmFail.None;
}
export function water(world: World, x: number, y: number): number {
  const until = world.tick + Math.round(FARMING.wateredSeconds * DEFAULT_TICK_HZ); let n = 0;
  for (const o of near(world, x, y, FARMING.waterRadius)) if ((world.get(o, Crop)?.kind ?? 0) > 0) { world.set(o, Crop, { waterUntilTick: until }); n++; }
  return n;
}
/** ADR-286: waterUntilTick for a freshly planted (dry) plant: the drought clock starts now (0 = unset: re-started on the next crop tick). */
const dryClock = (world: World): number => world.tick;
/** ADR-286: plants in front of `e` (plantSpot, waterRadius) that are not watered right now. */
export function thirstyPlantsInFront(world: World, e: Entity): Entity[] {
  if (!world.has(e, Transform)) return []; const at = plantSpot(world, e);
  return crops(world, at.x, at.y, FARMING.waterRadius).filter((o) => world.get(o, Crop)!.waterUntilTick <= world.tick);
}
/**
 * ADR-286: pour one sip from a held liquid container (waterskin, flask, canteen... any item with sips > 0 still holding
 * water) onto the thirsty plants in front. Authority only; consumes the sip. Returns plants watered (0 = nothing done).
 * Underground plants never get rain, so this (or a watering can / water flowing beside them) is how they are watered.
 */
export function waterFromContainer(world: World, e: Entity, slot: number): number {
  const thirsty = thirstyPlantsInFront(world, e); if (!thirsty.length) return 0;
  if (!takeSip(world, e, slot)) return 0;
  const until = world.tick + Math.round(FARMING.wateredSeconds * DEFAULT_TICK_HZ);
  for (const o of thirsty) world.set(o, Crop, { waterUntilTick: until });
  emit(world, XpActivity, { entity: e, source: "water", units: 1 }); return thirsty.length;
}
const hasHoe = (world: World, e: Entity): boolean => { const id = [...gameplayDefs(world).items.values()].find((d) => d.key === FARM_TOOL.hoe)?.id; return !!id && countItem(world, e, id) > 0; };
const crops = (world: World, x: number, y: number, r: number): Entity[] => near(world, x, y, r).filter((o) => (world.get(o, Crop)?.kind ?? 0) > 0);
const fertilizerTicks = (seconds: number = FARMING.fertilizerSeconds): number => Math.round(seconds * DEFAULT_TICK_HZ);
/** ADR-352: fertilize one crop with a dose lasting `seconds` (bone fertilizer: fertilizerSeconds; dung fertilizer: dungFertilizerSeconds). */
export function fertilize(world: World, x: number, y: number, seconds: number = FARMING.fertilizerSeconds): boolean {
  const c = near(world, x, y, FARMING.fertilizeRadius).find((o) => { const k = world.get(o, Crop); return !!k && k.kind > 0 && (!k.fertilized || k.fertilizerUntilTick <= world.tick); });
  if (c === undefined) return false; world.set(c, Crop, { fertilized: 1, fertilizerUntilTick: world.tick + fertilizerTicks(seconds), soilHealth: Math.min(100, world.get(c, Crop)!.soilHealth + FARMING.soil.fertilizerRestore) }); return true; // ADR-715: fertilizer also restores soil
}

/** IntentAction.Use on a hoe / seed / sapling / watering can / fertilizer (authority; the client is corrected by replication). */
export function farmUseSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const defs = gameplayDefs(world); const intent = world.store(PlayerIntent);
  for (const e of world.query([PlayerIntent, Transform], [Dead])) {
    const s = intent.slot(entityIndex(e)); if (intent.data.action[s] !== IntentAction.Use) continue;
    const slot = intent.data.slot[s]!; const { item, count } = slotItem(world, e, slot); if (!count) continue;
    const key = defs.items.get(item)?.key; if (!key) continue;
    const at = plantSpot(world, e); const me = world.get(e, Transform)!;
    let r = FarmFail.None;
    if (key === FARM_TOOL.hoe) r = till(world, e, at.x, at.y);
    else if (key === FARM_TOOL.wateringCan) { if (!water(world, me.x, me.y)) r = FarmFail.NothingToTend; }
    else if (key === FARM_TOOL.fertilizer || key === FARM_TOOL.dungFertilizer || key === "rot") { const seconds = key === FARM_TOOL.dungFertilizer ? FARMING.dungFertilizerSeconds : key === "rot" ? FARMING.compostFertilizerSeconds : FARMING.fertilizerSeconds; if (fertilize(world, at.x, at.y, seconds) || fertilize(world, me.x, me.y, seconds)) takeFromSlot(world, e, slot); else r = FarmFail.NothingToTend; }
    else if (plantableBySeed(key) > 0) { r = plant(world, e, key, at.x, at.y); if (r === FarmFail.None) takeFromSlot(world, e, slot); }
    else continue;
    if (r !== FarmFail.None) emit(world, FarmFailed, { entity: e, reason: r });
    else emit(world, XpActivity, { entity: e, source: key === FARM_TOOL.hoe ? "till" : key === FARM_TOOL.wateringCan ? "water" : key === FARM_TOOL.fertilizer || key === FARM_TOOL.dungFertilizer || key === "rot" ? "fertilize" : "plant", units: 1 });
  }
}

/** ADR-286: true while the sun is up (that day's ADR-285 sunrise..sunset on the shared world clock). */
export function isSunUp(world: World): boolean {
  const tod = timeOfDay(world); if (!tod.dayLengthTicks || !tod.sun) return true;
  return tod.hours >= tod.sun.sunrise && tod.hours < tod.sun.sunset;
}
/** ADR-286: drought death after this many ticks past the last watering (two full in-game days). */
export function droughtTicks(world: World): number {
  const len = timeOfDay(world).dayLengthTicks; return 2 * (len > 0 ? len : 3600 * DEFAULT_TICK_HZ);
}
/** ADR-787 (supersedes ADR-783's dug-only ring-2): ANY water — lake, river or a dug ditch —
 * waters crops up to FARMING.irrigation.reach (6) tiles from the water's edge, and land in
 * that band is riparian (richer soil, see growthMul / the fallow regen). Ring scan from the
 * adjacency ring outward, first water wins, so shore crops resolve in a few probes; the full
 * scan only happens for crops far from any water. Runs only where the cheap checks already
 * failed, on the crop tick's cadence — never per frame, never per tick. Frozen water does
 * not count (tileIsWater). */
export function wateredReach(world: World, x: number, y: number): boolean {
  const reach = FARMING.irrigation?.reach ?? 6;
  const cx = Math.floor(x), cy = Math.floor(y);
  for (let d = 2; d <= reach; d++) {
    for (let dy = -d; dy <= d; dy++) for (let dx = -d; dx <= d; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== d) continue;
      if (tileIsWater(world, cx + dx, cy + dy)) return true;
    }
  }
  return false;
}
/** ADR-787: game-day length in ticks (the drought clock's fallback when the clock is unset). */
const dayTicks = (world: World): number => { const len = timeOfDay(world).dayLengthTicks; return len > 0 ? len : 3600 * DEFAULT_TICK_HZ; };
export type PlantNeed = "growing" | "water" | "dark" | "dormant";
/** ADR-286: why a plant is (not) growing now: pure read, used by prompts, QA and tests. */
export function plantNeed(world: World, e: Entity): PlantNeed | undefined {
  const c = world.get(e, Crop); const t = world.get(e, Transform); if (!c || !t || !plantableOf(c.kind)) return undefined;
  if (hydroTableAt(hydroTables(world), t.x, t.y)?.live) return "growing"; // ADR-592: the table lights and waters it
  const under = isUnderground(world, t.x, t.y);
  if (!under && isCropDormant(world) && !inColdFrame(coldFrames(world), t.x, t.y)) return "dormant"; // ADR-597/598: a cold frame grows through winter
  if (!(c.waterUntilTick > world.tick || (!under && isRaining(weatherAt(world, t.x, t.y).kind)) || nearWater(world, t.x, t.y) || wateredReach(world, t.x, t.y) || sprayedAt(world, t.x, t.y))) return "water"; // ADR-868: rain at the crop
  if ((under || !isSunUp(world)) && lightAt(world, t.x, t.y, 0) === undefined) return "dark";
  return "growing";
}
/** Growth multiplier right now. ADR-286: a surface plant needs water (can, container, rain or water beside it) AND light
 * (the sun between sunrise and sunset, or an artificial light reaching it at night); otherwise 0 (paused).
 * ADR-368: `pre` carries the per-pass globals (raining, sunUp) so the crop loop does not re-derive the time
 * of day and the weather per plant; without it the live reads are used, exactly as before. */
export function growthMul(world: World, c: { waterUntilTick: number; fertilized: number; soilHealth?: number }, x?: number, y?: number, pre?: { raining: boolean; sunUp: boolean }): number {
  const byWater = x !== undefined && y !== undefined && (nearWater(world, x, y) || wateredReach(world, x, y));
  const wet = c.waterUntilTick > world.tick || (pre?.raining ?? isRaining(x !== undefined && y !== undefined ? weatherAt(world, x, y).kind : world.env(Weather).kind)) || byWater; // ADR-868: positional when a position is given
  if (!wet) return 0;
  if (!(pre?.sunUp ?? isSunUp(world)) && (x === undefined || y === undefined || lightAt(world, x, y, 0) === undefined)) return 0;
  // ADR-787: riparian soil — within reach of water, soil health counts as at least the floor
  // for growth, so tired shore soil still grows decently (inland soil gets no such mercy).
  const health = byWater && c.soilHealth !== undefined ? Math.max(c.soilHealth, FARMING.irrigation?.riparianSoilFloor ?? 40) : c.soilHealth;
  const aff = x !== undefined && y !== undefined ? biomeCropAffinityMul(world, (c as { kind?: number }).kind, x, y) : 1;
  return FARMING.wateredMul * (c.fertilized ? FARMING.fertilizerMul : 1) * soilMul(health) * aff;
}

const MEADOW_CROPS = new Set(["wheat", "carrot", "lettuce", "cabbage", "strawberry", "yarrow", "hemp", "flax", "cotton", "hay"]);
const MARSH_CROPS = new Set(["rice", "onion", "garlic", "potato", "beetroot", "berries", "raspberry"]);
const HOLLOW_CROPS = new Set(["mushroom", "carrot", "onion", "garlic", "beans", "squash", "pumpkin"]);
const WARM_CROPS = new Set(["tomato", "pepper", "corn", "peach", "orange", "aloe"]);
const HARDY_CROPS = new Set(["wheat", "potato", "beetroot", "cabbage", "hay"]);

/** ADR-874: Biome and micro-biome crop growth affinity multiplier (>= 1.0, rewarding biome-matched farming with no dead-end penalties). */
export function biomeCropAffinityMul(world: World, cropKind: number | undefined, x: number, y: number): number {
  const terrain = world.getResource(TerrainRes);
  if (!terrain) return 1;
  const tx = Math.floor(x), ty = Math.floor(y);
  const tile = terrain.tileAt(tx, ty);
  if (tile === 0 || tile === 1 || tile === 8) return 1;
  const key = cropKind !== undefined ? plantableOf(cropKind)?.key : undefined;
  const mb = sampleMicroBiome(world.seed, tx, ty, tile, terrain.heightAt(tx, ty), (px, py) => terrain.tileAt(px, py));
  if (mb) {
    if (mb.id === MicroBiomeId.WildflowerMeadow && (!key || MEADOW_CROPS.has(key))) return 1.25;
    if (mb.id === MicroBiomeId.PeatMarsh && (!key || MARSH_CROPS.has(key))) return 1.25;
    if (mb.id === MicroBiomeId.BirchHollow && (!key || HOLLOW_CROPS.has(key))) return 1.2;
    if (mb.id === MicroBiomeId.HotSprings && (!key || WARM_CROPS.has(key))) return 1.2;
    if (mb.id === MicroBiomeId.HighlandCrag && (!key || HARDY_CROPS.has(key))) return 1.15;
  }
  if (!key) return 1;
  if (tile === 2 && WARM_CROPS.has(key)) return 1.1;
  if ((tile === 4 || tile === 7) && HOLLOW_CROPS.has(key)) return 1.1;
  if (tile === 3 && MEADOW_CROPS.has(key)) return 1.1;
  return 1;
}
/** ADR-715: depleted soil grows slower, down to soil.minMul at zero health. */
export const soilMul = (soilHealth: number | undefined): number =>
  soilHealth === undefined ? 1 : FARMING.soil.minMul + (1 - FARMING.soil.minMul) * (Math.max(0, Math.min(100, soilHealth)) / 100);
/** ADR-793: yield multiplier of a seed line at the given vigor (1 + vigor/100: 0.85x at -15, 1.3x at +30). */
export const seedLineMul = (vigor: number): number => 1 + vigor / 100;
/**
 * ADR-263 (Task 36): growth multiplier for a crop underground (dug >= 3 levels below ground). Rain does not reach it and
 * there is no sun, so it grows only while BOTH a light reaches it (held torch / lantern, campfire, lamp…: checked every
 * crop tick, so the light must stay on) AND it has water (watering can, or flowing / standing water beside it);
 * otherwise 0. Season dormancy and frost do not apply underground (a constant 60°F).
 */
export function undergroundGrowthMul(world: World, c: { waterUntilTick: number; fertilized: number; soilHealth?: number }, x: number, y: number): number {
  if (lightAt(world, x, y, 0) === undefined) return 0;
  if (!(c.waterUntilTick > world.tick || nearWater(world, x, y))) return 0;
  return FARMING.wateredMul * (c.fertilized ? FARMING.fertilizerMul : 1) * soilMul(c.soilHealth);
}
export const CROP_EVERY = Math.round(FARMING.tickSeconds * DEFAULT_TICK_HZ);
/** Task 28 seasonal crop death: growth pauses in the final LATE_FALL_DAYS days of fall, and all winter.
 * Seasons are 15 in-game days (environment.json lengthDays, ADR-261); N stays 1: the last day of fall is the dormant
 * warning day (N = 3 would make the whole of fall dormant and no fall crop would ever grow). */
export const LATE_FALL_DAYS = 1;
/** Task 28: below this ambient temperature (40°F) outdoor crops/plants die. */
export const FROST_KILL_F = 40;
export const FROST_KILL_C = (FROST_KILL_F - 32) * 5 / 9;
/** True while crops are dormant: the final LATE_FALL_DAYS days of fall, and all of winter. ADR-260: growth resumes at the
 * first tick of Spring (season 3) and continues through Summer and early/mid Fall; frost-killed crops stay dead. */
export function isCropDormant(world: World): boolean {
  const s = seasonAt(world);
  if (s.index === SeasonId.Winter) return true;
  return s.index === SeasonId.Fall && s.into >= s.lengthDays - LATE_FALL_DAYS;
}
/** Task 28 frost exceptions: fruit trees die, ordinary trees and berry bushes survive, wild plants and crops die. */
const FRUIT_TREES = new Set(["apple_tree", "pear_tree", "cherry_tree", "orange_tree", "peach_tree"]);
const BERRY_BUSHES = new Set(["berry_bush", "blueberry_bush", "raspberry_bush", "blackberry_bush", "strawberry_bush"]);
const FROST_EXTRA_DIES = new Set(["cotton_bush", "fiber_bush", "wild_garden"]);
export function frostKillsNode(key: string): boolean {
  if (key === "tree" || key.endsWith("_tree")) return FRUIT_TREES.has(key);
  if (BERRY_BUSHES.has(key)) return false;
  if (key.startsWith("wild_") || key.endsWith("_patch") || key.startsWith("crop_")) return true;
  return FROST_EXTRA_DIES.has(key);
}
/** Every CROP_EVERY ticks: grow, advance stages, mature into the resource node. */
export function cropGrowthSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const dt = CROP_EVERY / DEFAULT_TICK_HZ;
  // ADR-368: per-pass globals, computed once instead of per plant (growthMul used to re-derive the time
  // of day and the weather for every crop, and droughtTicks re-read the clock per crop too).
  const sunUp = isSunUp(world);
  const dormant = isCropDormant(world);
  const drought = droughtTicks(world);
  const dryMul = droughtDryMul(world); // ADR-789: >1 only while a drought pattern runs
  // Task 28: below 40°F ambient, outdoor crops/plants die (fruit trees die; ordinary trees and berry bushes survive).
  // The kill pass runs even while dormant — a frost kills a field that stopped growing. A killed crop reverts to
  // empty tilled soil (kind 0) so the player can replant; a killed wild node is depleted (amount 0, regrows later).
  // ADR-368: the crop half of the frost pass is merged into the growth loop below (same query, same order,
  // same per-plant outcome — a frost-killed crop is skipped by the growth pass either way); only the
  // ResourceNode half still needs its own pass, and only while freezing.
  const seaLevelAir = surfaceTemperature(world); // ADR-263: the open-air reading (a pit at 0,0 must not stop frost)
  const frost = seaLevelAir < FROST_KILL_C;
  // ADR-830: crops freeze on their own ground's air — a field high on a mountainside frosts on a summer night, a valley
  // one holds on. Wild nodes keep the sea-level reading above. No terrain = no altitude = the old global reading.
  const terrain = world.getResource(TerrainRes); const envT = terrain ? gameplayDefs(world).environment : undefined;
  if (frost) {
    const defs = gameplayDefs(world);
    for (const e of [...world.query([ResourceNode])].sort((a, b) => a - b)) {
      const n = world.get(e, ResourceNode)!; const key = defs.resources.get(n.kind)?.key ?? "";
      if (frostKillsNode(key)) world.set(e, ResourceNode, { amount: 0 });
    }
  }
  const tables = hydroTables(world); // ADR-592: powered hydroponic tables this pass (usually none)
  const frames = coldFrames(world); // ADR-597/598: cold frames this pass (usually none)
  for (const e of [...world.query([Crop, Transform])].sort((a, b) => a - b)) {
    const c = world.get(e, Crop)!;
    // ADR-715: fallow soil slowly recovers health (growth field is the fractional accumulator).
    if (c.kind === 0) {
      const tf0 = world.get(e, Transform)!;
      let health = c.soilHealth;
      // ADR-787: silt on fallow soil keeps it watered and feeds it once (+siltRestore health).
      const silt0 = isUnderground(world, tf0.x, tf0.y) ? undefined : siltAt(world, tf0.x, tf0.y);
      if (silt0) {
        if (c.waterUntilTick < silt0.until) world.set(e, Crop, { waterUntilTick: silt0.until });
        if (!silt0.fed) { world.setField(silt0.e, Silt, "fed", 1); health = Math.min(100, health + (FARMING.irrigation?.siltRestore ?? 30)); }
      }
      if (health < 100) {
        // ADR-787: fallow soil within water's reach recovers riparianRegenMul times faster.
        const regenMul = nearWater(world, tf0.x, tf0.y) || wateredReach(world, tf0.x, tf0.y) ? (FARMING.irrigation?.riparianRegenMul ?? 3) : 1;
        const acc = c.growth + (dt / 3600) * FARMING.soil.regenPerDay * regenMul;
        if (acc >= 1) { world.set(e, Crop, { growth: acc - 1, soilHealth: Math.min(100, health + 1) }); }
        else if (health !== c.soilHealth) { world.set(e, Crop, { growth: acc, soilHealth: health }); }
        else world.setField(e, Crop, "growth", acc);
      } else if (health !== c.soilHealth) world.set(e, Crop, { soilHealth: health });
      continue;
    }
    const p = plantableOf(c.kind); if (!p) continue;
    const tf = world.get(e, Transform)!; const under = isUnderground(world, tf.x, tf.y); // ADR-263: no seasons underground
    const hydro = tables.length ? hydroTableAt(tables, tf.x, tf.y) : undefined;
    if (hydro?.live) { hydroGrow(world, e, c, p, tf.x, tf.y, hydro.e, dt); continue; }
    const framed = frames.length > 0 && inColdFrame(frames, tf.x, tf.y); // ADR-597/598: a cold frame ignores frost and winter dormancy
    const dorm = dormant && !framed;
    const cropFrost = terrain ? seaLevelAir + altitudeTempOffsetWith(terrain, envT!, tf.x, tf.y) < FROST_KILL_C : frost;
    if (cropFrost && p.type === "crop" && !under && !framed) { world.set(e, Crop, { kind: 0, stage: 0, growth: 0 }); continue; } // ADR-263: 60°F underground
    // Migrate legacy permanent fertilizer once; expired doses can be reapplied.
    let fertilizerUntilTick = c.fertilizerUntilTick;
    if (c.fertilized && !fertilizerUntilTick) fertilizerUntilTick = world.tick + fertilizerTicks();
    const fertilized = c.fertilized && fertilizerUntilTick > world.tick ? 1 : 0;
    if (fertilized !== c.fertilized || fertilizerUntilTick !== c.fertilizerUntilTick) world.set(e, Crop, { fertilized, fertilizerUntilTick });
    // ADR-286 water / drought clock: rain (open sky only) or water beside the plant keeps it watered; a legacy 0 starts now.
    let wut = c.waterUntilTick;
    let soilHealth = c.soilHealth;
    // ADR-787: flood silt waters the crop (up to siltWaterDays ahead, never past the wash-out)
    // and feeds its soil once (+siltRestore health, marked on the silt record itself).
    const silt = under ? undefined : siltAt(world, tf.x, tf.y); // silt is a surface gift; it never reaches a dug-under farm
    if (silt) {
      // ADR-789: silt moisture is stored soil moisture — under a drought it spans dryMul x less time.
      wut = Math.max(wut, Math.min(silt.until, world.tick + Math.round(((FARMING.irrigation?.siltWaterDays ?? 2) * dayTicks(world)) / dryMul)));
      if (!silt.fed) { world.setField(silt.e, Silt, "fed", 1); soilHealth = Math.min(100, soilHealth + (FARMING.irrigation?.siltRestore ?? 30)); }
    }
    const rainingHere = !under && isRaining(weatherAt(world, tf.x, tf.y).kind); // ADR-868: rain at this crop, per crop
    const refreshed = rainingHere || nearWater(world, tf.x, tf.y) || wateredReach(world, tf.x, tf.y) || sprayedAt(world, tf.x, tf.y);
    if (refreshed) wut = Math.max(wut, world.tick + Math.round(FARMING.wateredSeconds * DEFAULT_TICK_HZ));
    else if (wut === 0) wut = dryClock(world);
    // ADR-789: under a drought pattern, stored moisture evaporates at dryMul x the normal rate —
    // each pass burns (dryMul - 1) extra passes' worth of the remaining watered span. Actively
    // watered crops (rain, shore reach, sprinklers) are exempt: their source is live water.
    if (dryMul > 1 && !refreshed && !dorm && !under && wut > world.tick) wut = Math.max(world.tick, wut - Math.round(CROP_EVERY * (dryMul - 1)));
    if (dorm && !under && wut < world.tick) wut = world.tick; // ADR-286: no drought clock while dormant (winter)
    if (wut !== c.waterUntilTick) world.set(e, Crop, { waterUntilTick: wut });
    if (soilHealth !== c.soilHealth) world.set(e, Crop, { soilHealth });
    if (world.tick > wut + drought) { // ADR-286: died of prolonged drought (crop -> bare tilled soil; sapling / bush gone)
      // ADR-793: a drought death scars the seed line — the next planting of this kind yields less.
      if (p.type === "crop") world.set(e, Crop, { kind: 0, stage: 0, growth: 0, waterUntilTick: 0, fertilized: 0, vigor: Math.max(FARMING.seedLine.minVigor, c.vigor - FARMING.seedLine.droughtLoss) }); else world.destroy(e);
      emit(world, PlantDied, { x: tf.x, y: tf.y, kind: c.kind }); continue;
    }
    if (dorm && !under) continue;
    const cw = { waterUntilTick: wut, fertilized, soilHealth };
    const mul = under ? undergroundGrowthMul(world, cw, tf.x, tf.y) : growthMul(world, cw, tf.x, tf.y, { raining: rainingHere, sunUp }); if (!(mul > 0)) continue;
    const growth = Math.min(1, c.growth + (dt / p.growSeconds) * mul);
    if (growth >= 1) { const targetId = world.getField(e, WorkerTarget, "id");
      // ADR-715: tilled-soil crops keep their soil — it reverts to kind 0 carrying its health
      // and last kind (the ripe node stands on it until gathered; see plant()). Trees/bushes
      // were planted on open ground and keep the old destroy-at-maturity behaviour.
      if (p.type === "crop") {
        // ADR-793: a completed life strengthens the line (more when the soil stayed healthy);
        // the yield itself is scaled below by the vigor this crop inherited at planting.
        const gain = soilHealth >= FARMING.seedLine.healthySoil ? FARMING.seedLine.gainHealthy : FARMING.seedLine.gainTired;
        world.set(e, Crop, { kind: 0, stage: 0, growth: 0, fertilized: 0, fertilizerUntilTick: 0, vigor: Math.min(FARMING.seedLine.maxVigor, c.vigor + gain) });
        if (world.has(e, WorkerTarget)) world.remove(e, WorkerTarget);
      } else world.destroy(e);
      const node = spawnResourceNode(world, p.becomes, tf.x, tf.y);
      // ADR-793: crop nodes carry capacity 1, so the vigor payout cannot ride the node
      // amount — the inherited vigor rides GrownPlant to the harvest, where gathering.ts
      // scales the produce roll (and adds bonus seed at high vigor).
      // ADR-469: a wild sapling's matured node inherits its chunk tracking (swapChunkNode is a no-op for a
      // planted sapling, which is in no chunk list) — the chunk lifecycle stays the same as for a regrown node.
      swapChunkNode(world, e, node);
      world.add(node, GrownPlant, { kind: c.kind, waterUntilTick: wut, fertilizerUntilTick: fertilized ? fertilizerUntilTick : 0, vigor: p.type === "crop" ? c.vigor : 0 });
      if (targetId) world.add(node, WorkerTarget, { id: targetId }); // a selected plot stays selected through maturity
      continue; }
    const stage = Math.min(p.stages - 1, Math.floor(growth * p.stages));
    // ADR-368: field writes instead of a whole-component set (same values, same change mark, no object alloc).
    world.setField(e, Crop, "growth", growth);
    if (stage !== c.stage) world.setField(e, Crop, "stage", stage);
  }
}

/**
 * ADR-592: one crop tick on a live (powered, warm) hydroponic table: always watered, no season / frost / drought /
 * daylight rule, auto fertilizer from the tray, growth x growMul, ripe node amount x yieldMul.
 */
function hydroGrow(world: World, e: Entity, c: { kind: number; growth: number; stage: number; fertilized: number; fertilizerUntilTick: number }, p: Plantable, x: number, y: number, table: Entity, dt: number): void {
  const wut = world.tick + Math.round(FARMING.wateredSeconds * DEFAULT_TICK_HZ);
  let fertilized = c.fertilized && c.fertilizerUntilTick > world.tick ? 1 : 0; let fut = fertilized ? c.fertilizerUntilTick : 0;
  if (!fertilized && takeTrayFertilizer(world, table)) { fertilized = 1; fut = world.tick + fertilizerTicks(); }
  world.set(e, Crop, { waterUntilTick: wut, fertilized, fertilizerUntilTick: fut });
  const mul = FARMING.wateredMul * (fertilized ? FARMING.fertilizerMul : 1) * HYDRO.growMul;
  const growth = Math.min(1, c.growth + (dt / p.growSeconds) * mul);
  if (growth >= 1) {
    const targetId = world.getField(e, WorkerTarget, "id");
    world.destroy(e); const node = spawnResourceNode(world, p.becomes, x, y);
    const amt = world.getField(node, ResourceNode, "amount"); if (amt !== undefined) world.setField(node, ResourceNode, "amount", Math.round(amt * HYDRO.yieldMul));
    world.add(node, GrownPlant, { kind: c.kind, waterUntilTick: wut, fertilizerUntilTick: fertilized ? fut : 0 });
    if (targetId) world.add(node, WorkerTarget, { id: targetId });
    return;
  }
  world.setField(e, Crop, "growth", growth);
  const stage = Math.min(p.stages - 1, Math.floor(growth * p.stages)); if (stage !== c.stage) world.setField(e, Crop, "stage", stage);
}
/** Short toast text per failure (ADR-110 follow-up). */
export const FARM_FAIL_TEXT: Readonly<Record<number, string>> = {
  [FarmFail.NoPrivilege]: "Inside someone else's claim", [FarmFail.BadTile]: "Can't farm on this ground", [FarmFail.Occupied]: "Too close to another plant",
  [FarmFail.NeedsSoil]: "Needs tilled soil — use a hoe first", [FarmFail.NothingToTend]: "No crops here to tend", [FarmFail.NeedsHoe]: "You need a hoe to till soil first",
  [FarmFail.NeedsWater]: "Plant needs water", [FarmFail.TooDark]: "Too dark to grow — needs sunlight or a light",
};
export type FarmAction = "Till" | "Plant" | "Water" | "Fertilize" | "Harvest" | "Tame" | "Feed" | "Eat" | "Drink" | "Fish"; // Eat / Drink: ADR-128 quick-use consume; Tame / Feed: ADR-113 husbandryPrompt; Fish: ADR-493 fishing
export interface FarmPrompt { action: FarmAction; /** Use slot (Harvest goes through Interact / gather instead) */ slot?: number; target?: Entity; /** predicted failure (dry run) */ fail: FarmFail; label: string }
/** Context prompt for the player's held farming item / a ripe farmed node in front (pure read; client-predicted). */
export function farmPrompt(world: World, e: Entity): FarmPrompt | undefined {
  if (!world.has(e, Transform)) return undefined;
  const defs = gameplayDefs(world); const at = plantSpot(world, e); const me = world.get(e, Transform)!;
  const slot = world.get(e, Equipment)?.mainHandSlot ?? 255;
  const { item, count } = slot !== 255 ? slotItem(world, e, slot) : { item: 0, count: 0 };
  const key = count ? defs.items.get(item)?.key : undefined;
  const mk = (action: FarmAction, fail: FarmFail, extra: Partial<FarmPrompt> = {}): FarmPrompt => ({ action, slot, fail, label: fail ? `${action}: ${FARM_FAIL_TEXT[fail]}` : action, ...extra });
  if (key === FARM_TOOL.hoe) return mk("Till", till(world, e, at.x, at.y, true));
  if (key === FARM_TOOL.wateringCan) return mk("Water", crops(world, me.x, me.y, FARMING.waterRadius).length ? FarmFail.None : FarmFail.NothingToTend);
  if (key === FARM_TOOL.fertilizer || key === FARM_TOOL.dungFertilizer) return mk("Fertilize", crops(world, at.x, at.y, FARMING.fertilizeRadius).length || crops(world, me.x, me.y, FARMING.fertilizeRadius).length ? FarmFail.None : FarmFail.NothingToTend);
  if (key && plantableBySeed(key) > 0) return mk("Plant", plant(world, e, key, at.x, at.y, true));
  const ripe = new Set(FARMING.plantables.map((p) => p.becomes));
  const node = near(world, at.x, at.y, 1).find((o) => { const n = world.get(o, ResourceNode); return !!n && ripe.has(defs.resources.get(n.kind)?.key ?? ""); });
  if (node !== undefined) { const { slot: _s, ...p } = mk("Harvest", FarmFail.None, { target: node }); return p; }
  // ADR-493: a fishing rod in hand with water in front offers Fish — before the Drink branch below
  // (a rod-holder by the water wants to fish, not drink). The cast point is the tile in front.
  if (key === "fishing_rod" && tileIsWater(world, at.x, at.y)) return mk("Fish", FarmFail.None);
  // ADR-128: quick-use eats/drinks the held consumable; empty hands next to water drink from the tile (slot NO_SLOT)
  const food = key ? defs.items.get(item) : undefined;
  // ADR-286: a liquid container holding water pours on a thirsty plant in front (instead of drinking)
  if (food?.food && food.sips > 0 && readSlots(world, e).durability(slot) > 0 && thirstyPlantsInFront(world, e).length) return { ...mk("Water", FarmFail.None), label: `Water plant (${food.name})` };
  const wet = nearWater(world, me.x, me.y);
  // ADR-176: an empty liquid container next to water refills (same Use path); say so instead of a dead "Drink"
  if (food?.food && food.sips > 0 && readSlots(world, e).durability(slot) <= 0 && wet) return { ...mk("Drink", FarmFail.None), label: `Refill ${food.name}` };
  if (food?.food) return mk(food.sips > 0 || (food.food.thirst > 0 && food.food.hunger <= 0) ? "Drink" : "Eat", FarmFail.None);
  // ADR-176: drinking from the tile no longer needs empty hands (holding an axe/tool by water used to hide the prompt)
  if (wet) return { action: "Drink", slot: 255, fail: FarmFail.None, label: "Drink water" };
  // ADR-286: say why the plant in front is not growing (needs water / too dark); pure read
  const plantInFront = crops(world, at.x, at.y, FARMING.waterRadius)[0];
  const need = plantInFront !== undefined ? plantNeed(world, plantInFront) : undefined;
  if (need === "water" || need === "dark") { const f = need === "water" ? FarmFail.NeedsWater : FarmFail.TooDark; return { action: "Water", fail: f, label: FARM_FAIL_TEXT[f]!, target: plantInFront! }; }
  return undefined;
}

/** ADR-287: one inspected planted plant, never wild flora or bare soil. Authority-owned replicated timers.
 * Hydration is remaining watered time, NOT the drought-death grace period. Growth never extrapolates while paused. */
export const CROP_INSPECT_RANGE = FARMING.fertilizeRadius; // same short 1.5-tile reach as applying fertilizer
export interface CropInspection { target: Entity; name: string; growth: number; hydration: number; fertilizer: number }
export function cropInspection(world: World, player: Entity): CropInspection | undefined {
  if (!world.has(player, Transform)) return undefined;
  const at = plantSpot(world, player); const me = world.get(player, Transform)!;
  const target = near(world, at.x, at.y, 1).sort((a, b) => {
    const ta = world.get(a, Transform)!; const tb = world.get(b, Transform)!;
    return Math.hypot(ta.x - at.x, ta.y - at.y) - Math.hypot(tb.x - at.x, tb.y - at.y) || a - b;
  }).find((e) => {
    const t = world.get(e, Transform)!;
    if (Math.hypot(t.x - me.x, t.y - me.y) > CROP_INSPECT_RANGE) return false;
    const c = world.get(e, Crop); const grown = world.get(e, GrownPlant);
    return !!plantableOf(c?.kind ?? grown?.kind ?? 0) && (!grown || (world.get(e, ResourceNode)?.amount ?? 0) > 0);
  });
  if (target === undefined) return undefined;
  const c = world.get(target, Crop); const grown = world.get(target, GrownPlant);
  const state = c ?? grown!; const p = plantableOf(state.kind)!;
  const clamp = (n: number): number => Math.max(0, Math.min(1, n));
  return { target, name: p.key.replace(/_/g, " "), growth: c ? clamp(c.growth) : 1,
    hydration: clamp((state.waterUntilTick - world.tick) / (FARMING.wateredSeconds * DEFAULT_TICK_HZ)),
    fertilizer: c && !c.fertilized ? 0 : clamp((state.fertilizerUntilTick - world.tick) / fertilizerTicks()) };
}
