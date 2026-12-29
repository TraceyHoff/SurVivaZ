/**
 * Gathering: IntentAction.Gather on a ResourceNode. Validates cooldown, target, range, tool, stamina;
 * then (authority only) rolls yields with world.rngFor("gather", node NetId), fills the inventory and depletes the node.
 * Order (simulation phase): gather.respawn -> gather.actions.
 *
 * Client prediction: the client runs the same validation and predicts stamina cost + cooldown and
 * emits GatherSwing for feedback, but does NOT roll yields or touch the node (RNG outcomes and shared
 * world state arrive by replication).
 */
import { entityIndex, NetId, Transform, Weather, type Entity, type World } from "@engine/core";
import { Anim, AnimState, BuildPiece, Dead, Equipment, Gatherer, GrownPlant, IntentAction, Inventory, NO_SLOT, NodeRegrow, PieceLink, PlayerIntent, ResourceNode, Road, Survival, Crop, WorkerTarget } from "../components.js";
import { spawnResourceNode } from "../spawn.js";
import { drainNewlyWet, waterSurfaceAt } from "../terrain.js"; // ADR-757
import { untkey } from "../terrain_depth.js";
import { chunkKeyOf, installSpatialIndex, type ChunkKey } from "@engine/world";
import { ChunkNodes, swapChunkNode } from "../world.js";
import { weatherAt } from "../weather_field.js"; // ADR-868
import { populationTile, PopulationTiles } from "../population.js";
import { TerrainRes } from "../world.js";
import { gameplayDefs, isAuthority, rangeSlack } from "../config.js";
import { secondsToTicks, ToolKind, type GameDefs, type ToolDef } from "../defs.js";
import { emit, GatherFail, GatherFailed, GatherSwing, InventoryOverflow, ItemGathered, NodeDepleted, NodeRespawned } from "../events.js";
import { makeNoise } from "./noise.js";
import { addItem, isBrokenSlot, isDullSlot, slotItem, wearDurability } from "../inventory.js";
import { spendStamina } from "./vitals.js";
import { scaleCount, skillMul } from "../skills/tree.js";
import { apiaryWithin } from "../skills/husbandry.js";
import { isRaining } from "../realism.js";
import { spawnCrop, wildSaplingKind, isCropDormant, FARMING, plantableOf, seedLineMul } from "../farming.js"; // ADR-469: wild regrow through sapling stages; ADR-491: wild food sleeps while crops are dormant
import farmingRaw from "../../data/farming.json";
import type { CatchUpSettler } from "./environment.js"; // ADR-894: the sliced catch-up settler contract (type only — no runtime cycle)
/** ADR-454: bees pollinate — planted crops near an Apiary yield +`bonus` on the first yield only (data/farming.json). */
const POLLINATION: { radius: number; bonus: number } = (farmingRaw as unknown as { pollination?: { radius: number; bonus: number } }).pollination ?? { radius: 5, bonus: 1 };
/** ADR-234: nodes a player can grow without tilling (berry bushes, saplings): their food yields are farm produce. */
const ORCHARD_NODES: ReadonlySet<string> = new Set((farmingRaw as unknown as { plantables: { type: string; becomes: string }[] }).plantables.filter((p) => p.type !== "crop").map((p) => p.becomes));
/** ADR-234: which skill mod scales a yield: "cropYield" for crop_* nodes and the food (fruit / berries) of orchard nodes, else "gather". */
export function yieldSkillMod(defs: GameDefs, nodeKey: string | undefined, item: number): "cropYield" | "gather" {
  if (!nodeKey) return "gather"; if (nodeKey.startsWith("crop_")) return "cropYield";
  return ORCHARD_NODES.has(nodeKey) && defs.items.get(item)?.food ? "cropYield" : "gather";
}

const BARE_HANDS: ToolDef = { kind: ToolKind.None, tier: 0 };

export function heldTool(world: World, e: Entity, defs: GameDefs): ToolDef {
  const slot = world.getField(e, Equipment, "mainHandSlot");
  if (slot === undefined || slot === NO_SLOT || !world.has(e, Inventory)) return BARE_HANDS;
  // ADR-474: a broken tool is unusable — the hand falls back to bare hands (the existing bare-hands path).
  if (isBrokenSlot(world, e, slot, defs)) return BARE_HANDS;
  return defs.items.get(slotItem(world, e, slot).item)?.tool ?? BARE_HANDS;
}

/** Fists can work this tool node (resources.json bareHands, ADR-107): low tier and a listed tool kind. */
export function bareHandsCan(defs: GameDefs, def: { requiredTool: ToolKind; minTier: number }): boolean {
  return def.requiredTool === ToolKind.None || (def.minTier <= defs.bareHands.maxMinTier && defs.bareHands.tools.has(def.requiredTool));
}

/**
 * ADR-128: the swing animation for working `def` with `tool`: matching axe -> Chop, matching pickaxe -> Mine,
 * toolless nodes (bushes, crops, plants) or shovel/knife work -> Harvest (hand pick/pull), fists on a tool node -> Punch.
 */
export function gatherAnimFor(def: { requiredTool: ToolKind }, tool: ToolDef): Anim {
  if (def.requiredTool === ToolKind.None) return Anim.Harvest;
  if (tool.kind !== def.requiredTool) return Anim.Punch;
  if (def.requiredTool === ToolKind.Axe) return Anim.Chop;
  if (def.requiredTool === ToolKind.Pickaxe) return Anim.Mine;
  return Anim.Harvest;
}

function setAnimOf(world: World, e: Entity, anim: Anim): void {
  const cur = world.getField(e, AnimState, "anim");
  if (cur === undefined) world.add(e, AnimState, { anim, startTick: world.tick });
  else if (cur !== anim) world.set(e, AnimState, { anim, startTick: world.tick });
  else world.setField(e, AnimState, "startTick", world.tick); // restart the one-shot on repeated swings
}

/**
 * ADR-134 respawn: a depleted (non-crop) node is removed from the world and replaced by a NodeRegrow marker.
 * When its timer (resources.json respawnSeconds x depletion.respawnMul) runs out a fresh node spawns at a new valid
 * spot near the old one (same terrain tile = same biome; clear of structures, roads, players and other nodes), so the
 * node count per region stays stable. No valid spot -> retry later (depletion.retrySeconds), up to maxTries, then
 * fall back to the original spot. Legacy saves with amount-0 nodes are converted on sight.
 */
/** ADR-834: worlds whose pre-existing ResourceNodes have been swept once for legacy amount-0 entries. */
const LEGACY_NODES_SWEPT = new WeakSet<World>();

export function respawnSystem(world: World, dt = 1 / 20): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const defs = gameplayDefs(world); const rn = world.store(ResourceNode);
  // ADR-368 / ADR-834: full dense scan only once per world (catches pre-ADR-134 saves on first tick);
  // subsequent ticks inspect only changed ResourceNodes (O(changed) instead of O(5,000+) every tick).
  LEGACY_NODES.length = 0;
  const amt = rn.data.amount;
  if (!LEGACY_NODES_SWEPT.has(world)) {
    LEGACY_NODES_SWEPT.add(world);
    for (let s = rn.size - 1; s >= 0; s--) if (amt[s] === 0) LEGACY_NODES.push(rn.dense[s]!);
  } else {
    for (const idx of rn.changedIndices()) {
      const s = rn.slot(idx);
      if (s >= 0 && amt[s] === 0) LEGACY_NODES.push(rn.dense[s]!);
    }
  }
  for (const node of LEGACY_NODES) {
    const s = rn.slot(entityIndex(node));
    if (s < 0) continue;
    const def = defs.resources.get(rn.data.kind[s]!); if (!def || def.oneShot) continue;
    depleteNode(world, node, def.id, Math.max(world.tick, rn.data.respawnAtTick[s]!), 0);
  }
  DUE_REGROW.length = 0;
  const rg = world.store(NodeRegrow);
  if (rg.size > 0) {
    const tf = world.store(Transform);
    const due = rg.data.respawnAtTick;
    const tick = world.tick;
    for (let s = rg.size - 1; s >= 0; s--) {
      if (tick < due[s]!) continue;
      const g = rg.dense[s]!;
      if (tf.has(entityIndex(g))) DUE_REGROW.push(g);
    }
    for (const g of DUE_REGROW) processRegrowMarker(world, g, dt);
  }
}

/**
 * ADR-799: process ONE NodeRegrow marker whose deadline has come, exactly as the resident
 * respawnSystem does (this is its per-marker body, factored out so the chunk-load catch-up
 * below runs the identical code path — same spot search, same ADR-757 water rules, same
 * ADR-469 sapling staging, same retry bookkeeping). A marker that is not due, or whose kind
 * is gone, is handled the same way the resident pass handles it.
 */
export function processRegrowMarker(world: World, g: Entity, dt = 1 / 20): void {
  const defs = gameplayDefs(world); const cfg = defs.depletion;
  const r = world.get(g, NodeRegrow)!; if (world.tick < r.respawnAtTick) return;
  const def = defs.resources.get(r.kind); if (!def) { world.destroy(g); return; }
  const t = world.get(g, Transform)!;
  // ADR-757: never regrow into water. If the marker's tile is under water now (a flood lake
  // that stayed, a basin that refilled), the search re-anchors on the nearest dry shore tile;
  // if the whole neighbourhood is a new lake, the node is gone for good. A chosen spot that
  // sits under flow water (which lives on land tiles the spot search cannot see) is rejected
  // the same way, so a node never comes back inside a lake it was harvested out of.
  let anchor = { x: t.x, y: t.y };
  if (nodeSubmerged(world, t.x, t.y)) {
    const shore = nearestDryTile(world, t.x, t.y, 32);
    if (!shore) { world.destroy(g); return; }
    anchor = shore;
  }
  let spot = findRegrowSpot(world, anchor.x, anchor.y, world.rngFor("regrow", world.getField(g, NetId, "id") ?? g));
  if (spot && nodeSubmerged(world, spot.x, spot.y)) spot = undefined;
  if (!spot) {
    if (r.tries + 1 < cfg.maxTries) { world.set(g, NodeRegrow, { ...r, tries: r.tries + 1, respawnAtTick: world.tick + secondsToTicks(cfg.retrySeconds, dt) }); return; }
    spot = { x: Math.floor(anchor.x) + 0.5, y: Math.floor(anchor.y) + 0.5 };
    if (!nodeDryLand(world, spot.x, spot.y)) { world.destroy(g); return; } // not real dry land: the node is lost
  }
  // ADR-469: a wild tree regrows through its sapling stages (cropGrowthSystem grows it), not as an instant
  // full-size tree. Species with no sapling (generic `tree`, `resin_tree`) keep instant regrow.
  const saplingKind = wildSaplingKind(def.key);
  const n = saplingKind ? spawnCrop(world, spot.x, spot.y, saplingKind) : spawnResourceNode(world, def.id, spot.x, spot.y);
  swapChunkNode(world, g, n); world.destroy(g);
  emit(world, NodeRespawned, { node: n, kind: def.id });
}

/**
 * ADR-799: regrowth catch-up on chunk load, on the ADR-798 catch-up path. NodeRegrow markers
 * are deadline-based and persistent, so a restored marker IS revived by the resident
 * respawnSystem — but only on the first sim tick AFTER the load (chunk loads land in postSim,
 * after that tick's respawn pass), so a returning player would see the bare spot for a tick
 * and then the regrown node pop in. Processing the chunk's due markers on the load path
 * (ADR-894: sliced by the catch-up pump, beginning in the load hook) makes the chunk
 * arrive already regrown. Only markers in the loading chunk whose deadline
 * elapsed are touched, through the resident pass's own processRegrowMarker; a chunk with no
 * due marker creates and destroys nothing (no entity churn on load — the ADR-798 lesson).
 * Player crops and planted saplings are Crop entities, never markers: untouched by design.
 */
/**
 * ADR-894: the regrowth catch-up as a sliced settler. The begin materializes the chunk's
 * marker list (undefined when the chunk has none — no job, no churn); the step walks it
 * under the pump budget, at least one marker per step. The due check runs at step time,
 * so a marker whose deadline passes while the job waits behind the burn settler is still
 * processed in this residency — the resident pass would have taken it on the next tick
 * anyway. A chunk with no due marker creates and destroys nothing, exactly as before.
 */
export function beginRegrowthCatchUp(world: World, key: ChunkKey): CatchUpSettler | undefined {
  if (!isAuthority(world) || world.isReplaying) return undefined;
  const markers: Entity[] = [];
  for (const g of world.query([NodeRegrow, Transform])) {
    const t = world.get(g, Transform)!;
    if (chunkKeyOf(t.x, t.y) !== key) continue;
    markers.push(g);
  }
  if (markers.length === 0) return undefined;
  let i = 0;
  return {
    step(budgetMs: number): boolean {
      const t0 = performance.now();
      const rg = world.store(NodeRegrow);
      while (i < markers.length) {
        const g = markers[i++]!;
        if (world.isAlive(g) && world.has(g, NodeRegrow) && world.has(g, Transform)) {
          const t = world.get(g, Transform)!;
          const slot = rg.slot(entityIndex(g));
          if (chunkKeyOf(t.x, t.y) === key && slot >= 0 && world.tick >= rg.data.respawnAtTick[slot]!) processRegrowMarker(world, g);
        }
        // ADR-894: at least one marker per step, however small the budget (progress guarantee).
        if (performance.now() - t0 > budgetMs) break;
      }
      return i >= markers.length;
    },
  };
}

/** ADR-799 synchronous form (tests, tools): begin + step to completion in this call. */
export function applyRegrowthCatchUp(world: World, key: ChunkKey): void {
  const settler = beginRegrowthCatchUp(world, key);
  if (settler) while (!settler.step(Infinity)) { /* unbounded: one step completes it */ }
}

/** ADR-757: is the tile under (x, y) water-covered right now (natural or flow water)? */
export function nodeSubmerged(world: World, x: number, y: number): boolean {
  const t = world.getResource(TerrainRes); if (!t) return false;
  return waterSurfaceAt(t, Math.floor(x), Math.floor(y)) !== undefined;
}

/** ADR-757: a tile a node may stand on: real, loaded land with no water over it. Void /
 * ungenerated tiles (id 0, or outside the loaded terrain) do not count as dry land — a shore
 * search must never anchor a respawn out in unmapped space. */
export function nodeDryLand(world: World, x: number, y: number): boolean {
  const t = world.getResource(TerrainRes); if (!t) return false;
  const tx = Math.floor(x), ty = Math.floor(y);
  if (t.loaded && !t.loaded(tx, ty)) return false;
  if (t.tileAt(tx, ty) === 0) return false;
  return waterSurfaceAt(t, tx, ty) === undefined;
}

/** ADR-757: the centre of the nearest dry tile to (x, y) within `maxR` tiles (Chebyshev rings,
 * fixed scan order, so the choice is deterministic), or undefined when it is all water. */
export function nearestDryTile(world: World, x: number, y: number, maxR: number): { x: number; y: number } | undefined {
  const cx = Math.floor(x), cy = Math.floor(y);
  for (let r = 1; r <= maxR; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      if (nodeDryLand(world, cx + dx + 0.5, cy + dy + 0.5)) return { x: cx + dx + 0.5, y: cy + dy + 0.5 };
    }
  }
  return undefined;
}

/**
 * ADR-757: flood water destroys what it covers. terrainFlow and the weather flood note every
 * tile that turns water-covered (noteNewlyWet); on the flow cadence this system removes every
 * resource node standing on one — trees, sticks, bushes, fruit trees, rocks — through the
 * ordinary depletion path, so it respawns later on the normal timer (and the respawn rule
 * above keeps it out of any lake that stays). One-shot nodes (sunken caches) are treasure,
 * not flora: the water leaves them be.
 */
export function floodNodeSystem(world: World, dt = 1 / 20): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const wet = drainNewlyWet(world); if (!wet || wet.size === 0) return;
  const defs = gameplayDefs(world); const dep = defs.depletion; const rn = world.store(ResourceNode);
  const idx = installSpatialIndex(world);
  const hit: Entity[] = [];
  for (const k of wet) {
    const [tx, ty] = untkey(k);
    for (const e of idx.queryRadius(tx + 0.5, ty + 0.5, 0.75)) {
      if (!world.has(e, ResourceNode) || !world.has(e, Transform)) continue;
      const t = world.get(e, Transform)!;
      if (Math.floor(t.x) === tx && Math.floor(t.y) === ty && !hit.includes(e)) hit.push(e);
    }
  }
  for (const node of hit) {
    if (!world.isAlive(node) || !world.has(node, ResourceNode)) continue;
    const s = rn.slot(entityIndex(node)); const def = defs.resources.get(rn.data.kind[s]!);
    if (!def || def.oneShot) continue;
    depleteNode(world, node, def.id, world.tick + secondsToTicks(def.respawnSeconds * dep.respawnMul, dt), 0);
  }
}

/** ADR-368: respawnSystem scratch (see there). */
const LEGACY_NODES: Entity[] = [];
const DUE_REGROW: Entity[] = [];

/** Remove a depleted node, leaving a NodeRegrow (trees: a stump for depletion.stumpSeconds). Returns the marker. */
export function depleteNode(world: World, node: Entity, kind: number, respawnAtTick: number, stumpTicks: number): Entity {
  const t = world.get(node, Transform) ?? { x: 0, y: 0 };
  const g = world.create();
  world.add(g, Transform, { x: t.x, y: t.y }).add(g, NodeRegrow, { kind, respawnAtTick, stumpUntilTick: stumpTicks > 0 ? world.tick + stumpTicks : 0, tries: 0 });
  swapChunkNode(world, node, g); world.destroy(node);
  return g;
}

const SWIM_OR_VOID = (tile: number): boolean => tile === 0 || tile === 1 || tile === 8; // void / water / shallow water (generator tile ids; ADR-249 generates 8)

/** A valid regrow spot within depletion.min..maxRadius of (x, y), or undefined. Deterministic for a given rng. */
export function findRegrowSpot(world: World, x: number, y: number, rng: { next(): number }): { x: number; y: number } | undefined {
  const cfg = gameplayDefs(world).depletion;
  const hasTiles = !!(world.getResource(TerrainRes) || world.getResource(PopulationTiles));
  const tileOf = (px: number, py: number): number => populationTile(world, Math.floor(px), Math.floor(py));
  const biome = hasTiles ? tileOf(x, y) : -1;
  const blockers: { x: number; y: number; r: number }[] = [];
  const add = (q: Iterable<Entity>, r: number): void => { for (const e of q) { const p = world.get(e, Transform); if (p && Math.abs(p.x - x) < cfg.maxRadius + r && Math.abs(p.y - y) < cfg.maxRadius + r) blockers.push({ x: p.x, y: p.y, r }); } };
  add(world.query([BuildPiece, Transform]), cfg.clearStructures); add(world.query([PieceLink, Transform]), cfg.clearStructures);
  add(world.query([Road, Transform]), cfg.clearRoads); add(world.query([Survival, Transform], [Dead]), cfg.clearPlayers);
  add(world.query([ResourceNode, Transform]), cfg.clearNodes); add(world.query([NodeRegrow, Transform]), cfg.clearNodes);
  for (let i = 0; i < cfg.attempts; i++) {
    const a = rng.next() * Math.PI * 2; const d = cfg.minRadius + rng.next() * (cfg.maxRadius - cfg.minRadius);
    const px = Math.floor(x + Math.cos(a) * d) + 0.5, py = Math.floor(y + Math.sin(a) * d) + 0.5;
    if (hasTiles) { const tile = tileOf(px, py); if (tile !== biome || SWIM_OR_VOID(tile)) continue; }
    if (blockers.some((b) => (b.x - px) ** 2 + (b.y - py) ** 2 < b.r * b.r)) continue;
    return { x: px, y: py };
  }
  return undefined;
}

export function gatherSystem(world: World, dt: number): void {
  const defs = gameplayDefs(world); const authority = isAuthority(world);
  const intent = world.store(PlayerIntent); const tf = world.store(Transform); const rn = world.store(ResourceNode);
  for (const e of world.query([PlayerIntent, Gatherer, Inventory, Transform], [Dead])) {
    const idx = entityIndex(e); const is = intent.slot(idx);
    if (intent.data.action[is] !== IntentAction.Gather) continue;
    const node = intent.data.target[is]!;
    const fail = (reason: GatherFail): void => emit(world, GatherFailed, { entity: e, node, reason });

    if (world.tick < world.getField(e, Gatherer, "cooldownUntilTick")!) { fail(GatherFail.Cooldown); continue; }
    if (!world.has(node, ResourceNode) || !world.has(node, Transform)) { fail(GatherFail.InvalidTarget); continue; }
    const nIdx = entityIndex(node); const ns = rn.slot(nIdx);
    const def = defs.resources.get(rn.data.kind[ns]!); if (!def) { fail(GatherFail.InvalidTarget); continue; }
    if (rn.data.amount[ns] === 0) { fail(GatherFail.Depleted); continue; }
    const a = tf.slot(idx), b = tf.slot(nIdx);
    const dist = Math.hypot(tf.data.x[a]! - tf.data.x[b]!, tf.data.y[a]! - tf.data.y[b]!);
    if (dist > world.getField(e, Gatherer, "reach")! + rangeSlack(world, e)) { fail(GatherFail.OutOfRange); continue; }
    const tool = heldTool(world, e, defs);
    const bare = def.requiredTool !== ToolKind.None && (tool.kind !== def.requiredTool || tool.tier < def.minTier);
    if (bare && !bareHandsCan(defs, def)) { fail(GatherFail.WrongTool); continue; }
    // ADR-474: a dull tool (below 25 % durability) counts one tier lower for the gather bonus only — it never
    // locks the player out (WrongTool above still uses the real tier) and never drops the yield below the base.
    const handSlot = world.getField(e, Equipment, "mainHandSlot");
    const effTier = tool.kind !== ToolKind.None && handSlot !== undefined && handSlot !== NO_SLOT && isDullSlot(world, e, handSlot, defs) ? Math.max(0, tool.tier - 1) : tool.tier;
    if (world.has(e, Survival) && !spendStamina(world, e, def.staminaCost, dt)) { fail(GatherFail.Exhausted); continue; }

    // ADR-477: a practiced gatherer swings faster — the cooldown is divided by the speed multiplier
    // (1.0 without speed nodes, 1.2 with all four practice nodes), so skill makes the swing quicker
    // without changing the yield, the stamina cost or the node itself.
    world.setField(e, Gatherer, "cooldownUntilTick", world.tick + secondsToTicks(def.cooldownSeconds * (bare ? defs.bareHands.cooldownMul : 1) / skillMul(world, e, "speed"), dt));
    emit(world, GatherSwing, { entity: e, node });
    if (authority || world.has(e, AnimState)) setAnimOf(world, e, gatherAnimFor(def, tool)); // replicated (AnimState scope "all")
    if (!authority || world.isReplaying) continue;
    makeNoise(world, e, defs.noise.gather);
    // Per-node deterministic stream keyed by the node's NetId (same on every peer), not the shared world.rng.
    const rng = world.rngFor("gather", world.getField(node, NetId, "id") ?? node);

    const bonus = def.requiredTool !== ToolKind.None && !bare ? Math.max(0, effTier - def.minTier) * def.bonusPerTier : 0;
    // ADR-454: bees pollinate — a planted crop (matured into a crop_* node with GrownPlant, i.e. grown by a
    // player, not a wild node) harvested within POLLINATION.radius of an Apiary yields +bonus on the first
    // yield only. No stacking across apiaries: one Apiary in range is enough. Checked once, at harvest.
    const pollinated = def.key.startsWith("crop_") && world.has(node, GrownPlant)
      && apiaryWithin(world, tf.data.x[b]!, tf.data.y[b]!, POLLINATION.radius);
    // ADR-793: seed lines — a tilled crop that inherited vigor from its plot's line scales
    // its produce roll by the vigor (0.85x..1.3x, folded into the skill multiplier so a
    // vigor-0 harvest consumes no extra RNG), and at high vigor its seed yield pays a bonus
    // seed on a successful roll. Wild-grown plants carry vigor 0 and are untouched.
    const lineVigor = world.has(node, GrownPlant) ? (world.getField(node, GrownPlant, "vigor") ?? 0) : 0;
    const lineSeedItem = lineVigor >= FARMING.seedLine.seedBonusAt && world.has(node, GrownPlant)
      ? defs.itemId(plantableOf(world.getField(node, GrownPlant, "kind") ?? 0)?.seed ?? "") : -1;
    // ADR-457: wood gathered in the rain is wet wood (burns 10 s, not 20 s) — gathered INSTEAD of wood,
    // never as a second roll; dry stored wood is untouched. Rain = Rain + Storm kinds. The skill roll
    // and counts above stay on "wood" (wet wood is still wood gathering); only the item handed over changes.
    // Yields store numeric item ids (resolved at loadDefs), so the comparison is by id, not key.
    const raining = isRaining(weatherAt(world, tf.data.x[b]!, tf.data.y[b]!).kind); // ADR-868: rain at the node being gathered
    const woodId = defs.itemId("wood"), wetWoodId = defs.itemId("wet_wood");
    // ADR-491: wild food follows the seasons — seasonal yields (wild fruit, mushrooms, herbs) give
    // nothing while crops are dormant (last day of Fall + Winter, same rule as isCropDormant). The
    // plain `berries` yield is NOT seasonal: it is the dye -> Claim Flag chain, so berry bushes
    // still give berries in winter and bot bootstrap never starves. Wild food-crop nodes carry no
    // seasonal flag at all (seed source). One season read per gather action, next to the rain read.
    const dormant = isCropDormant(world);
    const mushroomId = defs.itemId("mushroom");
    def.yields.forEach((y, i) => {
      if (bare && i > 0) return; // fists: first yield only
      if (dormant && y.seasonal) return; // ADR-491: dormant plants yield nothing
      if (y.chance < 1 && rng.next() >= y.chance) return;
      const rolled = rng.int(y.min, y.max + 1) + (i === 0 ? bonus : 0);
      const n0 = bare ? Math.max(defs.bareHands.minYield, Math.floor(rolled * defs.bareHands.yieldMul)) : rolled;
      const gm = skillMul(world, e, yieldSkillMod(defs, defs.resources.get(world.get(node, ResourceNode)!.kind)?.key, y.item)) * (i === 0 ? seedLineMul(lineVigor) : 1); // ADR-793: vigor scales the produce roll only
      const n = gm === 1 ? n0 : scaleCount(n0, gm, rng.next()); // ADR-113 (no extra roll without perks: rng stream unchanged)
      const total = n + (pollinated && i === 0 ? POLLINATION.bonus : 0) + (lineSeedItem > 0 && y.item === lineSeedItem ? FARMING.seedLine.seedBonus : 0); // ADR-793: bonus seed at high vigor
      if (total <= 0) return;
      // ADR-491: mushrooms flush while it rains — one extra mushroom on a successful mushroom roll.
      const rainBonus = raining && y.item === mushroomId ? 1 : 0;
      const item = y.item === woodId && raining ? wetWoodId : y.item;
      const added = addItem(world, e, item, total + rainBonus);
      if (added > 0) emit(world, ItemGathered, { entity: e, node, item, count: added });
      if (added < total + rainBonus) emit(world, InventoryOverflow, { entity: e, item, lost: total + rainBonus - added });
    });
    // ADR-474: tool wear — one durability per successful gather swing, charged on the tool that did the work
    // (the main hand, when it holds the node's required tool at the required tier). Fists, a wrong tool and
    // toolless harvests wear nothing. A tool that reaches 0 here is broken but stays in the bag.
    if (!bare && tool.kind === def.requiredTool && def.requiredTool !== ToolKind.None && handSlot !== undefined && handSlot !== NO_SLOT) wearDurability(world, e, handSlot, defs);
    const left = rn.data.amount[ns]! - 1;
    rn.data.amount[ns] = left;
    rn.markChanged(nIdx);
    if (left === 0) {
      emit(world, NodeDepleted, { node, kind: def.id });
      if (def.oneShot) {
        // ADR-259: keep a specifically assigned farm plot's identity and soil for replanting.
        if (world.has(node, WorkerTarget) && def.key.startsWith("crop_")) { world.remove(node, ResourceNode); world.add(node, Crop); }
        else world.destroy(node);
      } // ADR-110: harvested crop
      else { // ADR-134: gone from the world; regrows elsewhere
        const dep = defs.depletion;
        depleteNode(world, node, def.id, world.tick + secondsToTicks(def.respawnSeconds * dep.respawnMul, dt), def.requiredTool === ToolKind.Axe ? secondsToTicks(dep.stumpSeconds, dt) : 0);
      }
    }
  }
}
