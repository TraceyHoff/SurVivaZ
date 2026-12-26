/**
 * ADR-246: Art & Assets' `gt_` ground tileset (ground_tileset_spec.md): per-season base variants, blob-47 transition
 * overlays, winter ice and fall leaf decals. Pure layer composition (mirrors Art's
 * ground_preview.py `tile_layers`) shared by the WebGL2 TileTerrain pass and the Canvas2D block cache, plus the
 * per-registry key resolver ("ground season loader": `<key>_<fall|winter>` first, winter water aliased to gt_ice).
 * Task 21: the shore/bank overlays are deliberately NOT emitted (see groundLayers): their art paints water over
 * land cells, and the mesh cliff + gt_side faces already mark the shoreline.
 * ADR-256: an optional `grazed(x,y)` swaps the grass base for `gt_grass_grazed` (+ seasonal twin) when a GrazedTile is present.
 *
 * Cell: 68x52 px (64x48 art + 2 px pad), diamond centre at frame px (34, 18) = anchor (0.5, 18/52); @2x pages 136x104.
 */
import { TileId } from "./ids.js";
import { MicroBiomeId, SLOPE_VOID, type MicroBiomeSample } from "@engine/world";
import { allWaterfallArtKeys } from "./waterfallTiles.js";

/** Land materials, lowest -> highest priority: a higher material's edge overlay is drawn onto a lower neighbour. */
export const GROUND_PRIORITY = ["rock", "sand", "dirt", "mud", "forest", "grass", "snow"] as const;
export type GroundMaterial = (typeof GROUND_PRIORITY)[number];
const PRIO: Record<string, number> = Object.fromEntries(GROUND_PRIORITY.map((m, i) => [m, i]));

/** Terrain id -> gt material ("water" for both water depths; undefined = no ground art, e.g. empty). */
export function groundMaterial(id: number): GroundMaterial | "water" | undefined {
  switch (id) {
    case TileId.Water: case TileId.ShallowWater: return "water";
    case TileId.Sand: return "sand"; case TileId.Grass: return "grass"; case TileId.Dirt: return "dirt"; case TileId.Stone: return "rock";
    case TileId.Snow: return "snow"; case TileId.Forest: return "forest"; case TileId.Mud: return "mud";
    default: return undefined;
  }
}
/** Position hash (0..996), identical to Art's preview and the legacy tile variant pick. */
export const groundHash = (x: number, y: number): number => ((Math.imul(x, 374761393) ^ Math.imul(y, 668265263)) >>> 0) % 997;
export const GROUND_VARIANTS = ["", "_b", "_c", "_d", "_e", "_f"] as const;
/** Blob-47 neighbour bits (tile axes): N(0,-1)=1 E(1,0)=2 S(0,1)=4 W(-1,0)=8 NE=16 SE=32 SW=64 NW=128. */
export const BLOB_DIRS: readonly (readonly [number, number, number])[] = [[0, -1, 1], [1, 0, 2], [0, 1, 4], [-1, 0, 8], [1, -1, 16], [1, 1, 32], [-1, 1, 64], [-1, -1, 128]];
/** A corner bit only counts when neither adjacent edge is set (47 distinct masks incl. 0). */
export function blobReduce(m: number): number {
  if (m & 16 && m & (1 | 2)) m &= ~16; if (m & 32 && m & (4 | 2)) m &= ~32;
  if (m & 64 && m & (4 | 8)) m &= ~64; if (m & 128 && m & (1 | 8)) m &= ~128;
  return m;
}
/** Season art index (SeasonVisual.art): 0 summer, 1 fall, 2 winter, 3 spring -> key suffix (ADR-260: `_spring`). */
export const GROUND_SEASON_SUFFIX = ["", "_fall", "_winter", "_spring"] as const;

/** Layer kinds (bottom -> top within one cell). */
export const enum GroundLayerKind { Base = 0, Edge = 1, Shore = 2, Water = 3, Ice = 4, Leaves = 5 }
export interface GroundLayer { key: string; kind: GroundLayerKind }
/** Fall leaf decals: share of water cells (by hash) carrying one, near land (tint >= 0.3) / open water. */
export const LEAF_NEAR = 0.3, LEAF_FAR = 0.08;

/**
 * Sprite keys for one cell, bottom to top (unresolved: the loader falls back per key). `tint(x, y)` = shore tint 0..1
 * (only consulted for fall leaves). Returns [] for empty cells.
 */
export function groundLayers(tileAt: (x: number, y: number) => number, x: number, y: number, season: number, tint?: (x: number, y: number) => number, out: GroundLayer[] = [],
  hash?: number, grazed?: (x: number, y: number) => boolean, microBiome?: (x: number, y: number) => MicroBiomeSample | null): GroundLayer[] { // ADR-253: `hash` = the world tile's groundHash when (x, y) are view-space cells (variants stay put on rotation)
  // ADR-256: `grazed` = true for a GrazedTile at the same (x, y) the tileAt callback uses (view space when rotated).
  out.length = 0; const id = tileAt(x, y); const mat = groundMaterial(id); if (!mat) return out;
  const h = hash ?? groundHash(x, y), v = GROUND_VARIANTS[h % 6]!, suf = GROUND_SEASON_SUFFIX[season] ?? "";
  if (mat === "water") {
    if (season === 2) { out.push({ key: `gt_ice${v}`, kind: GroundLayerKind.Ice }); return out; } // winter: static, untinted ice
    out.push({ key: (id === TileId.ShallowWater ? "gt_water_shallow" : "gt_water") + (season === 3 ? "_spring" : ""), kind: GroundLayerKind.Water }); // ADR-260: spring thaw water (gt_water_spring)
    if (season === 1 && (h % 100) < (!tint || tint(x, y) >= 0.3 ? LEAF_NEAR : LEAF_FAR) * 100)
      out.push({ key: `gt_water_leaves_${"abc"[(h >> 3) % 3]}`, kind: GroundLayerKind.Leaves }); // after the tint (own instance)
    return out;
  }
  // ADR-874: Micro-biome ground tile overrides (Hot Springs stay unfrozen & animated in Winter; Peat Marsh uses gt_peat_marsh).
  const mb = microBiome?.(x, y);
  if (mb?.hotSpringPool) {
    out.push({ key: `gt_hotspring_pool${suf}`, kind: GroundLayerKind.Water });
    return out;
  }
  if (mb?.id === MicroBiomeId.PeatMarsh) {
    out.push({ key: `gt_peat_marsh${suf}`, kind: GroundLayerKind.Base });
  } else if (mat === "grass" && grazed?.(x, y)) {
    // ADR-256: grazed grass uses the dedicated short lawn (no _b.._f variants; seasonal twins only).
    out.push({ key: `gt_grass_grazed${suf}`, kind: GroundLayerKind.Base });
  } else {
    out.push({ key: `gt_${mat}${v}${suf}`, kind: GroundLayerKind.Base });
  }
  // neighbour materials once
  const nm: (string | undefined)[] = BLOB_DIRS.map(([dx, dy]) => { const n = tileAt(x + dx, y + dy); return n === 0 ? undefined : groundMaterial(n); });
  const me = PRIO[mat]!;
  for (let p = me + 1; p < GROUND_PRIORITY.length; p++) {
    const inv = GROUND_PRIORITY[p]!; let m = 0; for (let d = 0; d < 8; d++) if (nm[d] === inv) m |= BLOB_DIRS[d]![2];
    m = blobReduce(m); if (m) out.push({ key: `gt_${inv}_edge_${m}${suf}`, kind: GroundLayerKind.Edge });
  }
  // Task 21: NO shore/bank overlay (ADR-746 removed the art). The gt_shore_*/gt_bank_* sprites painted a blue water wedge over the
  // water-facing half of the land cell (verified against the packed art), so every shoreline showed a line of
  // water on top of the shore/sand. Water must stop at water tiles: the transition is already marked by the
  // vertex-colour mesh cliff on the drop (tilemap.ts emits a cliff face on every side whose neighbour is lower,
  // including the 0.25 water inset) and by gt_side faces on drops >= 1 level, so removing this layer leaves no
  // hole. GroundLayerKind.Shore stays defined (unused) so existing kind numbers do not shift.
  return out;
}

interface Reg { ids: { sprites: { tryId(k: string): number | undefined } }; sprite(id: number): { key: string; atlas: { key: string } } }
/**
 * Ground season loader for one registry: key -> sprite id with fallbacks (`<key>` without the season suffix; winter
 * water -> gt_water_winter = ice), the pages each season needs (one representative sprite per atlas page) and the
 * legacy placeholder per material. `available` = the registry ships the gt_ set at all.
 */
export class GroundArt {
  readonly available: boolean;
  private ids = new Map<string, number>();
  private pages: number[][] = [];
  constructor(private reg: Reg) {
    this.available = reg.ids.sprites.tryId("gt_grass") !== undefined && reg.ids.sprites.tryId("gt_water") !== undefined;
    if (!this.available) return;
    for (let s = 0; s < GROUND_SEASON_SUFFIX.length; s++) {
      const by = new Map<string, number>();
      const add = (k: string): void => { const id = this.id(k); if (id < 0) return; let a: string; try { a = reg.sprite(id).atlas.key; } catch { return; } if (!by.has(a)) by.set(a, id); };
      // every key the season can draw (bases, a full edge sample, water/ice/leaves); ADR-746: gt_shore/gt_bank art removed
      for (const m of GROUND_PRIORITY) for (const v of GROUND_VARIANTS) add(`gt_${m}${v}${GROUND_SEASON_SUFFIX[s]}`);
      for (const m of GROUND_PRIORITY) for (let k = 1; k < 256; k++) if (blobReduce(k) === k) { add(`gt_${m}_edge_${k}${GROUND_SEASON_SUFFIX[s]}`); }
      for (const m of GROUND_PRIORITY) { add(groundSideKey(m, s, 0)); add(groundSideKey(m, s, 1)); } // ADR-251 height-drop faces
      for (const m of GROUND_PRIORITY) for (let d = 0; d < 4; d++) { add(groundSlopeKey(m, s, "ramp", d)); add(groundSlopeKey(m, s, "wedge", d)); } // ADR-409: slope art pages, once ADR-410 paints them (no-op until then)
      if (s === 2) for (const v of GROUND_VARIANTS) add(`gt_ice${v}`); else { const ws = s === 3 ? "_spring" : ""; add(`gt_water${ws}`); add(`gt_water_shallow${ws}`); }
      if (s === 1) for (const c of "abc") add(`gt_water_leaves_${c}`);
      add(`gt_grass_grazed${GROUND_SEASON_SUFFIX[s]}`); // ADR-256: grazed lawn atlas (gt_grazed)
      // ADR-874: micro-biome ground and decals live on streamed atlases; retain them with the season ground set.
      for (const k of ["gt_peat_marsh", "gt_hotspring_pool", "decal_bog_puddle", "decal_meadow_wildflowers_a", "decal_meadow_wildflowers_b", "decal_mossy_hollow", "decal_highland_scree", "decal_travertine_rim_a", "decal_travertine_rim_b"]) add(`${k}${GROUND_SEASON_SUFFIX[s]}`);
      for (const k of allWaterfallArtKeys()) add(k); // ADR-389: stream keep-alive once Art's frames land (no-op until then)
      this.pages[s] = [...by.values()];
    }
  }
  /** Sprite id for a layer key: exact, else without the season suffix, else winter ice -> gt_water_winter; -1 = none. */
  id(key: string): number {
    let v = this.ids.get(key); if (v !== undefined) return v;
    const t = (k: string): number => this.reg.ids.sprites.tryId(k) ?? -1;
    v = t(key);
    if (v < 0 && /_(fall|winter|spring)$/.test(key)) v = t(key.replace(/_(fall|winter|spring)$/, ""));
    if (v < 0 && key.startsWith("gt_grass_grazed")) { // ADR-256: placeholders point at ungrazed grass (+ season)
      const u = key.replace("gt_grass_grazed", "gt_grass"); v = t(u);
      if (v < 0 && /_(fall|winter|spring)$/.test(u)) v = t("gt_grass");
    }
    if (v < 0 && key.startsWith("gt_ice")) v = t("gt_water_winter");
    if (v < 0 && key.startsWith("gt_side_") && key.includes("_low")) v = this.id(key.replace("_low", "")); // lower level -> top face
    this.ids.set(key, v); return v;
  }
  /** One sprite per atlas page the season draws from (stream keep-alive + readiness). */
  pageSprites(season: number): readonly number[] { return this.pages[season] ?? []; }
}
/** ADR-409: slope-art key ADR-410 paints against (see world/slope.ts for the contract): `gt_<mat>_slope_ramp_<d>`
 * (d = downhill axis in the shape's axes: 0=+u, 1=+v, 2=-u, 3=-v) and `gt_<mat>_slope_wedge_<c>` (c = low
 * corner: 0=(u-,v-), 1=(u+,v-), 2=(u+,v+), 3=(u-,v+)). Same 68x52 cell / anchor as the flat bases. The
 * renderer only uses the key when GroundArt.id() resolves it (missing art -> -1 -> flat base kept). */
export type GroundSlopeKind = "ramp" | "wedge";
export const groundSlopeKey = (mat: GroundMaterial, season: number, kind: GroundSlopeKind, dir: number): string =>
  `gt_${mat}_slope_${kind}_${dir & 3}${GROUND_SEASON_SUFFIX[season] ?? ""}`;
/** ADR-251 / ADR-839: max height-drop levels drawn as gt_side faces (deeper drops keep the mesh cliff below them).
 *  Raised from 8 to 40 so steep coastal cliffs (e.g. 35 m above sea level dropping to water) keep Art's terraced
 *  gt_side_*_low faces all the way down instead of exposing untextured brown/green mesh stripes below level 8. */
export const GROUND_SIDE_MAX_LEVELS = 40;
/** ADR-251: side-face key for one level of a height drop: level 0 = `gt_side_<mat>` (top, with the material's lip),
 *  deeper levels = `gt_side_<mat>_low`; `<season>` suffix as the bases (rock is stone's side kind). */
export const groundSideKey = (mat: GroundMaterial, season: number, level: number): string => `gt_side_${mat}${level > 0 ? "_low" : ""}${GROUND_SEASON_SUFFIX[season] ?? ""}`;
/**
 * ADR-251: side-face instances for a land cell at height z: one per level of drop on the camera-facing sides, with the
 * skirt mask bits of that level (1 = +x neighbour lower, 2 = +y neighbour lower; the face art's right half is +x, the
 * left half +y). Drops < 0.5 level (e.g. the 0.25 water inset) draw none; void neighbours (SLOPE_VOID) are left to the mesh.
 */
export function groundSideLevels(z: number, hx: number, hy: number, out: { level: number; mask: number }[] = []): { level: number; mask: number }[] {
  out.length = 0;
  const lv = (h: number): number => (h <= SLOPE_VOID ? 0 : Math.min(GROUND_SIDE_MAX_LEVELS, Math.max(0, Math.round(z - h))));
  const nx = lv(hx), ny = lv(hy);
  for (let i = 0; i < Math.max(nx, ny); i++) out.push({ level: i, mask: (nx > i ? 1 : 0) | (ny > i ? 2 : 0) });
  return out;
}
/** Is this layer drawn with the water tint (animated grey water art)? Ice, leaves and shores are not. */
export const tintedLayer = (k: GroundLayerKind): boolean => k === GroundLayerKind.Water;

/** ADR-874: Ground decal overlay key for a micro-biome tile, or undefined if none. */
export function microBiomeDecalKey(mb: MicroBiomeSample | null | undefined, season: number, hash: number): string | undefined {
  if (!mb) return undefined;
  const suf = GROUND_SEASON_SUFFIX[season] ?? "";
  if (mb.id === MicroBiomeId.PeatMarsh && mb.bogPuddle) return `decal_bog_puddle${suf}`;
  if (mb.id === MicroBiomeId.WildflowerMeadow && mb.strength > 0.22 && (hash % 10) < 4) return `decal_meadow_wildflowers_${((hash >> 2) & 1) ? "a" : "b"}${suf}`;
  if (mb.id === MicroBiomeId.BirchHollow && mb.strength > 0.22 && (hash % 10) < 4) return `decal_mossy_hollow${suf}`;
  if (mb.id === MicroBiomeId.HighlandCrag && mb.strength > 0.20 && (hash % 10) < 5) return `decal_highland_scree${suf}`;
  if (mb.id === MicroBiomeId.HotSprings && mb.travertineRim) return `decal_travertine_rim_${mb.travertineRim === "nw" ? "a" : "b"}${suf}`;
  return undefined;
}
