/**
 * ADR-493: fishing from shore and boat — the cast–wait–bite loop. One Fish command (from the
 * farm-prompt Use button / QuickUse, with a fishing rod in hand and water in front) casts the
 * line; the cast then holds while the fisher stands still facing the same water tile: a cast
 * costs stamina, the wait rolls 4–8 s (shorter at dawn/dusk), then the bite rolls (dawn/dusk +
 * rain + deep water raise the chance) and a bite lands fish in the inventory — ADR-806: of a
 * species rolled from the water class's table (river / deep / lake, season-weighted; the
 * generic raw fish is every table's fallback). A miss
 * re-casts on its own. Moving away, turning away, or switching the held item reels the line in.
 *
 * Why tap-to-cast, not hold-to-fish: PlayerIntent.action is wiped every tick by
 * clearIntentsSystem, and the held Gather bit is re-derived into a Gather intent per tick in
 * the server's applyInput (which knows only nodes and loot bags, not water) — so a one-shot
 * command cannot sustain a cast through the intent. The cast is therefore a state (the Fishing
 * component), started by the Fish intent and sustained by the rod + the same water tile in
 * front. The prompt (QuickUse / Use button) is the discoverability on all three inputs.
 *
 * Performance: no new scan — the system only iterates entities with a PlayerIntent (the same
 * query gatherSystem runs), skips non-fishers at once, reads the one tile in front, and rolls on
 * the deterministic per-entity "fishing" rng stream, so the server and the predicting client
 * agree on every bite without a new replicated field. Only the authority adds the fish (the
 * gather pattern). The stamina cost (2, like the fish_shoal's) is a flavour cost, not an AFK
 * bound (stamina regens at 15/s) — an AFK fisher still only lands 1–2 raw fish per 4–8 s, slower
 * than gathering a shoal (1–2 per 1.5 s), so it is never the best way to get fish.
 *
 * Boat fishing: confirmed — applyMovementInput's Driver branch never touches PlayerIntent.action
 * and no fishing check gates on Driver, so a boat driver casts exactly like a shore fisher (the
 * cast point is the water beside the boat). The touch Use button is hidden while driving (the
 * farm prompt's `hidden` rule), so touch boat-fishing needs a follow-up; keyboard / gamepad reach
 * it through QuickUse, which fires the prompt even while driving. The bite auto-reels in v1 (no
 * timing minigame, no new UI): the catch is the visible outcome.
 *
 * ADR-858: water bodies have sizes and fish stocks. At bite resolution the connected
 * body around the cast tile is measured with a BOUNDED flood count over the terrain
 * (see measureFishBody — deterministic from terrain alone, cached per world, no rng
 * draws, so both peers compute the same body and the one-draw discipline above is
 * untouched). A body under bodySmallMaxTiles tiles is SMALL: rows flagged largeOnly
 * in the species tables (sturgeon, pike, catfish, walleye, lake_trout) are filtered
 * out of the roll BEFORE the single draw, using only that deterministic size. Each
 * body also holds a stock (capacity scaled by measured size) that only the authority
 * tracks: a landed catch depletes 1, an empty body produces nothing (no catch event,
 * no item), and the stock regrows lazily from tick deltas when the body is next
 * fished — no per-tick system, no state minted for bodies nobody fishes. The
 * predicting client never reads stock (it cannot know it), exactly as it cannot know
 * the authority's inventory space: the authority stays the source of truth for what
 * lands, and a leap the client predicted for a just-emptied body simply lands
 * nothing.
 *
 * ADR-859: the stock PERSISTS. ADR-858 kept it session-scoped (a per-world map, not
 * saved — a reload restocked the world's ponds); the user reversed that call. The
 * stock now lives in a world resource (FishStockStore, below) and rides the world
 * save as the persist blob "fishstock" (the SocialSaver pattern of ADR-796/798:
 * the saver rewrites the blob whenever the store's seq moves; apps/server game.ts
 * restores it on load). Regrowth is a pure function of (stock, updatedTick,
 * capacity) against world.tick, and world.tick persists in WorldMeta, so a reload
 * resumes both the depletion and the regrowth phase exactly. Pre-ADR-859 saves
 * have no blob: every body starts at full capacity, as if never fished. No
 * component changes, so the world schema hash does not move.
 */
import { defineResource, entityIndex, seasonAt, Transform, Weather, type Entity, type World } from "@engine/core";
import { isRiverAt } from "../river_current.js"; // ADR-785: fish-run river classification (cached, seed-pure)
import { isWaterId, WaterDepth } from "@engine/world";
import { TerrainRes } from "../world.js";
import { Anim, AnimState, Dead, Equipment, Fishing, IntentAction, Inventory, PlayerIntent, Survival } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { secondsToTicks, type FishingTuning } from "../defs.js";

/** ADR-806: the water class a cast resolves against — river first (the ADR-785 run's
 *  identity), then deep water, then everything else (lake / pond / shore shallows). */
export type FishWaterClass = "river" | "deep" | "lake";
export const fishWaterClass = (river: boolean, deep: boolean): FishWaterClass => (river ? "river" : deep ? "deep" : "lake");

/**
 * ADR-806: one weighted species roll for a bite. `roll` is a pre-drawn 0..1 from the
 * fishing rng stream (drawn on BOTH peers at every bite resolution, bit or miss, so the
 * streams never diverge — the same discipline as the count roll). Weights scale by the
 * season multiplier; a table with no positive total (or no table) yields the generic
 * fish id, so the pre-ADR-806 catch is the floor, never a progression gate.
 *
 * ADR-858: in a SMALL water body (`large` false — the deterministic body measurement,
 * never an rng input) rows flagged largeOnly contribute no weight. The filter is
 * applied to the weights before the one roll, so the draw count is unchanged.
 */
export function rollFishSpecies(tun: FishingTuning, cls: FishWaterClass, season: number, roll: number, fallbackFishId: number, large = true): number {
  const rows = tun.species[cls];
  const w = (r: (typeof rows)[number]): number => (large || !r.largeOnly ? r.weight * (r.seasons[season] ?? 1) : 0);
  let total = 0;
  for (const r of rows) total += w(r);
  if (!(total > 0)) return fallbackFishId;
  let x = roll * total;
  for (const r of rows) {
    const rw = w(r);
    if (rw <= 0) continue;
    x -= rw;
    if (x < 0) return r.item;
  }
  return rows[rows.length - 1]!.item;
}
import { emit, FishCaught, InventoryOverflow } from "../events.js";
import { weatherAt } from "../weather_field.js"; // ADR-868
import { currentPhaseKey } from "../combat/zombies.js";
import { plantSpot } from "../farming.js";
import { addItem } from "../inventory.js";
import { isRaining } from "../realism.js";
import { waterDepth } from "./movement.js";
import { spendStamina } from "./vitals.js";

function setAnimOf(world: World, e: Entity, anim: Anim): void {
  const cur = world.getField(e, AnimState, "anim");
  if (cur === undefined) world.add(e, AnimState, { anim, startTick: world.tick });
  else if (cur !== anim) world.set(e, AnimState, { anim, startTick: world.tick });
  else world.setField(e, AnimState, "startTick", world.tick); // restart the one-shot on repeated casts
}

/** ADR-858: a measured water body. `size` is the connected-water tile count (exactly
 *  `cap` when the flood count hit the measurement cap — the body is at least that big);
 *  `key` is the canonical body key (the lexicographically smallest visited tile), which
 *  is entry-point-independent for any body measured exhaustively — in particular every
 *  SMALL body, the only kind whose stock can actually run dry in practice. */
export interface FishBody { readonly key: string; readonly size: number; readonly large: boolean; readonly capacity: number }

/** Per-world measurement cache, keyed by cast tile (the river_current memo pattern). */
const bodyCache = new WeakMap<World, Map<string, FishBody | undefined>>();
const BODY_CACHE_MAX = 256;

/**
 * ADR-858: measure the connected water body around tile (x, y) with a bounded flood
 * count over the terrain resource. Pure function of terrain (deterministic, no rng),
 * so the authority and the predicting client agree on the size class; cached per
 * world by cast tile. Returns undefined when there is no terrain or the tile is not
 * water (callers then fish by the pre-858 rules).
 */
export function measureFishBody(world: World, x: number, y: number, tun: FishingTuning): FishBody | undefined {
  const tx = Math.floor(x), ty = Math.floor(y);
  let cache = bodyCache.get(world);
  if (!cache) bodyCache.set(world, (cache = new Map()));
  const atKey = `${tx},${ty}`;
  const hit = cache.get(atKey);
  if (hit !== undefined || cache.has(atKey)) return hit;
  const body = floodMeasure(world, tx, ty, tun);
  if (cache.size >= BODY_CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(atKey, body);
  return body;
}

function floodMeasure(world: World, tx: number, ty: number, tun: FishingTuning): FishBody | undefined {
  const terrain = world.getResource(TerrainRes);
  if (!terrain || !isWaterId(terrain.tileAt(tx, ty))) return undefined;
  const cap = tun.bodyMeasureCap;
  const seen = new Set<string>([`${tx},${ty}`]);
  const queue: [number, number][] = [[tx, ty]];
  let size = 0, minX = tx, minY = ty;
  for (let head = 0; head < queue.length && size < cap; head++) {
    const [cx, cy] = queue[head]!;
    size++;
    if (cx < minX || (cx === minX && cy < minY)) { minX = cx; minY = cy; }
    if (size >= cap) break;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = cx + dx, ny = cy + dy, k = `${nx},${ny}`;
      if (seen.has(k) || !isWaterId(terrain.tileAt(nx, ny))) continue;
      seen.add(k); queue.push([nx, ny]);
    }
  }
  const capacity = Math.max(tun.stockMin, Math.min(tun.stockMax, Math.ceil(size / tun.stockTilesPerFish)));
  return { key: `${minX},${minY}`, size, large: size >= tun.bodySmallMaxTiles, capacity };
}

/** ADR-859: one fished body's stock record: the fish remaining and the tick the record was last
 * advanced to (the regrowth phase anchor — stock at tick t is this stock plus the whole regrow
 * steps elapsed since updatedTick, capped at capacity). `capacity` is the body's measured
 * capacity at last consult (kept for the eviction comparison; recomputed on consult, not saved). */
export interface FishStockEntry { stock: number; updatedTick: number; capacity: number }
/** ADR-859: one persisted stock record (persist blob "fishstock" v1): the body's canonical key
 * tile (x, y) plus its stock + phase anchor. Mirrored structurally by @engine/persist. */
export interface FishStockRecord { x: number; y: number; stock: number; updatedTick: number }
/** ADR-859: remembered bodies are capped — a lifetime of fishing every pond on the map must not
 * grow the save without bound. On overflow the FULLEST body (by stock/capacity) is forgotten:
 * it loses the least by being treated as never fished. */
export const FISH_STOCK_CAP = 512;

/** ADR-859: per-body fish stock, authority-side state (minted lazily, only for bodies actually
 * fished — ADR-798). A world resource so the persistence layer can see it: it rides the save as
 * the blob "fishstock" (see the header), rewritten whenever `seq` moves. */
export class FishStockStore {
  readonly bodies = new Map<string, FishStockEntry>();
  /** Bumped on every mutation; the persistence saver compares it against the saved value. */
  seq = 0;
  /** Snapshot for the persistence layer: one record per fished body. */
  get entries(): FishStockRecord[] {
    const out: FishStockRecord[] = [];
    for (const [k, s] of this.bodies) { const c = k.indexOf(","); out.push({ x: Number(k.slice(0, c)), y: Number(k.slice(c + 1)), stock: s.stock, updatedTick: s.updatedTick }); }
    return out;
  }
  /** Restore records from the persistence layer (already capped there; re-cap defensively). */
  load(records: readonly FishStockRecord[]): void {
    this.bodies.clear();
    for (const r of records.slice(-FISH_STOCK_CAP)) this.bodies.set(`${r.x},${r.y}`, { stock: r.stock, updatedTick: r.updatedTick, capacity: 0 });
  }
  /** Mark the saved state stale (a body was minted, depleted or regrown). */
  touch(): void { this.seq++; }
}
const FishStockRes = defineResource<FishStockStore>("gameplay.FishStock");
/** The world's fish stock store (created on first use). */
export function fishStock(world: World): FishStockStore {
  let s = world.getResource(FishStockRes);
  if (!s) world.setResource(FishStockRes, (s = new FishStockStore()));
  return s;
}

/** Apply lazy regrowth up to `world.tick` and return the body's current stock record. */
function stockNow(world: World, body: FishBody, tun: FishingTuning): FishStockEntry {
  const store = fishStock(world);
  let s = store.bodies.get(body.key);
  if (!s) {
    if (store.bodies.size >= FISH_STOCK_CAP) { // forget the fullest body: it loses the least
      let worstKey: string | undefined; let worst = -1;
      for (const [k, e] of store.bodies) { const f = e.capacity > 0 ? e.stock / e.capacity : 1; if (f > worst) { worst = f; worstKey = k; } }
      if (worstKey !== undefined) store.bodies.delete(worstKey);
    }
    store.bodies.set(body.key, (s = { stock: body.capacity, updatedTick: world.tick, capacity: body.capacity }));
    store.touch();
  }
  s.capacity = body.capacity;
  const per = secondsToTicks(tun.stockRegrowSeconds, 1 / 20);
  const gained = Math.floor((world.tick - s.updatedTick) / per);
  if (gained > 0) {
    s.stock = Math.min(body.capacity, s.stock + gained);
    s.updatedTick += gained * per; // keep the remainder: regrowth phase is stable
    store.touch();
  }
  return s;
}

/** ADR-858/859: take one fish out of a body (a landed catch); returns what remains. */
function takeFish(world: World, body: FishBody, tun: FishingTuning): number {
  const s = stockNow(world, body, tun);
  if (s.stock > 0) { s.stock--; fishStock(world).touch(); }
  return s.stock;
}

/** ADR-858: the current stock of the body at tile (x, y) after lazy regrowth
 *  (undefined when the tile is not measurable water). Exported for tests/tools. */
export function fishBodyStock(world: World, x: number, y: number, tun: FishingTuning): number | undefined {
  const body = measureFishBody(world, x, y, tun);
  return body ? stockNow(world, body, tun).stock : undefined;
}

/** ADR-858: take one fish out of the body at tile (x, y); returns what remains
 *  (undefined when the tile is not measurable water). Exported for tests/tools. */
export function depleteFishBody(world: World, x: number, y: number, tun: FishingTuning): number | undefined {
  const body = measureFishBody(world, x, y, tun);
  return body ? takeFish(world, body, tun) : undefined;
}

/** Roll one wait (ticks) for a cast: biteDelaySeconds, shorter at dawn/dusk. Same stream as the bite. */
function rollWait(world: World, e: Entity, tun: FishingTuning): number {
  const phase = currentPhaseKey(world);
  const mul = phase === "dawn" || phase === "dusk" ? tun.dawnDuskDelayMul : 1;
  const rng = world.rngFor("fishing", e);
  const seconds = (tun.biteDelaySeconds[0] + rng.next() * (tun.biteDelaySeconds[1] - tun.biteDelaySeconds[0])) * mul;
  return secondsToTicks(seconds, 1 / 20);
}

export function fishingSystem(world: World, dt: number): void {
  const defs = gameplayDefs(world); const authority = isAuthority(world);
  const tun = defs.fishing; const fishId = defs.itemId("fish");
  const intent = world.store(PlayerIntent);
  for (const e of world.query([PlayerIntent, Inventory, Transform], [Dead])) {
    const idx = entityIndex(e); const is = intent.slot(idx);
    const cast = intent.data.action[is] === IntentAction.Fish;
    // The rod must stay in the main hand, and the tile in front must stay water — otherwise the
    // line is reeled in at once (the fisher moved, turned, or switched items).
    const held = world.getField(e, Equipment, "mainHandItem") ?? 0;
    const rod = defs.items.get(held)?.key === "fishing_rod";
    const at = plantSpot(world, e);
    const depth = waterDepth(world, at.x, at.y);
    const deep = depth === WaterDepth.Deep;
    if (!world.has(e, Fishing)) {
      // No line in the water: a Fish intent casts one (pay the stamina, set the wait, swing the rod).
      if (!cast || !rod || depth === WaterDepth.None) continue;
      if (world.has(e, Survival) && !spendStamina(world, e, tun.staminaCost, dt)) continue;
      world.add(e, Fishing, { waitUntilTick: world.tick + rollWait(world, e, tun), castX: at.x, castY: at.y });
      if (authority || world.has(e, AnimState)) setAnimOf(world, e, Anim.Harvest);
      continue;
    }
    // A line is in the water: it holds only while the rod stays out and the fisher still faces the
    // same water tile. The Fish intent is the trigger, not the sustain — the cast outlives it.
    const cx = world.getField(e, Fishing, "castX")!, cy = world.getField(e, Fishing, "castY")!;
    if (!rod || depth === WaterDepth.None || cx !== at.x || cy !== at.y) { world.remove(e, Fishing); continue; }
    if (world.tick < world.getField(e, Fishing, "waitUntilTick")!) continue;
    // Bite roll (deterministic per-entity stream — both peers agree on bite vs miss, and on the
    // count below, which is rolled on both peers even on a miss so the streams never diverge).
    const rng = world.rngFor("fishing", e);
    const phase = currentPhaseKey(world);
    const raining = isRaining(weatherAt(world, at.x, at.y).kind); // ADR-868: rain where the line is in
    // ADR-785: the seasonal fish run — in the run season the rivers fill with fish: casts
    // into river water bite more often and land an extra fish. Pure functions of the world
    // seed + calendar, so the predicting client rolls identically.
    const river = isRiverAt(world, at.x, at.y);
    const season = seasonAt(world).index;
    const run = tun.runSeason >= 0 && season === tun.runSeason && river;
    const chance = Math.min(1, tun.biteChance + (phase === "dawn" || phase === "dusk" ? tun.dawnDuskBonus : 0) + (raining ? tun.rainBonus : 0) + (deep ? tun.deepWaterBonus : 0) + (run ? tun.runBiteBonus : 0));
    const bit = rng.next() < chance;
    const count = tun.fishMin + Math.floor(rng.next() * (tun.fishMax - tun.fishMin + 1)) + (deep ? tun.deepWaterExtraFish : 0) + (run ? tun.runExtraFish : 0);
    // ADR-858: the body at the cast tile (deterministic terrain measurement, no rng
    // draws — both peers agree). SMALL bodies filter the large-only species out of
    // the roll below; the authority also reads the body's stock.
    const body = measureFishBody(world, at.x, at.y, tun);
    // ADR-806: the species roll — drawn here, on both peers, bit or miss (stream discipline
    // as above); only the authority spends it. In the run season the river table's fall
    // weights make the run land run_salmon.
    const species = rollFishSpecies(tun, fishWaterClass(river, deep), season, rng.next(), fishId, body?.large ?? true);
    // ADR-858: an emptied body produces nothing. Stock is authority state, so only the
    // authority consults it; the predicting client rolls on (see the header).
    const stocked = !authority || !body || stockNow(world, body, tun).stock > 0;
    // ADR-808: the catch presentation event — emitted on both peers (the rolls above are
    // per-peer deterministic, so the predicted client leaps the same fish at the same
    // moment); no state is written and no rng is drawn here, so the stream discipline
    // above is untouched. Only the authority adds the item (below).
    if (bit && stocked) emit(world, FishCaught, { entity: e, item: species, count, x: at.x, y: at.y });
    if (bit && authority && stocked) {
      // addItem returns the amount added (not the leftover); the lost fish are count - added.
      // No ItemGathered emit: that event names a ResourceNode (the progression handler reads its kind
      // for the XP source), and fishing has no node — fishing awards no XP in v1 (a "fish" source is a
      // follow-up). The inventory change is replicated, so the catch is visible.
      const added = addItem(world, e, species, count);
      if (added < count) emit(world, InventoryOverflow, { entity: e, item: species, lost: count - added });
      if (added > 0 && body) takeFish(world, body, tun); // ADR-858: a landed catch depletes the body by 1
      if (world.has(e, AnimState)) setAnimOf(world, e, Anim.Harvest);
    }
    // Re-cast (the line stays in while the fisher stands still) — pay again; an exhausted fisher
    // reels in instead of casting on empty stamina.
    if (world.has(e, Survival) && !spendStamina(world, e, tun.staminaCost, dt)) { world.remove(e, Fishing); continue; }
    world.setField(e, Fishing, "waitUntilTick", world.tick + rollWait(world, e, tun));
  }
}
