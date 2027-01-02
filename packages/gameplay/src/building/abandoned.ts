/**
 * ADR-300 / ADR-301: seed-driven abandoned structures stamped from real base-building pieces.
 * Layout, furnishings, stations, disrepair, and searchable container loot are a pure function of (world seed, origin).
 * ADR-311: the top-story roof style (flat, eaves, gable, hip-ended gable, optional chimney) is picked per site from its
 * own seeded stream, so layouts, loot, and furnishing rolls are unchanged.
 */
import roofFormsJson from "../../data/roof_forms.json";
import { PlayerId, Transform, type Entity, type World } from "@engine/core";
import { CHUNK_SIZE, computeSpawnPoints, installSpatialIndex, isWaterId, parseChunkKey, ProceduralGenerator, waterDepthAt, WaterDepth, type ChunkKey } from "@engine/world";
import { AbandonedSite, BuildPiece, Health, PieceOwner, PieceSlot, ResourceNode, Tribe } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";
import { defaultDefs } from "../data.js";
import { BuildFail } from "../events.js";
import { addItem } from "../inventory.js";
import { indexEntity } from "../spawn.js";
import { TerrainRes, addChunkLoadHook } from "../world.js";
import { AttachKind } from "../components.js";
import { resolveAttachment, unlinkPiece } from "./links.js";
import { anchorFor, gridRot, rotatedSize, structures, unmarkLinked, type Slot } from "./structure.js";
import { Placement, type PieceDef } from "../defs.js";
import { damageStageFor, maxHpOf } from "./integrity.js";
import { hasOwnClaim, placePiece, snapPlacement, tribeOf, validatePlacement } from "./place.js";
import { exteriorStairsFor } from "./stairs.js";
import { ABANDONED_DATA } from "./abandoned_data.js";
import { REALISTIC_KINDS, REALISTIC_KIND_KEYS, quarterToSteps, realisticBuilt, type KindDef, type RoofKind, type Setting } from "./realistic.js";

/**
 * ADR-373: density raised 0.12 -> 0.15 per chunk (+25%): a chunk is 32x32 = 1024 tiles, so
 * expected sites go 12 -> 15 per 100 chunks, 12 -> 15 per 10x10-chunk region (320x320 tiles),
 * ~117 -> ~146 per 1M tiles (~977 chunks) — before terrain / near-spawn / busy skips, which only
 * lower the realised count. Stamping stays chunk-load-time only, O(site footprint) per site.
 */
/**
 * ADR-384: one abandoned site per chunk is attempted with this probability. Raised from
 * 0.15 to 0.25 because the strict single-level gate (siteTerrainOk) skips the ~59% of
 * planned sites whose footprint straddles tile levels: 0.25 x ~41% flat ~= 0.15 x ~71%
 * passing the old slope gate, so the number of ruins actually standing in the world
 * stays about the same (measured near region: 41.1% flat, 70.9% passed the old gate;
 * far region: 38.6% flat, 62.3% passed). The sites land on different chunks than
 * before (the roll is per chunk), but the density is preserved instead of halving.
 */
/** ADR-680: lowered 0.25 -> 0.11 (user: fewer abandoned buildings), the radial factor below
 * doing the de-clustering. ADR-682: lowered again 0.11 -> 0.04 — the pad gate (spread <= 3,
 * graded flat at stamp) passes on any gentle ground, not just the ~11% of land holding a
 * naturally flat footprint, so the same realised density needs a much lower planned rate.
 * Census after the re-tune: ~950 sites per 6,144-tile survey, ~2.6 per 100 chunks in every
 * radial band, bench-sited share down from 95% (ADR-680) to ~9%.
 * ADR-684: lowered 0.04 -> 0.022 (user: at least 40-45% fewer abandoned buildings overall;
 * all four spawn chances scaled by ~0.55, census-verified below).
 * ADR-685: -> 0.015 (a further ~30% cut, all four chances scaled by ~0.68).
 * ADR-696: -> 0.006 (user, on the live survey of seed 1820209611: "far too many abandoned
 * structures on the whole map" — measured 405 in the 6,144-tile survey at the ADR-685
 * rates; all four chances scaled by ~0.4, census-verified ~60% fewer, below). */
export const SITE_CHANCE = 0.006;

/**
 * ADR-680: the radial site-chance factor — the de-clustering lever. The ADR-384 strict gate's
 * pass rate is a terrain accident: ~40% of planned sites stand in the flat starter zone but
 * only ~3% beyond ~500 tiles (benches, the worldgen's own remedy, survive their face gate
 * almost only where the country is already gentle — 7% of far chunk centres). Scaling the
 * PLANNED chance by distance from the origin cancels that gradient: thinned near the middle,
 * boosted in the wilds, so the realised density is roughly uniform and lower overall. Pure in
 * the chunk coordinate; both planner layers and their map twins read the same factor.
 * ADR-682: re-flattened (0.25/0.5/3.2/2.6 -> 0.35/0.45/1.3/1.2) — the pad gate's pass rate
 * barely falls with distance, so the old wilds boost overshot (outer bands measured
 * 16-18 realised sites per 100 chunks against 3-8 near the centre before the re-tune).
 */
export function radialSiteFactor(cx: number, cy: number): number {
  const d = Math.hypot(cx * CHUNK_SIZE + (CHUNK_SIZE >> 1), cy * CHUNK_SIZE + (CHUNK_SIZE >> 1));
  return d < 384 ? 0.35 : d < 768 ? 0.45 : d < 1536 ? 1.3 : 1.2;
}
export const ABANDONED_SCAN_RADIUS = 24;

export const AbandonedKind = {
  Shed: 0,
  Cottage: 1,
  Homestead: 2,
  Farmhouse: 3,
  Workshop: 4,
  Cabin: 5,
  Barn: 6,
  HunterShack: 7,
  LargeHomestead: 8,
  TwoStoryCottage: 9,
  TwoStoryFarmhouse: 10,
  TwoStoryHomestead: 11,
  Townhouse: 12,
  Manor: 13,
  // ADR-373: fourteen more kinds, all built from the same pieces / helpers as the old ones.
  Mill: 14,
  Schoolhouse: 15,
  Chapel: 16,
  TradingPost: 17,
  Smithy: 18,
  Bakery: 19,
  Stable: 20,
  Watchtower: 21,
  Bathhouse: 22,
  Inn: 23,
  Apiary: 24,
  Granary: 25,
  FisherHut: 26,
  Barracks: 27,
  // ADR-595: realistic buildings from real-world floor plans (building/realistic.ts), placed by the settlement layer.
  RanchHouse: 28,
  SuburbanHouse: 29,
  Duplex: 30,
  ApartmentBlock: 31,
  GasStation: 32,
  Diner: 33,
  ConvenienceStore: 34,
  GroceryStore: 35,
  Motel: 36,
  Church: 37,
  School: 38,
  FireStation: 39,
  PoliceStation: 40,
  Clinic: 41,
  Pharmacy: 42,
  HardwareStore: 43,
  Bank: 44,
  Library: 45,
  AutoShop: 46,
  DairyBarn: 47,
  GrainSilo: 48,
  Warehouse: 49,
  Factory: 50,
  RangerStation: 51,
  HuntingLodge: 52,
  Lighthouse: 53,
  Bunker: 54,
  RadioHut: 55,
} as const;
export type AbandonedKindId = (typeof AbandonedKind)[keyof typeof AbandonedKind];

export const ABANDONED_KIND_KEYS: readonly string[] = [
  "shed", "cottage", "homestead", "farmhouse", "workshop", "cabin", "barn", "hunter_shack",
  "large_homestead", "two_story_cottage", "two_story_farmhouse", "two_story_homestead", "townhouse", "manor",
  "mill", "schoolhouse", "chapel", "trading_post", "smithy", "bakery", "stable", "watchtower",
  "bathhouse", "inn", "apiary", "granary", "fisher_hut", "barracks",
  ...REALISTIC_KIND_KEYS,
];
/** ADR-595: the first realistic kind id; every kind from here on is built by building/realistic.ts. */
export const REALISTIC_BASE = 28;
export const isRealisticKind = (kind: number): boolean => kind >= REALISTIC_BASE && kind < REALISTIC_BASE + REALISTIC_KINDS.length;
const realisticDef = (kind: number): KindDef => REALISTIC_KINDS[kind - REALISTIC_BASE]!;

// ADR-373: the fourteen old weights are unchanged (they summed to 100); the new kinds add 46,
// so the catalogue total is 146 and every old kind keeps its relative order — each old kind's
// share of sites is scaled by 100/146, the new kinds together take 46/146 (~31%).
export const KIND_WEIGHTS: readonly { kind: AbandonedKindId; w: number }[] = [
  { kind: AbandonedKind.Shed, w: 12 },
  { kind: AbandonedKind.Cottage, w: 12 },
  { kind: AbandonedKind.Homestead, w: 11 },
  { kind: AbandonedKind.Farmhouse, w: 8 },
  { kind: AbandonedKind.Workshop, w: 8 },
  { kind: AbandonedKind.Cabin, w: 8 },
  { kind: AbandonedKind.Barn, w: 7 },
  { kind: AbandonedKind.HunterShack, w: 6 },
  { kind: AbandonedKind.LargeHomestead, w: 6 },
  { kind: AbandonedKind.TwoStoryCottage, w: 7 },
  { kind: AbandonedKind.TwoStoryFarmhouse, w: 5 },
  { kind: AbandonedKind.TwoStoryHomestead, w: 5 },
  { kind: AbandonedKind.Townhouse, w: 3 },
  { kind: AbandonedKind.Manor, w: 2 },
  { kind: AbandonedKind.Mill, w: 4 },
  { kind: AbandonedKind.Schoolhouse, w: 3 },
  { kind: AbandonedKind.Chapel, w: 3 },
  { kind: AbandonedKind.TradingPost, w: 4 },
  { kind: AbandonedKind.Smithy, w: 4 },
  { kind: AbandonedKind.Bakery, w: 4 },
  { kind: AbandonedKind.Stable, w: 4 },
  { kind: AbandonedKind.Watchtower, w: 2 },
  { kind: AbandonedKind.Bathhouse, w: 2 },
  { kind: AbandonedKind.Inn, w: 3 },
  { kind: AbandonedKind.Apiary, w: 3 },
  { kind: AbandonedKind.Granary, w: 4 },
  { kind: AbandonedKind.FisherHut, w: 3 },
  { kind: AbandonedKind.Barracks, w: 3 },
];

type Role = "deck" | "wall" | "opening" | "stair" | "furniture" | "fence" | "garden" | "loot" | "roof";
interface Spec { key: string; x: number; y: number; level: number; rot: number; role: Role; /** ADR-372: outside stair run (vs the interior flight). */ exterior?: boolean; /** ADR-636: per-piece material tier for tiered fittings (carried from realistic RSpec); absent = the site tier. */ tier?: number }

/**
 * ADR-311 roof styles built from the existing roof pieces (all have tier 1-4 art):
 * Flat = `roof_flat`; Eaves = `roof_corner` at corners, `roof_slope` along each edge (eave outward), flat centre;
 * Gable = rows of `roof_gable` ridges along the long axis; HipGable = the same rows with `roof_hip` caps at both ends.
 * Flat and Eaves roofs over a hearth may swap one centre tile for `roof_chimney`.
 */
export const RoofStyle = { Flat: 0, Eaves: 1, Gable: 2, HipGable: 3, /** ADR-398 */ Gambrel: 4, Shed: 5, Cottage: 6 } as const;
export type RoofStyleId = (typeof RoofStyle)[keyof typeof RoofStyle];
export const ROOF_STYLE_KEYS: readonly string[] = ["flat", "eaves", "gable", "hip_gable", "gambrel", "shed", "cottage"];
/** ADR-398 (data/roof_forms.json): continuous-roof forms per abandoned kind, applied only while `live` (Art's rfx pages shipped). */
export const ROOF_FORMS: { readonly live: boolean; readonly kinds: Readonly<Record<string, string>> } = roofFormsJson as never;
const FORM_STYLE: Readonly<Record<string, RoofStyleId>> = { roof_gambrel: 4, roof_shed: 5, roof_cottage: 6 };
/** ADR-398: the form style a kind gets (undefined = keep its ADR-311 weighted pick). */
export function roofFormStyle(kind: AbandonedKindId, forms: typeof ROOF_FORMS = ROOF_FORMS): RoofStyleId | undefined {
  if (!forms.live) return undefined; const k = forms.kinds[ABANDONED_KIND_KEYS[kind] ?? ""]; return k ? FORM_STYLE[k] : undefined;
}

export interface PlannedPiece {
  key: string; x: number; y: number; level: number; rot: number; role: Role;
  tier: number; omit: boolean; hpFrac: number;
  /** ADR-372: outside stair run (vs the interior flight). */
  exterior?: boolean;
}
export interface PlannedSite {
  kind: AbandonedKindId; kindKey: string; originX: number; originY: number;
  width: number; height: number; stories: number; rot: number; ruin: number; tier: number;
  garden: boolean; pen: boolean; pieces: PlannedPiece[];
  /** ADR-311 */ roofStyle: RoofStyleId; chimney: boolean;
}
export interface StampResult {
  marker: Entity | 0; placed: Entity[]; omitted: number; skipped: boolean;
  kind: AbandonedKindId; stories: number; garden: boolean; pen: boolean;
  /**
   * ADR-382: true while pieces are still queued for the time-sliced stamp. The result is a live
   * handle: `placed` grows and `marker` is set as the pump finishes the site (see
   * pumpAbandonedStamps / drainAbandonedStamps). Callers that need the finished site — tests,
   * reclaim flows — must drain or step the world first. `pending` is false for skipped stamps.
   */
  pending: boolean;
}

/**
 * ADR-594: roles whose placement can fail only for want of a neighbour that lands later in the same stamp (a first-tile upper
 * floor, a wall beside a corner placed after it, a roof tile before its wall-anchored neighbour — ADR-311 did this for roofs
 * alone). They are retried after the main queue, so a generated structure has every wall, floor, door, window and roof.
 */
const RETRY_ROLES: ReadonlySet<Role> = new Set<Role>(["deck", "wall", "opening", "stair", "roof", /** ADR-595: furnishings on an upper floor whose deck lands in a retry pass */ "furniture", "loot", "fence", "garden"]);

/** ADR-594: dependency chains (floor -> corner -> wall -> roof) can need several passes; a pass with no progress still ends them. */
const RETRY_PASSES = 8;

const PHASE: Record<Role, number> = { deck: 0, wall: 1, opening: 2, stair: 3, furniture: 4, loot: 4, fence: 4, garden: 4, roof: 5 };

export function hashU32(seed: number, a: number, b = 0, c = 0): number {
  let h = (seed ^ Math.imul(a, 0x9e3779b9) ^ Math.imul(b, 0x85ebca6b) ^ Math.imul(c, 0xc2b2ae35)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
function pickKind(rand: () => number): AbandonedKindId {
  let t = 0; for (const k of KIND_WEIGHTS) t += k.w;
  let r = rand() * t;
  for (const k of KIND_WEIGHTS) { r -= k.w; if (r <= 0) return k.kind; }
  return AbandonedKind.Cottage;
}

function rotPoint(x: number, y: number, rot: number, bw: number, bh: number): [number, number] {
  switch (rot & 3) {
    case 1: return [bh - y, x];
    case 2: return [bw - x, bh - y];
    case 3: return [y, bw - x];
    default: return [x, y];
  }
}

function foundations(out: Spec[], x0: number, y0: number, w: number, h: number): void {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.push({ key: "foundation", x: x0 + x + 0.5, y: y0 + y + 0.5, level: 0, rot: 0, role: "deck" });
}
function floors(out: Spec[], x0: number, y0: number, w: number, h: number, level: number, sx: number, sy: number): void {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const stair = x === sx && y === sy;
    out.push({ key: stair ? "floor_stairwell" : "floor", x: x0 + x + 0.5, y: y0 + y + 0.5, level, rot: 0, role: "deck" });
  }
}
function roofs(out: Spec[], x0: number, y0: number, w: number, h: number, level: number): void {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.push({ key: "roof_flat", x: x0 + x + 0.5, y: y0 + y + 0.5, level, rot: 0, role: "roof" });
}
function edgeAim(side: string, i: number, x0: number, y0: number, w: number, h: number): { x: number; y: number } {
  if (side === "n") return { x: x0 + i + 0.5, y: y0 };
  if (side === "s") return { x: x0 + i + 0.5, y: y0 + h };
  if (side === "w") return { x: x0, y: y0 + i + 0.5 };
  return { x: x0 + w, y: y0 + i + 0.5 };
}
function walls(out: Spec[], x0: number, y0: number, w: number, h: number, level: number, doorSide: string, windows: readonly { side: string; i: number }[], withDoor: boolean, doorI?: number): void {
  // ADR-211: outer foundation corners take an L (`wall_corner_outer`), not a straight wall.
  out.push({ key: "wall_corner_outer", x: x0, y: y0, level, rot: 0, role: "wall" });
  out.push({ key: "wall_corner_outer", x: x0 + w, y: y0, level, rot: 1, role: "wall" });
  out.push({ key: "wall_corner_outer", x: x0 + w, y: y0 + h, level, rot: 2, role: "wall" });
  out.push({ key: "wall_corner_outer", x: x0, y: y0 + h, level, rot: 3, role: "wall" });
  const doorIdx = doorI ?? Math.floor(((doorSide === "n" || doorSide === "s") ? w : h) / 2);
  for (const side of ["n", "s", "e", "w"]) {
    const n = (side === "n" || side === "s") ? w : h;
    for (let i = 1; i < n - 1; i++) {
      const p = edgeAim(side, i, x0, y0, w, h);
      const isDoor = withDoor && side === doorSide && i === doorIdx;
      const isWin = windows.some((v) => v.side === side && v.i === i);
      out.push({ key: isDoor ? "wall_doorway" : isWin ? "wall_window" : "wall", x: p.x, y: p.y, level, rot: 0, role: "wall" });
      if (isDoor) out.push({ key: "door", x: p.x, y: p.y, level, rot: 0, role: "opening" });
      if (isWin) out.push({ key: "window_shutters", x: p.x, y: p.y, level, rot: 0, role: "opening" });
    }
  }
}
function furnished(out: Spec[], items: readonly { key: string; x: number; y: number; level?: number; rot?: number; role?: Role }[]): void {
  for (const it of items) out.push({ key: it.key, x: it.x, y: it.y, level: it.level ?? 0, rot: it.rot ?? 0, role: it.role ?? (it.key.includes("storage") || it.key.includes("chest") || it.key === "barrel_storage" || it.key.includes("wardrobe") ? "loot" : "furniture") });
}
function fenceRect(out: Spec[], x0: number, y0: number, w: number, h: number, key: string, gateSide: string): void {
  for (let x = 0; x < w; x++) {
    const gn = gateSide === "n" && x === (w >> 1);
    const gs = gateSide === "s" && x === (w >> 1);
    out.push({ key: gn ? "fence_gate" : key, x: x0 + x + 0.5, y: y0 + 0.15, level: 0, rot: 0, role: "fence" });
    out.push({ key: gs ? "fence_gate" : key, x: x0 + x + 0.5, y: y0 + h - 0.15, level: 0, rot: 0, role: "fence" });
  }
  for (let y = 1; y < h - 1; y++) {
    const gw = gateSide === "w" && y === (h >> 1);
    const ge = gateSide === "e" && y === (h >> 1);
    out.push({ key: gw ? "fence_gate" : key, x: x0 + 0.15, y: y0 + y + 0.5, level: 0, rot: 1, role: "fence" });
    out.push({ key: ge ? "fence_gate" : key, x: x0 + w - 0.15, y: y0 + y + 0.5, level: 0, rot: 1, role: "fence" });
  }
}

interface Built { w: number; h: number; stories: number; garden: boolean; pen: boolean; pieces: Spec[] }

function house(x0: number, y0: number, w: number, h: number, stories: number, furn: readonly { key: string; x: number; y: number; level?: number; rot?: number; role?: Role }[], extraWindows?: boolean, exteriorStairs = false): Spec[] {
  const out: Spec[] = [];
  foundations(out, x0, y0, w, h);
  const win = extraWindows
    ? [{ side: "n", i: 1 }, { side: "n", i: w - 2 }, { side: "e", i: 1 }, { side: "w", i: 1 }, ...(h > 3 ? [{ side: "e", i: h - 2 }, { side: "w", i: h - 2 }] : [])]
    : [{ side: "n", i: Math.max(1, w >> 1) }, { side: "e", i: Math.max(1, h >> 1) }];
  walls(out, x0, y0, w, h, 0, "s", win, true);
  const sx = 1, sy = h - 2;
  // ADR-372: the outside stair run sits one tile west of the ground-floor door (its pillar would block the
  // doorway if it shared the door's x), climbs north onto a level-1 balcony, and enters through a level-1
  // doorway in the south wall above a plain ground-floor wall segment.
  const ex = Math.floor(w / 2) - 1;
  if (stories >= 2) {
    out.push({ key: "stairs", x: x0 + sx + 0.5, y: y0 + sy + 0.5, level: 0, rot: 0, role: "stair" });
    floors(out, x0, y0, w, h, 1, sx, sy);
    walls(out, x0, y0, w, h, 1, "s", [{ side: "n", i: w >> 1 }, { side: "e", i: h >> 1 }], exteriorStairs, exteriorStairs ? ex : undefined);
  }
  if (stories >= 3) {
    // ADR-372: the second flight sits on the tile EAST of the first flight, not on top of it — two flights
    // on one tile share one ramp line, so the upper one would shadow the way back down (see stairs.ts).
    // Its stairwell hole is the level-2 floor tile above it.
    out.push({ key: "stairs", x: x0 + sx + 1 + 0.5, y: y0 + sy + 0.5, level: 1, rot: 0, role: "stair" });
    floors(out, x0, y0, w, h, 2, sx + 1, sy);
    walls(out, x0, y0, w, h, 2, "s", [{ side: "n", i: w >> 1 }], false);
  }
  if (exteriorStairs && stories >= 2) {
    // Balcony tile B (ex, h) + stair tile A (ex, h+1), south of the house in local coords; the site height
    // grows by 2 rows for these (see buildKind). The pillar carries the balcony floor; the stairs climb
    // north (rot 0, upDir [0,-1]) from A onto B.
    out.push({ key: "foundation", x: x0 + ex + 0.5, y: y0 + h + 0.5, level: 0, rot: 0, role: "deck" });
    out.push({ key: "foundation", x: x0 + ex + 0.5, y: y0 + h + 1 + 0.5, level: 0, rot: 0, role: "deck" });
    out.push({ key: "pillar", x: x0 + ex + 0.5, y: y0 + h + 0.5, level: 0, rot: 0, role: "wall" });
    out.push({ key: "floor", x: x0 + ex + 0.5, y: y0 + h + 0.5, level: 1, rot: 0, role: "deck" });
    out.push({ key: "stairs", x: x0 + ex + 0.5, y: y0 + h + 1 + 0.5, level: 0, rot: 0, role: "stair", exterior: true });
  }
  roofs(out, x0, y0, w, h, stories);
  furnished(out, furn);
  return out;
}

function yard(out: Spec[], x0: number, y0: number, w: number, h: number, kind: "garden" | "pen"): void {
  fenceRect(out, x0, y0, w, h, "fence", kind === "pen" ? "n" : "w");
  if (kind === "garden") {
    // ADR-594: the fence ring takes the border cells, so the interior is (w-2) x (h-2). A garden_bed is 2x1: only plan it (and
    // the second row) where it fits — it was silently dropped in the 3-wide yards before; a 1-tile yard gets a flower_bed.
    // The 1x1 flower_bed goes first so a rotated yard's 2x1 beds settle around it (placeSpec re-seats a bed that overlaps).
    if (w >= 5) out.push({ key: "flower_bed", x: x0 + 3.5, y: y0 + 1.5, level: 0, rot: 0, role: "garden" });
    out.push({ key: w >= 4 ? "garden_bed" : "flower_bed", x: x0 + 1.5, y: y0 + 1.5, level: 0, rot: 0, role: "garden" });
    if (w >= 4 && h >= 4) out.push({ key: "garden_bed", x: x0 + 1.5, y: y0 + 2.6, level: 0, rot: 0, role: "garden" });
  } else {
    out.push({ key: "feeding_trough", x: x0 + 1.5, y: y0 + 1.5, level: 0, rot: 0, role: "furniture" });
  }
}

function buildKind(kind: AbandonedKindId): Built {
  if (isRealisticKind(kind)) {
    const b = realisticBuilt(realisticDef(kind).key);
    return { w: b.w, h: b.h, stories: b.stories, garden: b.garden, pen: b.pen, pieces: b.pieces.map((q) => ({ ...q })) };
  }
  const p: Spec[] = [];
  if (kind === AbandonedKind.Shed) {
    p.push(...house(0, 0, 3, 3, 1, [
      { key: "basic_storage_box", x: 1.5, y: 1.5 }, { key: "barrel_storage", x: 0.5, y: 1.5 },
    ]));
    return { w: 3, h: 3, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.HunterShack) {
    p.push(...house(0, 0, 3, 4, 1, [
      { key: "bed", x: 1.5, y: 1.0 }, { key: "basic_storage_box", x: 0.5, y: 2.5 }, { key: "campfire", x: 3.5, y: 4.5, role: "furniture" },
    ]));
    return { w: 4, h: 5, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Cabin) {
    p.push(...house(0, 0, 4, 4, 1, [
      { key: "bed", x: 1.5, y: 1.0 }, { key: "table", x: 2.5, y: 2.5 }, { key: "chair", x: 3.5, y: 2.5 },
      { key: "basic_storage_box", x: 1.5, y: 2.5 }, { key: "floor_lamp", x: 3.5, y: 1.5 },
    ]));
    return { w: 4, h: 4, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Workshop) {
    p.push(...house(0, 0, 5, 4, 1, [
      { key: "workbench", x: 1.5, y: 1.5 }, { key: "storage_box", x: 3.5, y: 1.5 }, { key: "barrel_storage", x: 3.5, y: 2.5 },
      { key: "chair", x: 1.5, y: 2.5 }, { key: "table_lamp", x: 2.5, y: 1.5 },
    ]));
    return { w: 5, h: 4, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Cottage || kind === AbandonedKind.TwoStoryCottage) {
    const stories = kind === AbandonedKind.TwoStoryCottage ? 2 : 1;
    const ext = stories >= 2 && exteriorStairsFor("two_story_cottage");
    const furn = [
      { key: "bed", x: 1.5, y: 1.0 }, { key: "table", x: 3.5, y: 2.5 }, { key: "chair", x: 3.5, y: 1.5 }, { key: "chair", x: 2.5, y: 2.5 },
      { key: "storage_box", x: 3.5, y: 3.5 }, { key: "wardrobe_rustic", x: 2.5, y: 3.5 }, { key: "floor_lamp", x: 4.5, y: 1.5 },
      { key: "fireplace", x: 2.5, y: 0.5 },
      ...(stories >= 2 ? [{ key: "bed", x: 3.5, y: 1.5, level: 1 }, { key: "chair", x: 1.5, y: 1.5, level: 1 }, { key: "basic_storage_box", x: 3.5, y: 3.5, level: 1 }] : []),
    ];
    p.push(...house(0, 0, 5, 5, stories, furn, true, ext));
    return { w: 5, h: ext ? 7 : 5, stories, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Farmhouse || kind === AbandonedKind.TwoStoryFarmhouse) {
    const stories = kind === AbandonedKind.TwoStoryFarmhouse ? 2 : 1;
    const ext = stories >= 2 && exteriorStairsFor("two_story_farmhouse");
    const furn = [
      { key: "bed", x: 1.5, y: 1.0 }, { key: "table_dining_rustic", x: 3.5, y: 2.5 }, { key: "chair_rustic", x: 2.5, y: 2.5 },
      { key: "chair_rustic", x: 4.5, y: 2.5 }, { key: "large_chest", x: 5.5, y: 1.5 }, { key: "wardrobe_rustic", x: 1.5, y: 4.5 },
      { key: "fireplace", x: 3.5, y: 0.5 }, { key: "floor_lamp", x: 6.5, y: 1.5 },
      ...(stories >= 2 ? [{ key: "bed_double_rustic", x: 2.5, y: 1.5, level: 1 }, { key: "wardrobe_rustic", x: 5.5, y: 1.5, level: 1 }] : []),
    ];
    p.push(...house(0, 0, 7, 5, stories, furn, true, ext));
    return { w: 7, h: ext ? 7 : 5, stories, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Barn) {
    p.push(...house(0, 0, 6, 4, 1, [
      { key: "feeding_trough", x: 1.5, y: 1.5 }, { key: "barrel_storage", x: 4.5, y: 1.5 }, { key: "storage_box", x: 4.5, y: 2.5 }, { key: "hay".replace("hay", "barrel_storage"), x: 1.5, y: 2.5 },
    ]));
    yard(p, 0, 5, 6, 4, "pen");
    return { w: 6, h: 9, stories: 1, garden: false, pen: true, pieces: p };
  }
  const homestead = kind === AbandonedKind.Homestead || kind === AbandonedKind.TwoStoryHomestead || kind === AbandonedKind.LargeHomestead || kind === AbandonedKind.Manor;
  if (homestead) {
    const large = kind === AbandonedKind.LargeHomestead || kind === AbandonedKind.Manor;
    const stories = kind === AbandonedKind.TwoStoryHomestead || kind === AbandonedKind.Manor ? 2 : 1;
    const hw = large ? 7 : 5, hh = large ? 6 : 5;
    const furn = [
      { key: "bed", x: 1.5, y: 1.0 }, { key: "table", x: 3.5, y: 2.5 }, { key: "chair", x: 2.5, y: 2.5 }, { key: "chair", x: 3.5, y: 1.5 },
      { key: "storage_box", x: hw - 1.5, y: hh - 1.5 }, { key: "wardrobe_rustic", x: 2.5, y: hh - 1.5 }, { key: "fireplace", x: 2.5, y: 0.5 },
      ...(stories >= 2 ? [{ key: "bed", x: 3.5, y: 1.5, level: 1 }, { key: "basic_storage_box", x: hw - 1.5, y: 1.5, level: 1 }] : []),
    ];
    p.push(...house(0, 0, hw, hh, stories, furn, true));
    const gw = large ? 5 : 4, gh = large ? 4 : 3;
    yard(p, hw + 1, 0, gw, gh, "garden");
    const pw = large ? 5 : 4, ph = large ? 4 : 3;
    yard(p, 0, hh + 1, pw, ph, "pen");
    return { w: hw + 1 + gw, h: hh + 1 + ph, stories, garden: true, pen: true, pieces: p };
  }
  if (kind === AbandonedKind.Townhouse) {
    const ext = exteriorStairsFor("townhouse");
    const furn = [
      { key: "table", x: 2.5, y: 2.5 }, { key: "chair", x: 1.5, y: 2.5 }, { key: "storage_box", x: 3.5, y: 3.5 }, { key: "fireplace", x: 2.5, y: 0.5 },
      { key: "bed", x: 1.5, y: 1.5, level: 1 }, { key: "wardrobe_rustic", x: 3.5, y: 1.5, level: 1 },
      { key: "bed", x: 2.5, y: 1.5, level: 2 }, { key: "basic_storage_box", x: 3.5, y: 3.5, level: 2 },
    ];
    p.push(...house(0, 0, 4, 5, 3, furn, true, ext));
    return { w: 4, h: ext ? 7 : 5, stories: 3, garden: false, pen: false, pieces: p };
  }
  // ADR-373: fourteen more kinds, all composed from the existing house()/yard()/furnished()
  // helpers and piece keys already in pieces.json — no new art, no new helpers. Footprints stay
  // well inside the chunk (planAbandonedChunk needs w+4 <= 32 and h+4 <= 32); the largest new
  // kind is the Stable at 6x9, same shape as the Barn.
  if (kind === AbandonedKind.Mill) {
    p.push(...house(0, 0, 6, 5, 1, [
      { key: "workbench", x: 1.5, y: 1.5 }, { key: "crop_store", x: 4.5, y: 1.5 }, { key: "stone_store", x: 4.5, y: 2.5 },
      { key: "storage_box", x: 1.5, y: 3.5 }, { key: "barrel_storage", x: 3.5, y: 1.5 },
      { key: "table", x: 2.5, y: 2.5 }, { key: "chair", x: 3.5, y: 2.5 },
    ]));
    return { w: 6, h: 5, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Schoolhouse) {
    p.push(...house(0, 0, 6, 4, 1, [
      { key: "desk_rustic", x: 1.5, y: 1.5 }, { key: "desk_rustic", x: 3.5, y: 1.5 },
      { key: "bench_rustic", x: 1.5, y: 2.5 }, { key: "bench_rustic", x: 3.5, y: 2.5 },
      { key: "bookcase_rustic", x: 5.5, y: 1.5 }, { key: "chair", x: 2.5, y: 3.5 }, { key: "table_lamp", x: 4.5, y: 3.5 },
    ]));
    return { w: 6, h: 4, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Chapel) {
    p.push(...house(0, 0, 5, 6, 1, [
      { key: "bench_rustic", x: 1.5, y: 1.5 }, { key: "bench_rustic", x: 3.5, y: 1.5 },
      { key: "bench_rustic", x: 1.5, y: 2.5 }, { key: "bench_rustic", x: 3.5, y: 2.5 },
      { key: "table", x: 2.5, y: 4.5 }, { key: "statue", x: 4.5, y: 5.5 }, { key: "storage_box", x: 1.5, y: 5.5 },
    ]));
    return { w: 5, h: 6, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.TradingPost) {
    // NOTE: market_counter is NOT used here — it carries stall.clanOnly, and validatePlacement
    // rejects stall pieces with clanOnly for the worldgen builder (NoPrivilege), so it could
    // never stamp. counter_rustic is the same shop-counter shape without stall land rules.
    p.push(...house(0, 0, 6, 5, 1, [
      { key: "counter_rustic", x: 1.5, y: 1.5 }, { key: "shelf_rustic", x: 4.5, y: 1.5 },
      { key: "stall_booth", x: 4.5, y: 3.5 }, { key: "storage_box", x: 1.5, y: 3.5 },
      { key: "large_chest", x: 2.5, y: 4.5 }, { key: "barrel_storage", x: 5.5, y: 2.5 },
      { key: "table", x: 2.5, y: 2.5 }, { key: "chair", x: 3.5, y: 2.5 },
    ]));
    return { w: 6, h: 5, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Smithy) {
    p.push(...house(0, 0, 5, 4, 1, [
      { key: "anvil", x: 1.5, y: 1.5 }, { key: "furnace", x: 3.5, y: 1.5 },
      { key: "workbench", x: 1.5, y: 2.5 }, { key: "tool_bench", x: 3.5, y: 2.5 },
      { key: "barrel_storage", x: 4.5, y: 2.5 }, { key: "storage_box", x: 1.5, y: 3.5 },
    ]));
    return { w: 5, h: 4, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Bakery) {
    p.push(...house(0, 0, 5, 4, 1, [
      { key: "clay_oven", x: 1.5, y: 1.5 }, { key: "cook_range", x: 3.5, y: 1.5 },
      { key: "pantry", x: 4.5, y: 2.5 }, { key: "kitchen_cupboard", x: 1.5, y: 2.5 },
      { key: "table", x: 2.5, y: 2.5 }, { key: "chair", x: 3.5, y: 2.5 }, { key: "storage_box", x: 4.5, y: 1.5 },
    ]));
    return { w: 5, h: 4, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Stable) {
    p.push(...house(0, 0, 6, 4, 1, [
      { key: "feeding_trough", x: 1.5, y: 1.5 }, { key: "feeding_trough", x: 4.5, y: 1.5 },
      { key: "barrel_storage", x: 1.5, y: 2.5 }, { key: "log_store", x: 4.5, y: 2.5 }, { key: "storage_box", x: 2.5, y: 3.5 },
    ]));
    yard(p, 0, 5, 6, 4, "pen");
    return { w: 6, h: 9, stories: 1, garden: false, pen: true, pieces: p };
  }
  if (kind === AbandonedKind.Watchtower) {
    p.push(...house(0, 0, 3, 3, 1, [
      { key: "bed", x: 1.5, y: 1.0 }, { key: "basic_storage_box", x: 0.5, y: 2.5 }, { key: "table", x: 2.5, y: 2.5 },
    ]));
    // The watchtower piece is ground-placed (2x2, free/layer 1), so it stands on bare ground
    // beside the hut like the HunterShack's outside campfire — no foundation pad needed.
    p.push({ key: "watchtower", x: 4.5, y: 1.5, level: 0, rot: 0, role: "furniture" });
    return { w: 6, h: 3, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Bathhouse) {
    p.push(...house(0, 0, 5, 5, 1, [
      { key: "fountain", x: 2.5, y: 2.5 }, { key: "bench_rustic", x: 1.5, y: 4.5 }, { key: "bench_rustic", x: 4.5, y: 0.5 },
      { key: "table", x: 3.5, y: 4.5 }, { key: "potted_plant", x: 4.5, y: 3.5 }, { key: "storage_box", x: 4.5, y: 2.5 },
    ]));
    yard(p, 6, 0, 3, 3, "garden");
    return { w: 9, h: 5, stories: 1, garden: true, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Inn) {
    const furn = [
      { key: "table_dining_rustic", x: 3.5, y: 2.5 }, { key: "chair_rustic", x: 2.5, y: 2.5 }, { key: "chair_rustic", x: 4.5, y: 2.5 },
      { key: "counter_rustic", x: 4.5, y: 1.5 }, { key: "cook_range", x: 1.5, y: 1.5 }, { key: "fireplace", x: 3.5, y: 0.5 },
      { key: "barrel_storage", x: 5.5, y: 3.5 },
      { key: "bed", x: 1.5, y: 1.5, level: 1 }, { key: "bed", x: 4.5, y: 1.5, level: 1 },
      { key: "wardrobe_rustic", x: 1.5, y: 3.5, level: 1 }, { key: "basic_storage_box", x: 4.5, y: 3.5, level: 1 },
    ];
    p.push(...house(0, 0, 6, 5, 2, furn, true));
    return { w: 6, h: 5, stories: 2, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Apiary) {
    p.push(...house(0, 0, 3, 3, 1, [
      { key: "bed", x: 1.5, y: 1.0 }, { key: "barrel_storage", x: 0.5, y: 2.5 }, { key: "basic_storage_box", x: 2.5, y: 2.5 },
    ]));
    yard(p, 4, 0, 5, 3, "garden");
    // Apiaries are ground-placed (free/layer 2) inside the fenced garden, clear of the beds.
    p.push({ key: "apiary", x: 8.5, y: 1.5, level: 0, rot: 0, role: "furniture" });
    p.push({ key: "apiary", x: 8.5, y: 2.5, level: 0, rot: 0, role: "furniture" });
    return { w: 9, h: 3, stories: 1, garden: true, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Granary) {
    p.push(...house(0, 0, 5, 4, 1, [
      { key: "crop_store", x: 1.5, y: 1.5 }, { key: "ore_store", x: 3.5, y: 1.5 },
      { key: "log_store", x: 1.5, y: 2.5 }, { key: "stick_store", x: 3.5, y: 2.5 },
      { key: "large_chest", x: 4.5, y: 1.5 }, { key: "storage_box", x: 4.5, y: 2.5 }, { key: "barrel_storage", x: 2.5, y: 3.5 },
    ]));
    return { w: 5, h: 4, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.FisherHut) {
    p.push(...house(0, 0, 3, 4, 1, [
      { key: "bed", x: 1.5, y: 1.0 }, { key: "basket", x: 0.5, y: 2.5 }, { key: "barrel_storage", x: 2.5, y: 2.5 },
      { key: "campfire", x: 3.5, y: 4.5, role: "furniture" },
    ]));
    return { w: 4, h: 5, stories: 1, garden: false, pen: false, pieces: p };
  }
  if (kind === AbandonedKind.Barracks) {
    p.push(...house(0, 0, 6, 4, 1, [
      { key: "bunk_bed", x: 1.5, y: 1.5 }, { key: "bunk_bed", x: 3.5, y: 1.5 }, { key: "bed", x: 5.5, y: 1.5 },
      { key: "table", x: 2.5, y: 3.5 }, { key: "chair", x: 1.5, y: 3.5 }, { key: "chair", x: 3.5, y: 3.5 },
      { key: "large_chest", x: 5.5, y: 3.5 }, { key: "storage_box", x: 4.5, y: 3.5 },
    ]));
    return { w: 6, h: 4, stories: 1, garden: false, pen: false, pieces: p };
  }
  return buildKind(AbandonedKind.Cottage);
}

function rotateBuilt(b: Built, rot: number): Built {
  if ((rot & 3) === 0) return b;
  const bw = b.w, bh = b.h;
  const pieces = b.pieces.map((s) => {
    const [x, y] = rotPoint(s.x, s.y, rot, bw, bh);
    // ADR-372: stairs keep their rotation (their up-direction rotates with the site, like furniture) —
    // a rotated site's stair run must still climb toward its landing.
    const keep = s.role === "furniture" || s.role === "loot" || s.role === "fence" || s.role === "garden" || s.role === "roof" || s.role === "stair" || s.key === "wall_corner_outer";
    return { ...s, x, y, rot: keep ? (s.rot + rot) & 3 : 0 };
  });
  const w = (rot & 1) ? bh : bw, h = (rot & 1) ? bw : bh;
  return { ...b, w, h, pieces };
}

const STONE_KINDS = new Set<number>([
  AbandonedKind.Cottage, AbandonedKind.Farmhouse, AbandonedKind.TwoStoryCottage, AbandonedKind.TwoStoryFarmhouse,
  AbandonedKind.Townhouse, AbandonedKind.Manor, AbandonedKind.LargeHomestead,
  // ADR-373: the solid public buildings read as stone too.
  AbandonedKind.Chapel, AbandonedKind.Inn, AbandonedKind.TradingPost,
]);

function extrasFor(kind: AbandonedKindId): readonly { key: string; x: number; y: number; level?: number; chance: number }[] {
  if (kind === AbandonedKind.Shed) return [{ key: "workbench", x: 1.5, y: 0.5, chance: 0.28 }];
  if (kind === AbandonedKind.HunterShack) return [{ key: "workbench", x: 1.5, y: 2.5, chance: 0.22 }, { key: "basic_storage_box", x: 2.5, y: 1.5, chance: 0.4 }];
  if (kind === AbandonedKind.Cabin) return [{ key: "wood_stove", x: 0.5, y: 2.5, chance: 0.45 }, { key: "workbench", x: 2.5, y: 0.5, chance: 0.22 }];
  if (kind === AbandonedKind.Workshop) return [{ key: "anvil", x: 0.5, y: 2.5, chance: 0.55 }, { key: "furnace", x: 4.5, y: 2.5, chance: 0.4 }];
  if (kind === AbandonedKind.Cottage || kind === AbandonedKind.TwoStoryCottage) {
    return [
      { key: "wood_stove", x: 4.5, y: 3.5, chance: 0.38 }, { key: "workbench", x: 0.5, y: 2.5, chance: 0.22 },
      ...(kind === AbandonedKind.TwoStoryCottage ? [{ key: "table_lamp", x: 4.5, y: 2.5, level: 1, chance: 0.5 }, { key: "chair", x: 2.5, y: 3.5, level: 1, chance: 0.45 }] : []),
    ];
  }
  if (kind === AbandonedKind.Farmhouse || kind === AbandonedKind.TwoStoryFarmhouse) {
    return [
      { key: "cook_range", x: 5.5, y: 3.5, chance: 0.42 }, { key: "stove_iron", x: 0.5, y: 3.5, chance: 0.3 },
      { key: "workbench", x: 5.5, y: 4.5, chance: 0.22 }, { key: "salt_barrel", x: 0.5, y: 4.5, chance: 0.4 },
    ];
  }
  if (kind === AbandonedKind.Barn) return [{ key: "workbench", x: 2.5, y: 2.5, chance: 0.25 }, { key: "salt_barrel", x: 3.5, y: 1.5, chance: 0.35 }];
  if (kind === AbandonedKind.Homestead || kind === AbandonedKind.TwoStoryHomestead) {
    return [{ key: "wood_stove", x: 4.5, y: 3.5, chance: 0.4 }, { key: "workbench", x: 0.5, y: 2.5, chance: 0.25 }, { key: "well", x: 5.5, y: 5.5, chance: 0.38 }];
  }
  if (kind === AbandonedKind.LargeHomestead || kind === AbandonedKind.Manor) {
    return [
      { key: "cook_range", x: 5.5, y: 3.5, chance: 0.5 }, { key: "workbench", x: 0.5, y: 3.5, chance: 0.28 },
      { key: "anvil", x: 6.5, y: 4.5, chance: 0.18 }, { key: "well", x: 7.5, y: 6.5, chance: 0.4 }, { key: "salt_barrel", x: 5.5, y: 5.5, chance: 0.35 },
    ];
  }
  if (kind === AbandonedKind.Townhouse) return [{ key: "stove_iron", x: 3.5, y: 1.5, chance: 0.45 }, { key: "cook_range", x: 1.5, y: 3.5, chance: 0.28 }, { key: "workbench", x: 0.5, y: 1.5, chance: 0.2 }];
  // ADR-373: one or two chance extras per new kind, same pattern (existing keys, inside the footprint).
  if (kind === AbandonedKind.Mill) return [{ key: "log_store", x: 5.5, y: 3.5, chance: 0.35 }, { key: "stone_store", x: 0.5, y: 3.5, chance: 0.3 }];
  if (kind === AbandonedKind.Schoolhouse) return [{ key: "bookcase_rustic", x: 5.5, y: 2.5, chance: 0.35 }, { key: "table_lamp", x: 0.5, y: 3.5, chance: 0.4 }];
  if (kind === AbandonedKind.Chapel) return [{ key: "candelabra", x: 2.5, y: 3.5, chance: 0.4 }, { key: "candle", x: 4.5, y: 1.5, chance: 0.35 }];
  if (kind === AbandonedKind.TradingPost) return [{ key: "salt_barrel", x: 5.5, y: 3.5, chance: 0.35 }, { key: "workbench", x: 0.5, y: 2.5, chance: 0.2 }];
  if (kind === AbandonedKind.Smithy) return [{ key: "ore_store", x: 4.5, y: 3.5, chance: 0.4 }, { key: "tool_bench", x: 0.5, y: 3.5, chance: 0.3 }];
  if (kind === AbandonedKind.Bakery) return [{ key: "wood_stove", x: 4.5, y: 3.5, chance: 0.35 }, { key: "salt_barrel", x: 0.5, y: 3.5, chance: 0.4 }];
  if (kind === AbandonedKind.Stable) return [{ key: "workbench", x: 2.5, y: 2.5, chance: 0.25 }, { key: "salt_barrel", x: 5.5, y: 2.5, chance: 0.3 }];
  if (kind === AbandonedKind.Watchtower) return [{ key: "basic_storage_box", x: 2.5, y: 1.5, chance: 0.4 }, { key: "table_lamp", x: 0.5, y: 1.5, chance: 0.3 }];
  if (kind === AbandonedKind.Bathhouse) return [{ key: "potted_plant", x: 1.5, y: 3.5, chance: 0.5 }, { key: "flower_box", x: 4.5, y: 1.5, chance: 0.35 }];
  if (kind === AbandonedKind.Inn) return [{ key: "table_lamp", x: 5.5, y: 2.5, level: 1, chance: 0.5 }, { key: "chair_rustic", x: 2.5, y: 3.5, level: 1, chance: 0.4 }];
  if (kind === AbandonedKind.Apiary) return [{ key: "herb_planter", x: 7.5, y: 2.5, chance: 0.5 }];
  if (kind === AbandonedKind.Granary) return [{ key: "barrel_storage", x: 0.5, y: 3.5, chance: 0.4 }, { key: "salt_barrel", x: 2.5, y: 3.5, chance: 0.3 }];
  if (kind === AbandonedKind.FisherHut) return [{ key: "log_store", x: 2.5, y: 1.5, chance: 0.4 }, { key: "basket", x: 1.5, y: 2.5, chance: 0.5 }];
  if (kind === AbandonedKind.Barracks) return [{ key: "storage_box", x: 5.5, y: 2.5, chance: 0.4 }, { key: "table", x: 4.5, y: 3.5, chance: 0.3 }];
  return [];
}
function extraRole(key: string): Role {
  return key.includes("storage") || key.includes("chest") || key === "barrel_storage" || key.includes("wardrobe") || key === "salt_barrel" ? "loot" : "furniture";
}

/** ADR-311: roof style weights [flat, eaves, gable, hip_gable] by kind — light huts lean flat/gable, homes lean eaves/hip. */
function roofWeights(kind: AbandonedKindId): readonly number[] {
  switch (kind) {
    case AbandonedKind.Shed: case AbandonedKind.HunterShack: return [0.4, 0, 0.45, 0.15];
    case AbandonedKind.Workshop: case AbandonedKind.Barn: return [0.25, 0.1, 0.45, 0.2];
    case AbandonedKind.Cabin: return [0.15, 0.15, 0.4, 0.3];
    case AbandonedKind.Townhouse: return [0.3, 0.4, 0.05, 0.25];
    // ADR-373: civic buildings lean gable, the mill and stable read as barns.
    case AbandonedKind.Chapel: case AbandonedKind.Schoolhouse: return [0.05, 0.15, 0.5, 0.3];
    case AbandonedKind.Mill: case AbandonedKind.Stable: return [0.25, 0.1, 0.45, 0.2];
    case AbandonedKind.TwoStoryCottage: case AbandonedKind.TwoStoryFarmhouse: case AbandonedKind.TwoStoryHomestead: case AbandonedKind.Manor: case AbandonedKind.Inn:
      return [0.1, 0.4, 0.2, 0.3];
    default: return [0.1, 0.35, 0.25, 0.3];
  }
}
function pickRoofStyle(kind: AbandonedKindId, rand: () => number): RoofStyleId {
  const ws = roofWeights(kind); let r = rand() * ws.reduce((a, b) => a + b, 0);
  for (let i = 0; i < ws.length; i++) { r -= ws[i]!; if (r < 0 && ws[i]! > 0) return i as RoofStyleId; }
  return RoofStyle.Flat;
}
/**
 * ADR-311: restyle the flat top-story roof tiles in place (same count and order, so the main plan stream is untouched).
 * Rotations follow the roof art (assets/tools/buildings2.py roof_d): eave direction for rot 0..3 is S, W, N, E;
 * a corner's eaves are rot and rot+3; a hip's eave end is rot+3; a gable ridge runs E-W at rot 0 and N-S at rot 1.
 */
function styleRoof(pieces: Spec[], style: RoofStyleId, rand: () => number): boolean {
  const roofs = pieces.filter((s) => s.role === "roof"); if (roofs.length === 0) return false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of roofs) { x0 = Math.min(x0, Math.floor(s.x)); y0 = Math.min(y0, Math.floor(s.y)); x1 = Math.max(x1, Math.floor(s.x)); y1 = Math.max(y1, Math.floor(s.y)); }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const ew = w > h || (w === h && rand() < 0.5); // ridge axis along the long side
  for (const s of roofs) {
    const i = Math.floor(s.x) - x0, j = Math.floor(s.y) - y0;
    if (style === RoofStyle.Eaves && w >= 3 && h >= 3) {
      const n = j === 0, so = j === h - 1, we = i === 0, ea = i === w - 1;
      if (n && we) { s.key = "roof_corner"; s.rot = 2; } else if (n && ea) { s.key = "roof_corner"; s.rot = 3; }
      else if (so && ea) { s.key = "roof_corner"; s.rot = 0; } else if (so && we) { s.key = "roof_corner"; s.rot = 1; }
      else if (n) { s.key = "roof_slope"; s.rot = 2; } else if (so) { s.key = "roof_slope"; s.rot = 0; }
      else if (we) { s.key = "roof_slope"; s.rot = 1; } else if (ea) { s.key = "roof_slope"; s.rot = 3; }
      else { s.key = "roof_flat"; s.rot = 0; }
    } else if (style === RoofStyle.Gable || style === RoofStyle.HipGable) {
      const along = ew ? i : j, len = ew ? w : h;
      s.key = "roof_gable"; s.rot = ew ? 0 : 1;
      if (style === RoofStyle.HipGable && len >= 3 && along === 0) { s.key = "roof_hip"; s.rot = ew ? 2 : 3; }
      else if (style === RoofStyle.HipGable && len >= 3 && along === len - 1) { s.key = "roof_hip"; s.rot = ew ? 0 : 1; }
    } else if (style === RoofStyle.Gambrel) { s.key = "roof_gambrel"; s.rot = ew ? 0 : 1; } // ADR-398: ridge along the long side
    else if (style === RoofStyle.Shed) { s.key = "roof_shed"; s.rot = ew ? 0 : 1; } // one pitch, falling across the long side (S / W)
    else if (style === RoofStyle.Cottage) { s.key = "roof_cottage"; s.rot = 0; }
    else { s.key = "roof_flat"; s.rot = 0; }
  }
  const hearth = pieces.find((s) => s.key === "fireplace");
  if (!hearth || (style !== RoofStyle.Flat && style !== RoofStyle.Eaves) || w < 3 || h < 3 || rand() >= 0.65) return false;
  const ci = Math.min(w - 2, Math.max(1, Math.floor(hearth.x) - x0)), cj = Math.min(h - 2, Math.max(1, Math.floor(hearth.y) - y0));
  const cell = roofs.find((s) => Math.floor(s.x) - x0 === ci && Math.floor(s.y) - y0 === cj);
  if (!cell) return false;
  cell.key = "roof_chimney"; cell.rot = 0;
  return true;
}

export interface AbandonedOpts {
  kind?: AbandonedKindId; rot?: number; ruin?: number; tier?: number; roof?: RoofStyleId;
  /** ADR-595: only finish a stamp a restart cut off (a stored chunk never gets a NEW settlement site). */
  resumeOnly?: boolean;
}

/** ADR-614: the most of a floor's interior that furniture + storage may cover. Small ruins were
 *  furnished from the same templates as large ones, leaving no room to move inside. */
export const FURNISH_FLOOR_CAP = 0.5;
/** ADR-614: furniture a site always keeps — sleeping, cooking, crafting, heating, real storage,
 *  work surfaces, dining tables, landmarks, plumbed pieces and animal care are the site's
 *  function and identity; only movable clutter (chairs, stools, side/coffee tables, sofas,
 *  benches, planters, decor crates...) is ever thinned. A 1-slot container is a lamp's fuel
 *  slot, not storage. */
function furnishKeep(key: string, def: PieceDef | undefined): boolean {
  if (key === "bed" || key.startsWith("bed_") || key === "bunk_bed" || key === "bedroll" || key === "campfire" || key === "feeding_trough") return true;
  if (key.startsWith("desk_") || key.startsWith("statue") || key.startsWith("table_dining_") || key === "fountain" || key === "tool_bench") return true;
  return !!def && (def.station !== 0 || def.heat > 0 || def.container >= 4);
}
/**
 * ADR-614: scale a site's furnishing to its size. Per floor level, when furniture + loot pieces
 * cover more than FURNISH_FLOOR_CAP of the interior tiles, decorative furniture-role pieces are
 * dropped (smallest footprint first, seeded tie-break) until the floor is at the cap. Beds,
 * campfires, stations, containers and loot are never dropped, the piece order is preserved (the
 * ADR-301 loot stream consumes rolls in loot order, which thinning cannot disturb), and a floor
 * already under the cap — every large site — comes out byte-identical.
 */
export function thinFurnishings(pieces: readonly PlannedPiece[], w: number, h: number, seed: number, originX: number, originY: number): PlannedPiece[] {
  const iw = w - 2, ih = h - 2;
  if (iw < 1 || ih < 1) return [...pieces];
  const cap = Math.ceil(iw * ih * FURNISH_FLOOR_CAP);
  const defs = defaultDefs();
  const areaOf = (p: PlannedPiece): number => { const d = defs.pieces.get(defs.pieceId(p.key)); const f = d?.footprint; return f ? f.w * f.h : 1; };
  // Only pieces inside the walls count: realistic sites carry yards (paths, hedges, lamps)
  // under the same furniture role, and yard dressing must not cost a room its chairs. The
  // per-level wall bounding box is the interior; a level with no walls counts everything.
  const wallBox = new Map<number, { x0: number; y0: number; x1: number; y1: number }>();
  for (const p of pieces) if (p.role === "wall") {
    const tx = Math.floor(p.x), ty = Math.floor(p.y); const b = wallBox.get(p.level);
    if (b) { b.x0 = Math.min(b.x0, tx); b.y0 = Math.min(b.y0, ty); b.x1 = Math.max(b.x1, tx); b.y1 = Math.max(b.y1, ty); }
    else wallBox.set(p.level, { x0: tx, y0: ty, x1: tx, y1: ty });
  }
  const interior = (p: PlannedPiece): boolean => { const b = wallBox.get(p.level); if (!b) return true; const tx = Math.floor(p.x), ty = Math.floor(p.y); return tx >= b.x0 && tx <= b.x1 && ty >= b.y0 && ty <= b.y1; };
  // Layer-3 pieces sit on surfaces and walls (lamps, baskets, small decor): they take no floor
  // and block nobody (ADR-615 leaves them non-solid), so they neither count nor are thinned.
  const floorPiece = (p: PlannedPiece): boolean => (defs.pieces.get(defs.pieceId(p.key))?.layer ?? 2) <= 2;
  const byLevel = new Map<number, PlannedPiece[]>();
  for (const p of pieces) if ((p.role === "furniture" || p.role === "loot") && interior(p) && floorPiece(p)) { const g = byLevel.get(p.level); if (g) g.push(p); else byLevel.set(p.level, [p]); }
  const drop = new Set<PlannedPiece>();
  for (const group of byLevel.values()) {
    let occupied = 0; for (const p of group) occupied += areaOf(p);
    if (occupied <= cap) continue;
    const candidates = group.filter((p) => p.role === "furniture" && !furnishKeep(p.key, defs.pieces.get(defs.pieceId(p.key))));
    const order = new Map<PlannedPiece, number>(); pieces.forEach((p, i) => order.set(p, i));
    candidates.sort((a, b) => (areaOf(a) - areaOf(b)) || (hashU32(seed >>> 0, originX, originY, order.get(a)!) - hashU32(seed >>> 0, originX, originY, order.get(b)!)));
    for (const c of candidates) { if (occupied <= cap) break; drop.add(c); occupied -= areaOf(c); }
  }
  return drop.size ? pieces.filter((p) => !drop.has(p)) : [...pieces];
}
/** ADR-630: facing in quarter turns — the realistic furnisher's convention (realistic.ts furnish):
 *  a piece backed against the north wall takes rot 2, east 3, south 0, west 1; the front of a piece
 *  at rot q faces (0,-1) / (+1,0) / (0,+1) / (-1,0) for q = 0 / 1 / 2 / 3. */
const WALL_FACE: Readonly<Record<string, number>> = { n: 2, e: 3, s: 0, w: 1 };
const FACE_VEC: readonly (readonly [number, number])[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];

/**
 * ADR-630: arrange a planned site's furnishings so the inside of a ruin is always walkable.
 * The realistic furnisher already seats its rooms this way (keep-tiles + a connectivity check per
 * placement); the hand-authored templates never had the guarantee — a bed could land in the
 * doorway or a sofa wall off half a cabin. Per floor level, working in plan space (deck tiles are
 * the floor, door and stair tiles are the entries):
 *  - no solid furnishing covers a door tile, a stair tile, or the floor tile just inside a door;
 *  - every floor tile stays reachable from an entry (BFS) — a piece that breaks this is
 *    re-seated against a wall (rotated to face the room, long pieces along the wall, mirroring
 *    the realistic furnisher), and a decorative piece that fits nowhere legal is dropped
 *    (keeps and loot are never dropped — they move or stay);
 *  - with `nudgeToWalls` (template sites), a loose decorative piece with a legal wall seat
 *    nearby takes it, so rooms read as furnished around their edges;
 *  - a chair directly beside a table is rotated to face it.
 * Deterministic (fixed candidate order, no rng), piece order preserved (the loot stream is safe),
 * and a compliant plan comes out byte-identical.
 */
export function arrangeFurnishings(pieces: readonly PlannedPiece[], opts: { nudgeToWalls?: boolean } = {}): PlannedPiece[] {
  const defs = defaultDefs();
  const out = pieces.map((p) => ({ ...p }));
  const defOf = (p: PlannedPiece) => defs.pieces.get(defs.pieceId(p.key));
  const K = (x: number, y: number): string => `${x},${y}`;
  const parse = (k: string): [number, number] => { const i = k.indexOf(","); return [Number(k.slice(0, i)), Number(k.slice(i + 1))]; };
  const quartersOf = (p: PlannedPiece): number => { const d = defOf(p); return d ? gridRot(d, p.rot) & 3 : p.rot & 3; };
  const rotForQuarters = (p: PlannedPiece, q: number): number => {
    const d = defOf(p); if (!d) return q;
    const steps = d.rotSteps || defs.building.freeRotSteps || 4;
    return d.placement === Placement.Free ? Math.round(q * steps / 4) % steps : q;
  };
  // Footprints follow the game's own anchor rule (anchorFor): a piece's stored position is the
  // CENTRE of its footprint, so a 2×2 bed authored at (3,6) covers (2,5)..(3,6), not (3,6)..(4,7).
  // When an anchor is supplied it is used verbatim (the tiles footprintTiles would return for it).
  const tilesOf = (p: PlannedPiece, quarters = quartersOf(p), ax?: number, ay?: number): [number, number][] => {
    const d = defOf(p);
    const [tx, ty] = ax !== undefined && ay !== undefined ? [ax, ay] : d ? anchorFor(d, p.x, p.y, quarters) : [Math.floor(p.x), Math.floor(p.y)];
    const [w, h] = d ? rotatedSize(d, quarters) : [1, 1];
    const tiles: [number, number][] = [];
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) tiles.push([tx + i, ty + j]);
    return tiles;
  };
  /** The stored position whose footprint anchor is exactly (ax, ay) at the given quarters. */
  const posForAnchor = (p: PlannedPiece, quarters: number, ax: number, ay: number): [number, number] => {
    const d = defOf(p); const [w, h] = d ? rotatedSize(d, quarters) : [1, 1];
    return [ax + w / 2, ay + h / 2];
  };
  const solidFurnishing = (p: PlannedPiece): boolean => {
    if (p.role !== "furniture" && p.role !== "loot") return false;
    const d = defOf(p); return !!d && (d.layer ?? 2) <= 2 && d.solid !== false;
  };
  const faceRotQuarters = (p: PlannedPiece, side: string): number => {
    const f = defOf(p)?.footprint ?? { w: 1, h: 1 };
    const face = WALL_FACE[side]!;
    if (f.w === f.h) return face;
    const along = face === 1 || face === 3 ? 1 : 0; // the realistic furnisher's along-the-wall rule
    return along === 0 ? (f.w >= f.h ? face & 2 : (face & 2) + 1) : (f.w >= f.h ? 1 + (face & 2) : face & 2);
  };

  const dropped = new Set<PlannedPiece>();
  for (const level of [...new Set(out.map((p) => p.level))].sort((a, b) => a - b)) {
    const at = out.filter((p) => p.level === level);
    // Walls in both site families stand on tile EDGES (template edgeAim puts them on the boundary
    // line; realistic walls on edge midpoints), so they never consume a floor tile — they define
    // edges. A wall piece at a tile centre is a pillar/post: that tile is permanently blocked.
    const floorAll = new Set<string>(), edges = new Set<string>(), pillars = new Set<string>(), stairs = new Set<string>();
    const edgeOf = (p: PlannedPiece): void => {
      const tx = Math.floor(p.x), ty = Math.floor(p.y), fx = p.x - tx, fy = p.y - ty;
      let added = false;
      if (fx < 0.4) { edges.add(`E:${K(tx - 1, ty)}`); added = true; }
      if (fx > 0.6) { edges.add(`E:${K(tx, ty)}`); added = true; }
      if (fy < 0.4) { edges.add(`N:${K(tx, ty)}`); added = true; }
      if (fy > 0.6) { edges.add(`N:${K(tx, ty + 1)}`); added = true; }
      if (!added) pillars.add(K(tx, ty));
    };
    for (const p of at) {
      const tx = Math.floor(p.x), ty = Math.floor(p.y);
      if (p.role === "deck") floorAll.add(K(tx, ty));
      else if (p.role === "wall") edgeOf(p);
      else if (p.role === "stair") stairs.add(K(tx, ty));
    }
    for (const s of stairs) floorAll.add(s);
    for (const pl of pillars) floorAll.delete(pl);
    if (floorAll.size === 0) continue;
    // Connected floor regions (a multi-block site's buildings are separate regions; rooms of one
    // building connect through their door edges): the access guarantee is per region — a region
    // is judged only by its own doors and stairs, and a region with no entry is left as authored.
    const regions: Set<string>[] = [];
    { const left = new Set(floorAll);
      while (left.size) {
        const first = left.values().next().value as string; const reg = new Set<string>([first]); left.delete(first); const q = [first];
        while (q.length) { const [x, y] = parse(q.pop()!); for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) { const k = K(nx, ny); if (!left.has(k)) continue; left.delete(k); reg.add(k); q.push(k); } }
        regions.push(reg);
      } }
    for (const floor of regions) {
    // Entries: the floor tiles on both sides of every door edge, plus stair tiles and their
    // neighbours (you arrive from the flight). A door whose position yields no clean edge falls
    // back to its own tile + neighbours.
    const entries = new Set<string>();
    const addEntry = (x: number, y: number): void => { const k = K(x, y); if (floor.has(k)) entries.add(k); };
    for (const p of at) {
      if (p.role !== "opening" || !p.key.startsWith("door")) continue;
      const tx = Math.floor(p.x), ty = Math.floor(p.y), fx = p.x - tx, fy = p.y - ty;
      let sided = false;
      if (fx < 0.4) { addEntry(tx - 1, ty); addEntry(tx, ty); sided = true; }
      if (fx > 0.6) { addEntry(tx, ty); addEntry(tx + 1, ty); sided = true; }
      if (fy < 0.4) { addEntry(tx, ty - 1); addEntry(tx, ty); sided = true; }
      if (fy > 0.6) { addEntry(tx, ty); addEntry(tx, ty + 1); sided = true; }
      if (!sided) { addEntry(tx, ty); addEntry(tx + 1, ty); addEntry(tx - 1, ty); addEntry(tx, ty + 1); addEntry(tx, ty - 1); }
    }
    for (const s of stairs) { const [x, y] = parse(s); entries.add(s); addEntry(x + 1, y); addEntry(x - 1, y); addEntry(x, y + 1); addEntry(x, y - 1); }
    if (entries.size === 0) continue; // a region with no door and no stair has no access to protect
    const solids = at.filter((p) => { if (!solidFurnishing(p)) return false; const d = defOf(p); const [ax0, ay0] = d ? anchorFor(d, p.x, p.y, quartersOf(p)) : [Math.floor(p.x), Math.floor(p.y)]; return floor.has(K(ax0, ay0)); });
    if (solids.length === 0) continue;
    const tilesMap = new Map<PlannedPiece, [number, number][]>();
    const refresh = (): void => { tilesMap.clear(); for (const p of solids) if (!dropped.has(p)) tilesMap.set(p, tilesOf(p)); };
    refresh();
    const reachable = (exclude?: PlannedPiece): Set<string> => {
      const b = new Set<string>();
      for (const p of solids) { if (p === exclude || dropped.has(p)) continue; for (const [x, y] of tilesMap.get(p) ?? []) b.add(K(x, y)); }
      const seen = new Set<string>(); const q: [number, number][] = [];
      for (const e of entries) if (!b.has(e) && floor.has(e)) { seen.add(e); q.push(parse(e)); }
      while (q.length) { const [x, y] = q.pop()!; for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) { const k = K(nx, ny); if (seen.has(k) || b.has(k) || !floor.has(k)) continue; seen.add(k); q.push([nx, ny]); } }
      return seen;
    };
    // The invariant: every floor tile NOT under a solid furnishing is reachable (you cannot stand
    // on the bed's own tiles, and you never need to).
    const allReached = (seen: Set<string>): boolean => {
      const b = new Set<string>();
      for (const p of solids) if (!dropped.has(p)) for (const [x, y] of tilesMap.get(p) ?? []) b.add(K(x, y));
      for (const t of floor) if (!seen.has(t) && !b.has(t)) return false;
      return true;
    };
    const wallSideAt = (x: number, y: number): string | undefined =>
      edges.has(`N:${K(x, y)}`) || !floor.has(K(x, y - 1)) ? "n" : edges.has(`N:${K(x, y + 1)}`) || !floor.has(K(x, y + 1)) ? "s" : edges.has(`E:${K(x - 1, y)}`) || !floor.has(K(x - 1, y)) ? "w" : edges.has(`E:${K(x, y)}`) || !floor.has(K(x + 1, y)) ? "e" : undefined;
    /** Try to re-seat `p` on a wall-adjacent floor tile (nearest first). With maxDist, only seats
     *  within that Chebyshev distance of the current anchor count (the wall nudge). */
    // Access is measured in unreachable OPEN tiles, not raw reachable count: two pieces authored
    // onto the same tile share one blocked tile, so a reachable-count rule would refuse to move
    // either off the overlap (un-overlapping "loses" the shared tile). Stranding another open
    // tile is what a move must never do; freeing one is what a repair move must do (minGain = 1).
    const unreachedOpen = (): number => {
      const seen = reachable();
      const b = new Set<string>();
      for (const p of solids) if (!dropped.has(p)) for (const [x, y] of tilesMap.get(p) ?? []) b.add(K(x, y));
      let n = 0; for (const t of floor) if (!seen.has(t) && !b.has(t)) n++;
      return n;
    };
    const overlapsAny = (p: PlannedPiece): boolean => {
      const mine = new Set((tilesMap.get(p) ?? []).map(([x, y]) => K(x, y)));
      for (const q of solids) { if (q === p || dropped.has(q)) continue; for (const [x, y] of tilesMap.get(q) ?? []) if (mine.has(K(x, y))) return true; }
      return false;
    };
    const relocate = (p: PlannedPiece, maxDist = Infinity, minGain = 0): boolean => {
      const d0 = defOf(p); const [curAx, curAy] = d0 ? anchorFor(d0, p.x, p.y, quartersOf(p)) : [Math.floor(p.x), Math.floor(p.y)];
      const others = new Set<string>();
      for (const q of solids) { if (q === p || dropped.has(q)) continue; for (const [x, y] of tilesMap.get(q) ?? []) others.add(K(x, y)); }
      const curU = unreachedOpen();
      const anchors: { ax: number; ay: number; d: number }[] = [];
      for (const t of floor) { const [x, y] = parse(t); const d = Math.max(Math.abs(x - curAx), Math.abs(y - curAy)); if (d <= maxDist) anchors.push({ ax: x, ay: y, d }); }
      anchors.sort((a, b) => a.d - b.d || a.ay - b.ay || a.ax - b.ax);
      for (const { ax, ay } of anchors) {
        if (ax === curAx && ay === curAy) continue;
        const side = wallSideAt(ax, ay);
        if (maxDist !== Infinity && side === undefined) continue; // the nudge only moves pieces TO walls
        const q0 = quartersOf(p);
        const rots = [...new Set([side !== undefined ? faceRotQuarters(p, side) : q0, q0, (q0 + 2) % 4, (q0 + 1) % 4, (q0 + 3) % 4])];
        for (const q of rots) {
          const tiles = tilesOf(p, q, ax, ay);
          if (!tiles.every(([x, y]) => floor.has(K(x, y)))) continue;
          if (tiles.some(([x, y]) => { const k = K(x, y); return stairs.has(k) || entries.has(k) || others.has(k); })) continue;
          const saved = tilesMap.get(p); tilesMap.set(p, tiles);
          const u = unreachedOpen();
          if (saved) tilesMap.set(p, saved); else tilesMap.delete(p);
          if (u > curU - minGain) continue; // a move may never strand another open tile (minGain = 1 must free one)
          const [nx, ny] = posForAnchor(p, q, ax, ay); p.x = nx; p.y = ny; p.rot = rotForQuarters(p, q); tilesMap.set(p, tiles);
          return true;
        }
      }
      return false;
    };
    // Repair: restore full reachability, moving (or, for decoration only, dropping) blockers.
    // A move only counts as progress when it clears a defect (a piece covering a door/stair tile
    // or overlapping another piece), strictly frees a stranded open tile, or — for joint
    // blockers, whose partner still seals the gap — shuffles a piece whose absence would help
    // (each piece may shuffle once, so nothing ping-pongs).
    const stuck = new Set<PlannedPiece>();
    const shuffled = new Set<PlannedPiece>();
    const coversAny = (p: PlannedPiece): boolean => (tilesMap.get(p) ?? []).some(([x, y]) => { const k = K(x, y); return entries.has(k) || stairs.has(k); });
    const uWithout = (excl: PlannedPiece): number => {
      const seenE = reachable(excl);
      const b = new Set<string>();
      for (const p of solids) { if (p === excl || dropped.has(p)) continue; for (const [x, y] of tilesMap.get(p) ?? []) b.add(K(x, y)); }
      let n = 0; for (const t of floor) if (!seenE.has(t) && !b.has(t)) n++;
      return n;
    };
    for (let iter = 0; iter < solids.length + 2; iter++) {
      refresh();
      const seen = reachable();
      if (allReached(seen) && !solids.some((p) => !dropped.has(p) && (coversAny(p) || overlapsAny(p)))) break;
      const uNow = unreachedOpen();
      const blockedNow = new Set<string>();
      for (const p of solids) if (!dropped.has(p)) for (const [x, y] of tilesMap.get(p) ?? []) blockedNow.add(K(x, y));
      const unreached = new Set([...floor].filter((t) => !seen.has(t) && !blockedNow.has(t)));
      const cands = solids.filter((p) => !stuck.has(p) && !dropped.has(p)).map((p) => {
        const tiles = tilesMap.get(p) ?? [];
        const covers = tiles.some(([x, y]) => { const k = K(x, y); return entries.has(k) || stairs.has(k); });
        const grows = uWithout(p) < uNow;
        const touches = tiles.some(([x, y]) => ([[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const).some(([nx, ny]) => unreached.has(K(nx, ny))));
        return { p, score: (covers ? 0 : 4) + (grows ? 0 : 2) + (touches ? 0 : 1) };
      }).sort((a, b) => a.score - b.score);
      if (cands.length === 0) break;
      let progressed = false;
      for (const { p } of cands) if ((coversAny(p) || overlapsAny(p)) && relocate(p)) { progressed = true; break; } // clear defects first
      if (!progressed) for (const { p } of cands) if (relocate(p, Infinity, 1)) { progressed = true; break; } // free a stranded tile
      if (!progressed) for (const { p } of cands) { // joint blockers: one sideways shuffle each
        if (shuffled.has(p) || uWithout(p) >= uNow) continue;
        if (relocate(p)) { shuffled.add(p); progressed = true; break; }
      }
      if (!progressed) {
        const dropCand = cands.find(({ p }) => p.role === "furniture" && !furnishKeep(p.key, defOf(p)));
        if (dropCand) { dropped.add(dropCand.p); progressed = true; }
      }
      if (!progressed) { for (const { p } of cands) stuck.add(p); break; }
    }
    // Chairs sit AT tables: a piece beside one is seated, not loose (the nudge below skips it).
    refresh();
    const tableTiles = new Map<string, PlannedPiece>();
    for (const p of solids) if (!dropped.has(p) && p.key.startsWith("table") && !p.key.includes("lamp")) for (const [x, y] of tilesMap.get(p) ?? []) tableTiles.set(K(x, y), p);
    const besideTable = (p: PlannedPiece): boolean => (tilesMap.get(p) ?? []).some(([x, y]) => ([[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const).some(([nx, ny]) => tableTiles.has(K(nx, ny))));
    // Wall nudge (template sites): a loose decorative piece with a legal wall seat nearby takes it.
    if (opts.nudgeToWalls && allReached(reachable())) {
      refresh();
      for (const p of solids) {
        if (dropped.has(p) || p.role !== "furniture" || furnishKeep(p.key, defOf(p))) continue;
        if (p.key.startsWith("table")) continue; // tables anchor their seating group — they stay mid-room
        const tiles = tilesMap.get(p) ?? [];
        if (tiles.some(([x, y]) => wallSideAt(x, y) !== undefined)) continue; // already against a wall
        if (besideTable(p)) continue; // seated at a table
        relocate(p, 3);
        refresh();
      }
    }
    // Chairs face the table they sit beside.
    refresh();
    for (const p of solids) if (!dropped.has(p) && p.key.startsWith("table") && !p.key.includes("lamp")) for (const [x, y] of tilesMap.get(p) ?? []) tableTiles.set(K(x, y), p);
    for (const p of solids) {
      if (dropped.has(p) || !p.key.includes("chair")) continue;
      const tiles = tilesMap.get(p) ?? [];
      if (tiles.length !== 1) continue;
      const [cx, cy] = tiles[0]!;
      for (let q = 0; q < 4; q++) {
        const [dx, dy] = FACE_VEC[q]!;
        if (!tableTiles.has(K(cx + dx, cy + dy))) continue;
        if (quartersOf(p) !== q) p.rot = rotForQuarters(p, q);
        break;
      }
    }
    } // regions
  }
  return dropped.size ? out.filter((p) => !dropped.has(p)) : out;
}

export function planAbandonedSite(seed: number, originX: number, originY: number, opts: AbandonedOpts = {}): PlannedSite {
  const rand = rng(hashU32(seed >>> 0, originX, originY, 0xA5B30001));
  const kind = opts.kind ?? pickKind(rand);
  const rot = opts.rot ?? (rand() * 4 | 0);
  const built0 = buildKind(kind);
  if (isRealisticKind(kind)) return planRealisticSite(seed, originX, originY, kind, rot, built0, rand, opts);
  const extraRand = rng(hashU32(seed >>> 0, originX, originY, 0x57A70001));
  for (const ex of extrasFor(kind)) {
    // ADR-372: a random extra never lands on a stair tile (a cook_range used to spawn on the townhouse
    // flight) or on the tile its second flight climbs from — the flight must stay walkable.
    const onStair = built0.pieces.some((s) => s.role === "stair" && (ex.level ?? 0) === s.level
      && Math.floor(s.x) === Math.floor(ex.x) && Math.floor(s.y) === Math.floor(ex.y));
    if (!onStair && extraRand() < ex.chance) built0.pieces.push({ key: ex.key, x: ex.x, y: ex.y, level: ex.level ?? 0, rot: 0, role: extraRole(ex.key) });
  }
  const roofRand = rng(hashU32(seed >>> 0, originX, originY, 0x2F0F0311)); // ADR-311: own stream
  const form = opts.roof === undefined ? roofFormStyle(kind) : undefined;
  const picked = opts.roof ?? pickRoofStyle(kind, roofRand); // drawn exactly as before, so the roof stream is unchanged by ADR-398 forms
  const roofStyle = form ?? picked;
  const chimney = styleRoof(built0.pieces, roofStyle, roofRand);
  const built = rotateBuilt(built0, rot);
  const ruin = opts.ruin ?? (0.18 + rand() * 0.62);
  const tier = opts.tier ?? (STONE_KINDS.has(kind) && rand() < 0.35 ? 2 : 1);
  // ADR-594: abandoned structures spawn fully formed — every planned piece is placed at full HP (damage stage 0).
  // The old ruin-scaled omission / HP / broken-stair rolls are gone; `ruin` stays on the plan only as the seeded
  // value the chunk planner and the survey map already carry (it no longer changes a single piece).
  const pieces: PlannedPiece[] = arrangeFurnishings(thinFurnishings(built.pieces.map((s) => ({ ...s, x: originX + s.x, y: originY + s.y, tier: s.tier ?? tier, omit: false, hpFrac: 1 })), built.w, built.h, seed, originX, originY), { nudgeToWalls: true }); // ADR-630
  return {
    kind, kindKey: ABANDONED_KIND_KEYS[kind] ?? "cottage", originX, originY,
    width: built.w, height: built.h, stories: built.stories, rot, ruin, tier,
    garden: built.garden, pen: built.pen, pieces, roofStyle, chimney,
  };
}

const ROOF_OF: Record<RoofKind, RoofStyleId> = { flat: RoofStyle.Flat, eaves: RoofStyle.Eaves, gable: RoofStyle.Gable, hip: RoofStyle.HipGable, gambrel: RoofStyle.Gambrel, shed: RoofStyle.Shed };

/**
 * ADR-595: a realistic kind's plan. Its layout already carries its own roofs (styled per block), windows, doors and
 * furnishings, so there are no random extras or roof restyle; specs carry quarter turns, converted here (after the site
 * rotation) to each free piece's own rotation steps so a 2x1 piece keeps its footprint along its wall in every rotation.
 */
function planRealisticSite(seed: number, originX: number, originY: number, kind: AbandonedKindId, rot: number, built0: Built, rand: () => number, opts: AbandonedOpts): PlannedSite {
  const def = realisticDef(kind);
  const built = rotateBuilt(built0, rot);
  const ruin = opts.ruin ?? (0.18 + rand() * 0.62);
  // The material is part of the design: a steel-framed warehouse or a stone lighthouse is never built below its tier.
  const tier = Math.max(opts.tier ?? def.tier, def.tier);
  const pieces: PlannedPiece[] = arrangeFurnishings(thinFurnishings(built.pieces.map((s) => {
    const free = s.role === "furniture" || s.role === "loot" || s.role === "garden" || s.role === "fence";
    return { ...s, rot: free ? quarterToSteps(s.key, s.rot) : s.rot, x: originX + s.x, y: originY + s.y, tier, omit: false, hpFrac: 1 };
  }), built.w, built.h, seed, originX, originY)); // ADR-630: access guarantee + chair facing (the furnisher already wall-seats, so no nudge)
  return {
    kind, kindKey: def.key, originX, originY, width: built.w, height: built.h, stories: built.stories, rot, ruin, tier,
    garden: built.garden, pen: built.pen, pieces, roofStyle: ROOF_OF[def.roof], chimney: false,
  };
}

function siteExistsAt(world: World, ox: number, oy: number): boolean {
  if (!world.isRegistered(AbandonedSite)) return false;
  for (const e of world.query([AbandonedSite])) {
    if (world.getField(e, AbandonedSite, "originX") === ox && world.getField(e, AbandonedSite, "originY") === oy) return true;
  }
  return false;
}

function footprintBusy(world: World, ox: number, oy: number, w: number, h: number): boolean {
  if (!world.isRegistered(BuildPiece)) return false;
  for (const e of world.query([BuildPiece, Transform])) {
    const x = world.getField(e, Transform, "x")!, y = world.getField(e, Transform, "y")!;
    if (x >= ox - 0.05 && x < ox + w + 0.05 && y >= oy - 0.05 && y < oy + h + 0.05) return true;
  }
  return false;
}

/**
 * ADR-384: height spread (hi - lo) over the footprint, capped at `cap + 1` so the scan stops
 * as soon as the spread is known to exceed the cap. Returns undefined when the footprint
 * fails the terrain gate outright (water, unbuildable, unloaded, missing tile). No terrain
 * view: 0 — a world without terrain passes the gate, as before.
 */
function footprintSpread(world: World, ox: number, oy: number, w: number, h: number, cap: number): number | undefined {
  const terrain = world.getResource(TerrainRes); if (!terrain) return 0;
  const defs = gameplayDefs(world);
  let lo = Infinity, hi = -Infinity;
  for (let y = oy; y < oy + h; y++) for (let x = ox; x < ox + w; x++) {
    if (terrain.loaded?.(x, y) === false) return undefined;
    const tile = terrain.tileAt(x, y); if (!tile) return undefined;
    if (isWaterId(tile)) return undefined;
    if (defs.worldgen.unbuildableTiles.has(tile) && waterDepthAt(terrain.tileAt, x, y, defs.movement.shallowRadius) !== WaterDepth.Shallow) return undefined;
    const ht = terrain.heightAt(x, y);
    if (ht < lo) lo = ht;
    if (ht > hi) hi = ht;
    if (hi - lo > cap) return cap + 1;
  }
  return hi - lo;
}

/**
 * ADR-384: a site's ground footprint must sit on tiles of a SINGLE level. Terrain height is
 * an integer level (world heightAt), and this used to allow `hi - lo <= maxSlope` (2) — so a
 * site could straddle up to three levels, with its level-0 decks/walls/floors following the
 * ground up and down inside one building. Measured on real planned sites (5 seeds, chunks
 * -10..10 and 20..40): only ~40% were already single-level, ~25-30% passed the old slope
 * tolerance while straddling 1-2 levels, and every one of the 28 kinds straddled (smallest
 * 3x3 shed 24-34%, largest footprints 71-100%). The check is now exact: the first tile sets
 * the level, any other level fails immediately (early exit — a probe that fails usually
 * reads only a few tiles, so the gate costs ~0.1 ms per straddling site against a live
 * TileMap). A straddling site is SKIPPED, not relocated: relocation was implemented and
 * then removed — moving ruins up to 8 tiles (radius 4 and 8 both tried) deterministically
 * broke the adr203 canary (no campfire near home in 4800 iterations; reject-only builds
 * one at tick ~3261, baseline ~3941), while strict reject alone passes it. The mechanism
 * was never isolated to a single ruin (no relocated site sits near a bot base; all four
 * bots' paths diverge together after ~800 iterations), so relocation is out: the rule is
 * enforced by skipping, and SITE_CHANCE is 0.25 (raised from 0.15) to keep ruin density:
 * only ~41% of planned sites are already single-level, so 0.25 x ~41% ~= 10 realised
 * ruins per 100 chunks, the pre-384 level. ADR-385 restored 0.25 after fixing the
 * planner gap that made 0.25 break adr331 (bots froze on unreachable resource nodes).
 * Water / unbuildable / unloaded rules are unchanged; player placement keeps its own
 * maxSlope tolerance (building/place.ts) — only abandoned sites are strict.
 */
export function siteTerrainOk(world: World, ox: number, oy: number, w: number, h: number): boolean {
  return footprintSpread(world, ox, oy, w, h, 0) === 0;
}

/**
 * ADR-682: the levellable-slope cap. The single-level gate confines ruins to the ~11% of
 * land that holds a naturally flat footprint, and that land runs in contour/valley lines
 * (measured on seed 1023694835: flat-capable chunks per diagonal band 11-513 against a
 * 172 mean, while rows run 265-503) — so gate-respecting ruins traced thick diagonal
 * bands across the survey map no matter how origins were rolled (ADR-680's bench siting
 * made it worse, 95% bench-sited, but uniform re-rolls still landed 81% on benches
 * because benches are most of the flat land). The fix is what real building sites do:
 * GRADE the pad. A footprint whose levels span at most PAD_MAX_SPREAD, with no water and
 * no unbuildable tile, is stamped onto a pad levelled to its median level (see
 * levelSitePad), so ruins can stand on any gentle ground and spread over the whole map.
 * Steeper ground still skips, exactly as ADR-384 ruled for straddling sites.
 */
export const PAD_MAX_SPREAD = 3;

/** ADR-682: the pad gate — footprintSpread under the levelling cap, nothing else changed. */
export function sitePadOk(world: World, ox: number, oy: number, w: number, h: number): boolean {
  const s = footprintSpread(world, ox, oy, w, h, PAD_MAX_SPREAD);
  return s !== undefined && s <= PAD_MAX_SPREAD;
}

/**
 * ADR-682: grade a site's footprint to one level — its median — through the same
 * setRawHeight write the shovel uses, so the pad persists in the chunk like any dug
 * terrain. Only heights change (the surface tile stays what it was: grass stays grass).
 * Returns true when the footprint is single-level afterwards. A footprint the pad gate
 * refuses (water, unbuildable, unloaded, steeper than the cap) is left untouched.
 */
function levelSitePad(world: World, ox: number, oy: number, w: number, h: number): boolean {
  const terrain = world.getResource(TerrainRes);
  if (!terrain?.setRawHeight) return false;
  if (!sitePadOk(world, ox, oy, w, h)) return false;
  const levels: number[] = [];
  for (let y = oy; y < oy + h; y++) for (let x = ox; x < ox + w; x++) levels.push(terrain.heightAt(x, y));
  levels.sort((a, b) => a - b);
  const pad = levels[levels.length >> 1]!;
  for (let y = oy; y < oy + h; y++) for (let x = ox; x < ox + w; x++) {
    if (terrain.heightAt(x, y) !== pad) terrain.setRawHeight(x, y, pad);
  }
  return siteTerrainOk(world, ox, oy, w, h);
}

/**
 * ADR-623: no abandoned building of either layer stands within this many tiles (footprint centre) of a
 * spawn point, so starts stay open country instead of sitting in a cluster of ruins. Before ADR-623 the
 * check measured from the four NOMINAL quadrant points (±96, ±96) — but the real points are searched
 * anywhere in a ±48..144 window, so a ruin could stand ~10 tiles from where a player actually appears —
 * and the legacy layer used a clear of only 32 (the settlement layer 72). Now every layer measures from
 * the seed's real twelve points (ADR-623) with this one radius.
 */
export const SPAWN_BUILDING_CLEAR = 96;
/** The seed's real spawn points, computed once per seed (the same plain-generator points the menu and
 * the authority install — see ai/travel.ts's seededGenerator precedent). */
const spawnPointsBySeed = new Map<number, readonly { x: number; y: number }[]>();
/** ADR-924: share the authority's already-computed spawn points so nearSpawn never builds a cold ProceduralGenerator inside server.chunks. */
export function bindAbandonedSpawnPoints(seed: number, pts: readonly { x: number; y: number }[]): void {
  spawnPointsBySeed.set(seed, pts);
}
function spawnPointsForSeed(seed: number): readonly { x: number; y: number }[] {
  let pts = spawnPointsBySeed.get(seed);
  if (!pts) { pts = computeSpawnPoints(new ProceduralGenerator({ seed })); spawnPointsBySeed.set(seed, pts); }
  return pts;
}
function nearSpawn(seed: number, ox: number, oy: number, w: number, h: number, clear = SPAWN_BUILDING_CLEAR): boolean {
  const cx = ox + w / 2, cy = oy + h / 2;
  for (const p of spawnPointsForSeed(seed)) {
    if (Math.hypot(cx - p.x, cy - p.y) < clear) return true;
  }
  return false;
}

const LOOT_COMMON = ["wood", "stone", "nails", "cloth", "rope", "fiber", "sticks", "planks", "scrap_metal"] as const;
const LOOT_FOOD = ["apple", "potato", "blueberry", "carrot", "corn", "wild_onion", "bread", "salt", "raspberry"] as const;
const LOOT_SEEDS = ["wheat_seeds", "carrot_seeds", "seed_potato", "corn_seeds", "onion_seeds", "berry_seeds"] as const;
const LOOT_MED = ["bandage", "cloth", "medicated_bandage"] as const;
const LOOT_CLOTHES = ["cloth", "padded_cloth", "cloth_gloves", "cloth_mask", "leather_boots", "leather_cap"] as const;

/** ADR-499: rare finds — the valuables a rare roll can yield. The rare rate is unchanged (5% from a
 * container, 12% from a wardrobe); only *what* is rare is per-kind now. A kind without an entry uses
 * the default table. Counts are ranges: a coin stash is 5–20 coins, not a single coin. Every key is
 * verified in items.json. The old global LOOT_RARE (torch, stone_knife, leg_splint, stone_axe) is
 * retired: all four are early craftables, and a 5% roll should feel like a find. */
export type RareFind = { key: string; min: number; max: number };
const LOOT_RARE_DEFAULT: readonly RareFind[] = [
  { key: "coin", min: 5, max: 20 }, { key: "iron_axe", min: 1, max: 1 }, { key: "iron_pickaxe", min: 1, max: 1 },
  { key: "waterskin", min: 1, max: 1 }, { key: "canned_fish", min: 1, max: 2 },
];
const LOOT_RARE_BY_KIND: Readonly<Partial<Record<string, readonly RareFind[]>>> = {
  fisher_hut: [{ key: "waterskin", min: 1, max: 1 }, { key: "canned_fish", min: 1, max: 3 }, { key: "coin", min: 5, max: 15 }],
  granary: [{ key: "salt", min: 3, max: 8 }, { key: "coin", min: 5, max: 20 }, { key: "canned_fish", min: 1, max: 2 }],
  smithy: [{ key: "iron_axe", min: 1, max: 1 }, { key: "iron_pickaxe", min: 1, max: 1 }, { key: "coin", min: 5, max: 15 }],
  barracks: [{ key: "iron_axe", min: 1, max: 1 }, { key: "iron_pickaxe", min: 1, max: 1 }, { key: "coin", min: 5, max: 15 }],
  workshop: [{ key: "iron_axe", min: 1, max: 1 }, { key: "iron_pickaxe", min: 1, max: 1 }, { key: "coin", min: 5, max: 15 }],
  chapel: [{ key: "coin", min: 10, max: 30 }, { key: "canned_fish", min: 1, max: 2 }],
  schoolhouse: [{ key: "coin", min: 10, max: 25 }, { key: "waterskin", min: 1, max: 1 }],
  trading_post: [{ key: "coin", min: 10, max: 30 }, { key: "canned_fish", min: 1, max: 2 }, { key: "waterskin", min: 1, max: 1 }],
  bakery: [{ key: "canned_fish", min: 2, max: 4 }, { key: "salt", min: 2, max: 6 }],
  mill: [{ key: "salt", min: 3, max: 8 }, { key: "coin", min: 5, max: 15 }],
  inn: [{ key: "coin", min: 10, max: 25 }, { key: "canned_fish", min: 1, max: 3 }],
  apiary: [{ key: "honey", min: 2, max: 5 }, { key: "coin", min: 5, max: 15 }],
};
/** The rare table for a ruin kind (default when the kind has no entry). */
export function rareFindsForKind(kind: AbandonedKindId): readonly RareFind[] {
  return LOOT_RARE_BY_KIND[ABANDONED_KIND_KEYS[kind] ?? ""] ?? LOOT_RARE_DEFAULT;
}

function pickLoot(rand: () => number, wardrobe: boolean, rareFinds: readonly RareFind[]): { key: string; count: number } {
  const r = rand();
  // ADR-499: the rare thresholds are unchanged (5% non-wardrobe, 12% wardrobe) — only what a rare
  // pick yields is per-kind now (rareFinds, resolved by fillLoot from the ruin kind).
  const pool = wardrobe
    ? (r < 0.62 ? LOOT_CLOTHES : r < 0.88 ? LOOT_COMMON : undefined)
    : r < 0.48 ? LOOT_COMMON : r < 0.72 ? LOOT_FOOD : r < 0.86 ? LOOT_SEEDS : r < 0.95 ? LOOT_MED : undefined;
  if (pool === undefined) {
    const find = rareFinds[(rand() * rareFinds.length) | 0]!;
    return { key: find.key, count: find.min + ((rand() * (find.max - find.min + 1)) | 0) };
  }
  const key = pool[(rand() * pool.length) | 0]!;
  return { key, count: 1 + (rand() * 4 | 0) };
}

/** ADR-382: roll the loot picks for one container from `rand` without placing them. */
function rollLootPicks(rand: () => number, wardrobe: boolean, rareFinds: readonly RareFind[]): { key: string; count: number }[] {
  const n = 2 + (rand() * 4 | 0);
  const picks: { key: string; count: number }[] = [];
  for (let i = 0; i < n; i++) picks.push(pickLoot(rand, wardrobe, rareFinds));
  return picks;
}

function fillLoot(world: World, piece: Entity, rand: () => number, kind?: AbandonedKindId): void {
  const box = resolveAttachment(world, piece, AttachKind.Storage); if (!box) return;
  const defs = gameplayDefs(world);
  const type = world.getField(piece, BuildPiece, "type");
  const wardrobe = !!(type !== undefined && defs.pieces.get(type)?.features.wardrobe);
  const rareFinds = kind === undefined ? LOOT_RARE_DEFAULT : rareFindsForKind(kind);
  for (const pick of rollLootPicks(rand, wardrobe, rareFinds)) {
    try { addItem(world, box, defs.itemId(pick.key), pick.count); } catch { /* item renamed */ }
  }
}

/**
 * ADR-594: furniture, loot containers and garden beds are authored on 1-tile anchors, but many pieces are 2x1 / 1x2 (wardrobe, fireplace,
 * bench, bed, workbench, large chest) and a rotated site puts some on a neighbour or a wall run. A spec that does not fit at
 * its anchor is tried at the other three facings, then on the nearest tiles of the same floor — only tiles whose whole
 * footprint stands on the site's own decks, and never beside a door or stair, so a doorway or flight is not blocked —
 * so the furnished room keeps the piece instead of silently dropping it. Deterministic (fixed candidate order).
 */
const FALLBACK_ROLES: ReadonlySet<Role> = new Set<Role>(["furniture", "loot", "garden"]);
const FALLBACK_OFFSETS: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];

function tryPlaceAt(world: World, p: PlannedPiece, pieceId: number, def: PieceDef, x: number, y: number, rot: number, plan?: PlannedSite, reseat = false): Entity | 0 {
  const defs = gameplayDefs(world);
  const tier = def.tiered ? Math.max(def.minTier || 1, p.tier) : def.fixedTier;
  const sn = snapPlacement(world, { piece: pieceId, x, y, level: p.level, rot, tier, variant: 0 });
  if (typeof sn === "number") return 0;
  if (plan && reseat && !footprintOnDecks(world, def, sn.slot, p, plan)) return 0;
  let why = validatePlacement(world, 0 as Entity, sn, { ignoreCost: true, ignoreRange: true });
  if (why === BuildFail.Blocked && plan) { clearMobiles(world, sn.pos.x, sn.pos.y, plan); why = validatePlacement(world, 0 as Entity, sn, { ignoreCost: true, ignoreRange: true }); }
  if (why) return 0;
  const cap = def.tiered ? Math.min(0xffff, Math.round(def.hp * (defs.tiers[sn.tier]?.hpMul ?? 1))) : Math.min(0xffff, def.hp);
  const hp = Math.max(1, Math.round(cap * p.hpFrac));
  const e = placePiece(world, 0, sn, { pay: false, hp, tribe: 0 });
  world.setField(e, BuildPiece, "hp", hp);
  world.setField(e, BuildPiece, "damageStage", damageStageFor(world, hp, cap));
  return e;
}

/**
 * ADR-594: a creature standing where a wall, floor or post lands used to make that piece silently fail (placement refuses a
 * solid piece on a creature), and the retry passes run inside one tick so it never moved — a random hole in a "fully formed"
 * building. The site is world-generated, so the creature is stepped just outside the footprint (nearest side) and the
 * placement retried once.
 */
function clearMobiles(world: World, x: number, y: number, plan: PlannedSite): void {
  const x0 = plan.originX, x1 = x0 + plan.width, y0 = plan.originY, y1 = y0 + plan.height;
  for (const c of [...installSpatialIndex(world).queryRect(x - 1.3, y - 1.3, x + 1.3, y + 1.3)]) {
    if (!world.has(c, Health) || world.has(c, BuildPiece)) continue;
    const t = world.get(c, Transform); if (!t) continue;
    const opts: [number, number, number][] = [[t.x - x0 + 1.2, x0 - 1.2, t.y], [x1 - t.x + 1.2, x1 + 1.2, t.y], [t.y - y0 + 1.2, t.x, y0 - 1.2], [y1 - t.y + 1.2, t.x, y1 + 1.2]];
    let best = opts[0]!; for (const o of opts) if (o[0] < best[0]) best = o;
    world.set(c, Transform, { x: best[1], y: best[2] });
  }
}

/**
 * ADR-594 fallback guard. Indoors (furniture / loot): every footprint tile has one of the site's planned decks on this
 * floor and clears doors and stairs. Garden beds: every footprint tile lies strictly inside the planned fence run
 * (its bounding box) and clears the gate.
 */
function footprintOnDecks(world: World, def: PieceDef, slot: Slot, p: PlannedPiece, plan: PlannedSite): boolean {
  const tiles = structures(world).grid.footprintTiles(def.id, slot.tx, slot.ty, gridRot(def, slot.rot));
  if (p.role === "garden") {
    const fences = plan.pieces.filter((q) => q.role === "fence");
    if (fences.length === 0) return false;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of fences) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
    for (const [tx, ty] of tiles) {
      if (tx + 0.5 < x0 || tx + 0.5 > x1 || ty + 0.5 < y0 || ty + 0.5 > y1) return false;
      if (fences.some((q) => q.key === "fence_gate" && Math.abs(q.x - (tx + 0.5)) < 1 && Math.abs(q.y - (ty + 0.5)) < 1)) return false;
    }
    return true;
  }
  for (const [tx, ty] of tiles) {
    if (!plan.pieces.some((q) => q.role === "deck" && q.level === p.level && Math.floor(q.x) === tx && Math.floor(q.y) === ty)) return false;
    if (plan.pieces.some((q) => q.level === p.level && (q.role === "stair" || (q.role === "opening" && q.key.startsWith("door"))) && Math.abs(q.x - (tx + 0.5)) < 1 && Math.abs(q.y - (ty + 0.5)) < 1)) return false;
  }
  return true;
}

function placeSpec(world: World, p: PlannedPiece, plan?: PlannedSite): Entity | 0 {
  if (p.omit) return 0;
  const defs = gameplayDefs(world);
  let pieceId: number;
  try { pieceId = defs.pieceId(p.key); } catch { return 0; }
  const def = defs.pieces.get(pieceId); if (!def) return 0;
  const first = tryPlaceAt(world, p, pieceId, def, p.x, p.y, p.rot, plan);
  if (first || !plan || !FALLBACK_ROLES.has(p.role)) return first;
  const steps = def.rotSteps || defs.building.freeRotSteps;
  const rots = [p.rot, ...[1, 2, 3].map((k) => (p.rot + Math.round(k * steps / 4)) % steps)];
  for (const [dx, dy] of FALLBACK_OFFSETS) for (const rot of rots) {
    if (dx === 0 && dy === 0 && rot === p.rot) continue;
    const e = tryPlaceAt(world, p, pieceId, def, p.x + dx, p.y + dy, rot, plan, true);
    if (e) return e;
  }
  return 0;
}

/**
 * ADR-382: time-sliced abandoned stamping. A site chunk used to cost 4.5–9.2 ms inside one tick
 * (terrain ~0.67 ms + stamp 3.7–8.4 ms, ~30–50 µs per placed piece, ~55 pieces/site average,
 * manor 204 pieces / 10.1 ms), all of it synchronous inside ChunkManager.install → onLoad →
 * world.step — about one hitch per ~6 chunks while moving. The stamp is now plan-now /
 * place-N-per-tick: stampAbandonedSite plans (~0.1 ms) and enqueues, and the postSim pump
 * (gameplay.abandonedStamps, in GAMEPLAY_SYSTEM_ORDER) places at most
 * ABANDONED_STAMP_PIECES_PER_TICK pieces per tick, so a site appears over ~3–10 ticks
 * instead of one long tick. The per-piece cost is the placed piece itself (placePiece +
 * index + loot fill), so the cap is counted in placed pieces; failed placements and omitted
 * specs cost only a validation and do not consume the budget.
 * The cap is a data knob, `stampPiecesPerTick` in packages/gameplay/data/abandoned.json
 * (leaf module building/abandoned_data.ts, same precedent as stairs_data.ts): 20 pieces
 * ≈ 0.6–1.0 ms/tick at the measured 30–50 µs per placed piece — inside the 2 ms
 * chunk-load budget (ADR-379) with room for the chunk's own terrain gen. Site kinds,
 * weights, piece counts, and loot are unchanged; only the timing moves. (ADR-384 later
 * raised SITE_CHANCE 0.15 -> 0.25 to keep ruin density under its strict single-level gate;
 * the ADR-384 gate reverted it to 0.15 because 0.25 broke adr331, and ADR-385 restored
 * 0.25 once the planner re-targeted unreachable nodes.)
 *
 * Ordering: pieces land in the old order (level, then PHASE: deck → wall → opening → stair →
 * furniture/loot/fence/garden → roof), so foundations/walls land first and the site keeps its
 * shape while it builds; the roof retry passes (ADR-311) run inside the same budget once the
 * main queue drains. The loot stream (lootRand) is consumed in placement order, so a sliced
 * stamp fills exactly the loot a synchronous stamp would.
 *
 * Safety: the queue lives in a module WeakMap keyed by World (no persistence/schema impact).
 * A second stamp for the same origin while one is pending returns the pending handle instead
 * of double-planning. A chunk that unloads mid-stamp is rolled back on the next pump tick
 * (placed pieces destroyed, entry dropped) so a reload re-plans and re-stamps from scratch —
 * no leak, no duplication. A server restart mid-stamp loses the queue but keeps the placed
 * pieces; the next stamp attempt resumes from those pieces (matchPartialStamp) instead of
 * leaving a permanent half-ruin behind footprintBusy. The marker (AbandonedSite) is only
 * created when the site completes, so reclaim / nearby-work / AI claim flows never see a
 * half-built site — they see nothing until it is whole.
 */
export const ABANDONED_STAMP_PIECES_PER_TICK = ABANDONED_DATA.stampPiecesPerTick;

interface PendingStamp {
  key: string; originX: number; originY: number; plan: PlannedSite;
  /** Placement order (level, PHASE); specs already placed by a resumed stamp are removed. */
  ordered: PlannedPiece[];
  next: number; placed: Entity[]; retry: PlannedPiece[]; retryPasses: number;
  lootRand: () => number;
  /** ADR-594: a legacy-site restore — the site's marker already exists; finishing must not create another or touch nodes. */
  restoreMarker?: Entity;
  /** Live handle returned by stampAbandonedSite: placed grows, marker is set on completion. */
  result: StampResult;
}
export interface PendingStampInfo { key: string; originX: number; originY: number; kind: AbandonedKindId; placed: number; remaining: number }
const stampQueues = new WeakMap<World, Map<string, PendingStamp>>();
const stampKey = (ox: number, oy: number): string => `${ox},${oy}`;
function queueOf(world: World): Map<string, PendingStamp> {
  let q = stampQueues.get(world);
  if (!q) { q = new Map(); stampQueues.set(world, q); }
  return q;
}

/** True when the chunk holding this stamp's origin is no longer resident (evicted). */
function stampChunkGone(world: World, entry: PendingStamp): boolean {
  const terrain = world.getResource(TerrainRes);
  if (!terrain?.loaded) return false; // no terrain view (tests): cannot tell, keep the stamp
  return terrain.loaded(entry.originX, entry.originY) === false;
}

/**
 * Roll back a pending stamp: destroy what it placed so far and drop the entry. Mirrors
 * unloadStructures (building/persist.ts): the piece MUST leave the StructureIndex before
 * it is destroyed — pieces destroyed in the postSim pump would otherwise never be cleaned
 * up (structureIndexSystem runs in the simulation phase, before the pump, and the removal
 * record is cleared at the end of the step), leaving ghost decks/edges that make the
 * re-stamp's validation fail. Attachments (storage boxes) go with their piece, unspilled:
 * the site was never visible or claimable, so there is nothing to drop as loot.
 */
function rollbackStamp(world: World, entry: PendingStamp): void {
  stampQueues.get(world)?.delete(entry.key);
  const idx = structures(world);
  for (const e of entry.placed) {
    if (!world.isAlive(e)) continue;
    for (const a of unlinkPiece(world, e)) if (world.isAlive(a)) { unmarkLinked(world, a); world.destroy(a); }
    idx.removePiece(e);
    if (world.isAlive(e)) world.destroy(e);
  }
  entry.placed.length = 0;
  entry.result.pending = false;
  entry.result.skipped = true;
}

/** Finish a stamp: clear footprint nodes, then create the marker (only now is the site visible). */
function finishStamp(world: World, entry: PendingStamp): void {
  stampQueues.get(world)?.delete(entry.key);
  const result = entry.result;
  if (entry.restoreMarker !== undefined) { result.marker = entry.restoreMarker; result.pending = false; return; }
  if (entry.placed.length === 0) { result.skipped = true; result.pending = false; return; }
  const plan = entry.plan;
  if (world.isRegistered(ResourceNode)) {
    for (const e of [...world.query([ResourceNode, Transform])]) {
      const x = world.getField(e, Transform, "x")!, y = world.getField(e, Transform, "y")!;
      if (x >= plan.originX && x < plan.originX + plan.width && y >= plan.originY && y < plan.originY + plan.height) world.destroy(e);
    }
  }
  const marker = world.create();
  world.add(marker, Transform, { x: plan.originX + 0.5, y: plan.originY + 0.5, z: 0 })
    .add(marker, AbandonedSite, { originX: plan.originX, originY: plan.originY, width: plan.width, height: plan.height, kind: plan.kind, stories: plan.stories, claimed: 0, claimedBy: 0 });
  indexEntity(world, marker);
  result.marker = marker;
  result.pending = false;
}

function pieceMatches(world: World, e: Entity, spec: PlannedPiece): boolean {
  const defs = gameplayDefs(world);
  const type = world.getField(e, BuildPiece, "type");
  if (type === undefined || (defs.pieces.get(type)?.key ?? "") !== spec.key) return false;
  const t = world.get(e, Transform); if (!t) return false;
  if (Math.abs(t.x - spec.x) > 0.01 || Math.abs(t.y - spec.y) > 0.01) return false;
  return pieceLevel(world, e) === spec.level;
}

function pieceLevel(world: World, e: Entity): number {
  const slot = world.has(e, PieceSlot) ? world.get(e, PieceSlot) : undefined;
  return slot ? slot.z : Math.round((world.get(e, Transform)?.z ?? 0) / gameplayDefs(world).building.levelHeight);
}

/**
 * Resume a stamp interrupted by a server restart: the queue is gone but the placed pieces
 * persisted. Every unowned footprint piece must match a non-omitted planned spec (same key,
 * level, position); any owned piece (player-built) or any unowned piece that matches nothing
 * aborts the resume and the stamp stays skipped, exactly as before ADR-382. Matched pieces
 * are the site's own — a player-built piece always carries an owner/tribe, and another
 * site's pieces cannot overlap this footprint (sites are chunk-contained, one per chunk).
 * Returns the matched pieces in placement order, or undefined to skip.
 */
function matchPartialStamp(world: World, plan: PlannedSite): { placed: Entity[]; placedSpecs: Set<PlannedPiece>; pieceOf: Map<PlannedPiece, Entity> } | undefined {
  const pieces: Entity[] = [];
  for (const e of world.query([BuildPiece, Transform])) {
    const x = world.getField(e, Transform, "x")!, y = world.getField(e, Transform, "y")!;
    if (x < plan.originX - 0.05 || x >= plan.originX + plan.width + 0.05 || y < plan.originY - 0.05 || y >= plan.originY + plan.height + 0.05) continue;
    pieces.push(e);
  }
  for (const e of pieces) {
    const owner = world.isRegistered(PieceOwner) ? world.getField(e, PieceOwner, "player") ?? 0 : 0;
    const tribe = world.isRegistered(Tribe) ? world.getField(e, Tribe, "id") ?? 0 : 0;
    if (owner !== 0 || tribe !== 0) return undefined; // contested footprint: keep the old skip
  }
  const ordered = [...plan.pieces].sort((a, b) => a.level - b.level || PHASE[a.role] - PHASE[b.role]);
  const used = new Set<Entity>();
  const placed: Entity[] = []; const placedSpecs = new Set<PlannedPiece>(); const pieceOf = new Map<PlannedPiece, Entity>();
  for (const spec of ordered) {
    if (spec.omit) continue;
    let found = pieces.find((e) => !used.has(e) && pieceMatches(world, e, spec));
    if (!found && FALLBACK_ROLES.has(spec.role)) { // ADR-594: a furnishing re-seated off its slot by placeSpec still counts
      let id = -1; try { id = gameplayDefs(world).pieceId(spec.key); } catch { /* renamed */ }
      found = pieces.find((e) => !used.has(e) && world.getField(e, BuildPiece, "type") === id && pieceLevel(world, e) === spec.level);
    }
    if (!found) continue; // not placed yet: the queue will place it
    used.add(found); placed.push(found); placedSpecs.add(spec); pieceOf.set(spec, found);
  }
  if (pieces.some((e) => !used.has(e))) return undefined; // foreign unowned piece: abort
  if (placed.length === 0) return undefined; // nothing of this site is here (cannot happen after footprintBusy)
  return { placed, placedSpecs, pieceOf };
}

export function stampAbandonedSite(world: World, originX: number, originY: number, opts: AbandonedOpts = {}): StampResult {
  const empty = (kind: AbandonedKindId = opts.kind ?? AbandonedKind.Shed): StampResult => ({ marker: 0, placed: [], omitted: 0, skipped: true, kind, stories: 1, garden: false, pen: false, pending: false });
  if (!isAuthority(world)) return empty();
  const key0 = stampKey(originX, originY);
  const pending0 = queueOf(world).get(key0);
  if (pending0) return pending0.result; // already stamping here: same live handle, no double-plan
  const plan = planAbandonedSite(world.seed, originX, originY, opts);
  const skipped = { ...empty(plan.kind), kind: plan.kind, stories: plan.stories, garden: plan.garden, pen: plan.pen };
  if (siteExistsAt(world, plan.originX, plan.originY)) return skipped;
  // ADR-382 resume: a busy footprint with no marker can be a stamp cut off by a restart.
  let resumed: { placed: Entity[]; placedSpecs: Set<PlannedPiece>; pieceOf: Map<PlannedPiece, Entity> } | undefined;
  if (footprintBusy(world, plan.originX, plan.originY, plan.width, plan.height)) {
    resumed = matchPartialStamp(world, plan);
    if (!resumed) return skipped;
  }
  if (opts.resumeOnly && !resumed) return skipped;
  if (nearSpawn(world.seed, plan.originX, plan.originY, plan.width, plan.height)) return skipped;
  // ADR-384: a footprint straddling tile levels is SKIPPED, not stamped crooked and not
  // relocated (relocation was tried and removed — see siteTerrainOk). ADR-435: the gate
  // also runs on a resumed stamp. The old resume bypass ("grandfathered: the site
  // already standing completes as-is") assumed the terrain under a partial stamp could
  // not have changed, but it can — a shovel edit after the stamp started, or a partial
  // stamp left over from the ADR-382→384 window when a 1–2 level spread was still
  // allowed. A straddling resume skips the REMAINDER only: the pieces already placed
  // stand, unmarked (the same outcome as the contested-footprint abort above) — nothing
  // is torn down, and a COMPLETE grandfathered site is unaffected anyway because
  // siteExistsAt returns first, before the resume is even attempted. A spawn exclusion
  // still skips outright.
  // ADR-682: a footprint on gentle ground (spread <= PAD_MAX_SPREAD, no water or
  // unbuildable tile) is no longer skipped — its pad is graded to the median level first,
  // so the ruin stands flat and ruins can spread over the whole map instead of tracing
  // the contour lines where naturally flat ground runs. Steeper or wetter footprints
  // still skip, as ADR-384 ruled. The levelling runs before the queue is created, so a
  // resumed stamp re-checks an already-flat pad and passes the strict gate as before.
  if (!siteTerrainOk(world, plan.originX, plan.originY, plan.width, plan.height)
    && !levelSitePad(world, plan.originX, plan.originY, plan.width, plan.height)) return skipped;
  const key = stampKey(plan.originX, plan.originY);
  const pending = queueOf(world).get(key);
  if (pending) return pending.result;
  const ordered = [...plan.pieces].sort((a, b) => a.level - b.level || PHASE[a.role] - PHASE[b.role]);
  const omitted = plan.pieces.filter((p) => p.omit).length;
  const lootRand = rng(hashU32(world.seed, plan.originX, plan.originY, 0x1007));
  const result: StampResult = { marker: 0, placed: [], omitted, skipped: false, kind: plan.kind, stories: plan.stories, garden: plan.garden, pen: plan.pen, pending: true };
  const entry: PendingStamp = {
    key, originX: plan.originX, originY: plan.originY, plan,
    ordered: resumed ? ordered.filter((s) => !resumed!.placedSpecs.has(s)) : ordered,
    next: 0, placed: result.placed, retry: [], retryPasses: 0, lootRand, result,
  };
  if (resumed) {
    // The matched pieces are already standing, in placement order. Replaying their loot
    // rolls against the fresh stream (without adding items — the containers were filled
    // when the pieces were first placed) keeps the loot stream aligned with an
    // uninterrupted stamp, so the resumed site fills exactly the same loot.
    entry.placed.push(...resumed.placed);
    for (const spec of ordered) {
      if (!resumed.placedSpecs.has(spec) || spec.role !== "loot") continue;
      const piece = resumed.pieceOf.get(spec)!;
      const box = resolveAttachment(world, piece, AttachKind.Storage);
      if (!box) continue; // fillLoot consumed nothing for it either
      const type = world.getField(piece, BuildPiece, "type");
      const wardrobe = !!(type !== undefined && gameplayDefs(world).pieces.get(type)?.features.wardrobe);
      rollLootPicks(lootRand, wardrobe, rareFindsForKind(plan.kind));
    }
  }
  queueOf(world).set(key, entry);
  return result;
}

/**
 * ADR-382: advance every pending stamp by up to `maxPieces` placed pieces total (default
 * ABANDONED_STAMP_PIECES_PER_TICK). Called once per tick by the gameplay.abandonedStamps
 * postSim system; tests and tools can call it directly. Returns pieces placed this call.
 * A stamp whose chunk has been evicted is rolled back instead of pumped.
 */
export function pumpAbandonedStamps(world: World, maxPieces: number = ABANDONED_STAMP_PIECES_PER_TICK): number {
  const queue = stampQueues.get(world);
  if (!queue || queue.size === 0) return 0;
  let placedThisCall = 0;
  let budget = Math.max(0, Math.floor(maxPieces));
  for (const entry of [...queue.values()]) {
    if (budget <= 0) break;
    if (stampChunkGone(world, entry)) { rollbackStamp(world, entry); continue; }
    while (budget > 0 && entry.next < entry.ordered.length) {
      const spec = entry.ordered[entry.next++]!;
      if (spec.omit) continue;
      const e = placeSpec(world, spec, entry.plan);
      if (!e) { if (RETRY_ROLES.has(spec.role)) entry.retry.push(spec); continue; }
      entry.placed.push(e);
      if (spec.role === "loot") fillLoot(world, e, entry.lootRand, entry.plan.kind);
      placedThisCall++; budget--;
    }
    // ADR-311 roof retry passes, still inside this tick's budget. A pass only counts when
    // every spec in it was attempted; a pass that makes no progress ends retries.
    while (entry.next >= entry.ordered.length && entry.retry.length > 0 && entry.retryPasses < RETRY_PASSES && budget > 0) {
      const pass = entry.retry; entry.retry = [];
      const failed: PlannedPiece[] = [];
      let attempted = 0;
      for (const spec of pass) {
        if (budget <= 0) { failed.push(spec); continue; }
        attempted++;
        const e = placeSpec(world, spec, entry.plan);
        if (e) { entry.placed.push(e); if (spec.role === "loot") fillLoot(world, e, entry.lootRand, entry.plan.kind); placedThisCall++; budget--; }
        else failed.push(spec);
      }
      if (attempted < pass.length) { entry.retry = failed; break; } // partial pass: resume next tick, not counted
      if (failed.length === pass.length) { entry.retry = []; entry.retryPasses = RETRY_PASSES; break; } // no progress: stop
      entry.retry = failed; entry.retryPasses++;
    }
    if (entry.next >= entry.ordered.length && (entry.retry.length === 0 || entry.retryPasses >= RETRY_PASSES)) finishStamp(world, entry);
  }
  return placedThisCall;
}

/** ADR-382: pump until no stamp is pending (tests and callers that need the site now). */
export function drainAbandonedStamps(world: World): number {
  let total = 0;
  for (let i = 0; i < 100 && (stampQueues.get(world)?.size ?? 0) > 0; i++) total += pumpAbandonedStamps(world, Infinity);
  return total;
}

/** ADR-382: summaries of the stamps still building (empty when idle). */
export function pendingAbandonedStamps(world: World): PendingStampInfo[] {
  const queue = stampQueues.get(world);
  if (!queue) return [];
  return [...queue.values()].map((e) => ({ key: e.key, originX: e.originX, originY: e.originY, kind: e.plan.kind, placed: e.placed.length, remaining: (e.ordered.length - e.next) + e.retry.length }));
}

/**
 * ADR-382: roll back a pending stamp (destroy what it placed, drop the entry). Returns true
 * when a stamp was pending. Tests use this to simulate a chunk unloading mid-stamp; the
 * pump does the same automatically when it sees the chunk is gone.
 */
export function cancelAbandonedStamp(world: World, originX: number, originY: number): boolean {
  const entry = stampQueues.get(world)?.get(stampKey(originX, originY));
  if (!entry) return false;
  rollbackStamp(world, entry);
  return true;
}

/** Test/dev hooks (same `_internal` precedent as roads._roadsInternal). */
export const _abandonedStampsInternal = {
  /**
   * Forget a pending stamp WITHOUT touching its placed pieces — simulates a process
   * restart, where the in-memory queue is gone but the pieces persist. The next stamp
   * attempt for that origin must resume from the standing pieces (matchPartialStamp).
   */
  forget(world: World, originX: number, originY: number): boolean {
    return stampQueues.get(world)?.delete(stampKey(originX, originY)) ?? false;
  },
  pendingCount(world: World): number { return stampQueues.get(world)?.size ?? 0; },
};

/**
 * ADR-680: the seed's bench generator, memoised like spawnPointsForSeed — bench geometry is a
 * pure function of the seed (ADR-530), so the planners can site ruins on the flat bench cores
 * the worldgen already seeds for them.
 */
const benchGensBySeed = new Map<number, ProceduralGenerator>();
/** ADR-924: share the authority's warmed ProceduralGenerator so stampAbandonedChunk / planAbandonedChunk / benchOriginRanges never rebuild cold 1536-tile regions synchronously inside server.chunks. */
export function bindAbandonedGenerator(seed: number, gen: ProceduralGenerator): void {
  benchGensBySeed.set(seed, gen);
}
function benchGenForSeed(seed: number): ProceduralGenerator {
  let g = benchGensBySeed.get(seed);
  if (!g) { g = new ProceduralGenerator({ seed }); benchGensBySeed.set(seed, g); }
  return g;
}

export interface OriginRange { x0: number; y0: number; x1: number; y1: number }

/**
 * ADR-680: origin ranges (inclusive) that place a w x h footprint fully inside a flat bench
 * core (ADR-530) while keeping the footprint inside this chunk's plan range — the fallback
 * origins a planner tries when no uniform candidate in the chunk is flat (ADR-682). Before ADR-680 origins were uniform-blind: outside the flat starter
 * zone a random origin almost never landed wholly on one level, so the ADR-384 strict gate
 * skipped nearly every planned ruin beyond ~500 tiles from the middle (measured 0.5-0.9 sites
 * per 100 chunks at 512+ tiles vs 8-11 near the centre, on the ADR-586 enumeration) and the
 * survivors skewed to the small kinds whose footprints fit anywhere. Siting on the benches the
 * generator seeds for exactly this purpose makes realised density a planner choice again
 * instead of a terrain accident. The strict gate itself is unchanged: water / unbuildable /
 * level are still checked at stamp time, so a bench origin under a lake still skips.
 */
export function benchOriginRanges(seed: number, cx: number, cy: number, w: number, h: number): OriginRange[] {
  const margin = 2;
  const px0 = cx * CHUNK_SIZE + margin, py0 = cy * CHUNK_SIZE + margin;
  const px1 = px0 + (CHUNK_SIZE - w - margin * 2), py1 = py0 + (CHUNK_SIZE - h - margin * 2);
  if (px1 < px0 || py1 < py0) return [];
  const gen = benchGenForSeed(seed);
  const x0 = cx * CHUNK_SIZE, y0 = cy * CHUNK_SIZE, x1 = x0 + CHUNK_SIZE - 1, y1 = y0 + CHUNK_SIZE - 1;
  const probes: [number, number][] = [[x0, y0], [x1, y0], [x0, y1], [x1, y1], [x0 + (CHUNK_SIZE >> 1), y0 + (CHUNK_SIZE >> 1)]];
  const seen = new Set<string>(); const out: OriginRange[] = [];
  for (const [tx, ty] of probes) {
    const b = gen.benchAt(tx, ty); if (!b) continue;
    const key = `${b.cx},${b.cy}`; if (seen.has(key)) continue; seen.add(key);
    // Bench centres are fractional (seeded jitter); origins are tile integers — clamp the core
    // to whole tiles conservatively (a boundary column the sampler still reads flat is lost,
    // never gained, so the gate's verdict is unchanged).
    const rx0 = Math.max(px0, Math.ceil(b.cx - b.r0)), ry0 = Math.max(py0, Math.ceil(b.cy - b.r0));
    const rx1 = Math.min(px1, Math.floor(b.cx + b.r0 - w + 1)), ry1 = Math.min(py1, Math.floor(b.cy + b.r0 - h + 1));
    if (rx1 >= rx0 && ry1 >= ry0) out.push({ x0: rx0, y0: ry0, x1: rx1, y1: ry1 });
  }
  return out;
}

/**
 * ADR-680: one roll sequence for both legacy planners (the chunk planner and its ADR-586 map
 * twin), so the two can never drift: kind, rot, then the origin, then ruin.
 *
 * ADR-682: the origin is chosen by a terrain-checked candidate search, not a single pick.
 * ADR-680's bench-first pick put 95% of sites on bench cores — and benches are carved along
 * hillside contours, so the ruins traced the contours in diagonal bands (the user's seed
 * 1023694835 survey: diagonal 512-tile bands ranged 2-83 sites while rows/columns sat at
 * 44-105). The search now tries uniform candidates across the chunk FIRST, checking each
 * against the same single-level gate the stamper applies (via the seed's pure generator —
 * the ADR-586 premise), and only falls back to a bench-core candidate when no uniform
 * candidate in the chunk is flat. Flat pockets (meadows, valley floors, plains) are area
 * features, so the spread follows the land instead of its contour lines; benches still
 * serve the hillside chunks that offer nothing else. When no candidate passes, the first
 * uniform pick stands and the downstream gate rejects it, exactly as a blind pick did.
 */
const LEGACY_ORIGIN_TRIES = 4;
function rollLegacySite(seed: number, cx: number, cy: number, sizeOf: (kind: AbandonedKindId, rot: number) => { w: number; h: number }): { originX: number; originY: number; kind: AbandonedKindId; rot: number; ruin: number; width: number; height: number } | undefined {
  const rand = rng(hashU32(seed, cx, cy, 0x51CE0001));
  const kind = pickKind(rand);
  const rot = rand() * 4 | 0;
  const { w, h } = sizeOf(kind, rot);
  const margin = 2;
  if (w + margin * 2 > CHUNK_SIZE || h + margin * 2 > CHUNK_SIZE) return undefined;
  const spanX = CHUNK_SIZE - w - margin * 2 + 1, spanY = CHUNK_SIZE - h - margin * 2 + 1;
  const x0 = cx * CHUNK_SIZE + margin, y0 = cy * CHUNK_SIZE + margin;
  // ADR-683: the search deliberately stays on the seed's memoised bench generator — the
  // instance the live planner uses. Generator samples are NOT instance-interchangeable:
  // the per-region feature cache (16-region cap) makes a tile's sample depend on the
  // instance's access history, so lending the search a foreign generator (e.g. one that
  // just swept the survey relief) shifts chosen origins and breaks map/stamp parity
  // (measured: 1,312 -> 1,438 sites on seed 1023694835). The map gates below may use the
  // caller's sampler — a boolean gate verdict is insensitive to the rare divergent tile,
  // as ADR-586's parity test has always shown — but the origin search may not.
  const gen = benchGenForSeed(seed);
  // ADR-683: the candidate footprints inside one chunk overlap heavily, so the search
  // reads through a per-roll memo of the bench generator's samples — every re-read of a
  // tile is free, and because both planners share this code path the memo can never make
  // them disagree. (The memo is per-roll, not global: a tile's sample can depend on the
  // generator's access history, so caching across rolls could shift an origin.)
  const rollCache = new Map<string, { tile: number; height: number }>();
  const sampleAt = (x: number, y: number): { tile: number; height: number } => {
    const k = `${x},${y}`;
    let v = rollCache.get(k);
    if (!v) { v = gen.sampleAt(x, y); rollCache.set(k, v); }
    return v;
  };
  let ox = x0, oy = y0; let chosen = false;
  for (let i = 0; i < LEGACY_ORIGIN_TRIES && !chosen; i++) {
    const tx = x0 + ((rand() * spanX) | 0), ty = y0 + ((rand() * spanY) | 0);
    if (i === 0) { ox = tx; oy = ty; }
    if (mapPadOk(sampleAt, tx, ty, w, h)) { ox = tx; oy = ty; chosen = true; }
  }
  if (!chosen) {
    for (const r of benchOriginRanges(seed, cx, cy, w, h)) {
      const tx = r.x0 + ((rand() * (r.x1 - r.x0 + 1)) | 0), ty = r.y0 + ((rand() * (r.y1 - r.y0 + 1)) | 0);
      if (mapPadOk(sampleAt, tx, ty, w, h)) { ox = tx; oy = ty; chosen = true; break; }
    }
  }
  const ruin = 0.18 + rand() * 0.62;
  return { originX: ox, originY: oy, kind, rot, ruin, width: w, height: h };
}

export function planAbandonedChunk(seed: number, cx: number, cy: number): { originX: number; originY: number; kind: AbandonedKindId; rot: number; ruin: number } | undefined {
  if (hashU32(seed, cx, cy, 0xC40CE) / 4294967296 >= SITE_CHANCE * radialSiteFactor(cx, cy)) return undefined;
  const s = rollLegacySite(seed, cx, cy, (kind, rot) => { const b = rotateBuilt(buildKind(kind), rot); return { w: b.w, h: b.h }; });
  return s ? { originX: s.originX, originY: s.originY, kind: s.kind, rot: s.rot, ruin: s.ruin } : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// ADR-595 settlement layer: realistic buildings in the chunks the legacy planner leaves empty.

/** Town cells are TOWN_CELL x TOWN_CELL chunks; a cell holds a town with TOWN_CHANCE, centred on one of its middle chunks. */
export const TOWN_CELL = 4;
/** ADR-680: lowered 0.18 -> 0.15. ADR-684: -> 0.08 (the 40-45% overall cut). ADR-685: -> 0.056. ADR-696: -> 0.022 (the ~60% cut). */
export const TOWN_CHANCE = 0.022;
/** A town covers its centre chunk and the 8 around it; each of those chunks (left empty by the legacy layer) builds with this chance. */
/** ADR-680: lowered 0.85 -> 0.75. ADR-684: -> 0.41 (the 40-45% overall cut). ADR-685: -> 0.29. ADR-696: -> 0.12 (the ~60% cut). */
export const TOWN_SITE_CHANCE = 0.12;
/** Outside towns, an empty chunk gets a roadside / rural / wilderness building with this chance. */
/** ADR-680: lowered 0.10 -> 0.06; ADR-682: -> 0.021 (pad siting raises the pass rate);
 * ADR-684: -> 0.012 (the 40-45% overall cut); ADR-685: -> 0.008; ADR-696: -> 0.0032 (the ~60% cut). */
export const RURAL_SITE_CHANCE = 0.0032;
/** Origins tried per settlement chunk (first one on single-level, dry ground wins). */
const SETTLE_TRIES = 6;
/** ADR-623: settlement buildings keep SPAWN_BUILDING_CLEAR (96) from every real spawn point, like the
 * legacy layer — the old settlement-only 72-from-nominal constant is retired. */

export interface SiteEnv {
  /** Terrain tile at a world tile (live world or the generator's sampler); undefined = unknown (plains). */
  tileAt?: (x: number, y: number) => number | undefined;
  /** The ADR-384 single-level footprint gate; omitted = every candidate passes (the first is used). */
  terrainOk?: (ox: number, oy: number, w: number, h: number) => boolean;
}
export interface SettlementPlan { originX: number; originY: number; kind: AbandonedKindId; rot: number; ruin: number; width: number; height: number; town: boolean; setting: Setting }

/** The town (centre chunk) whose 3x3 chunk footprint contains this chunk, if any. */
export function townAt(seed: number, cx: number, cy: number): { cx: number; cy: number } | undefined {
  const gx = Math.floor(cx / TOWN_CELL), gy = Math.floor(cy / TOWN_CELL);
  const h = hashU32(seed, gx, gy, 0x70A11);
  if (h / 4294967296 >= TOWN_CHANCE) return undefined;
  const tcx = gx * TOWN_CELL + 1 + ((h >>> 8) & 1), tcy = gy * TOWN_CELL + 1 + ((h >>> 9) & 1);
  return Math.abs(cx - tcx) <= 1 && Math.abs(cy - tcy) <= 1 ? { cx: tcx, cy: tcy } : undefined;
}

/** Worldgen bands (data/worldgen.json): 2 = sand / beach, 3 = grassland, 4 = forest, 5 = highland rock. */
export function settingOfTile(tile: number | undefined): Setting {
  return tile === 2 ? "coast" : tile === 4 ? "forest" : tile === 5 ? "mountain" : "plains";
}

const settleSizes = new Map<string, { w: number; h: number }>();
function settleSize(kind: AbandonedKindId, rot: number): { w: number; h: number } {
  const key = `${kind}:${rot}`; let s = settleSizes.get(key);
  if (!s) { const b = rotateBuilt(buildKind(kind), rot); s = { w: b.w, h: b.h }; settleSizes.set(key, s); }
  return s;
}

function pickSettlementKind(rand: () => number, setting: Setting | "town"): AbandonedKindId | undefined {
  let total = 0; for (const d of REALISTIC_KINDS) total += d.where[setting] ?? 0;
  if (total <= 0) return undefined;
  let r = rand() * total;
  for (let i = 0; i < REALISTIC_KINDS.length; i++) { r -= REALISTIC_KINDS[i]!.where[setting] ?? 0; if (r < 0) return (REALISTIC_BASE + i) as AbandonedKindId; }
  return (REALISTIC_BASE + REALISTIC_KINDS.length - 1) as AbandonedKindId;
}

/**
 * ADR-595: the settlement site for a chunk the legacy planner (planAbandonedChunk) leaves empty — pure in (seed, chunk,
 * terrain). Town chunks pick from the town table and face their front door toward the town's centre chunk, seated
 * against the chunk edge nearest it, so a town reads as buildings lining a square; elsewhere the biome under the chunk
 * centre picks the table (farms and roadside stops on grassland, lodges and ranger stations in forest, bunkers and relay
 * huts on highland, lighthouses and motels on the coast). Up to SETTLE_TRIES origins are tried against `terrainOk`.
 */
export function planSettlementChunk(seed: number, cx: number, cy: number, env: SiteEnv = {}): SettlementPlan | undefined {
  if (planAbandonedChunkForMap(seed, cx, cy)) return undefined;
  const town = townAt(seed, cx, cy);
  if (hashU32(seed, cx, cy, 0x5E77) / 4294967296 >= (town ? TOWN_SITE_CHANCE : RURAL_SITE_CHANCE * radialSiteFactor(cx, cy))) return undefined;
  const rand = rng(hashU32(seed, cx, cy, 0x5E770001));
  const setting = settingOfTile(env.tileAt?.(cx * CHUNK_SIZE + (CHUNK_SIZE >> 1), cy * CHUNK_SIZE + (CHUNK_SIZE >> 1)));
  const kind = pickSettlementKind(rand, town ? "town" : setting); if (kind === undefined) return undefined;
  let rot = rand() * 4 | 0;
  let face: "s" | "w" | "n" | "e" | undefined;
  if (town && (town.cx !== cx || town.cy !== cy)) {
    const dx = town.cx - cx, dy = town.cy - cy;
    // rot 0 puts the plan's front (south) door south, 1 west, 2 north, 3 east (rotPoint)
    face = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "e" : "w") : (dy > 0 ? "s" : "n");
    rot = face === "s" ? 0 : face === "w" ? 1 : face === "n" ? 2 : 3;
  }
  const { w, h } = settleSize(kind, rot);
  const margin = 2;
  if (w + margin * 2 > CHUNK_SIZE || h + margin * 2 > CHUNK_SIZE) return undefined;
  const ruin = 0.18 + rand() * 0.62;
  const spanX = CHUNK_SIZE - w - margin * 2 + 1, spanY = CHUNK_SIZE - h - margin * 2 + 1;
  const x0 = cx * CHUNK_SIZE + margin, y0 = cy * CHUNK_SIZE + margin;
  const cands: [number, number][] = [];
  for (let i = 0; i < SETTLE_TRIES; i++) {
    let ox = x0 + ((rand() * spanX) | 0), oy = y0 + ((rand() * spanY) | 0);
    // town lots: the first tries hug the chunk edge facing the square (the "street" side)
    if (face && i < 3) { if (face === "s") oy = y0 + spanY - 1; else if (face === "n") oy = y0; else if (face === "e") ox = x0 + spanX - 1; else ox = x0; }
    cands.push([ox, oy]);
  }
  // ADR-680/682: rural chunks add bench-core origins as a FALLBACK (towns keep their street
  // seating above): a bench origin passes the single-level gate by construction, but benches
  // trace hillside contours — when they led the candidate list (ADR-680) 95% of sites sat on
  // bench cores and the ruins drew the contour lines across the map. Uniform tries lead now;
  // a bench candidate is picked only when no uniform try passes terrainOk.
  if (!town) for (const r of benchOriginRanges(seed, cx, cy, w, h)) cands.push([r.x0 + ((rand() * (r.x1 - r.x0 + 1)) | 0), r.y0 + ((rand() * (r.y1 - r.y0 + 1)) | 0)]);
  const pick = env.terrainOk ? cands.find(([ox, oy]) => env.terrainOk!(ox, oy, w, h)) ?? cands[0]! : cands[0]!;
  // ADR-595/623: the start areas stay open country — no settlement building within SPAWN_BUILDING_CLEAR of a real spawn point
  if (nearSpawn(seed, pick[0], pick[1], w, h)) return undefined;
  return { originX: pick[0], originY: pick[1], kind, rot, ruin, width: w, height: h, town: !!town, setting: town ? "town" : setting };
}

/** ADR-595: the live world as a SiteEnv (tiles and the single-level gate from its terrain view). */
export function worldSiteEnv(world: World): SiteEnv {
  const terrain = world.getResource(TerrainRes);
  if (!terrain) return {};
  return { tileAt: (x, y) => terrain.tileAt(x, y), terrainOk: (ox, oy, w, h) => sitePadOk(world, ox, oy, w, h) };
}

/** ADR-595: a realistic (settlement) site standing or being stamped in this chunk — for discoveries. */
export function settlementSiteInChunk(world: World, cx: number, cy: number): AbandonedKindId | undefined {
  const m = siteMarkerInChunk(world, cx, cy);
  if (m !== undefined) { const k = (world.getField(m, AbandonedSite, "kind") ?? 0) as AbandonedKindId; return isRealisticKind(k) ? k : undefined; }
  const x0 = cx * CHUNK_SIZE, y0 = cy * CHUNK_SIZE;
  for (const e of queueOf(world).values()) if (e.originX >= x0 && e.originX < x0 + CHUNK_SIZE && e.originY >= y0 && e.originY < y0 + CHUNK_SIZE && isRealisticKind(e.plan.kind)) return e.plan.kind;
  return undefined;
}

/** ADR-586: one abandoned site as the maps show it — the site's footprint origin and size. */
export interface MapAbandonedSite { originX: number; originY: number; kind: AbandonedKindId; width: number; height: number }

/**
 * ADR-682: the pure-generator twin of sitePadOk — the pre-682 map gate's tile rules (no water,
 * no unbuildable unless shallow) with the single-level rule replaced by the levelling cap:
 * the footprint's levels may span at most PAD_MAX_SPREAD, because the stamp grades such a
 * footprint to its median before placing (levelSitePad). Two-tier scan (ADR-683).
 */
function mapPadOk(sampleAt: (x: number, y: number) => { tile: number; height: number }, ox: number, oy: number, w: number, h: number): boolean {
  const defs = defaultDefs();
  const tileAt = (x: number, y: number): number => sampleAt(x, y).tile;
  let lo = Infinity, hi = -Infinity;
  const check = (x: number, y: number): boolean => {
    const s = sampleAt(x, y);
    if (isWaterId(s.tile)) return false;
    if (defs.worldgen.unbuildableTiles.has(s.tile) && waterDepthAt(tileAt, x, y, defs.movement.shallowRadius) !== WaterDepth.Shallow) return false;
    if (s.height < lo) lo = s.height;
    if (s.height > hi) hi = s.height;
    return hi - lo <= PAD_MAX_SPREAD;
  };
  // ADR-683: two-tier scan. A coarse every-other-tile lattice runs first — a water tile,
  // a hard unbuildable tile, or a >cap spread ON the lattice is a definitive rejection,
  // so most failing candidates die at ~a quarter of the full scan's samples. Candidates
  // the lattice passes get the complete scan below, so the verdict is exactly the full
  // scan's: the lattice can only reject early, never accept.
  for (let y = oy; y < oy + h; y += 2) for (let x = ox; x < ox + w; x += 2) if (!check(x, y)) return false;
  if (!check(ox + w - 1, oy) || !check(ox, oy + h - 1) || !check(ox + w - 1, oy + h - 1)) return false;
  for (let y = oy; y < oy + h; y++) for (let x = ox; x < ox + w; x++) if (!check(x, y)) return false;
  return true;
}

/** ADR-586: footprint sizes per (kind, rot), built once — the layouts themselves are pure. */
const mapSiteSizes = new Map<string, { w: number; h: number }>();

/**
 * ADR-586: planAbandonedChunk without building the site's layout — identical rolls (the
 * 0x51CE0001 stream is consumed by the one shared rollLegacySite (ADR-682: kind, rot, the
 * terrain-checked origin search, ruin);
 * buildKind/rotateBuilt draw from no stream), with the footprint size served from
 * mapSiteSizes instead of a fresh build. Exists because a map survey enumerates up to
 * ~300k chunks and a full layout build per planned chunk costs seconds; the adr586 test
 * pins this function to planAbandonedChunk over thousands of chunks so the two cannot drift.
 */
export function planAbandonedChunkForMap(seed: number, cx: number, cy: number): { originX: number; originY: number; kind: AbandonedKindId; rot: number; ruin: number; width: number; height: number } | undefined {
  if (hashU32(seed, cx, cy, 0xC40CE) / 4294967296 >= SITE_CHANCE * radialSiteFactor(cx, cy)) return undefined;
  // ADR-680: the same rollLegacySite the chunk planner runs (sizes memoised) — roll-for-roll by construction.
  return rollLegacySite(seed, cx, cy, (kind, rot) => {
    const key = `${kind}:${rot}`;
    let size = mapSiteSizes.get(key);
    if (!size) { const b = rotateBuilt(buildKind(kind), rot); size = { w: b.w, h: b.h }; mapSiteSizes.set(key, size); }
    return size;
  });
}

/**
 * ADR-586: the abandoned sites the chunk-load stamper WILL place in the chunk range
 * [cx0..cx1] x [cy0..cy1] of a fresh world with this seed — for the world-generation survey
 * map and the in-game world map. Pure function of (seed, generator sampler): per chunk it
 * runs planAbandonedChunkForMap (= planAbandonedChunk), then applies the same two seed-only
 * gates stampAbandonedSite applies before queueing (the spawn exclusion and the strict
 * pad terrain gate (ADR-682: spread <= PAD_MAX_SPREAD, graded flat at stamp), via mapPadOk with the shipped data defs — the defs
 * every production world uses). The live-state gates (an existing marker, a busy footprint)
 * cannot apply to a fresh-world survey. Player terrain edits after a chunk first loads can
 * change what a later re-stamp would do; the maps show the seed's sites, as the discovery
 * journal (ADR-498) records them. Guarded against drift by
 * adr586_map_abandoned_sites.test.ts, which stamps real chunks in a generator-backed world
 * and requires the two site sets to be identical.
 */
export function mapAbandonedSites(seed: number, sampleAt: (x: number, y: number) => { tile: number; height: number }, cx0: number, cy0: number, cx1: number, cy1: number): MapAbandonedSite[] {
  const out: MapAbandonedSite[] = [];
  // ADR-683: this function's gates and the settlement layer's candidate checks read
  // through one memoised sampler — they overlap heavily (the same footprint is gated,
  // then re-gated by the settlement pick), and a generator sample is the survey's
  // dominant cost, so caching each tile for the span of one call makes re-reads free.
  // The legacy planner is NOT lent this sampler (see rollLegacySite: its origin search
  // must stay on the seed's bench generator for map/stamp parity). The cache is dropped
  // when the call returns (and cleared past ~300k tiles, bounding memory).
  const cache = new Map<string, { tile: number; height: number }>();
  const memo = (x: number, y: number): { tile: number; height: number } => {
    const k = `${x},${y}`;
    let v = cache.get(k);
    if (!v) {
      if (cache.size > 300_000) cache.clear();
      v = sampleAt(x, y); cache.set(k, v);
    }
    return v;
  };
  for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
    const planned = planAbandonedChunkForMap(seed, cx, cy); if (!planned) continue;
    if (nearSpawn(seed, planned.originX, planned.originY, planned.width, planned.height)) continue;
    if (!mapPadOk(memo, planned.originX, planned.originY, planned.width, planned.height)) continue;
    out.push({ originX: planned.originX, originY: planned.originY, kind: planned.kind, width: planned.width, height: planned.height });
  }
  // ADR-595: the settlement layer, with the same terrain gate the stamper applies
  const terrainOk = (ox: number, oy: number, w: number, h: number): boolean => mapPadOk(memo, ox, oy, w, h);
  for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
    const sp = planSettlementChunk(seed, cx, cy, { tileAt: (x, y) => memo(x, y).tile, terrainOk }); if (!sp) continue;
    if (nearSpawn(seed, sp.originX, sp.originY, sp.width, sp.height) || !terrainOk(sp.originX, sp.originY, sp.width, sp.height)) continue;
    out.push({ originX: sp.originX, originY: sp.originY, kind: sp.kind, width: sp.width, height: sp.height });
  }
  return out;
}

/**
 * ADR-382: chunk-load entry point. Plans the chunk's site (if any) and starts the time-sliced
 * stamp; the site completes over the next few ticks via the gameplay.abandonedStamps pump.
 * Returns undefined when the chunk has no site, otherwise the stamp's live handle (see
 * StampResult.pending) — a re-load while a stamp is pending returns the same handle.
 *
 * ADR-384: one site per chunk. A site stamped at a relocated origin still owns the chunk, so
 * a reload after the terrain changed under it must not relocate to a new origin and stamp a
 * second site there — the marker in the chunk is the record, and the chunk is skipped. (The
 * guard lives here, not in stampAbandonedSite: direct callers of that primitive may stamp
 * several sites in one chunk on purpose — ADR-337's claim tests do — while the chunk-load
 * planner plans at most one site per chunk.)
 */
export function stampAbandonedChunk(world: World, key: ChunkKey | { cx: number; cy: number }): StampResult | undefined {
  const { cx, cy } = typeof key === "number" || typeof key === "string" ? parseChunkKey(key as ChunkKey) : key;
  const legacy = takeLegacyChunk(world, cx, cy);
  const stored = takeStoredChunk(world, cx, cy);
  // ADR-594: the chunk's existing marker is the record of its site. A saved site is restored from its own marker (kind,
  // origin), never re-planned: the kind table can grow, and a re-plan must not stamp a second site beside the saved one.
  const existing = siteMarkerInChunk(world, cx, cy);
  if (existing !== undefined) {
    if (legacy) restoreIntactSite(world, existing);
    const kind = (world.getField(existing, AbandonedSite, "kind") ?? 0) as AbandonedKindId;
    return { marker: existing, placed: [], omitted: 0, skipped: true, kind, stories: 1, garden: false, pen: false, pending: false };
  }
  const plan = planAbandonedChunk(world.seed, cx, cy);
  if (plan) return stampAbandonedSite(world, plan.originX, plan.originY, { kind: plan.kind, rot: plan.rot, ruin: plan.ruin });
  // ADR-595: the settlement layer fills chunks the legacy planner leaves empty. A chunk read from a save only ever
  // finishes a settlement stamp a restart cut off; it never grows a new building beside what players already know.
  const sp = planSettlementChunk(world.seed, cx, cy, worldSiteEnv(world));
  if (!sp) return undefined;
  return stampAbandonedSite(world, sp.originX, sp.originY, { kind: sp.kind, rot: sp.rot, ruin: sp.ruin, ...(stored ? { resumeOnly: true } : {}) });
}

function siteMarkerInChunk(world: World, cx: number, cy: number): Entity | undefined {
  if (!world.isRegistered(AbandonedSite)) return undefined;
  const x0 = cx * CHUNK_SIZE, y0 = cy * CHUNK_SIZE;
  for (const e of world.query([AbandonedSite])) {
    const ox = world.getField(e, AbandonedSite, "originX")!, oy = world.getField(e, AbandonedSite, "originY")!;
    if (ox >= x0 && ox < x0 + CHUNK_SIZE && oy >= y0 && oy < y0 + CHUNK_SIZE) return e;
  }
  return undefined;
}

/**
 * ADR-594: chunks loaded from a save written before abandoned structures spawned intact (persistence marks them via
 * legacyChunk: record tick below the world's intact stamp). Consumed once, by the chunk-load hook.
 */
const legacyChunks = new WeakMap<World, Set<string>>();
export function markLegacyAbandonedChunk(world: World, cx: number, cy: number): void {
  let s = legacyChunks.get(world); if (!s) legacyChunks.set(world, (s = new Set()));
  s.add(`${cx},${cy}`);
}
function takeLegacyChunk(world: World, cx: number, cy: number): boolean {
  const s = legacyChunks.get(world); return !!s && s.delete(`${cx},${cy}`);
}

/**
 * ADR-595: chunks loaded from storage (any save tick), reported by persistence (`WorldPersistence` option `storedChunk`)
 * just before the chunk-load hook. Consumed once by stampAbandonedChunk: such a chunk gets no NEW settlement site.
 */
const storedChunks = new WeakMap<World, Set<string>>();
export function markStoredChunk(world: World, cx: number, cy: number): void {
  let s = storedChunks.get(world); if (!s) storedChunks.set(world, (s = new Set()));
  s.add(`${cx},${cy}`);
}
function takeStoredChunk(world: World, cx: number, cy: number): boolean {
  const s = storedChunks.get(world); return !!s && s.delete(`${cx},${cy}`);
}

/**
 * ADR-594: bring a site stamped by the old (ruined) generator up to the intact plan. Runs once per legacy chunk,
 * and only for an unclaimed site (a claimed one is the player's, rebuilt however they chose). The plan is
 * recomputed from the same (seed, origin, kind, rot, ruin) the original stamp used, so each unowned piece standing
 * at a planned slot (same key, position, level) is healed to full HP / damage stage 0, and each missing slot is
 * queued on the normal time-sliced pump (same ordering, roof retries, own seeded loot stream for new containers).
 * Nothing standing is ever duplicated — matching is per slot — and existing containers keep whatever loot they hold.
 * Player-owned pieces are never touched.
 */
function restoreIntactSite(world: World, marker: Entity): void {
  if (!isAuthority(world) || (world.getField(marker, AbandonedSite, "claimed") ?? 0) !== 0) return;
  const ox = world.getField(marker, AbandonedSite, "originX")!, oy = world.getField(marker, AbandonedSite, "originY")!;
  const kind = (world.getField(marker, AbandonedSite, "kind") ?? 0) as AbandonedKindId;
  const key = stampKey(ox, oy);
  if (queueOf(world).has(key)) return;
  // The marker keeps kind + origin; the rotation is the one whose plan matches the most standing pieces. `ruin` is passed
  // (any value) because the original chunk stamp passed one, which is what fixes the tier roll on the plan stream.
  let plan: PlannedSite | undefined; let best = -1;
  for (let rot = 0; rot < 4; rot++) {
    const cand = planAbandonedSite(world.seed, ox, oy, { kind, rot, ruin: 0.5 });
    let score = 0;
    for (const e of world.query([BuildPiece, Transform])) {
      const x = world.getField(e, Transform, "x")!, y = world.getField(e, Transform, "y")!;
      if (x < ox - 0.05 || x >= ox + cand.width + 0.05 || y < oy - 0.05 || y >= oy + cand.height + 0.05) continue;
      if (cand.pieces.some((sp) => (sp.role === "deck" || sp.role === "wall") && pieceMatches(world, e, sp))) score++;
    }
    if (score > best) { best = score; plan = cand; }
  }
  if (!plan || best <= 0) return;
  const live: Entity[] = [];
  for (const e of world.query([BuildPiece, Transform])) {
    const x = world.getField(e, Transform, "x")!, y = world.getField(e, Transform, "y")!;
    if (x < plan.originX - 0.05 || x >= plan.originX + plan.width + 0.05 || y < plan.originY - 0.05 || y >= plan.originY + plan.height + 0.05) continue;
    const owner = world.isRegistered(PieceOwner) ? world.getField(e, PieceOwner, "player") ?? 0 : 0;
    const tribe = world.isRegistered(Tribe) ? world.getField(e, Tribe, "id") ?? 0 : 0;
    if (owner === 0 && tribe === 0) live.push(e);
  }
  const used = new Set<Entity>(); const missing: PlannedPiece[] = [];
  const heal = (e: Entity): void => {
    used.add(e);
    const cap = maxHpOf(world, e);
    if (cap <= 0) return;
    if ((world.getField(e, BuildPiece, "hp") ?? cap) !== cap) world.setField(e, BuildPiece, "hp", cap);
    if ((world.getField(e, BuildPiece, "damageStage") ?? 0) !== 0) world.setField(e, BuildPiece, "damageStage", 0);
  };
  const unmatched: PlannedPiece[] = [];
  for (const spec of plan.pieces) {
    const found = live.find((e) => !used.has(e) && pieceMatches(world, e, spec));
    if (found) heal(found); else unmatched.push(spec);
  }
  // A furnishing the stamp re-seated (placeSpec fallback) stands off its planned slot: it still counts as that spec's piece
  // (same key, same floor), so it is healed, never duplicated.
  for (const spec of unmatched) {
    const typeId = (() => { try { return gameplayDefs(world).pieceId(spec.key); } catch { return -1; } })();
    const moved = FALLBACK_ROLES.has(spec.role) ? live.find((e) => !used.has(e) && world.getField(e, BuildPiece, "type") === typeId && pieceLevel(world, e) === spec.level) : undefined;
    if (moved) heal(moved); else missing.push(spec);
  }
  if (missing.length === 0) return;
  const ordered = missing.sort((a, b) => a.level - b.level || PHASE[a.role] - PHASE[b.role]);
  const result: StampResult = { marker, placed: [], omitted: 0, skipped: false, kind: plan.kind, stories: plan.stories, garden: plan.garden, pen: plan.pen, pending: true };
  queueOf(world).set(key, {
    key, originX: plan.originX, originY: plan.originY, plan, ordered, next: 0, placed: result.placed, retry: [], retryPasses: 0,
    lootRand: rng(hashU32(world.seed, plan.originX, plan.originY, 0x1A7E590)), restoreMarker: marker, result,
  });
}

export function siteOf(world: World, target: Entity): Entity | undefined {
  if (!world.isRegistered(AbandonedSite)) return undefined;
  if (world.has(target, AbandonedSite)) return target;
  const t = world.get(target, Transform); if (!t) return undefined;
  for (const e of world.query([AbandonedSite])) {
    const ox = world.getField(e, AbandonedSite, "originX")!, oy = world.getField(e, AbandonedSite, "originY")!;
    const w = world.getField(e, AbandonedSite, "width") ?? 8, h = world.getField(e, AbandonedSite, "height") ?? 8;
    if (t.x >= ox - 0.6 && t.x <= ox + w + 0.6 && t.y >= oy - 0.6 && t.y <= oy + h + 0.6) return e;
  }
  return undefined;
}

export function siteUnclaimed(world: World, marker: Entity): boolean {
  return (world.getField(marker, AbandonedSite, "claimed") ?? 0) === 0;
}

export function reclaimAbandonedSite(world: World, actor: Entity, target: Entity): number {
  const marker = siteOf(world, target); if (!marker) return BuildFail.InvalidTarget;
  const claimed = world.getField(marker, AbandonedSite, "claimed") ?? 0;
  const pid = world.isRegistered(PlayerId) ? world.getField(actor, PlayerId, "id") ?? 0 : 0;
  if (claimed) return (world.getField(marker, AbandonedSite, "claimedBy") ?? 0) === pid ? 0 : BuildFail.NoPrivilege;
  const tribe = tribeOf(world, actor);
  const ox = world.getField(marker, AbandonedSite, "originX")!, oy = world.getField(marker, AbandonedSite, "originY")!;
  const w = world.getField(marker, AbandonedSite, "width") ?? 8, h = world.getField(marker, AbandonedSite, "height") ?? 8;
  const at = world.get(target, Transform);
  const covered = (at && hasOwnClaim(world, actor, at.x, at.y)) || hasOwnClaim(world, actor, ox + w / 2, oy + h / 2);
  if (!covered) return BuildFail.NeedClaim;
  for (const e of world.query([BuildPiece, Transform])) {
    const x = world.getField(e, Transform, "x")!, y = world.getField(e, Transform, "y")!;
    if (x < ox - 0.6 || x > ox + w + 0.6 || y < oy - 0.6 || y > oy + h + 0.6) continue;
    const owner = world.isRegistered(PieceOwner) ? world.getField(e, PieceOwner, "player") ?? 0 : 0;
    if (owner !== 0 && owner !== pid) continue;
    const existing = world.getField(e, Tribe, "id") ?? 0;
    if (existing !== 0 && existing !== tribe) continue;
    if (pid && world.isRegistered(PieceOwner)) {
      if (world.has(e, PieceOwner)) world.setField(e, PieceOwner, "player", pid);
      else world.add(e, PieceOwner, { player: pid });
    }
    if (tribe) {
      if (world.has(e, Tribe)) world.setField(e, Tribe, "id", tribe);
      else world.add(e, Tribe, { id: tribe });
    }
  }
  world.setField(marker, AbandonedSite, "claimed", 1);
  world.setField(marker, AbandonedSite, "claimedBy", pid);
  return 0;
}

export function nearbyAbandonedWork(world: World, x: number, y: number, radius = ABANDONED_SCAN_RADIUS): { marker: Entity; x: number; y: number; repair?: Entity; reclaim: boolean } | undefined {
  if (!world.isRegistered(AbandonedSite)) return undefined;
  const r2 = radius * radius; let best: { marker: Entity; x: number; y: number; repair?: Entity; reclaim: boolean } | undefined; let bd = Infinity;
  for (const m of world.query([AbandonedSite, Transform])) {
    const mx = world.getField(m, Transform, "x")!, my = world.getField(m, Transform, "y")!;
    const d = (mx - x) * (mx - x) + (my - y) * (my - y); if (d > r2 || d >= bd) continue;
    const ox = world.getField(m, AbandonedSite, "originX")!, oy = world.getField(m, AbandonedSite, "originY")!;
    const w = world.getField(m, AbandonedSite, "width") ?? 8, h = world.getField(m, AbandonedSite, "height") ?? 8;
    const reclaim = siteUnclaimed(world, m);
    let repair: Entity | undefined;
    for (const e of world.query([BuildPiece, Transform])) {
      const px = world.getField(e, Transform, "x")!, py = world.getField(e, Transform, "y")!;
      if (px < ox - 0.6 || px > ox + w + 0.6 || py < oy - 0.6 || py > oy + h + 0.6) continue;
      const max = maxHpOf(world, e);
      if (world.getField(e, BuildPiece, "hp")! < max * 0.95) { repair = e; break; }
    }
    best = { marker: m, x: mx, y: my, ...(repair !== undefined ? { repair } : {}), reclaim }; bd = d;
  }
  return best;
}

export function catalogHas(kind: AbandonedKindId): { stories: number; garden: boolean; pen: boolean; w: number; h: number } {
  const b = buildKind(kind);
  return { stories: b.stories, garden: b.garden, pen: b.pen, w: b.w, h: b.h };
}

let abandonedHooked = false;
export function installAbandonedStructures(_world: World): void {
  if (!abandonedHooked) {
    abandonedHooked = true;
    addChunkLoadHook((w, key) => { if (isAuthority(w)) stampAbandonedChunk(w, key); });
  }
  // ADR-382: the time-slice pump itself is a gameplay system now — "gameplay.abandonedStamps"
  // in GAMEPLAY_SYSTEM_ORDER (install.ts), so it runs once per tick on every world installed
  // through installGameplay (server, singleplayer, tests). A chunk loaded by server.chunks
  // (registered later, same phase) gets its first slice on the next tick. On a client world
  // the queue is always empty (stamps are authority-only), so this is a single empty-map
  // check per tick. Kept out of the hook guard above: the hook is once-per-process, the
  // system is per-world.
}

