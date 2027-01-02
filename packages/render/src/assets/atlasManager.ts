import { defaultSwayForKey, isWindsockKey } from "../wind.js";
import { reportRenderError } from "../report.js";
/**
 * AtlasManager: GPU side of the @engine/assets registry.
 *
 * - Loads atlas images (and optional `<atlas>_emissive.png` masks) through core's ref-counted
 *   AssetManager, packs every atlas image into layers of ONE RGBA8 TEXTURE_2D_ARRAY (default 2048²,
 *   mipmapped) plus a parallel emissive array with the identical layout, so all sprites from all
 *   atlases draw in a single instanced call.
 * - Scale pages (Atlas.pages, ADR-070): the page for the current quality tier's target scale is picked with
 *   AssetRegistry.pickPage(atlas, scale) and packed instead of the 1x image; frame sizes stay in 1x px, only the
 *   uv rect changes. Mask pages (Atlas.masks emissive/sheen/sway/tintmask) share the 1x layout and are sampled by
 *   the same UVs: they are resized to the chosen page on upload, so one mask covers every scale.
 * - Status tint table (RGBA32F, 8 texels/row): row 0 = global status tints (render_tuning), one row per sprite with
 *   SpriteDef.tints overrides. The row index rides in the frame table flags.
 * - Builds a frame table (RGBA32F texture, 2 texels/entry: uv rect, size+layer+flags; flags = mask bits | tintRow << 4)
 *   indexed by `atlasBase[atlasId] + frameIndex`. Grid atlases use the manifest grid; TexturePacker
 *   atlases supply a RectTable (see texturePacker.ts).
 * - Precomputes per-sprite animation tables at load time so render-time resolution is array math
 *   (never string lookups).
 * - Wearable streaming (VRAM budget): atlases used only by cosmetics wearables are "lazy". They are not loaded at
 *   rebuild; a slot pool (extra layers of the same arrays, sized from the budget left after the resident art) holds
 *   the pages in use. pageReady(sprite) requests a page (fetch + createImageBitmap, resized to the pool scale, own
 *   mip chain) and returns false until it is uploaded, so callers draw a fallback (body only). Pages are
 *   refcounted by LayerCache entries (retainSprite/releaseSprite) and evicted LRU (unreferenced first). Budget and
 *   bytes are tracked by gl/vram.ts VramAccountant (vramStats). Mips are counted in every estimate.
 * - Runtime switching: swapAtlas()/setTheme() replace atlas images (same layout & sprite keys -> same
 *   numeric ids), so ECS data is untouched. Old images are released (ref-counted) after the swap.
 */
import { isV2BodyKey, isV2WearKey } from "../character/charArt.js";
import { AnimState as CoreAnimState, ANIM_STATE_NAMES, type BodyType } from "@engine/core";
import { FRAME_ANIM } from "../frame-select.js";
import { AssetRegistry, type Animation, type Atlas, type DirFrameRect, type FrameRef } from "@engine/assets";
import { STATUS_TINTS, TINT_MODE_INDEX, type StatusTint, type StatusTintName } from "../style.js";
import type { AssetManager } from "@engine/core";
import type { RectTable } from "./texturePacker.js";
import { trimGridAtlas, type TrimFrame } from "./trimAtlas.js";
import { PageLRU, PRIO_NEAR, VramAccountant, rgbaBytes, type VramStats } from "../gl/vram.js";
import { blockBytes, GL_FORMAT, ktx2Target, loadKtx2, loadKtx2Rgba, type Ktx2Target } from "./ktx2.js";
import { downscaleRgbaBox, encodePalette } from "./palette.js";
import { assetFetchBlob, assetMetadataReady, contentImageDims, assetSlotStats, assetSourceStats, clearRetainedBlobs, decodeSlotStats, isLazyDollPageKey, resetAssetSlotPeak, resetDecodeSlotPeak, retainedBlobStats, withDecodeSlot } from "./asset-fetch.js";
import { WARMUP_MAX_PAGES, WARMUP_POLL_MS, WARMUP_PRIO, WARMUP_WINDOW_MS, isWarmupCandidate, sortWarmupKeys, warmupPageBudget, type WarmupResult } from "./warmup.js";
import type { CompressedTextureSupport } from "../gl/capabilities.js";
import type { AtlasGl } from "./atlasGl.js";
import { isEnclosurePieceKey, lCornerArmPiece, streamingFallbackKeys } from "../building/modular.js";

export const NO_HEAD_OFFSET: Readonly<{ x: number; y: number }> = Object.freeze({ x: 0, y: 0 });
/** Held-item hand anchor of one character frame (Art hands.json). */
export interface HandAnchor { x: number; y: number; angle: number; len?: number; behind: boolean }
export type MaskName = "sheen" | "sway" | "tintmask";
/** ADR-906: may the settle fetch phase skip this atlas entirely? Only when the retained
 *  bitmap provably came from the same sources this rebuild would fetch: same colour and
 *  emissive URLs, emissive actually present when one is named, and the retained mask set
 *  exactly covers every named mask with a URL among its candidates. Anything else takes
 *  the normal fetch path (a failed boot fetch still gets its settle retry). */
export function retainedFetchSkip(
  r: { colourUrl: string; emisUrl: string | null; maskUrls: Partial<Record<MaskName, string>>; emis: unknown },
  pageUrl: string, emisUrl: string | null,
  masks: Partial<Record<MaskName, string | string[]>> | undefined,
): boolean {
  if (r.colourUrl !== pageUrl || r.emisUrl !== emisUrl) return false;
  if (emisUrl && !r.emis) return false;
  for (const m of ["sheen", "sway", "tintmask"] as const) {
    const cands = masks?.[m] === undefined ? [] : Array.isArray(masks[m]) ? masks[m] as string[] : [masks[m] as string];
    const kept = r.maskUrls[m];
    if (!cands.length) { if (kept) return false; }
    else if (!kept || !cands.includes(kept)) return false;
  }
  return true;
}
/** Frame-table flag bits (low 4 bits of the flags float; tint row = flags >> 4). */
export const FrameBits = { Emissive: 1, Sheen: 2, Sway: 4, TintMask: 8 } as const;
/**
 * Where an atlas' images live. `pages` = extra scale pages (1x = url). `masks`: one URL or candidate URLs tried in
 * order (explicit manifest path, then sibling `<atlas>_<mask>.png`, then a fallback folder); missing ones are skipped.
 */
export interface AtlasSource { url: string; emissiveUrl?: string | null; rects?: RectTable; pages?: { scale: number; url: string; /** KTX2 twin of this page */ ktx2?: string; /** KTX2 twins of this page's masks (Art 64a18d2: body tintmask@2x) */ masksKtx2?: Partial<Record<MaskName, string>> }[]; masks?: Partial<Record<MaskName, string | string[]>>;
  /** KTX2 twins (Art 211785f): colour page (ETC1S) and masks (UASTC). Used for the streamed wearable pool when a transcode target exists. */
  ktx2?: string; masksKtx2?: Partial<Record<MaskName, string>> }
export type ImageLike = ImageBitmap | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas;

/**
 * AnimState.state -> animation names tried in order. Indexed by core's wire-stable AnimState (ADR-093); never use
 * numeric literals here. Unknown / out-of-range states resolve to idle.
 */
const STATE_ANIM_TABLE: Record<CoreAnimState, readonly string[]> = {
  [CoreAnimState.Idle]: ["idle"], [CoreAnimState.Walk]: ["walk"], [CoreAnimState.Run]: ["run", "gallop", "walk"], // ADR-319: mount sheets name their run `gallop`
  [CoreAnimState.Attack]: ["attack"], [CoreAnimState.Hurt]: ["hit", "hurt", "idle"], [CoreAnimState.Die]: ["death", "die", "idle"],
  [CoreAnimState.Gather]: ["gather", "idle"], [CoreAnimState.Build]: ["build", "idle"],
  // animals: manifest anims `eat` / `graze`, each falls back to the other, then idle
  [CoreAnimState.Eat]: ["eat", "graze", "idle"], [CoreAnimState.Graze]: ["graze", "eat", "idle"],
  // zombies: zombie_*_shamble / _crawl / _feed (pack wave 2)
  [CoreAnimState.Shamble]: ["shamble", "walk"], [CoreAnimState.Crawl]: ["crawl", "shamble", "walk"], [CoreAnimState.Feed]: ["feed", "attack", "idle"],
  // vehicle riders (ADR-101): `sit`, else idle (the body crops the legs anyway)
  [CoreAnimState.Sit]: ["sit", "idle"],
  [CoreAnimState.Swim]: ["swim", "walk", "idle"], [CoreAnimState.Punch]: ["punch", "attack", "idle"],
  // ADR-128 gathering/consume: dedicated frames when the pack has them, else the swing/eat they read as
  [CoreAnimState.Harvest]: ["harvest", "gather", "punch", "attack", "idle"], [CoreAnimState.Chop]: ["chop", "attack", "punch", "idle"],
  [CoreAnimState.Mine]: ["mine", "attack", "punch", "idle"], [CoreAnimState.Drink]: ["drink", "eat", "idle"],
  // ADR-241 v2 player states (default chains; character/animChain.ts picks walk / weapon / bed variants per entity)
  [CoreAnimState.Block]: ["block", "idle"], [CoreAnimState.Aim]: ["bow_draw", "gun_aim", "idle"],
  [CoreAnimState.Crouch]: ["crouch_idle", "idle"], [CoreAnimState.Carry]: ["carry_idle", "idle"], [CoreAnimState.Sleep]: ["sleep", "sit", "idle"],
  [CoreAnimState.BlockHit]: ["block_hit", "block", "idle"],
};
export const STATE_ANIMS: readonly (readonly string[])[] = ANIM_STATE_NAMES.map((_, i) => STATE_ANIM_TABLE[i as CoreAnimState] ?? ["idle"]);
/** @deprecated use core `AnimState` (ADR-093); kept as an alias so render callers read one numbering. */
export { CoreAnimState as AnimStateId };

/** ADR-380: exported so buildSpriteTables (public) can name its tables in its signature. */
export interface SpriteRT {
  atlasIdx: number; anchorX: number; anchorY: number;
  anims: Animation[];
  /** per anim: atlas index of each dirFrames entry (facing-split pages, Art 62e55cf), or null (legacy layout via frame()) */
  dirAt: (Int32Array | null)[];
  /** per anim: atlas-local frame of each dirFrames entry (`frame`, or the shared extra entry of an explicit `rect`) */
  dirF: (Int32Array | null)[];
  /** state -> index into anims */
  stateAnim: Int16Array;
  /** "damaged"/"damage1.." frames for build pieces: list of frame indices per stage (stage 0 = idle). */
  damage: number[];
  /** From the manifest's `building` block: footprint, layer, frames[rotation][damageStage]. */
  building?: { fw: number; fh: number; layer: number; frames: number[][] };
}
/** ADR-380: exported so buildSpriteTables (public) can name its atlas rows in its signature. */
export interface AtlasRT { key: string; id: number; source: AtlasSource; img: ImageLike | null; emis: ImageLike | null; scale: number;
  masks: Partial<Record<MaskName, ImageLike>>; maskUrls: Partial<Record<MaskName, string>>; base: number; count: number; fw: number; fh: number; cols: number; layer: number; px: number; py: number;
  /** streamed wearable page: not loaded at rebuild (see header); w1/h1 = 1x page size */ lazy?: { w1: number; h1: number; state: 0 | 1 | 2; pool: number; prio?: number };
  /** ADR-647: palette texture layer (the pool LRU slot) while this page is resident in a palette pool. */
  palSlot?: number;
  /** budget tier: cold art is downscaled before hot art (see fitBudget) */ cold?: boolean;
  /** ADR-512: trim-repacked grid atlas: per frame, its rect in the packed page and its offset inside the grid cell (1x px) */ trim?: TrimFrame[];
  /** ADR-558: images were decoded ONCE at fitBudget's final scale (decode-at-scale); the fit resize pass skips this atlas. */ preScaled?: boolean;
  /** ADR-905: side images already at side-array size (retained bitmap reuse); halveSide skips. */ sideDone?: boolean;
  /** ADR-558: the per-atlas scale planFit chose for this rebuild (1 = full res); set by planFit, read by the decode/resize step. */ fitK?: number;
  /** explicit dirFrames rects (deduped), frame-table entries n0.. after the grid/TexturePacker frames */ extra?: { n0: number; rects: DirFrameRect[]; byKey: Map<string, number>; /** ADR-190: same index by rect object (no string key per lookup) */ byRect: Map<DirFrameRect, number> } }
/** One streaming pool (wearables, vehicles): own slot geometry, layers and LRU; all pools share the VRAM accountant. */
/** ADR-220: pool classes holding paper-doll character art: always RGBA8 from the PNG, never ETC1S. */
export const LOSSLESS_CHAR_MIN_MB = 448;
/**
 * ADR-220: character pages are uploaded from the PNG (RGBA8, exact) instead of the ETC1S twin when the atlas budget is a
 * desktop or ultra-console one (>= 448 MB). Lower budgets (console 256, mobile 128, lowmem/safe 160) cannot hold the 4x larger wear
 * working set without crushing vehicles/buildings to 0.25x (measured: 130 -> 246 MB at 160), so they keep ETC1S.
 */
export function losslessCharPools(budgetMB: number): boolean { return budgetMB >= LOSSLESS_CHAR_MIN_MB; }
export const CHAR_POOL_CLS: ReadonlySet<PoolClass> = new Set<PoolClass>(["body", "wear", "deferred"]);
/**
 * ADR-647: palette storage for the character pools (engine slice 1, rescoped). Measured over the
 * whole customization pack at 1x and @2x (2026-12-03): wear pages use at most 68 unique RGBA
 * colours, body pages at most 625 — so wear encodes at 1 byte/texel, body at 2, and every page in
 * both pools fits the encoding (nothing in the set exceeds 65536 colours). Palette pages are
 * BIT-EXACT (ADR-510 rejected lossy compression of this art): below the lossless budget they
 * replace the lossy KTX2 tail for these pools; above it they replace RGBA8 at ~half the bytes.
 * Stays off until the palette upload path and the sprite-shader routing land (same batch).
 * Stage D (2026-12-03): both landed and gated, so the flag is ON — character pools now
 * page in as palette pages (bit-exact), replacing the lossy KTX2 tail below the lossless
 * budget and RGBA8 at ~half the bytes above it.
 */
export const PALETTE_POOLS_ENABLED = true;
export const PALETTE_POOL_BPI: Partial<Record<PoolClass, 1 | 2>> = { wear: 1, body: 2 };
interface Pool { k: number; sw: number; sh: number; /** slot pitch (16-aligned: KTX2 4x4 blocks stay aligned down to mip 2) */ pw: number; ph: number; cols: number; perLayer: number; first: number; layers: number; lru: PageLRU<string>; slotBytes: number; tint: boolean; emis: boolean; cls: PoolClass;
  /** wear pool: its own colour array (poolTex), KTX2-compressed (`fmt` = GL internal format) or RGBA8 (fmt null), `levels` mips only.
   *  ADR-647: `palette` set = the pool stores palette pages instead (index + palette + MID textures); `palLayerBytes` is its per-layer VRAM. */
  own?: { fmt: number | null; target: Ktx2Target | null; levels: number; palette?: 1 | 2; palLayerBytes?: number };
  /** ADR-900: PNG-only pool stored in the shared main RGBA array (no own array), planned
   *  before the palette/tail block so its layer indices stay inside the main array. Splitting
   *  PNG-only pages out of their pool is what lets the rest of the tail compress: one
   *  PNG-only atlas in a mixed pool used to flip the whole tail to RGBA8 (the stream pool's
   *  23 pvp/clan/raid sheets cost ~236 MB of extra allocation on the 256 MB phone plan). */
  shared?: boolean;
  /** ADR-900: storage class the planner charged for this pool (palette / shared main-array /
   *  compressed tail / RGBA own tail) — planOwn must land the same class, and poolMB/diag
   *  report it. Set by planPool. */
  storage?: PoolStorage }
export type PoolClass = "wear" | "veh" | "bld" | "body" | "stream" | "deferred" | "zombie";
/** ADR-900: how a pool's colour layers are stored (planner charge == upload allocation per class). */
export type PoolStorage = "palette" | "shared" | "comp" | "rgbaOwn";
/** ADR-797: creature sheets (the zombie family) get their own deferred pool group. The shared "deferred"
 * pool planned them at ~0.25x under phone budgets, so every zombie on screen rendered soft; the group
 * carries a 1x scale floor (planPool) and stream-class on-screen request/touch (streamPageReady), so a
 * drawn zombie pages its sheet in like a crop instead of drawing nothing until the warm lands. Palette
 * storage stays wear/body only: the sprite shader binds exactly two palette texture sets (W/B), and the
 * zombie pages (up to 1216x1520) exceed the body pool's 880x840 slot geometry — pooling them as "body"
 * would collapse the body pool to one page per layer. The 1x floor is the fix within the approved
 * scheduling/planning scope; palette storage for creatures would need a third shader palette set. */
export const ZOMBIE_SHEET_RE = /^zombies(_|$)/;
/** ADR-900: PNG-only stream sheets at or below this area (px) load resident (see atlasPoolSets). */
export const PNG_STREAM_RESIDENT_MAX_PX = 1048576;
/** Max mip levels of the compressed tail array: slot pitch is 16-aligned, so offsets stay 4x4-block aligned down to level 2. */
const OWN_MAX_LEVELS = 3;
/** Vehicle art pages kept resident at once (one page = one grouped Art sheet, ~1024^2 at 1x): desktop / low memory. */
// Every Art vehicle sheet fits 1020x1020 at 1x (ADR-518 true-scale pass: 88 pages, largest 936x1000 trimmed), so a 2048
// layer holds 4 slots (8 slots on the A16 plan: 2 layers at 1x, ~4.8 MB a slot); pinned by adr518_vehicles_true_scale.test.ts
/** ADR-520: low-memory was 6; at 1024 layers (one big sheet a layer) 7+ cars on screen left some undrawn. The A16 plan (2048 layers, 4 a layer) already rounded 6 up to 8. */
const VEH_POOL_SLOTS_DESKTOP = 8, VEH_POOL_SLOTS_LOWMEM = 8;
/** ADR-520: vehicle sheets at most this big (1x px, both sides) stream through the small-vehicle pool (bikes). */
export const VEH_SMALL_PX = 512;
/** every small sheet gets a slot (7 today: 2 layers at 1024, 1 at 2048), so a crowd of bikes never pages */
const VEH_SMALL_SLOTS = 8, VEH_SPLIT_MIN = 2;
/** ADR-520: the vehicle pages of the small pool (none unless at least VEH_SPLIT_MIN small and big pages each). */
export function vehSmallPages<T extends { lazy?: { w1: number; h1: number } }>(veh: readonly T[]): T[] {
  const small = veh.filter((a) => a.lazy !== undefined && a.lazy.w1 <= VEH_SMALL_PX && a.lazy.h1 <= VEH_SMALL_PX);
  return small.length >= VEH_SPLIT_MIN && veh.length - small.length >= VEH_SPLIT_MIN ? small : [];
}
/** Building tier pages (building_t1..t4) resident at once: every tier on desktop; 2 on <=256 MB budgets (a base mixes ~2 tiers). */
const BLD_POOL_SLOTS_DESKTOP = 4, BLD_POOL_SLOTS_LOWMEM = 4;
// ADR-400: rfx roof pages (2016 x <=408) get their own bld group so their slots are sized to them, not to a 1632-tall tier
// page, and never take a tier page's slot: a cabin's tier is two pages (a + b); 4 holds two tiers on a phone
const ROOF_POOL_SLOTS_DESKTOP = 6, ROOF_POOL_SLOTS_LOWMEM = 4; // ADR-211: one slot per tier page (0.7 MB each at 0.5x): 2 slots thrashed a mixed-tier base onto the legacy fallback art
/** Building tier sheets streamed per tier present nearby (BuildingTierStreamer): `building_t<N>` atlases from files. */
/** ADR-211 building tier pages, the ADR-511 stairs page, and (ADR-400) Art's continuous-roof pages rfx_t<N>_<a|b> and skins rfx_<skin>_t<N> (rfx_shk_t0/t1), which stream and evict with buildings. */
export function isStreamedBuildingAtlas(key: string, url: string): boolean { return BLD_STREAM_RE.test(key) && !/^(blob|data):/.test(url); }
const BLD_STREAM_RE = /^(?:building_t\d+|building_stairs|rfx_(?:[a-z]+_)?t\d+(?:_[a-z])?)$/, ROOF_PAGE_RE = /^rfx_/;
/** ADR-511: Art's per-tier stairs page (bld_stairs_t1..t4) streams with the buildings in a one-slot group of its own size, so it never takes a tier page's slot. */
const STAIRS_PAGE_RE = /^building_stairs$/;
/** ADR-244 (b): v2 per-group sheets (`<core>__combat|ranged|pose|sleep`) stream in the stream pool; only the core sheet
 *  stays resident in the body / wear pools. */
export const isV2StreamSheet = (key: string): boolean => /^v2s?_.*__(combat|ranged|pose|sleep)$/.test(key);
/** Character body sheets (`body_*`): with a KTX2 target they live compressed in the tail array (body pool), not RGBA8. */
export function isBodyAtlasKey(key: string): boolean { return /^body_/.test(key); }
/** Every page character bodies draw from (sprite.atlas + multi-page dirFrames pages, e.g. a swim/punch page), whatever its key. */
export function bodyAtlasKeys(registry: AssetRegistry): Set<string> {
  const cat = registry.cosmetics as unknown as { bodySprite?: (b: string) => { sprite: number } | undefined } | undefined;
  const out = new Set<string>(); const ids = new Set<number>();
  for (const s of registry.allSprites()) if (isBodyAtlasKey(s.atlas.key) || isV2BodyKey(s.key)) ids.add(s.id); // ADR-240: v2 body sheets
  try { for (const b of ["male", "female"]) { const x = cat?.bodySprite?.(b); if (x) ids.add(x.sprite); } } catch { /* catalog shape differs: key rule only */ }
  for (const s of registry.allSprites()) if (ids.has(s.id)) { out.add(s.atlas.key); for (const a of s.animList) for (const d of a.dirFrames ?? []) out.add(d.atlas.key); }
  for (const k of out) if (isV2StreamSheet(k)) out.delete(k); // ADR-244 (b)
  for (const k of out) if (isLazyDollPageKey(k)) out.delete(k); // ride / crouch body pages stream (wear pool), never eager
  return out;
}
/** ADR-553: the body pages one body type draws from — its body sprite's atlas plus every dirFrames
 *  page of that sprite's anims (swim/punch/block live on the same sheet or a shared block page),
 *  with the same exclusions as bodyAtlasKeys(). The shared `cz_block_body_0` page is reachable
 *  from both sexes' sprites, so it is in both sets (either local player blocks with it). Under
 *  ?charArt=v2s the catalog returns the v2 body sprite, so its v2 sheet is reached the same way;
 *  registries without a cosmetics catalog fall back to the `body_<type>` sprite by key. */
export function bodyPagesForBodyType(registry: AssetRegistry, bodyType: string): Set<string> {
  const out = new Set<string>();
  const cat = registry.cosmetics as unknown as { bodySprite?: (b: string) => { sprite: number } | undefined } | undefined;
  let id: number | undefined;
  try { id = cat?.bodySprite?.(bodyType)?.sprite; } catch { id = undefined; }
  if (id === undefined) for (const s of registry.allSprites()) if (s.key === `body_${bodyType}`) { id = s.id; break; }
  if (id === undefined) return out;
  let s: ReturnType<AssetRegistry["sprite"]> | undefined;
  try { s = registry.sprite(id); } catch { return out; }
  if (!s) return out;
  out.add(s.atlas.key);
  for (const a of s.animList) for (const d of a.dirFrames ?? []) out.add(d.atlas.key);
  for (const k of out) if (isV2StreamSheet(k)) out.delete(k); // ADR-244 (b)
  for (const k of out) if (isLazyDollPageKey(k)) out.delete(k); // ride / crouch body pages stream (wear pool), never eager
  return out;
}
/** Art vehicle sheets: `veh_*` atlases loaded from files (the procedural placeholders are blob: URLs and stay resident). */
export function isStreamedVehicleAtlas(key: string, url: string): boolean { return /^veh_/.test(key) && !/^(blob|data):/.test(url); }
/** Minimum streamed pages kept resident at once (working set: ~8 wearables x a few distinct outfits on screen). */
/** Emissive + mask arrays are stored at layerSize >> SIDE_SHIFT (same normalized UVs, 1/4 the bytes). */
export const SIDE_SHIFT: number = 1;
/** Low-memory (mobile) side arrays at 1/4 res: masks / emissive are cold-tier data (lights, tint, sheen), the colour
 *  array stays full res so visible art never gets blurrier to save memory. */
export const SIDE_SHIFT_LOWMEM: number = 2;
const POOL_MIN_SLOTS_DESKTOP = 48, POOL_MIN_SLOTS_LOWMEM = 24, POOL_GAP = 4, PAGE_CONCURRENCY = 6, POOL_PROTECT_FRAMES = 90;
/** 1x wear pool slots when the budget cannot hold minSlots at 1x: the local player's worn set + the nearest neighbour's (~9 layers each); farther characters page by distance priority. */
/** Manifest residency "stream" sheets (crops, saplings, clutter, ADR-110 animals): pool slots, page-in starts per
 *  frame (upload budget), frames off-screen before a page is dropped (~10 s at 60 fps; touched again inside the keep
 *  radius = hysteresis), and screen-px margins around the view: load radius, keep radius (x2), animals (move into view). */
/** ADR-148: GPU page uploads per frame (see uploadTurn). ADR-545: the base (busy-frame) rate — the BOOST pair below. */
export const PAGE_UPLOADS_PER_FRAME = 2;
export const STREAM_POOL_SLOTS_DESKTOP = 24, STREAM_POOL_SLOTS_LOWMEM = 12, STREAM_UPLOADS_PER_FRAME = 2, STREAM_UNLOAD_FRAMES = 600;
/** ADR-545: boosted page-in rates — stream page-in starts and GPU uploads per frame while the loading overlay is up
 *  or the last rendered frame left headroom (see pageInBoosted). 6 = PAGE_CONCURRENCY, so the per-frame start cap
 *  stops binding before in-flight concurrency does; the base 2 above still applies while frames are busy. The
 *  user's phone (Mali-G68, 460 MB total vs a 256 MB budget, 41 misses, 0 evictions) is over budget, so the pool
 *  slots and STREAM_BUDGET_SHARE are deliberately NOT raised — only the rate adapts, never the memory footprint. */
export const STREAM_UPLOADS_PER_FRAME_BOOST = 6, PAGE_UPLOADS_PER_FRAME_BOOST = 6;
/** ADR-545: frame-time (ms) at or below which the boosted rates apply. The phone's once-loaded frame CPU is 5.0 ms
 *  of a 16.7 ms budget, so 8 ms leaves about half the budget as headroom; a busy frame (sprint chunk-gen, heavy
 *  draws) measures above it and falls back to the base 2. Fed by IsoRenderer.stats.cpuMs via noteFrameTime. */
export const PAGE_IN_FRAME_BUDGET_MS = 8;
/** ADR-795: per-frame millisecond budget for page-in GPU uploads (the texSubImage3D section of pageIn).
 *  ADR-545's caps count uploads per frame but never timed them: on a slow driver one 2048²-layer upload
 *  can cost several ms, so a count-legal frame could still stack six uploads into a hitch. Once this
 *  frame's uploads have spent the budget, further non-priority page-ins wait for the next frame (the
 *  uploadTurn gate) — they are deferred, never dropped, and prio-0 (local player) pages never wait. */
export const PAGE_IN_UPLOAD_BUDGET_MS = 4;
/** ADR-797: background-warm pages released into the queue per releaseWarm() drive (the gate itself —
 *  an empty stream queue — is the throttle; the batch keeps one drive from re-flooding the queue). */
export const WARM_RELEASE_BATCH = 2;
/** ADR-896: frames a budget-refused far page stays negative-cached (cleared early by any
 *  eviction, which is what actually frees budget). ~10 s at 60 fps. */
export const REFUSAL_BACKOFF_FRAMES = 600;
/** ADR-896: background warm stays paused this many frames after world entry (stampRetierClock)
 *  so speculative deferred/zombie page-ins cannot compete with the first controllable seconds. */
export const WARM_ENTRY_HOLD_FRAMES = 180;
/** ADR-575: entry window — after an area entry, stream page-ins run at the ADR-545 boost rate until the
 *  stream queue drains or the window cap passes. Opened by: a spike of >= ENTRY_MISS_TRIGGER drawn stream
 *  misses in one frame (new-area sheets drawn before they land), a burst of >= ENTRY_WANT_TRIGGER new
 *  stream wants in one frame (7 — above any single on-screen family's 6 sheets, so a small burst keeps
 *  ADR-545's base-rate contract), or noteAreaEntry() (SpriteBatch: the visible chunk set changed
 *  materially). 180 frames = the 3 s entry window of the dense-area measurement (measure-perf.md §3);
 *  the drain-close makes the typical window a handful of frames. Rate only — pool slots,
 *  STREAM_BUDGET_SHARE, STREAM_KEEP_FACTOR / STREAM_UNLOAD_FRAMES and the ADR-559 loading decode cap
 *  are deliberately untouched (no VRAM or budget growth). */
export const ENTRY_WINDOW_FRAMES = 180, ENTRY_MISS_TRIGGER = 3, ENTRY_WANT_TRIGGER = 7;
/** ADR-314: stream pages larger than this (either side, 1x px) are planned in their own pool (see splitStreamPages). */
export const STREAM_PAGE_MAX_PX = 1024;
export const BIG_STREAM_SLOTS_DESKTOP = 2, BIG_STREAM_SLOTS_LOWMEM = 1;
/** ADR-314: [regular, oversize] stream pages; an oversize page in the regular pool would size every slot to it. */
export function splitStreamPages<T extends { lazy?: { w1: number; h1: number } | null }>(pages: readonly T[], maxPx = STREAM_PAGE_MAX_PX): [T[], T[]] {
  const small: T[] = [], big: T[] = [];
  for (const a of pages) (Math.max(a.lazy?.w1 ?? 0, a.lazy?.h1 ?? 0) > maxPx ? big : small).push(a);
  return [small, big];
}
export const STREAM_MARGIN_PX = 256, STREAM_MARGIN_ANIMAL_PX = 640, STREAM_KEEP_FACTOR = 2;
const WEAR_1X_SLOTS_LOWMEM = 18, WEAR_1X_SLOTS_DESKTOP = 32;
/** Wear pages whose 1x size fits WEAR_SMALL_PX square (faces, eyes, shoes, small accessories: ~1/3 of the MaxRects-
 *  trimmed customization pages) get their own wear pool sized to them: 672 + 2x688 pitch = 2048 -> 3x3 slots per 2048 layer instead
 *  of the 2x2 the largest (1016px hair/coat) pages force on everyone. Split only when each side has >= WEAR_SPLIT_MIN pages and layers are >= 2048 (at 1024 every slot is one layer, so splitting
 *  only shrinks the large pool and thrashes it: spMobile 146.2 MB / 256 misses vs 140.5 MB / 85). */
export const WEAR_SMALL_PX = 672, WEAR_SPLIT_MIN = 4;
/** ADR-251: the streamed wearables pools together never take more than this share of the atlas budget (they page by
 *  distance priority / LRU instead); the visible pools (buildings, vehicles, stream sheets incl. furniture-tier and gt
 *  ground pages) keep their 1x working set reserved ahead of them. */
export const WEAR_BUDGET_SHARE = 0.3;
/** ADR-251: the 1x wear floor kept even when the cap is tight: one fully dressed character (a worn set is ~8 pages). */
export const WEAR_FLOOR_SLOTS = 4;
/** ADR-251: budget share of the stream-sheet pool's 1x working set, and its floor (slots). */
export const STREAM_BUDGET_SHARE = 0.25, STREAM_FLOOR_SLOTS = 4;

export interface SwayParams { amp: number; freq: number; stiffness: number }
/** Read optional per-sprite `sway: {amp, freq, stiffness}` blocks from raw manifest JSON (loadManifest ignores them). */
export function swayFromManifest(json: unknown): { table: Record<string, SwayParams>; issues: string[] } {
  const table: Record<string, SwayParams> = {}; const issues: string[] = [];
  const sprites = (json as { sprites?: unknown[] } | null)?.sprites; if (!Array.isArray(sprites)) return { table, issues };
  for (const sp of sprites as { key?: string; sway?: Partial<SwayParams> }[]) {
    if (!sp?.sway || !sp.key) continue; const w = sp.sway;
    if (![w.amp, w.freq].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) { issues.push(`${sp.key}: bad sway`); continue; }
    table[sp.key] = { amp: w.amp!, freq: w.freq!, stiffness: typeof w.stiffness === "number" ? w.stiffness : 0.5 };
  }
  return { table, issues };
}
export interface AtlasStats { layers: number; layerSize: number; /** atlas images scaled by this to fit the GPU memory budget (1 = full res) */ downscale: number; gpuMB: number; atlases: number; frames: number; sprites: number; version: number; /** ADR-795: page-ins waiting to start / in flight (diag overlay). */ queue: number; inflight: number }

/** ADR-154 / ADR-187: budgets at or above this skip the per-page-in glGetError sync (200: console 256/448 skip it, mobile 128/160 keep it) */
export const SYNC_CHECK_MAX_MB = 200;
const TABLE_W = 1024; // entries per frame-table row

/**
 * Image sources for every atlas of a manifest-loaded registry: scale pages (Atlas.pages) and masks (Atlas.masks).
 * `resolve` maps a manifest image path to a URL (default: relative to the manifest URL). Masks the manifest does not
 * name are looked up as siblings `<atlas image stem>_<mask>.png` and then under `fallbackMaskDirs[mask]`.
 */
export function sourcesFromManifest(registry: AssetRegistry, manifestUrl: string, rects: Record<string, RectTable> = {},
  opts: { resolve?: (path: string) => string; fallbackMaskDirs?: Partial<Record<MaskName, string>>; probeSiblings?: boolean } = {}): Map<string, AtlasSource> {
  const base = manifestUrl.replace(/[^/]*$/, "");
  const resolve = opts.resolve ?? ((p: string) => (/^(\/|[a-z]+:)/i.test(p) ? p : base + p));
  const out = new Map<string, AtlasSource>();
  for (const a of registry.atlases.values()) {
    const r = rects[a.key];
    // KTX2 twins sit beside the image: resolve them like the image (the client rewrites image paths of merged packs)
    const img = resolve(a.image); const sib = (p: string): string => (/^(\/|[a-z]+:)/i.test(p) ? p : img.replace(/[^/]*$/, "") + p.replace(/^.*\//, ""));
    const pages = (a.pages ?? []).filter((p) => p.scale !== 1).map((p) => { const k2 = (p as { ktx2?: unknown }).ktx2; const pm: Partial<Record<MaskName, string>> = {};
      for (const [m, v] of Object.entries((p as { masksKtx2?: Record<string, unknown> }).masksKtx2 ?? {})) if (typeof v === "string") pm[m as MaskName] = sib(v);
      return { scale: p.scale, url: resolve(p.image), ...(typeof k2 === "string" ? { ktx2: sib(k2) } : {}), ...(Object.keys(pm).length ? { masksKtx2: pm } : {}) }; });
    const masks: Partial<Record<MaskName, string[]>> = {};
    for (const m of ["sheen", "sway", "tintmask"] as const) {
      const c: string[] = []; const explicit = a.masks?.[m];
      if (explicit) c.push(resolve(explicit));
      if (opts.probeSiblings !== false) c.push(resolve(a.image).replace(/(\.[a-z]+)$/i, `_${m}$1`));
      const dir = opts.fallbackMaskDirs?.[m]; if (dir) c.push(`${dir.replace(/\/?$/, "/")}${a.image.replace(/^.*\//, "").replace(/(\.[a-z]+)$/i, `_${m}$1`)}`);
      if (c.length) masks[m] = [...new Set(c)];
    }
    const mk2: Partial<Record<MaskName, string>> = {}; for (const m of ["sheen", "sway", "tintmask"] as const) { const v = a.masksKtx2?.[m as keyof typeof a.masksKtx2]; if (typeof v === "string") mk2[m] = sib(v); }
    out.set(a.key, { url: resolve(a.image), emissiveUrl: a.emissiveImage ? resolve(a.emissiveImage) : null, ...(r ? { rects: r } : {}), ...(pages.length ? { pages } : {}), masks,
      ...(a.ktx2 ? { ktx2: sib(a.ktx2) } : {}), ...(Object.keys(mk2).length ? { masksKtx2: mk2 } : {}) });
  }
  return out;
}

/**
 * ADR-510: which layers of the shared layer index a side array (emissive, sheen, sway, tint mask) stores. The arrays used
 * to hold one side layer per colour layer (resident) or per layer (tint mask / pool emissive) although only the layers of
 * atlases / pools with that mask are ever sampled (the frame flag bit gates every lookup). A window keeps at most two runs
 * of the layer index: side layer = l < split ? l - off0 : l - off1. `count` side layers are allocated (0: 1x1 dummy).
 * The two runs are split at the largest gap of the needed set; smaller gaps are stored (never sampled).
 */
export interface SideWindow { split: number; off0: number; off1: number; count: number }
export const NO_SIDE_WINDOW: SideWindow = Object.freeze({ split: 0, off0: 0, off1: 0, count: 0 });
export function sideWindow(layers: Iterable<number>): SideWindow {
  const s = [...new Set(layers)].filter((l) => l >= 0).sort((a, b) => a - b);
  if (!s.length) return NO_SIDE_WINDOW;
  let gi = -1, gap = 1; for (let i = 1; i < s.length; i++) { const g = s[i]! - s[i - 1]!; if (g > gap) { gap = g; gi = i; } }
  const a0 = s[0]!, last = s[s.length - 1]!;
  if (gi < 0) return { split: last + 1, off0: a0, off1: a0, count: last - a0 + 1 };
  const a1 = s[gi - 1]! + 1, b0 = s[gi]!, n0 = a1 - a0;
  return { split: a1, off0: a0, off1: b0 - n0, count: n0 + last - b0 + 1 };
}
/** Side layer of shared layer `l` (sprites.ts `sideUv` is the same mapping). */
export const sideIndex = (w: SideWindow, l: number): number => (l < w.split ? l - w.off0 : l - w.off1);
/**
 * ADR-899: is shared layer `l` inside one of the window's two stored runs? A layer in the gap
 * between runs (or outside both) maps to a side layer that was never uploaded for it — sampling
 * it reads zeros (a tintmask bit over a zero mask = greyscale-white ghost player). writeFrames
 * sets a side-array flag bit only when this holds.
 */
export function sideWindowHas(w: SideWindow, l: number): boolean {
  if (l < 0 || w.count <= 0) return false;
  const n0 = w.split - w.off0;
  return (l >= w.off0 && l < w.split) || (l >= w.off1 + n0 && l < w.off1 + w.count);
}
export type SideArray = "emis" | "sheen" | "sway" | "tint";
/** ADR-918: phones store only the side-mask channels the sprite shader reads. WebGL samples a missing
 *  green/blue channel as 0 and alpha as 1, so the existing emissive expression returns the stored scalar. */
export function sideChannels(kind: SideArray, compact: boolean | undefined): number {
  if (!compact) return 4;
  return kind === "tint" ? 2 : kind === "emis" || kind === "sway" ? 1 : 4;
}

export function packSidePixels(rgba: ArrayLike<number>, kind: SideArray): Uint8Array {
  const n = Math.floor(rgba.length / 4);
  if (kind === "tint") {
    const out = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) { out[i * 2] = rgba[i * 4]!; out[i * 2 + 1] = rgba[i * 4 + 1]!; }
    return out;
  }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    out[i] = kind === "emis" ? Math.round(Math.max(rgba[o]!, rgba[o + 1]!, rgba[o + 2]!) * rgba[o + 3]! / 255) : rgba[o]!;
  }
  return out;
}

/** 1x1 transparent array (stands in for unused emissive / mask arrays). */
function dummyArray(gl: AtlasGl): WebGLTexture {
  const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1);
  gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  setLevelRange(gl, gl.TEXTURE_2D_ARRAY, 1);
  return t;
}

/** Texture completeness: BASE/MAX_LEVEL = the levels actually allocated; a single level uses LINEAR (no mip filter).
 *  `magNearest`: magnify with NEAREST (pixel-art doll at an integer scale, e.g. the character preview). */
export function setLevelRange(gl: AtlasGl, target: number, levels: number, magNearest = false): void {
  gl.texParameteri(target, gl.TEXTURE_BASE_LEVEL, 0);
  gl.texParameteri(target, gl.TEXTURE_MAX_LEVEL, Math.max(0, levels - 1));
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, magNearest ? gl.NEAREST : gl.LINEAR);
}

/** Smallest atlas budget downscale (x0.125 below the old x0.25 floor: phones that refuse 107 MB of arrays). */
export const MIN_ATLAS_DOWNSCALE = 0.125;

export type AtlasTier = "hot" | "cold";
/** Always hot: terrain, bodies/characters, common props, UI and fonts. */
export const HOT_ATLAS_RE = /(^|[_/-])(tiles?|terrain|ground|characters?|bod(y|ies)|base|resources|decor|items|animals|equipment|held|buildings?|openings|furniture|fog|ui|fonts?|sdf)([_@/-]|$)/i;
/** Cold: rare variants, distant LODs, one-shot fx, huge set pieces. Anything matching neither stays hot. */
/** ADR-145: pixel-art creature sheets sampled crisp (sharp bilinear) when magnified.
 * Task 17: zombie sheets join them in the idle-demotion exclusion below (fitBudget's
 * `idle` filter): zombies were the one fidelity-pinned creature family that could be
 * demoted to the cold tier (x0.125) while off-screen, unlike animals / pets / critters. */
export const CRISP_ATLAS_RE = /^(animals|pets|nature_critters|zombies|pred|critters)(_|$)/;
/** Crisp sampling for all world art (not just creatures): the style guide's art is "crisp at 1x (close to
 *  pixel-art clarity)", but on a DPR 2-3 phone a 1x frame is magnified ~3x, so plain LINEAR magnification smears
 *  ground, characters and buildings into the blur in the screenshot -- on every preset, not just Full. Only soft
 *  art stays bilinear: UI, fog, and particle FX (vfx / se_fx / weather flakes), which must stay soft when scaled. */
export const NON_CRISP_ATLAS_RE = /^(ui|fog|vfx|se_fx|season_(snowflake|blizzard|heat_haze))(_|$)/;
/** ADR-211: player-built art (resident building tiers, openings, furniture, defenses). Demoted to the cold tier last:
 *  the idle demotion ran before any base was on screen and stored them at x0.125 (walls drawn as orange blobs). */
export const BUILD_ATLAS_RE = /^(buildings?(_[a-z0-9]+)?|openings|furniture|defenses)$/;
/** ADR-156: creature sheets (wild critters, pets: 62 small sheets, ~4.8 MPx) load resident instead of through the stream
 *  pool. One species spans 4-11 frame-size sheets, so 12-24 fixed (704x400) stream slots starved as soon as a few species
 *  were near: the rest drew the soft placeholder blob and ETC1S-compressed pages -> "blurry animals" while bushes (resident) stayed sharp. */
/** ADR-237: lowered from 384 to the mobile budget (128): with FIDELITY_ATLAS_RE pinning, a phone keeps the creature sheets
 *  resident (drawn ones x1, the rest x0.5 hot) instead of the stream pool's ETC1S x0.25 slots (8x8 texel critters). */
export const RESIDENT_CREATURE_MIN_MB = 128;
export const RESIDENT_CREATURE_RE = /^(pets|nature_critters)_|^critters$/;
/** ADR-246: gt_ ground pages (manifest residency "stream") load resident + hot on >= RESIDENT_CREATURE_MIN_MB budgets: in the
 *  stream pool's ETC1S x0.25 slots every 68x52 cell became a flat colour diamond (a visible tile grid, no texture). */
export const RESIDENT_GROUND_RE = /^(?:gt_(?!snow_acc$|ff_ground$)|peat_marsh_tiles$|decal_(?:wildflower_meadow|highland_crag|hot_springs)$|birch_hollow_decals$)/;
/** ADR-899: atlases whose frame rows terrain chunk rows reference (gt_ incl. the streamed snow/fire
 *  overlays RESIDENT_GROUND_RE excludes, legacy tile_*, micro-biome decals). A page-in/eviction of
 *  one bumps groundEpoch so cached terrain chunks rebuild against current residency. */
export const GROUND_EPOCH_RE = /^(?:gt_|tile_|peat_marsh_tiles$|decal_|birch_hollow_decals$)/;
/** ADR-438: the small streamed plant sheets (wild / farmed crops, sprouts, saplings) load resident on
 *  >= RESIDENT_CREATURE_MIN_MB budgets, same precedent as creatures / ground: the stream pool holds
 *  4 slots on a 128 MB budget for 131 stream pages, so the crop page was usually evicted and
 *  every plant drew the soft `placeholder_sprout` blob instead of its own art. */
export const RESIDENT_PLANT_RE = /^nature_(crops|sprouts|saplings)$/;
/** ADR-438: the small always-visible world atlases that the third pin tier keeps at 1x (see fitBudget):
 *  berry bushes / shrubs / trees (resources, resources_tall, resources_huge, nature_trees), the
 *  resident plant sheets, and the zombie sheets. Small on purpose: the whole set packs into one
 *  extra real layer (see fitsPacked), so it fits where the FIDELITY + VISIBLE_PIN sets cannot. */
export const CORE_PIN_RE = /^(resources(_tall|_huge)?|nature_(trees|crops|sprouts|saplings)|zombies(_|$))/;
/** ADR-573: the creature sheets (farm/wild animals, pets, wild critters) that pin tier 5 keeps at 1x with the
 *  core + base sets. Measured (measure-animals.md): at the 256 MB phone budget these 80 sheets are all resident
 *  (animals_* by default, pets/critters via the ADR-156 rescue) but unpinned, so they boot at the halved hot
 *  scale and the one re-tier they get re-runs the same losing plan and closes the door at x0.5 forever. The full
 *  fidelity tier (pin=2, 107 pins) misses the 171 MB resident allowance by 117 MB on the shelf yardstick; the
 *  narrower core + base + creature set fits on the PACKED yardstick (the ADR-438 precedent). */
/** ADR-679: `pred` (the ADR-539 cougar / wolverine sheets) and the bare `critters` sheet (bunny / chick /
 * frog / hedgehog) join the family: both shipped outside every creature regex, so the predators planned
 * at the halved hot scale like any unpinned sheet and the critters sheet — named so COLD_ATLAS_RE claims
 * it — planned at the cold scale. The adr584 guarantee now covers them, and its test censuses every
 * animal sprite's sheet against this regex so the next misnamed sheet fails the suite instead of the
 * player's eyes. */
export const CREATURE_PIN_RE = /^(animals|animal|pets|nature_critters|pred|critters)(_|$)/;
/** ADR-605: the character and zombie sheets (the player, AI humans, and every zombie) — the FIDELITY set minus
 * the creatures ADR-584 already guarantees. Measured on the real registry at 256 MB: every one of these planned
 * at 0.25 (the tier-2 pin lost the contest), which is the player reading blurry when zoomed in. */
export const CHAR_PIN_RE = /^(characters|zombies|v2s?)(_|$)/;
/** ADR-237: creature, character and zombie sheets (small pixel art, magnified ~2-4x on a dpr-3 phone) keep x1 when the
 *  budget halves the hot tier: the rest of the hot art takes the x0.5, these never become 2x-magnified mush (mobile only
 *  ever ran them at x0.5 / the stream pool's x0.25 - "animals blurry on mobile, sharp on desktop"). */
/** ADR-240: + the v2 character sheets (v2s_* sample, v2_* full set): same x1 pin as the v1 characters. */
/** ADR-251: hot resident art pinned at 1x like FIDELITY_ATLAS_RE while the rest of the hot tier is halved: furniture (bed +
 *  sleeper read as a blurred quarter-size smear) and the gt ground pages (ADR-246 wanted them 1x; fitBudget halved them).
 *  Base building pieces join them: a halved buildings atlas is the blurry-wall complaint, and walls are what the
 *  camera sits on just as much as the ground under them. */
/**
 * ADR-512: resident base-building grid sheets (doors / windows / hatches, beds / chests / stations, decor, twig-tier pieces
 * and corners, defenses, resource stores, apiary / dock / shipyard): trim-repacked losslessly (trimAtlas.ts) and pinned at 1x
 * with the core set (fitBudget pin tier 4) so base pieces draw from full-resolution texels on the 256 MB phone budget.
 */
export const BASE_PIN_RE = /^(openings|furniture|decor|buildings_twig|building_tw|defenses|defenses_glow|decor_(apiary|dock|shipyard|(crop|log|ore|stick|stone)_store)|cz_mirror|pets_trough|vitems_garage(_t\d)?)$/;
/** ADR-512: grid sheets trim-repacked on load: the base set + resident vehicle art (boats / wagons / bikes: wide empty cell
 *  margins). Lossless (same texels, same rows, same anchors). */
export const TRIM_ATLAS_RE = new RegExp(`${BASE_PIN_RE.source}|^veh_art_\\w+$`);
/** ADR-512: the cold scale pin tier 4 (base pieces at 1x) may cost, never below: the ADR-510 256 MB plan ran cold at 0.25. */
export const BASE_PIN_COLD_FLOOR = 0.25;
/** ADR-512: base subsets pin tier 4 tries in order when the whole set does not fit: doors / windows / hatches and beds /
 *  chests / stations first (the sheets a base interior is made of), then decor and the twig walls. */
export const BASE_PIN_SUBSETS: readonly RegExp[] = [BASE_PIN_RE, /^(openings|furniture|decor|buildings_twig|building_tw)$/, /^(openings|furniture|decor)$/, /^(openings|furniture)$/];
/**
 * ADR-512: the Cozy-Wild wave 2 wood / stone / metal sheets, superseded by Art's streamed tier pages (building_t1..t4,
 * ADR-211 / ADR-511). With tier streaming on, no piece resolves to them; they only served as the streaming fallback,
 * which drew 48 px-floor art inside an 80 px-floor base. They are not loaded (like legacy dirFrame pages: pool -1).
 */
export const RETIRED_BUILD_RE = /^buildings(_stone|_metal)?$/;
export const VISIBLE_PIN_RE = /^(?:gt_(?!snow_acc$|ff_ground$)|peat_marsh_tiles$|decal_(?:wildflower_meadow|highland_crag|hot_springs)$|birch_hollow_decals$|furniture(_|$)|buildings?(_|$)|openings(_|$)|defenses(_|$))/;
export const FIDELITY_ATLAS_RE = /^(animals|pets|nature_critters|characters|zombies|v2s?|pred|critters)(_|$)/;
/** ADR-149: hi-res painted pet sheets (streamed, drawn well below their stored size: need the mip tail). */
export const PET_SHEET_RE = /^pets_/;
export const COLD_ATLAS_RE = /(^brand_|lod\d*|_far|distant|rare|_huge|_big|^fx_|death_bag|critters|wear|cosmetic|hair|hats?|accessor|tops?|bottoms?|shoes|faces?|eyes)/i; // Task 17: zombie variants (brute/mummy/pumpkin/runner) are core enemies, not rare variants — they no longer default to the cold tier
/** ADR-651 (streaming v2): sheets that page in after entry through the deferred pool instead of
 *  blocking the boot rebuild. The families are chosen by what a spawn first view can never
 *  contain: riding poses (a character must tame and saddle a mount first — minutes into a
 *  session at the earliest), zombie sheets (spawn safe zones + daytime starts keep zombies out
 *  of the first view), and the tier-2+ door / fence-gate swing sheets (spawn-area ruins furnish
 *  tier 0-1; higher tiers are player-built or deep ruins). Combat (cz_block) and crouch
 *  (cz_crouch) poses deliberately stay resident: a fight or a crouch can start in the first
 *  minute. Measured on the real boot registry: 115 atlases, ~102 MP of the ~211 MP eager set. */
//  ADR-663: the door's swings are Art's sheets now — door_swing_tiers_b (reinforced + powered hand / motor)
//  defers; door_swing_tiers_a carries twig (spawn ruins) beside stone, so it stays eager like the old t0 / t1 swings.
export const DEFERRED_SHEET_RE = /^cz_ride_|^zombies(_|$)|^adr636_fence_gate_swing_(t[2-5]|powered)$|^door_swing_tiers_b$/;
export function isDeferredSheet(key: string): boolean { return DEFERRED_SHEET_RE.test(key); }
/** Default tier: HOT_ATLAS_RE wins; atlases holding body sprites are hot; COLD_ATLAS_RE or mostly-wearable atlases are cold. */
export function defaultAtlasTier(key: string, opts: { bodies?: boolean; wearShare?: number } = {}): AtlasTier {
  if (opts.bodies || HOT_ATLAS_RE.test(key)) return "hot";
  if (COLD_ATLAS_RE.test(key) || (opts.wearShare ?? 0) >= 0.5) return "cold";
  return "hot";
}

/**
 * ADR-190: every rebuild-time resize goes through resizeImage. Chrome does the createImageBitmap resize of an
 * ImageBitmap synchronously inside the call, so the old `Promise.all(list.map(createImageBitmap))` ran ~100 resizes in one
 * task (a 0.3-0.8 s freeze on every re-tier). Now (1) results are memoized per source image + size + filter, so a re-tier
 * reuses the resizes of the previous rebuild (same pixels: same source, same options), and (2) uncached resizes are
 * serialized and time-sliced: after RESIZE_SLICE_MS of resize work the next one waits for the next frame.
 */
export const RESIZE_SLICE_MS = 6;
/** ADR-190: re-tier hysteresis - consecutive positive checks (IsoRenderer checks every 30 frames) and minimum spacing. */
export const RETIER_CONFIRM = 3;
export const RETIER_MIN_GAP_FRAMES = 1800;
/** ADR-660: the ADR-574/605 fast path (a drawn creature / character sheet below x1) still skips RETIER_CONFIRM, but
 *  waits at least this many frames after the previous re-tier, so species walking into view one after another
 *  coalesce into one rebuild instead of one full rebuild (and one held frame) each. ~10 s at the phone's frame rate. */
export const RETIER_FAST_GAP_FRAMES = 300;
/** ADR-860: after world entry (stampRetierClock), the fast path stays suppressed for one full
 * RETIER_MIN_GAP_FRAMES window. ADR-660/837's settleForEntry only settles the sheets the entry
 * drain itself drew; the first creature / wear sheet that streams in AFTER the overlay lifts
 * re-armed the fast path, and ~RETIER_FAST_GAP_FRAMES frames into play it fired a full atlas
 * rebuild — in-play resizes are sliced at 6 ms/frame, so ~1 s of rebuild CPU became several
 * seconds of degraded frames right after entry (the user's "pause a few seconds after
 * entering"). During the grace the drawn-below-x1 need follows the normal path exactly
 * (RETIER_CONFIRM consecutive checks + the 1800-frame gap from the entry stamp), so a sheet
 * that still needs lifting gets it on the ordinary cadence — re-tiering is never disabled,
 * and sheets render at their current scale until then (no pop-in, no soft-art trade). */
export const RETIER_ENTRY_GRACE_FRAMES = RETIER_MIN_GAP_FRAMES;
const RESIZE_CACHE_PER_SOURCE = 2;
const resizeCache = new WeakMap<object, Map<string, Promise<ImageLike>>>();
let sliceStart = -1; let pendingJobs = 0;
const resizeQueue: (() => void)[] = []; let resizeActive = 0; let resizeQueuedStart = 0; let resizePumpScheduled = false;
export const LOADING_RESIZE_CONCURRENCY = 6;
function pumpResizes(): void {
  resizePumpScheduled = false;
  const limit = !livePlaySlicing && !slicingEnabled ? LOADING_RESIZE_CONCURRENCY : 1;
  while (resizeQueuedStart < resizeQueue.length && resizeActive < limit) {
    resizeActive++;
    resizeQueue[resizeQueuedStart++]!();
  }
  if (resizeQueuedStart === resizeQueue.length) { resizeQueue.length = 0; resizeQueuedStart = 0; }
}
/** stats for tests / diag: resizes actually run, cache hits, frame yields.
 *  ADR-557: waitMs / runMs split a sliced job's chain-WAIT (queued behind earlier resizes) from its
 *  RUN time (the job itself, including any ADR-190 slice yield it takes) — diag only. */
export const resizeStats = { runs: 0, hits: 0, yields: 0, waitMs: 0, runMs: 0 };
/** ADR-554: stats for tests / diag: pack() MaxRects executions actually run vs memo hits (same
 *  pattern as resizeStats). A fitBudget run that repeats identical (h, c, pin) packings across its
 *  reserve tries and the idle-demotion loop should show hits > 0 and runs well under invocations. */
export const packStats = { runs: 0, hits: 0 };
/** ADR-901: persisted fit-plan cache outcomes (warm boot skips the planFit search). */
export const planCacheStats = { hits: 0, misses: 0, stores: 0 };
const PLAN_CACHE_KEY = "survivaz.planFit.v1";
function planStore(): { getItem(k: string): string | null; setItem(k: string, v: string): void } | undefined {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; }
}
/** ADR-902: multi-entry plan cache. The single slot was overwritten by every planFit —
 *  the entry settle / in-game re-tier (drawn set = recentlyUsed) evicted the boot plan
 *  (drawn set = tier seed) in the same session, so the next warm boot missed by
 *  construction (search 1.133 s vs 0.406 s hit). Keep the last few fingerprints. */
export const PLAN_CACHE_MAX = 24; // ADR-910: was 6 — boot/settle/re-tier variants (cold flags follow the first-view drawn set) churned 6 slots across sessions; an entry is ~1 KB at fixture scale, ~6-8 KB at phone registry scale, so 24 stays ~200 KB of localStorage
interface PlanCacheEntry { fp?: string; h?: number; c?: number; pin?: number; demoted?: number; keptReserve?: number; coldKeys?: string[]; pinnedKeys?: string[]; baseSub?: number }
function planCacheEntries(raw: string | null): PlanCacheEntry[] {
  try {
    const v = JSON.parse(raw ?? "null") as { entries?: unknown } & PlanCacheEntry | null;
    if (!v) return [];
    if (Array.isArray(v.entries)) return v.entries.filter((e): e is PlanCacheEntry => !!e && typeof e === "object");
    return v.fp ? [v] : []; // ADR-901 single-entry shape
  } catch { return []; }
}
function hashPlanFingerprint(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const ch = text.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());
const nextFrame = (): Promise<void> => new Promise<void>((r) => { if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(r, 0)); else setTimeout(r, 0); });
let yieldImpl = nextFrame; let sliceClock = now;
/** Tests: replace the "wait for the next frame" primitive and the clock used by the slicer (null: defaults). */
export function setResizeYield(y: (() => Promise<void>) | null, clock?: () => number): void { yieldImpl = y ?? nextFrame; sliceClock = clock ?? now; }
/**
 * ADR-380: boot runs the same resizes as a re-tier (fitBudget / halveSide / fitToPage) but has no frames to protect —
 * the 6 ms slice + frame yield turns ~1 s of resize CPU into several seconds of wall time (one frame per slice: at
 * 60 fps each 6 ms of resize work costs ~16 ms of wall, so the resizes alone can stretch boot by a low-single-digit
 * multiple of their own CPU time). IsoView.create disables slicing around the initial setRegistry only; re-tiers keep
 * it on, so a mid-game re-tier still cannot freeze a frame. Only call while no resize jobs are in flight (the toggle
 * resets the slice clock, so a job mid-slice would lose its budget).
 */
let slicingEnabled = true;
export function isResizeSlicing(): boolean { return slicingEnabled; }
export function setResizeSlicing(on: boolean): void { slicingEnabled = on; sliceStart = -1; }

/** EA-85 / new-world startup pauses: synchronous atlas planning (dir-rect indexing, grid trim,
 *  fit packing) ran as one microtask burst — measured ~3.0 s on the 4x-throttled Galaxy A16
 *  profile just before the entry overlay lifted, and the entry re-tier that the 10 s settle cap
 *  leaves running kept resize slicing OFF after entry, so its createImageBitmap resizes landed
 *  as a ~1.6 s stall a few seconds into play. These bursts are split so the browser can paint
 *  between slices. Results are unchanged: the same work runs in the same order, only interrupted
 *  by yields. During live play the yield is the existing frame yield (at most one slice per
 *  frame); behind the loading screen it is a macrotask yield, so the loading animation keeps
 *  moving without stretching the load by a frame per slice. */
export const STARTUP_SLICE_MS = 8;
let startupSliceStart = -1;
let livePlaySlicing = false;
let macrotaskSliceDepth = 0;
// ADR-918: nested timer yields are clamped by browsers (typically 4 ms). A message-channel
// macrotask still lets the browser handle input and paint, without that repeated timer delay.
let startupChannel: MessageChannel | null = null;
const startupWaiters: (() => void)[] = [];
const yieldMacrotask = (): Promise<void> => {
  if (typeof window !== "undefined" && typeof MessageChannel !== "undefined") {
    return new Promise<void>((r) => {
      if (!startupChannel) {
        startupChannel = new MessageChannel();
        startupChannel.port1.onmessage = () => { const batch = startupWaiters.splice(0); for (const r of batch) r(); };
      }
      if (!startupWaiters.length) startupChannel.port2.postMessage(null);
      startupWaiters.push(r);
    });
  }
  return new Promise<void>((r) => { setTimeout(r, 0); });
};
/** Mark live gameplay (entry overlay lifted). Re-enables resize slicing if a capped entry
 *  re-tier turned it off, and makes later startup slices yield to the next frame. */
export function markLivePlaySlicing(): void { livePlaySlicing = true; setResizeSlicing(true); }
export function isLivePlaySlicing(): boolean { return livePlaySlicing; }
/** Yield when this slice has spent STARTUP_SLICE_MS. Safe to call between independent units. */
export async function yieldStartupSlice(): Promise<void> {
  const t = sliceClock();
  if (startupSliceStart < 0) { startupSliceStart = t; return; }
  if (t - startupSliceStart < STARTUP_SLICE_MS) return;
  if (livePlaySlicing && slicingEnabled) await yieldImpl();
  else await yieldMacrotask();
  startupSliceStart = sliceClock();
}
/** ADR-918: behind the loading screen up to LOADING_RESIZE_CONCURRENCY independent jobs overlap, because
 *  createImageBitmap does most of its work off the main thread. Live play remains strictly serial and frame-sliced. */
export function sliced<T>(job: () => Promise<T> | T): Promise<T> {
  pendingJobs++;
  const enqueuedAt = now(); // ADR-557: chain-wait is measured from enqueue to run start
  const run = async (): Promise<T> => {
    resizeStats.waitMs += now() - enqueuedAt;
    const runT0 = now();
    try {
      if (sliceStart < 0) sliceStart = sliceClock();
      if (sliceClock() - sliceStart >= RESIZE_SLICE_MS) {
        if (slicingEnabled) { resizeStats.yields++; await yieldImpl(); sliceStart = sliceClock(); }
        else if (macrotaskSliceDepth > 0) { resizeStats.yields++; await yieldMacrotask(); sliceStart = sliceClock(); }
      }
      return await job();
    } finally { resizeStats.runMs += now() - runT0; if (--pendingJobs === 0) sliceStart = -1; }
  };
  return new Promise<T>((resolve, reject) => {
    resizeQueue.push(() => {
      const done = (): void => { resizeActive--; pumpResizes(); };
      run().then((v) => { done(); resolve(v); }, (e) => { done(); reject(e); });
    });
    if (!resizePumpScheduled) { resizePumpScheduled = true; queueMicrotask(pumpResizes); }
  });
}
export function resizeImage(im: ImageLike, w: number, h: number, q: "high" | "pixelated"): Promise<ImageLike> {
  const key = `${w}x${h}:${q}`; let m = resizeCache.get(im as object); if (!m) resizeCache.set(im as object, (m = new Map()));
  const hit = m.get(key); if (hit) { resizeStats.hits++; m.delete(key); m.set(key, hit); return hit; }
  const p = sliced(() => { resizeStats.runs++; return createImageBitmap(im as ImageBitmapSource, { resizeWidth: w, resizeHeight: h, resizeQuality: q, premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions) as Promise<ImageLike>; });
  m.set(key, p); p.catch(() => m!.delete(key));
  while (m.size > RESIZE_CACHE_PER_SOURCE) m.delete(m.keys().next().value!);
  return p;
}
const resizeBy = (im: ImageLike, k: number, q: "high" | "pixelated"): Promise<ImageLike> => resizeImage(im, Math.max(1, Math.floor(im.width * k)), Math.max(1, Math.floor(im.height * k)), q);

/**
 * Downsample a character/wearable tintmask without letting transparent/outline (0,0,0) pixels
 * wipe out adjacent tinted silhouette pixels. Nearest-neighbor point sampling at sideShift=1..2
 * dropped R/G to 0 on 2x2/4x4 rim blocks, leaving bright cel-shaded neutral highlights raw white
 * (visible as shifting white squares on faces and backs of heads in hair across facing directions).
 * Takes the per-channel max over each source block and resolves mutually-exclusive R/G seams by
 * dominant channel sum so two-tone edges never double-tint.
 */
export function downsampleTintMaskPixels(src: Uint8ClampedArray, sw: number, sh: number, dw: number, dh: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let dy = 0; dy < dh; dy++) {
    const y0 = Math.floor((dy * sh) / dh);
    const y1 = Math.min(sh, Math.max(y0 + 1, Math.floor(((dy + 1) * sh) / dh)));
    for (let dx = 0; dx < dw; dx++) {
      const x0 = Math.floor((dx * sw) / dw);
      const x1 = Math.min(sw, Math.max(x0 + 1, Math.floor(((dx + 1) * sw) / dw)));
      let rMax = 0, gMax = 0, rSum = 0, gSum = 0, both = false;
      for (let y = y0; y < y1; y++) {
        let off = (y * sw + x0) * 4;
        for (let x = x0; x < x1; x++, off += 4) {
          const r = src[off]!, g = src[off + 1]!;
          if (r > rMax) rMax = r;
          if (g > gMax) gMax = g;
          rSum += r; gSum += g;
          if (r > 32 && g > 32) both = true;
        }
      }
      let ro = rMax, go = gMax;
      if (rMax > 0 && gMax > 0 && !both) {
        if (gSum > rSum) ro = 0; else go = 0;
      }
      const di = (dy * dw + dx) * 4;
      out[di] = ro; out[di + 1] = go; out[di + 2] = 0; out[di + 3] = 255;
    }
  }
  return out;
}

/** Build a non-zero-preserving mip chain for a tintmask (level 0 = src, levels 1..levels-1 via downsampleTintMaskPixels). */
export function buildTintMaskMipChain(src: Uint8ClampedArray, w: number, h: number, levels: number): Array<{ data: Uint8ClampedArray; w: number; h: number }> {
  const out: Array<{ data: Uint8ClampedArray; w: number; h: number }> = [{ data: src, w, h }];
  let cur = src, cw = w, ch = h;
  for (let l = 1; l < levels; l++) {
    if (cw === 1 && ch === 1) break;
    const nw = Math.max(1, cw >> 1), nh = Math.max(1, ch >> 1);
    cur = downsampleTintMaskPixels(cur, cw, ch, nw, nh);
    cw = nw; ch = nh;
    out.push({ data: cur, w: cw, h: ch });
  }
  return out;
}

let tintScratchCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
let tintScratchCtx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
function readPixelsForTint(im: ImageLike | ImageData): { data: Uint8ClampedArray; w: number; h: number } | null {
  if (typeof ImageData !== "undefined" && im instanceof ImageData) return { data: im.data, w: im.width, h: im.height };
  const w = im.width, h = im.height;
  if (w <= 0 || h <= 0) return null;
  if (!tintScratchCanvas) {
    if (typeof OffscreenCanvas !== "undefined") tintScratchCanvas = new OffscreenCanvas(w, h);
    else if (typeof document !== "undefined" && typeof document.createElement === "function") tintScratchCanvas = document.createElement("canvas");
    else return null;
    tintScratchCtx = tintScratchCanvas.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  }
  if (!tintScratchCtx) return null;
  if (tintScratchCanvas.width !== w || tintScratchCanvas.height !== h) { tintScratchCanvas.width = w; tintScratchCanvas.height = h; }
  tintScratchCtx.clearRect(0, 0, w, h);
  try { tintScratchCtx.drawImage(im as CanvasImageSource, 0, 0); } catch { return null; }
  return { data: tintScratchCtx.getImageData(0, 0, w, h).data, w, h };
}

/** Resize a tintmask image, using non-zero-preserving max/dominant downsampling when shrinking. */
export async function resizeTintMask(im: ImageLike | ImageData, w: number, h: number): Promise<ImageLike> {
  const isImageData = typeof ImageData !== "undefined" && im instanceof ImageData;
  if (!isImageData && im.width === w && im.height === h) return im as ImageLike;
  if (w < im.width || h < im.height) {
    return sliced(async () => {
      const src = readPixelsForTint(im);
      if (src && typeof ImageData !== "undefined") {
        const out = downsampleTintMaskPixels(src.data, src.w, src.h, w, h);
        const imgData = new ImageData(new Uint8ClampedArray(out.buffer as ArrayBuffer, out.byteOffset, out.byteLength), w, h);
        if (typeof createImageBitmap === "function") {
          return await createImageBitmap(imgData, { premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions) as ImageLike;
        }
        return imgData as unknown as ImageLike;
      }
      return await createImageBitmap(im as ImageBitmapSource, { resizeWidth: w, resizeHeight: h, resizeQuality: "pixelated", premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions) as ImageLike;
    });
  }
  if (!isImageData) return resizeImage(im as ImageLike, w, h, "pixelated");
  return sliced(() => createImageBitmap(im as ImageBitmapSource, { resizeWidth: w, resizeHeight: h, resizeQuality: "pixelated", premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions) as Promise<ImageLike>);
}

/** Halve emissive + mask images for the half-size side arrays (no-op without createImageBitmap). */
async function halveSide(list: AtlasRT[], shift: number = SIDE_SHIFT): Promise<boolean> {
  if (typeof createImageBitmap !== "function" || shift === 0) return false;
  const k = 1 / (1 << shift);
  await Promise.all(list.map(async (a) => { if (a.sideDone) return; if (a.emis) a.emis = await resizeBy(a.emis, k, "high"); for (const m of Object.keys(a.masks) as MaskName[]) { const src = a.masks[m]!; a.masks[m] = m === "tintmask" ? await resizeTintMask(src, Math.max(1, Math.floor(src.width * k)), Math.max(1, Math.floor(src.height * k))) : await resizeBy(src, k, "pixelated"); } }));
  return true;
}

/** Downscale every image of the list by k (colour/emissive smooth, masks pixelated); frame sizes stay in 1x px via a.scale. */
async function scaleList(list: AtlasRT[], k: number): Promise<void> {
  if (typeof createImageBitmap !== "function") return;
  await Promise.all(list.map(async (a) => {
    a.img = await resizeBy(a.img!, k, "high"); if (a.emis) a.emis = await resizeBy(a.emis, k, "high");
    for (const m of Object.keys(a.masks) as MaskName[]) { const src = a.masks[m]!; a.masks[m] = m === "tintmask" ? await resizeTintMask(src, Math.max(1, Math.floor(src.width * k)), Math.max(1, Math.floor(src.height * k))) : await resizeBy(src, k, "pixelated"); }
    a.scale *= k;
  }));
}

/** ADR-751: replace a decoded image by a dims-only stub, closing it when it is an ImageBitmap.
 *  ADR-752: a canvas (trimGridAtlas repack pages, OffscreenCanvas / HTMLCanvasElement) is shrunk to 0x0, which frees its
 *  backing store at once — the repack canvases (~100-150 MB on the console boot) used to live until GC. */
export function releaseImage(im: ImageLike): ImageLike {
  const stub = { width: im.width, height: im.height } as ImageLike;
  freeImage(im);
  return stub;
}
/** ADR-752: free an image's pixels now (ImageBitmap.close / canvas 0x0); no-op on dims-only stubs. */
export function freeImage(im: ImageLike | null | undefined): void {
  if (!im) return;
  const c = (im as { close?: () => void }).close; if (typeof c === "function") { try { c.call(im); } catch { /* already closed */ } return; }
  if (typeof (im as { getContext?: unknown }).getContext === "function") { try { (im as { width: number }).width = 0; (im as { height: number }).height = 0; } catch { /* read-only */ } }
}
/** ADR-752: `next` replaces the fresh decode `prev` (fitToPage / trim output): free `prev` unless it is still the same image. */
function replaced<T extends ImageLike | null>(prev: ImageLike | null, next: T): T { if (prev && prev !== next) freeImage(prev); return next; }
/** ADR-751: drop an uploaded resident atlas's CPU images (colour, emissive, sway / tint masks); the sheen mask stays. */
export function releaseAtlasImages(a: { img: ImageLike | null; emis: ImageLike | null; masks: Partial<Record<MaskName, ImageLike>> }): void {
  if (a.img) a.img = releaseImage(a.img);
  if (a.emis) a.emis = releaseImage(a.emis);
  for (const m of Object.keys(a.masks) as MaskName[]) if (m !== "sheen" && a.masks[m]) a.masks[m] = releaseImage(a.masks[m]!);
}

/** Resize a mask to the chosen page size (masks share the 1x layout; sampled by the same UVs). null when impossible. */
async function fitToPage(img: ImageLike, w: number, h: number, isTintMask = false): Promise<ImageLike | null> {
  if (img.width === w && img.height === h) return img;
  if (typeof createImageBitmap !== "function") return null;
  if (Math.abs(img.width / img.height - w / h) > 0.01) return null; // not the same layout
  return isTintMask ? resizeTintMask(img, w, h) : resizeImage(img, w, h, "pixelated");
}

/** ADR-548: fetch vs decode split for the resident atlas load (diag only). defaultImageLoader is the
 *  only path that both fetches and decodes, so the split is accumulated here per call (summed
 *  durations — concurrent loads overlap, see rebuildTimings) and snapshotted around each rebuild's
 *  load phase. Page-ins after boot keep accumulating; rebuild takes a delta, so they never pollute it. */
export const imageLoadStats = { fetchMs: 0, decodeMs: 0, loads: 0 };
export function resetImageLoadStats(): void { imageLoadStats.fetchMs = 0; imageLoadStats.decodeMs = 0; imageLoadStats.loads = 0; }

/** ADR-647 stage B: read a decoded page's RGBA pixels for palette encoding (OffscreenCanvas path).
 *  Returns null where no canvas exists — e.g. a Node harness without an injected extractor — so the
 *  palette page-in fails gracefully (body-only fallback) instead of guessing pixels. Embedders/tests
 *  may inject their own extractor via the AtlasManager `palettePixels` option. */
export async function imageToRgbaPixels(im: ImageLike, w: number, h: number): Promise<Uint8Array | null> {
  if (typeof OffscreenCanvas === "undefined") return null;
  // ADR-846: willReadFrequently => a CPU-backed (software) 2D canvas. This canvas exists ONLY to be read back, so a GPU-accelerated one bought
  // nothing (the readback was a GPU sync) and its worker teardown drained a GPU command buffer on the main thread (1.1-2.3 s stall at t+13 s).
  // drawImage of an already-fitted bitmap is 1:1, so the bytes are identical (pinned by adr846_postentry_smooth.test.ts).
  const c = new OffscreenCanvas(w, h); const g = c.getContext("2d", { willReadFrequently: true }); if (!g) return null;
  g.drawImage(im as CanvasImageSource, 0, 0, w, h);
  return new Uint8Array(g.getImageData(0, 0, w, h).data);
}

/** ADR-649: everything pageInPalette uploads for one palette page, produced by a PaletteEncoder:
 *  the index bytes, the palette, and the MID mip chain (level 0 = the half-size box downscale of the
 *  source, halving to 1x1 — the same levels pageInPalette used to build inline). */
export interface PalettePageData {
  bytesPerIndex: 1 | 2;
  palette: Uint8Array;
  index: Uint8Array;
  mid: { data: Uint8Array; w: number; h: number }[];
}
/** ADR-649: produce a palette page's upload data from a decoded page image at its fitted size.
 *  The encoder TAKES OWNERSHIP of `im` (it closes the bitmap, or transfers it to a worker which
 *  does). Returns null on any failure — pageInPalette then fails the page exactly like a failed
 *  decode does today (body-only fallback, re-requested later). */
export type PaletteEncoder = (im: ImageLike, w: number, h: number) => Promise<PalettePageData | null>;

/** ADR-649: readback pixels -> upload data (palette encode + MID chain), shared by the inline
 *  encoder and the client's palette worker so both produce byte-identical pages. The MID chain
 *  box-downscales the READBACK pixels; ADR-647 built it from resolvePalette(page) instead — the
 *  encoder is bit-exact, so resolving the page reproduces the readback byte for byte and the extra
 *  full-page pass was pure cost (the adr649 gate pins the identity). */
export function paletteDataFromPixels(px: Uint8Array, w: number, h: number): PalettePageData | null {
  const page = encodePalette(px, w, h);
  if (!page) return null;
  const mid: PalettePageData["mid"] = [];
  let m = downscaleRgbaBox(px, w, h, 2);
  for (;;) { mid.push(m); if (m.w === 1 && m.h === 1) break; m = downscaleRgbaBox(m.data, m.w, m.h, 2); }
  return { bytesPerIndex: page.bytesPerIndex, palette: page.palette, index: page.index, mid };
}

/** ADR-649: the inline (main-thread) palette encoder — ADR-647 stage B's original pipeline:
 *  resize to the fitted size, read the pixels back, then paletteDataFromPixels. */
export async function encodePalettePageInline(palettePixels: (im: ImageLike, w: number, h: number) => Promise<Uint8Array | null>, im: ImageLike, w: number, h: number): Promise<PalettePageData | null> {
  let cur: ImageLike = im;
  try {
    if (cur.width !== w || cur.height !== h) cur = await createImageBitmap(cur as ImageBitmapSource, { resizeWidth: w, resizeHeight: h, resizeQuality: "high", premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions) as ImageLike;
    const px = await palettePixels(cur, w, h);
    if (!px) return null;
    return paletteDataFromPixels(px, w, h);
  } catch { return null; } finally {
    if (cur !== im && typeof (cur as ImageBitmap).close === "function") (cur as ImageBitmap).close();
    if (typeof (im as ImageBitmap).close === "function") (im as ImageBitmap).close();
  }
}

/** ADR-647 stage D: can this environment feed palette encoding at all? Palette page-in needs pixel
 *  readback; where that does not exist (a Node harness, a canvas-less embedder) the character
 *  pools must plan their previous storage instead of palette — a per-page failure would leave
 *  characters body-only forever. Probed once per manager: a 1x1 fill + readback round-trip. */
export function probePalettePixels(): boolean {
  try {
    if (typeof OffscreenCanvas === "undefined") return false;
    const g = new OffscreenCanvas(1, 1).getContext("2d"); if (!g) return false;
    g.fillStyle = "#010203"; g.fillRect(0, 0, 1, 1);
    const d = g.getImageData(0, 0, 1, 1).data;
    return d[0] === 1 && d[1] === 2 && d[2] === 3;
  } catch { return false; }
}

export async function defaultImageLoader(url: string): Promise<ImageLike> {
  // ADR-559: the asset slot covers the fetch + blob() ONLY; it is released before the decode,
  // which runs under the separate decode cap (withDecodeSlot, ASSET_DECODE_CONCURRENCY) shared
  // with decodeImageBlob. Before this split a slot was held for the whole fetch+decode, so the
  // load wall was (summed fetch + summed decode) / 8 no matter how warm the cache was.
  let fetchMs = 0;
  const blob = await assetFetchBlob(url, (ms) => { fetchMs = ms; }); // ADR-904: cache hits bypass the 8 network slots
  let decodeMs = 0;
  const bmp = await withDecodeSlot(async () => {
    const d0 = now();
    const b = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    decodeMs = now() - d0;
    return b;
  });
  imageLoadStats.fetchMs += fetchMs; imageLoadStats.decodeMs += decodeMs; imageLoadStats.loads++;
  return bmp as ImageLike;
}

/**
 * ADR-558: decode-at-scale counters (diag / tests). `scaled` counts images decoded ONCE at their
 * final fitted size via createImageBitmap resize options; `full` counts full-size decodes through
 * the two helpers below (the legacy route for scale-1 / trim / fallback / mismatched-side atlases).
 * defaultImageLoader itself is not counted here (it predates the split and is the page-in path).
 */
export const decodeScaleStats = { scaled: 0, full: 0 };
export function resetDecodeScaleStats(): void { decodeScaleStats.scaled = 0; decodeScaleStats.full = 0; }

/**
 * ADR-558: page dimensions WITHOUT decoding: the PNG IHDR chunk (bytes 16..24 of the file) is the
 * ground truth for page size — the fitBudget search only ever reads img.width/height (dims()/cap()/
 * pack()), so it can run on these dims before any image is decoded. Null for a non-PNG blob (or a
 * truncated header): the caller keeps that atlas on the legacy decode-full-first path, so its real
 * decoded dims feed the search exactly as before.
 */
export async function pngImageDims(blob: Blob): Promise<{ width: number; height: number } | null> {
  try {
    const buf = await blob.slice(0, 33).arrayBuffer();
    const b = new Uint8Array(buf);
    if (b.length < 33) return null;
    const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i++) if (b[i] !== SIG[i]) return null;
    if (b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return null; // "IHDR"
    const dv = new DataView(buf);
    const width = dv.getUint32(16), height = dv.getUint32(20);
    return width > 0 && height > 0 ? { width, height } : null;
  } catch { return null; }
}

/** ADR-558: fetch one image's blob (fetch half of defaultImageLoader, same slot + stats split).
 *  The slot is released before the decode: the fit search sits between fetch and decode, and
 *  holding 8 slots across it would starve the remaining fetches. ADR-559 owns the same split
 *  for the page-in path; here it is a structural requirement of decode-at-scale. */
export async function fetchImageBlob(url: string): Promise<Blob> {
  const blob = await assetFetchBlob(url, (ms) => { imageLoadStats.fetchMs += ms; }); // ADR-904
  return blob;
}

/**
 * ADR-558: decode a fetched blob, optionally AT a final size. The scaled form passes EXACTLY the
 * options resizeImage passes today ("high" colour/emissive, "pixelated" masks, premultiplyAlpha /
 * colorSpaceConversion "none") — the same createImageBitmap resize call, made at decode time
 * instead of after a full-size decode. That identity of call + options is the pixel-identity
 * foundation (hash-proven in adr558 tests, the ADR-551 standard).
 */
export async function decodeImageBlob(blob: Blob, scale?: { w: number; h: number; q: "high" | "pixelated" }): Promise<ImageLike> {
  // ADR-559: the decode runs under the shared decode cap, NOT an asset slot — ADR-558 already
  // released the fetch slot before this point (fetchImageBlob), and re-acquiring one of the 8
  // fetch lanes for the decode would put decode back on the fetch pool's critical path.
  return withDecodeSlot(async () => {
    const d0 = now();
    const bmp = scale
      ? await createImageBitmap(blob, { resizeWidth: scale.w, resizeHeight: scale.h, resizeQuality: scale.q, premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions)
      : await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    imageLoadStats.decodeMs += now() - d0; imageLoadStats.loads++;
    if (scale) decodeScaleStats.scaled++; else decodeScaleStats.full++;
    return bmp as ImageLike;
  });
}

export class AtlasManager {
  readonly layerSize: number;
  /** ADR-751: close resident CPU images after upload (tests that inspect listAtlases() pixels turn this off). */
  releaseSources = true;
  tex: WebGLTexture | null = null;
  /** Wearable pool colour array (compressed when KTX2 is usable); sampled for layers >= poolFirst (shader uPoolFirst). */
  poolTex: WebGLTexture | null = null; poolFirst = 1 << 20;
  /**
   * ADR-647 stage B: per palette pool, the three textures pageInPalette uploads into, keyed by pool
   * class — index (one index per texel, one layer per pool slot), palette (one palette per slot),
   * MID (the half-size RGBA copy with its own mip chain). Allocated in upload() when the pool plans
   * palette storage; stage C binds them in the sprite shader. A page's slot index (its LRU slot
   * within the pool) is its layer in all three textures.
   */
  palTex = new Map<string, { indexTex: WebGLTexture; paletteTex: WebGLTexture; midTex: WebGLTexture; bpi: 1 | 2; slots: number; pw: number; ph: number }>();
  /** ADR-647 stage C: per-frame-entry palette routing (RGBA32F, 1 texel per frame-table entry:
   *  page origin in layer texels, palette slot, class 0 wear / 1 body; class -1 = not palette).
   *  Written by writeFrames alongside the frame table; dirty rows upload in beginFrame. */
  palFrameTex: WebGLTexture | null = null;
  private palTable: Float32Array = new Float32Array(0);
  private palRowDirty: Uint8Array = new Uint8Array(0);
  private palDirty0 = -1; private palDirty1 = -1;
  /** ADR-647: palette page-in outcomes (diag / tests). */
  readonly paletteStats = { pages: 0, failed: 0 };
  /** ADR-647 stage B: pixel extractor for palette encoding (default imageToRgbaPixels above). */
  private palettePixels: (im: ImageLike, w: number, h: number) => Promise<Uint8Array | null> = imageToRgbaPixels;
  /** ADR-649: palette page encoder (default: the inline pipeline over palettePixels; the client
   *  injects a worker-pool encoder so the readback + encode + MID chain run off the main thread). */
  private paletteEncoder: PaletteEncoder = (im, w, h) => encodePalettePageInline(this.palettePixels, im, w, h);
  private paletteEncoderInjected = false;
  /** ADR-647 stage D: an embedder-supplied extractor counts as capable; otherwise probePalettePixels decides (cached). */
  private paletteExtractorInjected = false;
  private paletteCapableCache: boolean | null = null;
  private paletteCapable(): boolean {
    if (this.paletteCapableCache === null) this.paletteCapableCache = this.paletteExtractorInjected || this.paletteEncoderInjected || probePalettePixels();
    return this.paletteCapableCache;
  }
  private compressedCaps: CompressedTextureSupport | null = null;
  /** GPU compressed-texture support (IsoRenderer passes capabilities.compressed); KTX2 is used only with a transcoder installed. */
  setCompressed(c: CompressedTextureSupport | null): void { this.compressedCaps = c; }
  get ktx2Target(): Ktx2Target | null { return this.compressedCaps ? ktx2Target(this.compressedCaps) : null; }
  /**
   * Device px per 1x texel of nearby characters (camera scale x sprite scale), set every frame by IsoRenderer. The wear
   * pool is stored at the smallest page scale whose texels are still >= 1 device px (never blurrier than the 1:1 mip):
   * magnified (r >= 1) -> 1x with no mip chain (levels never sampled are not allocated).
   */
  charFootprint = 1;
  /** Magnify atlas/pool arrays with NEAREST instead of LINEAR (set before setRegistry; the character preview draws at an
   *  integer device scale and must stay as crisp as Canvas2D's imageSmoothingEnabled = false). */
  magNearest = false;
  /** ADR-647: palette storage for the character pools (see PALETTE_POOLS_ENABLED; instance field so gates can exercise the plan). */
  palettePools = PALETTE_POOLS_ENABLED;
  setCharFootprint(r: number): void { if (r > 0 && Number.isFinite(r)) this.charFootprint = r; }
  wearScale(): number { const r = this.charFootprint; return r > 0.5 ? 1 : r > 0.25 ? 0.5 : 0.25; }
  private wearPool(): Pool | undefined { return this.pools.find((p) => p.cls === "wear"); }
  /** A re-tier asked for the @2x wear pages (magnified doll) and the plan still chose 1x (budget / geometry): do not re-ask. */
  private wear2xFutile = false;
  private wear2xAsked = false;
  /** Colour bytes of one layer of the own wear array (vs rgbaBytes(S,S,true) in the shared array). */
  private ownLayerBytes(o: NonNullable<Pool["own"]>): number { if (o.palette) return o.palLayerBytes ?? 0; let b = 0, s = this.layerSize; for (let l = 0; l < o.levels; l++, s = Math.max(1, s >> 1)) b += o.fmt !== null ? blockBytes(s, s) : s * s * 4; return b; }
  /**
   * ADR-647/900: per-slot and per-layer VRAM of a palette pool, exactly what
   * allocPaletteTextures allocates: index (pw*ph*bpi) + palette (256*palH*4) + MID
   * (half-size RGBA with its full mip chain), per slot; a layer holds perLayer slots.
   * The old palLayerBytes priced the index/MID at full layerSize (2048²) instead of the
   * slot pitch, overstating a body layer by ~35% and a wear layer by more.
   */
  private paletteSlotBytesGeom(pw: number, ph: number, bpi: 1 | 2): number {
    let mid = 0; const mw = Math.max(1, pw >> 1), mh = Math.max(1, ph >> 1);
    const levels = Math.max(1, Math.floor(Math.log2(Math.max(mw, mh))) + 1);
    for (let l = 0; l < levels; l++) mid += Math.max(1, mw >> l) * Math.max(1, mh >> l) * 4;
    return pw * ph * bpi + 256 * (bpi === 1 ? 1 : 256) * 4 + mid;
  }
  private paletteLayerBytes(p: Pool, bpi: 1 | 2): number { return p.perLayer * this.paletteSlotBytesGeom(p.pw, p.ph, bpi); }
  private paletteSlotBytes(p: Pool, bpi: 1 | 2): number { return this.paletteSlotBytesGeom(p.pw, p.ph, bpi); }
  /** ADR-647 stage B: allocate a palette pool's three textures (one layer per pool slot). Index and
   *  palette are NEAREST / level-0 only — an index must never be filtered or mipped. MID is the
   *  half-size RGBA copy with a full mip chain (its levels are uploaded explicitly by
   *  pageInPalette, never generated — deterministic on every GPU, like the RGBA path's own mips). */
  private allocPaletteTextures(p: Pool, bpi: 1 | 2, into: Map<string, { indexTex: WebGLTexture; paletteTex: WebGLTexture; midTex: WebGLTexture; bpi: 1 | 2; slots: number; pw: number; ph: number }> = this.palTex, onTex?: (t: WebGLTexture) => void): void {
    const gl = this.gl; const slots = p.perLayer * p.layers; const palH = bpi === 1 ? 1 : 256;
    const mw = Math.max(1, p.pw >> 1), mh = Math.max(1, p.ph >> 1);
    const levels = Math.max(1, Math.floor(Math.log2(Math.max(mw, mh))) + 1);
    const tex = (internalFormat: number, w: number, h: number, n: number, lv: number, minFilter: number, magFilter: number): WebGLTexture => {
      const t = gl.createTexture()!; onTex?.(t); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, lv, internalFormat, w, h, n);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, minFilter);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, magFilter);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const err = gl.getError(); if (err !== gl.NO_ERROR) { this.uploadErrors.push(`palette texStorage3D ${p.cls}: 0x${err.toString(16)}`); if (err === gl.OUT_OF_MEMORY) this.oomFlag = true; }
      return t;
    };
    const indexTex = tex(bpi === 1 ? gl.R8UI : gl.RG8UI, p.pw, p.ph, slots, 1, gl.NEAREST, gl.NEAREST);
    const paletteTex = tex(gl.RGBA8, 256, palH, slots, 1, gl.NEAREST, gl.NEAREST);
    const midTex = tex(gl.RGBA8, mw, mh, slots, levels, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
    into.set(p.cls, { indexTex, paletteTex, midTex, bpi, slots, pw: p.pw, ph: p.ph });
  }
  private deletePaletteTextures(): void {
    for (const t of this.palTex.values()) { this.gl.deleteTexture(t.indexTex); this.gl.deleteTexture(t.paletteTex); this.gl.deleteTexture(t.midTex); }
    this.palTex.clear();
  }
  /**
   * ADR-900: bytes upload() allocates beyond the colour/side arrays `alloc` already counts:
   * palette textures (index+palette+MID per palette pool) and the frame/palette tables
   * (RGBA32F: frame TABLE_W*2 texels/row, palette TABLE_W texels/row, 16 B/texel).
   * gpuBytes used to exclude both, so diag understated demand by the palette pools
   * (~30 MB on the phone plan) plus tables, and resident was a residual of two wrong numbers.
   */
  private paletteAllocBytes(pools: Pool[]): number {
    return pools.reduce((t, p) => t + (p.own?.palette ? p.layers * this.ownLayerBytes(p.own) : 0), 0);
  }
  private tableAllocBytes(totalFrames: number): number {
    const rows = Math.ceil(Math.max(1, totalFrames) / TABLE_W);
    return (TABLE_W * 2 + TABLE_W) * rows * 16;
  }
  /** ADR-900: pool share of gpuBytes — each pool's colour layers at its storage class plus its side layers. */
  private poolAllocBytes(pools: Pool[]): number {
    const side1 = rgbaBytes(Math.max(1, this.layerSize >> this.sideShift), Math.max(1, this.layerSize >> this.sideShift), true);
    return pools.reduce((t, p) => t + p.layers * ((p.own ? this.ownLayerBytes(p.own) : rgbaBytes(this.layerSize, this.layerSize, true)) + side1 * ((p.tint ? sideChannels("tint", this.phoneMemory) / 4 : 0) + (p.emis ? sideChannels("emis", this.phoneMemory) / 4 : 0))), 0);
  }
  private ownSaving(): number { return this.pools.reduce((t, p) => t + (p.own ? p.layers * (rgbaBytes(this.layerSize, this.layerSize, true) - this.ownLayerBytes(p.own)) : 0), 0); }
  /**
   * Streamed pools (vehicles, then wearables) are the tail layers: give them their own colour array, KTX2-compressed
   * (ETC1S -> probe target, level 0) when every streamed atlas has a KTX2 twin and pages are 1x, else RGBA8. Only the
   * levels that are sampled are allocated: magnified (footprint >= page scale) -> 1 level.
   */
  /** Side-array bytes not allocated for pool layers (sheen/sway always, emissive unless a pool streams emissive). */
  private sideSaving(list: AtlasRT[]): number {
    const h = Math.max(1, this.layerSize >> this.sideShift); const poolLayers = this.pools.reduce((t, p) => t + p.layers, 0);
    const skipped = (["sheen", "sway"] as const).filter((m) => list.some((a) => a.masks[m])).length + (!this.pools.some((p) => p.emis) && list.some((a) => a.emis) ? 1 : 0);
    return poolLayers * skipped * rgbaBytes(h, h, true);
  }
  /** KTX2 level of an atlas's file feeding pool level 0, and the scale it is stored at: 2x pools read the @2x KTX2 (1x-only
   *  sheets: the 1x file at scale 1), k <= 1 pools skip log2(1/k) levels of the 1x file (magnified top levels never sampled). */
  private ownSource(a: AtlasRT, k: number): { url: string | undefined; base: number; scale: number } {
    if (k >= 2) { const p2 = a.source.pages?.find((q) => q.scale === 2) as { scale: number; url: string; ktx2?: string } | undefined; return p2?.ktx2 ? { url: p2.ktx2, base: 0, scale: 2 } : { url: a.source.ktx2, base: 0, scale: 1 }; }
    return { url: a.source.ktx2, base: Math.max(0, Math.round(Math.log2(1 / k))), scale: k };
  }
  /** Mip levels the tail array needs at the current on-screen footprint: stored texels per device px = k / footprint;
   *  magnified (<= 1) -> level 0 only; minified by m -> ceil(log2 m) + 1 levels (trilinear), at most OWN_MAX_LEVELS. */
  private ownLevelsFor(pools: Pool[]): number {
    let n = 1; for (const p of pools) { if (p.cls === "body") continue; const m = Math.log2(p.k / this.charFootprint); if (m > 0) n = Math.max(n, Math.ceil(m) + 1); }
    // ADR-149: hi-res painted pet sheets (704px frames) are drawn far below their stored size, independent of the character
    // footprint: without the mip tail they were point-sampled from level 0 (sparkly, then smeared by the upscale = "blurry")
    if (pools.some((p) => p.cls === "stream") && this.streamPets) n = OWN_MAX_LEVELS;
    return Math.min(OWN_MAX_LEVELS, n);
  }
  /** ADR-149: a streamed pool holds hi-res pet sheets (set by upload before planOwn). */
  private streamPets = false;
  /** ADR-900: bounded share of the compression saving reinvested into planning allowances
   *  (reserve hold + planPool budget) at phone-class budgets; set per rebuild. */
  private planningReinvestBytes = 0;
  private tailPools(): Pool[] { return [...this.pools].sort((x, y) => x.first - y.first); }
  /**
   * Streamed pools (building tiers, bodies, vehicles, wearables) are the tail layers: they get their own colour array, KTX2-compressed
   * (ETC1S -> probe target, full mip chains) when every tail atlas has a KTX2 twin and every pool scale is a power of two
   * <= 2 (the KTX2 mips are those scales), else RGBA8. Only sampled levels are allocated (ownLevelsFor).
   */
  private planOwn(): void {
    for (const p of this.pools) delete p.own;
    // ADR-220: with the VRAM for it, character pools (body/wear) are not part of the compressed tail (lossless paper-doll art)
    const lossless = losslessCharPools(this.textureBudgetMB);
    // ADR-647: character pools plan palette storage instead of the tail / shared array — only where
    // pixel readback exists (stage D capability gate); elsewhere they keep the previous storage.
    const charPalette = this.palettePools && this.paletteCapable() ? this.tailPools().filter((p) => CHAR_POOL_CLS.has(p.cls) && PALETTE_POOL_BPI[p.cls] !== undefined) : [];
    // ADR-900: shared pools (PNG-only splits, lossless character pools) live in the main RGBA
    // array and must be planned BEFORE the palette/tail block: the main array holds
    // colourLayers = layers - ownLayers - palLayers layers indexed from 0, so a shared pool
    // after a palette pool would index past the array. The rebuild group order guarantees
    // this; the tiling check below refuses own storage (all-shared fallback) if it ever
    // stops holding, rather than allocating a layout the shader cannot sample.
    const isShared = (p: Pool): boolean => !!p.shared || (lossless && CHAR_POOL_CLS.has(p.cls) && !charPalette.includes(p));
    const tail = this.tailPools().filter((p) => !charPalette.includes(p) && !isShared(p));
    // every pool with own storage (palette block first, then the shared-texture tail) must
    // tile the layer space contiguously to the end, with only shared pools before it
    const seq = [...charPalette, ...tail].sort((x, y) => x.first - y.first);
    if (!seq.length) return;
    if (this.pools.some((p) => isShared(p) && p.first >= seq[0]!.first)) return;
    if (tail.length && charPalette.some((p) => p.first >= tail[0]!.first)) return; // ADR-923: tail must stay contiguous at the end
    let at = seq[0]!.first; for (const p of seq) { if (p.first !== at) return; at += p.layers; } if (at !== this.layers) return;
    for (const p of charPalette) {
      const bpi = PALETTE_POOL_BPI[p.cls]!;
      p.own = { fmt: null, target: null, levels: 1, palette: bpi, palLayerBytes: this.paletteLayerBytes(p, bpi) };
      p.slotBytes = p.slotBytes - rgbaBytes(p.sw, p.sh, true) + this.paletteSlotBytes(p, bpi);
    }
    if (!tail.length) return;
    const t = this.ktx2Target; const pow2 = (k: number) => k <= 2 && Number.isInteger(Math.log2(k));
    // ADR-900: compression is per-pool in effect — the rebuild splits PNG-only pages into a
    // shared pool, so every tail pool here is all-KTX2 and compresses. The single poolTex
    // still has one format: if a tail pool ever cannot compress (unsplit poison, non-pow2
    // scale), the whole tail falls back to RGBA8 own storage exactly as before — and the
    // planner now charges that truthfully (poolLayerCost), so it can no longer overshoot
    // the budget silently.
    const comp = t !== null && tail.every((p) => pow2(p.k)) && this.atlases.every((a) => !a.lazy || !tail.includes(this.poolOfA(a)!) || !!a.source.ktx2);
    const levels = this.ownLevelsFor(tail);
    for (const p of tail) {
      p.own = { fmt: comp ? GL_FORMAT[t!][0] : null, target: comp ? t : null, levels };
      let cb = 0; for (let l = 0, w = p.sw, h = p.sh; l < levels; l++, w = Math.max(1, w >> 1), h = Math.max(1, h >> 1)) cb += comp ? blockBytes(w, h) : w * h * 4;
      p.slotBytes = p.slotBytes - rgbaBytes(p.sw, p.sh, true) + cb;
    }
  }
  emisTex: WebGLTexture | null = null;
  /** ADR-510: layer windows of the side arrays (sprites.ts binds them as uWinE / uWinS / uWinW / uWinT). */
  sideWindows: Record<SideArray, SideWindow> = { emis: NO_SIDE_WINDOW, sheen: NO_SIDE_WINDOW, sway: NO_SIDE_WINDOW, tint: NO_SIDE_WINDOW };
  /** ADR-918: mobile WebGL only; desktop, console and WebGPU keep their existing storage. */
  phoneMemory = false;
  budgetTrimmedLayers = 0;

  private sideUpload(kind: SideArray, level: number, x: number, y: number, z: number, w: number, h: number, depth: number, format: number, type: number, source: TexImageSource | ArrayBufferView): void {
    const gl = this.gl;
    const ch = sideChannels(kind, this.phoneMemory);
    if (ch === 4) {
      if (ArrayBuffer.isView(source)) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, x, y, z, w, h, depth, format, type, source as Uint8Array);
      else gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, x, y, z, w, h, depth, format, type, source as TexImageSource);
      return;
    }
    const compactFormat = ch === 2 ? 0x8227 /* RG */ : 0x1903 /* RED */;
    if (!ArrayBuffer.isView(source) && kind !== "emis") {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, x, y, z, w, h, depth, compactFormat, type, source as TexImageSource);
      return;
    }
    let packed: Uint8Array;
    if (ArrayBuffer.isView(source)) packed = packSidePixels(source as unknown as Uint8Array, kind);
    else {
      const px = readPixelsForTint(source as unknown as ImageLike);
      if (px) packed = packSidePixels(px.data, kind);
      else {
        this.uploadErrors.push("compact emissive image could not be read");
        packed = new Uint8Array(w * h);
      }
    }
    const alignment = 0x0cf5; // UNPACK_ALIGNMENT
    // Avoid a synchronous getParameter per upload. Every other upload path leaves the default 4.
    gl.pixelStorei(alignment, 1);
    try { gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, x, y, z, w, h, depth, compactFormat, type, packed); }
    finally { gl.pixelStorei(alignment, 4); }
  }

  private actualLayoutBytes(list: readonly AtlasRT[]): number {
    const S = this.layerSize, side1 = rgbaBytes(Math.max(1, S >> this.sideShift), Math.max(1, S >> this.sideShift), true);
    const sw = this.planSideWindows(list);
    let bytes = this.tableAllocBytes(this.totalFrames);
    for (const k of ["emis", "sheen", "sway", "tint"] as const) bytes += sw[k].count * side1 * sideChannels(k, this.phoneMemory) / 4;
    const poolLayers = this.pools.reduce((t, p) => t + p.layers, 0);
    bytes += Math.max(1, this.layers - poolLayers) * rgbaBytes(S, S, true);
    for (const p of this.pools) bytes += p.layers * this.poolColourLayerBytes(p.storage ?? (p.shared ? "shared" : "comp"), p.cls, undefined, p.k, p);
    return bytes;
  }

  /** ADR-918: enforce the phone budget on the complete layout. Spare LRU layers are removed last;
   *  texture resolution, resident art, character bodies and wearable pools are preserved. */
  private enforcePhoneBudget(list: readonly AtlasRT[]): void {
    if (!this.phoneMemory || !this.pools.length) return;
    this.budgetTrimmedLayers = 0;
    const pools = this.pools;
    const start = Math.min(...pools.map((p) => p.first)); // ADR-923: never assume pools[0] has the lowest first
    const relayout = (): void => { let at = start; for (const p of [...pools].sort((a, b) => a.first - b.first)) { p.first = at; at += p.layers; } this.layers = at; };
    const order = (seq: Pool[]): void => {
      // Assign to the same contiguous range occupied by seq, in the requested order.
      let at = Math.min(...seq.map((p) => p.first));
      for (const p of seq) { p.first = at; at += p.layers; }
    };

    // Group compressed pools by the side arrays they use, removing unsampled gaps between windows.
    const tail = pools.filter((p) => p.storage === "comp" || p.storage === "rgbaOwn").sort((a, b) => a.first - b.first);
    if (tail.length > 1) {
      const rank = (p: Pool, mode: number): number => mode === 0
        ? (p.tint && p.emis ? 0 : p.emis ? 1 : p.tint ? 2 : 3)
        : (p.tint && p.emis ? 0 : p.tint ? 1 : p.emis ? 2 : 3);
      const score = (): number => {
        const sw = this.planSideWindows(list);
        return (["emis", "sheen", "sway", "tint"] as const).reduce((t, k) => t + sw[k].count * sideChannels(k, true), 0);
      };
      let best = tail, bestScore = score();
      for (const mode of [0, 1]) {
        const candidate = [...tail].sort((a, b) => rank(a, mode) - rank(b, mode));
        order(candidate);
        const sc = score();
        if (sc < bestScore) { best = candidate; bestScore = sc; }
      }
      order(best);
    }

    const budget = this.textureBudgetMB * 1048576;
    let total = this.actualLayoutBytes(list);
    for (const floor of [2, 1]) {
      while (total > budget) {
        const allCandidates = pools.filter((p) => p.cls !== "body" && p.cls !== "wear" && p.layers > floor && p.lru.size === 0);
        if (!allCandidates.length) break;
        // ADR-920: keep regular stream@1 at >= 3 layers (12 slots) while other pools still have spare layers above floor.
        const nonStream = allCandidates.filter((p) => !(p.cls === "stream" && p.perLayer > 1 && p.layers <= 3));
        const candidates = nonStream.length ? nonStream : allCandidates;
        const excess = total - budget;
        const cost = (p: Pool): number => this.poolColourLayerBytes(p.storage ?? (p.shared ? "shared" : "comp"), p.cls, undefined, p.k, p)
          + rgbaBytes(Math.max(1, this.layerSize >> this.sideShift), Math.max(1, this.layerSize >> this.sideShift), true)
          * ((p.tint ? 0.5 : 0) + (p.emis ? 0.25 : 0));
        // Balance the cache capacities; for the last removal prefer the smallest layer that closes the gap.
        const sufficient = candidates.filter((p) => cost(p) >= excess).sort((a, b) => cost(a) - cost(b) || b.layers - a.layers);
        const victim = sufficient.length ? sufficient[0]! : [...candidates].sort((a, b) => b.layers - a.layers || cost(b) - cost(a))[0]!;
        victim.layers--;
        victim.lru.shrink(victim.layers * victim.perLayer);
        this.budgetTrimmedLayers++;
        relayout();
        total = this.actualLayoutBytes(list);
      }
      if (total <= budget) break;
    }
  }

  /** Side-array windows for the packed resident `list` and the planned pools (see sideWindow). */
  private planSideWindows(list: readonly AtlasRT[]): Record<SideArray, SideWindow> {
    const need: Record<SideArray, number[]> = { emis: [], sheen: [], sway: [], tint: [] };
    for (const a of list) { if (a.emis) need.emis.push(a.layer); if (a.masks.sheen) need.sheen.push(a.layer); if (a.masks.sway) need.sway.push(a.layer); if (a.masks.tintmask) need.tint.push(a.layer); }
    for (const p of this.pools) for (let l = p.first; l < p.first + p.layers; l++) { if (p.emis) need.emis.push(l); if (p.tint) need.tint.push(l); }
    return { emis: sideWindow(need.emis), sheen: sideWindow(need.sheen), sway: sideWindow(need.sway), tint: sideWindow(need.tint) };
  }
  /** sheen (R sheen, G darken, B drip spawn), sway weight (R) and tint mask arrays, same layout as `tex`. */
  sheenTex: WebGLTexture | null = null; swayTex: WebGLTexture | null = null; tintMaskTex: WebGLTexture | null = null;
  /** Status tint table (see header). */
  tintTex: WebGLTexture | null = null;
  frameTex: WebGLTexture | null = null;
  /** Target page scale (quality tier x dpr x zoom); pages are chosen with AssetRegistry.pickPage. */
  private pageScale = 1;
  private statusTints: Record<StatusTintName, StatusTint> | null = null;
  private tintRows: (Record<string, { color: number; strength: number; mode: string; saturation?: number }> | null)[] = [null];
  private maskPixels = new Map<string, { w: number; h: number; data: Uint8ClampedArray } | null>();
  registry: AssetRegistry | null = null;
  /** Bumped on every successful (re)build. */
  version = 0;
  private atlases: AtlasRT[] = [];
  private atlasById = new Map<number, AtlasRT>();
  private sprites: (SpriteRT | undefined)[] = [];
  /** ADR-554: sprite-table cache across rebuilds with an unchanged registry. buildSpriteTables is
   *  pure given (registry, list) and SpriteRT is scale-independent (no scale/UV — UVs are computed
   *  in writeFrames from a.scale at upload), so the tables survive a re-tier / preset-change /
   *  context-restore rebuild unchanged. Keyed on registry identity + the ordered atlas-id list
   *  (atlasIdx is a position in list, so order matters, not just the set). frameTintRows is NOT
   *  cached here: its keys are at.base + f and bases move with every repack. */
  private spriteTablesCache: { registry: AssetRegistry; ids: number[]; sprites: (SpriteRT | undefined)[] } | null = null;
  private cachedSpriteTables(registry: AssetRegistry, list: AtlasRT[]): (SpriteRT | undefined)[] {
    const c = this.spriteTablesCache;
    if (c && c.registry === registry && c.ids.length === list.length && c.ids.every((id, i) => id === list[i]!.id)) return c.sprites;
    const sprites = buildSpriteTables(registry, list);
    this.spriteTablesCache = { registry, ids: list.map((a) => a.id), sprites };
    return sprites;
  }
  private held: [string, string][] = []; // (kind,url) pairs held in AssetManager
  private themes = new Map<string, Record<string, AtlasSource>>();
  private baseSources = new Map<string, AtlasSource>();
  /** Image sources passed to setRegistry (e.g. for a second renderer / the creator preview). */
  get sources(): ReadonlyMap<string, AtlasSource> { return this.baseSources; }
  private layers = 0; private maxLayers = 256;
  private totalFrames = 0;
  private hasEmissive = false;
  static readonly IMAGE_KIND = "render:image";
  private swayByKey = new Map<string, SwayParams>();
  private swayById: (Float32Array | undefined)[] = [];
  private keyById: (string | undefined)[] = [];
  private windsockById: (boolean | undefined)[] = [];
  /** Stream cosmetics-only atlases through the page pool (false = load everything at rebuild, the old behaviour). */
  streamWearables = true;
  /** ADR-843: character-preview mode — retire all non-character atlases so a 1-character preview never decodes/uploads world art or pollutes resizeCache. */
  characterOnly = false;
  /** Pool sizing (set before setRegistry). Default: the best scale that holds every streamed page, else the best
   *  scale holding minSlots. A creator preview wants sharp art and few pages: { coverAll: false, minSlots: 16 }. */
  poolPolicy: { coverAll: boolean; minSlots?: number; /** false: one wear pool sized to the largest page (pre-split behaviour) */ splitWear?: boolean } = { coverAll: true };
  /** VRAM accountant (bytes resident / budget / page-ins / evictions); see vramStats. */
  readonly vram: VramAccountant;
  private pools: Pool[] = [];
  /** bodyAtlasKeys() of the current registry (body pool membership + scale rule). */
  private bodyPageKeys = new Set<string>();
  /** ADR-553: body type of the local player, once the client knows the appearance (stored character /
   *  creator — main.ts calls setLocalBodyType before enterWorld). The boot rebuild runs before any
   *  appearance exists, so unset means no body page is eager there; the ADR-544 drain pages the
   *  first-view bodies in before the overlay lifts instead. Survives rebuilds (a re-tier rebuild
   *  re-applies the same eager set). */
  private localBodyType: BodyType | undefined;
  /** ADR-553: body-pool pages the last rebuild paged in eagerly (the local type's set that landed
   *  state 2). This is what rebuildTimings.bodyPages / vramStats.bodyPages report — ADR-548's
   *  count of *all* body pages now lives only in bodyPageKeys (pool membership, not residency). */
  private eagerBodyPages = 0;
  /** Stream Art vehicle sheets per vehicle (refcounted by VehicleView through retainSprite/releaseSprite). */
  streamVehicles = true;
  /** Stream building_t1..t4 per tier present nearby (refcounted by IsoRenderer's BuildingTierStreamer). */
  streamBuildingTiers = true;
  /** ADR-512: trim-repack the TRIM_ATLAS_RE grid sheets on load (lossless; false = upload the sheets as shipped). */
  trimAtlases = true;
  /** Page manifest `residency: "stream"` atlases through the stream pool (false = load them resident like before). */
  streamSheets = true;
  /** ADR-651 (streaming v2): page the late sheets (DEFERRED_SHEET_RE — riding poses, zombie
   *  sheets, tier-2+ door/gate swings) through the deferred pool instead of loading them in
   *  the boot rebuild; rebuild requests them as a background warm once it completes. They can
   *  never appear in a spawn first view, and the first-view drain still warms any that do
   *  appear (a passing rider, a night start) before entry. false = everything resident at
   *  rebuild, the pre-ADR-651 behaviour. */
  deferLateSheets = true;
  /** Bumped on every rebuild (pools / sprite tables replaced): refcount holders re-retain. */
  layoutVersion = 0;
  /** glGetError after each page-in (a CPU/GPU sync). IsoRenderer.syncPoints=false turns it off for honest profiling. */
  syncChecks = true;
  private poolOfA(a: AtlasRT): Pool | undefined { return a.lazy ? this.pools[a.lazy.pool] : undefined; }
  /** Pool may page now (fallback step 1 stops the wearable pool only; vehicles keep their placeholder fallback). */
  /** Wearables off (ladder EvictWearables) still pages in the local player + nearby characters (prio <= PRIO_NEAR). */
  private poolOn(p: Pool, prio = Infinity): boolean { return (p.cls !== "wear" && p.cls !== "stream") || this.wearablesOn || prio <= PRIO_NEAR; }
  private table: Float32Array = new Float32Array(0); private tableDirty0 = -1; private tableDirty1 = -1; /** ADR-154: rows patched since the last upload (only these go to the GPU) */ private tableRowDirty = new Uint8Array(0);
  private tintRowMap = new Map<number, number>();
  private frame = 1; private gen = 0; private inflight = 0; private queue: AtlasRT[] = [];
  /** ADR-848: cooperative cancel for a background build (the character-creator preview). When it reads aborted (or after dispose()),
   *  rebuild() stops at its next checkpoint, releases what it loaded and throws AtlasAbortError instead of decoding / uploading on. */
  abortSignal: { readonly aborted: boolean } | undefined;
  private isDisposed = false;
  /** True once the build was cancelled (abortSignal) or the manager disposed. */
  get aborted(): boolean { return this.isDisposed || !!this.abortSignal?.aborted; }
  /** ADR-797: deferred/zombie pages still waiting for the background warm (set at rebuild end);
   *  releaseWarm() trickles them into the queue only while no stream page is queued or in flight. */
  private warmPending = false; private warmReleasing = false; private lastWarmFrame = -100;
  /** ADR-896: releaseWarm paused until this frame (set at world entry; see WARM_ENTRY_HOLD_FRAMES). */
  private warmHoldUntilFrame = -Infinity;
  /** ADR-837: lazy pages warmed speculatively at boot (before any world existed) and not yet drawn on screen. */
  private bootWarmedKeys = new Set<string>();
  private loader: (url: string) => Promise<ImageLike>;

  /** Per-sprite wind sway overrides {amp px at frame top, freq Hz, stiffness 0..1 (higher = stiffer)}; SpriteDef.sway is the default source. */
  setSway(table: Record<string, SwayParams>): void { for (const [k, v] of Object.entries(table)) this.swayByKey.set(k, v); this.resolveSway(); }
  swayOf(spriteId: number): Float32Array | undefined { return this.swayById[spriteId]; }
  /** Sprite key for an id (O(1), cached on registry load). */
  spriteKey(spriteId: number): string | undefined { return this.keyById[spriteId]; }
  /** ADR-896: re-resolve a held wear layer's frame entry after a layout change. The atlas
   *  key + frame index survive a re-tier (same art, same page grouping); base/entry move.
   *  Null when the atlas is gone from the new layout (caller drops the held layer). */
  heldFrameEntry(atlasKey: string, frame: number): { atlas: number; entry: number } | null {
    const i = this.atlases.findIndex((x) => x.key === atlasKey);
    if (i < 0) return null;
    const a = this.atlases[i]!;
    return { atlas: i, entry: a.base + Math.min(frame, Math.max(0, a.count - 1)) };
  }
  /** Atlas key for an atlas index (null when out of range). */
  atlasKeyAt(idx: number): string | null { return this.atlases[idx]?.key ?? null; }
  /** ADR-896: current sprite id for a sprite key (undefined when the registry dropped it). */
  spriteIdForKey(key: string): number | undefined { return this.registry?.ids.sprites.tryId(key); }
  /** True when the sprite represents a windsock (for directional + inflation-stage rendering). */
  isWindsock(spriteId: number): boolean { return this.windsockById[spriteId] === true; }
  private resolveSway(): void {
    this.swayById = [];
    this.keyById = [];
    this.windsockById = [];
    if (!this.registry) return;
    // Explicit SpriteDef.sway (manifest) wins; wind-reactive sprites without one get automatic fallback sway; setSway() overrides all.
    for (const sp of this.registry.allSprites()) {
      this.keyById[sp.id] = sp.key;
      if (isWindsockKey(sp.key)) this.windsockById[sp.id] = true;
      const sw = sp.sway ?? defaultSwayForKey(sp.key);
      if (sw) this.swayById[sp.id] = new Float32Array([sw.amp, sw.freq, sw.stiffness]);
    }
    for (const [k, v] of this.swayByKey) { const id = this.registry.ids.sprites.tryId(k); if (id !== undefined) this.swayById[id] = new Float32Array([v.amp, v.freq, v.stiffness]); }
  }

  /** GPU memory budget for the atlas texture arrays (MB); over budget -> images are downscaled (0.5, 0.25). */
  textureBudgetMB: number;
  /** ADR-156: creature sheets (pets, wild critters) are resident hot art at full res when the budget holds them
   * (>= RESIDENT_CREATURE_MIN_MB); smaller budgets keep streaming them so the hot tier never drops below x1. */
  get residentCreatures(): boolean { return this.textureBudgetMB >= RESIDENT_CREATURE_MIN_MB; }
  /** Current budget downscale (1 = full res). */
  downscale = 1;
  /** Downscale applied to cold-tier atlases (<= downscale). */
  coldDownscale = 1;
  /** Scale of the side (emissive/mask) images vs the colour page (1/2 when halved). */
  private sideScale = 1;
  /** Side-array (emissive / masks) shift for this build: SIDE_SHIFT, or SIDE_SHIFT_LOWMEM on <=256 MB budgets. */
  sideShift: number = SIDE_SHIFT;
  /** How fitBudget met the budget (diag): pool reserve actually kept, hot atlases demoted to cold. */
  fitInfo: { reserveMB: number; reserveWantedMB: number; demoted: number; /** ADR-237: sheets kept x1 while the hot tier is halved */ pinned?: string[]; /** ADR-512: keep / pool 1x floor (MB) */ keepMB?: number; floorMB?: number } = { reserveMB: 0, reserveWantedMB: 0, demoted: 0 };
  /** ADR-380: ms per phase of the last rebuild (diag: the ?diag=1 boot sub-phases). Undefined until a rebuild
   *  completes; IsoView.create reads it right after the initial setRegistry.
   *  ADR-548 sub-splits (all additive — the parent fields keep their old meaning):
   *  - fetchDecodeFetch / fetchDecodeDecode: summed per-call durations inside defaultImageLoader
   *    (fetch = assetFetch + blob(), decode = createImageBitmap) plus fitToPage resizes on the decode
   *    side. Loads run concurrently (cap 8), so the sum is work apportioned, not wall time: it is
   *    >= fetchDecode, and the trim/repack residue stays in fetchDecode only. Zero when a custom
   *    imageLoader is used (the split lives in defaultImageLoader).
   *  - uploadAlloc / uploadCopies / uploadMips: texStorage3D time / residual (texSubImage3D copies +
   *    the frame-table upload that stages them) / generateMipmap time per array; they sum to `upload`
   *    (the OOM-retry scaleList/layout between re-uploads stays under `upload` only, as before).
   *  - fitBudgetSearch / fitBudgetResizes: trial packings (pure CPU) vs the final scaleList resizes;
   *    ADR-558: on the decode-at-scale path the search runs on IHDR dims before decoding and the
   *    demoted images arrive already at final size, so `resizes` covers only the legacy exclusions
   *    (trim / scale-1-fallback / mismatched-side atlases) and the decode wall lands in fetchDecode.
   *    they sum to `fitBudget`.
   *  - coldAtlasBytes (not ms): decoded RGBA bytes of cold-tier resident atlases at their fitted scale
   *    — the byte share ADR-552 needs. bodyPages (not ms): ADR-553 — the body-pool pages the rebuild
   *    paged in eagerly (the local type's set that landed state 2; 0 when no local body type is set
   *    yet). Both are also on vramStats.
   *  ADR-557 sub-splits (also additive, diag only):
   *  - fetchDecodeWait: summed slot-WAIT inside withAssetSlot over the load phase (the queue time
   *    ADR-548 could not separate from slot-WORK). wait + fetch + decode is the summed per-load
   *    lifecycle, so it reconciles with fetchDecodeFetch + fetchDecodeDecode plus this field.
   *    The slot pool is shared with the prefetch warmers, so waits/peak can include their jobs.
   *  - fetchDecodeLoads / fetchDecodeCacheHits / fetchDecodeNetwork (counts, not ms): loads that
   *    completed decode in the phase, and where their fetches were served from — Cache Storage vs
   *    network (blob:/data: count as network). A failed optional load counts a source but no load,
   *    so cache + network >= loads in general (equal when every load succeeds).
   *  - fetchDecodePeak: high-water slot occupancy during the load phase — the in-flight peak
   *    ADR-559 sizes its decode cap from.
   *  - resizeChainWait / resizeChainRun: summed chain-wait vs run over every sliced() resize in
   *    the whole rebuild (fitToPage / fitBudget / halveSide / OOM retries alike).
   *  ADR-559 (additive, diag only):
   *  - fetchDecodeDecodePeak: high-water DECODE-pool occupancy (withDecodeSlot, cap
   *    ASSET_DECODE_CONCURRENCY = 16) over the load phase plus ADR-558's post-search decode
   *    phase — the proof the split's cap held and how much decode parallelism the load used. */
  rebuildTimings: { fetchDecode: number; fitBudget: number; halveSide: number; layout: number; upload: number; tables: number; bodies: number; restore: number;
    fetchDecodeFetch: number; fetchDecodeDecode: number; uploadAlloc: number; uploadCopies: number; uploadMips: number;
    fitBudgetSearch: number; fitBudgetResizes: number; coldAtlasBytes: number; bodyPages: number;
    fetchDecodeWait: number; fetchDecodeLoads: number; fetchDecodeCacheHits: number; fetchDecodeNetwork: number; fetchDecodePeak: number;
    resizeChainWait: number; resizeChainRun: number; fetchDecodeDecodePeak: number;
    retainedCount: number; retainedBytes: number; reuseHits: number; reuseDecodePx: number; blobHits: number; fetchSkips: number;
    fitPlanCacheHit: number; fitPackRuns: number; fitPackHits: number; fitResizeCount: number; fitResizePx: number; reuseLegacyHits: number;
    layoutGroups: number; layoutPack: number; restorePages: number; layoutRect: number; rectSkip: number;
    fetchLoadMs: number; fetchDecPhaseMs: number; restoreRefused: number } | undefined = undefined;
  /** ADR-908: last completed dir-rect indexing signature (registry identity + atlas id/base/rects). */
  private rectSig: { registry: AssetRegistry; sig: string; extras: Map<number, NonNullable<AtlasRT["extra"]>> } | undefined = undefined;
  /** Override the hot/cold budget tier per atlas key (default defaultAtlasTier). */
  atlasTier?: (key: string, info: { bodies: boolean; wearShare: number }) => AtlasTier;
  /** Atlas keys used recently (renderer marks them); always treated hot at the next rebuild. */
  readonly recentlyUsed = new Set<string>();
  /** GL errors seen while allocating/uploading the arrays (diagnostics). */
  uploadErrors: string[] = [];
  private oomFlag = false;
  /** Layer count vs MAX_ARRAY_TEXTURE_LAYERS / size vs MAX_TEXTURE_SIZE, or null when within limits. */
  limitProblem(): string | null {
    const gl = this.gl; const maxL = Number(gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)) || 256, maxS = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 2048;
    if (this.layers > maxL) return `atlas uses ${this.layers} array layers > MAX_ARRAY_TEXTURE_LAYERS ${maxL}`;
    if (this.layerSize > maxS) return `atlas layer ${this.layerSize}px > MAX_TEXTURE_SIZE ${maxS}`;
    return null;
  }
  /** Diagnostics: array layer count, size, downscale, completeness-relevant state, upload errors. */
  get diagInfo(): { layers: number; layerSize: number; downscale: number; levels: number; pool: boolean; errors: string[] } {
    return { layers: this.layers, layerSize: this.layerSize, downscale: this.downscale, levels: this.texLevels || Math.floor(Math.log2(this.layerSize)) + 1, pool: this.pools.length > 0, errors: [...this.uploadErrors] };
  }
  private gpuBytes = 0;
  /** Reports GL out-of-memory on upload (the client overlay listens through IsoRenderer.onError). */
  onError: ((e: { kind: "oom" | "limits"; message: string }) => void) | null = null;
  /** Runtime allocation fault (GL error after an array / page allocation): IsoRenderer escalates its fallback ladder. */
  onFault: ((source: "atlas" | "page", detail: string) => void) | null = null;
  /** Streamed wearable pages enabled (fallback step 1 turns them off: body-only, pool slots emptied). */
  private wearablesOn = true;
  /** Mip levels actually allocated for the colour array (page-ins never upload past them). */
  private texLevels = 0;
  /** Page-ins refused by the driver / the VRAM budget (diagnostics). */
  pageFaults = 0; pageBudgetRefusals = 0;
  /** ADR-896: budget-refused far pages are negative-cached until an eviction frees budget
   *  or REFUSAL_BACKOFF_FRAMES pass — before this, a refused page was fully decoded, refused
   *  after the decode, then re-requested by the next draw / warm trickle and decoded again,
   *  competing with real page-ins in exactly the entry window. The pre-decode canPageIn
   *  check (request/pump) means a page the budget will refuse is never decoded at all. */
  private refusalBackoff = new Map<string, number>();
  refusalBackoffHits = 0;
  /** ADR-896 diag: which swap path each rebuild took. `legacy` with old arrays live is the
   *  unsliced upload lump ADR-894 meant to kill (staging refused by the 2x headroom gate or
   *  a driver error); `legacyFirstBuild` is the boot build (nothing to keep drawing). */
  readonly swapStats = { staged: 0, legacy: 0, legacyFirstBuild: 0 };
  /** ADR-899 diag: writeFrames calls where a side-array flag bit (tintmask counted separately)
   *  was dropped because the atlas layer sits outside the allocated side window — the bit over
   *  a never-uploaded mask layer is the greyscale-white ghost. Zero in a healthy plan. */
  tintBitDropped = 0; sideBitDropped = 0;
  /** ADR-899: bumped whenever a ground atlas's frame rows are written or cleared (page-in,
   *  eviction, refusal, rebuild). TileTerrain chunks record it; a mismatch rebuilds the chunk
   *  against current residency (legacy/omitted rows upgrade, evicted rows fall back) instead
   *  of drawing rows that reference a zeroed frame-table entry. */
  groundEpoch = 0;
  /** ADR-896: true when this page-in would be budget-refused (prio beyond near + canPageIn
   *  false), arming/consulting the negative cache. Counts each fresh refusal once. */
  private budgetRefused(a: AtlasRT, p: Pool, prio: number): boolean {
    if (prio <= PRIO_NEAR) return false;
    this.refusalBackoff ??= new Map(); // stub managers (Object.create) skip field initializers
    const until = this.refusalBackoff.get(a.key);
    if (until !== undefined && this.frame < until) { this.refusalBackoffHits++; return true; }
    if (this.vram.canPageIn?.(p.slotBytes) === false) {
      this.pageBudgetRefusals++;
      this.refusalBackoff.set(a.key, this.frame + REFUSAL_BACKOFF_FRAMES);
      return true;
    }
    if (until !== undefined) this.refusalBackoff.delete(a.key);
    return false;
  }
  private refusalBackedOff(a: AtlasRT): boolean {
    const until = this.refusalBackoff?.get(a.key);
    return until !== undefined && this.frame < until;
  }
  get wearablesEnabled(): boolean { return this.wearablesOn; }
  /** Fallback step 1: drop every streamed page and stop paging (layers draw the body-only fallback). */
  setWearables(on: boolean): void {
    if (on === this.wearablesOn) return; this.wearablesOn = on; if (on || !this.pools.some((p) => p.cls === "wear" || p.cls === "stream")) return;
    // stream sheets ride the same ladder step: far ones drop to their placeholder
    const ev = (p: Pool | undefined) => p?.cls === "wear" || p?.cls === "stream";
    this.gen++; this.queue = this.queue.filter((a) => !ev(this.poolOfA(a)));
    for (const a of this.atlases) { const p = this.poolOfA(a); if (!p || !ev(p) || a.lazy!.state === 0) continue;
      if (a.lazy!.state === 2 && p.lru.prioOf(a.key) <= PRIO_NEAR) continue; // local player / nearby characters stay dressed
      if (a.lazy!.state === 2) { p.lru.remove(a.key); this.vram.evict(p.slotBytes); } a.lazy!.state = 0; a.layer = -1; this.writeFrames(a, this.table, this.tintRowMap, true); }
    this.vram.pending = this.queue.length;
  }
  /** Fallback step 3: every resident atlas on the cold tier and half the texture budget, then rebuild (frees GPU memory). */
  async forceLowTier(): Promise<void> {
    const prev = this.atlasTier; this.atlasTier = () => "cold"; this.recentlyUsed.clear(); if (!this.tierBudgetMB) { this.tierBudgetMB = this.textureBudgetMB; this.prevTier = prev; }
    this.textureBudgetMB = Math.max(32, Math.floor(this.textureBudgetMB / 2));
    if (!this.registry) return;
    await this.rebuild(this.registry, new Map(this.atlases.map((a) => [a.key, a.source] as [string, AtlasSource])));
  }

  private readonly retiered = new Set<string>();
  /** Task 17: effective scale each atlas was left at by its last re-tier (see needsRetier).
   * Entries are only written by retier() after a successful rebuild; a key in
   * `retiered` with no entry here was added by another path (or a test) and keeps
   * the old one-shot behaviour. */
  private readonly retierScale = new Map<string, number>();
  private tierBudgetMB = 0; private prevTier: AtlasManager["atlasTier"] | undefined; private retierAt = -Infinity;
  /** Undo forceLowTier (fallback ladder stepping back up once memory freed): default tiers + the original budget. */
  async restoreTier(): Promise<void> {
    if (!this.tierBudgetMB) return; if (this.prevTier) this.atlasTier = this.prevTier; else delete this.atlasTier; this.prevTier = undefined; this.textureBudgetMB = this.tierBudgetMB; this.tierBudgetMB = 0;
    if (this.registry) await this.rebuild(this.registry, new Map(this.atlases.map((a) => [a.key, a.source] as [string, AtlasSource])));
  }
  /** Effective stored scale of one resident atlas under the current fit (1 = pinned full res). */
  private scaleOf(a: { key: string; cold?: boolean }): number { return a.cold ? this.coldDownscale : this.pinnedKeys.has(a.key) ? 1 : this.downscale; }
  /** Task 17: an atlas may ask for a re-tier when it never had one, OR when its stored
   * scale has FALLEN since its last re-tier (crisp once, demoted later — the stuck-blurry
   * case: a zombie atlas demoted after its one re-tier never recovered). An atlas that
   * still sits at its re-tier scale never re-asks, so a budget that cannot hold it at
   * full res still cannot loop rebuilds (and a re-tier can only raise scales, never
   * lower them, so a re-trigger always needs a fresh demotion first). */
  private retierOpen(a: { key: string; cold?: boolean }): boolean {
    if (!this.retiered.has(a.key)) return true;
    const at = this.retierScale.get(a.key); return at !== undefined && this.scaleOf(a) < at;
  }
  /** True when an atlas drawn near the camera is stored downscaled (cold tier): a re-tier would make it crisp again. */
  /** ADR-829: drawn season ground pin signature recorded at the end of rebuild() so a season change (e.g. reloading a winter save) triggers one crisp re-tier. */
  private builtGroundPin = "";
  private get groundRetierDue(): boolean {
    if (!this.registry) return false;
    const sig = `${this.groundPinSeason}|${this.groundPinSeason2 ?? ""}`;
    if (this.builtGroundPin === sig) return false;
    return this.atlases.some((a) => {
      if (a.lazy || !RESIDENT_GROUND_RE.test(a.key) || !this.groundPinOk(a.key)) return false;
      const wantPage = this.pickScale(this.registry!.atlases.get(a.key), a.source);
      return a.scale < wantPage || this.scaleOf(a) < 1;
    });
  }
  get needsRetier(): boolean { return this.retierTrigger() !== "none"; }
  /** ADR-899: which clause wants a re-tier (settle diag trigger; needsRetier is trigger !== none). */
  private retierTrigger(): string {
    const own = this.tailPools().find((p) => p.own && !p.own.palette)?.own; if (own && own.levels < this.ownLevelsFor(this.tailPools())) return "own-levels"; // zoomed out past the sampled mip range (more levels needed; fewer is never worth a rebuild)
    const wp = this.wearPool(); if (wp && wp.k <= 1 && wp.k < this.wearScale() && this.poolScales(this.atlases.filter((a) => a.lazy && this.poolOfA(a)?.cls === "wear")).includes(this.wearScale())) return "wear-scale"; // zoomed in: wear needs a crisper scale (a smaller one never triggers a rebuild)
    if (!this.wear2xFutile && wp && wp.k === 1 && this.charFootprint > 1 && this.poolScales(this.atlases.filter((a) => a.lazy && this.poolOfA(a)?.cls === "wear")).includes(2)) return "wear-2x"; // magnified doll on a 1x wear pool: lift to the @2x pages
    if (this.groundRetierDue) return "ground"; // ADR-829: winter/fall/spring ground pages booted unpinned at 1x/0.5x lift to crisp @2x/1x on reload
    if (this.coldDownscale >= 1 && this.downscale >= 1) return "none";
    // ADR-901: count drawn cold candidates for the futile-batch gate (see liftKind).
    let coldCandidates = 0;
    for (const a of this.atlases) if (!a.lazy && a.cold && this.recentlyUsed.has(a.key) && this.retierOpen(a) && this.scaleOf(a) < 1) coldCandidates++;
    this.coldBatchDue = coldCandidates >= 8;
    for (const a of this.atlases) {
      if (a.lazy || !this.recentlyUsed.has(a.key) || !this.retierOpen(a) || this.scaleOf(a) >= 1) continue;
      const kind = this.liftKind(a); if (kind) return `atlas-${kind}`;
    }
    return "none";
  }
  /** ADR-660: fit signature of the last re-tier whose rebuild lifted NONE of the atlases it was run for. */
  private futileFit: string | undefined;
  private fitSig(): string { return `${this.textureBudgetMB}|${this.downscale}|${this.coldDownscale}`; }
  /** ADR-660: can a re-tier raise this drawn atlas's scale? A cold atlas becomes hot (recentlyUsed is hot at the next
   *  rebuild), so it rises whenever the hot scale beats the cold one. A hot atlas already sits at the hot scale (or is
   *  pinned x1): only a different plan can lift it — and once a re-tier under this exact fit (budget, hot and cold
   *  scale) lifted nothing, re-running the same plan for the next hot sheet is a full rebuild that changes no texel.
   *  That was the measured loop: at a 160 MB budget every critter species walking into view re-ran the losing plan
   *  (layoutVersion 3 -> 10 in 100 s standing still, each rebuild holding the frame). A new budget or a plan that
   *  moved either scale reopens the door. */
  private liftable(a: { key: string; cold?: boolean }): boolean { return this.liftKind(a) !== undefined; }
  /**
   * ADR-899 narrowing: WHICH drawn sheets can a re-plan actually lift? Entry ran three full
   * rebuilds (boot + two settles) because any drawn hot sheet below x1 re-asked. The candidates:
   *  - cold drawn: classification flips it hot at the next plan (lift whenever hot beats cold,
   *    else subject to the futile gate, as before);
   *  - unpinned fidelity: the fidelity pin tier is drawn-set-driven, so a newly drawn fidelity
   *    sheet can enter the pin set and lift to x1 (futile-gated);
   *  - hot, when the last plan ran with an EMPTY drawn set (boot, unseeded): that plan demoted
   *    idle sheets and pinned non-creature fidelity sight-unseen; the first settle's drawn set
   *    is new information and can raise the hot scale (the ADR-660 entry settle).
   * A hot non-fidelity sheet after a non-empty-drawn plan is excluded, and no liftable sheet is
   * lost: it already sat hot at the plan's hot scale h (pinned would read scale 1, cold would
   * take the cold branch); the drawn set only grows, so the hot set, the fidelity pin set and
   * the non-demotable set all grow or hold — bytes at any h' > h cannot drop below what the
   * last plan already rejected at h'. (Reserve/keep shifts between plans could in principle
   * move h either way; the ADR-660 futile gate already rests on the same fit-signature
   * assumption, and a changed fit signature reopens every clause above.)
   */
  private liftKind(a: { key: string; cold?: boolean }): "cold" | "fidelity" | "hot" | undefined {
    const futileOpen = this.futileFit !== this.fitSig();
    // ADR-901: cold clause strictly requires a classification lift (cold < hot); the old
    // `|| futileOpen` fired guaranteed-futile rebuilds when cold == hot. After a futile
    // rebuild, cold sheets batch: one newly drawn cold sheet no longer re-arms a full
    // rebuild (the futile settle loop) — retierTrigger counts the batch.
    if (a.cold) {
      // Demotion recovery stays immediate: a sheet re-tiered at a higher scale and since
      // demoted (task17 zombies pinned 1x -> cold 0.5, cold == hot) re-opens at once;
      // the batch gate is only for newly drawn cold sheets after a futile rebuild.
      const demoted = (this.retierScale.get(a.key) ?? 0) > this.scaleOf(a as AtlasRT);
      return demoted || (this.coldDownscale < this.downscale && (futileOpen || this.coldBatchDue)) ? "cold" : undefined;
    }
    if (!futileOpen) return undefined;
    if (FIDELITY_ATLAS_RE.test(a.key) && !this.pinnedKeys.has(a.key)) return "fidelity";
    if (this.plannedUsedEmpty) return "hot";
    return undefined;
  }
  /** ADR-899: did the last planFit run with an empty drawn set? True before any plan (boot
   *  stubs / first settle), recorded at each planFit. A seeded boot plan records false, so the
   *  entry settle does not re-run a plan the seed already informed. */
  private plannedUsedEmpty = true;
  /** ADR-901: >=8 drawn cold candidates since a futile rebuild (set by retierTrigger). */
  private coldBatchDue = false;
  /** ADR-574: the re-tier need is driven by a CREATURE sheet (animals / pets / critters) that is actually
   *  drawn (recentlyUsed), resident, still below full res and still allowed to ask (retierOpen). Such a sheet
   *  is on screen in front of the player, so its rebuild skips the ADR-190 hysteresis below. */
  private get creatureRetierDue(): boolean {
    return this.atlases.some((a) => !a.lazy && CREATURE_PIN_RE.test(a.key) && this.recentlyUsed.has(a.key) && this.retierOpen(a) && this.scaleOf(a) < 1 && this.liftable(a));
  }
  /** ADR-605: a drawn character / zombie sheet below full res is due the same first-check re-tier as a creature
   *  sheet — the player is on screen every frame, so it must not wait out the hysteresis either. Cold sheets are
   *  excluded: the guarantee (and this fast path) covers the resident set only, as in planFit's charPin. */
  private get charRetierDue(): boolean {
    return this.atlases.some((a) => !a.lazy && !a.cold && CHAR_PIN_RE.test(a.key) && this.recentlyUsed.has(a.key) && this.retierOpen(a) && this.scaleOf(a) < 1 && this.liftable(a));
  }
  /** ADR-797: stamp the re-tier spacing clock at world entry (the renderer calls this when the entry
   *  overlay lifts). The boot rebuild leaves retierAt at -Infinity, so without the stamp the first
   *  in-play re-tier could fire on its fast gap (~RETIER_FAST_GAP_FRAMES) a few seconds into play and
   *  land a full atlas rebuild mid-walk; with it, the fast gap runs from entry, like every later gap.
   *  ADR-860: the stamp also opens the entry grace (RETIER_ENTRY_GRACE_FRAMES): the fast path itself
   *  stays off for one full min-gap window after entry, because settleForEntry only covers the
   *  sheets the entry drain drew — a sheet streaming in just after the overlay lifts otherwise
   *  re-armed the fast path and rebuilt ~5 s into play anyway. */
  /** ADR-905: decoded-bitmap retention, entry window only (boot -> settle). Exact-match reuse
   *  only; budget 40 MiB at <=256 MB texture budgets, 128 MiB above (ADR-906), decode-density selection. */
  private retained = new Map<string, { colourUrl: string; emisUrl: string | null; maskUrls: Partial<Record<MaskName, string>>; w: number; h: number; fullW: number; fullH: number; sideShift: number; img: ImageLike; emis: ImageLike | null; masks: Partial<Record<MaskName, ImageLike>>; bytes: number; decodePx: number;
    /** ADR-907: legacy retention (trim / @2x page / side-mismatch atlases were excluded, so
     *  settle re-decoded + re-resized them — the fit resizes bucket). planW/H are the dims
     *  planFit saw at boot (trimmed page for trim atlases, page dims otherwise); reuse is
     *  exact-match on fitted dims like ADR-905, so the uploaded bitmaps are the same objects. */
    planW: number; planH: number; pickScale: number; legacy: boolean; trim?: TrimFrame[]; grid: string }>();
  private releaseRetained(): void { if (!this.retained) { clearRetainedBlobs(); return; } for (const r of this.retained.values()) { freeImage(r.img); freeImage(r.emis); for (const m of Object.keys(r.masks) as MaskName[]) if (m !== "sheen") freeImage(r.masks[m]); } this.retained.clear(); clearRetainedBlobs(); }
  stampRetierClock(frame: number): void { this.releaseRetained(); if (frame > this.retierAt) this.retierAt = frame; const g = frame + RETIER_ENTRY_GRACE_FRAMES; if (g > this.retierGraceUntil) this.retierGraceUntil = g; this.warmHoldUntilFrame = Math.max(this.warmHoldUntilFrame, frame + WARM_ENTRY_HOLD_FRAMES); markLivePlaySlicing(); }
  /** ADR-860: fast-path re-tiers are suppressed until this frame (set by stampRetierClock). */
  private retierGraceUntil = -Infinity;
  /** Rebuild so recently drawn atlases move to the hot (full-res) tier; at most once per `minGap` frames. */
  async retier(frame: number, minGap = RETIER_MIN_GAP_FRAMES, force = false): Promise<boolean> {
    // ADR-190 hysteresis: the need must hold on RETIER_CONFIRM consecutive checks (a passing zoom / a sprite drawn
    // for a moment never rebuilds), never while a rebuild is still in flight, and at most once per minGap frames.
    // ADR-574: a drawn creature sheet below full res re-tiers on the FIRST check — no RETIER_CONFIRM, no
    // min-gap — because the animal is visibly soft while it waits (and pre-ADR-573 the one delayed rebuild it
    // got landed the same losing plan and closed retierOpen at x0.5). All other atlases keep the hysteresis
    // exactly. retierOpen / retierScale semantics are unchanged: a rebuild that still cannot lift the sheet
    // records its scale and closes the door, so the fast path cannot thrash rebuilds.
    if (!this.registry || this.retierBusy) return false;
    if (!this.needsRetier) { this.retierWant = 0; return false; }
    // ADR-660: the fast path skips RETIER_CONFIRM but not a short spacing (RETIER_FAST_GAP_FRAMES); `force` (the
    // pre-entry settle, settleForEntry) skips both — the loading screen is up, nothing is on screen to hold.
    // ADR-860: inside the post-entry grace (see RETIER_ENTRY_GRACE_FRAMES) the fast path is off:
    // a sheet that streams in just after entry takes the normal hysteresis path instead of
    // landing a full rebuild a few seconds into play.
    const fast = (this.creatureRetierDue || this.charRetierDue || this.groundRetierDue) && frame >= this.retierGraceUntil; // ADR-605/829: char & active-season ground sheets take the fast path
    if (!force && (fast ? frame - this.retierAt < Math.min(minGap, RETIER_FAST_GAP_FRAMES) : (++this.retierWant < RETIER_CONFIRM || frame - this.retierAt < minGap))) return false;
    this.retierWant = 0; this.retierAt = frame; this.retierBusy = true;
    let done!: () => void; this.retierInflight = new Promise<void>((r) => { done = r; });
    // ADR-660: what this re-tier is FOR (drawn, below x1, liftable) and their scales before it — read after the
    // rebuild to tell a productive re-tier from a futile one (see liftable)
    const wanted = this.atlases.filter((a) => !a.lazy && this.recentlyUsed.has(a.key) && this.retierOpen(a) && this.scaleOf(a) < 1 && this.liftable(a)).map((a) => [a.key, this.scaleOf(a)] as const); // ADR-899: only sheets this rebuild could lift judge it futile
    try { for (const k of this.recentlyUsed) this.retiered.add(k);
    { const wp = this.wearPool(); this.wear2xAsked = !!wp && wp.k === 1 && this.charFootprint > 1; }
    await this.rebuild(this.registry, new Map(this.atlases.map((a) => [a.key, a.source] as [string, AtlasSource])));
    // record POST-rebuild scales (rebuild replaced this.atlases and refit the tiers):
    // a later demotion below the scale the re-tier left the atlas at re-opens the
    // re-tier; an atlas the rebuild could not lift keeps its scale and never re-asks
    for (const k of this.recentlyUsed) { const a = this.atlases.find((x) => x.key === k); if (a) this.retierScale.set(k, this.scaleOf(a)); }
    const lifted = wanted.some(([k, was]) => { const a = this.atlases.find((x) => x.key === k); return !!a && this.scaleOf(a) > was; });
    this.retierStats.runs++;
    if (this.wear2xAsked) { const w2 = this.wearPool(); this.wear2xFutile = !!w2 && w2.k < 2; this.wear2xAsked = false; }
    // ADR-899: record futility against the fit the rebuild LANDED on, not only when the signature
    // is unchanged — a plan that moved h/c yet lifted none of its wanted sheets will land the same
    // plan again for the next sheet; the old same-signature condition left that loop open.
    if (wanted.length && !lifted) { this.futileFit = this.fitSig(); this.retierStats.futile++; } else this.futileFit = undefined;
    } finally { this.retierBusy = false; this.retierInflight = undefined; done(); }
    return true;
  }
  private retierWant = 0; private retierBusy = false; private retierInflight: Promise<void> | undefined;
  /** ADR-660: a re-tier rebuild is in flight (planning, fetch/decode at the new scales, or the swap). */
  get retierRunning(): boolean { return this.retierBusy; }
  /** ADR-660: re-tier rebuilds run / of which lifted nothing (diag + tests). */
  readonly retierStats = { runs: 0, futile: 0, entry: 0 };
  /** ADR-899 diag: per-settle cost + trigger (entry was 99.7 s = boot + two settles with no
   *  attribution). Additive counters only; sampled at dump-read time. */
  readonly settleStats = { calls: 0, rebuilds: 0, msLast: 0, msTotal: 0, triggerLast: "none", triggers: {} as Record<string, number> };
  /**
   * ADR-660: settle the resident tiering for the view the player is about to enter, while the loading screen is
   * still up. The boot rebuild plans before any world exists (recentlyUsed empty: every resident atlas hot, the
   * phone's hot tier at x0.25); the first in-game re-tier then re-planned the drawn set (x0.5) — a full rebuild, a
   * held frame and a whole-screen resolution change right after entry, measured on every phone entry. The sprites
   * the first frames drew under the overlay are already marked used; `spriteIds` (the view's sprites) are marked
   * too, so a sheet the first frames culled still counts. Runs the re-tier now (no hysteresis) when one is due.
   * Resolves true when a rebuild ran (the caller re-drains: residency changed). `frame` is the caller's re-tier
   * clock (IsoRenderer's totalFrames — the same clock its periodic retier() calls pass).
   */
  async settleForEntry(spriteIds: Iterable<number> = [], frame = this.frame): Promise<boolean> {
    const settleT0 = now(); let settleTrigger = "none"; let settleRebuilt = false;
    for (const id of spriteIds) this.markUsed(id);
    // ADR-837: settleForEntry runs behind the loading screen (or character creator) — disable
    // the 6 ms per-frame resize slicer so rebuild resizes finish in ~0.2-1 s instead of 15-30 s
    // of rAF sleeps, and restore the previous slicing mode on exit.
    const prevSlicing = slicingEnabled;
    // Keep the rebuild from running its resizes as one unsliced burst. Behind the loading
    // screen the slicer yields with a macrotask (animation keeps moving, load stays short);
    // once live play has started it uses the normal per-frame slice.
    if (livePlaySlicing) setResizeSlicing(true);
    else { setResizeSlicing(false); macrotaskSliceDepth++; }
    let macrotaskArmed = !livePlaySlicing;
    try {
      // a re-tier already running (the in-game check, or a settle started earlier — the build screen kicks one off
      // while the player is in the character creator): wait for it rather than enter mid-rebuild
      if (this.retierBusy && this.retierInflight) { settleTrigger = "busy-wait"; await this.retierInflight; settleRebuilt = true; return true; }
      settleTrigger = this.registry && !this.retierBusy ? this.retierTrigger() : "none";
      if (!this.registry || this.retierBusy || settleTrigger === "none") return false;
      const r = await this.retier(frame, 0, true);
      settleRebuilt = r;
      if (r) this.retierStats.entry++;
      return r;
    } finally {
      const ss = this.settleStats; ss.calls++; if (settleRebuilt) ss.rebuilds++;
      ss.msLast = Math.round(now() - settleT0); ss.msTotal += ss.msLast;
      ss.triggerLast = settleTrigger; ss.triggers[settleTrigger] = (ss.triggers[settleTrigger] ?? 0) + 1;
      // A capped entry re-tier keeps running after the overlay lifts. Restoring the pre-settle
      // "slicing off" would let the rest of that rebuild resize unsliced during live play.
      if (macrotaskArmed) { macrotaskSliceDepth = Math.max(0, macrotaskSliceDepth - 1); macrotaskArmed = false; }
      setResizeSlicing(livePlaySlicing ? true : prevSlicing);
    }
  }

  constructor(private gl: AtlasGl, private assets: AssetManager, opts: { layerSize?: number; imageLoader?: (url: string) => Promise<ImageLike>; textureBudgetMB?: number; palettePixels?: (im: ImageLike, w: number, h: number) => Promise<Uint8Array | null>; paletteEncoder?: PaletteEncoder; phoneMemory?: boolean } = {}) {
    this.phoneMemory = !!opts.phoneMemory;
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.layerSize = Math.min(opts.layerSize ?? 2048, max || 2048);
    this.textureBudgetMB = opts.textureBudgetMB ?? 768;
    if (opts.palettePixels) { this.palettePixels = opts.palettePixels; this.paletteExtractorInjected = true; }
    if (opts.paletteEncoder) { this.paletteEncoder = opts.paletteEncoder; this.paletteEncoderInjected = true; }
    // ADR-154: the per-page-in glGetError is a full CPU<->GPU-process round trip (pipeline drain) on every stream upload -
    // a hitch source on desktop/console ANGLE. Keep it only on small (mobile) budgets where lazily-committed OOM must free
    // the exact slot; big budgets rely on the renderer watchdog's once-a-second getError.
    this.syncChecks = this.textureBudgetMB < SYNC_CHECK_MAX_MB;
    this.vram = new VramAccountant(this.textureBudgetMB * 1048576);
    this.loader = opts.imageLoader ?? defaultImageLoader;
    this.maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number;
    assets.registerLoader<ImageLike>(AtlasManager.IMAGE_KIND, opts.imageLoader ?? defaultImageLoader);
    const cv = (gl as { canvas?: unknown }).canvas as HTMLCanvasElement | undefined;
    if (cv && typeof cv.addEventListener === "function") { cv.addEventListener("webglcontextlost", this.onCtxLost, false); cv.addEventListener("webglcontextrestored", this.onCtxRestored, false); this.ctxCanvas = cv; }
  }

  // ---- context loss: page-ins stop, residency is forgotten (the GL objects are gone), never reported as OOM ----------
  private ctxCanvas: HTMLCanvasElement | undefined;
  private ctxLost = false;
  /** Context losses seen and lazy pages dropped by them (diag / tests). */
  readonly ctxStats = { losses: 0, restores: 0, pagesDropped: 0, uploadsSkipped: 0 };
  /** True between webglcontextlost and webglcontextrestored (or while the GL reports a lost context). */
  get contextLost(): boolean { return this.ctxLost || (typeof this.gl?.isContextLost === "function" && this.gl.isContextLost()); }
  /** After a restore every lazy page must be uploaded again into recreated arrays: setRegistry()/rebuildAfterRestore(). */
  needsReupload = false;
  private onCtxLost = (): void => {
    this.ctxLost = true; this.ctxStats.losses++; this.gen++; // in-flight page-ins finish as no-ops (gen check)
    for (const a of this.queue) if (a.lazy) a.lazy.state = 0;
    this.queue = []; this.vram.pending = this.inflight;
  };
  private onCtxRestored = (): void => { this.ctxLost = false; this.ctxStats.restores++; this.resetLazyResidency(); this.needsReupload = true; };
  /** Forget every stream / wear / vehicle / building page (state 0, fallback frames) and empty the pool LRUs. */
  resetLazyResidency(): void {
    for (const a of this.atlases) {
      if (!a.lazy) continue; const p = this.poolOfA(a);
      if (a.lazy.state === 2 || (p && p.lru.has(a.key))) { this.ctxStats.pagesDropped++; if (p) { p.lru.remove(a.key); this.vram.evict(p.slotBytes); } }
      a.lazy.state = 0; a.lazy.prio = Infinity; a.layer = -1; this.writeFrames(a, this.table, this.tintRowMap, true);
    }
    for (const p of this.pools) for (const k of p.lru.keys()) { p.lru.remove(k); this.vram.evict(p.slotBytes); }
    this.queue = []; this.vram.pending = this.inflight;
  }
  /** In-place recovery for embedders that keep the AtlasManager across a restore: recreate every array and table. */
  async rebuildAfterRestore(): Promise<void> {
    if (!this.registry || this.contextLost) return;
    this.resetLazyResidency(); await this.rebuild(this.registry, new Map(this.atlases.map((a) => [a.key, a.source] as [string, AtlasSource]))); this.needsReupload = false;
  }
  /** Upload finished on a lost context: the slot holds nothing. Free it quietly (no fault, no ladder step). */
  private droppedByLoss(a: AtlasRT, p: Pool): boolean {
    if (!this.contextLost) return false;
    p.lru.remove(a.key); a.lazy!.state = 0; a.layer = -1; this.ctxStats.uploadsSkipped++; return true;
  }

  get stats(): AtlasStats { return { layers: this.layers, layerSize: this.layerSize, downscale: this.downscale, gpuMB: Math.round(this.gpuBytes / 1048576), atlases: this.atlases.length, frames: this.totalFrames, sprites: this.sprites.filter(Boolean).length, version: this.version, queue: this.queue.length, inflight: this.inflight }; }
  /** ADR-795: just the page-in backlog (the full stats getter counts sprites — too heavy per frame). */
  get pageInBacklog(): { queue: number; inflight: number } { return { queue: this.queue.length, inflight: this.inflight }; }

  /** Install a registry and where its atlas images live. Resolves once GPU data is ready. */
  async setRegistry(registry: AssetRegistry, sources: Map<string, AtlasSource> | Record<string, AtlasSource>): Promise<void> {
    this.baseSources = new Map(sources instanceof Map ? sources : Object.entries(sources));
    for (const k of registry.atlases.keys()) if (!this.baseSources.has(k)) throw new Error(`no image source for atlas "${k}"`);
    // ADR-662: the boot plan starts from the last session's entry set (seedTierPlan) instead of "nothing drawn"
    const seed = this.tierSeed; this.tierSeed = undefined;
    if (seed) for (const k of seed) if (registry.atlases.has(k)) this.recentlyUsed.add(k);
    await this.rebuild(registry, this.baseSources);
    if (seed) {
      // the seeded atlases were planned exactly as the in-game re-tier would plan them for this set: record them as
      // re-tiered at the scale they got, so drawing them does not re-run the same plan (a futile full rebuild); a
      // later demotion below that scale, or a drawn atlas outside the seed, still re-tiers as before
      let n = 0;
      for (const a of this.atlases) if (!a.lazy && seed.has(a.key)) { this.retiered.add(a.key); this.retierScale.set(a.key, this.scaleOf(a)); n++; }
      this.tierSeedStats = { requested: seed.size, applied: n };
    }
  }
  /** ADR-662: the boot rebuild (setRegistry) plans with nothing drawn yet, so every resident atlas is hot — on the phone
   *  271 atlases at x0.25 — and the first in-game re-tier re-plans the ~120 actually drawn at x0.5: a second FULL rebuild
   *  (35-45 s at A16 class) before or after entry. Seeding the boot plan with the set the last session's entry drew
   *  makes the boot plan the in-game plan, so a returning player's entry usually needs no re-tier at all. Applies to
   *  the next setRegistry only; ignored once a registry is set. Keys unknown to the registry are skipped. */
  seedTierPlan(keys: Iterable<string>): void { if (!this.registry) this.tierSeed = new Set(keys); }
  /** ADR-662: the drawn (non-lazy) atlas keys — the set to seed the next session's boot plan with. */
  tierSnapshot(): string[] { return this.atlases.filter((a) => !a.lazy && this.recentlyUsed.has(a.key)).map((a) => a.key); }
  private tierSeed: Set<string> | undefined;
  tierSeedStats: { requested: number; applied: number } | undefined;

  /** Register a theme: per-atlas overrides with identical layout (e.g. a player skin set or a whole visual theme). */
  registerTheme(name: string, overrides: Record<string, AtlasSource>): void { this.themes.set(name, overrides); }

  /** Activate a theme (or null for base). Sprite/frame ids are unchanged, so ECS data needs no rebuild. */
  async setTheme(name: string | null): Promise<void> {
    if (!this.registry) throw new Error("setTheme before setRegistry");
    const merged = new Map(this.baseSources);
    if (name !== null) { const t = this.themes.get(name); if (!t) throw new Error(`unknown theme ${name}`); for (const [k, v] of Object.entries(t)) merged.set(k, v); }
    await this.rebuild(this.registry, merged);
  }

  /**
   * Quality-tier page selection: atlases with scale pages use AssetRegistry.pickPage(atlas, scale). Rebuilds (async)
   * when the choice changes. Pages that do not fit a layer fall back to the next smaller page.
   */
  async setPageScale(scale: number): Promise<boolean> {
    const s = scale >= 1.5 ? 2 : 1; if (s === this.pageScale) return false;
    this.pageScale = s;
    if (!this.registry) return false;
    const changes = this.atlases.some((a) => !a.lazy && this.pickScale(this.registry!.atlases.get(a.key)!, a.source) !== a.scale / (a.cold ? this.coldDownscale : this.downscale));
    if (!changes) return false;
    await this.rebuild(this.registry, new Map(this.atlases.map((a) => [a.key, a.source] as [string, AtlasSource])));
    return true;
  }
  get currentPageScale(): number { return this.pageScale; }
  private pickScale(atlas: Atlas | undefined, src: AtlasSource): number {
    if (!src.pages?.length || !atlas) return 1;
    // Ground: only the drawn season may use its @2x page (the other seasons stay 1x). All seasons
    // at @2x would be ~+120 MB; the drawn season alone is the ground the camera actually sits on,
    // and at 1x a 68x52 cell magnified on a phone screen is exactly the screenshot's soft ground.
    if (RESIDENT_GROUND_RE.test(atlas.key) && !this.groundPinOk(atlas.key)) return 1;
    const want = atlas.pages?.length ? AssetRegistry.pickPage(atlas, this.pageScale).scale : this.pageScale;
    const ok = (k: number) => k === 1 || ((src.pages!.some((p) => p.scale === k)) && atlas.columns * atlas.frameW * k <= this.layerSize && atlas.rows * atlas.frameH * k <= this.layerSize);
    for (const k of [...new Set([want, ...src.pages.map((p) => p.scale).filter((k) => k < want).sort((a, b) => b - a), 1])]) if (ok(k)) return k;
    return 1;
  }

  /** Global status tints (row 0 of the tint table). Per-sprite SpriteDef.tints override by name. */
  setStatusTints(t: Record<StatusTintName, StatusTint>): void { this.statusTints = t; if (this.registry) this.uploadTints(); }

  /** Replace the image of one atlas (same layout). */
  async swapAtlas(atlasKey: string, source: AtlasSource): Promise<void> {
    if (!this.registry) throw new Error("swapAtlas before setRegistry");
    const merged = new Map(this.atlases.map((a) => [a.key, a.source] as [string, AtlasSource])); merged.set(atlasKey, source);
    await this.rebuild(this.registry, merged);
  }

  /** ADR-894: rebuilds are serialized latest-wins. The seq is taken at CALL time, so a newer
   *  call supersedes an older one still planning/staging (it bails at its next checkpoint and
   *  unwinds), but the newer build does not touch shared state until the older has fully
   *  unwound — no concurrent planning over pools/settling/swapStaging, and no older abort
   *  clearing a newer build's flags. A superseded build resolves benignly (the newer build is
   *  the one the caller chain ultimately waits on); a genuine abort (abortSignal/dispose)
   *  still throws AtlasAbortError. */
  private rebuildChain: Promise<void> = Promise.resolve();
  /** Live-layout fields planning/capture temporarily overwrite (pack/planPool/layout). */
  private liveLayoutSnap(): { pools: Pool[]; layers: number; packedLayers: number; planLayers: number; totalFrames: number; sideWindows: Record<SideArray, SideWindow>; tintRowMap: Map<number, number>; tintRows: AtlasManager["tintRows"]; streamPets: boolean } {
    return { pools: this.pools, layers: this.layers, packedLayers: this.packedLayers, planLayers: this.planLayers, totalFrames: this.totalFrames, sideWindows: this.sideWindows, tintRowMap: this.tintRowMap, tintRows: this.tintRows, streamPets: this.streamPets };
  }
  private restoreLiveLayout(snap: ReturnType<AtlasManager["liveLayoutSnap"]>): void {
    this.pools = snap.pools; this.layers = snap.layers; this.packedLayers = snap.packedLayers; this.planLayers = snap.planLayers; this.totalFrames = snap.totalFrames;
    this.sideWindows = snap.sideWindows; this.tintRowMap = snap.tintRowMap; this.tintRows = snap.tintRows; this.streamPets = snap.streamPets;
  }
  private async rebuild(registry: AssetRegistry, sources: Map<string, AtlasSource>): Promise<void> {
    const seq = ++this.rebuildSeq;
    // Snapshot when this build actually starts (it may queue behind an older build whose
    // swap replaces the layout the call-time snapshot would have captured).
    let snap: ReturnType<AtlasManager["liveLayoutSnap"]> | undefined; let snapLayoutVersion = -1;
    const run = this.rebuildChain.then(() => { snap = this.liveLayoutSnap(); snapLayoutVersion = this.layoutVersion; return this.rebuildInner(registry, sources, seq, snap); });
    this.rebuildChain = run.then(() => undefined, () => undefined);
    try { await run; }
    catch (e) {
      // H3: a build that failed before any swap/layout bump leaves the live layout exactly
      // as it found it (planning pack trials and a capture throw mutate layers/totalFrames).
      if (snap && this.layoutVersion === snapLayoutVersion) this.restoreLiveLayout(snap);
      if (e instanceof AtlasAbortError && seq !== this.rebuildSeq) return; throw e;
    }
    finally {
      if (this.settlingOwner === seq) { this.settling = false; this.settlingOwner = 0; }
      if (this.planningOwner === seq) { this.planningRebuild = false; this.planningOwner = 0; }
      if (this.swapStagingOwner === seq) { this.swapStaging = false; this.swapStagingOwner = 0; }
    }
  }
  private async rebuildInner(registry: AssetRegistry, sources: Map<string, AtlasSource>, seq: number, liveSnap: ReturnType<AtlasManager["liveLayoutSnap"]>): Promise<void> {
    this.retained ??= new Map(); // ADR-905 (prototype-created managers in tests)
    this.packMemo.clear(); // ADR-554: pack placements are memoised per rebuild only
    this.builtGroundPin = `${this.groundPinSeason}|${this.groundPinSeason2 ?? ""}`;
    // ADR-380: per-phase ms for the ?diag=1 boot split (fetchDecode = fetch + decode + fitToPage of the resident
    // set; layout = pack/plan + the sort/rect/classify planning around the rescale steps; tables = the sprite
    // runtime tables + tint rows + resolve* passes). Cleared here so a failed rebuild leaves no stale split.
    const ph = { fetchDecode: 0, fitBudget: 0, halveSide: 0, layout: 0, upload: 0, tables: 0, bodies: 0, restore: 0,
      fetchDecodeFetch: 0, fetchDecodeDecode: 0, uploadAlloc: 0, uploadCopies: 0, uploadMips: 0,
      fitBudgetSearch: 0, fitBudgetResizes: 0, coldAtlasBytes: 0, bodyPages: 0,
      fetchDecodeWait: 0, fetchDecodeLoads: 0, fetchDecodeCacheHits: 0, fetchDecodeNetwork: 0, fetchDecodePeak: 0,
      resizeChainWait: 0, resizeChainRun: 0, fetchDecodeDecodePeak: 0, retainedCount: 0, retainedBytes: 0, reuseHits: 0, reuseDecodePx: 0, blobHits: 0, fetchSkips: 0,
      fitPlanCacheHit: 0, fitPackRuns: 0, fitPackHits: 0, fitResizeCount: 0, fitResizePx: 0, reuseLegacyHits: 0, layoutGroups: 0, layoutPack: 0, restorePages: 0, layoutRect: 0, rectSkip: 0,
      fetchLoadMs: 0, fetchDecPhaseMs: 0, restoreRefused: 0 }; // ADR-909: fetch wall split (load phase vs post-search decode phase) + restore refusals
    this.rebuildTimings = undefined;
    // ADR-557: resize-chain totals cover the whole rebuild (snapshot here, read at the end).
    const rzStats0 = { ...resizeStats };
    const prevHeld = this.held; const held: [string, string][] = [];
    // ADR-894: seq was taken by rebuild() at call time; a newer call supersedes this build.
    // ADR-848: cancellation checkpoint (after every await region): free this rebuild's loads, then stop with AtlasAbortError
    const bail = (): void => { if (this.aborted || seq !== this.rebuildSeq) { for (const [k, u] of held) this.assets.release(k, u); held.length = 0; throw new AtlasAbortError(); } };
    bail();
    // seamless rebuild (re-tier / zoom): remember the lazy pages resident now (local player, nearby characters, visible
    // stream/building art) so the new layout pages them back in before the renderer draws again (see `settling`)
    const bootWarmed = new Set(this.bootWarmedKeys);
    const wasResident = this.snapshotResident(bootWarmed);
    this.bootWarmedKeys.clear();
    const load = async (url: string): Promise<ImageLike> => { held.push([AtlasManager.IMAGE_KIND, url]); return this.assets.load<ImageLike>(AtlasManager.IMAGE_KIND, url); };
    const loadOpt = async (url: string | null | undefined): Promise<ImageLike | null> => {
      if (!url) return null;
      try { return await load(url); } catch (e) { reportRenderError(`atlas optional layer ${url}`, e); held.pop(); this.assets.release(AtlasManager.IMAGE_KIND, url); return null; }
    };
    const firstOf = async (c: string | string[] | undefined): Promise<[ImageLike | null, string | undefined]> => {
      for (const u of c === undefined ? [] : Array.isArray(c) ? c : [c]) { const im = await loadOpt(u); if (im) return [im, u]; }
      return [null, undefined];
    };
    const list: AtlasRT[] = []; const lazyList: AtlasRT[] = [];
    const { lazyKeys, legacy, retired, vehKeys, bldKeys, streamKeys, bodyKeys, bodyPages, deferredKeys, zombieKeys } = atlasPoolSets(registry, sources, { streamWearables: this.streamWearables, streamVehicles: this.streamVehicles,
      streamBuildingTiers: this.streamBuildingTiers, streamSheets: this.streamSheets, residentCreatures: this.residentCreatures, ktx2: !!this.ktx2Target, deferLate: this.deferLateSheets, characterOnly: this.characterOnly });
    this.placeholderCache.clear();
    this.bodyPageKeys = bodyPages;
    // ADR-512: explicit dirFrames rects are in the sheet's own px, so those sheets are never trim-repacked
    const dirRectAtlases = new Set<string>(); for (const sp of registry.allSprites()) for (const an of sp.animList) for (const d of an.dirFrames ?? []) if (d.rect) dirRectAtlases.add(d.atlas.key);
    const ldT0 = now();
    // ADR-548: fetch/decode delta over exactly this rebuild's loads (imageLoadStats is module-global).
    const fdStats0 = { ...imageLoadStats }; let fitToPageMs = 0;
    // ADR-557: slot/source deltas over the same window; the peak window restarts here.
    const slotStats0 = { ...assetSlotStats }; const srcStats0 = { ...assetSourceStats }; const blobHits0 = retainedBlobStats.hits; // ADR-905
    resetAssetSlotPeak(); resetDecodeSlotPeak(); // ADR-559: decode peak window restarts with the slot window
    // ADR-558: decode-at-scale engages only on the production loader path. A custom imageLoader
    // returns already-decoded images (there is no blob to defer), so those rebuilds keep the
    // legacy load-then-resize flow below untouched, as do all direct fitBudget callers.
    const atScalePath = this.loader === defaultImageLoader && typeof createImageBitmap === "function";
    type BlobImg = { blob: Blob | null; dims: { width: number; height: number } | null }; // ADR-906: null blob = retained fetch-skip, fetched on demand only on reuse mismatch
    type PendingAtlas = { rt: AtlasRT; colour: BlobImg; emis: BlobImg | null; masks: Partial<Record<MaskName, BlobImg>>; legacy: boolean; decoded: boolean; colourUrl: string; emisUrl: string | null; planW?: number | undefined; planH?: number | undefined; pickScale: number; trimEligible: boolean; prefetch?: Promise<void> };
    const pending: PendingAtlas[] = [];
    const fetchOpt = async (url: string | null | undefined): Promise<Blob | null> => {
      if (!url) return null;
      try { return await fetchImageBlob(url); } catch (e) { reportRenderError(`atlas optional layer ${url}`, e); return null; }
    };
    const firstBlobOf = async (c: string | string[] | undefined): Promise<[BlobImg | null, string | undefined]> => {
      for (const u of c === undefined ? [] : Array.isArray(c) ? c : [c]) { const b = await fetchOpt(u); if (b) return [{ blob: b, dims: await pngImageDims(b) }, u]; }
      return [null, undefined];
    };
    await Promise.all([...registry.atlases.values()].map(async (a) => {
      const src = sources.get(a.key); if (!src) throw new Error(`no image source for atlas "${a.key}"`);
      bail();
      if (lazyKeys.has(a.key) || vehKeys.has(a.key) || legacy.has(a.key) || retired.has(a.key) || bldKeys.has(a.key) || bodyKeys.has(a.key) || streamKeys.has(a.key) || deferredKeys.has(a.key) || zombieKeys.has(a.key)) {
        let w1 = a.columns * a.frameW, h1 = a.rows * a.frameH;
        if (src.rects?.length) { w1 = 0; h1 = 0; for (const r of src.rects) { w1 = Math.max(w1, r.x + r.w); h1 = Math.max(h1, r.y + r.h); } }
        // legacy full-size pages of facing-split sprites: never drawn (resolve uses dirFrames), so no pool slot and no
        // part in slot sizing (pool -1: pageReady refuses, nothing requests them)
        // ADR-797: zombie pages start at the deferred pool index (5) like the rest of the late family; the
        // group split below (by key) plans them as their own "zombie" pool.
        const pool = legacy.has(a.key) || retired.has(a.key) ? -1 : vehKeys.has(a.key) ? 1 : bldKeys.has(a.key) ? 2 : bodyKeys.has(a.key) ? 3 : streamKeys.has(a.key) ? 4 : deferredKeys.has(a.key) || zombieKeys.has(a.key) ? 5 : 0;
        lazyList.push({ key: a.key, id: a.id, source: src, img: null, emis: null, scale: 1, masks: {}, maskUrls: {}, base: 0, count: src.rects ? src.rects.length : a.columns * a.rows, fw: a.frameW, fh: a.frameH, cols: a.columns, layer: -1, px: 0, py: 0, lazy: { w1, h1, state: 0, pool } });
        return;
      }
      if (atScalePath) {
        // ADR-558: fetch the blobs + IHDR dims only; the fit search runs on the dims and each
        // demoted image is decoded ONCE at its final size (after planFit, below). Exclusions
        // keep today's path by construction and are flagged `legacy` (or decoded early, for trim).
        let scale = this.pickScale(a, src);
        const pageUrl = scale === 1 ? src.url : src.pages!.find((p) => p.scale === scale)!.url;
        // ADR-906: retained fetch-skip. ADR-905 reused the decoded bitmap but still
        // re-fetched + re-dimmed every resident blob first (blobHits 397 inside the
        // fetch window), so retention added memory pressure without removing fetch
        // work. When the retained entry provably matches this rebuild's sources,
        // skip fetch/dims entirely; blobs are fetched on demand only if the fit
        // search then changes the fitted size (reuse mismatch, decode phase).
        { const r = this.retained.get(a.key);
          // ADR-907: legacy entries fetch-skip too — same pickScale (an @2x page stays @2x),
          // same grid when a trim plan rides along, trim still enabled and no dir-rect frame
          // has appeared (either would make the retained trim plan the wrong layout).
          const grid = `${a.columns}x${a.rows}x${a.frameW}x${a.frameH}x${src.rects ? src.rects.length : a.columns * a.rows}`;
          if (r && r.pickScale === scale && (!r.trim || (r.grid === grid && this.trimAtlases && !dirRectAtlases.has(a.key))) && retainedFetchSkip(r, pageUrl, src.emissiveUrl ?? null, src.masks)) {
            const maskUrls: AtlasRT["maskUrls"] = { ...r.maskUrls };
            const rt: AtlasRT = { key: a.key, id: a.id, source: src, img: { width: r.planW, height: r.planH } as ImageLike,
              emis: r.emis ? ({ width: r.planW, height: r.planH } as ImageLike) : null, scale, masks: {}, maskUrls, base: 0,
              count: src.rects ? src.rects.length : a.columns * a.rows, fw: a.frameW, fh: a.frameH, cols: a.columns, layer: 0, px: 0, py: 0,
              ...(r.trim ? { trim: r.trim } : {}) };
            for (const m of Object.keys(maskUrls) as MaskName[]) rt.masks[m] = { width: r.planW, height: r.planH } as ImageLike;
            list.push(rt);
            const masks: Partial<Record<MaskName, BlobImg>> = {};
            for (const m of Object.keys(maskUrls) as MaskName[]) masks[m] = { blob: null, dims: { width: r.planW, height: r.planH } };
            pending.push({ rt, colour: { blob: null, dims: { width: r.planW, height: r.planH } },
              emis: r.emis ? { blob: null, dims: { width: r.planW, height: r.planH } } : null, masks,
              legacy: r.legacy, decoded: false, colourUrl: pageUrl, emisUrl: src.emissiveUrl ?? null,
              planW: r.planW, planH: r.planH, pickScale: scale, trimEligible: !!r.trim });
            ph.fetchSkips++;
            return;
          } }
        // ADR-918: shipped dimensions let the fit search run while ordinary (untrimmed)
        // images are fetched. The same blobs are decoded at the same sizes afterwards.
        if (scale === 1) {
          await assetMetadataReady(); bail();
          const known = contentImageDims(pageUrl);
          if (known) {
            const same = (d: { width: number; height: number } | null): boolean => !!d && d.width === known.width && d.height === known.height;
            let ok = !src.emissiveUrl || same(contentImageDims(src.emissiveUrl));
            const km: Partial<Record<MaskName, BlobImg>> = {}; const ku: AtlasRT["maskUrls"] = {};
            for (const m of ["sheen", "sway", "tintmask"] as const) {
              const c = src.masks?.[m]; if (c === undefined) continue;
              const first = Array.isArray(c) ? c[0] : c;
              if (first === undefined) continue;
              const d = Array.isArray(c) && c.length > 1 ? null : contentImageDims(first);
              if (!d || !same(d)) { ok = false; break; }
              km[m] = { blob: null, dims: d }; ku[m] = first;
            }
            const trims = this.trimAtlases && TRIM_ATLAS_RE.test(a.key) && !src.rects && !km.sheen && !km.sway && !dirRectAtlases.has(a.key);
            if (ok && !trims) {
              const copy = (): { width: number; height: number } => ({ width: known.width, height: known.height });
              const ke: BlobImg | null = src.emissiveUrl ? { blob: null, dims: copy() } : null;
              const rt: AtlasRT = { key: a.key, id: a.id, source: src, img: copy() as ImageLike, emis: ke ? copy() as ImageLike : null, scale, masks: {}, maskUrls: ku, base: 0,
                count: src.rects ? src.rects.length : a.columns * a.rows, fw: a.frameW, fh: a.frameH, cols: a.columns, layer: 0, px: 0, py: 0 };
              for (const m of Object.keys(km) as MaskName[]) rt.masks[m] = copy() as ImageLike;
              const kp: PendingAtlas = { rt, colour: { blob: null, dims: copy() }, emis: ke, masks: km, legacy: false, decoded: false, colourUrl: pageUrl, emisUrl: src.emissiveUrl ?? null,
                planW: known.width, planH: known.height, pickScale: scale, trimEligible: false };
              const pm: { url: string; b: BlobImg; required: boolean }[] = [{ url: pageUrl, b: kp.colour, required: true }];
              if (ke && src.emissiveUrl) pm.push({ url: src.emissiveUrl, b: ke, required: false });
              for (const m of Object.keys(km) as MaskName[]) pm.push({ url: ku[m]!, b: km[m]!, required: false });
              kp.prefetch = Promise.all(pm.map(async (q) => {
                if (this.aborted || seq !== this.rebuildSeq) return;
                if (q.required) q.b.blob = await fetchImageBlob(q.url);
                else q.b.blob = await fetchOpt(q.url);
              })).then(() => undefined);
              void kp.prefetch.catch(() => undefined); // observed again before decoding
              list.push(rt); pending.push(kp);
              return;
            }
          }
        }
        let fallback = false;
        // ADR-909: colour/emissive/mask blob fetches run concurrently per atlas (they were
        // a serial await chain; the fetch lanes still bound total concurrency). Same blobs,
        // same fallback order — only the waiting overlaps.
        const sideP = Promise.all([fetchOpt(src.emissiveUrl),
          ...(["sheen", "sway", "tintmask"] as const).map((m) => firstBlobOf(src.masks?.[m]))]);
        const colourBlob = await fetchOpt(pageUrl); bail();
        if (!colourBlob && pageUrl === src.url) throw new Error(`image fetch failed: ${src.url}`);
        if (!colourBlob) { scale = 1; fallback = true; }
        const colour: BlobImg = colourBlob
          ? { blob: colourBlob, dims: await pngImageDims(colourBlob) }
          : { blob: await fetchImageBlob(src.url), dims: null }; // the loadOpt fallback retry at scale 1 (throws like load())
        if (fallback) colour.dims = await pngImageDims(colour.blob!);
        const [emisBlob, ...maskFirst] = await sideP;
        const emis: BlobImg | null = emisBlob ? { blob: emisBlob, dims: await pngImageDims(emisBlob) } : null;
        const maskBlobs: Partial<Record<MaskName, BlobImg>> = {}; const maskUrls: AtlasRT["maskUrls"] = {};
        (["sheen", "sway", "tintmask"] as const).forEach((m, i) => { const [bi, u] = maskFirst[i]!; if (bi && u) { maskBlobs[m] = bi; maskUrls[m] = u; } });
        const rt: AtlasRT = { key: a.key, id: a.id, source: src, img: null, emis: null, scale, masks: {}, maskUrls, base: 0, count: src.rects ? src.rects.length : a.columns * a.rows, fw: a.frameW, fh: a.frameH, cols: a.columns, layer: 0, px: 0, py: 0 };
        list.push(rt);
        // Legacy exclusions: the scale-1 fallback retry; a pre-scaled pickScale page (scale !== 1
        // — decode-at-scale applies only where today a scale-1 page is loaded and later resized;
        // the KTX2 page path is separate and untouched); a side image whose native size differs
        // from the colour page or whose dims are unreadable (today it is fitToPage'd at FULL size
        // before the fit resize — a different resample sequence than one scaled decode).
        const sideMismatch = (emis !== null && (emis.dims === null || colour.dims === null || emis.dims.width !== colour.dims.width || emis.dims.height !== colour.dims.height))
          || (Object.values(maskBlobs) as BlobImg[]).some((s) => s.dims === null || colour.dims === null || s.dims.width !== colour.dims.width || s.dims.height !== colour.dims.height);
        const trimEligible = this.trimAtlases && TRIM_ATLAS_RE.test(a.key) && !src.rects && scale === 1 && !maskBlobs.sheen && !maskBlobs.sway && !dirRectAtlases.has(a.key);
        const p: PendingAtlas = { rt, colour, emis, masks: maskBlobs, legacy: fallback || scale !== 1 || sideMismatch, decoded: false, colourUrl: fallback ? src.url : pageUrl, emisUrl: src.emissiveUrl ?? null, planW: colour.dims?.width, planH: colour.dims?.height, pickScale: scale, trimEligible };
        pending.push(p);
        if (trimEligible || !colour.dims) {
          // Trim needs real pixels at scale 1, and an unreadable colour header needs the real
          // decoded dims for the search: decode fully NOW, exactly as the legacy path does
          // (fitToPage first, then the trim repack), so the search sees the same dims as always.
          bail();
          // ADR-911: colour/emissive/mask decodes overlap (they were a serial await
          // chain per atlas; the decode cap still bounds total concurrency).
          const maskNames0 = Object.keys(maskBlobs) as MaskName[];
          const [img0, em0, ...mk0] = await Promise.all([decodeImageBlob(colour.blob!),
            emis ? decodeImageBlob(emis.blob!) : Promise.resolve(null),
            ...maskNames0.map((m) => decodeImageBlob(maskBlobs[m]!.blob!))]);
          let img = img0; let em = em0;
          const mk: AtlasRT["masks"] = {}; maskNames0.forEach((m, i) => { mk[m] = mk0[i]!; });
          const fitT0 = now();
          // ADR-752: these are fresh decodes owned by this rebuild: the pre-fit / pre-trim images are freed as soon as
          // their replacement exists (they used to wait for GC, ~1 page of RGBA each through the whole boot)
          if (em) em = replaced(em, await fitToPage(em, img.width, img.height));
          for (const m of Object.keys(mk) as MaskName[]) { const f = await fitToPage(mk[m]!, img.width, img.height, m === "tintmask"); if (f) mk[m] = replaced(mk[m]!, f); else { freeImage(mk[m]); delete mk[m]; delete maskUrls[m]; } }
          fitToPageMs += now() - fitT0;
          if (trimEligible) {
            await yieldStartupSlice();
            const t = trimGridAtlas(img, em, mk as Record<string, ImageLike>, a.columns, a.rows, a.frameW, a.frameH);
            if (t) { img = replaced(img, t.img); em = replaced(em, t.emis); for (const m of Object.keys(mk) as MaskName[]) mk[m] = replaced(mk[m]!, t.masks[m]!); rt.trim = t.plan.frames; }
            p.legacy = true; // a trimmed page is resized by the fit pass if demoted, as today
          }
          rt.img = img; rt.emis = em; rt.masks = mk; p.decoded = true; p.planW = img.width; p.planH = img.height; // ADR-907: dims planFit sees (trimmed page)
          return;
        }
        // Provisional dims-only images: planFit/pack/dims read width/height + side presence only
        // (verified in fitBudget/dims()/pack()); the real decodes happen after the search.
        rt.img = { width: colour.dims.width, height: colour.dims.height } as ImageLike;
        rt.emis = emis ? ({ width: colour.dims.width, height: colour.dims.height } as ImageLike) : null;
        for (const m of Object.keys(maskBlobs) as MaskName[]) rt.masks[m] = { width: colour.dims.width, height: colour.dims.height } as ImageLike;
        return;
      }
      let scale = this.pickScale(a, src);
      const pageUrl = scale === 1 ? src.url : src.pages!.find((p) => p.scale === scale)!.url;
      let [img, emis] = await Promise.all([loadOpt(pageUrl), loadOpt(src.emissiveUrl)]); bail();
      if (!img) { scale = 1; img = await load(src.url); }
      const masks: AtlasRT["masks"] = {}; const maskUrls: AtlasRT["maskUrls"] = {};
      for (const m of ["sheen", "sway", "tintmask"] as const) { const [im, u] = await firstOf(src.masks?.[m]); if (im && u) { masks[m] = im; maskUrls[m] = u; } }
      // masks (and the 1x emissive page) are resized to the chosen page so they line up under the same UVs
      // ADR-548: fitToPage is decode-side work (createImageBitmap resize) — timed into fetchDecodeDecode.
      const fitT0 = now();
      if (emis) emis = await fitToPage(emis, img.width, img.height);
      for (const m of Object.keys(masks) as MaskName[]) { const f = await fitToPage(masks[m]!, img.width, img.height, m === "tintmask"); if (f) masks[m] = f; else { delete masks[m]; delete maskUrls[m]; } }
      fitToPageMs += now() - fitT0;
      // ADR-512: base building / vehicle grid sheets are column-trimmed losslessly (same texels, same rows), see trimAtlas.ts
      let trim: TrimFrame[] | undefined;
      if (this.trimAtlases && TRIM_ATLAS_RE.test(a.key) && !src.rects && scale === 1 && !masks.sheen && !masks.sway && !dirRectAtlases.has(a.key)) {
        await yieldStartupSlice();
        const t = trimGridAtlas(img, emis, masks as Record<string, ImageLike>, a.columns, a.rows, a.frameW, a.frameH);
        if (t) { img = t.img; emis = t.emis; for (const m of Object.keys(masks) as MaskName[]) masks[m] = t.masks[m]!; trim = t.plan.frames; }
      }
      list.push({ key: a.key, id: a.id, source: src, img, emis, scale, masks, maskUrls, base: 0, count: src.rects ? src.rects.length : a.columns * a.rows, fw: a.frameW, fh: a.frameH, cols: a.columns, layer: 0, px: 0, py: 0, ...(trim ? { trim } : {}) });
    }));
    ph.fetchDecode += now() - ldT0; ph.fetchLoadMs += now() - ldT0; // ADR-909
    ph.fetchDecodeFetch += imageLoadStats.fetchMs - fdStats0.fetchMs;
    ph.fetchDecodeDecode += imageLoadStats.decodeMs - fdStats0.decodeMs + fitToPageMs;
    // ADR-557: slot-wait + load/source counts + in-flight peak over the same window.
    ph.fetchDecodeWait += assetSlotStats.waitMs - slotStats0.waitMs;
    ph.fetchDecodeLoads += imageLoadStats.loads - fdStats0.loads;
    ph.fetchDecodeCacheHits += assetSourceStats.cacheHits - srcStats0.cacheHits;
    ph.fetchDecodeNetwork += assetSourceStats.networkFetches - srcStats0.networkFetches;
    ph.fetchDecodePeak = Math.max(ph.fetchDecodePeak, assetSlotStats.peak); ph.blobHits += retainedBlobStats.hits - blobHits0; // ADR-905
    ph.fetchDecodeDecodePeak = Math.max(ph.fetchDecodeDecodePeak, decodeSlotStats.peak); // ADR-559
    const layT0 = now();
    list.sort((a, b) => a.id - b.id); lazyList.sort((a, b) => a.id - b.id);
    // ADR-908: dir-rect indexing is a pure function of (registry, atlas ids, base counts);
    // the settle rebuild re-ran it identically (layoutG 9.279 s on the phone, sliced yields
    // included). Skip when the signature matches the last completed run on this manager —
    // extras/counts already hold the identical result. Any id/base/rect-count change re-runs.
    { const rectT0 = now(); const all = [...list, ...lazyList];
      // Fresh AtlasRTs each rebuild carry no extra, so the signature is id:baseCount and
      // a hit reapplies the cached extras (shared read-only) + counts in O(atlases).
      const sig = all.map((a) => `${a.id}:${a.extra?.n0 ?? a.count}`).join(",");
      if (this.rectSig?.registry === registry && this.rectSig.sig === sig) {
        ph.rectSkip = 1;
        for (const a of all) { const e = this.rectSig.extras.get(a.id); if (e) { a.extra = e; a.count = e.n0 + e.rects.length; } }
      } else { await addDirFrameRectsSliced(registry, all);
        const extras = new Map<number, NonNullable<AtlasRT["extra"]>>();
        for (const a of all) if (a.extra) extras.set(a.id, a.extra);
        this.rectSig = { registry, sig, extras }; }
      ph.layoutRect += now() - rectT0; }
    // ADR-220: the live layout (pools, LRUs, frame entries, fallback caches) stays intact while the new one is planned:
    // fitBudget/halveSide take seconds (image rescales), and clearing `pools` here left the renderer drawing the old
    // arrays with no pool residency for that whole window (undressed bodies, held frames from a dead layout, a stranger's
    // head at the feet) - the old state is replaced only at the swap below, where `settling` starts
    this.planningRebuild = true; this.planningOwner = seq;
    const lowMem = this.textureBudgetMB <= 256; this.sideShift = this.characterOnly ? 0 : (lowMem ? SIDE_SHIFT_LOWMEM : SIDE_SHIFT);
    const groups: { cls: PoolClass; lazy: AtlasRT[]; minSlots: number; cap: boolean; /** wear split: fraction of the 1x working set */ share?: number; /** ADR-900: PNG-only split stored in the shared main array */ shared?: boolean }[] = [];
    const wear = lazyList.filter((a) => a.lazy!.pool === 0), veh = lazyList.filter((a) => a.lazy!.pool === 1), bld = lazyList.filter((a) => a.lazy!.pool === 2), body = lazyList.filter((a) => a.lazy!.pool === 3); const [strm, strmBig] = splitStreamPages(lazyList.filter((a) => a.lazy!.pool === 4)); const deferredAll = lazyList.filter((a) => a.lazy!.pool === 5); const zombies = deferredAll.filter((a) => ZOMBIE_SHEET_RE.test(a.key)), deferred = deferredAll.filter((a) => !ZOMBIE_SHEET_RE.test(a.key));
    // ADR-220: character pools (bodies, then wearables) come first and stay in the main RGBA8 colour array: their pages are
    // uploaded losslessly from the PNG (never the ETC1S tail: ~10% of a paper-doll sheet's texels came back >32 off, which
    // read as smeared, blotchy clothes/faces once the KTX2 page replaced the first look). One slot per body sheet
    if (body.length) groups.push({ cls: "body", lazy: body, minSlots: body.length, cap: true });
    if (wear.length) {
      const min = Math.min(wear.length, this.poolPolicy.minSlots ?? (lowMem ? POOL_MIN_SLOTS_LOWMEM : POOL_MIN_SLOTS_DESKTOP));
      const small = this.poolPolicy.splitWear === false || this.layerSize < 2048 ? [] : wear.filter((a) => a.lazy!.w1 <= WEAR_SMALL_PX && a.lazy!.h1 <= WEAR_SMALL_PX);
      if (small.length >= WEAR_SPLIT_MIN && wear.length - small.length >= WEAR_SPLIT_MIN) {
        // slots (and the forced 1x working set) shared by page count: a worn set has small and large pages in about that ratio
        const share = small.length / wear.length, big = wear.filter((a) => !small.includes(a));
        const ms = Math.max(1, Math.min(small.length, Math.round(min * share))), mb = Math.max(1, Math.min(big.length, min - ms));
        // small first: it covers all its pages in a few layers (faces/eyes never miss), the large pool takes what is left
        groups.push({ cls: "wear", lazy: small, minSlots: ms, cap: false, share }, { cls: "wear", lazy: big, minSlots: this.phoneMemory ? Math.min(mb, 4) : mb, cap: this.phoneMemory, share: 1 - share });
      } else groups.push({ cls: "wear", lazy: wear, minSlots: min, cap: false });
    }
    // ADR-797: the zombie group plans WITH the character pools (after body/wear, before the tail
    // pools), not with the cold deferred art: group order is the planner's priority language, and
    // planned last-but-one the group found freeLayers = 0 at phone budgets (the resident pack +
    // bld/veh/stream take everything), so its 1x floor could never engage. Its working set also
    // reserves 1x bytes in keepVis (the filter there exempts only "wear" and "deferred") and a
    // real visHold entry, so wear — the one char pool planned before it — leaves its room free.
    // ADR-900: zombie size-class split — the brute sheet (1216x1520) alone forces one slot
    // per layer for the whole group; the rest (<=912x1216) pack two per layer at 1x. Brute
    // alone + rest = 4 layers for all 6 sheets instead of 6, same slots, same 1x scale.
    const brute = zombies.filter((a) => a.key === "zombies_brute"), zombieRest = zombies.filter((a) => a.key !== "zombies_brute");
    if (brute.length && zombieRest.length) {
      groups.push({ cls: "zombie", lazy: brute, minSlots: brute.length, cap: true });
      groups.push({ cls: "zombie", lazy: zombieRest, minSlots: zombieRest.length, cap: true });
    } else if (zombies.length) groups.push({ cls: "zombie", lazy: zombies, minSlots: zombies.length, cap: true });
    // building tiers: first pool of the compressed tail (ETC1S own array) with vehicles and stream sheets
    const bldTier = bld.filter((a) => !ROOF_PAGE_RE.test(a.key) && !STAIRS_PAGE_RE.test(a.key)), bldRoof = bld.filter((a) => ROOF_PAGE_RE.test(a.key)), bldStairs = bld.filter((a) => STAIRS_PAGE_RE.test(a.key));
    if (bldTier.length) groups.push({ cls: "bld", lazy: bldTier, minSlots: Math.min(bldTier.length, lowMem ? BLD_POOL_SLOTS_LOWMEM : BLD_POOL_SLOTS_DESKTOP), cap: true });
    if (bldRoof.length) groups.push({ cls: "bld", lazy: bldRoof, minSlots: Math.min(bldRoof.length, lowMem ? ROOF_POOL_SLOTS_LOWMEM : ROOF_POOL_SLOTS_DESKTOP), cap: true });
    if (bldStairs.length) groups.push({ cls: "bld", lazy: bldStairs, minSlots: 1, cap: true });
    // vehicles: compressed tail
    // ADR-520: small sheets (bikes, <= VEH_SMALL_PX) get their own pool: one 936x1000 slot size for every page made each
    // bike take a whole car slot, so 7+ vehicles on screen at a 1024 layer (6 slots) left the last ones (often the bike)
    // undrawn in WebGL2. Small slots tile 2x2+ per layer and never compete with car / truck pages.
    const vehSmall = vehSmallPages(veh), vehBig = veh.filter((a) => !vehSmall.includes(a));
    // ADR-920: on phoneMemory (256 MB), cap big vehicles to 4 slots (1 layer = 5 MB; vehSmall still keeps 16 slots = 20 total)
    // so stream@1 keeps 12 slots (3 layers) within 256 MB instead of starving at 8/8. Desktop/Xbox (!phoneMemory) untouched.
    if (vehBig.length) groups.push({ cls: "veh", lazy: vehBig, minSlots: Math.min(vehBig.length, this.phoneMemory ? 4 : (lowMem ? VEH_POOL_SLOTS_LOWMEM : VEH_POOL_SLOTS_DESKTOP)), cap: true });
    if (vehSmall.length) groups.push({ cls: "veh", lazy: vehSmall, minSlots: Math.min(vehSmall.length, VEH_SMALL_SLOTS), cap: true });
    // manifest stream sheets: visible art (kept at 1x, counted in keepVis like vehicles), a small LRU working set
    if (strm.length) {
      // ADR-251: stream sheets are mostly whole 2048 pages (one slot per layer at 1x): 24 slots asked ~640 MB, which the
      // planner met by downscaling every resident atlas (furniture x0.125). The 1x working set is capped at
      // STREAM_BUDGET_SHARE of the budget (LRU pages the rest), never below STREAM_FLOOR_SLOTS
      const want = Math.min(strm.length, lowMem ? STREAM_POOL_SLOTS_LOWMEM : STREAM_POOL_SLOTS_DESKTOP), g1 = this.poolGeom(strm, 1);
      const layerCost = g1.perLayer > 0 ? this.poolReserveBytes(strm, g1.perLayer, list, 1, "stream") : 0;
      const fit = layerCost > 0 ? Math.floor(this.textureBudgetMB * 1048576 * STREAM_BUDGET_SHARE / layerCost) * g1.perLayer : want;
      groups.push({ cls: "stream", lazy: strm, minSlots: Math.max(Math.min(want, fit), Math.min(want, STREAM_FLOOR_SLOTS)), cap: true });
    }
    // ADR-314: oversize stream pages (door swing sheets, 2048x1792) get their own small pool so they never widen every
    // stream slot (1024 pages tile a 2048 layer 2x2; one 2048 page in the group made each slot a whole layer)
    if (strmBig.length) groups.push({ cls: "stream", lazy: strmBig, minSlots: Math.min(strmBig.length, lowMem ? BIG_STREAM_SLOTS_LOWMEM : BIG_STREAM_SLOTS_DESKTOP), cap: true });
    // ADR-651: the deferred pool plans LAST (it takes the room every visible pool left) and
    // holds every deferred page (minSlots = all pages: once warmed in, a page stays resident —
    // there is no eviction pressure valve in v2; planPool scales the pool down before it
    // gives up slots, so a starved budget buys quarter-scale ride sheets, not missing ones).
    if (deferred.length) groups.push({ cls: "deferred", lazy: deferred, minSlots: deferred.length, cap: true });
    // ADR-900: per-pool compression by split. A tail group mixing KTX2 and PNG-only pages
    // used to flip the WHOLE tail to RGBA8 in planOwn (the stream group's 23 pvp/clan/raid
    // sheets, which ship no KTX2 twins, cost ~236 MB extra on the 256 MB phone plan). Split
    // each mixed tail group: the KTX2 part keeps its place/priority and compresses; the
    // PNG-only part becomes a shared main-array pool planned FIRST (before the palette
    // block, so its layer indices stay inside the main array — see planOwn). Its working
    // set is the stream floor; at its planned scale one layer holds many of these small
    // fx sheets, so refusals do not rise. An all-PNG tail group is shared whole.
    this.streamPets = lazyList.some((a) => PET_SHEET_RE.test(a.key)); // ADR-900: planner levels must match planOwn's
    {
      const sharedGroups: typeof groups = [], rest: typeof groups = [];
      for (const g of groups) {
        if (CHAR_POOL_CLS.has(g.cls) || !g.lazy.some((a) => !a.source.ktx2)) { rest.push(g); continue; }
        const png = g.lazy.filter((a) => !a.source.ktx2), ktx = g.lazy.filter((a) => a.source.ktx2);
        sharedGroups.push({ cls: g.cls, lazy: png, minSlots: Math.min(png.length, STREAM_FLOOR_SLOTS), cap: true, shared: true });
        if (ktx.length) rest.push({ ...g, lazy: ktx });
      }
      groups.length = 0; groups.push(...sharedGroups, ...rest);
    }
    // vehicles are visible art: their pool keeps a full-res (1x) working set that fitBudget never trades away; the
    // wearables pool is the streaming tier and may shrink (more paging) before any visible art is blurred
    // wear is never planned below wearScale and always keeps its 1x working set (planPool forces it even over budget), so
    // that floor belongs to `keep` too: reserving it at 0.5x left resident art at full res and the forced wear layers then
    // overshot the budget (mobile: 140 MB at 128)
    const w1x = lowMem ? WEAR_1X_SLOTS_LOWMEM : WEAR_1X_SLOTS_DESKTOP; const wk = this.wearScale();
    const wearG = groups.filter((g) => g.cls === "wear");
    const keepWear = wearG.reduce((t, g) => t + this.poolReserveBytes(g.lazy, Math.min(g.minSlots, Math.ceil(w1x * (g.share ?? 1))), list, wk, g.cls, g.shared), 0);
    const wantWear = wearG.reduce((t, g) => t + this.poolReserveBytes(g.lazy, g.minSlots, list, wk, g.cls, g.shared), 0);
    // ADR-651: the deferred pool is cold art — it never reserves 1x bytes against the resident
    // pack the way visible pools do; planPool fits it into whatever room remains instead.
    const keepVis = groups.filter((g) => g.cls !== "wear" && g.cls !== "deferred").reduce((t, g) => t + this.poolReserveBytes(g.lazy, g.minSlots, list, 1, g.cls, g.shared), 0);
    // ADR-251: wear never asks for more than its budget share (it streams / LRU-pages the rest), so resident art (furniture,
    // props) is not downscaled to make room for a wardrobe that only planPool's cap would refuse anyway
    const wearCap = this.textureBudgetMB * 1048576 * WEAR_BUDGET_SHARE;
    // the wear floor planPool forces (WEAR_FLOOR_SLOTS at wearScale, split by share) is the least wear ever takes
    const wearFloor = wearG.reduce((t, g) => t + this.poolReserveBytes(g.lazy, Math.min(g.minSlots, Math.ceil(WEAR_FLOOR_SLOTS * (g.share ?? 1))), list, wk, g.cls, g.shared), 0);
    const wearRes = Math.max(wearFloor, Math.min(Math.max(keepWear, wantWear), wearCap));
    const keep0 = keepVis + Math.max(wearFloor, Math.min(keepWear, wantWear, wearCap) / 2), reserve0 = keepVis + wearRes;
    // ADR-900 reinvest: truthful per-class charges (palette layers, compressed-tail mip
    // levels) raised the reserve hold above the old compressed-price model even though
    // actual allocation fell ~210 MB (tail compression landing). Spending a bounded share
    // of the measured compression saving back into the planning allowances (reserve hold
    // here, planPool budget via planningReinvestBytes) keeps the hot tier, vehicle scale
    // and stream/zombie slots at least where they were — refusals do not rise — while the
    // rest of the saving stays as real headroom. Capped at 10% of budget, phone-class only (measured: larger allowances flip planFit's tier contest to a worse hot/cold pair on the shipped registry).
    let compSaving = 0;
    for (const g of groups) {
      if (this.poolStorage(g.cls, g.lazy, 1, g.shared) !== "comp") continue;
      const geom = this.poolGeom(g.lazy, 1); if (geom.perLayer <= 0) continue;
      const layers = Math.ceil(g.minSlots / geom.perLayer);
      compSaving += layers * (this.poolColourLayerBytes("rgbaOwn", g.cls, g.lazy, 1) - this.poolColourLayerBytes("comp", g.cls, g.lazy, 1));
    }
    const reinvest = this.textureBudgetMB <= 256 ? Math.min(compSaving, this.textureBudgetMB * 1048576 * 0.1) : 0;
    this.planningReinvestBytes = reinvest;
    const keep = Math.max(0, keep0 - reinvest), reserve = Math.max(0, reserve0 - reinvest);
    // 1x working set of each visible (non-char) pool, held free while the earlier (character) pools are planned
    // ADR-797: the zombie group is NOT in CHAR_POOL_CLS (it is tail art, not paper-doll art — and
    // planOwn's lossless exclusion would punch a hole in the tail tiling for a non-palette char
    // class), so it carries a real visHold entry here: wear plans before it, and wear's holdBytes
    // is the visHold sum of the groups after it — the zombie group's 1x room is held against wear.
    const visHold = groups.map((g) => (CHAR_POOL_CLS.has(g.cls) ? 0 : this.poolReserveBytes(g.lazy, g.minSlots, list, 1, g.cls, g.shared)));
    // buildings must not starve vehicles / the stream floor (furniture, decor): they hold veh 1x + STREAM_FLOOR_SLOTS at 1x
    const bldHold = groups.reduce((t, g, i) => t + (g.cls === "veh" ? visHold[i]! : g.cls === "stream" && !g.shared ? this.poolReserveBytes(g.lazy, Math.min(g.minSlots, STREAM_FLOOR_SLOTS), list, 1, g.cls) : 0), 0);
    bail(); // ADR-848: every fetch / decode of the resident set is done: a cancelled build stops before the resize + upload work
    ph.layoutGroups += now() - layT0; ph.layout += ph.layoutGroups; // ADR-907: layout interior (groups vs pack); sort + rect tables + pool-group planning
    this.registryForTier = registry;
        const fbT0 = now(); const packStats0 = { ...packStats }; // ADR-907: search interior
        if (pending.length) {
          // ADR-558: search on dims first, decode each demoted image ONCE at its final scale,
          // then the resize pass — which has nothing left to do for preScaled atlases.
          const plan = await this.planFit(list, reserve, keep, Math.max(0, keepVis + wearFloor - reinvest));
          ph.fitBudgetSearch += plan.search; ph.fitPlanCacheHit = plan.cacheHit ? 1 : 0;
          const fdStats1 = { ...imageLoadStats }; const decT0 = now(); let fitToPageMs2 = 0;
          await Promise.all(pending.map(async (p) => {
            if (p.decoded) return; // trim / unreadable-header atlases were decoded in the load phase
            bail();
            if (p.prefetch) {
              await p.prefetch; bail();
              // Same optional-layer outcome as a failed side fetch in the original load phase.
              if (p.emis && !p.emis.blob) { p.emis = null; p.rt.emis = null; }
              for (const m of Object.keys(p.masks) as MaskName[]) if (!p.masks[m]!.blob) { delete p.masks[m]; delete p.rt.masks[m]; delete p.rt.maskUrls[m]; }
            }
            const rt = p.rt; const k = rt.fitK ?? 1;
            // ADR-905/907: exact-match retained reuse (legacy included); mismatch closes pre-decode.
            { const r = this.retained.get(rt.key);
              if (r && p.colour.dims) { // ADR-907: legacy entries reuse on the same exact fitted-dims match
                const cw = k < 1 ? Math.max(1, Math.floor(p.colour.dims.width * k)) : p.colour.dims.width;
                const ch = k < 1 ? Math.max(1, Math.floor(p.colour.dims.height * k)) : p.colour.dims.height;
                const masksMatch = (Object.keys(p.masks) as MaskName[]).every((m) => r.maskUrls[m] === rt.maskUrls[m]) && Object.keys(r.maskUrls).length === Object.keys(rt.maskUrls).length;
                if (r.colourUrl === p.colourUrl && r.emisUrl === p.emisUrl && masksMatch && r.w === cw && r.h === ch && r.sideShift === this.sideShift) {
                  this.retained.delete(rt.key);
                  rt.img = r.img; rt.emis = r.emis; rt.masks = r.masks; rt.sideDone = true;
                  if (k < 1) { rt.scale *= k; rt.preScaled = true; }
                  ph.reuseHits++; ph.reuseDecodePx += r.decodePx; if (p.legacy) ph.reuseLegacyHits++;
                  return;
                }
              }
              if (r) { this.retained.delete(rt.key); freeImage(r.img); freeImage(r.emis); for (const m of Object.keys(r.masks) as MaskName[]) if (m !== "sheen") freeImage(r.masks[m]); }
            }
            // ADR-906: fetch-skip mismatch — fetch the blobs now (retained-blob/cache hit).
            if (!p.colour.blob) { // ADR-911: side fetches overlap the colour fetch (ADR-909 pattern)
              const sideFetch = Promise.all([p.emis && !p.emis.blob ? fetchOpt(p.emisUrl) : Promise.resolve(undefined),
                ...(Object.keys(p.masks) as MaskName[]).map((m) => !p.masks[m]!.blob ? fetchOpt(rt.maskUrls[m]) : Promise.resolve(undefined))]);
              p.colour.blob = await fetchImageBlob(p.colourUrl); bail();
              const [emisBlob2, ...maskBlobs2] = await sideFetch;
              if (p.emis && !p.emis.blob) p.emis.blob = emisBlob2 ?? null;
              (Object.keys(p.masks) as MaskName[]).forEach((m, i) => { if (!p.masks[m]!.blob) p.masks[m]!.blob = maskBlobs2[i] ?? null; });
              if (p.emis && !p.emis.blob) p.emis = null;
              for (const m of Object.keys(p.masks) as MaskName[]) if (!p.masks[m]!.blob) { delete p.masks[m]; delete rt.masks[m]; delete rt.maskUrls[m]; } }
            const decodeOpt = async (b: BlobImg, s?: { w: number; h: number; q: "high" | "pixelated" }): Promise<ImageLike | null> => {
              try { return await decodeImageBlob(b.blob!, s); } catch (e) { reportRenderError(`atlas optional layer ${rt.key}`, e); return null; }
            };
            if (!p.legacy && k < 1) {
              // Decode at final scale: target dims are resizeBy's (floor(full * k)), qualities are
              // scaleList's ("high" colour/emissive, "pixelated" masks). Masks were verified
              // same-size as the colour page, so they land exactly on the decoded colour size —
              // the fitToPage ordering is preserved with nothing left to fit.
              const cw = Math.max(1, Math.floor(p.colour.dims!.width * k)), ch = Math.max(1, Math.floor(p.colour.dims!.height * k));
              // ADR-911: colour/emissive/mask decodes overlap per atlas (serial chain
              // before; decode cap bounds total). Same images, same fallback order.
              const maskNames = Object.keys(p.masks) as MaskName[];
              const [img, emisImg, ...maskImgs] = await Promise.all([decodeOpt(p.colour, { w: cw, h: ch, q: "high" }),
                p.emis ? decodeOpt(p.emis, { w: cw, h: ch, q: "high" }) : Promise.resolve(null),
                ...maskNames.map((m) => m === "tintmask" ? decodeOpt(p.masks[m]!) : decodeOpt(p.masks[m]!, { w: cw, h: ch, q: "pixelated" }))]);
              if (img) {
                rt.img = img;
                rt.emis = emisImg;
                for (let i = 0; i < maskNames.length; i++) {
                  const m = maskNames[i]!, im = maskImgs[i]!;
                  if (m === "tintmask") {
                    if (im) { const rz = await resizeTintMask(im, cw, ch); rt.masks[m] = replaced(im, rz); } else { delete rt.masks[m]; delete rt.maskUrls[m]; }
                  } else if (im) rt.masks[m] = im; else { delete rt.masks[m]; delete rt.maskUrls[m]; }
                }
                rt.scale *= k; rt.preScaled = true;
                return;
              }
              // Scaled colour failed: free the side decodes before the scale-1 retry.
              freeImage(emisImg); for (const im of maskImgs) freeImage(im);
              // Scaled decode failed: fall through to the scale-1 retry (the loadOpt fallback rule).
            }
            // ADR-911: side decodes overlap the required colour decode.
            const maskNamesL = Object.keys(p.masks) as MaskName[];
            const [img, emisL, ...maskImgsL] = await Promise.all([decodeImageBlob(p.colour.blob!), // colour is required: a failure fails the rebuild, as load() did
              p.emis ? decodeOpt(p.emis) : Promise.resolve(null),
              ...maskNamesL.map((m) => decodeOpt(p.masks[m]!))]);
            rt.img = img;
            rt.emis = emisL;
            maskNamesL.forEach((m, i) => { const im = maskImgsL[i]!; if (im) rt.masks[m] = im; else { delete rt.masks[m]; delete rt.maskUrls[m]; } });
            const fitT0 = now();
            if (rt.emis) rt.emis = replaced(rt.emis, await fitToPage(rt.emis, img.width, img.height)); // ADR-752: fresh decodes
            for (const m of Object.keys(rt.masks) as MaskName[]) { const f = await fitToPage(rt.masks[m]!, img.width, img.height, m === "tintmask"); if (f) rt.masks[m] = replaced(rt.masks[m]!, f); else { freeImage(rt.masks[m]); delete rt.masks[m]; delete rt.maskUrls[m]; } }
            fitToPageMs2 += now() - fitT0;
            if (p.trimEligible) { // ADR-907: fetch-skip mismatch on a trim atlas redoes the trim repack exactly as the load phase does
              await yieldStartupSlice();
              const t = trimGridAtlas(rt.img!, rt.emis, rt.masks as Record<string, ImageLike>, rt.cols, Math.round(rt.count / rt.cols), rt.fw, rt.fh);
              if (t) { rt.img = replaced(rt.img!, t.img); rt.emis = replaced(rt.emis, t.emis); for (const m of Object.keys(rt.masks) as MaskName[]) rt.masks[m] = replaced(rt.masks[m]!, t.masks[m]!); rt.trim = t.plan.frames; }
              else delete rt.trim;
              p.planW = rt.img!.width; p.planH = rt.img!.height;
            }
          }));
          ph.fetchDecode += now() - decT0; ph.fetchDecPhaseMs += now() - decT0; // ADR-909
          ph.fetchDecodeDecode += imageLoadStats.decodeMs - fdStats1.decodeMs + fitToPageMs2;
          ph.fetchDecodeLoads += imageLoadStats.loads - fdStats1.loads;
          ph.fetchDecodeDecodePeak = Math.max(ph.fetchDecodeDecodePeak, decodeSlotStats.peak); // ADR-559: the at-scale decodes run in this phase
          const rz = await this.applyFitResizes(list);
          ph.fitBudgetResizes += rz.ms; ph.fitResizeCount += rz.count; ph.fitResizePx += rz.px; ph.fitBudget += plan.search + rz.ms;
        } else { const fb = await this.fitBudget(list, reserve, keep, Math.max(0, keepVis + wearFloor - reinvest)); ph.fitBudget += now() - fbT0; ph.fitBudgetSearch += fb.search; ph.fitBudgetResizes += fb.resizes; ph.fitPlanCacheHit = fb.cacheHit ? 1 : 0; ph.fitResizeCount += fb.resizeCount; ph.fitResizePx += fb.resizePx; }
        ph.fitPackRuns = packStats.runs - packStats0.runs; ph.fitPackHits = packStats.hits - packStats0.hits;
    bail();
    const hsT0 = now(); this.sideScale = (await halveSide(list, this.sideShift)) ? 1 / (1 << this.sideShift) : 1; ph.halveSide += now() - hsT0;
    bail(); // ADR-848: never upload into a torn-down preview
    const layT1 = now();
    const layout = (): void => { this.pack(list); this.pools = []; groups.forEach((g, i) => this.planPool(g.lazy, g.minSlots, list, g.cls, g.cap, g.share, g.cls === "wear" ? visHold.slice(i + 1).reduce((t, b) => t + b, 0) : g.cls === "bld" ? bldHold : 0, g.shared)); let b = this.totalFrames; for (const a of lazyList) { a.base = b; b += a.count; } this.totalFrames = b; this.enforcePhoneBudget(list); };
    if (this.planningOwner === seq) { this.planningRebuild = false; this.planningOwner = 0; }
    const all = [...list, ...lazyList];
    try {
    // ADR-894: settling starts at the SWAP (staged: inside uploadStaged's synchronous swap;
    // legacy: just before layout/upload below), not at staging start — while the old arrays
    // are live the renderer keeps drawing them and page-ins keep landing in them.
    const upT0 = now();
    // ADR-380/894: tint rows key on a.base, which layout() assigns (resident pack bases, then
    // lazy bases after them). Computing them before layout() keyed every atlas at base 0 and
    // the keys collided. They are therefore computed inside each branch AFTER its layout
    // capture: staged passes a callback uploadStaged invokes in its capture step, legacy
    // computes after layout() (and again after each OOM re-layout). Timed under `tables`.
    const computeTintRows = (): Map<number, number> => { const t0 = now(); const m = this.frameTintRows(registry, all); ph.tables += now() - t0; return m; };
    // ADR-894: when old arrays exist, the swap is staged — the new arrays are allocated and
    // filled beside the old ones in STARTUP_SLICE_MS slices (uploadStaged) while the renderer
    // keeps drawing the old layout, and the live fields swap in one synchronous step at the
    // end. The synchronous upload() lump (every resident atlas copied + mipped in one task)
    // was the prime suspect for the 2-5 s phone pauses: it froze the main thread mid-play on
    // every re-tier. Staging returns null when old+new would exceed the headroom cap or the
    // driver refuses them at once (GL error on a staged batch): the legacy delete-first
    // upload below then runs exactly as before, peak included. First build (no old arrays)
    // keeps the legacy path — nothing to keep drawing, and entry latency is unchanged.
    let staged: { alloc: number; copies: number; mips: number; layoutMs: number; resident: Map<string, number>; queued: [string, number][] } | null = null;
    const hadTex = !!this.tex; // ADR-896: distinguishes a legacy swap (old arrays live) from the first build
    // ADR-918: phones behind the initial loading screen delete the old arrays first, as the
    // previous over-budget phone layout did. Staging would hold two generations at once.
    // Live play keeps the staged swap so visible gameplay does not freeze.
    const phoneLoadingSwap = this.phoneMemory && !livePlaySlicing;
    if (this.tex && !this.oomFlag && !phoneLoadingSwap) {
      try { staged = await this.uploadStaged(list, computeTintRows, all, layout, seq, bootWarmed, liveSnap); }
      catch (e) { for (const [k, u] of held) this.assets.release(k, u); held.length = 0; throw e; } // ADR-894: superseded/aborted mid-staging frees this build's loads, like bail()
    }
    // ADR-894 (H4): residency/queue state as of the swap, merged over the rebuild-start
    // snapshot — pages that paged in (or queued) during planning/staging are restored /
    // carried over by key instead of being discarded with the old layout.
    let carryQueued: [string, number][] = [];
    if (staged) {
      this.swapStats.staged++; // ADR-896 diag
      this.refusalBackoff?.clear(); // ADR-896: new layout/budget — refused pages re-evaluate
      for (const [k, pr] of staged.resident) wasResident.set(k, pr);
      carryQueued = staged.queued;
      ph.layout += staged.layoutMs; ph.layoutPack += staged.layoutMs;
      ph.uploadAlloc += staged.alloc; ph.uploadCopies += staged.copies; ph.uploadMips += staged.mips;
      ph.upload += staged.alloc + staged.copies + staged.mips; // active work; slice yields excluded
      const lim = this.limitProblem(); if (lim) { this.uploadErrors.push(lim); console.error("[render] " + lim); this.onError?.({ kind: "limits", message: lim }); }
    } else {
      if (hadTex) this.swapStats.legacy++; else this.swapStats.legacyFirstBuild++; // ADR-896 diag
      this.refusalBackoff?.clear(); // ADR-896: new layout/budget — refused pages re-evaluate
      // Legacy: snapshot residency + queue while the OLD pools/atlases are still live
      // (layout() replaces pools), then settling from the first new texture.
      for (const [k, pr] of this.snapshotResident(bootWarmed)) wasResident.set(k, pr);
      carryQueued = this.snapshotQueued();
      this.settling = true; this.settlingOwner = seq;
      this.gen++; this.queue = []; this.layoutVersion++; this.fallbackCache.clear(); this.lArmCache.clear();
      layout();
      ph.layoutPack += now() - layT1; ph.layout += ph.layoutPack;
      const up = this.upload(list, computeTintRows(), all);
      ph.uploadAlloc += up.alloc; ph.uploadCopies += up.copies; ph.uploadMips += up.mips;
      const lim = this.limitProblem(); if (lim) { this.uploadErrors.push(lim); console.error("[render] " + lim); this.onError?.({ kind: "limits", message: lim }); }
      while ((this.oomFlag || this.gl.getError() === this.gl.OUT_OF_MEMORY) && this.downscale > MIN_ATLAS_DOWNSCALE) {
        this.oomFlag = false;
        // the driver refused the arrays: halve again and re-upload (once per step)
        const msg = `atlas upload out of GPU memory at ${this.gpuMB()} MB (downscale ${this.downscale}); retrying at ${this.downscale / 2}`;
        console.warn("[render] " + msg); this.onError?.({ kind: "oom", message: msg });
        await scaleList(list, 0.5); bail(); this.downscale /= 2; this.coldDownscale = Math.max(MIN_ATLAS_DOWNSCALE / 2, this.coldDownscale / 2); layout(); const up2 = this.upload(list, computeTintRows(), all);
        ph.uploadAlloc += up2.alloc; ph.uploadCopies += up2.copies; ph.uploadMips += up2.mips;
      }
      ph.upload += now() - upT0;
    }
    if (this.oomFlag) { this.oomFlag = false; const msg = `atlas arrays still out of GPU memory at the minimum downscale x${this.downscale}`; this.uploadErrors.push(msg); this.onFault?.("atlas", msg); }
    // ADR-751: the resident pages are on the GPU now; drop the CPU copies (close the decoded ImageBitmaps) instead of
    // holding them in this.atlases until the next rebuild and leaving them to GC. Xbox Edge measured ~1 GB of unclosed
    // decoded bitmaps across the boot rebuilds. Every rebuild decodes fresh from blobs, so nothing reads them again;
    // the sheen mask stays (dripPoint reads its pixels lazily). Dims stay as {width, height} stubs.
    if (this.releaseSources) {
      // ADR-905: retain upload-ready bitmaps for the entry settle (pre-entry only).
      const pendByKey = new Map(pending.map((p) => [p.rt.key, p]));
      const budget = this.textureBudgetMB <= 256 ? 40 * 1048576 : 128 * 1048576; // ADR-906: combined bitmap+blob cap (was 64+64 MiB held through settle)
      // ADR-907: legacy atlases (trim / @2x / side-mismatch) retain too — they were the
      // whole fit-resizes bucket. A trim page at fitK 1 is a canvas (no close()); a
      // dims-only stub has neither close nor getContext and stays excluded.
      const cands = !livePlaySlicing ? list.filter((a) => { const p = pendByKey.get(a.key); return p && p.planW !== undefined && a.img && (typeof (a.img as { close?: unknown }).close === "function" || typeof (a.img as { getContext?: unknown }).getContext === "function"); }) : [];
      const scored = cands.map((a) => { const p = pendByKey.get(a.key)!;
        const bytes = (a.img!.width * a.img!.height + (a.emis ? a.emis.width * a.emis.height : 0) + (Object.values(a.masks) as ImageLike[]).reduce((t, m) => t + m.width * m.height, 0)) * 4;
        const sides = 1 + (p.emis ? 1 : 0) + Object.keys(p.masks).length;
        const sheetPx = Math.max(p.colour.dims ? p.colour.dims.width * p.colour.dims.height : 0, (p.planW ?? a.img!.width) * (p.planH ?? a.img!.height));
        const decodePx = sheetPx * sides;
        // ADR-907 score: work actually saved per retained byte — legacy reuse also skips
        // the fit resize (plan px per image) and a trim atlas skips the trim scan/repack.
        const savedPx = decodePx + (p.legacy && (a.fitK ?? 1) < 1 ? (p.planW! * p.planH!) * sides : 0) + (p.trimEligible ? sheetPx : 0);
        return { a, p, bytes, decodePx, score: savedPx / Math.max(1, bytes) }; }).sort((x, y) => y.score - x.score);
      const keep = new Set<string>(); let keptBytes = 0;
      for (const c of scored) { if (keptBytes + c.bytes > budget) continue; keep.add(c.a.key); keptBytes += c.bytes; }
      for (const [key, r] of [...this.retained]) if (!keep.has(key)) { this.retained.delete(key); freeImage(r.img); freeImage(r.emis); for (const m of Object.keys(r.masks) as MaskName[]) if (m !== "sheen") freeImage(r.masks[m]); }
      for (const a of list) {
        if (keep.has(a.key)) { const p = pendByKey.get(a.key)!; const c = scored.find((x) => x.a === a)!;
          const old = this.retained.get(a.key); // a superseded entry (source changed) frees instead of leaking
          if (old && old.img !== a.img) { freeImage(old.img); freeImage(old.emis); for (const m of Object.keys(old.masks) as MaskName[]) if (m !== "sheen") freeImage(old.masks[m]); }
          // ADR-907: masks copied — sharing a.masks let the stubbing below replace the
          // retained mask bitmaps with dims-only stubs in the retained entry itself.
          this.retained.set(a.key, { colourUrl: p.colourUrl, emisUrl: p.emisUrl, maskUrls: { ...a.maskUrls }, w: a.img!.width, h: a.img!.height, fullW: p.colour.dims?.width ?? p.planW!, fullH: p.colour.dims?.height ?? p.planH!, sideShift: this.sideShift, img: a.img!, emis: a.emis, masks: { ...a.masks }, bytes: c.bytes, decodePx: c.decodePx,
            planW: p.planW!, planH: p.planH!, pickScale: p.pickScale, legacy: p.legacy, ...(a.trim ? { trim: a.trim } : {}), grid: `${a.cols}x${Math.round(a.count / a.cols)}x${a.fw}x${a.fh}x${a.count}` });
          a.img = { width: a.img!.width, height: a.img!.height } as ImageLike;
          if (a.emis) a.emis = { width: a.emis.width, height: a.emis.height } as ImageLike;
          for (const m of Object.keys(a.masks) as MaskName[]) if (m !== "sheen") a.masks[m] = { width: a.masks[m]!.width, height: a.masks[m]!.height } as ImageLike;
        } else releaseAtlasImages(a);
      }
      ph.retainedCount = this.retained.size; ph.retainedBytes = [...this.retained.values()].reduce((t, r) => t + r.bytes, 0);
    }
    list.push(...lazyList);
    // sprite runtime tables (ADR-380: buildSpriteTables — Map lookups, byte-identical to the old list.find loop)
    // ADR-554: cached across rebuilds with an unchanged registry (same object + same atlas-id list)
    const tbT0 = now();
    const sprites = this.cachedSpriteTables(registry, list);
    this.usedMark = new Uint8Array(list.length); this.crispMark = []; this.atlases = list; this.atlasById = new Map(list.map((a) => [a.id, a])); this.sprites = sprites; this.registry = registry; this.headGroup.clear(); this.resolveSway(); this.resolveVariants(); this.resolveRoofs(); this.resolveEnclosures(); this.resolveHands();
    this.uploadTints();
    this.maskPixels.clear();
    this.version++; // ADR-847: bump version as soon as GPU textures & sprite tables swap so live frames drawn during settling rebuild terrain against the new layout
    ph.tables += now() - tbT0;
    // ADR-894 (H4): page-in requests queued/in flight against the old layout carry over by
    // key to the new atlases (request() re-checks pool/budget; resident/restoring pages skip).
    for (const [k, pr] of carryQueued) { const a = list.find((x) => x.key === k); if (a?.lazy && a.lazy.state === 0 && !wasResident.has(k)) this.request(a, pr); }
    // ADR-553: body pages — only the local player's set is resident from the first frame (prio 0: no
    // budget refusal; one slot each, so never evicted). The rest defer to prio-0-on-first-draw
    // (pageReady, sprites.ts) or the ADR-544 drain, which pages first-view bodies in before the
    // overlay lifts. Unset local type (boot: no appearance exists yet) = none eager.
    const g0 = this.gen; const localBodyKeys = this.localBodyType ? bodyPagesForBodyType(registry, this.localBodyType) : new Set<string>();
    const bodies = list.filter((a) => a.lazy && this.poolOfA(a)?.cls === "body" && localBodyKeys.has(a.key));
    bail();
    const bdT0 = now();
    await this.driveRestore(Promise.all(bodies.map(async (a) => { a.lazy!.prio = 0; a.lazy!.state = 1; try { await this.pageIn(a, g0); } catch (e) { reportRenderError(`body page-in ${a.key}`, e, true); } if ((a.lazy!.state as number) !== 2) { a.lazy!.state = 0; const m = `body page ${a.key} not resident`; if (this.uploadErrors.length < 32) this.uploadErrors.push(m); } })));
    bail();
    ph.bodies += now() - bdT0;
    // ADR-553: bodyPages is the eager count at this rebuild (landed state 2), not the pool size.
    this.eagerBodyPages = bodies.filter((a) => a.lazy!.state === 2).length;
    ph.bodyPages = this.eagerBodyPages;
    // previously resident pages (closest first) back in before drawing resumes: no undressed / missing-art frames
    const back = list.filter((a) => a.lazy && a.lazy.state === 0 && wasResident.has(a.key) && this.poolOfA(a)).sort((x, y) => wasResident.get(x.key)! - wasResident.get(y.key)!);
    bail();
    const rsT0 = now();
    await this.driveRestore(Promise.all(back.map(async (a) => { const pr = wasResident.get(a.key)!; a.lazy!.prio = pr; if (!this.poolOn(this.poolOfA(a)!, pr)) return; a.lazy!.state = 1; try { await this.pageIn(a, g0); } catch { /* re-requested by pageReady */ } if ((a.lazy!.state as number) !== 2) a.lazy!.state = 0; })));
    bail();
    ph.restore += now() - rsT0; ph.restorePages = back.length; ph.restoreRefused = back.filter((a) => (a.lazy!.state as number) !== 2).length; // ADR-907/909: restore interior (pages restored / refused)
    // ADR-651: background warm — every deferred/zombie page is requested at background prios
    // (below the interactive distance prios, so real view traffic always pre-empts: request()
    // re-prioritizes a queued page when a nearer draw asks for it). Order: door/gate swings (a
    // tier-2 door can stand in the next room of a deep ruin) -> zombie sheets (nightfall is
    // minutes away) -> riding poses (a tamed, saddled mount is the furthest event of all).
    // ADR-797: the warm no longer floods the queue at rebuild end — the pages wait in a backlog
    // (warmPending) and releaseWarm() trickles them into the queue only while no stream page is
    // queued or in flight, so a rebuild mid-play (re-tier) cannot park 100+ cold pages in the
    // queue and the resize chain ahead of the art the player is walking into. Pages restored
    // above are state 2 and skipped by request(); on the boot rebuild this is the whole set.
    this.warmPending = this.deferLateSheets && list.some((a) => a.lazy && a.lazy.state === 0 && (this.poolOfA(a)?.cls === "deferred" || this.poolOfA(a)?.cls === "zombie"));
    this.releaseWarm();
    // ADR-548: cold-atlas bytes (not ms — see rebuildTimings). bodyPages was set by the eager
    // body step above (ADR-553: landed eager pages, not the pool size).
    ph.coldAtlasBytes = this.coldAtlasBytes();
    // ADR-557: resize chain-wait vs run over the whole rebuild (all sliced() resizes since rzStats0).
    ph.resizeChainWait = resizeStats.waitMs - rzStats0.waitMs;
    ph.resizeChainRun = resizeStats.runMs - rzStats0.runMs;
    this.held = held;
    for (const [k, u] of prevHeld) this.assets.release(k, u);
    this.rebuildTimings = { ...ph };
    } finally { if (this.settlingOwner === seq) { this.settling = false; this.settlingOwner = 0; } }
  }
  /** True while a rebuild has replaced the GPU arrays but not yet restored the pages that were resident before it
   *  (IsoRenderer skips drawing, so the last presented frame stays on screen instead of a flash of missing art). */
  settling = false;
  /** ADR-894: rebuild generation — a newer rebuild supersedes an older one still staging its swap. */
  private rebuildSeq = 0;
  /** ADR-894: owners (rebuild seq) of the settling / planning / staging flags — only the
   *  owning build may clear them, so an older build's unwind can never clear a newer one's. */
  private settlingOwner = 0; private planningOwner = 0; private swapStagingOwner = 0;
  /** ADR-894: a staged swap upload is in flight (session-only). Page-ins are NOT frozen:
   *  they keep landing in the old arrays (rebinding per upload chunk, like the staged
   *  copies) and the swap-time residency snapshot restores them into the new layout. */
  private swapStaging = false;
  /** ADR-220: a rebuild is planning its new layout; the live pools still serve the renderer and are not planner input. */
  private planningRebuild = false;
  /** Lazy pages resident right now (key -> prio), for restore after a swap. Read against the
   *  CURRENT (old) pools/atlases — call before the swap/layout replaces them. */
  private snapshotResident(bootWarmed: ReadonlySet<string>): Map<string, number> {
    const m = new Map<string, number>();
    for (const a of this.atlases) if (a.lazy?.state === 2) { const p = this.poolOfA(a); const pr = p?.lru.has(a.key) ? p.lru.prioOf(a.key) : (a.lazy.prio ?? Infinity); if (p && (p.cls === "deferred" || p.cls === "zombie") && pr >= 48) continue; if (bootWarmed.has(a.key)) continue; m.set(a.key, pr); }
    return m;
  }
  /** Page-in requests queued or in flight against the current layout (key -> prio), to carry
   *  over a swap by key instead of discarding them with the old queue. */
  private snapshotQueued(): [string, number][] {
    const m = new Map<string, number>();
    for (const a of this.queue) if (a.lazy) m.set(a.key, a.lazy.prio ?? Infinity);
    for (const a of this.atlases) if (a.lazy?.state === 1 && !m.has(a.key)) m.set(a.key, a.lazy.prio ?? Infinity);
    return [...m];
  }
  /** ADR-894 (B4): behind the loading overlay there may be no rendered frames, so beginFrame
   *  never releases page-ins parked at the upload turn. Drive the same bookkeeping tick the
   *  warm-up windows use while a restore is pending. In live play frames do this (and the
   *  restore stays budgeted), so the tick stays out of the way. */
  private lastBeginFrameMs = 0;
  private async driveRestore<T>(p: Promise<T>): Promise<T> {
    let done = false; void p.then(() => { done = true; }, () => { done = true; });
    while (!done) {
      // Tick behind the overlay, and also if frames have stopped (menu/paused after live
      // play) — a restore must never park forever waiting for a beginFrame that is not
      // coming. With frames running, beginFrame owns the budget and this stays out.
      if (!livePlaySlicing || this.loadingBoost || now() - this.lastBeginFrameMs > 100) this.uploadTick();
      await Promise.race([p.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 16))]);
    }
    return p;
  }

  /** ADR-251 diagnostics: approximate MB held by one pool's layers. */
  private poolMB(p: Pool): number { return Math.round(this.poolAllocBytes([p]) / 1048576 * 10) / 10; } // ADR-900: measured per storage class
  private gpuMB(): number { return Math.round(this.gpuBytes / 1048576); }
  /** Estimated bytes of the atlas arrays for a packing (colour + emissive + present masks, full mip chains). */
  private estimate(list: AtlasRT[]): number {
    return this.layerBytes(list) * this.layers;
  }
  /** ADR-512: bytes upload() allocates for a packed resident list: RGBA8 colour layers + the side layers of each side
   *  array's window (ADR-510: emissive / sheen / sway / tint mask only store the layers whose atlases carry them). */
  private residentBytes(packed: readonly AtlasRT[]): number {
    const S = this.layerSize, h = Math.max(1, S >> this.sideShift);
    const has = (m: "emis" | MaskName) => packed.filter((a) => (m === "emis" ? !!a.emis : !!a.masks[m])).map((a) => a.layer);
    const side = (["emis", "sheen", "sway", "tintmask"] as const).reduce((t, m) => t + sideWindow(has(m)).count, 0);
    return this.layers * rgbaBytes(S, S, true) + side * rgbaBytes(h, h, true);
  }
  /** Planner estimate: like estimate() but charging the shelf layer count (see shelfLayers). */
  private planEstimate(list: AtlasRT[]): number { return this.layerBytes(list) * this.planLayers; }
  /** Arrays allocated for a list (colour + emissive + masks present; pool pages add a tint mask array). */
  private arrayCount(list: AtlasRT[], poolTint = this.pools.some((p) => p.tint), poolEmis = this.pools.some((p) => p.emis)): number {
    return 1 + (poolEmis || list.some((a) => a.emis) ? 1 : 0) + (["sheen", "sway"] as const).filter((m) => list.some((a) => a.masks[m])).length + (poolTint || list.some((a) => a.masks.tintmask) ? 1 : 0);
  }
  /** Bytes of one layer across every allocated array, full mip chain included. */
  private layerBytes(list: AtlasRT[], poolTint?: boolean, poolEmis?: boolean): number { const h = Math.max(1, this.layerSize >> this.sideShift); return rgbaBytes(this.layerSize, this.layerSize, true) + rgbaBytes(h, h, true) * (this.arrayCount(list, poolTint, poolEmis) - 1); }
  /** One streamed-pool layer: like layerBytes, but the colour layer is block-compressed (1 B/texel, <= OWN_MAX_LEVELS
   *  levels) when a KTX2 target exists, which is how planOwn stores the tail (RGBA fallback is the rare case). */
  private poolLayerBytes(list: AtlasRT[], poolTint?: boolean, poolEmis?: boolean): number {
    if (!this.ktx2Target) return this.layerBytes(list, poolTint, poolEmis);
    const S = this.layerSize; let c = 0; for (let l = 0, w = S; l < OWN_MAX_LEVELS; l++, w = Math.max(1, w >> 1)) c += blockBytes(w, w);
    return this.layerBytes(list, poolTint, poolEmis) - rgbaBytes(S, S, true) + c;
  }
  private poolGeom(lazy: AtlasRT[], k: number): { sw: number; sh: number; pw: number; ph: number; cols: number; perLayer: number } {
    const S = this.layerSize; const w1 = Math.max(...lazy.map((a) => a.lazy!.w1)), h1 = Math.max(...lazy.map((a) => a.lazy!.h1));
    // slots on 4px boundaries: compressed (KTX2 4x4-block) page uploads need block-aligned offsets once a layer holds >1 page
    const al4 = (v: number) => Math.ceil(v / 4) * 4;
    const sw = al4(Math.max(1, Math.ceil(w1 * k))), sh = al4(Math.max(1, Math.ceil(h1 * k)));
    // slot pitch on 16px: mip l of a compressed page lands at (px >> l, py >> l), block-aligned for l <= 2 (OWN_MAX_LEVELS);
    // the last slot of a row/column needs no gap after it (1020px sheets: pitch 1024 -> 2x2 per 2048 layer)
    // ADR-251: a power-of-two page that tiles the layer exactly (1024 in 2048) needs no gap: its mips never share a texel
    // with a neighbour, and the sprite shader clamps bilinear taps inside the frame rect (rectClamp). With the gap a
    // 1024 stream page took a whole 2048 layer (one slot instead of four)
    const tiles = (v: number) => v >= 16 && (v & (v - 1)) === 0 && S % v === 0;
    const al16 = (v: number) => Math.ceil(v / 16) * 16; const pw = tiles(sw) ? sw : al16(sw + POOL_GAP), ph = tiles(sh) ? sh : al16(sh + POOL_GAP);
    const cols = S >= sw ? Math.floor((S - sw) / pw) + 1 : 0, rows = S >= sh ? Math.floor((S - sh) / ph) + 1 : 0;
    return { sw, sh, pw, ph, cols, perLayer: cols * rows };
  }
  /** Pool scales to try, best first: the 2x page (when the quality tier asks for it), 1x, 0.5, 0.25 (low-end layer size shrinks these too). */
  private poolScales(lazy: AtlasRT[]): number[] {
    // bodies: resident (see rebuild); @2x when the quality tier asks for it and every body has the @2x colour + tint mask
    // KTX2 (1760x1680 fits a layer; planPool's cap rule takes 2x only when it leaves half the free layers), else 1x
    if (lazy.length && (this.bodyPageKeys?.has(lazy[0]!.key) || isBodyAtlasKey(lazy[0]!.key))) {
      // Magnified characters (footprint > 1 device px per 1x texel: desktop default zoom, phones, zoom-in) also take the
      // @2x pages on any preset, so a close-up doll samples 2x art instead of magnifying 1x texels.
      // ADR-919: on phoneMemory (256 MB budget), wearables already run at 1x; keeping body at 2x
      // consumed 3 RGBA8 layers (37.7 MB) and forced enforcePhoneBudget to starve bld (1 slot) and
      // zombie (2 slots), driving 98k streaming misses. At 1x all 3 body sheets pack into 1 layer
      // (4 slots = 12.6 MB), reclaiming ~25 MB for bld/zombie pools while matching wear 1x resolution.
      const b2 = !this.phoneMemory && (this.pageScale >= 2 || this.charFootprint > 1) && lazy.every((a) => { const p2 = a.source.pages?.find((q) => q.scale === 2); return !!p2 && (!!p2.ktx2 || this.palettePools) && (!!p2.masksKtx2?.tintmask || !!a.source.masks?.tintmask); });
      return (b2 ? [2, 1] : [1]).filter((k) => this.poolGeom(lazy, k).perLayer > 0);
    }
    // vehicles: 2x when any sheet has a 2x page (1x-only sheets are stored at 1x in their 2x slot, a.scale = 1)
    const two = (a: AtlasRT) => a.source.pages?.some((p) => p.scale === 2);
    const wearPool2 = lazy.length > 0 && lazy.every((a) => a.lazy?.pool === 0 || a.lazy?.pool === 5);
    // wear / deferred doll pages: @2x whenever the doll is magnified (footprint > 1), on any preset
    const has2 = (this.pageScale >= 2 || (wearPool2 && this.charFootprint > 1)) && (lazy.length && /^veh_/.test(lazy[0]!.key) ? lazy.some(two) : lazy.every(two));
    return (has2 ? [2, 1, 0.5, 0.25] : [1, 0.5, 0.25]).filter((k) => this.poolGeom(lazy, k).perLayer > 0);
  }
  /**
   * ADR-900: the storage class planOwn will give a pool with these atlases — the single
   * source both the planner charge and planOwn's outcome derive from. Palette character
   * pools first; an explicit shared split (PNG-only pages) and lossless character pools
   * live in the main RGBA array; an all-KTX2 pool at a pow2 scale compresses in the tail;
   * anything else (mixed poison pool, no KTX2 target, non-pow2 scale) is RGBA own tail.
   */
  private poolStorage(cls: PoolClass, lazy: AtlasRT[], k: number, shared = false): PoolStorage {
    if (this.palettePools && this.paletteCapable() && PALETTE_POOL_BPI[cls] !== undefined) return "palette";
    if (shared || (losslessCharPools(this.textureBudgetMB) && CHAR_POOL_CLS.has(cls))) return "shared";
    const pow2 = k <= 2 && Number.isInteger(Math.log2(k));
    return this.ktx2Target !== null && pow2 && lazy.every((a) => !!a.source.ktx2) ? "comp" : "rgbaOwn";
  }
  /** ADR-900: colour bytes of one layer of a pool in the given storage class (sides excluded). */
  private poolColourLayerBytes(storage: PoolStorage, cls: PoolClass, lazy: AtlasRT[] | undefined, k: number, geom?: { pw: number; ph: number; perLayer: number }): number {
    const S = this.layerSize;
    if (storage === "palette") {
      const g = geom ?? this.poolGeom(lazy!, k);
      return g.perLayer * this.paletteSlotBytesGeom(g.pw, g.ph, PALETTE_POOL_BPI[cls]!);
    }
    if (storage === "shared") return rgbaBytes(S, S, true);
    const levels = this.streamPets || lazy?.some((a) => PET_SHEET_RE.test(a.key)) ? OWN_MAX_LEVELS : this.ownLevelsFor([{ cls, k } as Pool]);
    let c = 0; for (let l = 0, w = S; l < levels; l++, w = Math.max(1, w >> 1)) c += storage === "comp" ? blockBytes(w, w) : w * w * 4;
    return c;
  }
  /** Budget held back for the pool before the resident art is downscaled: minSlots at the smallest workable scale. */
  private poolReserveBytes(lazy: AtlasRT[], minSlots: number, resident: AtlasRT[], k?: number, cls?: PoolClass, shared = false): number {
    void resident;
    const ks = this.poolScales(lazy); if (!ks.length) return 0;
    const kk = k !== undefined && ks.includes(k) ? k : ks.includes(0.5) ? 0.5 : ks[ks.length - 1]!; const g = this.poolGeom(lazy, kk);
    return Math.ceil(minSlots / g.perLayer) * this.poolLayerCost(lazy, kk, cls, shared);
  }
  /**
   * ADR-512/900: what upload() really allocates for one layer of a streamed pool, per storage
   * class (poolStorage): palette index+palette+MID at slot pitch, shared main-array RGBA8
   * full mips, compressed tail block bytes at the levels planOwn allocates, or RGBA own-tail
   * bytes at those levels — plus only the side layers the pool carries (tint mask / emissive
   * at layerSize >> sideShift). ADR-512 removed the phantom side arrays; ADR-900 removes the
   * compressed-price assumption: the old model charged every tail pool at compressed prices
   * while one PNG-only atlas flipped the whole tail to RGBA8 (21 MB/layer), so the phone
   * plan allocated ~518 MB against a 256 MB budget. Planner charge now equals the upload
   * allocation for every class, poison included.
   */
  private poolLayerCost(lazy: AtlasRT[], k: number, clsIn?: PoolClass, shared = false): number {
    const S = this.layerSize, side1 = rgbaBytes(Math.max(1, S >> this.sideShift), Math.max(1, S >> this.sideShift), true);
    const pool = lazy[0]?.lazy?.pool; const cls: PoolClass = clsIn ?? (pool === 0 ? "wear" : pool === 1 ? "veh" : pool === 3 ? "body" : pool === 4 ? "stream" : pool === 5 ? "deferred" : "bld");
    const tint = lazy.some((a) => a.source.masks?.tintmask), emis = cls !== "wear" && lazy.some((a) => a.source.emissiveUrl);
    const storage = this.poolStorage(cls, lazy, k, shared);
    return this.poolColourLayerBytes(storage, cls, lazy, k) + side1 * ((tint ? 1 : 0) + (emis ? 1 : 0));
  }
  /** ADR-900: planner layer cost of an already-planned pool (its charged storage class). */
  private plannedPoolLayerCost(p: Pool): number {
    const S = this.layerSize, side1 = rgbaBytes(Math.max(1, S >> this.sideShift), Math.max(1, S >> this.sideShift), true);
    const storage = p.storage ?? (p.shared ? "shared" : "comp");
    return this.poolColourLayerBytes(storage, p.cls, undefined, p.k, p) + side1 * ((p.tint ? 1 : 0) + (p.emis ? 1 : 0));
  }
  /**
   * Choose pool scale + layer count from the budget left after the packed resident layers (and earlier pools); appends
   * the pool layers. `cap`: never more layers than minSlots needs (vehicles: a small working set, refcounted per
   * vehicle; the 2x page only when that still leaves half the free layers).
   */
  private planPool(lazy: AtlasRT[], minSlots: number, resident: AtlasRT[], cls: PoolClass = "wear", cap = false, share = 1, holdBytes = 0, shared = false): void {
    if (!lazy.length) return;
    const tint = lazy.some((a) => a.source.masks?.tintmask), emis = cls !== "wear" && lazy.some((a) => a.source.emissiveUrl);
    const anyTint = tint || this.pools.some((p) => p.tint), anyEmis = emis || this.pools.some((p) => p.emis);
    const budget = this.textureBudgetMB * 1048576 + this.planningReinvestBytes; const poolL = this.pools.reduce((t, p) => t + p.layers, 0); // ADR-900 reinvest
    const resL = this.layers - poolL; // ADR-251: the real packed layer count (pack() ran just before; the shelf estimate planLayers left ~2 layers idle on Xbox)
    // ADR-510: charge what upload() allocates. Resident layers: RGBA8 colour + the side layers their windows hold (side
    // arrays only store the layers that carry them). Pool layers: colour (compressed own array at the levels planOwn
    // allocates, or RGBA8) + only the side arrays the pool carries (tint mask / emissive). The old model charged every
    // side array for every layer (pool layers ~11 MB each where ~5-7 MB was allocated), which starved the visible pools.
    // ADR-251: lossless character pools live in the main RGBA8 array (ADR-220), so their colour is RGBA8, not the
    // compressed tail (charging the tail cost let wear coverAll take ~27 layers = 1.1 GB on a 1 GB budget); `holdBytes`
    // is the 1x working set of the visible pools planned after this one (bld / veh / stream), which wear must leave free
    const S = this.layerSize, side1 = rgbaBytes(Math.max(1, S >> this.sideShift), Math.max(1, S >> this.sideShift), true), rgba = rgbaBytes(S, S, true);
    const resSide = (["emis", "sheen", "sway", "tintmask"] as const).reduce((t, m) => t + sideWindow(resident.filter((a) => (m === "emis" ? a.emis : a.masks[m])).map((a) => a.layer)).count, 0);
    // ADR-900: charge each pool at its real storage class (palette/shared/comp/rgbaOwn) —
    // the old single compressed colour price is what let the plan overshoot ~2x on device.
    const lcost = this.poolLayerCost(lazy, cls === "wear" ? this.wearScale() : 1, cls, shared);
    const used = this.pools.reduce((t, p) => t + p.layers * this.plannedPoolLayerCost(p), 0);
    let freeLayers = Math.max(0, Math.min(this.maxLayers - this.layers, Math.floor((budget - resL * rgba - resSide * side1 - used - holdBytes) / lcost)));
    if (cls === "wear") {
      const wearUsed = this.pools.reduce((t, p) => t + (p.cls === "wear" ? p.layers * this.plannedPoolLayerCost(p) : 0), 0);
      freeLayers = Math.max(0, Math.min(freeLayers, Math.floor((budget * WEAR_BUDGET_SHARE * (share + (wearUsed > 0 ? 1 - share : 0)) - wearUsed) / lcost)));
    }
    const sh = this.sideShift; const slotBytes = (g: { sw: number; sh: number }) => rgbaBytes(g.sw, g.sh, true) + rgbaBytes(Math.max(1, g.sw >> sh), Math.max(1, g.sh >> sh), true) * ((tint ? 1 : 0) + (emis ? 1 : 0)); // side arrays at layerSize >> sideShift
    const mk = (k: number, g: ReturnType<AtlasManager["poolGeom"]>, layers: number): Pool => ({ k, ...g, first: this.layers, layers, lru: new PageLRU<string>(layers * g.perLayer, POOL_PROTECT_FRAMES), slotBytes: slotBytes(g), tint, emis, cls, ...(shared ? { shared: true } : {}), storage: this.poolStorage(cls, lazy, k, shared) });
    let pick: Pool | null = null;
    if (cap) {
      const scales = this.poolScales(lazy);
      for (const k of scales) {
        const g = this.poolGeom(lazy, k); const layers = Math.ceil(minSlots / g.perLayer);
        const room = k > 1 ? Math.floor(freeLayers / 2) : freeLayers;
        // ADR-251: a visible stream pool keeps full res with fewer slots (LRU) down to STREAM_FLOOR_SLOTS before it blurs
        if (layers > room) {
          // ADR-449: a visible pool keeps full res with fewer slots (LRU pages the rest) down to the stream floor
          // before it blurs as a whole: vehicles / building tiers used to drop to 0.5x/0.25x when the free layers
          // ran short, so every vehicle on screen went soft at once. Stream already had this floor; veh/bld take
          // it at 1x only (a 2x slot would waste a double-size layer on a 1x sheet, a 0.5x floor would lock the blur in).
          // ADR-651: the deferred pool takes the floor only at its SMALLEST scale — cold art prefers
          // every page resident at low scale over a few pages at 1x (a missing ride sheet draws
          // nothing; a quarter-scale one draws exactly what the resident pack's cold tier drew).
          if (room > 0 && room * g.perLayer >= Math.min(minSlots, STREAM_FLOOR_SLOTS) && (cls === "stream" || (k === 1 && (cls === "veh" || cls === "bld" || cls === "body" || cls === "zombie")) || (cls === "deferred" && k === scales[scales.length - 1]))) { pick = mk(k, g, room); break; } // ADR-605: the v2 body pool keeps the 1x floor too — fewer slots, never a blurred body; ADR-797: the zombie pool takes the same 1x floor (fewer slots, never blurred creatures)
          continue;
        }
        pick = mk(k, g, layers); break;
      }
    } else {
      // Character wearables are never planned below 1x: a downscaled wear pool is what made mobile characters blurry
      // blobs (0.25x, 12 slots). Memory pressure is met by fewer slots (distance-priority eviction), not by blur.
      const wk = this.wearScale(); const ks = this.poolScales(lazy).filter((k) => cls !== "wear" || k >= wk);
      // 1) the best scale whose pool holds every streamed page (no misses at all), 2) else the best scale holding minSlots
      if (this.poolPolicy.coverAll) for (const k of ks) {
        const g = this.poolGeom(lazy, k); const layers = Math.ceil(lazy.length / g.perLayer);
        if (layers > freeLayers) continue;
        pick = mk(k, g, layers); break;
      }
      if (!pick) for (const k of ks) {
        const g = this.poolGeom(lazy, k);
        const layers = Math.min(freeLayers, Math.ceil(lazy.length / g.perLayer));
        if (layers <= 0) continue;
        pick = mk(k, g, layers); if (pick.lru.capacity >= minSlots) break;
      }
      if (cls === "wear" && (!pick || pick.lru.capacity < minSlots)) {
        // 1x wear pool holding minSlots even over budget (reported by vramStats.withinBudget) - the local player and
        // nearby characters must always be fully dressed at full res
        // ADR-251: the floor is what the wear cap holds at 1x, never below one dressed character (WEAR_FLOOR_SLOTS)
        const k1 = ks.includes(wk) ? wk : 1; const g = this.poolGeom(lazy, k1); const fit = Math.max(freeLayers, 0) * g.perLayer;
        const n = Math.min(minSlots, lazy.length, Math.max(Math.ceil(WEAR_FLOOR_SLOTS * share), Math.min(fit, Math.ceil((this.textureBudgetMB <= 256 ? WEAR_1X_SLOTS_LOWMEM : WEAR_1X_SLOTS_DESKTOP) * share))));
        if (!pick || pick.k < wk || pick.lru.capacity < n) pick = mk(k1, g, Math.max(1, Math.ceil(n / g.perLayer)));
      }
    }
    if (!pick && freeLayers <= 0) {
      // no budget left at all: one layer (over budget is reported by vramStats.withinBudget), at the LARGEST scale (<= 1x)
      // whose layer still holds the pool's working set. ADR-503: this branch used to take the smallest scale, so on the
      // 256 MB phone budget the building-tier, roof and stream pools each got one layer at 0.25x — the walls, floors,
      // doors and rustic furniture inside every ruin drawn from quarter-res pages (16 device px per texel on a 2.6 DPR
      // phone). One layer costs the same bytes at any scale; at 0.5x it still holds every tier page / the stream minSlots.
      const ks = this.poolScales(lazy); if (!ks.length) return;
      const want = Math.max(1, Math.min(minSlots, lazy.length));
      const k = ks.find((x) => x <= 1 && this.poolGeom(lazy, x).perLayer >= want) ?? ks[ks.length - 1]!;
      pick = mk(k, this.poolGeom(lazy, k), 1);
    }
    if (!pick) return;
    const idx = this.pools.length; this.pools.push(pick); this.layers += pick.layers;
    for (const a of lazy) { a.scale = pick.k; a.lazy!.state = 0; a.lazy!.pool = idx; a.layer = -1; }
  }
  /**
   * Hot/cold budget fit. Hot atlases (terrain, bodies, common props, UI, recently used) keep the largest scale; cold ones
   * (rare variants, distant LODs, one-shot fx, unreferenced) are shrunk first. Tries (hot, cold) best-first: hot 1 with cold
   * 1..MIN, then hot 0.5 with cold 0.5..MIN, ... Atlases larger than a layer are always shrunk.
   */
  /**
   * ADR-558: the fitBudget SEARCH only (dims-only: reads img.width/height, never pixels). Split out
   * of fitBudget so rebuild can run it on IHDR dims BEFORE decoding, then decode each demoted image
   * once at the chosen scale. Records the per-atlas choice on a.fitK and the tier globals
   * (downscale / coldDownscale / pinnedKeys / fitInfo) exactly as the combined fitBudget did.
   */
  private async planFit(list: AtlasRT[], reserveBytes = 0, keepBytes = 0, floorBytes = 0): Promise<{ search: number; cacheHit: boolean }> {
    this.plannedUsedEmpty = this.recentlyUsed.size === 0; // ADR-899: see liftKind
    const s0 = now(); // ADR-548: trial packings are the search; the final scaleList resizes are timed separately
    const S = this.layerSize; const full = this.textureBudgetMB * 1048576;
    this.classify(list);
    for (const a of list) if (a.cold && ((VISIBLE_PIN_RE.test(a.key) && this.groundPinOk(a.key)) || BASE_PIN_RE.test(a.key))) a.cold = false; // ADR-251: furniture / drawn-season gt never go cold (they are what the camera sits on)
    const cap = (a: AtlasRT) => { let d = 1; const t = Math.max(a.img!.width, a.img!.height) / S; while (d > 1 / Math.max(1, t)) d /= 2; return d; };
    const caps = list.map(cap);
    // ADR-237: hot creature/character/zombie sheets (drawn recently; before anything was drawn every one but the 62 small
    // resident creature sheets, which follow once drawn via retier) stay x1 while
    // the rest of the hot tier is halved - tried first at every hot scale, dropped only when even that does not fit
    const visPin = list.map((a) => !a.cold && VISIBLE_PIN_RE.test(a.key) && this.groundPinOk(a.key));
    // ADR-438: the small core pin set (berry bushes, trees, plant sheets, zombies). Like visPin it never
    // depends on recentlyUsed: these are world art, drawn whenever the player is in the world. The core
    // set joins BOTH bigger tiers (a pin=2 win must not leave the bushes/trees/zombies behind) and is
    // also tried alone as pin=3 when the bigger tiers do not fit.
    const corePin = list.map((a) => !a.cold && CORE_PIN_RE.test(a.key));
    // ADR-512: base-building sheets (trim-repacked) join every pin tier, and with the core set form tier 4, tried before core alone
    const basePin = list.map((a) => !a.cold && BASE_PIN_RE.test(a.key) && a.scale === 1); // 1x page only: a pinned @2x page would be stored at 2x
    // ADR-512: tier 4 tries the whole base set, then smaller subsets (BASE_PIN_SUBSETS: doors / windows / beds first)
    const baseSub = (re: RegExp) => list.map((a, i) => corePin[i]! || (basePin[i]! && re.test(a.key)));
    let baseCorePin = baseSub(BASE_PIN_RE);
    const pinned = list.map((a, i) => visPin[i]! || corePin[i]! || basePin[i]! || (!a.cold && FIDELITY_ATLAS_RE.test(a.key) && (this.recentlyUsed.size ? this.recentlyUsed.has(a.key) : !RESIDENT_CREATURE_RE.test(a.key))));
    const visCorePin = list.map((_, i) => visPin[i]! || corePin[i]! || basePin[i]!);
    // ADR-573: pin tier 5 = core + base + every creature sheet, judged PACKED like tiers 3/4. Computed ONCE as a
    // stable array: the tier-4 subset loop below reassigns baseCorePin, and tier 5 must not shrink with it.
    const creaturePin = list.map((a) => !a.cold && CREATURE_PIN_RE.test(a.key));
    const creatureTierPin = list.map((_, i) => corePin[i]! || basePin[i]! || creaturePin[i]!);
    // ADR-584: at phone-class budgets (>= 256 MB) creature sheets are full-res BY CONSTRUCTION, not
    // by winning a pin tier. ADR-573's tier 5 was validated on a 148-atlas subset; against the real
    // boot registry (~378 resident atlases + the real pool reserve) it silently lost, every creature
    // sheet landed at the halved hot scale, and ADR-574's re-tier re-ran the same losing plan.
    // Measured on the real registry: creatures at 1.0 mixed into the winning (0.5, 0.125) pack cost
    // the same 6 layers the phone already spends, so no other family pays for the guarantee.
    // Below 256 MB the tier contest still applies (a 128 MB device cannot carry the creature set at 1x).
    const creatureGuaranteed = this.textureBudgetMB >= 256;
    // ADR-605: character + zombie sheets get the same by-construction guarantee at the same budget: measured on
    // the real registry they all planned at 0.25 through the tier contest (the player blurry when zoomed in).
    // ADR-710: the char guarantee is unconditional — a phone whose capability probe lands at the 128/160 MB
    // budget (capableMobile false / lowmem) fell outside ADR-605 and its zombie sheets planned through the
    // tier contest again, reading blurry on screen. The char set is a dozen small sheets (~20 MB at 1x),
    // unlike the 80-sheet creature set, so every budget can carry it; the creature guarantee stays >= 256.
    const charPin = list.map((a) => !a.cold && CHAR_PIN_RE.test(a.key));
    const charGuaranteed = true;
    let pin = 0; // 2 = creature + visible + core pins, 1 = ADR-251 visible + ADR-438 core pins, 5 = ADR-573 core + base + creature pins, 4 = ADR-512 base + core pins, 3 = ADR-438 core pins only, 0 = none
    const pinSet = (): boolean[] | null => pin === 2 ? pinned : pin === 1 ? visCorePin : pin === 5 ? creatureTierPin : pin === 4 ? baseCorePin : pin === 3 ? corePin : null;
    const scaleOf = (i: number, h: number, c: number): number => { const a = list[i]!; const p = (pinSet()?.[i] ?? false) || (creatureGuaranteed && creaturePin[i]!) || (charGuaranteed && charPin[i]!); return Math.min(caps[i]!, a.cold ? c : p ? 1 : h); };
    const dims = (h: number, c: number) => list.map((a, i) => { const k = scaleOf(i, h, c); return { ...a, img: { width: Math.max(1, Math.floor(a.img!.width * k)), height: Math.max(1, Math.floor(a.img!.height * k)) } as ImageLike }; });
    // ADR-901: persisted fit plan. The search cost 10.752 s of the phone's warm boot and
    // is a pure function of (budget, layerSize, reserve/keep/floor, ground seasons,
    // drawn set, per-atlas key/dims/count/scale/cold/side flags) — all fingerprinted
    // here. A hit replays the identical (h, c, pin, demoted cold set, pinned set) and
    // packs once; any input change misses and searches exactly as before.
    // ADR-907: fingerprint the drawn set CANONICALLY. planFit reads recentlyUsed only via
    // classify (already in the cold flag), the fidelity pin, idle demotion eligibility and
    // empty-vs-not — a drawn sheet that is none of those (pinned ground/furniture/core, or
    // a key outside the resident list) cannot change the outcome, but the old whole-set
    // fingerprint missed the persisted plan whenever entry drew one more such sheet.
    const drawnRelevant = list.map((a, i) => !a.cold && this.recentlyUsed.has(a.key) && (FIDELITY_ATLAS_RE.test(a.key) || !(visPin[i] || basePin[i] || corePin[i] || CRISP_ATLAS_RE.test(a.key))) ? 1 : 0);
    const planFp = hashPlanFingerprint(JSON.stringify([this.textureBudgetMB, S, reserveBytes, keepBytes, floorBytes,
      this.groundPinSeason, this.groundPinSeason2 ?? "", this.recentlyUsed.size ? 1 : 0,
      list.map((a, i) => [a.key, a.img!.width, a.img!.height, a.count, a.scale, a.cold ? 1 : 0, a.emis ? 1 : 0,
        a.masks.sheen ? 1 : 0, a.masks.sway ? 1 : 0, a.masks.tintmask ? 1 : 0, drawnRelevant[i]])]));
    const store901 = planStore();
    if (store901) {
      try {
        const cached = planCacheEntries(store901.getItem(PLAN_CACHE_KEY)).find((e) => e.fp === planFp) ?? null;
        // ADR-907: a pin=4 entry without its winning base subset (pre-907 entries) cannot
        // replay exactly — scaleOf would pin the FULL base set — so it misses and searches.
        if (cached && cached.fp === planFp && typeof cached.h === "number" && typeof cached.c === "number" && (cached.pin !== 4 || typeof cached.baseSub === "number")) {
          planCacheStats.hits++;
          const coldSet = new Set(cached.coldKeys ?? []);
          for (const a of list) if (coldSet.has(a.key)) a.cold = true;
          pin = cached.pin ?? 0;
          if (pin === 4) baseCorePin = baseSub(BASE_PIN_SUBSETS[cached.baseSub!] ?? BASE_PIN_RE); // ADR-907: replay the winning subset, not the full base set
          this.downscale = cached.h; this.coldDownscale = cached.c;
          this.pinnedKeys = new Set(cached.pinnedKeys ?? []);
          const keptReserve901 = cached.keptReserve ?? reserveBytes;
          this.fitInfo = { reserveMB: Math.round(keptReserve901 / 1048576), reserveWantedMB: Math.round(reserveBytes / 1048576),
            demoted: cached.demoted ?? 0, pinned: [...this.pinnedKeys], keepMB: Math.round(keepBytes / 1048576), floorMB: Math.round(floorBytes / 1048576) };
          await yieldStartupSlice(); this.pack(dims(cached.h, cached.c));
          list.forEach((a, i) => { a.fitK = scaleOf(i, cached.h!, cached.c!); });
          return { search: now() - s0, cacheHit: true };
        }
        planCacheStats.misses++;
      } catch { planCacheStats.misses++; }
    }
    // ADR-920: exact O(N) pixel-area lower bound on packed layer count. MaxRects can never pack
    // atlases into fewer layers than ceil(sum(w*h) / S^2), so any (h, c) whose lower-bound bytes
    // already exceed budget is mathematically impossible to fit — skip yield + pack completely.
    const minLayersFor = (d: AtlasRT[]): number => {
      let area = 0;
      for (let i = 0; i < d.length; i++) { const im = d[i]!.img!; area += im.width * im.height; }
      return Math.max(1, Math.ceil(area / (S * S)));
    };
    const realPack = this.pack === AtlasManager.prototype.pack && this.planEstimate === AtlasManager.prototype.planEstimate;
    const lbLayerBytes = this.layerBytes(list);
    const lbColorLayerBytes = rgbaBytes(S, S, true);
    const fits1 = async (h: number, budget: number): Promise<number | null> => {
      const anyCold = list.some((a) => a.cold);
      for (let c = h; c >= MIN_ATLAS_DOWNSCALE; c /= 2) {
        const d = dims(h, c);
        if (realPack && minLayersFor(d) * lbLayerBytes > budget) { if (!anyCold) break; continue; }
        await yieldStartupSlice(); this.pack(d);
        if (this.planEstimate(list) <= budget) return c;
        if (!anyCold) break;
      }
      return null;
    };
    /**
     * ADR-438: the core-pin attempt is judged on the PACKED (MaxRects) layer count, not the shelf
     * estimate fits1 uses. The shelf estimate is planning headroom (it stops the tighter MaxRects
     * placement being refilled), and it charges the core set 7 layers (168 MB) where the packer
     * really needs 5 (120 MB <= the 128 MB phone budget). Spending that headroom on the core
     * set is the trade: the real GPU total stays inside the budget, and the upload OOM retry
     * still halves the hot tier on a real driver refusal. Only the small core set gets this
     * treatment — the pin=2 / pin=1 sets genuinely do not fit even packed (12 / 7 layers).
     */
    const fitsPacked = async (h: number, budget: number): Promise<number | null> => {
      const anyCold = list.some((a) => a.cold);
      for (let c = h; c >= MIN_ATLAS_DOWNSCALE; c /= 2) {
        const d = dims(h, c);
        if (realPack && minLayersFor(d) * lbColorLayerBytes > budget) { if (!anyCold) break; continue; }
        await yieldStartupSlice(); this.pack(d);
        // pack() sets this.layers to the MaxRects count; a stubbed pack (unit tests) leaves it 0 — fall back
        // to the planning estimate there, so the core tier cannot spuriously "fit" without a real packing.
        // ADR-512: charged like upload() allocates since ADR-510 (RGBA8 colour layers + only the side layers whose
        // windows hold a masked atlas), not every side array on every layer (~5.6 MB/layer of phantom side arrays).
        const est = this.layers > 0 ? this.residentBytes(d) : this.planEstimate(list);
        if (est <= budget) return c;
        if (!anyCold) break;
      }
      return null;
    };
    /** One pin tier at hot scale h (null: the tier does not apply or does not fit). */
    const fitsTier = async (tier: number, h: number, budget: number): Promise<number | null> => {
      if (tier === 2 && !(h < 1 && pinned.some(Boolean))) return null;
      if (tier === 1 && !(h < 1 && visCorePin.some(Boolean) && visCorePin.some((v, i) => v !== pinned[i]))) return null;
      if (tier === 5 && !(h < 1 && creaturePin.some(Boolean))) return null;
      if (tier === 4 && !(h < 1 && basePin.some(Boolean))) return null;
      if (tier === 3 && !(h < 1 && corePin.some(Boolean))) return null;
      pin = tier; return tier === 3 || tier === 4 || tier === 5 ? await fitsPacked(h, budget) : await fits1(h, budget);
    };
    const fits = async (h: number, budget: number): Promise<number | null> => {
      if (h < 1 && pinned.some(Boolean)) { pin = 2; const c = await fits1(h, budget); if (c !== null) return c; }
      if (h < 1 && visCorePin.some(Boolean) && visCorePin.some((v, i) => v !== pinned[i])) { pin = 1; const c = await fits1(h, budget); if (c !== null) return c; }
      // ADR-573: core + base + creatures, judged on the packed layer count like tiers 3/4 (ADR-438 precedent:
      // the shelf estimate is planning headroom and a small pin set may spend it). Tried before tier 4 so the
      // creature sheets are not left at the halved hot scale when the narrower set fits at the full reserve.
      if (h < 1 && creaturePin.some(Boolean)) { pin = 5; const c = await fitsPacked(h, budget); if (c !== null) return c; }
      // ADR-512: judged on the packed layer count like the core tier (the trimmed base sheets are small and pack tightly)
      if (h < 1 && basePin.some(Boolean)) { pin = 4; const c = await fitsPacked(h, budget); if (c !== null) return c; }
      if (h < 1 && corePin.some(Boolean)) { pin = 3; const c = await fitsPacked(h, budget); if (c !== null) return c; }
      pin = 0; return await fits1(h, budget);
    };
    // Blur-safe order: visible (hot) art keeps full res. Memory comes from (1) shrinking cold atlases, (2) a smaller
    // streaming-pool reserve (the pools then page more often instead of blurring resident art), (3) demoting hot
    // atlases that were not drawn recently to cold, and only then (4) halving the hot tier.
    let best: [number, number] | null = null; let keptReserve = reserveBytes; let demoted = 0;
    for (const r of [reserveBytes, keepBytes + (reserveBytes - keepBytes) / 2, keepBytes + (reserveBytes - keepBytes) / 4, keepBytes]) { const c = await fits(1, full - r); if (c !== null) { best = [1, c]; keptReserve = r; break; } }
    if (!best && this.recentlyUsed.size) {
      const idle = list.filter((a, i) => !a.cold && !visPin[i] && !basePin[i] && !this.recentlyUsed.has(a.key) && !CRISP_ATLAS_RE.test(a.key) && !CORE_PIN_RE.test(a.key)) /* ADR-145: creature sheets stay full res; pinned visible art (ground/furniture/buildings) is never demoted to cold, or its 1x pin would be overridden by the cold scale; ADR-438: the core pin set is never demoted either (a cold atlas cannot be pinned, and the re-tier round-trip would blur a bush/tree/zombie the player walks up to) */.sort((a, b) => (BUILD_ATLAS_RE.test(a.key) ? 1 : 0) - (BUILD_ATLAS_RE.test(b.key) ? 1 : 0) || b.img!.width * b.img!.height - a.img!.width * a.img!.height); // ADR-211: building art last
      // ADR-901: exponential probe + linear refine instead of one fits(1) (up to 3 trial
      // packs) per demoted sheet — dozens of demotions were most of the 10.752 s search.
      // Demoting shrinks dims monotonically; the refine scan finds the same first-fit
      // prefix the sequential loop found within the probed batch. No fit at all leaves
      // every idle sheet cold, exactly as the sequential loop did.
      {
        let lo = 0; // prefix lo known not to fit
        let hi = -1; let hiC: number | null = null;
        for (let k = 1; k <= idle.length; k = Math.min(idle.length, k * 2)) {
          idle.forEach((a, i) => { a.cold = i < k; });
          const c = await fits(1, full - keepBytes);
          if (c !== null) { hi = k; hiC = c; break; }
          lo = k; if (k === idle.length) break;
        }
        if (hi > 0) {
          for (let k = lo + 1; k < hi; k++) {
            idle.forEach((a, i) => { a.cold = i < k; });
            const c = await fits(1, full - keepBytes);
            if (c !== null) { hi = k; hiC = c; break; }
          }
          idle.forEach((a, i) => { a.cold = i < hi; });
          demoted = hi; best = [1, hiC!]; keptReserve = keepBytes;
        } else { for (const a of idle) a.cold = true; demoted = idle.length; }
      }
    }
    if (!best) {
      // halving the hot tier still keeps the visible pools' floor (vehicles/buildings/bodies at 1x): giving resident art
      // the whole budget only appended those pools over it (mobile: 187 MB of arrays at a 128 MB budget -> fbo OOM)
      // ADR-251: hot resolution before reserve size - at each hot scale try the full keep, then half of it (the pools
      // still get their floors; Xbox kept a 372 MB reserve at 0.25 while 150 MB of it stayed idle and furniture blurred)
      // ADR-512: at each hot scale a pin tier wins over a bigger reserve: the reserve above the pools' floor only buys LRU
      // slots (planPool sizes the pools from the real remaining budget), while losing the tier drops doors, beds, trees and
      // zombies to the halved hot scale. The smaller reserve never drops below the pools' 1x floor (`floorBytes`: every
      // visible pool's 1x working set + the wear floor), so the resident art never takes the room a roof / stream page needs.
      for (let h = 0.5; h >= MIN_ATLAS_DOWNSCALE && !best; h /= 2) for (const tier of [2, 1, 5, 4, 3, 0]) for (const r of [keepBytes, Math.max(keepBytes / 2, Math.min(keepBytes, floorBytes))]) {
        if (best) break; keptReserve = r; let c: number | null = null;
        if (tier !== 4) c = await fitsTier(tier, h, full - r);
        // the base tier never drops the cold tier below the core tier's scale AND below BASE_PIN_COLD_FLOOR (the ADR-510
        // phone plan's cold scale): a cold tier the core set alone would lift above that floor may go back to it, never below
        else for (const re of BASE_PIN_SUBSETS) {
          baseCorePin = baseSub(re); if (!baseCorePin.some((v, i) => v && !corePin[i])) continue;
          c = await fitsTier(4, h, full - r); if (c === null) continue;
          const c3 = await fitsTier(3, h, full - r); pin = 4; if (c3 !== null && c3 > c && c < BASE_PIN_COLD_FLOOR) { c = null; continue; }
          break;
        }
        if (c !== null) best = [h, c];
      }
      // ADR-251: the pools are forced to their floor anyway (body, wear floor, one layer per visible pool), so a smaller
      // share of that floor is still held before resident art takes the whole budget (mobile ended 25 MB over 128)
      for (const r of [keepBytes / 2, keepBytes / 4, 0]) {
        if (best) break; keptReserve = r;
        for (let h = 0.5; h >= MIN_ATLAS_DOWNSCALE && !best; h /= 2) { const c = await fits(h, full - r); if (c !== null) best = [h, c]; }
      }
    }
    const [h, c] = best ?? [MIN_ATLAS_DOWNSCALE, MIN_ATLAS_DOWNSCALE];
    this.downscale = h; this.coldDownscale = c;
    if (!best) pin = 0;
    this.pinnedKeys = new Set(pin ? list.filter((_, i) => pinSet()![i]).map((a) => a.key) : []);
    if (creatureGuaranteed) for (let i = 0; i < list.length; i++) if (creaturePin[i]) this.pinnedKeys.add(list[i]!.key); // ADR-584: ?diag=1 and the runtime scaleOf report the guarantee truthfully
    if (charGuaranteed) for (let i = 0; i < list.length; i++) if (charPin[i]) this.pinnedKeys.add(list[i]!.key); // ADR-605: same for the character + zombie guarantee
    this.fitInfo = { reserveMB: Math.round(keptReserve / 1048576), reserveWantedMB: Math.round(reserveBytes / 1048576), demoted, pinned: [...this.pinnedKeys], keepMB: Math.round(keepBytes / 1048576), floorMB: Math.round(floorBytes / 1048576) };
    await yieldStartupSlice(); this.pack(dims(h, c));
    if (h < 1) {
      const nc = list.filter((a) => a.cold).length;
      console.warn(`[render] atlas arrays over the ${this.textureBudgetMB} MB GPU budget at full res: hot x${h} (${list.length - nc} atlases), cold x${c} (${nc}) (~${Math.round(this.estimate(list) / 1048576)} MB)`);
    }
    // ADR-901: persist the searched plan for the next warm boot (see fingerprint above).
    if (store901) {
      try {
        const baseSubIdx = pin === 4 ? BASE_PIN_SUBSETS.findIndex((re) => { const sub = baseSub(re); return sub.every((v, i) => v === baseCorePin[i]); }) : -1;
        const entry = { fp: planFp, h, c, pin, demoted, keptReserve, ...(baseSubIdx >= 0 ? { baseSub: baseSubIdx } : {}),
          coldKeys: list.filter((a) => a.cold).map((a) => a.key), pinnedKeys: [...this.pinnedKeys] };
        const entries = [entry, ...planCacheEntries(store901.getItem(PLAN_CACHE_KEY)).filter((e) => e.fp !== planFp)].slice(0, PLAN_CACHE_MAX);
        store901.setItem(PLAN_CACHE_KEY, JSON.stringify({ entries }));
        planCacheStats.stores++;
      } catch { /* best-effort */ }
    }
    const searchMs = now() - s0; // every trial packing + the final pack, before any image is resized
    // ADR-558: the per-atlas final scale, for the decode-at-scale step (and applyFitResizes).
    list.forEach((a, i) => { a.fitK = scaleOf(i, h, c); });
    return { search: searchMs, cacheHit: false };
  }
  /** ADR-558: the fit resize pass, for atlases NOT already decoded at their final scale. Returns ms. */
  private async applyFitResizes(list: AtlasRT[]): Promise<{ ms: number; count: number; px: number }> {
    const r0 = now(); let count = 0, px = 0; // ADR-907: resize interior (atlases + colour plan px)
    await Promise.all(list.map((a) => { const k = a.fitK ?? 1; if (k < 1 && !a.preScaled) { count++; px += a.img!.width * a.img!.height; return scaleList([a], k); } return undefined; }));
    return { ms: now() - r0, count, px };
  }
  /** Hot/cold budget fit: planFit (search) + the resize pass for atlases not already at final scale. */
  private async fitBudget(list: AtlasRT[], reserveBytes = 0, keepBytes = 0, floorBytes = 0): Promise<{ search: number; resizes: number; cacheHit: boolean; resizeCount: number; resizePx: number }> {
    const plan = await this.planFit(list, reserveBytes, keepBytes, floorBytes);
    const rz = await this.applyFitResizes(list);
    return { search: plan.search, resizes: rz.ms, cacheHit: plan.cacheHit, resizeCount: rz.count, resizePx: rz.px };
  }
  /** Tier every resident atlas (see defaultAtlasTier / atlasTier / recentlyUsed). */
  private classify(list: AtlasRT[]): void {
    const reg = this.registryForTier; const wear = new Map<string, [number, number]>(); const bodies = new Set<string>();
    if (reg) {
      const ws = wearableSpriteIds(reg);
      for (const sp of reg.allSprites()) { const e = wear.get(sp.atlas.key) ?? [0, 0]; e[1]++; if (ws.has(sp.id)) e[0]++; wear.set(sp.atlas.key, e); if (/body|bodies/i.test(sp.key ?? "")) bodies.add(sp.atlas.key); }
    }
    for (const a of list) {
      const e = wear.get(a.key); const info = { bodies: bodies.has(a.key), wearShare: e && e[1] ? e[0] / e[1] : 0 };
      a.cold = !this.recentlyUsed.has(a.key) && !(this.residentCreatures && (RESIDENT_CREATURE_RE.test(a.key) || RESIDENT_GROUND_RE.test(a.key) || RESIDENT_PLANT_RE.test(a.key) || CORE_PIN_RE.test(a.key))) /* ADR-156: resident creature sheets are hot (never x0.125 mosaics); ADR-438: the plant sheets and the core pin set are hot too (a cold atlas cannot be pinned, and `resources_huge` would otherwise default cold via COLD_ATLAS_RE's `_huge`) */ && (this.atlasTier ?? defaultAtlasTier)(a.key, info) === "cold";
    }
  }
  private registryForTier: AssetRegistry | null = null;
  /** ADR-237: resident atlases the last fitBudget kept x1 while the hot tier was halved. */
  private pinnedKeys = new Set<string>();
  /** Hot/cold split of the resident atlases (keys) after the last rebuild. */
  get tiers(): { hot: string[]; cold: string[]; hotScale: number; coldScale: number } {
    const r = this.atlases.filter((a) => !a.lazy);
    return { hot: r.filter((a) => !a.cold).map((a) => a.key), cold: r.filter((a) => a.cold).map((a) => a.key), hotScale: this.downscale, coldScale: this.coldDownscale };
  }

  /** ADR-548: decoded RGBA bytes of the cold-tier resident atlases at their fitted scale (img is the
   *  rescaled image after fitBudget, so this is the GPU-side byte share deferral would save — the
   *  count ADR-552 needs; the count itself is vramStats.coldAtlases / tiers.cold.length). */
  coldAtlasBytes(): number {
    let bytes = 0;
    for (const a of this.atlases) if (a.cold && a.img) bytes += a.img.width * a.img.height * 4;
    return bytes;
  }

  /** Layer count the old shelf packer needs for `list` (budget planning only: tier scales and pool sizes are chosen
   *  against it, so the tighter MaxRects placement lowers the total instead of being refilled with more/larger pages). */
  private shelfLayers(list: AtlasRT[]): number {
    const S = this.layerSize, GAP = 2;
    const order = [...list].sort((a, b) => (b.img ? b.img.height : 0) - (a.img ? a.img.height : 0));
    let layer = 0, x = 0, y = 0, rowH = 0;
    for (const a of order) {
      const w = a.img!.width, h = a.img!.height;
      if (w > S || h > S) throw new Error(`atlas ${a.key} (${w}x${h}) exceeds layer size ${S}`);
      if (x + w > S) { x = 0; y += rowH + GAP; rowH = 0; }
      if (y + h > S) { layer++; x = 0; y = 0; rowH = 0; }
      x += w + GAP; rowH = Math.max(rowH, h);
    }
    return layer + 1;
  }
  /** Resident layers the budget planner charges for (shelf count of the last pack; >= the real MaxRects count). */
  private planLayers = 0; private packedLayers = 0;
  /** ADR-554: memoised pack() placements for one rebuild. pack is pure given (layerSize, per-atlas
   *  id/dims/side/count in list order): fitBudget re-packs identical dims across its 4 reserve tries
   *  and the idle-demotion loop, and the final pack repeats a trial packing. The key is built from
   *  the ACTUAL inputs, so a resize that silently fails to shrink an image still misses (its dims
   *  differ) and packs for real. Cleared at the start of each rebuild so entries never cross one;
   *  capped (clear-and-refill) so direct fitBudget callers cannot grow it without bound. */
  private packMemo = new Map<string, { layers: number; planLayers: number; totalFrames: number; at: { layer: number; x: number; y: number; base: number }[] }>();
  /** ADR-251: season whose gt_<season>_p* pages are pinned at 1x (TileTerrain sets the drawn one; the others may halve). */
  groundPinSeason: "summer" | "fall" | "winter" | "spring" = "summer";
  /** ADR-747: the other season of a transition window (both gt sets pinned at 1x while the window is open). */
  groundPinSeason2: "summer" | "fall" | "winter" | "spring" | undefined = undefined;
  private groundPinOk(key: string): boolean { const m = /^gt_(summer|fall|winter|spring)_/.exec(key); return !m || m[1] === this.groundPinSeason || m[1] === this.groundPinSeason2; }
  /** MaxRects placement of `order` (in that order) across layers: best short side fit, rects padded by a 2px gutter and
   *  rounded to 4px. Pure: returns the placement, pack() applies it. */
  private maxRects(order: AtlasRT[]): { at: Map<AtlasRT, { layer: number; x: number; y: number }>; layers: number } {
    const S = this.layerSize, GAP = 2; const al = (v: number) => (v + 3) & ~3; const at = new Map<AtlasRT, { layer: number; x: number; y: number }>();
    type R = { x: number; y: number; w: number; h: number };
    const free: R[][] = [];
    const place = (fr: R[], w: number, h: number): R | null => { let best: R | null = null, bs = Infinity, bl = Infinity;
      for (let i = 0; i < fr.length; i++) { const f = fr[i]!; if (w <= f.w && h <= f.h) { const dw = f.w - w, dh = f.h - h; const ss = dw < dh ? dw : dh, ls = dw > dh ? dw : dh; if (ss < bs || (ss === bs && ls < bl)) { bs = ss; bl = ls; best = f; } } }
      return best ? { x: best.x, y: best.y, w, h } : null; };
    const split = (fr: R[], u: R): R[] => { const out: R[] = []; const fresh: boolean[] = [];
      for (const f of fr) {
        if (u.x >= f.x + f.w || u.x + u.w <= f.x || u.y >= f.y + f.h || u.y + u.h <= f.y) { out.push(f); fresh.push(false); continue; }
        if (u.x > f.x) { out.push({ x: f.x, y: f.y, w: u.x - f.x, h: f.h }); fresh.push(true); }
        if (u.x + u.w < f.x + f.w) { out.push({ x: u.x + u.w, y: f.y, w: f.x + f.w - u.x - u.w, h: f.h }); fresh.push(true); }
        if (u.y > f.y) { out.push({ x: f.x, y: f.y, w: f.w, h: u.y - f.y }); fresh.push(true); }
        if (u.y + u.h < f.y + f.h) { out.push({ x: f.x, y: u.y + u.h, w: f.w, h: f.y + f.h - u.y - u.h }); fresh.push(true); }
      }
      // ADR-910: containment prune, byte-identical placements. The old filter was
      // O(F^2) per placement (F = free rects) and fit search packs ~47x at phone
      // registry scale. Only fresh sub-rects can newly be contained: carried rects
      // were already pruned against each other, and a carried rect contained in a
      // fresh sub-rect would already have been contained in its parent. Same
      // predicate + tie-break, applied to fresh rects only.
      // ADR-918: carried rectangles can only be contained by a fresh one, so compare them
      // against the few fresh rectangles instead of rescanning the whole list.
      const freshIdx: number[] = [];
      for (let j = 0; j < out.length; j++) if (fresh[j]) freshIdx.push(j);
      const kept: R[] = [];
      for (let i = 0; i < out.length; i++) {
        const r = out[i]!, rx = r.x, ry = r.y, rr = r.x + r.w, rb = r.y + r.h;
        let contained = false;
        const n = fresh[i] ? out.length : freshIdx.length;
        for (let k = 0; k < n; k++) {
          const j = fresh[i] ? k : freshIdx[k]!;
          if (j === i) continue;
          const o = out[j]!;
          if (o.x <= rx && o.y <= ry && o.x + o.w >= rr && o.y + o.h >= rb && (j < i || o.w !== r.w || o.h !== r.h || o.x !== rx || o.y !== ry)) { contained = true; break; }
        }
        if (!contained) kept.push(r);
      }
      return kept; };
    for (const a of order) {
      const w = a.img!.width, h = a.img!.height;
      if (w > S || h > S) throw new Error(`atlas ${a.key} (${w}x${h}) exceeds layer size ${S}`);
      const pw = Math.min(S, al(w + GAP)), ph = Math.min(S, al(h + GAP));
      let l = 0, r: R | null = null;
      for (; l < free.length; l++) if ((r = place(free[l]!, pw, ph))) break;
      if (!r) { free.push([{ x: 0, y: 0, w: S, h: S }]); l = free.length - 1; r = place(free[l]!, pw, ph)!; }
      free[l] = split(free[l]!, r);
      at.set(a, { layer: l, x: r.x, y: r.y });
    }
    return { at, layers: free.length };
  }
  /**
   * Pack whole atlas images into array layers: MaxRects (best short side fit) across layers, largest first, rects
   * padded by a 2px gutter and rounded to 4px so side arrays (>> sideShift <= 2) stay texel-exact. Side-array users
   * are packed first (ADR-510: the side arrays then hold only those layers, see sideWindow).
   */
  private pack(list: AtlasRT[]): void {
    // ADR-554: memoise on the actual pack inputs (layerSize + per-atlas id/dims/side/count in list
    // order). A hit restores the identical placement (layer/px/py/base per atlas) and the identical
    // layer counts, so fits1/fitsPacked read the same planEstimate/residentBytes as a real pack
    // and fitBudget chooses the identical (h, c, pin, pinnedKeys). Trial priority is untouched.
    const side = (a: AtlasRT) => !!(a.emis || a.masks.sheen || a.masks.sway || a.masks.tintmask);
    const key = `${this.layerSize}|${list.map((a) => `${a.id}:${a.img!.width}x${a.img!.height}:${side(a) ? 1 : 0}:${a.count}`).join(",")}`;
    const hit = this.packMemo.get(key);
    if (hit) {
      packStats.hits++;
      list.forEach((a, i) => { const r = hit.at[i]!; a.layer = r.layer; a.px = r.x; a.py = r.y; a.base = r.base; });
      this.layers = Math.max(1, hit.layers); this.packedLayers = this.layers; this.planLayers = hit.planLayers; this.totalFrames = hit.totalFrames;
      return;
    }
    packStats.runs++;
    const bySize = (a: AtlasRT, b: AtlasRT) => Math.max(b.img!.width, b.img!.height) - Math.max(a.img!.width, a.img!.height) || b.img!.width * b.img!.height - a.img!.width * a.img!.height || a.id - b.id;
    const plainOrder = [...list].sort(bySize);
    let best = this.maxRects(plainOrder);
    // ADR-510: atlases that sample a side array (emissive / sheen / sway / tint mask) are placed first, so those arrays
    // only store the few leading layers they live in (sideWindow) instead of one side layer per colour layer. Kept only
    // when it packs into no more layers than the plain largest-first order.
    if (list.some(side) && list.some((a) => !side(a))) {
      const sideOrder = [...list.filter(side).sort(bySize), ...list.filter((a) => !side(a)).sort(bySize)];
      if (!sideOrder.every((a, i) => a === plainOrder[i])) {
        const two = this.maxRects(sideOrder);
        if (two.layers <= best.layers) best = two;
      }
    }
    for (const [a, r] of best.at) { a.layer = r.layer; a.px = r.x; a.py = r.y; }
    this.layers = Math.max(1, best.layers); this.packedLayers = this.layers;
    this.planLayers = Math.max(this.layers, list.length ? this.shelfLayers(list) : 1);
    let base = 0; for (const a of list) { a.base = base; base += a.count; }
    this.totalFrames = base;
    if (this.packMemo.size >= 512) this.packMemo.clear();
    this.packMemo.set(key, { layers: this.layers, planLayers: this.planLayers, totalFrames: this.totalFrames, at: list.map((a) => ({ layer: a.layer, x: a.px, y: a.py, base: a.base })) });
  }

  /** frame entry -> tint row (sprites with SpriteDef.tints get their own row; 0 = globals). */
  private frameTintRows(registry: AssetRegistry, list: AtlasRT[]): Map<number, number> {
    const rows: AtlasManager["tintRows"] = [null]; const map = new Map<number, number>();
    const byId = new Map(list.map((a) => [a.id, a])); // ADR-380: was list.find per tinted sprite
    for (const s of registry.allSprites()) {
      const tints = s.tints; // typed SpriteDef.tints (batch 11/12)
      if (!tints || !Object.keys(tints).length) continue;
      const at = byId.get(s.atlas.id); if (!at) continue;
      const row = rows.length; rows.push(tints);
      const mark = (f: number) => { if (f >= 0 && f < at.count) map.set(at.base + f, row); };
      for (const an of s.animList) for (let d = 0; d < an.directions; d++) for (const f of an.frames) mark(f + d * an.dirStride);
      for (const r of s.building?.frames ?? []) for (const f of r) mark(f);
      for (const st of s.building?.states ?? []) for (const r of st) for (const f of r) mark(f);
    }
    this.tintRows = rows;
    return map;
  }

  private uploadTints(): void {
    const gl = this.gl; const rows = this.tintRows; const W = STATUS_TINTS.length * 2;
    const data = new Float32Array(W * rows.length * 4);
    const g = this.statusTints;
    rows.forEach((over, r) => {
      STATUS_TINTS.forEach((name, i) => {
        const o = (r * W + i * 2) * 4; const t = over?.[name]; const d = g?.[name];
        if (t) {
          data[o] = ((t.color >>> 16) & 255) / 255; data[o + 1] = ((t.color >>> 8) & 255) / 255; data[o + 2] = (t.color & 255) / 255; data[o + 3] = t.strength;
          data[o + 4] = TINT_MODE_INDEX[t.mode as keyof typeof TINT_MODE_INDEX] ?? 0; data[o + 5] = t.saturation ?? 1; data[o + 6] = 1;
        } else if (d) {
          data[o] = d.color[0]; data[o + 1] = d.color[1]; data[o + 2] = d.color[2]; data[o + 3] = d.strength;
          data[o + 4] = TINT_MODE_INDEX[d.mode]; data[o + 5] = d.saturation;
        } else { data[o] = data[o + 1] = data[o + 2] = 1; data[o + 3] = 0; data[o + 5] = 1; }
      });
    });
    if (this.tintTex) gl.deleteTexture(this.tintTex);
    const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, rows.length, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.tintTex = t;
  }

  /**
   * A random drip spawn point (sheen mask B > 0.5) of a frame, relative to the pivot in 1x px, or null (no sheen mask /
   * no B pixels / no 2D canvas). Pixels are read once per atlas and cached.
   */
  dripPoint(spriteId: number, entryHint: number, rnd: () => number): [number, number] | null {
    const s = this.sprites[spriteId]; if (!s) return null; const a = this.atlases[s.atlasIdx]!;
    const mask = a.masks.sheen; if (!mask) return null;
    let px = this.maskPixels.get(a.key);
    if (px === undefined) {
      px = null;
      try {
        if (typeof OffscreenCanvas !== "undefined") {
          const c = new OffscreenCanvas(mask.width, mask.height); const g = c.getContext("2d")!; g.drawImage(mask as CanvasImageSource, 0, 0);
          px = { w: mask.width, h: mask.height, data: g.getImageData(0, 0, mask.width, mask.height).data };
        }
      } catch { px = null; }
      this.maskPixels.set(a.key, px);
    }
    if (!px) return null;
    const f = entryHint - a.base; if (f < 0 || f >= a.count) return null;
    const k = a.scale; const r = rectOf(a, f);
    const fx = (r ? r.x : (f % a.cols) * a.fw) * k, fy = (r ? r.y : Math.floor(f / a.cols) * a.fh) * k, fw = (r ? r.w : a.fw) * k, fh = (r ? r.h : a.fh) * k;
    const ms = this.sideScale; // side masks are stored at half size
    for (let tries = 0; tries < 24; tries++) {
      const x = Math.floor(rnd() * fw), y = Math.floor(rnd() * fh);
      const mx = Math.min(px.w - 1, Math.floor((fx + x) * ms)), my = Math.min(px.h - 1, Math.floor((fy + y) * ms)); const o = (my * px.w + mx) * 4;
      if (px.data[o + 2]! > 127 && px.data[o + 3]! > 0) return [x / k - s.anchorX, y / k - s.anchorY];
    }
    return null;
  }

  /** ADR-548: returns the upload split — alloc (texStorage3D time), mips (generateMipmap time per
   *  array), copies (the residual: every texSubImage3D copy plus the frame-table upload that stages
   *  them — planOwn/planSideWindows/writeFrames are sub-ms CPU next to the copies, so they ride in
   *  the residual rather than getting a fourth bucket). The three sum to this call's wall time. */
  private upload(list: AtlasRT[], tintRows: Map<number, number> = new Map(), all: AtlasRT[] = list): { alloc: number; copies: number; mips: number } {
    const gl = this.gl;
    const upT0 = now(); let allocMs = 0, mipsMs = 0;
    const mip = (): void => { const m0 = now(); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); mipsMs += now() - m0; };
    this.tintRowMap = tintRows;
    // side arrays (emissive/masks) at half size: images were halved in halveSide(); offsets shift with them
    const sub = (im: ImageLike, a: AtlasRT, win: SideWindow, kind: SideArray = "emis") => { const x = a.px >> this.sideShift, y = a.py >> this.sideShift, H = this.layerSize >> this.sideShift;
      const w = Math.min(im.width, H - x), h = Math.min(im.height, H - y); if (w <= 0 || h <= 0) return;
      if (w !== im.width || h !== im.height) { this.uploadErrors.push(`side image ${a.key} ${im.width}x${im.height} clipped`); return; }
      this.sideUpload(kind, 0, x, y, sideIndex(win, a.layer), w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource); };
    this.streamPets = all.some((a) => !!a.lazy && PET_SHEET_RE.test(a.key)); this.planOwn();
    // ADR-647 stage B: (re)allocate each palette pool's three textures with the rebuild; the old
    // set is deleted first so a rebuild never holds old + new at once (peak, like poolTex below).
    this.deletePaletteTextures();
    for (const p of this.pools) if (p.own?.palette) this.allocPaletteTextures(p, p.own.palette);
    // ADR-923: enforcePhoneBudget reorders pool.first without reordering this.pools; sort by first so poolFirst is the lowest owned layer.
    const owned = this.pools.filter((p) => p.own && !p.own.palette).sort((x, y) => x.first - y.first); const own = owned[0]; // ADR-647: palette pools bind their own textures, never poolTex
    const ownLayers = owned.reduce((t, p) => t + p.layers, 0);
    const palLayers = this.pools.reduce((t, p) => t + (p.own?.palette ? p.layers : 0), 0); // ADR-647: palette layers live in the palette textures, not the main array
    const colourLayers = Math.max(1, this.layers - ownLayers - palLayers);
    // ADR-510: each side array stores only the layers whose atlases / pools carry it (sheen / sway: resident atlases with
    // the mask; emissive: resident emissive atlases + emissive pools; tint mask: tinted atlases + tinted pools). Every
    // lookup is gated by the frame's flag bit, so the layers left out were never sampled.
    const sw = this.sideWindows = this.planSideWindows(list);
    let alloc = 0;
    const mk = (side = false, nLayers?: number, kind: SideArray = "sheen"): WebGLTexture => {
      const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      const S = side ? Math.max(1, this.layerSize >> this.sideShift) : this.layerSize; const channels = side ? sideChannels(kind, this.phoneMemory) : 4;
      const levels = Math.floor(Math.log2(S)) + 1; const n = nLayers ?? (side ? this.layers : colourLayers);
      { const a0 = now(); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, channels === 1 ? 0x8229 /* R8 */ : channels === 2 ? 0x822b /* RG8 */ : gl.RGBA8, S, S, n); allocMs += now() - a0; } if (!side) this.texLevels = levels; alloc += n * rgbaBytes(S, S, true) * channels / 4;
      const err = gl.getError(); if (err !== gl.NO_ERROR) { this.uploadErrors.push(`texStorage3D ${S}x${S}x${this.layers} levels ${levels}: 0x${err.toString(16)}`); if (err === gl.OUT_OF_MEMORY) this.oomFlag = true; }
      setLevelRange(gl, gl.TEXTURE_2D_ARRAY, levels, this.magNearest);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    if (this.tex) gl.deleteTexture(this.tex); if (this.emisTex) gl.deleteTexture(this.emisTex);
    for (const t of [this.sheenTex, this.swayTex, this.tintMaskTex]) if (t) gl.deleteTexture(t);
    if (this.poolTex) { gl.deleteTexture(this.poolTex); this.poolTex = null; } // before the new arrays: never hold old + new at once (peak)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    this.tex = mk();
    if (own) {
      const o = own.own!; const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      { const a0 = now(); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, o.levels, o.fmt ?? gl.RGBA8, this.layerSize, this.layerSize, ownLayers); allocMs += now() - a0; } alloc += ownLayers * this.ownLayerBytes(o);
      const err = gl.getError(); if (err !== gl.NO_ERROR) { this.uploadErrors.push(`pool texStorage3D ${o.fmt ?? "RGBA8"} x${ownLayers}: 0x${err.toString(16)}`); if (err === gl.OUT_OF_MEMORY) this.oomFlag = true; }
      setLevelRange(gl, gl.TEXTURE_2D_ARRAY, o.levels, this.magNearest);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.poolTex = t; this.poolFirst = own.first;
    } else { for (const p of this.pools) if (!p.own?.palette) delete p.own; this.poolTex = dummyArray(gl); this.poolFirst = 1 << 20; }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
    for (const a of list) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, a.px, a.py, a.layer, a.img!.width, a.img!.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, a.img as TexImageSource);
    mip();
    this.hasEmissive = list.some((a) => a.emis) || this.pools.some((p) => p.emis);
    this.emisTex = this.hasEmissive && sw.emis.count ? mk(true, sw.emis.count, "emis") : dummyArray(gl); // emissive is gated by a frame flag: no array when unused
    for (const a of list) if (a.emis) sub(a.emis, a, sw.emis);
    if (this.hasEmissive && sw.emis.count) mip();
    // mask arrays: the window's layers only when some atlas / pool has that mask, else a 1x1 dummy (never sampled: flag bit unset)
    const maskArray = (m: MaskName): WebGLTexture => {
      const win = sw[m === "tintmask" ? "tint" : m];
      if (!win.count) {
        const t = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
        { const a0 = now(); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1); allocMs += now() - a0; }
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        setLevelRange(gl, gl.TEXTURE_2D_ARRAY, 1);
        return t;
      }
      const t = mk(true, win.count, m === "tintmask" ? "tint" : m);
      for (const a of list) { const im = a.masks[m]; if (im) sub(im, a, win, m === "tintmask" ? "tint" : m); }
      if (m === "tintmask") {
        const sideS = Math.max(1, this.layerSize >> this.sideShift);
        const sideLevels = Math.floor(Math.log2(sideS)) + 1;
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, sideLevels > 1 ? 0x2700 /* NEAREST_MIPMAP_NEAREST */ : gl.NEAREST);
        if (sideLevels > 1) {
          const m0 = now();
          let anyUnreadable = false;
          for (const a of list) {
            const im = a.masks.tintmask; if (!im) continue;
            const pxData = readPixelsForTint(im);
            if (!pxData) { anyUnreadable = true; continue; }
            const chain = buildTintMaskMipChain(pxData.data, pxData.w, pxData.h, sideLevels);
            const z = sideIndex(win, a.layer);
            for (let l = 1; l < chain.length; l++) {
              const ml = chain[l]!;
              const ls = Math.max(1, sideS >> l);
              const mx = a.px >> (l + this.sideShift), my = a.py >> (l + this.sideShift);
              const mw = Math.min(ml.w, ls - mx), mh = Math.min(ml.h, ls - my);
              if (mw <= 0 || mh <= 0 || mw !== ml.w || mh !== ml.h) continue;
              this.sideUpload("tint", l, mx, my, z, mw, mh, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(ml.data.buffer, ml.data.byteOffset, ml.data.byteLength));
            }
          }
          mipsMs += now() - m0;
          if (anyUnreadable) mip();
        }
      } else {
        mip();
      }
      return t;
    };
    this.sheenTex = maskArray("sheen"); this.swayTex = maskArray("sway"); this.tintMaskTex = maskArray("tintmask");
    // ADR-510: VRAM accounting from what was allocated (it used to charge every side array for every layer and subtract
    // estimates); the pool share is each pool's colour layers plus its side layers
    const poolBytes = this.poolAllocBytes(this.pools);
    // ADR-900: gpuBytes counts every allocated array (palette + tables included); resident
    // is the measured remainder (resident colour/side layers + tables), not a residual of
    // excluded pools.
    this.gpuBytes = alloc + this.paletteAllocBytes(this.pools) + this.tableAllocBytes(this.totalFrames);
    this.vram.budgetBytes = this.textureBudgetMB * 1048576; this.vram.setResident(this.gpuBytes - poolBytes, poolBytes);
    this.vram.pageSlots = this.pools.reduce((t, p) => t + p.lru.capacity, 0); this.vram.pending = 0;
    // frame table
    const n = Math.max(1, this.totalFrames); const rows = Math.ceil(n / TABLE_W);
    const data = new Float32Array(TABLE_W * 2 * rows * 4); this.table = data; this.tableDirty0 = this.tableDirty1 = -1; this.tableRowDirty = new Uint8Array(rows);
    // ADR-647: palette routing table (same entry numbering; class -1 everywhere until a palette page pages in)
    this.palTable = new Float32Array(TABLE_W * rows * 4); this.palRowDirty = new Uint8Array(rows); this.palDirty0 = this.palDirty1 = -1;
    for (let e = 0; e < n; e++) this.palTable[e * 4 + 3] = -1;
    void all;
    for (const a of list) this.writeFrames(a, data, tintRows);
    if (this.frameTex) gl.deleteTexture(this.frameTex);
    const ft = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, ft);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TABLE_W * 2, rows, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.frameTex = ft;
    if (this.palFrameTex) gl.deleteTexture(this.palFrameTex);
    const pt = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, pt);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TABLE_W, rows, 0, gl.RGBA, gl.FLOAT, this.palTable);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.palFrameTex = pt;
    return { alloc: allocMs, copies: Math.max(0, now() - upT0 - allocMs - mipsMs), mips: mipsMs };
  }

  /**
   * ADR-894: staged, sliced version of upload() for rebuilds that replace live arrays (re-tier
   * / theme / page-scale / tier restore). The new layout is planned exactly as upload() plans
   * it (layout() + planOwn + planSideWindows run synchronously in a capture step that snapshots
   * and restores the live fields), then the new arrays are allocated and filled BESIDE the old
   * ones in STARTUP_SLICE_MS slices — the renderer keeps drawing the old layout throughout —
   * and the live fields swap in one synchronous step at the end (old textures deleted there,
   * gen/layoutVersion bumped there, exactly where upload()'s caller used to do it before the
   * lump). Final textures, residency and tables are identical to upload()'s; only timing moves.
   * Returns null when staging must not proceed — estimated old+new over the headroom cap, or a
   * GL error (OOM included) on any staged batch: staged textures are dropped, live state is
   * untouched, and the caller falls back to the legacy delete-first upload(). Throws
   * AtlasAbortError when superseded/aborted/context-lost mid-staging (staged textures dropped,
   * old layout still live).
   *
   * Binding discipline (B1): a slice yield lets the renderer (and page-ins into the old arrays)
   * rebind unit 0 and change pixel-store state, so EVERY synchronous work chunk rebinds its
   * destination texture and re-asserts pixelStorei before copying/mipping/parameterising.
   * Nothing here may assume a binding survives an await.
   */
  private async uploadStaged(list: AtlasRT[], computeTintRows: () => Map<number, number>, all: AtlasRT[], layout: () => void, seq: number, bootWarmed: ReadonlySet<string>, snap: ReturnType<AtlasManager["liveLayoutSnap"]>): Promise<{ alloc: number; copies: number; mips: number; layoutMs: number; resident: Map<string, number>; queued: [string, number][] } | null> {
    const gl = this.gl;
    let allocMs = 0, mipsMs = 0, activeMs = 0;
    const work = (fn: () => void): void => { const t0 = now(); fn(); activeMs += now() - t0; };
    const stagedTex: WebGLTexture[] = [];
    const track = (t: WebGLTexture): WebGLTexture => { stagedTex.push(t); return t; };
    const dropStaged = (): void => { for (const t of stagedTex) gl.deleteTexture(t); stagedTex.length = 0; };
    let transferred = false;
    const checkLive = (): void => { if (seq !== this.rebuildSeq || this.aborted || this.ctxLost) throw new AtlasAbortError(); };
    const slice = async (): Promise<void> => { await yieldStartupSlice(); checkLive(); };
    const bindArray = (t: WebGLTexture): void => { gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); };
    const bind2d = (t: WebGLTexture): void => { gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); };
    // H2: a staged batch that the driver refused (OOM above all) must never swap in. Any GL
    // error in staging abandons the staged set for the legacy delete-first upload, which
    // re-detects and reports a real OOM on its own allocs (and halves via the OOM loop).
    const batchError = (what: string): boolean => {
      let err = gl.getError(); if (err === gl.NO_ERROR) return false;
      this.uploadErrors.push(`staged ${what}: 0x${err.toString(16)}`);
      while (err !== gl.NO_ERROR) err = gl.getError(); // drain: legacy re-detects a real OOM itself
      this.oomFlag = false;
      return true;
    };
    const fallback = (): null => { dropStaged(); this.oomFlag = false; while (gl.getError() !== gl.NO_ERROR) { /* drain: legacy re-detects a real OOM on its own allocs */ } return null; };
    this.swapStaging = true; this.swapStagingOwner = seq;
    try {
      checkLive();
      // A pending OOM from before staging (renderer/page-in) means old+new is already too
      // much: go straight to legacy. Other pending errors are recorded and drained so the
      // batch checks below attribute errors to the batch that caused them.
      { let err = gl.getError(); let oom = false;
        while (err !== gl.NO_ERROR) { if (err === gl.OUT_OF_MEMORY) oom = true; else this.uploadErrors.push(`pre-staging GL error: 0x${err.toString(16)}`); err = gl.getError(); }
        if (oom) return fallback(); }
      // Capture: plan the new layout with the live fields temporarily holding it (the same
      // sequence upload() runs), then restore the live layout for the staging window. The
      // restore runs in a finally (H3): a layout throw must not leave the live pools/layers/
      // totalFrames holding a partial new plan. Tint rows are computed here, after layout()
      // assigned every base (B3); this.tintRows is restored with the snapshot and only
      // becomes live at the swap.
      // snap is the live layout as of rebuild start (planning pack trials already mutated
      // layers/totalFrames by capture time, so capturing here would restore the wrong values).
      let pools: Pool[], layers: number, packedLayers: number, planLayers: number, totalFrames: number;
      let sw: Record<SideArray, SideWindow>, streamPets: boolean, tintRows: Map<number, number>, stagedTintRows: AtlasManager["tintRows"];
      const layT0 = now();
      try {
        layout();
        streamPets = all.some((a) => !!a.lazy && PET_SHEET_RE.test(a.key)); this.streamPets = streamPets; this.planOwn();
        pools = this.pools; layers = this.layers; packedLayers = this.packedLayers; planLayers = this.planLayers; totalFrames = this.totalFrames;
        sw = this.planSideWindows(list);
        tintRows = computeTintRows(); stagedTintRows = this.tintRows;
      } finally { this.restoreLiveLayout(snap); }
      const layoutMs = now() - layT0;
      // ADR-923: enforcePhoneBudget reorders pool.first without reordering pools; sort by first so poolFirst is the lowest owned layer.
      const owned = pools.filter((p) => p.own && !p.own.palette).sort((x, y) => x.first - y.first); const own = owned[0];
      const ownLayers = owned.reduce((t, p) => t + p.layers, 0);
      const palLayers = pools.reduce((t, p) => t + (p.own?.palette ? p.layers : 0), 0);
      const colourLayers = Math.max(1, layers - ownLayers - palLayers);
      const side1 = rgbaBytes(Math.max(1, this.layerSize >> this.sideShift), Math.max(1, this.layerSize >> this.sideShift), true);
      // H2 headroom gate: staging holds old+new at once, so it only runs when both
      // generations fit the texture budget each (cap = 2x budget). A plan that overshoots
      // its budget (forced wear floor, over-budget pack) goes legacy delete-first instead of
      // doubling an already-over-budget peak. Estimates charge what upload() allocates:
      // colour + side windows + own array + palette textures + frame/palette tables.
      {
        const rowsEst = Math.ceil(Math.max(1, totalFrames) / TABLE_W);
        const newBytes = colourLayers * rgbaBytes(this.layerSize, this.layerSize, true)
          + ((["emis", "sheen", "sway", "tint"] as const).reduce((t, k) => t + sw[k].count * sideChannels(k, this.phoneMemory) / 4, 0)) * side1
          + (own ? ownLayers * this.ownLayerBytes(own.own!) : 0)
          + pools.reduce((t, p) => t + (p.own?.palette ? p.layers * this.paletteLayerBytes(p, p.own.palette) : 0), 0)
          + rowsEst * TABLE_W * 3 * 16;
        const oldBytes = this.gpuBytes; // ADR-900: gpuBytes already counts palette + tables
        if (oldBytes + newBytes > 2 * this.textureBudgetMB * 1048576) return null;
      }
      let alloc = 0; let texLevels = this.texLevels; let allocError = false;
      const sub = (im: ImageLike, a: AtlasRT, win: SideWindow, kind: SideArray = "emis") => { const x = a.px >> this.sideShift, y = a.py >> this.sideShift, H = this.layerSize >> this.sideShift;
        const w = Math.min(im.width, H - x), h = Math.min(im.height, H - y); if (w <= 0 || h <= 0) return;
        if (w !== im.width || h !== im.height) { this.uploadErrors.push(`side image ${a.key} ${im.width}x${im.height} clipped`); return; }
        this.sideUpload(kind, 0, x, y, sideIndex(win, a.layer), w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource); };
      const mk = (side = false, nLayers?: number, kind: SideArray = "sheen"): WebGLTexture => {
        const t = track(gl.createTexture()!); bindArray(t);
        const S = side ? Math.max(1, this.layerSize >> this.sideShift) : this.layerSize; const channels = side ? sideChannels(kind, this.phoneMemory) : 4;
        const levels = Math.floor(Math.log2(S)) + 1; const n = nLayers ?? (side ? layers : colourLayers);
        { const a0 = now(); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, channels === 1 ? 0x8229 /* R8 */ : channels === 2 ? 0x822b /* RG8 */ : gl.RGBA8, S, S, n); allocMs += now() - a0; } if (!side) texLevels = levels; alloc += n * rgbaBytes(S, S, true) * channels / 4;
        const err = gl.getError(); if (err !== gl.NO_ERROR) { allocError = true; this.uploadErrors.push(`texStorage3D ${S}x${S}x${layers} levels ${levels}: 0x${err.toString(16)}`); if (err === gl.OUT_OF_MEMORY) this.oomFlag = true; }
        setLevelRange(gl, gl.TEXTURE_2D_ARRAY, levels, this.magNearest);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
      };
      const mkDummy = (): WebGLTexture => { const t = track(gl.createTexture()!); bindArray(t);
        const a0 = now(); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1); allocMs += now() - a0;
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        setLevelRange(gl, gl.TEXTURE_2D_ARRAY, 1); return t; };
      const mip = (t: WebGLTexture): void => { bindArray(t); const m0 = now(); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); mipsMs += now() - m0; }; // activeMs via the work() wrapper
      // Palette pools: staged textures beside the live set (deleted at the swap, not before).
      const palTex = new Map<string, { indexTex: WebGLTexture; paletteTex: WebGLTexture; midTex: WebGLTexture; bpi: 1 | 2; slots: number; pw: number; ph: number }>();
      for (const p of pools) { const bpi = p.own?.palette; if (!bpi) continue; const err0 = this.uploadErrors.length; work(() => this.allocPaletteTextures(p, bpi, palTex, track)); if (this.uploadErrors.length > err0 || this.oomFlag || batchError("palette alloc")) return fallback(); await slice(); }
      let tex!: WebGLTexture; work(() => { tex = mk(); }); if (allocError || this.oomFlag || batchError("colour alloc")) return fallback(); await slice();
      let poolTex!: WebGLTexture; let poolFirst = 1 << 20;
      if (own) {
        const o = own.own!; poolFirst = own.first;
        work(() => {
          const t = track(gl.createTexture()!); bindArray(t);
          const a0 = now(); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, o.levels, o.fmt ?? gl.RGBA8, this.layerSize, this.layerSize, ownLayers); allocMs += now() - a0; alloc += ownLayers * this.ownLayerBytes(o);
          const err = gl.getError(); if (err !== gl.NO_ERROR) { allocError = true; this.uploadErrors.push(`pool texStorage3D ${o.fmt ?? "RGBA8"} x${ownLayers}: 0x${err.toString(16)}`); if (err === gl.OUT_OF_MEMORY) this.oomFlag = true; }
          setLevelRange(gl, gl.TEXTURE_2D_ARRAY, o.levels, this.magNearest);
          gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          poolTex = t;
        });
      } else { for (const p of pools) if (!p.own?.palette) delete p.own; work(() => { poolTex = mkDummy(); }); }
      if (allocError || this.oomFlag || batchError("pool alloc")) return fallback();
      await slice();
      for (const a of list) { work(() => { bindArray(tex); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, a.px, a.py, a.layer, a.img!.width, a.img!.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, a.img as TexImageSource); }); await slice(); }
      if (batchError("colour copies")) return fallback();
      work(() => mip(tex)); if (batchError("colour mips")) return fallback(); await slice();
      const hasEmissive = list.some((a) => a.emis) || pools.some((p) => p.emis);
      let emisTex!: WebGLTexture; work(() => { emisTex = hasEmissive && sw.emis.count ? mk(true, sw.emis.count, "emis") : mkDummy(); });
      if (allocError || this.oomFlag || batchError("emissive alloc")) return fallback();
      await slice();
      if (hasEmissive && sw.emis.count) {
        for (const a of list) if (a.emis) { work(() => { bindArray(emisTex); sub(a.emis!, a, sw.emis); }); await slice(); }
        if (batchError("emissive copies")) return fallback();
        work(() => mip(emisTex)); if (batchError("emissive mips")) return fallback(); await slice();
      }
      const maskArray = async (m: MaskName): Promise<WebGLTexture | null> => {
        const win = sw[m === "tintmask" ? "tint" : m];
        if (!win.count) { let t!: WebGLTexture; work(() => { t = mkDummy(); }); if (batchError(`${m} dummy`)) return null; await slice(); return t; }
        let t!: WebGLTexture; work(() => { t = mk(true, win.count, m === "tintmask" ? "tint" : m); });
        if (allocError || this.oomFlag || batchError(`${m} alloc`)) return null;
        await slice();
        for (const a of list) { const im = a.masks[m]; if (im) { work(() => { bindArray(t); sub(im, a, win, m === "tintmask" ? "tint" : m); }); await slice(); } }
        if (batchError(`${m} copies`)) return null;
        if (m === "tintmask") {
          const sideS = Math.max(1, this.layerSize >> this.sideShift);
          const sideLevels = Math.floor(Math.log2(sideS)) + 1;
          work(() => { bindArray(t);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, sideLevels > 1 ? 0x2700 /* NEAREST_MIPMAP_NEAREST */ : gl.NEAREST); });
          if (sideLevels > 1) {
            let anyUnreadable = false;
            for (const a of list) {
              const im = a.masks.tintmask; if (!im) continue;
              work(() => {
                bindArray(t);
                const m0 = now();
                const pxData = readPixelsForTint(im);
                if (!pxData) { anyUnreadable = true; mipsMs += now() - m0; return; }
                const chain = buildTintMaskMipChain(pxData.data, pxData.w, pxData.h, sideLevels);
                const z = sideIndex(win, a.layer);
                for (let l = 1; l < chain.length; l++) {
                  const ml = chain[l]!;
                  const ls = Math.max(1, sideS >> l);
                  const mx = a.px >> (l + this.sideShift), my = a.py >> (l + this.sideShift);
                  const mw = Math.min(ml.w, ls - mx), mh = Math.min(ml.h, ls - my);
                  if (mw <= 0 || mh <= 0 || mw !== ml.w || mh !== ml.h) continue;
                  this.sideUpload("tint", l, mx, my, z, mw, mh, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(ml.data.buffer, ml.data.byteOffset, ml.data.byteLength));
                }
                mipsMs += now() - m0;
              });
              await slice();
            }
            if (batchError("tintmask mips")) return null;
            if (anyUnreadable) { work(() => mip(t)); if (batchError("tintmask mip fallback")) return null; await slice(); }
          }
        } else { work(() => mip(t)); if (batchError(`${m} mips`)) return null; await slice(); }
        return t;
      };
      const sheenTex = await maskArray("sheen"); if (!sheenTex) return fallback();
      const swayTex = await maskArray("sway"); if (!swayTex) return fallback();
      const tintMaskTex = await maskArray("tintmask"); if (!tintMaskTex) return fallback();
      const poolBytes = this.poolAllocBytes(pools);
      // Frame + palette tables staged CPU-side. writeFrames takes the staged palTable/pools
      // as parameters (B2): the live pools/palTable/dirty arrays are never swapped in, so a
      // renderer frame (or beginFrame) interleaved at a slice yield always resolves the old
      // atlases against the old pools and uploads live dirty rows to the old palFrameTex.
      const n = Math.max(1, totalFrames); const rows = Math.ceil(n / TABLE_W);
      const table = new Float32Array(TABLE_W * 2 * rows * 4);
      const palTable = new Float32Array(TABLE_W * rows * 4);
      for (let e = 0; e < n; e++) palTable[e * 4 + 3] = -1;
      const tableRowDirty = new Uint8Array(rows); const palRowDirty = new Uint8Array(rows);
      for (const a of list) { work(() => this.writeFrames(a, table, tintRows, false, { palTable, pools, sideWindows: sw })); await slice(); }
      let frameTex!: WebGLTexture; let palFrameTex!: WebGLTexture;
      work(() => {
        frameTex = track(gl.createTexture()!); bind2d(frameTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TABLE_W * 2, rows, 0, gl.RGBA, gl.FLOAT, table);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        palFrameTex = track(gl.createTexture()!); bind2d(palFrameTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TABLE_W, rows, 0, gl.RGBA, gl.FLOAT, palTable);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      });
      if (batchError("frame tables")) return fallback();
      await slice();
      // Pre-swap error peek: also the WebGPU backend's latched async error (its getError is a
      // latch read, so this catches every scope that has popped by now; one that pops after
      // the swap still surfaces through the ordinary page-in/upload error paths).
      if (batchError("pre-swap")) return fallback();
      checkLive();
      // H4: residency + queued requests as of the swap (old pools/atlases still live here),
      // captured inside the same synchronous step that replaces them.
      const resident = this.snapshotResident(bootWarmed);
      const queued = this.snapshotQueued();
      // The swap: one synchronous step. Old arrays deleted, staged state becomes live,
      // settling starts (until the caller restores residency).
      transferred = true;
      work(() => {
        if (this.tex) gl.deleteTexture(this.tex); if (this.emisTex) gl.deleteTexture(this.emisTex);
        for (const t of [this.sheenTex, this.swayTex, this.tintMaskTex]) if (t) gl.deleteTexture(t);
        if (this.poolTex) gl.deleteTexture(this.poolTex);
        if (this.frameTex) gl.deleteTexture(this.frameTex);
        if (this.palFrameTex) gl.deleteTexture(this.palFrameTex);
        this.deletePaletteTextures();
        this.tex = tex; this.emisTex = emisTex; this.sheenTex = sheenTex; this.swayTex = swayTex; this.tintMaskTex = tintMaskTex;
        this.poolTex = poolTex; this.poolFirst = poolFirst; this.frameTex = frameTex; this.palFrameTex = palFrameTex; this.palTex = palTex;
        this.pools = pools; this.layers = layers; this.packedLayers = packedLayers; this.planLayers = planLayers; this.totalFrames = totalFrames;
        this.sideWindows = sw; this.tintRowMap = tintRows; this.tintRows = stagedTintRows; this.streamPets = streamPets; this.hasEmissive = hasEmissive; this.texLevels = texLevels;
        this.gpuBytes = alloc + this.paletteAllocBytes(pools) + this.tableAllocBytes(totalFrames); // ADR-900: palette + tables counted
        this.vram.budgetBytes = this.textureBudgetMB * 1048576; this.vram.setResident(this.gpuBytes - poolBytes, poolBytes);
        this.vram.pageSlots = pools.reduce((t, p) => t + p.lru.capacity, 0);
        this.table = table; this.tableDirty0 = this.tableDirty1 = -1; this.tableRowDirty = tableRowDirty;
        this.palTable = palTable; this.palDirty0 = this.palDirty1 = -1; this.palRowDirty = palRowDirty;
        this.gen++; this.queue = []; this.layoutVersion++; this.fallbackCache.clear(); this.lArmCache.clear();
        this.vram.pending = this.inflight;
        this.settling = true; this.settlingOwner = seq;
      });
      stagedTex.length = 0; // ownership transferred to the live fields
      return { alloc: allocMs, copies: Math.max(0, activeMs - allocMs - mipsMs), mips: mipsMs, layoutMs, resident, queued };
    } catch (e) {
      if (!transferred) dropStaged(); // H3: no staged texture leaks on any failure path
      throw e;
    } finally { if (this.swapStagingOwner === seq) { this.swapStaging = false; this.swapStagingOwner = 0; } }
  }

  /** Frame-table rows of one atlas at its packed position (or zeroed when `clear`: a streamed page that is not resident). */
  /** `staged` (ADR-894): write into a not-yet-live palette table/pools passed as parameters,
   *  never by swapping the live fields — interleaved frames keep resolving the old layout. */
  private writeFrames(a: AtlasRT, data: Float32Array, tintRows: Map<number, number>, clear = false, staged?: { palTable: Float32Array; pools: Pool[]; sideWindows?: Record<SideArray, SideWindow> }): void {
    const S = this.layerSize;
    if (GROUND_EPOCH_RE.test(a.key)) this.groundEpoch = (this.groundEpoch ?? 0) + 1; // ADR-899 (?? : prototype fakes)
    if (clear) { data.fill(0, a.base * 8, (a.base + a.count) * 8); if (!staged) this.markTable(a); delete a.palSlot; this.writePalFrames(a, true, staged); return; }
    // ADR-899: a side-array flag bit is set only when this atlas's layer is inside the allocated
    // side window (staged rebuilds pass their planned windows; the live ones are still the old
    // layout's). Bit-set over a layer the window never stored samples zeros: tintmask k=0 is the
    // greyscale-white ghost, emissive/sheen/sway read another page's mask or nothing.
    const sw = staged?.sideWindows ?? this.sideWindows;
    const bit = (has: unknown, win: SideWindow | undefined, b: number): number => {
      if (!has) return 0;
      if (win && sideWindowHas(win, a.layer)) return b;
      if (b === FrameBits.TintMask) this.tintBitDropped = (this.tintBitDropped ?? 0) + 1; else this.sideBitDropped = (this.sideBitDropped ?? 0) + 1;
      return 0;
    };
    const bits = bit(a.emis, sw?.emis, FrameBits.Emissive) | bit(a.masks.sheen, sw?.sheen, FrameBits.Sheen)
      | bit(a.masks.sway, sw?.sway, FrameBits.Sway) | bit(a.masks.tintmask, sw?.tint, FrameBits.TintMask);
    for (let f = 0; f < a.count; f++) {
      const r = rectOf(a, f);
      const x = r ? r.x : (f % a.cols) * a.fw, y = r ? r.y : Math.floor(f / a.cols) * a.fh;
      const w = r ? r.w : a.fw, h = r ? r.h : a.fh; const k = a.scale;
      const o = (a.base + f) * 8;
      data[o] = (a.px + x * k) / S; data[o + 1] = (a.py + y * k) / S; data[o + 2] = (a.px + (x + w) * k) / S; data[o + 3] = (a.py + (y + h) * k) / S;
      data[o + 4] = w; data[o + 5] = h; data[o + 6] = a.layer; data[o + 7] = bits + (tintRows.get(a.base + f) ?? 0) * 16;
    }
    if (a.lazy && !staged) this.markTable(a); // staged tables upload whole at the swap: no dirty rows
    this.writePalFrames(a, false, staged);
  }
  /** ADR-647 stage C: the palette routing table rides alongside the frame table (see palFrameTex). */
  private writePalFrames(a: AtlasRT, clear: boolean, staged?: { palTable: Float32Array; pools: Pool[] }): void {
    const palTable = staged?.palTable ?? this.palTable;
    if (!palTable?.length) return; // prototype fakes (Object.create) never ran the field initializers
    const on = !clear && a.palSlot !== undefined;
    const pool = staged ? (a.lazy ? staged.pools[a.lazy.pool] : undefined) : this.poolOfA(a);
    const cls = on ? (pool?.cls === "body" ? 1 : 0) : -1;
    for (let f = 0; f < a.count; f++) {
      const o = (a.base + f) * 4;
      palTable[o] = on ? a.px : 0; palTable[o + 1] = on ? a.py : 0;
      palTable[o + 2] = on ? a.palSlot! : 0; palTable[o + 3] = cls;
    }
    if (a.lazy && !staged) {
      const r0 = Math.floor(a.base / TABLE_W), r1 = Math.floor((a.base + Math.max(1, a.count) - 1) / TABLE_W);
      this.palDirty0 = this.palDirty0 < 0 ? r0 : Math.min(this.palDirty0, r0); this.palDirty1 = Math.max(this.palDirty1, r1);
      for (let r = r0; r <= r1 && r < this.palRowDirty.length; r++) this.palRowDirty[r] = 1;
    }
  }
  private markTable(a: AtlasRT): void {
    const r0 = Math.floor(a.base / TABLE_W), r1 = Math.floor((a.base + Math.max(1, a.count) - 1) / TABLE_W);
    this.tableDirty0 = this.tableDirty0 < 0 ? r0 : Math.min(this.tableDirty0, r0); this.tableDirty1 = Math.max(this.tableDirty1, r1);
    for (let r = r0; r <= r1 && r < this.tableRowDirty.length; r++) this.tableRowDirty[r] = 1;
  }

  // ---- wearable page streaming -------------------------------------------------------------------------------------

  /** ADR-921: cumulative frame-table / slot mismatches found (and repaired) by auditPageMappings. */
  pageMapMismatches = 0;
  pageMapRepairs = 0;
  /** ADR-921: bumped whenever a streamed page is dropped or relocated by the audit. */
  pageMapGeneration = 0;
  /**
   * ADR-921: a streamed page's frame-table rows must name the slot that actually holds it.
   * Eviction and relocation already clear or rewrite those rows; this audit catches a row that
   * survived with a stale layer/slot (or a non-resident page whose rows were not zeroed) and
   * repairs it before the table upload, so the page cannot sample whatever now occupies the old
   * layer. Cheap: one pass over lazy atlases.
   */
  auditPageMappings(): void {
    if (!this.table?.length || !this.atlases?.length) return;
    for (const a of this.atlases) {
      if (!a.lazy || a.lazy.pool < 0) continue;
      const p = this.poolOfA(a);
      const resident = a.lazy.state === 2;
      if (!resident) {
        if (a.lazy.state === 1) continue; // upload in flight: rows stay as they were until it lands
        let dirty = false;
        for (let f = 0; f < a.count; f++) {
          const o = (a.base + f) * 8;
          if (this.table[o] || this.table[o + 1] || this.table[o + 2] || this.table[o + 3] || this.table[o + 4] || this.table[o + 5] || this.table[o + 6]) { dirty = true; break; }
        }
        if (dirty) {
          this.pageMapMismatches++;
          a.layer = -1;
          this.writeFrames(a, this.table, this.tintRowMap, true);
          this.pageMapRepairs++;
          this.pageMapGeneration++;
        }
        continue;
      }
      // A resident page missing from its LRU is counted, not dropped: restore paths can mark a
      // page resident before the slot is re-registered, and dropping it would unload valid art.
      if (!p || !p.lru.has(a.key)) { this.pageMapMismatches++; continue; }
      const slot = p.lru.slotOf(a.key);
      const layer = p.first + Math.floor(slot / Math.max(1, p.perLayer));
      const si = slot % Math.max(1, p.perLayer);
      const px = (si % Math.max(1, p.cols)) * p.pw;
      const py = Math.floor(si / Math.max(1, p.cols)) * p.ph;
      let bad = a.layer !== layer || a.px !== px || a.py !== py;
      if (!bad) {
        for (let f = 0; f < a.count; f++) {
          const o = (a.base + f) * 8;
          if (this.table[o + 6] !== a.layer && (this.table[o + 4] !== 0 || this.table[o + 5] !== 0)) { bad = true; break; }
        }
      }
      if (!bad) continue;
      this.pageMapMismatches++;
      a.layer = layer; a.px = px; a.py = py;
      this.writeFrames(a, this.table, this.tintRowMap);
      this.pageMapRepairs++;
      this.pageMapGeneration++;
    }
  }

  /** Once per frame before drawing: advances the LRU clock and uploads frame-table rows patched by page-ins/evictions. */
  beginFrame(): void {
    this.lastBeginFrameMs = now();
    this.frame++; this.streamStarts = 0; this.uploadsThisFrame = 0; this.uploadMsThisFrame = 0;
    // ADR-575: reset the per-frame entry-burst counters; an open entry window closes early once no
    // stream page is queued or loading (the drain it was opened for is done) — noteAreaEntry's frame
    // cap bounds it otherwise, so a stuck page-in cannot hold the boost.
    this.entryWants = 0; this.entryMisses = 0;
    if (this.entryWindowOpen() && !this.queue.some((q) => this.poolOfA(q)?.cls === "stream") && !this.atlases.some((a) => a.lazy?.state === 1 && this.poolOfA(a)?.cls === "stream")) this.entryWindowEnd = 0;
    while (this.uploadWaiters?.length && this.uploadsThisFrame < this.pageUploadsPerFrame() && (this.uploadMsThisFrame ?? 0) < PAGE_IN_UPLOAD_BUDGET_MS) { this.uploadsThisFrame++; this.uploadWaiters.shift()!(); }
    if ((this.frame & 15) === 0) this.unloadIdleStream();
    this.auditPageMappings(); // ADR-921: repair stale streamed frame-table rows before the table upload
    if (this.queue.length) this.pump();
    this.releaseWarm(); // ADR-797: advance the gated background warm once per frame
    // ADR-647: palette routing rows upload with the frame rows (a palette page-in dirties both)
    if (this.palDirty0 >= 0 && this.palFrameTex) {
      const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.palFrameTex);
      const d = this.palRowDirty, hi = Math.min(this.palDirty1, d.length - 1);
      for (let r = this.palDirty0; r <= hi; r++) {
        if (!d[r]) continue; let e = r; while (e + 1 <= hi && d[e + 1]) e++;
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r, TABLE_W, e - r + 1, gl.RGBA, gl.FLOAT, this.palTable.subarray(r * TABLE_W * 4, (e + 1) * TABLE_W * 4));
        d.fill(0, r, e + 1); r = e;
      }
      this.palDirty0 = this.palDirty1 = -1;
    }
    if (this.tableDirty0 < 0 || !this.frameTex) return;
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.frameTex);
    // ADR-154: upload only the contiguous runs of patched rows. The old min..max span re-sent most of the table (MBs of
    // RGBA32F) whenever two far-apart sheets paged in/out in the same frame - the main per-frame cost while streaming.
    const d = this.tableRowDirty, hi = Math.min(this.tableDirty1, d.length - 1); this.tableSpanRows += hi - this.tableDirty0 + 1;
    for (let r = this.tableDirty0; r <= hi; r++) {
      if (!d[r]) continue; let e = r; while (e + 1 <= hi && d[e + 1]) e++;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r, TABLE_W * 2, e - r + 1, gl.RGBA, gl.FLOAT, this.table.subarray(r * TABLE_W * 8, (e + 1) * TABLE_W * 8));
      this.tableRowUploads += e - r + 1; d.fill(0, r, e + 1); r = e;
    }
    this.tableDirty0 = this.tableDirty1 = -1;
  }
  /** frame-table rows uploaded (ADR-154 stat) */
  tableRowUploads = 0;
  /** rows the pre-ADR-154 min..max span upload would have sent */
  tableSpanRows = 0;
  private streamStarts = 0;
  /** ADR-148: decoded pages wait here for their GPU upload turn - at most the effective per-frame upload cap
   *  (pageUploadsPerFrame: base PAGE_UPLOADS_PER_FRAME, boosted while the loading overlay is up or frames leave
   *  headroom) uploads per frame (the local player's own pages never wait), so a burst of finished decodes no longer
   *  lands as one long frame. */
  private uploadsThisFrame = 0; private uploadWaiters: (() => void)[] = [];
  /** ADR-795: ms of page-in GPU upload work (pageIn's texSubImage3D section) already spent this frame;
   *  reset with the other per-frame counters in beginFrame / pumpWarmupTick. */
  private uploadMsThisFrame = 0;
  /** ADR-797: pages that never wait for an upload turn: prio 0 (the local player), anything while a
   *  rebuild is settling, and — new — near wear/body pages (prio <= PRIO_NEAR): the paper-doll art the
   *  player is looking at should not queue behind cold page-ins when it is already decoded.
   *  ADR-894: the settling exemption holds only behind the loading overlay. Nothing in the
   *  client ever called setLoadingBoost for the overlay, so the exemption was dead in
   *  production and entry restores parked at the upload turn with no frames to release them.
   *  The overlay state the manager can actually observe is livePlaySlicing (marked at entry
   *  settle, stampRetierClock): before it, a settling restore is an entry restore and stays
   *  exempt; after it, the post-swap restore goes through the ordinary page-in budget
   *  instead of landing as one unbounded burst in the swap frame. loadingBoost (warm-up
   *  windows, embedders) still forces the exemption. */
  private uploadExempt(prio: number, cls?: PoolClass): boolean {
    return prio === 0 || (this.settling && (this.loadingBoost || !livePlaySlicing)) || (cls !== undefined && prio <= PRIO_NEAR && (cls === "wear" || cls === "body"));
  }
  private uploadTurn(prio: number, cls?: PoolClass): Promise<void> | void {
    // ADR-795: the ADR-545 count cap, plus the upload-ms budget — a frame whose uploads already spent
    // PAGE_IN_UPLOAD_BUDGET_MS defers further non-priority page-ins to the next frame instead of
    // stacking slow-driver uploads into one hitch. Prio 0 (local player) and settling never wait.
    if (this.uploadExempt(prio, cls) || (this.uploadsThisFrame < this.pageUploadsPerFrame() && this.uploadMsThisFrame < PAGE_IN_UPLOAD_BUDGET_MS)) { this.uploadsThisFrame++; return; }
    return new Promise<void>((res) => (this.uploadWaiters ??= []).push(res));
  }
  /** ADR-797: mid-upload budget check (pageIn pauses between mip levels with it). Unlike uploadTurn
   *  this does not consume an upload slot — the page already holds one; it only yields the frame when
   *  the frame's upload-ms budget is spent, so one big page's level chain cannot blow the budget the
   *  turn gate was supposed to enforce. Released by the same beginFrame / pumpWarmupTick waiter drain. */
  private async uploadBudgetPause(prio: number, cls?: PoolClass): Promise<void> {
    if (this.uploadExempt(prio, cls) || this.uploadMsThisFrame < PAGE_IN_UPLOAD_BUDGET_MS) return;
    await new Promise<void>((res) => (this.uploadWaiters ??= []).push(res));
  }
  /** ADR-545: loading-overlay boost (set while a warm-up window runs) and the last rendered frame's CPU ms
   *  (Infinity = unknown: no frame has reported yet, so the base rates apply). Both default to the base rates —
   *  a manager that never hears about the overlay or frame time behaves exactly as before. Prototype fakes
   *  (Object.create) read these as undefined, which is falsy / not <= the budget, so they also get the base rates. */
  private loadingBoost = false;
  private lastFrameMs = Infinity;
  /** ADR-545: force the boosted page-in rates (loading overlay up). Warm-up windows set this themselves;
   *  embedders may set it while any loading screen covers the world. Cleared when the overlay lifts. */
  setLoadingBoost(on: boolean): void { this.loadingBoost = on; }
  /** ADR-553: record the local player's body type and page its body pages in now (prio 0) when a
   *  registry is already loaded; before setRegistry it only records the type for the rebuild's
   *  eager step. The client calls this once the appearance is known (stored character / creator,
   *  before enterWorld) so the first frame is dressed; a later call (edit character) pages the new
   *  type's pages in and leaves the old type's pages resident (body-pool pages never evict). Never
   *  throws: a failed page-in stays state 0 and is re-requested by pageReady on first draw. */
  async setLocalBodyType(bodyType: BodyType | undefined): Promise<void> {
    this.localBodyType = bodyType;
    if (!bodyType || !this.registry) return;
    const g0 = this.gen;
    const keys = bodyPagesForBodyType(this.registry, bodyType);
    const pages = this.atlases.filter((a) => a.lazy && this.poolOfA(a)?.cls === "body" && keys.has(a.key) && a.lazy.state === 0);
    if (!pages.length) return;
    // ADR-837: setLocalBodyType runs behind the loading screen before entry — disable resize
    // slicing and enable loadingBoost so body mip chains & uploads don't stall on rAF yields.
    const prevSlicing = slicingEnabled;
    const prevBoost = this.loadingBoost;
    setResizeSlicing(false);
    this.loadingBoost = true;
    try {
      await Promise.all(pages.map(async (a) => { a.lazy!.prio = 0; a.lazy!.state = 1; try { await this.pageIn(a, g0); } catch (e) { reportRenderError(`local body page-in ${a.key}`, e, true); } if ((a.lazy!.state as number) !== 2) a.lazy!.state = 0; }));
    } finally {
      this.loadingBoost = prevBoost;
      setResizeSlicing(prevSlicing);
    }
  }
  /** ADR-545: feed the last rendered frame's CPU ms (IsoRenderer.stats.cpuMs — once-loaded 5.0 ms on the user's
   *  phone). At or below PAGE_IN_FRAME_BUDGET_MS the boosted rates apply; above it, the base 2. Ignores
   *  non-finite / negative input, so a bad reading never changes the rate. */
  noteFrameTime(ms: number): void { if (Number.isFinite(ms) && ms >= 0) this.lastFrameMs = ms; }
  /** ADR-575: entry-window state. entryWindowEnd is the last frame (inclusive) the window covers;
   *  entryWants / entryMisses are the per-frame burst counters, reset in beginFrame. All read through
   *  ?? guards: prototype fakes (Object.create) never ran the field initializers, so undefined = closed. */
  private entryWindowEnd = 0;
  private entryWants = 0;
  private entryMisses = 0;
  /** ADR-575: open (or extend) the entry window — page-ins run at the boost rate until the stream queue
   *  drains (beginFrame closes it) or ENTRY_WINDOW_FRAMES pass. SpriteBatch calls this when the visible
   *  chunk set changes materially (area entry on foot / teleport); the miss/want burst counters below
   *  open it automatically on paths without a chunk set. */
  noteAreaEntry(): void { this.entryWindowEnd = Math.max(this.entryWindowEnd ?? 0, (this.frame ?? 1) + ENTRY_WINDOW_FRAMES); }
  private entryWindowOpen(): boolean { return (this.entryWindowEnd ?? 0) >= (this.frame ?? 1) && (this.entryWindowEnd ?? 0) > 0; }
  private noteEntryWant(): void { this.entryWants = (this.entryWants ?? 0) + 1; if (this.entryWants >= ENTRY_WANT_TRIGGER) this.noteAreaEntry(); }
  private noteEntryMiss(): void { this.entryMisses = (this.entryMisses ?? 0) + 1; if (this.entryMisses >= ENTRY_MISS_TRIGGER) this.noteAreaEntry(); }
  /** ADR-545: boosted while the loading overlay is up or the last frame left headroom — never on a busy frame.
   *  ADR-575: or while an entry window is open (area entry is exactly when frames are busy). */
  private pageInBoosted(): boolean { return this.loadingBoost === true || this.lastFrameMs <= PAGE_IN_FRAME_BUDGET_MS || this.entryWindowOpen(); }
  /** ADR-545: effective per-frame stream page-in starts (base 2, boosted 6). */
  streamUploadsPerFrame(): number { return this.pageInBoosted() ? STREAM_UPLOADS_PER_FRAME_BOOST : STREAM_UPLOADS_PER_FRAME; }
  /** ADR-545: effective per-frame GPU page uploads (base 2, boosted 6). */
  pageUploadsPerFrame(): number { return this.pageInBoosted() ? PAGE_UPLOADS_PER_FRAME_BOOST : PAGE_UPLOADS_PER_FRAME; }
  /** Stream pool pages not touched for STREAM_UNLOAD_FRAMES (off-screen and outside the keep radius) are dropped. */
  private unloadIdleStream(): void {
    if (this.ctxLost) return;
    const sp = this.pools.find((p) => p.cls === "stream"); if (!sp || !sp.lru.size) return;
    const cut = this.frame - STREAM_UNLOAD_FRAMES;
    for (const a of this.atlases) { if (a.lazy?.state !== 2 || this.poolOfA(a) !== sp) continue; const lu = sp.lru.lastUsedOf(a.key);
      if (lu >= 0 && lu < cut && sp.lru.refCount(a.key) === 0) { sp.lru.remove(a.key); this.vram.evict(sp.slotBytes); a.lazy!.state = 0; a.layer = -1; this.writeFrames(a, this.table, this.tintRowMap, true); } }
  }
  /** Stream sheets: is this resolved frame's page drawable? Non-stream atlases: always true (no request, no miss).
   *  ADR-797: deferred and zombie pages take the same path — a drawn page requests/touches itself, so a zombie
   *  whose warm has not landed pages in on screen (and a resident one is LRU-touched) instead of drawing nothing
   *  while its untouched page sits as a preferred eviction victim. pageReadyA's entry-miss bookkeeping stays
   *  stream-only, so this adds no entry-window side effects. */
  streamPageReady(atlasIdx: number, prio = Infinity): boolean { const a = this.atlases[atlasIdx]; const cls = a?.lazy ? this.poolOfA(a)?.cls : undefined; if (!a?.lazy || (cls !== "stream" && cls !== "deferred" && cls !== "zombie")) return true; return this.pageReadyA(a, prio); }
  /** True when the sprite's (first) sheet is a manifest stream sheet. */
  isStreamSprite(spriteId: number): boolean { const a = this.lazyOf(spriteId); return !!a && this.poolOfA(a)?.cls === "stream"; }
  /** ADR-651: the sprite's page belongs to the deferred pool (riding poses / tier-2+ swings). */
  isDeferredSprite(spriteId: number): boolean { const a = this.lazyOf(spriteId); return !!a && this.poolOfA(a)?.cls === "deferred"; }
  /** ADR-797: the sprite's page belongs to the zombie pool (creature sheets, 1x floor). */
  isZombieSprite(spriteId: number): boolean { const a = this.lazyOf(spriteId); return !!a && this.poolOfA(a)?.cls === "zombie"; }
  /** Near-view prefetch for stream sprites: `load` = inside the load radius (request when missing), else inside the keep
   *  radius (touch only: keeps a resident page from timing out, never requests). No miss is counted. */
  streamNear(spriteId: number, load: boolean, prio = Infinity): void {
    const a = this.lazyOf(spriteId); const p = a && this.poolOfA(a); if (!a || !p || p.cls !== "stream" || !this.poolOn(p, prio)) return;
    if (a.lazy!.state === 2) p.lru.touch(a.key, this.frame, prio); else if (load) this.request(a, prio);
  }
  private placeholderCache = new Map<number, number>();
  /** Sprite drawn while a stream sheet loads: sprite.placeholder ?? atlas.placeholder (sprite key on a resident atlas);
   *  -1 = draw nothing (null, missing, unknown, or itself streamed). */
  placeholderOf(spriteId: number): number {
    const c = this.placeholderCache.get(spriteId); if (c !== undefined) return c;
    let id = -1; const reg = this.registry;
    if (reg) { try { const s = reg.sprite(spriteId); const k = s.placeholder !== undefined ? s.placeholder : s.atlas.placeholder;
      if (typeof k === "string") { const pid = reg.ids.sprites.tryId(k); if (pid !== undefined && !this.lazyOf(pid)) id = pid; } } catch { id = -1; } }
    this.placeholderCache.set(spriteId, id); return id;
  }
  private lazyOf(spriteId: number, facing?: number): AtlasRT | null { const a = this.atlasAt(spriteId, facing); return a?.lazy ? a : null; }
  /** Atlas a sprite draws from at `facing` (first anim, first frame): its dirFrames page when facing-split (facing
   *  undefined = facing 0), else sprite.atlas. */
  private atlasAt(spriteId: number, facing?: number): AtlasRT | undefined {
    const s = this.sprites[spriteId]; if (!s) return undefined; const d = s.dirAt[0]; const an = s.anims[0];
    if (d && an) { const i = d[AssetRegistry.directionIndex(facing ?? 0, an.directions)]; if (i !== undefined && i >= 0) return this.atlases[i]; }
    return this.atlases[s.atlasIdx];
  }
  /** Page key a sprite streams at `facing` (facing-split sprites: that facing's page), or null when resident. */
  pageKeyAt(spriteId: number, facing?: number): string | null { return this.lazyOf(spriteId, facing)?.key ?? null; }
  /** True when the sprite's art can be drawn now. Streamed pages are touched (LRU) and requested when missing. */
  pageReady(spriteId: number, prio = Infinity, facing?: number): boolean { return this.pageReadyA(this.lazyOf(spriteId, facing), prio); }
  /** pageReady() for the page a resolve() actually read (`ResolvedFrame.atlas`): multi-page sprites (swim/punch on a
   *  second body/wear page via dirFrames) stream the page of the drawn anim + facing, not the sprite's first page. */
  pageReadyAt(atlasIdx: number, prio = Infinity): boolean { const a = this.atlases[atlasIdx]; return this.pageReadyA(a?.lazy ? a : null, prio); }
  private pageReadyA(a: AtlasRT | null, prio: number): boolean {
    if (!a) return true;
    this.bootWarmedKeys?.delete(a.key);
    const p = this.poolOfA(a); if (!p || !this.poolOn(p, prio)) { this.vram.misses++; if (p?.cls === "stream") this.noteEntryMiss(); return false; }
    if (a.lazy!.state === 2 && p.lru.touch(a.key, this.frame, prio)) return true;
    this.vram.misses++; if (p.cls === "stream") this.noteEntryMiss(); this.request(a, prio); return false;
  }
  /** Residency of a sprite's page for ?diag: "resident" | "loading" | "missing" | "resident" (non-streamed) + pool scale. */
  pageInfo(spriteId: number): { state: "resident" | "loading" | "missing"; scale: number; streamed: boolean } {
    const a = this.lazyOf(spriteId); const s = this.sprites[spriteId]; const r = s ? this.atlases[s.atlasIdx] : undefined;
    if (!a) return { state: "resident", scale: r?.scale ?? 1, streamed: false };
    const p = this.poolOfA(a); return { state: a.lazy!.state === 2 ? "resident" : a.lazy!.state === 1 ? "loading" : "missing", scale: p?.k ?? 0, streamed: true };
  }
  /**
   * ADR-899: residency probe for terrain chunk rows — true when the sprite's frame-table row
   * holds a real rect (resident atlas, or streamed page state 2). Pure read: never requests,
   * touches or retains (groundMode already requests the retained ground set). A non-resident
   * row is zeroed, and a chunk row referencing it sampled texture (0,0,0) as opaque black.
   */
  spriteResident(spriteId: number): boolean { return this.pageInfo(spriteId).state === "resident"; }
  /** Page refcount (+1) for a sprite's atlas; held pages are evicted only after unreferenced ones. Prefetches. */
  /** Facing-split sprites (dirFrames) are refcounted per facing page: pass the facing (undefined = facing 0); a holder
   *  that turns retains the new facing before releasing the old one. */
  retainSprite(spriteId: number, facing?: number): void { const a = this.lazyOf(spriteId, facing); const p = a && this.poolOfA(a); if (!a || !p) return; p.lru.retain(a.key); this.request(a); }
  releaseSprite(spriteId: number, facing?: number): void { const a = this.lazyOf(spriteId, facing); const p = a && this.poolOfA(a); if (a && p) p.lru.release(a.key); }
  /** Mark a drawn sprite's atlas as recently used: it is classified hot at the next rebuild (budget / fallback refit). */
  /** markUsed() for a resolved page (multi-page sprites: the anim's own page is hot too). */
  /** Atlas drawn with crisp (sharp bilinear) sampling: all world art except the soft NON_CRISP set (ADR-145
   *  creatures were the only crisp ones before; characters, buildings and ground were plain LINEAR, hence blurry
   *  at phone magnification on every preset). Minified art is untouched: crispUv is a no-op at >= 1 texel/px. */
  isCrisp(atlasIdx: number): boolean { let c = this.crispMark[atlasIdx]; if (c === undefined) { const a = this.atlases[atlasIdx]; if (!a) return false; c = this.crispMark[atlasIdx] = NON_CRISP_ATLAS_RE.test(a.key) ? 0 : 1; } return c === 1; }
  private crispMark: (0 | 1)[] = [];
  markUsedAt(atlasIdx: number): void { const a = this.atlases[atlasIdx]; if (a && !a.lazy && this.usedMark[atlasIdx] !== 1) { this.usedMark[atlasIdx] = 1; this.recentlyUsed.add(a.key); } }
  markUsed(spriteId: number): void { const s = this.sprites[spriteId]; if (!s) return; const a = this.atlases[s.atlasIdx]; if (a && !a.lazy && this.usedMark[s.atlasIdx] !== 1) { this.usedMark[s.atlasIdx] = 1; this.recentlyUsed.add(a.key); } }
  private usedMark = new Uint8Array(0);
  /** Pool class of a sprite's streamed page ("wear" | "veh"), or null when resident. */
  streamClass(spriteId: number): PoolClass | null { const a = this.lazyOf(spriteId); return a ? this.poolOfA(a)?.cls ?? null : null; }
  /** Request pages for these sprites (e.g. a creator preview selection); resolves when all are resident or failed. */
  async prefetch(spriteIds: Iterable<number>): Promise<void> {
    const want = [...new Set([...spriteIds].map((id) => this.lazyOf(id)).filter((a): a is AtlasRT => !!a))];
    for (const a of want) this.request(a);
    const g = this.gen;
    for (let i = 0; i < 600 && g === this.gen && !this.aborted && want.some((a) => a.lazy!.state === 1 || this.queue.includes(a)); i++) await new Promise((r) => setTimeout(r, 16));
  }
  /**
   * ADR-374: one warm-up pump tick — the per-frame page-in budget reset that beginFrame() does,
   * without a rendered frame. Resets the stream-start and GPU-upload counters, releases the next
   * decoded pages waiting for their upload turn (at most PAGE_UPLOADS_PER_FRAME), and re-drives
   * pump(). Deliberately NOT beginFrame(): it does not advance `this.frame` (the LRU clock, and
   * the unloadIdleStream cadence that runs off it — a warm-up tick can never evict a page), and it
   * does no frame-table GL upload (dirty rows upload on the first rendered frame's beginFrame).
   * The tick itself issues no GL calls; the only GL work it can trigger is pageIn's own
   * texSubImage3D uploads — the same uploads a rendered frame performs, on the same context,
   * which IsoRenderer owns and which is current (setRegistry has run before the boot warm-up;
   * no other GL user runs during the boot window). The per-frame caps are the effective ones
   * (pageUploadsPerFrame / streamUploadsPerFrame: boosted while a warm-up window runs, base 2
   * otherwise): the tick resets the same counters beginFrame resets, to the same limits.
   */
  /** ADR-797: the frame-equivalent upload bookkeeping — per-frame counter reset + upload-waiter
   *  release — shared by pumpWarmupTick and warmupDrain. Page-ins parked at the upload turn are
   *  released only here or in beginFrame, so any no-render wait must drive it or they never land. */
  private uploadTick(): void {
    this.streamStarts = 0; this.uploadsThisFrame = 0; this.uploadMsThisFrame = 0;
    while (this.uploadWaiters?.length && this.uploadsThisFrame < this.pageUploadsPerFrame() && (this.uploadMsThisFrame ?? 0) < PAGE_IN_UPLOAD_BUDGET_MS) { this.uploadsThisFrame++; this.uploadWaiters.shift()!(); }
  }
  pumpWarmupTick(): void {
    this.uploadTick();
    if (this.queue.length) this.pump();
    this.releaseWarm(); // ADR-797: warm-up ticks drive the gated background warm like frames do
  }
  /** ADR-374: slots of the main manifest stream-sheet pool (24 desktop / 12 low-memory) — the
   * warm-up page budget clamps to it. The oversize stream pool (2 / 1 slots) is not counted:
   * the clamp is conservative. Undefined when no stream pool is planned yet. */
  streamPoolSlots(): number | undefined {
    return this.pools?.find((p) => p.cls === "stream")?.lru.capacity;
  }
  /**
   * ADR-370: warm-up window — request the first-view / visible-pin lazy pages first, at
   * near-player priority, and wait (bounded) for them to land before the first paint.
   * Reuses request()/pump()/pageIn: prio WARMUP_PRIO (1) is <= PRIO_NEAR, so the pages are
   * budget-exempt like near art, but != 0, so they still go through the per-frame upload turn
   * (PAGE_UPLOADS_PER_FRAME) and never jump the local player's own pages. A timeout never
   * blocks boot: the caller continues with a soft start, and the world-ready warm-up
   * (main.ts drainFirstView) retries the drain once the player has spawned.
   *
   * ADR-374: the wait loop used to idle — beginFrame() is the only place that resets
   * streamStarts / uploadsThisFrame, and it only runs during a rendered frame, which does not
   * exist yet at boot (iso is assigned after IsoView.create resolves). After 2 stream starts +
   * 2 GPU uploads both gates stalled, so the 1500 ms window expired with ~2 pages landed and
   * the first view still blurry. Each poll now gap-fills with pumpWarmupTick() when no rendered
   * frame has run since the last poll, so the window becomes real page-ins instead of idle
   * waiting. When frames ARE running (world entry), beginFrame already pumps and the tick
   * stays out of the way — at most one extra pump per poll, each bounded by the same 2/frame
   * caps, inside the same bounded window. The request count is clamped to the stream pool
   * (warmupPageBudget): a 12-slot low-memory pool caps at 12 pages, not 24.
   */
  async warmupFirstView(keys: Iterable<string>, opts: { firstView?: Iterable<string>; maxPages?: number; timeoutMs?: number } = {}): Promise<WarmupResult> {
    // ADR-545: a warm-up window IS the loading overlay — page-ins run at the boosted rate for its whole duration.
    const prevBoost = this.loadingBoost; this.loadingBoost = true;
    try {
    const t0 = Date.now();
    const firstView = new Set(opts.firstView ?? []);
    const ordered = sortWarmupKeys([...new Set(keys)], firstView).filter((k) => isWarmupCandidate(k, firstView));
    const maxPages = warmupPageBudget(this.streamPoolSlots(), opts.maxPages ?? WARMUP_MAX_PAGES);
    const timeoutMs = Math.max(0, opts.timeoutMs ?? WARMUP_WINDOW_MS);
    const want: AtlasRT[] = [];
    const poolWant = new Map<number, number>();
    let alreadyResident = 0, skipped = 0;
    for (const k of ordered) {
      const a = this.atlases.find((x) => x.key === k);
      if (!a) { skipped++; continue; }
      if (!a.lazy) { alreadyResident++; continue; } // resident atlases are already on the GPU
      if (a.lazy.state === 2) { alreadyResident++; continue; }
      // ADR-553: body-pool pages have a dedicated slot each (never evicted, never competing for
      // stream-pool slots), so the stream-pool page budget must not squeeze out a first-view
      // character's body — the ADR-544 drain is what dresses bots/AI humans before the overlay
      // lifts. (this.pools is undefined on the ADR-370 prototype fakes: the guard keeps them on
      // the old counted behaviour.)
      const isBodyPage = this.pools?.[a.lazy.pool]?.cls === "body";
      if (!isBodyPage && want.length >= maxPages) { skipped++; continue; }
      // ADR-837: respect each pool's own slot capacity (e.g. oversize stream pool has 2 slots,
      // not 24) so we never request pages into a full pool and then spin for 5 s waiting on
      // refused pages that were never enqueued.
      const p = a.lazy.pool !== undefined ? this.pools?.[a.lazy.pool] : undefined;
      if (p) {
        if (typeof this.poolOn === "function" && !this.poolOn(p, WARMUP_PRIO)) { skipped++; continue; }
        const used = poolWant.get(a.lazy.pool) ?? 0;
        if (used >= p.lru.capacity) { skipped++; continue; }
        poolWant.set(a.lazy.pool, used + 1);
      }
      want.push(a);
    }
    if (firstView.size === 0 && this.bootWarmedKeys) for (const a of want) this.bootWarmedKeys.add(a.key);
    else if (this.bootWarmedKeys) for (const k of firstView) this.bootWarmedKeys.delete(k);
    for (const a of want) this.request(a, WARMUP_PRIO);
    const g = this.gen;
    const deadline = t0 + timeoutMs;
    let lastFrame = this.frame;
    const hasPools = want.some((a) => a.lazy?.pool !== undefined && !!this.pools?.[a.lazy.pool]);
    const stillWorking = (): boolean => hasPools
      ? want.some((a) => a.lazy!.state === 1 || this.queue.includes(a))
      : want.some((a) => a.lazy!.state !== 2);
    while (g === this.gen && stillWorking() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, WARMUP_POLL_MS));
      // ADR-374: pump while no rendered frame is doing it — the boot window has no frames at all.
      if (g === this.gen && stillWorking() && this.frame === lastFrame) this.pumpWarmupTick();
      lastFrame = this.frame;
    }
    const landed = want.filter((a) => a.lazy!.state === 2).length;
    // ADR-898: refused = want pages neither resident, queued, nor in flight at exit. The wait
    // loop above already exits early for these when pools exist (stillWorking only tracks
    // state-1/queued), so without this count the caller could not tell "refused, draw the
    // fallback" from "still landing" — and the entry drain waited on them to its safety bound
    // (phone: 180 s at "(0 pages left)" with the generic queue empty).
    const refused = want.filter((a) => a.lazy!.state === 0 && !this.queue.includes(a)).length;
    return { requested: want.length, alreadyResident, resident: alreadyResident + landed, stillPending: want.length - landed, refused, skipped, ms: Date.now() - t0, timedOut: want.some((a) => a.lazy!.state !== 2) };
    } finally { this.loadingBoost = prevBoost; }
  }
  /** ADR-370: lazy page keys for sprites (deduped, first-seen order) — the caller passes the sprites in the first view so they sort tier 0 in warmupFirstView. */
  warmupKeysForSprites(spriteIds: Iterable<number>): string[] {
    const out: string[] = []; const seen = new Set<string>();
    for (const id of spriteIds) { const k = this.pageKey(id); if (k && !seen.has(k)) { seen.add(k); out.push(k); } }
    return out;
  }
  /**
   * ADR-370: wait (bounded) for the page-in queue to drain — used after the world is ready, while the
   * second loading screen still covers the first frames, so the overlay lifts onto a sharp frame.
   * Returns immediately when nothing is queued (no draws have requested pages yet).
   * ADR-545: the drain runs under the loading overlay, so page-ins run at the boosted rate for its duration.
   */
  async warmupDrain(timeoutMs: number = WARMUP_WINDOW_MS): Promise<{ pending: number; ms: number; drained: boolean }> {
    const prevBoost = this.loadingBoost; this.loadingBoost = true;
    try {
    const t0 = Date.now(); const deadline = t0 + Math.max(0, timeoutMs);
    // ADR-896: the drain condition counts only first-view work. Speculative deferred/zombie
    // warm pages in the queue/inflight are not on screen; counting them let the drain churn
    // warm until the cap and enter with the queue still full (page-ins continuing into the
    // first controllable seconds). Warm keeps trickling after entry (entry-held, ADR-896).
    const isWarm = (a: AtlasRT): boolean => { const c = this.poolOfA(a)?.cls; return c === "deferred" || c === "zombie"; };
    const pendingNow = (): number => this.queue.filter((a) => !isWarm(a)).length
      + Math.max(0, this.inflight - (this.atlases ?? []).filter((a) => a.lazy?.state === 1 && isWarm(a)).length);
    while (Date.now() < deadline) {
      // ADR-797: drive the upload bookkeeping per poll — page-ins parked at the upload turn
      // (ADR-795/797 gates) are released only by beginFrame / an upload tick, and this drain is
      // a no-render phase: polling bare left them parked forever once the gated warm started
      // pages after the last tick (the drain timed out with a full PAGE_CONCURRENCY of uploads
      // waiting). Bookkeeping only, not the queue pump: queued pages still start via pump() on
      // completions/requests, exactly as before this batch.
      this.uploadTick();
      if (pendingNow() === 0) return { pending: 0, ms: Date.now() - t0, drained: true };
      await new Promise((r) => setTimeout(r, WARMUP_POLL_MS));
    }
    const pending = pendingNow();
    return { pending, ms: Date.now() - t0, drained: pending === 0 };
    } finally { this.loadingBoost = prevBoost; }
  }
  /** Atlas key of a sprite's streamed page (null when resident / not streamed). */
  pageKey(spriteId: number): string | null { return this.lazyOf(spriteId)?.key ?? null; }
  /** Streamed wearable atlases resident / known. */
  isStreamed(spriteId: number): boolean { return !!this.lazyOf(spriteId); }
  get vramStats(): VramStats & { pools: { cls: PoolClass; scale: number; slots: number; layers: number; resident: number; slotMB: number; /** ADR-900: measured MB of the pool's layers at its storage class + side layers */ mb: number; storage: PoolStorage }[]; poolScale: number; layerSize: number; downscale: number; coldDownscale: number; hotAtlases: number; coldAtlases: number; /** ADR-548: cold-tier resident bytes at fitted scale (see coldAtlasBytes). ADR-553: bodyPages is the last rebuild's eager body-page count, not the pool size. */ coldAtlasBytes: number; bodyPages: number; pageMapMismatches: number; pageMapRepairs: number; pageMapGeneration: number } {
    return { ...this.vram.stats(), poolScale: this.pools[0]?.k ?? 0, pageMapMismatches: this.pageMapMismatches ?? 0, pageMapRepairs: this.pageMapRepairs ?? 0, pageMapGeneration: this.pageMapGeneration ?? 0, pools: this.pools.map((p) => ({ cls: p.cls, scale: p.k, slots: p.lru.capacity, layers: p.layers, resident: p.lru.size, slotMB: +(p.slotBytes / 1048576).toFixed(1), mb: this.poolMB(p), storage: p.own?.palette ? "palette" as const : p.shared ? "shared" as const : p.own?.fmt != null ? "comp" as const : p.own ? "rgbaOwn" as const : "shared" as const })), layerSize: this.layerSize, downscale: this.downscale, coldDownscale: this.coldDownscale, hotAtlases: this.tiers.hot.length, coldAtlases: this.tiers.cold.length, coldAtlasBytes: this.coldAtlasBytes(), bodyPages: this.eagerBodyPages };
  }
  private request(a: AtlasRT, prio = Infinity): void {
    if (this.ctxLost) return;
    const p = this.poolOfA(a); if (!p || !this.poolOn(p, prio) || a.lazy!.state !== 0) return;
    const qi = this.queue.indexOf(a);
    if (qi >= 0) { if (prio < (a.lazy!.prio ?? Infinity)) { a.lazy!.prio = prio; this.queue.splice(qi, 1); this.enqueue(a); } return; }
    if (this.budgetRefused(a, p, prio)) return; // ADR-896: never decode a page the budget will refuse
    if (!p.lru.canAllocate(a.key, this.frame, prio)) return; // every slot holds a nearer page in use: keep the fallback, retry later
    if (p.cls === "stream") this.noteEntryWant(); // ADR-575: a burst of new stream wants is an entry signature
    a.lazy!.prio = prio; this.enqueue(a); this.vram.pending = this.queue.length + this.inflight; this.pump();
  }
  /** Insert by priority (local player first, then by distance). */
  private enqueue(a: AtlasRT): void { const pr = a.lazy!.prio ?? Infinity; let i = this.queue.length; while (i > 0 && (this.queue[i - 1]!.lazy!.prio ?? Infinity) > pr) i--; this.queue.splice(i, 0, a); }
  /** ADR-797: a stream page is queued or in flight — view traffic the background warm must yield to. */
  private streamBusy(): boolean {
    if (this.queue.some((q) => this.poolOfA(q)?.cls === "stream")) return true;
    return this.inflight > 0 && this.atlases.some((a) => a.lazy?.state === 1 && this.poolOfA(a)?.cls === "stream");
  }
  /** ADR-797: trickle the deferred/zombie warm backlog into the queue (ADR-651's warm, gated):
   *  at most WARM_RELEASE_BATCH pages per drive, only while the stream queue is empty, so a mid-play
   *  rebuild cannot park 100+ cold pages ahead of the art the player is walking into. Driven from
   *  rebuild end, pump() (every page-in completion re-drives it, so a quiet scene warms steadily)
   *  and beginFrame / pumpWarmupTick (so it also advances while nothing is in flight). */
  private lastSyncCheckFrame = -100;
  get hasFault(): boolean { return this.oomFlag || this.pageFaults > 0; }
  /** ADR-831/832: only pay the synchronous gl.getError() GPU-process round trip on mobile page-ins
   *  immediately after an OOM/fault, or rate-limited (every 30 frames) when >= 92% of VRAM budget. */
  private shouldSyncCheckUpload(slotBytes: number, tintUpload = false): boolean {
    if (!this.syncChecks) return false;
    // ADR-899: a tintmask upload always checks on sync-check (mobile) budgets — a silently
    // failed mask upload left the TintMask bit set over a zero mask (greyscale-white ghost)
    // while the page counted resident. The error path below then fails the page instead.
    if (tintUpload) return true;
    if (this.oomFlag || this.pageFaults > 0) return true;
    if (this.vram.residentBytes + this.vram.streamedBytes + slotBytes < this.vram.budgetBytes * 0.85) return false;
    if (this.frame - this.lastSyncCheckFrame < 30) return false;
    this.lastSyncCheckFrame = this.frame;
    return true;
  }
  private releaseWarm(): void {
    if (!this.warmPending || this.warmReleasing || this.contextLost) return;
    if (this.frame < this.warmHoldUntilFrame) return; // ADR-896: entry hold — first controllable seconds stay clear
    if (this.streamBusy()) return;
    // ADR-831: during live gameplay (loading overlay down), back off speculative background warming
    // whenever frames are over budget so cold createImageBitmap/upload chains never choke gameplay.
    let batch = WARM_RELEASE_BATCH;
    if (this.loadingBoost !== true && this.lastFrameMs > PAGE_IN_FRAME_BUDGET_MS) {
      if (this.inflight > 0 || this.queue.length > 0) return;
      if (this.lastFrameMs > 24 && this.frame - this.lastWarmFrame < 10) return;
      batch = 1;
    }
    this.warmReleasing = true;
    try {
      const coldAll = this.atlases.filter((a) => a.lazy && a.lazy.state === 0 && (this.poolOfA(a)?.cls === "deferred" || this.poolOfA(a)?.cls === "zombie"));
      if (!coldAll.length) { this.warmPending = false; return; }
      // ADR-896: budget-refused warm pages are negative-cached; skip them so the batch
      // slots go to pages that can actually land (warm stays pending for the refused).
      const cold = coldAll.filter((a) => !this.refusalBackedOff(a));
      if (!cold.length) return;
      const prioOf = (k: string): number => k.startsWith("adr636_") ? 48 : ZOMBIE_SHEET_RE.test(k) ? 56 : 64;
      cold.sort((x, y) => prioOf(x.key) - prioOf(y.key));
      this.lastWarmFrame = this.frame;
      for (const a of cold.slice(0, batch)) this.request(a, prioOf(a.key));
    } finally { this.warmReleasing = false; }
  }
  private pump(): void {
    if (this.contextLost) return; // ADR-894: page-ins keep landing in the old arrays during staging; the swap-time snapshot restores them
    while (this.inflight < PAGE_CONCURRENCY && this.queue.length) {
      // stream sheets: at most the effective per-frame cap (streamUploadsPerFrame: base STREAM_UPLOADS_PER_FRAME,
      // boosted while the loading overlay is up or frames leave headroom) page-in starts per frame (the rest wait)
      const qi = this.streamStarts >= this.streamUploadsPerFrame() ? this.queue.findIndex((q) => this.poolOfA(q)?.cls !== "stream") : 0; if (qi < 0) break;
      const a = this.queue.splice(qi, 1)[0]!; const g = this.gen;
      const pr = a.lazy!.prio ?? Infinity; const p = this.poolOfA(a); if (!p || !this.poolOn(p, pr) || !p.lru.canAllocate(a.key, this.frame, pr)) continue;
      if (this.budgetRefused(a, p, pr)) continue; // ADR-896: budget filled since enqueue — refuse before decode
      if (p.cls === "stream") this.streamStarts++;
      a.lazy!.state = 1; this.inflight++;
      this.pageIn(a, g).catch((e: unknown) => { reportRenderError(`atlas page-in ${a.key}`, e); if (g === this.gen) a.lazy!.state = 0; })
        .finally(() => { this.inflight--; this.vram.pending = this.queue.length + this.inflight; this.pump(); });
    }
    this.releaseWarm(); // ADR-797: a completion may have drained the stream queue — the warm advances
  }
  private async pageIn(a: AtlasRT, g: number): Promise<void> {
    const p = this.poolOfA(a)!; const src = a.source;
    if (p.own) return this.pageInOwn(a, g, p);
    const p2 = p.k >= 2 ? src.pages?.find((q) => q.scale === 2) : undefined; const url = p2?.url ?? src.url; const ak = p.k >= 2 && !p2 ? 1 : p.k; // 1x-only sheet in a 2x pool
    const tintUrls = src.masks?.tintmask === undefined ? [] : Array.isArray(src.masks.tintmask) ? src.masks.tintmask : [src.masks.tintmask];
    const [img, tint, emi] = await Promise.all([this.loader(url), (async () => { if (!p.tint) return null; for (const u of tintUrls) { try { return await this.loader(u); } catch { /* next */ } } return null; })(),
      (async () => { if (!p.emis || !src.emissiveUrl) return null; try { return await this.loader(src.emissiveUrl); } catch { return null; } })()]);
    const W = Math.max(1, Math.round(a.lazy!.w1 * ak)), H = Math.max(1, Math.round(a.lazy!.h1 * ak));
    const chain = async (im: ImageLike, q: "high" | "pixelated"): Promise<ImageLike[]> => {
      const out: ImageLike[] = []; let w = W, h = H; let cur = im;
      const levels = Math.floor(Math.log2(this.layerSize)) + 1;
      for (let l = 0; l < levels; l++) {
        // ADR-795: through the ADR-190 slicer, not a bare createImageBitmap — Chrome runs the resize
        // synchronously inside the call, so an unsliced chain (up to ~12 levels x colour/tint/emissive)
        // was several ms of main-thread CPU per page, outside every budget. sliced() serializes the
        // resizes and yields a frame once the 6 ms slice is spent; the pixels are identical.
        if (cur.width !== w || cur.height !== h) cur = await sliced(() => createImageBitmap(cur as ImageBitmapSource, { resizeWidth: w, resizeHeight: h, resizeQuality: q, premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions) as Promise<ImageLike>);
        out.push(cur); if (w === 1 && h === 1) break; w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
      }
      return out;
    };
    const tintChain = async (im: ImageLike): Promise<ImageLike[]> => {
      const out: ImageLike[] = []; let w = W, h = H; let cur = im;
      const levels = Math.floor(Math.log2(this.layerSize)) + 1;
      for (let l = 0; l < levels; l++) {
        if (cur.width !== w || cur.height !== h) cur = await resizeTintMask(cur, w, h);
        out.push(cur); if (w === 1 && h === 1) break; w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
      }
      return out;
    };
    const [cc, tc, ec] = await Promise.all([chain(img, "high"), tint ? tintChain(tint) : Promise.resolve(null), emi ? chain(emi, "high") : Promise.resolve(null)]);
    if (g !== this.gen) return;
    // ADR-797: the upload turn is taken HERE, in the frame the upload actually happens — it used to be
    // taken before the mip chain above, so up to PAGE_CONCURRENCY page-ins could all pass the gate on
    // stale counters and then upload in the same later frame, blowing the per-frame upload budget.
    await this.uploadTurn(a.lazy!.prio ?? Infinity, p.cls);
    if (g !== this.gen) return;
    if (this.budgetRefused(a, p, a.lazy!.prio ?? Infinity)) { a.lazy!.state = 0; return; } // ADR-896 backstop (pre-decode check is in request/pump) // pages count against the budget
    if (this.contextLost) { a.lazy!.state = 0; this.ctxStats.uploadsSkipped++; return; }
    const slot = p.lru.allocate(a.key, this.frame, a.lazy!.prio ?? Infinity);
    if (!slot) { a.lazy!.state = 0; return; } // pool full of pages drawn this frame: retried on next pageReady
    if (slot.evicted !== undefined) {
      const ev = this.atlases.find((x) => x.key === slot.evicted);
      if (ev?.lazy) { ev.lazy.state = 0; ev.layer = -1; this.writeFrames(ev, this.table, this.tintRowMap, true); }
      this.vram.evict(p.slotBytes); this.refusalBackoff?.clear(); // ADR-896: eviction frees budget — refused pages may retry
    }
    const layer = p.first + Math.floor(slot.slot / p.perLayer), si = slot.slot % p.perLayer;
    const px = (si % p.cols) * p.pw, py = Math.floor(si / p.cols) * p.ph;
    const gl = this.gl; gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const checkErr = this.shouldSyncCheckUpload(p.slotBytes, !!tc); // ADR-899: tintmask upload errors fail the page
    const pre = checkErr && this.oomFlag ? gl.getError() : gl.NO_ERROR; if (pre === gl.OUT_OF_MEMORY) this.onFault?.("page", `GL_OUT_OF_MEMORY pending before page-in ${a.key}`);
    const maxL = this.texLevels || Math.floor(Math.log2(this.layerSize)) + 1;
    const upT0 = now(); // ADR-795: the upload section's ms feed the per-frame upload budget (uploadTurn)
    let upAccounted = 0;
    const accountUpload = (): void => { const d = now() - upT0 - upAccounted; upAccounted += d; this.uploadMsThisFrame += d; };
    // ADR-797: colour levels upload one by one; between levels the frame's upload budget is
    // re-checked (uploadBudgetPause), so one big page's level chain yields mid-chain once the
    // budget is spent instead of landing as a single unbudgeted burst — and the spend is accounted
    // per level, so the NEXT page-in's turn gate sees this page's cost in the same frame. A pause
    // can span a rebuild: slot/layer were computed from the old layout, so a gen change aborts the
    // upload (the new layout's restore / pageReady re-requests the page).
    if (this.tex) {
      const levels = cc.slice(0, maxL);
      for (let l = 0; l < levels.length; l++) {
        if (l > 0) { accountUpload(); await this.uploadBudgetPause(a.lazy!.prio ?? Infinity, p.cls); if (g !== this.gen) return; }
        const im = levels[l]!;
        // ADR-894: rebind + re-assert pixel-store every level — a budget pause can interleave
        // a staged swap's copies (or a renderer frame) that rebound unit 0 meanwhile.
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, l, px >> l, py >> l, layer, im.width, im.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource);
      }
    }
    if (tc && this.tintMaskTex) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tintMaskTex); tc.slice(this.sideShift, this.sideShift + Math.max(1, maxL - this.sideShift)).forEach((im, l) => this.sideUpload("tint", l, px >> (l + this.sideShift), py >> (l + this.sideShift), sideIndex(this.sideWindows.tint, layer), im.width, im.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource)); }
    // emissive (vehicle lights): cold tier, stored like the tint mask at side resolution (layerSize >> this.sideShift)
    if (ec && this.emisTex) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.emisTex); ec.slice(this.sideShift, this.sideShift + Math.max(1, maxL - this.sideShift)).forEach((im, l) => this.sideUpload("emis", l, px >> (l + this.sideShift), py >> (l + this.sideShift), sideIndex(this.sideWindows.emis, layer), im.width, im.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource)); }
    accountUpload();
    for (const im of [...cc, ...(tc ?? []), ...(ec ?? [])]) if (im !== img && im !== tint && im !== emi && typeof (im as ImageBitmap).close === "function") (im as ImageBitmap).close();
    for (const im of [img, tint, emi]) if (im && typeof (im as ImageBitmap).close === "function") (im as ImageBitmap).close();
    if (this.droppedByLoss(a, p)) { if (checkErr) gl.getError(); return; }
    const err = checkErr ? gl.getError() : gl.NO_ERROR;
    if (err !== gl.NO_ERROR) {
      // the driver refused the upload (Mali commits pages lazily: OOM shows up here, not at texStorage3D); free the slot,
      // keep the body-only fallback and report so the renderer steps down its fallback ladder
      p.lru.remove(a.key); a.lazy!.state = 0; a.layer = -1; this.pageFaults++;
      const msg = `page-in ${a.key}: ${err === gl.OUT_OF_MEMORY ? "OUT_OF_MEMORY" : "0x" + err.toString(16)}`;
      if (this.uploadErrors.length < 32) this.uploadErrors.push(msg); this.onFault?.("page", msg); return;
    }
    a.layer = layer; a.px = px; a.py = py; a.scale = ak;
    a.masks = tc ? { tintmask: { width: W, height: H } as ImageLike } : {}; // flag only (CPU pixels released)
    a.emis = ec ? ({ width: W, height: H } as ImageLike) : null; // flag only
    this.writeFrames(a, this.table, this.tintRowMap);
    a.lazy!.state = 2; this.vram.pageIn(p.slotBytes);
  }

  /** KTX2 page-ins (compressed colour) and KTX2 mask decodes, PNG fallbacks (diag). */
  ktx2Stats = { colour: 0, masks: 0, pngFallback: 0, failed: 0 };
  /**
   * Page-in for the wear pool's own array: colour from KTX2 (ETC1S -> probe target, compressedTexSubImage3D, level 0 only)
   * or PNG (RGBA8, only the allocated levels); tint mask from the UASTC KTX2 twin (decoded to RGBA, side resolution) or PNG.
   */
  private async pageInOwn(a: AtlasRT, g: number, p: Pool): Promise<void> {
    const src = a.source; const o = p.own!; const gl = this.gl;
    if (o.palette) return this.pageInPalette(a, g, p); // ADR-647 stage B: palette pools never touch poolTex
    const os = this.ownSource(a, p.k); const p2 = p.k >= 2 ? src.pages?.find((q) => q.scale === 2) : undefined;
    const ak = o.fmt !== null ? os.scale : p.k >= 2 && !p2 ? 1 : p.k; // stored scale (1x-only sheet in a 2x pool: 1)
    const W = Math.max(1, Math.round(a.lazy!.w1 * ak)), H = Math.max(1, Math.round(a.lazy!.h1 * ak));
    const tintUrls = src.masks?.tintmask === undefined ? [] : Array.isArray(src.masks.tintmask) ? src.masks.tintmask : [src.masks.tintmask];
    // ADR-832: route mip resizes through the ADR-190/795 frame slicer so entering a new biome/POI never blocks a frame with back-to-back synchronous createImageBitmap resizes.
    const bmp = (im: ImageLike | ImageData, w: number, h: number, q: "high" | "pixelated") => sliced(() => createImageBitmap(im as ImageBitmapSource, { resizeWidth: w, resizeHeight: h, resizeQuality: q, premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions) as Promise<ImageLike>);
    const colourP = (async (): Promise<{ kt: Awaited<ReturnType<typeof loadKtx2>>; levels: ImageLike[] }> => {
      if (o.fmt !== null && os.url && this.compressedCaps) { const kt = await loadKtx2(os.url, this.compressedCaps, false); if (kt && kt.target === o.target && kt.levels.length > os.base) return { kt, levels: [] }; }
      if (o.fmt !== null) return { kt: null, levels: [] }; // compressed array cannot take RGBA: page fails (body-only)
      const im = await this.loader(p2?.url ?? src.url); const out: ImageLike[] = []; let w = W, h = H, cur: ImageLike = im;
      for (let l = 0; l < o.levels; l++) { if (cur.width !== w || cur.height !== h) cur = await bmp(cur, w, h, "high"); out.push(cur); w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
      return { kt: null, levels: out };
    })();
    const sideW = Math.max(1, W >> this.sideShift), sideH = Math.max(1, H >> this.sideShift);
    const tintP = (async (): Promise<ImageLike[] | null> => {
      if (!p.tint) return null;
      let base: ImageLike | null = null;
      const k2 = os.scale >= 2 ? (p2 as { masksKtx2?: Partial<Record<MaskName, string>> } | undefined)?.masksKtx2?.tintmask ?? src.masksKtx2?.tintmask : src.masksKtx2?.tintmask; if (k2) { const r = await loadKtx2Rgba(k2); if (r) { base = await resizeTintMask(new ImageData(new Uint8ClampedArray(r.data), r.width, r.height), sideW, sideH); this.ktx2Stats.masks++; } }
      if (!base) for (const u of tintUrls) { try { base = await this.loader(u); break; } catch { /* next */ } }
      if (!base) return null;
      const out: ImageLike[] = []; let w = sideW, h = sideH, cur = base; const n = Math.floor(Math.log2(Math.max(1, this.layerSize >> this.sideShift))) + 1;
      for (let l = 0; l < n; l++) { if (cur.width !== w || cur.height !== h) cur = await resizeTintMask(cur, w, h); out.push(cur); if (w === 1 && h === 1) break; w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
      return out;
    })();
    const emisP = (async (): Promise<ImageLike[] | null> => {
      if (!p.emis || !src.emissiveUrl) return null; let cur: ImageLike; try { cur = await this.loader(src.emissiveUrl); } catch { return null; }
      const out: ImageLike[] = []; let w = sideW, h = sideH; const n = Math.floor(Math.log2(Math.max(1, this.layerSize >> this.sideShift))) + 1;
      for (let l = 0; l < n; l++) { if (cur.width !== w || cur.height !== h) cur = await bmp(cur, w, h, "high"); out.push(cur); if (w === 1 && h === 1) break; w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
      return out;
    })();
    const [col, tc, ec] = await Promise.all([colourP, tintP, emisP]);
    await this.uploadTurn(a.lazy!.prio ?? Infinity, p.cls);
    if (g !== this.gen) return;
    if (!col.kt && !col.levels.length) { this.ktx2Stats.failed++; a.lazy!.state = 0; return; }
    if (col.kt) this.ktx2Stats.colour++; else if (src.ktx2 && this.ktx2Target) this.ktx2Stats.pngFallback++;
    if (this.budgetRefused(a, p, a.lazy!.prio ?? Infinity)) { a.lazy!.state = 0; return; } // ADR-896 backstop (pre-decode check is in request/pump)
    if (this.contextLost) { a.lazy!.state = 0; this.ctxStats.uploadsSkipped++; return; }
    const slot = p.lru.allocate(a.key, this.frame, a.lazy!.prio ?? Infinity);
    if (!slot) { a.lazy!.state = 0; return; }
    if (slot.evicted !== undefined) {
      const ev = this.atlases.find((x) => x.key === slot.evicted);
      if (ev?.lazy) { ev.lazy.state = 0; ev.layer = -1; this.writeFrames(ev, this.table, this.tintRowMap, true); }
      this.vram.evict(p.slotBytes); this.refusalBackoff?.clear(); // ADR-896: eviction frees budget — refused pages may retry
    }
    const layer = p.first + Math.floor(slot.slot / p.perLayer), si = slot.slot % p.perLayer;
    const px = (si % p.cols) * p.pw, py = Math.floor(si / p.cols) * p.ph;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const checkErr = this.shouldSyncCheckUpload(p.slotBytes, !!tc); // ADR-899: tintmask upload errors fail the page
    if (checkErr && this.oomFlag) gl.getError();
    const upT0 = now(); // ADR-795: own-pool uploads feed the same per-frame upload budget as pageIn's
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.poolTex);
    if (col.kt) {
      // full chain: pool level l <- file level base + l at (px >> l, py >> l) (16px pitch keeps both 4-aligned up to l = 2);
      // block data covers ceil4 sizes, so the sub-rect is the level size rounded up to 4 (never past the slot pitch)
      for (let l = 0; l < o.levels; l++) {
        const data = col.kt.levels[os.base + l]; if (!data) break;
        const S = Math.max(1, this.layerSize >> l), lw = Math.max(1, col.kt.width >> (os.base + l)), lh = Math.max(1, col.kt.height >> (os.base + l));
        const w4 = Math.min(S - (px >> l), Math.ceil(lw / 4) * 4), h4 = Math.min(S - (py >> l), Math.ceil(lh / 4) * 4);
        gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, l, px >> l, py >> l, layer - this.poolFirst, w4, h4, 1, o.fmt!, data);
      }
    } else col.levels.forEach((im, l) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, l, px >> l, py >> l, layer - this.poolFirst, im.width, im.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource));
    if (tc && this.tintMaskTex) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tintMaskTex); tc.forEach((im, l) => this.sideUpload("tint", l, px >> (l + this.sideShift), py >> (l + this.sideShift), sideIndex(this.sideWindows.tint, layer), im.width, im.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource)); }
    if (ec && this.emisTex) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.emisTex); ec.forEach((im, l) => this.sideUpload("emis", l, px >> (l + this.sideShift), py >> (l + this.sideShift), sideIndex(this.sideWindows.emis, layer), im.width, im.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource)); }
    this.uploadMsThisFrame += now() - upT0;
    for (const im of [...col.levels, ...(tc ?? []), ...(ec ?? [])]) if (typeof (im as ImageBitmap).close === "function") (im as ImageBitmap).close();
    if (this.droppedByLoss(a, p)) { if (checkErr) gl.getError(); return; }
    const err = checkErr ? gl.getError() : gl.NO_ERROR;
    if (err !== gl.NO_ERROR) {
      p.lru.remove(a.key); a.lazy!.state = 0; a.layer = -1; this.pageFaults++;
      const msg = `page-in ${a.key}${col.kt ? " (ktx2 " + o.target + ")" : ""}: ${err === gl.OUT_OF_MEMORY ? "OUT_OF_MEMORY" : "0x" + err.toString(16)}`;
      if (this.uploadErrors.length < 32) this.uploadErrors.push(msg); this.onFault?.("page", msg); return;
    }
    a.layer = layer; a.px = px; a.py = py; a.scale = ak;
    a.masks = tc ? { tintmask: { width: W, height: H } as ImageLike } : {};
    a.emis = ec ? ({ width: W, height: H } as ImageLike) : null;
    this.writeFrames(a, this.table, this.tintRowMap);
    a.lazy!.state = 2; this.vram.pageIn(p.slotBytes);
  }
  /**
   * ADR-647 stage B — page-in for a palette pool (body/wear when the palette flag is on).
   * Decode is PNG only: a KTX2 twin is lossy by construction and must never feed a bit-exact palette
   * page. The decoded page is palette-encoded (encodePalette refuses > 65536 colours, so a page that
   * outgrows its pool's index width fails here and keeps the body-only fallback), then uploaded as
   * three sub-rects at the slot's layer: index, palette, and the MID mip chain (explicit levels,
   * box-downscaled on the CPU — never generateMipmap, so minification is identical on every GPU).
   * Tint mask / emissive side uploads are the same as pageInOwn's; eviction reuses the pool LRU, and
   * an evicted page's stale palette layer is never sampled again because writeFrames clears its rows.
   * The sprite shader still samples the RGBA arrays until stage C lands (flag ships off), so this
   * path is exercised by its own gate, not by live rendering.
   */
  private async pageInPalette(a: AtlasRT, g: number, p: Pool): Promise<void> {
    const src = a.source; const o = p.own!; const gl = this.gl; const bpi = o.palette!;
    const pal = this.palTex.get(p.cls);
    const p2 = p.k >= 2 ? src.pages?.find((q) => q.scale === 2) : undefined;
    const ak = p.k >= 2 && !p2 ? 1 : p.k; // 1x-only sheet in a 2x pool: 1
    const W = Math.max(1, Math.round(a.lazy!.w1 * ak)), H = Math.max(1, Math.round(a.lazy!.h1 * ak));
    const tintUrls = src.masks?.tintmask === undefined ? [] : Array.isArray(src.masks.tintmask) ? src.masks.tintmask : [src.masks.tintmask];
    // ADR-832: route mip resizes through the ADR-190/795 frame slicer so palette-pool page-ins yield across frames.
    const bmp = (im: ImageLike | ImageData, w: number, h: number, q: "high" | "pixelated") => sliced(() => createImageBitmap(im as ImageBitmapSource, { resizeWidth: w, resizeHeight: h, resizeQuality: q, premultiplyAlpha: "none", colorSpaceConversion: "none" } as ImageBitmapOptions) as Promise<ImageLike>);
    const colourP = (async (): Promise<PalettePageData | null> => {
      try {
        const im = await this.loader(p2?.url ?? src.url);
        return await this.paletteEncoder(im, W, H); // ADR-649: the encoder owns (and closes) the bitmap
      } catch { return null; }
    })();
    const sideW = Math.max(1, W >> this.sideShift), sideH = Math.max(1, H >> this.sideShift);
    const tintP = (async (): Promise<ImageLike[] | null> => {
      if (!p.tint) return null;
      let base: ImageLike | null = null;
      const k2 = ak >= 2 ? (p2 as { masksKtx2?: Partial<Record<MaskName, string>> } | undefined)?.masksKtx2?.tintmask ?? src.masksKtx2?.tintmask : src.masksKtx2?.tintmask; if (k2) { const r = await loadKtx2Rgba(k2); if (r) { base = await resizeTintMask(new ImageData(new Uint8ClampedArray(r.data), r.width, r.height), sideW, sideH); this.ktx2Stats.masks++; } }
      if (!base) for (const u of tintUrls) { try { base = await this.loader(u); break; } catch { /* next */ } }
      if (!base) return null;
      const out: ImageLike[] = []; let w = sideW, h = sideH, cur = base; const n = Math.floor(Math.log2(Math.max(1, this.layerSize >> this.sideShift))) + 1;
      for (let l = 0; l < n; l++) { if (cur.width !== w || cur.height !== h) cur = await resizeTintMask(cur, w, h); out.push(cur); if (w === 1 && h === 1) break; w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
      return out;
    })();
    const emisP = (async (): Promise<ImageLike[] | null> => {
      if (!p.emis || !src.emissiveUrl) return null; let cur: ImageLike; try { cur = await this.loader(src.emissiveUrl); } catch { return null; }
      const out: ImageLike[] = []; let w = sideW, h = sideH; const n = Math.floor(Math.log2(Math.max(1, this.layerSize >> this.sideShift))) + 1;
      for (let l = 0; l < n; l++) { if (cur.width !== w || cur.height !== h) cur = await bmp(cur, w, h, "high"); out.push(cur); if (w === 1 && h === 1) break; w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
      return out;
    })();
    const [page, tc, ec] = await Promise.all([colourP, tintP, emisP]);
    await this.uploadTurn(a.lazy!.prio ?? Infinity, p.cls);
    if (g !== this.gen) return;
    // No pixels (no canvas / failed decode), too many colours, a page wider than its pool's index,
    // or textures never allocated (no upload yet): fail like the KTX2 path — body-only fallback.
    if (!page || page.bytesPerIndex !== bpi || !pal) { this.paletteStats.failed++; a.lazy!.state = 0; return; }
    if (this.budgetRefused(a, p, a.lazy!.prio ?? Infinity)) { a.lazy!.state = 0; return; } // ADR-896 backstop (pre-decode check is in request/pump)
    if (this.contextLost) { a.lazy!.state = 0; this.ctxStats.uploadsSkipped++; return; }
    const slot = p.lru.allocate(a.key, this.frame, a.lazy!.prio ?? Infinity);
    if (!slot) { a.lazy!.state = 0; return; }
    if (slot.evicted !== undefined) {
      const ev = this.atlases.find((x) => x.key === slot.evicted);
      if (ev?.lazy) { ev.lazy.state = 0; ev.layer = -1; this.writeFrames(ev, this.table, this.tintRowMap, true); }
      this.vram.evict(p.slotBytes); this.refusalBackoff?.clear(); // ADR-896: eviction frees budget — refused pages may retry
    }
    const layer = p.first + Math.floor(slot.slot / p.perLayer), si = slot.slot % p.perLayer;
    const px = (si % p.cols) * p.pw, py = Math.floor(si / p.cols) * p.ph;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const checkErr = this.shouldSyncCheckUpload(p.slotBytes, !!tc); // ADR-899: tintmask upload errors fail the page
    if (checkErr && this.oomFlag) gl.getError();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pal.indexTex);
    if (bpi === 1) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot.slot, W, H, 1, gl.RED_INTEGER, gl.UNSIGNED_BYTE, page.index);
    else gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot.slot, W, H, 1, gl.RG_INTEGER, gl.UNSIGNED_BYTE, page.index);
    const palH = bpi === 1 ? 1 : 256;
    const full = new Uint8Array(256 * palH * 4); full.set(page.palette);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pal.paletteTex);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot.slot, 256, palH, 1, gl.RGBA, gl.UNSIGNED_BYTE, full);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pal.midTex);
    page.mid.forEach((m, l) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, l, 0, 0, slot.slot, m.w, m.h, 1, gl.RGBA, gl.UNSIGNED_BYTE, m.data));
    if (tc && this.tintMaskTex) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tintMaskTex); tc.forEach((im, l) => this.sideUpload("tint", l, px >> (l + this.sideShift), py >> (l + this.sideShift), sideIndex(this.sideWindows.tint, layer), im.width, im.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource)); }
    if (ec && this.emisTex) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.emisTex); ec.forEach((im, l) => this.sideUpload("emis", l, px >> (l + this.sideShift), py >> (l + this.sideShift), sideIndex(this.sideWindows.emis, layer), im.width, im.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, im as TexImageSource)); }
    for (const im of [...(tc ?? []), ...(ec ?? [])]) if (typeof (im as ImageBitmap).close === "function") (im as ImageBitmap).close();
    if (this.droppedByLoss(a, p)) { if (checkErr) gl.getError(); return; }
    const err = checkErr ? gl.getError() : gl.NO_ERROR;
    if (err !== gl.NO_ERROR) {
      p.lru.remove(a.key); a.lazy!.state = 0; a.layer = -1; this.pageFaults++;
      const msg = `palette page-in ${a.key}: ${err === gl.OUT_OF_MEMORY ? "OUT_OF_MEMORY" : "0x" + err.toString(16)}`;
      if (this.uploadErrors.length < 32) this.uploadErrors.push(msg); this.onFault?.("page", msg); return;
    }
    a.layer = layer; a.px = px; a.py = py; a.scale = ak;
    a.palSlot = slot.slot; // ADR-647 stage C: writeFrames publishes the routing entry from this
    a.masks = tc ? { tintmask: { width: W, height: H } as ImageLike } : {};
    a.emis = ec ? ({ width: W, height: H } as ImageLike) : null;
    this.writeFrames(a, this.table, this.tintRowMap);
    a.lazy!.state = 2; this.vram.pageIn(p.slotBytes); this.paletteStats.pages++;
  }
  /** Wear pool storage for ?diag. */
  get wearPoolInfo(): string { const p = this.wearPool(); if (!p) return "none"; const o = p.own; const v = this.pools.find((q) => q.cls === "veh"); return `${v ? `veh x${v.k} ${v.lru.capacity} slots ${(v.slotBytes / 1048576).toFixed(1)}MB/slot; ` : ""}wear x${p.k} ${p.lru.capacity} slots ${(p.slotBytes / 1048576).toFixed(1)}MB/slot, ${o ? (o.palette ? `palette x${o.palette}` : o.fmt !== null ? `KTX2->${o.target}` : "RGBA8") + ` ${o.levels} lvl` : "shared RGBA8"}; ktx2 target ${this.ktx2Target ?? "none"}; ktx2 pages ${this.ktx2Stats.colour}, masks ${this.ktx2Stats.masks}, png fallback ${this.ktx2Stats.pngFallback}, failed ${this.ktx2Stats.failed}; palette pages ${this.paletteStats.pages}, failed ${this.paletteStats.failed}; footprint ${this.charFootprint.toFixed(2)} px/texel`; }

  /**
   * VRAM consumers (MB, diag / spMobile): every allocated array split into resident atlases (colour share by packed
   * area incl. mips, side arrays by the same share), unused resident layer space, and each streamed pool. Sorted desc.
   */
  get vramBreakdown(): { name: string; mb: number }[] {
    const S = this.layerSize, sh = this.sideShift, out: { name: string; mb: number }[] = [];
    const resident = this.atlases.filter((a) => !a.lazy && a.img); const firstPool = this.pools.length ? Math.min(...this.pools.map((p) => p.first)) : this.layers;
    const sides = this.arrayCount(resident) - 1; const sideLayer = rgbaBytes(Math.max(1, S >> sh), Math.max(1, S >> sh), true);
    // side arrays sized for the resident layers (sheen/sway/emissive w/o pool emis) or every layer (tint mask, pool emis)
    const perResLayer = rgbaBytes(S, S, true) + sideLayer * sides; let used = 0;
    for (const a of resident) { const share = (a.img!.width * a.img!.height) / (S * S); used += share; out.push({ name: a.key, mb: share * perResLayer }); }
    out.push({ name: "(resident layer slack)", mb: Math.max(0, firstPool - used) * perResLayer });
    const sideFor = (p: Pool) => (p.tint ? sideChannels("tint", this.phoneMemory) / 4 : 0) + (p.emis ? sideChannels("emis", this.phoneMemory) / 4 : 0);
    for (const p of this.pools) {
      const colour = p.own ? this.ownLayerBytes(p.own) : rgbaBytes(S, S, true);
      out.push({ name: `pool:${p.cls} x${p.k} ${p.layers}L ${p.lru.capacity} slots${p.own?.fmt != null ? " ktx2" : ""} ${p.own ? p.own.levels + "lvl" : ""}`.trim(), mb: p.layers * (colour + sideLayer * sideFor(p)) });
    }
    return out.map((e) => ({ name: e.name, mb: Math.round((e.mb / 1048576) * 10) / 10 })).sort((x, y) => y.mb - x.mb);
  }

  get anyEmissive(): boolean { return this.hasEmissive; }

  /**
   * Resolve sprite + animation + facing + time to a frame-table entry and anchor (px). Allocation-free.
   * `anim` < 0 means "frame index `frame` of the first animation" (static sprites / variants).
   * Returns false when the sprite id is unknown.
   */
  resolve(spriteId: number, anim: number, facing: number, timeSec: number, frame: number, out: ResolvedFrame): boolean {
    const s = this.sprites[spriteId]; if (!s) return false;
    if (anim < 0 && (frame & FRAME_ANIM) !== 0) { anim = frame & 0x7fff; timeSec = 0; frame = 0; } // frame-select.ts: named anim, first frame
    const a = this.atlases[s.atlasIdx]!;
    const ai = anim < 0 ? 0 : s.anims[anim] ? anim : 0; const an = s.anims[ai]; if (!an) return false;
    let i: number; const n = an.frames.length;
    if (anim < 0) i = frame % n;
    else { i = Math.floor(timeSec * an.fps); i = an.loop ? ((i % n) + n) % n : Math.min(Math.max(0, i), n - 1); }
    // facing-split sprites: AssetRegistry.dirFrame() semantics (own page, frame and anchor per facing), allocation-free
    const dz = s.dirAt[ai]; const dirs = an.dirFrames;
    if (dz && dirs) {
      const di = i * an.directions + AssetRegistry.directionIndex(facing, an.directions); const d = dirs[di]; const ia = dz[di];
      if (d && ia !== undefined && ia >= 0) {
        const da = this.atlases[ia]!; const fz = s.dirF?.[ai]; const fi = fz ? fz[di]! : d.frame; this.fill(da, fi, s, out);
        if (d.rect) { out.w = d.rect.w; out.h = d.rect.h; out.ax = d.anchor.x * d.rect.w; out.ay = d.anchor.y * d.rect.h; }
        else if (!da.source.rects?.[fi]) { const t = da.trim?.[fi]; out.ax = d.anchor.x * da.fw - (t?.dx ?? 0); out.ay = d.anchor.y * da.fh - (t?.dy ?? 0); }
        out.sprite = spriteId; out.frame = fi; out.anim = an.name ?? ""; out.atlas = ia; out.dfi = di; return true;
      }
    }
    let f = an.frames[i]!;
    f += AssetRegistry.directionIndex(facing, an.directions) * (an.directions > 1 ? an.dirStride : 0);
    this.fill(a, f, s, out); out.sprite = spriteId; out.frame = f; out.anim = an.name ?? ""; out.atlas = s.atlasIdx;
    return true;
  }

  /** ADR-253: art with more than one facing (or rotation-aware building art). Non-directional sprites mirror on odd
   *  view quarters as the rotation fallback (sprites.ts); directional ones resolve facing + view instead. */
  isDirectional(spriteId: number): boolean {
    const s = this.sprites[spriteId]; if (!s) return false; if (s.building) return true;
    for (const an of s.anims) if (an && an.directions > 1) return true;
    return false;
  }

  /**
   * Resolve a build-piece frame through AssetRegistry.buildingFrame (rotation, damage stage, piece state, mirror
   * rotationArt -> out.flipX). out.hasDamageFrames is false when the stage has no own frame (crack overlay fallback).
   */
  /** ADR-606: resolvePiece is a pure function of (spriteId, variant, rotation, damage, state) for a fixed
   *  registry + atlas layout, and a base repeats the same tuple for dozens of pieces every frame (every wall,
   *  every floor). Memoize the resolved frame per tuple; the memo is dropped when the layout version or the
   *  registry changes (atlas base offsets move on a rebuild). Output is copied verbatim, so callers see
   *  byte-identical results. */
  private pieceMemo = new Map<number, ResolvedFrame>(); private pieceMemoEpoch = -1; private pieceMemoReg: unknown = null;
  resolvePiece(spriteId: number, variant: number, rotation: number, damage: number, out: ResolvedFrame, state = -1): boolean {
    if (this.pieceMemoEpoch !== this.layoutVersion || this.pieceMemoReg !== this.registry) { this.pieceMemo.clear(); this.pieceMemoEpoch = this.layoutVersion; this.pieceMemoReg = this.registry; }
    const mkey = spriteId * 33554432 + (variant & 255) * 131072 + (rotation & 3) * 32768 + (damage & 15) * 2048 + ((state + 1) & 2047); // exact in double precision for every in-range field
    const memo = this.pieceMemo.get(mkey);
    if (memo) { out.atlas = memo.atlas; out.entry = memo.entry; out.w = memo.w; out.h = memo.h; out.ax = memo.ax; out.ay = memo.ay; out.hasDamageFrames = memo.hasDamageFrames; out.flipX = memo.flipX; out.sprite = memo.sprite; out.frame = memo.frame; out.anim = memo.anim; out.dfi = memo.dfi; return true; }
    const ok = this.resolvePieceRaw(spriteId, variant, rotation, damage, out, state);
    if (ok) { if (this.pieceMemo.size > 8192) this.pieceMemo.clear(); this.pieceMemo.set(mkey, { ...out }); }
    return ok;
  }
  private resolvePieceRaw(spriteId: number, variant: number, rotation: number, damage: number, out: ResolvedFrame, state = -1): boolean {
    if (variant > 0) { const g = this.variantById.get(spriteId); if (g?.length) { spriteId = g[variant % g.length]!; variant = 0; } }
    const s = this.sprites[spriteId]; if (!s || !this.registry) return false;
    const a = this.atlases[s.atlasIdx]!;
    if (s.building) {
      const ref = this.registry.buildingFrame(spriteId, rotation, damage, state);
      const intact = damage > 0 ? this.registry.buildingFrame(spriteId, rotation, 0, state) : ref;
      this.fill(a, ref.frame, s, out);
      out.flipX = !!ref.flipX; out.hasDamageFrames = damage > 0 && ref.frame !== intact.frame; return true;
    }
    const an = s.anims[0]; if (!an) return false;
    let f = damage > 0 && s.damage[damage] !== undefined ? s.damage[damage]! : an.frames[variant % an.frames.length]!;
    if (an.directions > 1) f += AssetRegistry.directionIndex((rotation & 3) * (Math.PI / 2), an.directions) * an.dirStride;
    this.fill(a, f, s, out);
    out.hasDamageFrames = damage > 0 && s.damage[damage] !== undefined;
    return true;
  }

  /**
   * Frame-table entries of one animation (for shader-side animation by frame offset, e.g. terrain water).
   * `contiguous` is true when frames[i] = frames[0] + i (then entry = first + floor(t * fps) % count is valid).
   */
  animEntries(spriteId: number, anim = 0): { first: number; count: number; fps: number; contiguous: boolean; w: number; h: number; ax: number; ay: number } | null {
    const s = this.sprites[spriteId]; if (!s) return null; const a = this.atlases[s.atlasIdx]!; const an = s.anims[anim] ?? s.anims[0]; if (!an) return null;
    // ADR-667: packed (dirFrames) art — e.g. Art's gt_waterfall page, whose frames are explicit rects on a 1x1-grid
    // page. The grid path below read frame 0 of the grid, i.e. the WHOLE 256x352 page, for every waterfall key, and
    // the next five frame-table entries as the "animation": the terrain drew page soup instead of the sheets. Read
    // the frames exactly as resolve() does (own page, rect entry, rect anchor), facing 0.
    const ai = s.anims[anim] ? anim : 0;
    if (s.dirAt[ai] && an.dirFrames) {
      const r = newResolved(); if (!this.resolve(spriteId, ai, 0, 0.5 / Math.max(1, an.fps), 0, r)) return null;
      const n = an.frames.length; let contiguous = true; const ri = newResolved();
      for (let i = 1; i < n && contiguous; i++) {
        if (!this.resolve(spriteId, ai, 0, (i + 0.5) / Math.max(1, an.fps), 0, ri) || ri.atlas !== r.atlas || ri.entry !== r.entry + i) contiguous = false;
      }
      return { first: r.entry, count: contiguous ? n : 1, fps: an.fps, contiguous, w: r.w, h: r.h, ax: r.ax, ay: r.ay };
    }
    const contiguous = an.frames.every((f, i) => f === an.frames[0]! + i);
    const r = newResolved(); this.fill(a, an.frames[0]!, s, r);
    return { first: r.entry, count: contiguous ? an.frames.length : 1, fps: an.fps, contiguous, w: r.w, h: r.h, ax: r.ax, ay: r.ay };
  }

  /**
   * BuildPiece.variant groups: base sprite key -> sprite keys by variant index (variant 0 = the base), e.g. Art's
   * pack/piece_variants.json `pieces` or pvp_clan wall looks (`wall` + variant). Unknown keys are reported, not thrown.
   * Building sprites without a group fall back to the variant-th frame of their first animation only when non-building.
   */
  setPieceVariants(table: Record<string, string[]>): string[] {
    this.variantKeys = table; return this.resolveVariants();
  }
  private variantKeys: Record<string, string[]> = {};
  private handsByAtlas = new Map<string, Record<string, HandAnchor>>();
  private handByEntry = new Map<number, HandAnchor>();
  /** Per-frame hand anchors of an atlas (Art `<atlas>.hands.json` `hands`: frame -> {x, y (1x px from frame top-left), angle deg, behind}). */
  setHands(atlasKey: string, json: { hands: Record<string, HandAnchor> }): void { this.handsByAtlas.set(atlasKey, json.hands); this.resolveHands(); }
  /** Hand anchor of a frame-table entry (ResolvedFrame.entry), if its atlas has one for that frame. */
  handAt(entry: number): HandAnchor | undefined { return this.handByEntry.get(entry); }
  /**
   * Hand anchor of a resolved frame (ADR-082): frameMeta `name` (default handR) via AssetRegistry.anchorPoint (pivot-relative,
   * unmirrored here; the caller mirrors with the instance flip), converted to frame top-left px like hands.json. Falls back to
   * Art's legacy `<atlas>.hands.json` only when the frame has no such anchor.
   */
  handOf(r: ResolvedFrame, name = "handR"): HandAnchor | undefined {
    const reg = this.registry;
    if (reg && r.sprite >= 0) {
      const anchors = r.dfi >= 0 && r.anim ? reg.dirFrameAnchors(r.sprite, r.anim, r.dfi, r.frame) : reg.frameAnchors(r.sprite, r.frame, r.anim || undefined);
      const a = anchors ? AssetRegistry.anchorPoint({ anchors } as FrameRef, name) : undefined;
      if (a) return { x: r.ax + a.x, y: r.ay + a.y, angle: a.angle ?? 0, ...(a.len !== undefined ? { len: a.len } : {}), behind: a.behind ?? false };
    }
    return name === "handR" ? this.handByEntry.get(r.entry) : undefined; // legacy hands.json only carries the main hand
  }
  /**
   * ADR-128 neck: offset (unmirrored 1x frame px, +y down) of head-group layers over body frame `r`: the frame's `head`
   * anchor (frameMeta, keyed df -> rect -> frame like handR) minus the body's reference `head` attach point. {0,0}
   * without a head anchor or reference, so art without neck metadata draws unchanged.
   */
  headOffsetOf(r: ResolvedFrame): { x: number; y: number } {
    const reg = this.registry; if (!reg || r.sprite < 0) return NO_HEAD_OFFSET;
    const anchors = r.dfi >= 0 && r.anim ? reg.dirFrameAnchors(r.sprite, r.anim, r.dfi, r.frame) : reg.frameAnchors(r.sprite, r.frame, r.anim || undefined);
    if (!anchors?.head) return NO_HEAD_OFFSET;
    const s = reg.sprite(r.sprite); const fa = s.frameAttach?.get(r.frame); const attach = fa ? { ...(s.attach ?? {}), ...fa } : s.attach;
    return AssetRegistry.headOffset(attach ? { anchors, attach } : { anchors });
  }
  /** Head-group sprite (ADR-128), cached per sprite id. */
  isHeadSprite(sprite: number): boolean {
    let v = this.headGroup.get(sprite); if (v === undefined) { v = !!this.registry?.isHeadGroup(sprite); this.headGroup.set(sprite, v); } return v;
  }
  private headGroup = new Map<number, boolean>();
  private resolveHands(): void {
    this.handByEntry.clear();
    for (const a of this.atlases) { const hs = this.handsByAtlas.get(a.key); if (!hs) continue; for (const [f, h] of Object.entries(hs)) { const n = Number(f); if (n >= 0 && n < a.count) this.handByEntry.set(a.base + n, h); } }
  }
  private variantById = new Map<number, number[]>();
  private roofById = new Set<number>();
  private enclosureById = new Set<number>();
  private resolveVariants(): string[] {
    const issues: string[] = []; this.variantById.clear(); const reg = this.registry; if (!reg) return issues;
    for (const [base, keys] of Object.entries(this.variantKeys)) {
      const b = reg.ids.sprites.tryId(base); if (b === undefined) { issues.push(`piece variants: unknown base ${base}`); continue; }
      const ids = keys.map((k) => { const id = reg.ids.sprites.tryId(k); if (id === undefined) issues.push(`piece variants: unknown ${k}`); return id ?? b; });
      this.variantById.set(b, ids);
    }
    return issues;
  }
  /**
   * Roof pieces: detected from the sprite (building.piece / key `roof*`, Art wave 2 roof_slope/ridge/... tiers), never from
   * the layer number. Roofs sit on the deck layer (gameplay LAYER_DECK = 0) of the level above the walls.
   */
  isRoof(spriteId: number): boolean { return this.roofById.has(spriteId); }
  private resolveRoofs(): void {
    this.roofById.clear(); if (!this.registry) return;
    for (const s of this.registry.allSprites()) if ((s.building?.piece ?? s.key).startsWith("roof")) this.roofById.add(s.id);
  }
  /** Walls, doors, and gates that enclose a room (ADR-304 indoor cutaway). */
  isEnclosure(spriteId: number): boolean { return this.enclosureById.has(spriteId); }
  private resolveEnclosures(): void {
    this.enclosureById.clear(); if (!this.registry) return;
    for (const s of this.registry.allSprites()) if (isEnclosurePieceKey(s.building?.piece ?? s.key)) this.enclosureById.add(s.id);
  }

  /**
   * Sprite to draw instead of a streamed `<piece>@tier<N>` sprite whose page is not resident yet (ADR-104 lookup order
   * reversed for streaming): bare key, another already-resident tier, then the family default. -1 = nothing drawable.
   * Non-streamed results are cached; a resident other tier is used only while it stays resident.
   */
  buildingFallback(spriteId: number, prio = Infinity): number {
    const reg = this.registry; if (!reg) return -1;
    const c = this.fallbackCache.get(spriteId); if (c !== undefined) return c;
    let piece: string | undefined; try { piece = reg.sprite(spriteId).building?.piece; } catch { piece = undefined; }
    if (!piece) return -1;
    let resident = -1;
    for (const k of streamingFallbackKeys(piece)) {
      const id = reg.spriteForPiece(k); if (id === undefined || id === spriteId) continue;
      if (!this.lazyOf(id)) { this.fallbackCache.set(spriteId, id); return id; }
      if (resident < 0 && this.lazyOf(id)!.lazy!.state === 2 && this.pageReady(id, prio)) resident = id;
    }
    if (resident >= 0) return resident;
    return -1;
  }
  private fallbackCache = new Map<number, number>();
  /**
   * ADR-211: arm sprite of an L corner piece (building.piece `wall_corner_outer[@tierN]`): the same tier's straight wall
   * (`wall[@tierN]`), drawn once per arm at the arm's edge pivot by both renderers. -1 = not an L corner.
   */
  lArmOf(spriteId: number): number {
    const c = this.lArmCache.get(spriteId); if (c !== undefined) return c;
    const reg = this.registry; let out = -1;
    if (reg) { let piece: string | undefined; try { piece = reg.sprite(spriteId).building?.piece; } catch { piece = undefined; }
      const k = lCornerArmPiece(piece); if (k) out = reg.spriteForPiece(k) ?? -1; }
    if (reg) this.lArmCache.set(spriteId, out); return out;
  }
  private lArmCache = new Map<number, number>();
  /** Crack overlay of a building sprite (manifest building.crackOverlay, e.g. bld_crack), or -1. */
  crackOverlayOf(spriteId: number): number { const r = this.registry; if (!r) return -1; try { return r.sprite(spriteId).building?.crackOverlay ?? -1; } catch { return -1; } }
  /** Sprite-level attach point (px from pivot, 1x, unmirrored) or undefined. */
  attachOf(spriteId: number, name: string): { x: number; y: number } | undefined { const r = this.registry; if (!r) return undefined; try { return r.sprite(spriteId).attach?.[name]; } catch { return undefined; } }

  /** Footprint/layer of a building sprite (null for non-building sprites). Rotation 1/3 swaps w/h. */
  pieceInfo(spriteId: number): { fw: number; fh: number; layer: number } | null { const b = this.sprites[spriteId]?.building; return b ? { fw: b.fw, fh: b.fh, layer: b.layer } : null; }

  /** Animation index of `name` on a sprite (-1 = unknown; resolve() then uses the first animation's frame list). */
  /** Exact index of the animation `name` (-1 when the sprite has none; animIndex falls back to 0). */
  namedAnim(spriteId: number, name: string): number { const s = this.sprites[spriteId]; return s ? s.anims.findIndex((a) => a.name === name) : -1; }
  /** ADR-218: the looping multi-frame `idle` animation of a fire sprite (bonfire, furnace, held torch...), else -1. */
  fireAnim(spriteId: number): number {
    const s = this.sprites[spriteId]; if (!s) return -1;
    const i = s.anims.findIndex((a) => a.name === "idle"); const a = s.anims[i];
    return a && a.loop && a.fps > 0 && a.frames.length > 1 ? i : -1;
  }
  /** Sandbag flood-bracing: true when the sprite's `idle` is a looping multi-frame animation with per-rotation rows (wet sandbag art, 4 frames @ 6 fps x 4 rotations). */
  rotIdleAnim(spriteId: number): boolean {
    const s = this.sprites[spriteId]; if (!s) return false;
    const a = s.anims.find((x) => x.name === "idle");
    return !!a && !!a.rotations && a.rotations.length > 1 && a.loop && a.fps > 0 && a.frames.length > 1;
  }
  /** Resolve a building animation frame for rotation `rot` through AssetRegistry.animFrame (honours anim.rotations rows), on the render clock. */
  resolveAnimRot(spriteId: number, anim: string, rot: number, timeSec: number, out: ResolvedFrame): boolean {
    const s = this.sprites[spriteId]; if (!s || !this.registry) return false;
    let ref; try { ref = this.registry.animFrame(spriteId, anim, rot & 3, timeSec); } catch { return false; }
    const a = this.atlases[s.atlasIdx]!;
    this.fill(a, ref.frame, s, out);
    out.flipX = !!ref.flipX; out.sprite = spriteId; out.frame = ref.frame; out.anim = anim; out.atlas = s.atlasIdx;
    return true;
  }
  /** ADR-842: looping multi-frame wind-flap animation on banner pieces ("flap_r1" when rotated odd, else "flap"), else -1. */
  flapAnim(spriteId: number, rot = 0): number {
    const s = this.sprites[spriteId]; if (!s) return -1;
    if (rot & 1) {
      const i1 = s.anims.findIndex((a) => a.name === "flap_r1"); const a1 = s.anims[i1];
      if (a1 && a1.loop && a1.fps > 0 && a1.frames.length > 1) return i1;
    }
    const i = s.anims.findIndex((a) => a.name === "flap"); const a = s.anims[i];
    return a && a.loop && a.fps > 0 && a.frames.length > 1 ? i : -1;
  }
  animIndex(spriteId: number, name: string): number { const s = this.sprites[spriteId]; if (!s) return -1; const i = s.anims.findIndex((a) => a.name === name); return i < 0 ? 0 : i; }
  /** Animation index of `name`, or -1 when the sprite has no such anim (animIndex() falls back to 0). */
  findAnim(spriteId: number, name: string): number { const s = this.sprites[spriteId]; if (!s) return -1; for (let i = 0; i < s.anims.length; i++) if (s.anims[i]!.name === name) return i; return -1; }
  /**
   * Paper-doll frame alignment: the first anim of `state`'s fallback chain (STATE_ANIMS) the body has that every wear
   * layer can follow. A layer follows when it has that anim, or has none of the chain (face/eyes expression layers
   * keep their own anims). So when the body has swim/punch frames (possibly on a second page) but a worn item does
   * not, the whole character drops to the next shared anim (walk + swim clip-and-bob, attack) instead of the item
   * playing other frames than the body. Returns the body's anim index (stateAnim() when nothing is shared). Allocation-free.
   */
  sharedStateAnim(body: number, layers: readonly { sprite: number }[], state: number): number {
    return this.sharedChainAnim(body, layers, STATE_ANIMS[state] ?? STATE_ANIMS[CoreAnimState.Idle]!, state);
  }
  /** ADR-241: sharedStateAnim over an explicit chain (character/animChain.ts); `state` = stateAnim() fallback. */
  sharedChainAnim(body: number, layers: readonly { sprite: number }[], chain: readonly string[], state: number): number {
    for (const name of chain) {
      const bi = this.findAnim(body, name); if (bi < 0) continue;
      let ok = true;
      for (const l of layers) { if (l.sprite === body || this.findAnim(l.sprite, name) >= 0) continue;
        let any = false; for (const n2 of chain) if (this.findAnim(l.sprite, n2) >= 0) { any = true; break; }
        if (any) { ok = false; break; } }
      if (ok) return bi;
    }
    return this.stateAnim(body, state);
  }
  animName(spriteId: number, anim: number): string | undefined { return this.sprites[spriteId]?.anims[anim]?.name; }
  /** ADR-241: first anim of `chain` the sprite has, else stateAnim(state). */
  chainAnim(spriteId: number, chain: readonly string[] | undefined, state: number): number {
    if (chain) for (const n of chain) { const ai = this.findAnim(spriteId, n); if (ai >= 0) return ai; }
    return this.stateAnim(spriteId, state);
  }
  stateAnim(spriteId: number, state: number): number { const s = this.sprites[spriteId]; return s ? s.stateAnim[state] ?? s.stateAnim[CoreAnimState.Idle] ?? 0 : 0; }

  private fill(a: AtlasRT, f: number, s: SpriteRT, out: ResolvedFrame): void {
    const fi = Math.min(Math.max(0, f), a.count - 1);
    const r = a.source.rects?.[fi];
    out.entry = a.base + fi;
    if (r) { out.w = r.w; out.h = r.h; out.ax = r.ax; out.ay = r.ay; }
    else if (a.trim) { const t = a.trim[fi]!; out.w = t.w; out.h = t.h; out.ax = s.anchorX * a.fw - t.dx; out.ay = s.anchorY * a.fh - t.dy; } // ADR-512: anchor stays in cell px
    else { out.w = a.fw; out.h = a.fh; out.ax = s.anchorX * a.fw; out.ay = s.anchorY * a.fh; }
    out.hasDamageFrames = false; out.flipX = false; out.sprite = -1; out.frame = -1; out.anim = ""; out.atlas = -1; out.dfi = -1;
  }

  /** For galleries/tools: every atlas with its frame count and loaded image. */
  listAtlases(): { key: string; id: number; count: number; image: ImageLike | null; emissive: ImageLike | null; rects?: RectTable; fw: number; fh: number; cols: number; scale: number; masks: Partial<Record<MaskName, string>> }[] {
    return this.atlases.map((a) => ({ key: a.key, id: a.id, count: a.count, image: a.img, emissive: a.emis, ...(a.trim ? { rects: a.trim.map((t) => ({ x: t.x, y: t.y, w: t.w, h: t.h, ax: -t.dx, ay: -t.dy })) } : a.source.rects ? { rects: a.source.rects } : {}), fw: a.fw, fh: a.fh, cols: a.cols, scale: a.scale, masks: { ...a.maskUrls } }));
  }

  dispose(): void { this.releaseRetained(); // ADR-905
    if (this.isDisposed) return; // ADR-848: idempotent (an abort teardown and the owner's dispose may both land)
    this.isDisposed = true; this.gen++; this.queue = []; // in-flight page-ins finish as no-ops (gen check)
    if (this.ctxCanvas) { this.ctxCanvas.removeEventListener("webglcontextlost", this.onCtxLost); this.ctxCanvas.removeEventListener("webglcontextrestored", this.onCtxRestored); this.ctxCanvas = undefined; }
    for (const [k, u] of this.held) this.assets.release(k, u);
    this.held = [];
    const gl = this.gl;
    if (this.tex) { gl.deleteTexture(this.tex); this.tex = null; }
    if (this.emisTex) { gl.deleteTexture(this.emisTex); this.emisTex = null; }
    if (this.frameTex) { gl.deleteTexture(this.frameTex); this.frameTex = null; }
    if (this.sheenTex) { gl.deleteTexture(this.sheenTex); this.sheenTex = null; }
    if (this.swayTex) { gl.deleteTexture(this.swayTex); this.swayTex = null; }
    if (this.tintMaskTex) { gl.deleteTexture(this.tintMaskTex); this.tintMaskTex = null; }
    if (this.poolTex) { gl.deleteTexture(this.poolTex); this.poolTex = null; }
    if (this.tintTex) { gl.deleteTexture(this.tintTex); this.tintTex = null; }
    this.deletePaletteTextures();
    this.pools = [];
    this.atlases = [];
  }
}

/** ADR-848: thrown by AtlasManager.rebuild / setRegistry when its abortSignal fired or the manager was disposed mid-build. */
export class AtlasAbortError extends Error { constructor() { super("Atlas build aborted"); this.name = "AtlasAbortError"; } }

/** Atlases whose sprites are only referenced as cosmetics wearable art (not bodies, not world sprites). */
/** Sprite ids referenced by cosmetic wearables (hair, hats, tops, ...). */
/** Frame rect of atlas-local frame `f`: an explicit dirFrames rect (extra entries), a TexturePacker rect, or undefined (grid). */
function rectOf(a: AtlasRT, f: number): { x: number; y: number; w: number; h: number } | undefined {
  const e = a.extra; return e && f >= e.n0 ? e.rects[f - e.n0] : a.trim ? a.trim[f] : a.source.rects?.[f];
}
/** Gives every distinct explicit dirFrames rect of each page its own frame-table entry (identical rects share one), so
 *  any anim (body, wear, swim/punch pages...) can list arbitrary per-frame (page, rect) pairs; grid frames keep their
 *  arithmetic indices. Idempotent across rebuilds (counts are recomputed from the grid/TexturePacker base). */
export function addDirFrameRects(registry: AssetRegistry, atlases: AtlasRT[]): void {
  const byId = new Map(atlases.map((a) => [a.id, a]));
  for (const a of atlases) if (a.extra) { a.count = a.extra.n0; delete a.extra; }
  for (const s of registry.allSprites()) for (const an of s.animList) for (const d of an.dirFrames ?? []) {
    if (!d.rect) continue; const a = byId.get(d.atlas.id); if (!a) continue;
    const e = (a.extra ??= { n0: a.count, rects: [], byKey: new Map(), byRect: new Map() }); if (e.byRect.has(d.rect)) continue;
    const k = `${d.rect.x},${d.rect.y},${d.rect.w},${d.rect.h}`;
    let i = e.byKey.get(k); if (i === undefined) { i = e.n0 + e.rects.length; e.byKey.set(k, i); e.rects.push(d.rect); }
    e.byRect.set(d.rect, i);
  }
  for (const a of atlases) if (a.extra) a.count = a.extra.n0 + a.extra.rects.length;
}
/** Same result as addDirFrameRects, yielding between sprite batches once a startup slice is spent. */
export async function addDirFrameRectsSliced(registry: AssetRegistry, atlases: AtlasRT[]): Promise<void> {
  const byId = new Map(atlases.map((a) => [a.id, a]));
  for (const a of atlases) if (a.extra) { a.count = a.extra.n0; delete a.extra; }
  let n = 0;
  for (const sp of registry.allSprites()) {
    for (const an of sp.animList) for (const d of an.dirFrames ?? []) {
      if (!d.rect) continue; const a = byId.get(d.atlas.id); if (!a) continue;
      const e = (a.extra ??= { n0: a.count, rects: [], byKey: new Map(), byRect: new Map() }); if (e.byRect.has(d.rect)) continue;
      const k = `${d.rect.x},${d.rect.y},${d.rect.w},${d.rect.h}`;
      let i = e.byKey.get(k); if (i === undefined) { i = e.n0 + e.rects.length; e.byKey.set(k, i); e.rects.push(d.rect); }
      e.byRect.set(d.rect, i);
    }
    if ((++n & 31) === 0) await yieldStartupSlice();
  }
  for (const a of atlases) if (a.extra) a.count = a.extra.n0 + a.extra.rects.length;
}
/** Atlas-local frame-table index of one dirFrames entry. */
export function dirFrameIndex(a: AtlasRT | undefined, d: { frame: number; rect?: DirFrameRect }): number {
  if (!a || !d.rect) return d.frame; const r = a.extra?.byRect.get(d.rect); if (r !== undefined) return r; return a.extra?.byKey.get(`${d.rect.x},${d.rect.y},${d.rect.w},${d.rect.h}`) ?? d.frame;
}
/**
 * ADR-380: sprite runtime tables (atlas index, per-anim dirFrames pages/frames, state anims, damage frames) for a
 * rebuild. Was O(S×A): `list.find` / `list.findIndex` / `list.indexOf` per sprite — 5,326 sprites × ~654 atlases,
 * plus one findIndex per dirFrames entry. Now two id->atlas/index Maps built once; the output is byte-identical:
 * the same atlas object and index per sprite, and -1 for a missing dirFrames page (`list[-1]` is undefined, so
 * dirFrameIndex falls back to d.frame exactly as before). Pure given (registry, list) — `list` must already include
 * the lazy atlases (rebuild pushes them in first) and have `addDirFrameRects` applied.
 */
export function buildSpriteTables(registry: AssetRegistry, list: AtlasRT[]): (SpriteRT | undefined)[] {
  const byId = new Map(list.map((a) => [a.id, a]));
  const idxById = new Map(list.map((a, i) => [a.id, i]));
  const sprites: (SpriteRT | undefined)[] = [];
  for (const s of registry.allSprites()) {
    const id = s.id;
    const at = byId.get(s.atlas.id); if (!at) continue;
    const stateAnim = new Int16Array(STATE_ANIMS.length);
    STATE_ANIMS.forEach((names, st) => {
      let idx = 0; for (const n of names) { const i = s.animList.findIndex((a) => a.name === n); if (i >= 0) { idx = i; break; } }
      stateAnim[st] = idx;
    });
    const damage: number[] = [];
    const dmgAnim = s.animations.get("damaged");
    for (let st = 1; st <= 3; st++) {
      const named = s.animations.get(`damage${st}`);
      if (named) damage[st] = named.frames[0]!;
      else if (dmgAnim) damage[st] = dmgAnim.frames[Math.min(st - 1, dmgAnim.frames.length - 1)]!;
    }
    const b = s.building;
    const dirAt = s.animList.map((an) => an.dirFrames ? Int32Array.from(an.dirFrames, (d) => idxById.get(d.atlas.id) ?? -1) : null);
    const dirF = s.animList.map((an, k) => an.dirFrames ? Int32Array.from(an.dirFrames, (d, j) => dirFrameIndex(list[dirAt[k]![j]!], d)) : null);
    sprites[id] = { atlasIdx: idxById.get(s.atlas.id)!, anchorX: s.anchor.x, anchorY: s.anchor.y, anims: s.animList, dirAt, dirF, stateAnim, damage,
      ...(b ? { building: { fw: b.footprint.w, fh: b.footprint.h, layer: b.layer, frames: b.frames } } : {}) };
  }
  return sprites;
}

/** Streaming flags `AtlasManager.rebuild` sorts atlases by (ADR-392 replays them at build time). */
export interface AtlasPoolFlags { streamWearables: boolean; streamVehicles: boolean; streamBuildingTiers: boolean; streamSheets: boolean; residentCreatures: boolean; ktx2: boolean; /** ADR-651: sort DEFERRED_SHEET_RE atlases into the deferred pool (absent = off, the pre-ADR-651 partition). */ deferLate?: boolean; /** ADR-843: character-preview mode — retire every non-character atlas so only body/wearable sheets load. */ characterOnly?: boolean }
/**
 * The lazy pool sets `AtlasManager.rebuild` uses: an atlas in none of lazy/legacy/veh/bld/body/stream is resident
 * (its PNG page loads at rebuild; its KTX2 twins are never read). Pure, so the build can replay it (ADR-392).
 */
export function atlasPoolSets(registry: AssetRegistry, sources: ReadonlyMap<string, AtlasSource>, f: AtlasPoolFlags): { lazyKeys: Set<string>; legacy: Set<string>; retired: Set<string>; vehKeys: Set<string>; bldKeys: Set<string>; streamKeys: Set<string>; bodyKeys: Set<string>; bodyPages: Set<string>; deferredKeys: Set<string>; zombieKeys: Set<string> } {
  const lazyKeys = f.streamWearables ? wearableOnlyAtlases(registry) : new Set<string>();
  if (f.characterOnly) {
    const bodyPages = bodyAtlasKeys(registry);
    const bodyKeys = new Set<string>();
    if (f.ktx2 && f.streamWearables) for (const a of registry.atlases.values()) { const src = sources.get(a.key); if (src?.ktx2 && bodyPages.has(a.key) && !lazyKeys.has(a.key) && !/^(blob|data):/.test(src.url)) bodyKeys.add(a.key); }
    const retired = new Set<string>();
    for (const a of registry.atlases.values()) if (!lazyKeys.has(a.key) && !bodyPages.has(a.key)) retired.add(a.key);
    return { lazyKeys, legacy: new Set(), retired, vehKeys: new Set(), bldKeys: new Set(), streamKeys: new Set(), bodyKeys, bodyPages, deferredKeys: new Set(), zombieKeys: new Set() };
  }
  const legacy = f.streamVehicles ? legacyDirFrameAtlases(registry) : new Set<string>();
  const retired = new Set<string>(); if (f.streamBuildingTiers) for (const a of registry.atlases.values()) if (RETIRED_BUILD_RE.test(a.key) && !lazyKeys.has(a.key) && !legacy.has(a.key)) retired.add(a.key);
  const vehKeys = new Set<string>(); if (f.streamVehicles) for (const a of registry.atlases.values()) { const src = sources.get(a.key); if (src && !lazyKeys.has(a.key) && !legacy.has(a.key) && isStreamedVehicleAtlas(a.key, src.url)) vehKeys.add(a.key); }
  const bldKeys = new Set<string>(); if (f.streamBuildingTiers) for (const a of registry.atlases.values()) { const src = sources.get(a.key); if (src && !lazyKeys.has(a.key) && !vehKeys.has(a.key) && isStreamedBuildingAtlas(a.key, src.url)) bldKeys.add(a.key); }
  // bodies (page geometry from the manifest: columns x rows x frame size per page, any number of pages) go compressed when KTX2 is available: KTX2 colour + tint mask KTX2
  // (@2x: pages[].ktx2 + pages[].masksKtx2.tintmask) at the scale poolScales picks; paged in eagerly at rebuild, never evicted
  const bodyPages0 = bodyAtlasKeys(registry); // ADR-240: body sheets (v2 sample ships them "stream") stay in the character pools
  // ADR-900: small PNG-only stream sheets (the pvp/clan/raid fx family ships no KTX2 twins)
  // load RESIDENT instead of streaming: in the stream pool they poisoned tail compression
  // for every pool (one PNG-only atlas flipped the whole tail to RGBA8, ~236 MB extra on
  // the phone plan), and as a shared pool they would still cost a whole 21 MB main-array
  // layer for ~3.5 MPx of fx art that packs into resident slack at the same hot scale.
  // Resident also means never refused/evicted. The area cap keeps a future huge PNG-only
  // sheet streaming (shared-pool split in rebuild) instead of bloating the resident pack.
  const streamKeys = new Set<string>(); if (f.streamSheets) for (const a of registry.atlases.values()) { const src = sources.get(a.key); if (src && a.residency === "stream" && !lazyKeys.has(a.key) && !bodyPages0.has(a.key) && !vehKeys.has(a.key) && !bldKeys.has(a.key) && !legacy.has(a.key) && !(f.residentCreatures && (RESIDENT_CREATURE_RE.test(a.key) || RESIDENT_GROUND_RE.test(a.key) || RESIDENT_PLANT_RE.test(a.key))) && !/^(blob|data):/.test(src.url) && !(!src.ktx2 && a.columns * a.frameW * a.rows * a.frameH <= PNG_STREAM_RESIDENT_MAX_PX)) streamKeys.add(a.key); } // ADR-438: plant sheets load resident (see RESIDENT_PLANT_RE)
  const bodyPages = bodyAtlasKeys(registry);
  const bodyKeys = new Set<string>(); if (f.ktx2 && f.streamWearables) for (const a of registry.atlases.values()) { const src = sources.get(a.key); if (src?.ktx2 && bodyPages.has(a.key) && !lazyKeys.has(a.key) && !vehKeys.has(a.key) && !bldKeys.has(a.key) && !streamKeys.has(a.key) && !/^(blob|data):/.test(src.url)) bodyKeys.add(a.key); }
  // ADR-651: the deferred families are claimed last — every set above wins, so a sheet some
  // other pool already owns (a body page, a streamed vehicle) can never be stolen by the regex.
  // ADR-797: the zombie family is claimed out of the deferred set into its own pool group first.
  const zombieKeys = new Set<string>(); if (f.deferLate) for (const a of registry.atlases.values()) { const src = sources.get(a.key); if (src && ZOMBIE_SHEET_RE.test(a.key) && !lazyKeys.has(a.key) && !legacy.has(a.key) && !retired.has(a.key) && !vehKeys.has(a.key) && !bldKeys.has(a.key) && !streamKeys.has(a.key) && !bodyKeys.has(a.key) && !bodyPages.has(a.key) && !/^(blob|data):/.test(src.url)) zombieKeys.add(a.key); }
  const deferredKeys = new Set<string>(); if (f.deferLate) for (const a of registry.atlases.values()) { const src = sources.get(a.key); if (src && isDeferredSheet(a.key) && !zombieKeys.has(a.key) && !lazyKeys.has(a.key) && !legacy.has(a.key) && !retired.has(a.key) && !vehKeys.has(a.key) && !bldKeys.has(a.key) && !streamKeys.has(a.key) && !bodyKeys.has(a.key) && !bodyPages.has(a.key) && !/^(blob|data):/.test(src.url)) deferredKeys.add(a.key); }
  return { lazyKeys, legacy, retired, vehKeys, bldKeys, streamKeys, bodyKeys, bodyPages, deferredKeys, zombieKeys };
}
/** ADR-392: atlases resident under every streaming configuration, so no device path ever reads their KTX2 twins
 *  (all flags on, low-budget residency: pets / critters / ground stay streamed, hence keep their KTX2). */
export function ktx2UnreadAtlases(registry: AssetRegistry, sources: ReadonlyMap<string, AtlasSource>): Set<string> {
  const p = atlasPoolSets(registry, sources, { streamWearables: true, streamVehicles: true, streamBuildingTiers: true, streamSheets: true, residentCreatures: false, ktx2: true, deferLate: true });
  const out = new Set<string>();
  for (const a of registry.atlases.values()) if (sources.has(a.key) && ![p.lazyKeys, p.legacy, p.vehKeys, p.bldKeys, p.streamKeys, p.bodyKeys, p.deferredKeys, p.zombieKeys].some((x) => x.has(a.key))) out.add(a.key);
  return out;
}

/** Atlases only the legacy full-size layout of facing-split sprites (anims with dirFrames) uses: sprite.atlas of such
 *  sprites, unless a sprite without dirFrames or any dirFrames entry also uses it. Art may delete these pages. */
export function legacyDirFrameAtlases(registry: AssetRegistry): Set<string> {
  const old = new Set<string>(), used = new Set<string>();
  for (const s of registry.allSprites()) {
    // fully facing-split sprites only (vehicles): multi-page sprites (body/wear/animals with swim/punch on an extra
    // page via dirFrames on just those anims) still draw their other anims from sprite.atlas
    const split = s.animList.length > 0 && s.animList.every((a) => a.dirFrames);
    if (split) old.add(s.atlas.key); else used.add(s.atlas.key);
    for (const a of s.animList) for (const d of a.dirFrames ?? []) used.add(d.atlas.key);
  }
  for (const k of used) old.delete(k); return old;
}
export function wearableSpriteIds(registry: AssetRegistry): Set<number> {
  const cat = registry.cosmetics as unknown as { bySlot?: (s: string) => unknown[]; size?: number } | undefined;
  const wear = new Set<number>(); if (!cat?.bySlot || !cat.size) return wear;
  const walk = (v: unknown, depth: number): void => {
    if (!v || typeof v !== "object" || depth > 6) return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) { if (k === "sprite" && typeof x === "number") wear.add(x); else walk(x, depth + 1); }
  };
  for (const s of ["hair", "hat", "accessory", "top", "bottom", "shoes", "face", "eyes", "hands"]) for (const w of cat.bySlot(s)) walk(w, 0);
  for (const s of registry.allSprites()) if (isV2WearKey(s.key)) wear.add(s.id); // ADR-240: v2 wearables (not in the v1 catalog) use the wear pool
  return wear;
}

export function wearableOnlyAtlases(registry: AssetRegistry): Set<string> {
  const cat = registry.cosmetics as unknown as { bySlot?: (s: string) => unknown[]; bodySprite?: (b: string) => { sprite: number } | undefined; size?: number } | undefined;
  const out = new Set<string>(); if (!cat?.bySlot || !cat.size) return out;
  const wear = new Set<number>();
  const walk = (v: unknown, depth: number): void => {
    if (!v || typeof v !== "object" || depth > 6) return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) { if (k === "sprite" && typeof x === "number") wear.add(x); else walk(x, depth + 1); }
  };
  for (const s of ["hair", "hat", "accessory", "top", "bottom", "shoes", "face", "eyes", "hands"]) for (const w of cat.bySlot(s)) walk(w, 0);
  for (const s of registry.allSprites()) if (isV2WearKey(s.key)) wear.add(s.id); // ADR-240: v2 wearables (not in the v1 catalog) use the wear pool
  // every page a sprite draws from: sprite.atlas plus multi-page anims' dirFrames pages (swim/punch wear pages)
  const pagesOf = (s: { atlas: { key: string }; animList: { dirFrames?: { atlas: { key: string } }[] }[] }): string[] => { const k = new Set([s.atlas.key]); for (const a of s.animList) for (const d of a.dirFrames ?? []) k.add(d.atlas.key); return [...k]; };
  for (const s of registry.allSprites()) if (wear.has(s.id)) for (const k of pagesOf(s)) out.add(k);
  // an atlas shared with anything else (bodies, mirrors, world props) stays resident
  for (const s of registry.allSprites()) if (!wear.has(s.id)) for (const k of pagesOf(s)) out.delete(k);
  for (const k of out) if (isV2StreamSheet(k)) out.delete(k); // ADR-244 (b): per-group v2 sheets go to the stream pool
  // ADR-322 / crouch: every ride / crouch doll page (body + all live layers) is lazy: paged in only when that anim is drawn
  for (const s of registry.allSprites()) for (const k of pagesOf(s)) if (isLazyDollPageKey(k)) out.add(k);
  return out;
}

export interface ResolvedFrame { /** atlas table index the frame was read from (multi-page sprites: the dirFrames page; -1 outside resolve()) */ atlas: number; entry: number; w: number; h: number; ax: number; ay: number; hasDamageFrames: boolean; /** draw mirrored (mirror rotationArt) */ flipX: boolean;
  /** source sprite id / atlas frame index / anim name (resolve() only; -1 / "" otherwise): frameMeta anchor lookup */ sprite: number; frame: number; anim: string;
  /** dirFrames entry index (frame * directions + dir) when resolved from facing-split art, else -1: frameMeta "df:"/"rect:" lookup */ dfi: number }
export const newResolved = (): ResolvedFrame => ({ atlas: -1, entry: 0, w: 0, h: 0, ax: 0, ay: 0, hasDamageFrames: false, flipX: false, sprite: -1, frame: -1, anim: "", dfi: -1 });
