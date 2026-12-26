/**
 * World integration: ProceduralGenerator bands from data/worldgen.json, ChunkManager hooks that spawn resource
 * nodes on load (authority) and despawn them on unload, and the terrain lookup used by building validation.
 */
import { defineResource, entityIndex, Transform, type Entity, type World } from "@engine/core";
import { chunkKeyOf, parseChunkKey, terrainLevel, tileToChunk, tileToLocal, type ChunkKey, type ChunkManager, type NodePlacement, type MicroBiomeNodeTable, type ProceduralOptions, type TileMap } from "@engine/world";
import { ChunkSurface, Crop, ResourceNode } from "./components.js";
import { gameplayDefs, isAuthority } from "./config.js";
import type { GameDefs } from "./defs.js";
import { spawnResourceNode } from "./spawn.js"; // not ./install.js: that edge made an ESM cycle (CROP_EVERY TDZ, ADR-115)

/** Bands for `new ProceduralGenerator({ seed, bands: worldgenBands(defs) })` (node kinds = resource ids).
 * ADR-428: temp / humidity are forwarded too — baseClimate reads them, and dropping them would
 * default a missing band temp to 15°C and skew the climate (and everything climate-driven) in the
 * live world. (ADR-849: worldgen snow tiles no longer read baseClimate — the snow gate is the
 * ADR-830 altitude lapse alone — so band temps can't flip snow tiles any more; the forwarding
 * stays for the climate itself.) */
export function worldgenBands(defs: GameDefs): NonNullable<ProceduralOptions["bands"]> {
  return defs.worldgen.bands.map((b) => ({ max: b.max, tile: b.tile, nodeKinds: [...b.nodes], nodeChance: b.nodeChance, temp: b.temp, humidity: b.humidity }));
}

/** ADR-874: per-micro-biome resource node spawn table for ProceduralGenerator (numeric resource ids). */
export function worldgenMicroBiomeNodes(defs: GameDefs): MicroBiomeNodeTable {
  const id = (k: string): number[] => {
    try { return [defs.resourceId(k)]; } catch { return []; }
  };
  const list = (keys: readonly string[]): number[] => keys.flatMap(id);
  return {
    peat_marsh: {
      chance: 0.14,
      kinds: list([
        "prop_cattails", "prop_cattails", "prop_cattails",
        "prop_bog_reeds", "prop_bog_reeds", "prop_bog_reeds",
        "prop_bog_berry_bush", "prop_bog_berry_bush",
        "node_peat_mound", "node_peat_mound",
      ]),
    },
    wildflower_meadow: {
      chance: 0.15,
      kinds: list([
        "plant_clover", "plant_clover", "plant_clover",
        "plant_lavender", "plant_lavender",
        "plant_chamomile", "plant_chamomile",
      ]),
    },
    birch_hollow: {
      chance: 0.15,
      kinds: list([
        "tree_birch", "tree_birch", "tree_birch",
        "prop_birch_log_fallen", "prop_birch_log_fallen",
        "prop_mush_chanterelle", "prop_mush_chanterelle",
        "prop_mush_morel", "prop_mush_morel",
        "prop_mush_shelf",
        "prop_mush_glowing", "prop_mush_glowing",
      ]),
    },
    highland_crag: {
      chance: 0.13,
      kinds: list([
        "node_highland_outcrop", "node_highland_outcrop", "node_highland_outcrop",
        "plant_highland_lichen", "plant_highland_lichen",
        "plant_edelweiss", "plant_edelweiss",
      ]),
    },
    hot_springs: {
      chance: 0,
      kinds: [],
      rimChance: 0.35,
      rimKinds: list(["node_sulfur_crust"]),
    },
  };
}

export interface Terrain { tileAt(tx: number, ty: number): number; heightAt(tx: number, ty: number): number;
  /** ADR-263 (authority, optional): raw stored height (flowing water keeps its offset encoding). */ rawHeightAt?(tx: number, ty: number): number;
  /** ADR-263: whether (tx,ty) is in a loaded chunk (terrain edits / water flow only touch loaded ground). */ loaded?(tx: number, ty: number): boolean;
  /** ADR-263: write a tile id / raw height (shovel edits, flowing water). */ setTile?(tx: number, ty: number, id: number): void; setRawHeight?(tx: number, ty: number, h: number): void;
  /** ADR-863 (authority, optional): set/clear the tile's FLOW_FLOOD mark in its chunk's flow bytes —
   *  the render-only marker that tells every client's drain planner "this natural water tile is
   *  storm/seasonal flood water" (the flood system maintains it; see flood.ts). */ setFloodMark?(tx: number, ty: number, on: boolean): void;
  /** ADR-796: keys of the chunks currently resident in the streaming map (absent on stub terrains). */ loadedChunkKeys?(): ChunkKey[] }
export const TerrainRes = defineResource<Terrain>("gameplay.Terrain");
export function terrainFromTileMap(map: TileMap): Terrain {
  return {
    tileAt: (tx, ty) => map.getTile(tx, ty),
    heightAt: (tx, ty) => { const c = map.getChunk(tileToChunk(tx), tileToChunk(ty)); if (!c) return 0; const lx = tileToLocal(tx), ly = tileToLocal(ty); return terrainLevel(c.get(lx, ly), c.getHeight(lx, ly)); },
    rawHeightAt: (tx, ty) => map.getChunk(tileToChunk(tx), tileToChunk(ty))?.getHeight(tileToLocal(tx), tileToLocal(ty)) ?? 0,
    loaded: (tx, ty) => map.getChunk(tileToChunk(tx), tileToChunk(ty)) !== undefined,
    setTile: (tx, ty, id) => { map.getChunk(tileToChunk(tx), tileToChunk(ty))?.set(tileToLocal(tx), tileToLocal(ty), id); },
    setFloodMark: (tx, ty, on) => { map.getChunk(tileToChunk(tx), tileToChunk(ty))?.setFlowFlood(tileToLocal(tx), tileToLocal(ty), on); },
    setRawHeight: (tx, ty, h) => { map.getChunk(tileToChunk(tx), tileToChunk(ty))?.setHeight(tileToLocal(tx), tileToLocal(ty), h); },
    loadedChunkKeys: () => [...map.loadedChunks()].map((c) => c.key),
  };
}

/**
 * ADR-796: every chunk that exists from the simulation's point of view — resident now, or loaded
 * at some earlier point this session (the world streams unboundedly from the seed, so there is
 * no fixed grid to strike at; a chunk nobody has ever loaded has nothing in it to burn). The set
 * only grows (one key per visited chunk) and is session-scoped: after a restart, previously
 * persisted chunks rejoin as they load again (the store exposes no chunk enumeration).
 */
export const KnownChunksRes = defineResource<Set<ChunkKey>>("gameplay.KnownChunks");
export function noteKnownChunk(world: World, key: ChunkKey): void {
  let s = world.getResource(KnownChunksRes); if (!s) world.setResource(KnownChunksRes, (s = new Set()));
  s.add(key);
}
/** Keys of the chunks currently resident: the Terrain map's loaded set when it can enumerate,
 *  else the ChunkSurface index (test / attachWorldStreaming worlds). */
export function residentChunkKeys(world: World): ChunkKey[] {
  const t = world.getResource(TerrainRes);
  if (t?.loadedChunkKeys) return t.loadedChunkKeys();
  const m = world.getResource(ChunkSurfaces);
  return m ? [...m.keys()] : [];
}
/** Whether (tx, ty) sits in a currently resident chunk. */
export function isResidentAt(world: World, tx: number, ty: number): boolean {
  const t = world.getResource(TerrainRes);
  if (t?.loaded) return t.loaded(Math.floor(tx), Math.floor(ty));
  return residentChunkKeys(world).includes(chunkKeyOf(tx, ty));
}
/** ADR-796: the lightning strike candidate set — every known chunk (resident folded in), sorted
 *  so a seeded rng picks deterministically. */
export function knownChunkKeys(world: World): ChunkKey[] {
  let s = world.getResource(KnownChunksRes); if (!s) world.setResource(KnownChunksRes, (s = new Set()));
  for (const k of residentChunkKeys(world)) s.add(k);
  return [...s].sort();
}

/** Resource nodes spawned per chunk (so unload despawns them). */
export const ChunkNodes = defineResource<Map<ChunkKey, Entity[]>>("gameplay.ChunkNodes");

/**
 * ADR-449: one ChunkSurface entity per loaded chunk — the per-chunk wetness the mud multiplier reads.
 * Before this ADR the chunkSurfaceSystem iterated an empty store: no producer ever spawned a surface.
 * Authority spawns on chunk load (below); clients receive surfaces by replication. The index map is
 * the O(1) lookup for chunkWetnessAt (called per mover per tick) — no store scan in the hot path.
 */
export const ChunkSurfaces = defineResource<Map<ChunkKey, Entity>>("gameplay.ChunkSurfaces");

/**
 * ADR-466: fractional snow / melt-wetness remainder per ChunkSurface entity (runtime-only — never
 * persisted or replicated). The snow rates (0.02/s accumulate, 0.01/s melt) are far below one u8
 * unit per pass, so the pass carries the fraction here and only writes whole units to the u8;
 * the wet credit is the same idea for meltwater (0.5 wetness units per melted snow unit — a
 * whole wetness unit is released only when a full unit has accrued). A reload loses at most
 * <1 snow unit and <1 wetness unit per chunk — negligible. Entries are deleted when their
 * surface despawns (below) and pruned in the pass.
 */
export const SnowRemainderRes = defineResource<Map<Entity, { snow: number; wet: number }>>("gameplay.SnowRemainder");
/** ADR-466: fractional snow / melt-wetness remainder per ChunkSurface entity (runtime-only). */
export function snowRemainder(world: World): Map<Entity, { snow: number; wet: number }> {
  let m = world.getResource(SnowRemainderRes);
  if (!m) world.setResource(SnowRemainderRes, (m = new Map()));
  return m;
}

/** Idempotent: return the existing surface for the chunk, or spawn one (wetness 0 = dry). */
export function ensureChunkSurface(world: World, key: ChunkKey): Entity {
  let m = world.getResource(ChunkSurfaces); if (!m) world.setResource(ChunkSurfaces, (m = new Map()));
  const ex = m.get(key); if (ex !== undefined && world.isAlive(ex) && world.has(ex, ChunkSurface)) return ex;
  const { cx, cy } = parseChunkKey(key);
  const e = world.create(); world.add(e, ChunkSurface, { cx, cy, wetness: 0, snow: 0 });
  m.set(key, e); return e;
}
/** Destroy the surface for an unloaded chunk (wetness is transient weather state; rain re-wets on reload). */
export function despawnChunkSurface(world: World, key: ChunkKey): boolean {
  const m = world.getResource(ChunkSurfaces); const e = m?.get(key);
  if (e === undefined) return false; m!.delete(key);
  world.getResource(SnowRemainderRes)?.delete(e); // ADR-466: no stale remainder if the id is reused
  if (world.isAlive(e) && world.has(e, ChunkSurface)) world.destroy(e); return true;
}
/** Wetness 0..1 of the chunk containing (x,y); 0 when the chunk has no surface (unloaded / no streaming). */
export function chunkWetnessAt(world: World, x: number, y: number): number {
  const m = world.getResource(ChunkSurfaces);
  const e = m?.get(chunkKeyOf(x, y));
  if (e !== undefined && world.isAlive(e)) { const cs = world.get(e, ChunkSurface); if (cs) return cs.wetness / 255; }
  return 0;
}
/** ADR-466: snow depth in u8 units (0..255 = 0..~30 cm) of the chunk containing (x,y); 0 with no surface. */
export function chunkSnowAt(world: World, x: number, y: number): number {
  const m = world.getResource(ChunkSurfaces);
  const e = m?.get(chunkKeyOf(x, y));
  if (e !== undefined && world.isAlive(e)) { const cs = world.get(e, ChunkSurface); if (cs) return cs.snow; }
  return 0;
}

/**
 * Hooks gameplay into a ChunkManager: terrain lookup, node spawning on load (authority only; clients receive
 * nodes by replication) and despawn on unload. Returns a detach function.
 */
type ChunkLoadHook = (world: World, key: ChunkKey) => void;
const chunkLoadHooks: ChunkLoadHook[] = [];
/** Extra authority work after a chunk's resource nodes spawn (abandoned sites, etc.). */
export function addChunkLoadHook(hook: ChunkLoadHook): void { chunkLoadHooks.push(hook); }

type ChunkUnloadHook = (world: World, key: ChunkKey) => void;
const chunkUnloadHooks: ChunkUnloadHook[] = [];
/** ADR-798: authority work BEFORE a chunk's nodes despawn on unload (the burn snapshot —
 *  after despawn there is nothing left to snapshot). attachWorldStreaming worlds only;
 *  the production server registers its own ChunkManager onUnload ahead of persistence. */
export function addChunkUnloadHook(hook: ChunkUnloadHook): void { chunkUnloadHooks.push(hook); }

export function attachWorldStreaming(world: World, chunks: ChunkManager): () => void {
  world.setResource(TerrainRes, terrainFromTileMap(chunks));
  if (!world.getResource(ChunkNodes)) world.setResource(ChunkNodes, new Map());
  const offLoad = chunks.onLoad((chunk, nodes) => {
    if (isAuthority(world)) {
      spawnChunkNodes(world, chunk.key, nodes);
      ensureChunkSurface(world, chunk.key); // ADR-449: the surface the mud multiplier reads
      for (const hook of chunkLoadHooks) hook(world, chunk.key);
    }
  });
  const offUnload = chunks.onUnload((chunk) => { for (const hook of chunkUnloadHooks) hook(world, chunk.key); despawnChunkNodes(world, chunk.key); despawnChunkSurface(world, chunk.key); });
  return () => { offLoad(); offUnload(); };
}

export function spawnChunkNodes(world: World, key: ChunkKey, nodes: readonly NodePlacement[]): Entity[] {
  const defs = gameplayDefs(world); const out: Entity[] = [];
  for (const n of nodes) if (defs.resources.has(n.kind)) out.push(spawnResourceNode(world, n.kind, n.tx + 0.5, n.ty + 0.5));
  let m = world.getResource(ChunkNodes); if (!m) world.setResource(ChunkNodes, (m = new Map()));
  m.set(key, [...(m.get(key) ?? []), ...out]);
  return out;
}
export function despawnChunkNodes(world: World, key: ChunkKey): number {
  const m = world.getResource(ChunkNodes); const l = m?.get(key); if (!l) return 0;
  let n = 0; for (const e of l) if (world.isAlive(e) && (world.has(e, ResourceNode) || world.has(e, Crop))) { world.destroy(e); n++; }
  m!.delete(key); return n;
}
/** Keep client/standalone chunk streaming lists pointing at the live entity (unload despawns it). A no-op when
 *  `from` is in no list (a planted crop maturing, for example). ADR-469: a wild sapling is in the list, so its
 *  matured node inherits the tracking — the chunk lifecycle (despawn on unload, worldgen respawn on load) is
 *  the same for a regrown tree as for a worldgen one. */
export function swapChunkNode(world: World, from: Entity, to: Entity): void {
  const m = world.getResource(ChunkNodes); if (!m) return;
  for (const l of m.values()) { const i = l.indexOf(from); if (i >= 0) { l[i] = to; return; } }
}
/** Chunk key of an entity's position. */
export function chunkOfEntity(world: World, e: Entity): ChunkKey | undefined {
  const tf = world.store(Transform); const s = tf.slot(entityIndex(e)); if (s < 0) return undefined;
  return chunkKeyOf(tf.data.x[s]!, tf.data.y[s]!);
}
