/**
 * ADR-498: first-visit discoveries + the Guide journal.
 *
 * A discovery is recorded the first time a player receives a chunk (the TileSync hook in
 * packages/net/src/tiles.ts fires on a first Full send; the server wires it to
 * recordChunkDiscoveries). Each chunk yields at most one discovery per kind: a ruin (the planned
 * kind for the chunk), a lake (any lake-family tile: lake / great lake / pond), a river (any river
 * tile).
 *
 * ADR-806: the two v1 follow-ups land. (1) Waterfalls: a chunk holding a region's spillway
 * falls tile (ADR-386 spillway.tiles[1], from the generator-sited layout — the hash layout
 * never carries a spillway) yields a waterfall discovery, checked once per region the chunk
 * touches, alongside the same scan. (2) Payoff: every genuinely new discovery emits
 * DiscoveryMade, which the progression install turns into "discover" XP (xp.json) and the
 * server turns into a chronicle line (CHRONICLE.DISCOVERED). Because the emit happens only
 * for entries the store did not already hold, discoveries recorded before ADR-806 (loaded
 * from a save) never retro-pay: a re-visit of a recorded chunk returns [] and emits nothing.
 *
 * Cost: the lake/river scan is 1,024 `waterFeatureAt` lookups per chunk, once per chunk per player,
 * at first-send time — never per tick, never per frame. The store is one entry per discovery,
 * capped at DISCOVERY_MAX (64, well above the Recent* cap of 8), most recent first, deduped by
 * (kind, chunk). Re-visits (a chunk re-sent after its cache entry was evicted) are deduped by the
 * store, so the journal only ever grows on a genuinely new chunk.
 *
 * The store lives on the player entity in the Discoveries component (networked + persistent, same
 * class as RecentCrafts), so the journal reads the owner's list on every peer and survives
 * save/reconnect; old saves simply lack the component = an empty journal.
 */
import { entityIndex, type Entity, type World } from "@engine/core";
import { CHUNK_SIZE, MicroBiomeId, REGION_HALF, REGION_SIZE, sampleMicroBiome, waterFeatureAt, type WaterFeatureLayout } from "@engine/world";
import { DISCOVERY_MAX, Discoveries, Progression } from "./components.js";
import { ABANDONED_KIND_KEYS, planAbandonedChunk, settlementSiteInChunk } from "./building/abandoned.js";
import { layoutForRegion, sitedLayoutForRegion } from "./river_current.js";
import { DiscoveryMade, emit } from "./events.js";
import { TerrainRes } from "./world.js";
import { isGeologicalKind, resolveGeologicalDiscovery, visitedGeologicalFeatures } from "./geological_discoveries.js";
import { Transform } from "@engine/core";
import { isAuthority } from "./config.js";

/** Discovery kinds: 1 = a lake, 2 = a river, 3 + AbandonedKindId = a ruin of that kind.
 *  ADR-806: Waterfall sits at 250 — the store's kind field is u8 and the ruin band
 *  (3..3 + ABANDONED_KIND_KEYS.length, 62 today) must never reach it (a test guards this). */
export const DiscoveryKind = { Lake: 1, River: 2, RuinBase: 3, Waterfall: 250, PeatMarsh: 251, WildflowerMeadow: 252, BirchHollow: 253, HighlandCrag: 254, HotSprings: 255 } as const;
export interface Discovery { kind: number; cx: number; cy: number }

/** The journal label for a discovery kind ("Chapel ruins", "Fisher hut ruins", "A lake", "A river"). */
export function discoveryLabel(kind: number): string {
  if (kind === DiscoveryKind.Lake) return "A lake";
  if (kind === DiscoveryKind.River) return "A river";
  if (kind === DiscoveryKind.Waterfall) return "A waterfall";
  if (kind === DiscoveryKind.PeatMarsh) return "A peat marsh";
  if (kind === DiscoveryKind.WildflowerMeadow) return "A wildflower meadow";
  if (kind === DiscoveryKind.BirchHollow) return "A birch hollow";
  if (kind === DiscoveryKind.HighlandCrag) return "A highland crag";
  if (kind === DiscoveryKind.HotSprings) return "Geothermal hot springs";
  const key = ABANDONED_KIND_KEYS[kind - DiscoveryKind.RuinBase];
  if (!key) return "Ruins";
  return `${key.split("_").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ")} ruins`;
}

/** The chunk's discoveries: a ruin (planned kind), a lake, a river — each at most one per chunk. */
export function chunkDiscoveries(world: World, cx: number, cy: number): Discovery[] {
  const out: Discovery[] = [];
  const plan = planAbandonedChunk(world.seed, cx, cy);
  if (plan) out.push({ kind: DiscoveryKind.RuinBase + plan.kind, cx, cy });
  else { const k = settlementSiteInChunk(world, cx, cy); if (k !== undefined) out.push({ kind: DiscoveryKind.RuinBase + k, cx, cy }); } // ADR-595
  // Lake/river: scan the chunk's tiles against the region layout (1,024 lookups, once per chunk per
  // player, at first-send time). A chunk can straddle a region boundary (1 in 48), so the region
  // is resolved per tile and cached while it stays the same.
  let lake = false, river = false;
  let cur: { rx: number; ry: number; layout: WaterFeatureLayout; seed: number } | undefined;
  for (let ty = cy * CHUNK_SIZE; ty < (cy + 1) * CHUNK_SIZE && !(lake && river); ty++) {
    for (let tx = cx * CHUNK_SIZE; tx < (cx + 1) * CHUNK_SIZE && !(lake && river); tx++) {
      const rx = Math.floor((tx + REGION_HALF) / REGION_SIZE), ry = Math.floor((ty + REGION_HALF) / REGION_SIZE);
      if (!cur || cur.rx !== rx || cur.ry !== ry) { const r = layoutForRegion(world, rx, ry); cur = { rx, ry, layout: r.layout, seed: r.seed }; }
      const lx = rx === 0 && ry === 0 ? tx : tx - rx * REGION_SIZE;
      const ly = rx === 0 && ry === 0 ? ty : ty - ry * REGION_SIZE;
      const f = waterFeatureAt(cur.seed, lx, ly, cur.layout);
      if (f === "lake" || f === "greatLake" || f === "pond") lake = true;
      else if (f === "river") river = true;
    }
  }
  if (lake) out.push({ kind: DiscoveryKind.Lake, cx, cy });
  if (river) out.push({ kind: DiscoveryKind.River, cx, cy });
  // ADR-806: a waterfall — the falls tile (spillway.tiles[1]) of any region this chunk
  // touches, from the generator-sited layout. A chunk spans at most 2x2 regions and its
  // corners name them all; per chunk this is a handful of memoised layout lookups at
  // first-send time, never per tick. Spillway tiles are region-local; region zero's
  // locals are world coords (the same convention layoutForRegion's scan uses above).
  const x0 = cx * CHUNK_SIZE, y0 = cy * CHUNK_SIZE, x1 = x0 + CHUNK_SIZE - 1, y1 = y0 + CHUNK_SIZE - 1;
  const regions = new Set<string>();
  for (const [tx, ty] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as const) {
    const rx = Math.floor((tx + REGION_HALF) / REGION_SIZE), ry = Math.floor((ty + REGION_HALF) / REGION_SIZE);
    const key = `${rx},${ry}`;
    if (regions.has(key)) continue;
    regions.add(key);
    const sp = sitedLayoutForRegion(world, rx, ry)?.spillway;
    if (!sp || sp.tiles.length < 2) continue;
    const falls = sp.tiles[1]!;
    const wx = falls.x + rx * REGION_SIZE, wy = falls.y + ry * REGION_SIZE;
    if (wx >= x0 && wx <= x1 && wy >= y0 && wy <= y1) out.push({ kind: DiscoveryKind.Waterfall, cx, cy });
  }
  // ADR-874: Micro-biome discovery scan (coarse 4-tile grid inside chunk, once per chunk per player).
  const terrain = world.getResource(TerrainRes);
  if (terrain) {
    const foundMb = new Set<number>();
    const bx = cx * CHUNK_SIZE, by = cy * CHUNK_SIZE;
    for (let ly = 2; ly < CHUNK_SIZE; ly += 4) for (let lx = 2; lx < CHUNK_SIZE; lx += 4) {
      const tx = bx + lx, ty = by + ly;
      const t = terrain.tileAt(tx, ty);
      if (t === 0 || t === 1 || t === 8) continue;
      const mb = sampleMicroBiome(world.seed, tx, ty, t, terrain.heightAt(tx, ty), (px, py) => terrain.tileAt(px, py));
      if (mb && !foundMb.has(mb.id)) {
        foundMb.add(mb.id);
        const dk =
          mb.id === MicroBiomeId.PeatMarsh ? DiscoveryKind.PeatMarsh :
          mb.id === MicroBiomeId.WildflowerMeadow ? DiscoveryKind.WildflowerMeadow :
          mb.id === MicroBiomeId.BirchHollow ? DiscoveryKind.BirchHollow :
          mb.id === MicroBiomeId.HighlandCrag ? DiscoveryKind.HighlandCrag :
          mb.id === MicroBiomeId.HotSprings ? DiscoveryKind.HotSprings : 0;
        if (dk) out.push({ kind: dk, cx, cy });
      }
    }
  }
  return out;
}

/**
 * Record a chunk's discoveries for a player (the TileSync first-receipt hook's target). Returns
 * the newly recorded discoveries (empty when the chunk holds nothing new — a re-visit, or a chunk
 * with no ruin, lake or river). Most recent first; the oldest fall off past DISCOVERY_MAX.
 */
export function recordChunkDiscoveries(world: World, e: Entity, cx: number, cy: number): Discovery[] {
  if (!world.isRegistered(Discoveries)) return [];
  // ADR-892: geological discoveries are recorded only when the player visits the feature
  // (recordVisitedGeologicalDiscoveries), never because its chunk was streamed in.
  const found = chunkDiscoveries(world, cx, cy).filter((d) => !isGeologicalKind(d.kind));
  if (!found.length) return [];
  if (!world.has(e, Discoveries)) world.add(e, Discoveries, {});
  const st = world.store(Discoveries); const s = st.slot(entityIndex(e)); if (s < 0) return [];
  const data = st.data as unknown as Record<string, number[]>;
  const kinds = data.kind!, cxs = data.cx!, cys = data.cy!;
  const n = data.count![s]!;
  const have = new Set<string>();
  for (let i = 0; i < n; i++) have.add(`${kinds[s * DISCOVERY_MAX + i]}:${cxs[s * DISCOVERY_MAX + i]}:${cys[s * DISCOVERY_MAX + i]}`);
  const list: Discovery[] = [];
  for (const d of found) { const k = `${d.kind}:${d.cx}:${d.cy}`; if (!have.has(k)) { list.push(d); have.add(k); } }
  if (!list.length) return [];
  const all: Discovery[] = [...list];
  for (let i = 0; i < n && all.length < DISCOVERY_MAX; i++) all.push({ kind: kinds[s * DISCOVERY_MAX + i]!, cx: cxs[s * DISCOVERY_MAX + i]!, cy: cys[s * DISCOVERY_MAX + i]! });
  for (let i = 0; i < DISCOVERY_MAX; i++) {
    kinds[s * DISCOVERY_MAX + i] = all[i]?.kind ?? 0;
    cxs[s * DISCOVERY_MAX + i] = all[i]?.cx ?? 0;
    cys[s * DISCOVERY_MAX + i] = all[i]?.cy ?? 0;
  }
  data.count![s] = all.length;
  st.markChanged(entityIndex(e));
  // ADR-806: the payoff hook — one DiscoveryMade per genuinely new discovery (the dedupe
  // above is what makes this exactly-once and retro-pay-proof).
  for (const d of list) emit(world, DiscoveryMade, { entity: e, kind: d.kind, cx: d.cx, cy: d.cy });
  return list;
}

/** A player's discoveries, most recent first (or [] when none / no component). */
export function discoveriesOf(world: World, e: Entity): Discovery[] {
  const c = world.get(e, Discoveries); if (!c) return [];
  const out: Discovery[] = [];
  for (let i = 0; i < Math.min(c.count, DISCOVERY_MAX); i++) out.push({ kind: c.kind[i]!, cx: c.cx[i]!, cy: c.cy[i]! });
  return out;
}

/** Append discoveries to a player's store (dedup by (kind, chunk)); returns the genuinely new ones. */
function appendDiscoveries(world: World, e: Entity, found: readonly Discovery[]): Discovery[] {
  if (!found.length) return [];
  if (!world.has(e, Discoveries)) world.add(e, Discoveries, {});
  const st = world.store(Discoveries); const s = st.slot(entityIndex(e)); if (s < 0) return [];
  const data = st.data as unknown as Record<string, number[]>;
  const kinds = data.kind!, cxs = data.cx!, cys = data.cy!;
  const n = data.count![s]!;
  const have = new Set<string>();
  for (let i = 0; i < n; i++) have.add(`${kinds[s * DISCOVERY_MAX + i]}:${cxs[s * DISCOVERY_MAX + i]}:${cys[s * DISCOVERY_MAX + i]}`);
  const list: Discovery[] = [];
  for (const d of found) { const k = `${d.kind}:${d.cx}:${d.cy}`; if (!have.has(k)) { list.push(d); have.add(k); } }
  if (!list.length) return [];
  const all: Discovery[] = [...list];
  for (let i = 0; i < n && all.length < DISCOVERY_MAX; i++) all.push({ kind: kinds[s * DISCOVERY_MAX + i]!, cx: cxs[s * DISCOVERY_MAX + i]!, cy: cys[s * DISCOVERY_MAX + i]! });
  for (let i = 0; i < DISCOVERY_MAX; i++) {
    kinds[s * DISCOVERY_MAX + i] = all[i]?.kind ?? 0;
    cxs[s * DISCOVERY_MAX + i] = all[i]?.cx ?? 0;
    cys[s * DISCOVERY_MAX + i] = all[i]?.cy ?? 0;
  }
  data.count![s] = all.length;
  st.markChanged(entityIndex(e));
  for (const d of list) emit(world, DiscoveryMade, { entity: e, kind: d.kind, cx: d.cx, cy: d.cy });
  return list;
}

/**
 * ADR-892: record the major geological features the player is currently visiting. A feature already
 * in the journal (including a legacy entry recorded on another chunk of the same feature) is not
 * recorded again. Returns the newly recorded discoveries.
 */
export function recordVisitedGeologicalDiscoveries(world: World, e: Entity, px: number, py: number): Discovery[] {
  if (!world.isRegistered(Discoveries)) return [];
  const feats = visitedGeologicalFeatures(world.seed, px, py);
  if (!feats.length) return [];
  const have = discoveriesOf(world, e);
  const fresh: Discovery[] = [];
  for (const f of feats) {
    const d = { kind: f.kind, cx: f.cx, cy: f.cy };
    if (have.some((h) => h.kind === d.kind && h.cx === d.cx && h.cy === d.cy)) continue;
    // Legacy entries: an older save may hold this feature under another chunk of it.
    if (have.some((h) => h.kind === f.kind && legacySameFeature(world.seed, h, f.id))) continue;
    fresh.push(d);
  }
  return appendDiscoveries(world, e, fresh);
}

function legacySameFeature(seed: number, h: Discovery, id: string): boolean {
  if (!isGeologicalKind(h.kind)) return false;
  const f = resolveGeologicalDiscovery(seed, h);
  return !!f && f.id === id;
}

const lastGeoVisitPos = new WeakMap<World, Map<Entity, { x: number; y: number; tick: number }>>();
const GEO_VISIT_RECHECK_DIST2 = 4 * 4; // 4 tiles (GEO_VISIT_MARGIN is 20 tiles)
/** ADR-917: a player who moved < 4 tiles is still re-checked this often (ticks), so standing still inside a
 *  feature is discovered even when the first check ran before its region was warm (cold regions read as no feature). */
const GEO_VISIT_STATIONARY_RECHECK_TICKS = 20;

/** ADR-892/917: authority-side visit watcher — skips players who moved < 4 tiles since their last check,
 *  unless that check is >= 1 s old. */
export function geologicalDiscoveryVisitSystem(world: World): void {
  if (!isAuthority(world) || world.isReplaying || !world.isRegistered(Discoveries)) return;
  let seen = lastGeoVisitPos.get(world);
  if (!seen) { seen = new Map(); lastGeoVisitPos.set(world, seen); }
  for (const e of world.query([Transform, Progression])) {
    const t = world.get(e, Transform)!;
    const prev = seen.get(e);
    if (prev) {
      const dx = t.x - prev.x, dy = t.y - prev.y;
      if (dx * dx + dy * dy < GEO_VISIT_RECHECK_DIST2 && world.tick - prev.tick < GEO_VISIT_STATIONARY_RECHECK_TICKS) continue;
      prev.x = t.x; prev.y = t.y; prev.tick = world.tick;
    } else {
      seen.set(e, { x: t.x, y: t.y, tick: world.tick });
    }
    recordVisitedGeologicalDiscoveries(world, e, t.x, t.y);
  }
}
