import { effectiveLevel, levelFlags } from "./gl-recovery.js";
import { applyTierSeed, type TierSeedAtlas } from "./tier-seed.js";
import { pieceFireState } from "./fire-state.js";
import { WaterDepth, waterDepthAt , sampleMicroBiome, terrainLevel } from "@engine/world";
/** ADR-181 wading look (tint-free stand-in until wade art exists): sink the body and show wet drips/splash. */
const WADE_SINK = 0.15, WADE_WET = 160;
import { isFreeStandingStation, stationFireFrame } from "./station-view.js";
import { DESKTOP_ZOOM } from "./camera-zoom.js";
import { showRenderError, glInfo, BlackFrameCheck } from "./glcheck.js";
/**
 * WebGL2 game view: @engine/render IsoRenderer + Art's pack (packages/assets/pack, served at `<base>art/pack/`).
 *
 * The net World cannot carry render components (World.getSchemaHash covers every registered store and must match
 * the server), so the renderer draws a separate *view World*: each frame `sync()` mirrors the replicated entities
 * (Transform/PrevTransform, env TimeOfDay + Weather, tick) into it and attaches Sprite/AnimState/LightSource/Shadow
 * from the gameplay components (Survival = character, Zombie, ResourceNode, CraftingStation, BuildPiece) using the
 * gameplay defs' sprite keys. Terrain is the net TileClient's TileMap, drawn directly.
 */
import { CorrectionSampler, type CorrectionSource } from "./correction-sampler.js";
import { lerpAngle, World, Transform, PrevTransform, TimeOfDay, Weather, Appearance, PlayerId, defineComponent, slotIndex, type WearableSlot, entityIndex, type Entity, seasonAt, seasonAtDays, seasonFromDays, Season, type SeasonInfo, timeOfDay } from "@engine/core";
import { CHUNK_SIZE, ChunkedSpatialIndex, tileToChunk, tileToLocal, renderTileHeight, type TileMap } from "@engine/world";
import { assetFetch, assetJsonGz, setPrefetchPaused, cacheBustUrl, setDayFraction, setSeasonState, resolveOffHandSprite, CharArtMapper, parseCharArt, type CharArt } from "@engine/render";
import { dayCount, sunFraction } from "./day-clock.js";
import { clanPieceTint, clanPieceTintPair } from "./clan-tint.js";
import { pieceVariantOpts } from "./piece-variant.js";
import { DoorView, doorArt } from "./door-view.js";
import { loadManifest, buildPieceVisual, quarterTurn, type AssetRegistry } from "@engine/assets";
import { BuildGhost, pieceArtRow, pieceRotFlags, ROT_NO_OCCLUDE, IsoRenderer, Canvas2DRenderer, chooseRenderer, Sprite, Shadow, LightSource, Occluder, SpriteAlpha, SpriteFlag, sourcesFromManifest, coreAppearanceBinding, CameraTargetGuard, setResizeSlicing, skyPoolsAt, animalEyeGlints, computeDayLighting, readDayFraction, FishLeapFx, SwimFx, type SwimSample, fishSpriteKey, isWaterTile, sandbagBracingAt, sandbagWetRotation, type AtlasSource, type SkyPool, type VfxSpawn } from "@engine/render";
import { countFraction, partitionPhase } from "./load-progress.js";
import { isWarmupCandidate, warmupPageBudget, type WarmupResult } from "@engine/render";
import { WebGpuRenderer, detectCapabilities, parseGlFlags, type GpuEntryLike, type RenderError } from "@engine/render";
import { tryWebGpu, wantsWebGpu } from "./webgpu-select.js";
import { setupSpriteParity, wantsParity } from "./webgpu-parity.js";
import { navigatorGpu } from "./gpu-probe.js";
import { GrazedTiles } from "@engine/render";
import { VehicleView, type RiderPlacement, type VehicleSnapshot, type VehicleRenderDef } from "@engine/render";
import { Vehicle as GVehicle, VehicleSeats, VehicleState, Hitch, vehicleDefOf, localPlayerVehicle } from "@engine/gameplay";
import { netIdOf } from "@engine/net";
import { roadSpriteKeys, ROAD_FLAGS, signFrameId } from "./road-sign-view.js";
import { Road, Sign, surfaceDef, signDef, walkAnimRate, petSits, facingAfterTravel } from "@engine/gameplay";
import { HitReact, NodeRegrow, hitDirRad, Equipment, Worn, SlotDye, INVENTORY_SLOTS, wornCosmetics } from "@engine/gameplay";
import { Mount, Riding, isHarnessed } from "@engine/gameplay";
import { FishingFx, type FisherInput } from "./fishing-fx.js"; // ADR-835: rod pose + line + fishing VFX
import { Fishing } from "@engine/gameplay";
import { FishCaught, fishWaterClass, isRiverAt, isWaterFrozen, rollFishSpecies } from "@engine/gameplay"; // ADR-808: jumping fish (catch event + ambient species sampler)
import { harnessOverlayKey, idleGrazing, LAYER_KEY, MOUNT_GAIT_ANIM, MOUNT_SHEET_WILD, mountActOf, mountForeKey, mountGait, mountSpriteKeyOf, riderPose, riderStartTick, saddleOverlayKey, screenNeutralShift, swimClipPx, type MountAct } from "./mount-render.js";
import { AssetRegistry as AssetRegistryClass } from "@engine/assets";
import { gameplayDefs, rotationSteps, rotParts, animalDefs, animalDrawScale, LootBag, LiveExplosive, Animal, Health, Survival, Zombie, ResourceNode, CraftingStation, Fuel, AnimState as GAnim, BuildPiece as GPiece, Dead, Wetness, BodyTemp, Emitter, PieceLink, STATION_LIGHT_RADIUS, StationKind, Crop, cropSpriteKey, wildSaplingKind, clutterForChunk, resolveSprite, despawnFadeAlpha, GrazedTile, WorldRules, InShaft, DoorState, AttachKind, resolveAttachment, StoreFill, isStorePieceKey, Power as GPower, Working as GWorking, POWER, type ResolvedSprite } from "@engine/gameplay";
/** ADR-593: tiered piece keys whose light sibling is the powered tier glow. */
const POWERED_TIER_KEYS: ReadonlySet<string> = new Set(POWER.poweredTier.pieces);

/** Render-side schemas the renderer's bindings expect (view World only). */
const VAnim = defineComponent("ViewAnimState", { state: "u8", startTick: "u32" });
const VPiece = defineComponent("ViewBuildPiece", { visualId: "u16", variant: "u8", tint: "u32", damageStage: "u8", rotation: "u8", level: "u8", layer: "u8", ghost: "u8" });
const VWet = defineComponent("ViewWetness", { level: "u8" });
const VTemp = defineComponent("ViewBodyTemp", { cold: "u8", heat: "u8", shivering: "u8" });
const VFuel = defineComponent("ViewFuel", { burnUntilTick: "u32", lit: "u8" });
/** ADR-242: replicated Burning on pieces -> BurningFx (raid fire / embers / smoke). */
const VBurn = defineComponent("ViewBurning", { lit: "u8", intensity: "u8", startTick: "u32" });
/** ADR-135: replicated main-hand item (held sprite at the hand anchor). Task 25: mainHandSlot (255 = none) rides along so the renderer can look up the held slot's dye colour. */
const VEquip = defineComponent("ViewEquipment", { mainHandItem: "u16", mainHandSlot: { type: "u8", default: 255 } });
/** Task 25: replicated SlotDye colours (packed 0xRRGGBB per inventory slot) — the held sprite is tinted by them. */
const VSlotDye = defineComponent("ViewSlotDye", { colors: { type: "u32", length: INVENTORY_SLOTS } });
/** ADR-135: replicated off-hand worn slot (Worn.item[WearSlot.OffHand]) -> offhand_<key> / held_<key> at handL. */
const VOffHand = defineComponent("ViewOffHand", { offHandItem: "u16" });
const OFFHAND_SLOT = 6; /* WearSlot.OffHand */
/** gameplay Anim (Idle Walk Run Attack Hurt Die Gather Build) -> render AnimStateId (Idle Walk Run Attack Hit Death ...). */
const ANIM_MAP: readonly number[] = [0, 1, 2, 3, 4, 5, 3, 3];
/** ADR-107: Swim (14) / Punch (15) pass straight through (atlas fallbacks: swim->walk, punch->attack). */
/** ADR-128: node hit wiggle offset (tiles) `ms` after a hit: damped sine away from the player, undefined when done. */
export function nodeWiggle(ms: number): number | undefined { if (ms < 0 || ms > 360) return undefined; const k = ms / 360; return 0.09 * Math.sin(k * Math.PI * 4) * (1 - k); }
/**
 * ADR-134 flinch pose `ms` after a HitReact (dir = radians, away from the attacker): knockback nudge (tiles, out fast
 * then back), uniform squash pulse, tilt (rad, Canvas2D) and white flash 0..1. undefined once the 260 ms flinch is over.
 */
export const HIT_REACT_MS = 260; // ADR-151: < fastest player melee cooldown (300 ms) so flinches don't stack
export function hitPose(ms: number, dir: number, directed = true): { dx: number; dy: number; scale: number; tilt: number; flash: number } | undefined {
  if (!(ms >= 0) || ms > HIT_REACT_MS) return undefined;
  if (!directed) return ms < 120 ? { dx: 0, dy: 0, scale: 1, tilt: 0, flash: 0.5 * (1 - ms / 120) } : undefined; // ADR-193: no attacker -> no knockback/flinch, faint sizzle only
  const k = ms / HIT_REACT_MS, f = 1 - k;
  const push = 0.16 * Math.sin(Math.min(1, ms / 70) * Math.PI / 2) * f * f;
  const side = Math.sign(Math.cos(dir) - Math.sin(dir)) || 1; // iso screen x ~ (x - y): lean away from the hit
  return { dx: Math.cos(dir) * push, dy: Math.sin(dir) * push, scale: 1 - 0.07 * Math.sin(k * Math.PI * 2) * f, tilt: 0.2 * side * Math.sin(k * Math.PI) * f, flash: ms < 120 ? 1 - ms / 120 : 0 };
}
const animMap = (a: number): number => (a >= 14 && a <= 24 ? a : a === 8 ? 8 : ANIM_MAP[a] ?? 0); // 16..19 ADR-128 harvest/chop/mine/drink, 20..24 ADR-241 block/aim/crouch/carry/sleep, 8 eat
import { LightTable, type LightSpec } from "./lights.js";
import { barometerReading, windsockReading, Tendency } from "@engine/gameplay"; // Pack A weather-station art
import { Burning, Defense, Driver, weaponClassOf, Stance, StanceMode, netIdEntity, bedSpots, bedRot } from "@engine/gameplay";
import { animChainFor, bedFit, mapSleepTuckLayers, type AnimChainCtx, type SleepTuckBedInfo } from "@engine/render";
import { floorToTerrainZ, worldToScreen } from "@engine/world";
import { RaidFx, useRaidBurning, type RaidPiece } from "./raid-fx.js";
import { isConsoleHost } from "./memory-budget.js";
import { MANIFEST_INDEX, withCharArtFragment, loadMergedManifestWith, loadWearShard, type ManifestFragmentRef, type ManifestShardRef, type WearShardIO } from "./manifest-index.js";
import { task355AtlasSources, installStoreMenuIcons, TASK355_ATLAS_KEYS } from "./task355-art.js";
import { task361AtlasSources, TASK361_ATLAS_KEYS } from "./task361-art.js";
import { task410AtlasSources, TASK410_ATLAS_KEYS } from "./task410-art.js";
import { task420AtlasSources, installTask420MenuIcons, TASK420_ATLAS_KEYS } from "./task420-art.js";
import { task421AtlasSources, TASK421_ATLAS_KEYS } from "./task421-art.js";
import { task422AtlasSources, TASK422_ATLAS_KEYS } from "./task421-art.js";
import { task479AtlasSources, TASK479_ATLAS_KEYS } from "./task421-art.js";
import { adr608AtlasSources, installAdr608MenuIcons, ADR608_ATLAS_KEYS } from "./adr608-art.js"; // ADR-608: powered gates + tall / wide electric fences
import { adr707AtlasSources, installAdr707MenuIcons } from "./adr707-art.js"; // ADR-707: large water tanks
import { adr636AtlasSources, installAdr636MenuIcons, ADR636_ATLAS_KEYS } from "./adr636-art.js"; // ADR-636: tier-variant fittings
// ADR-916: sprite keys whose atlases now ship as binary pack assets (retired procedural painters).
const FOOTPRINT_SPRITE_KEY = "footprint";
const TRACK_SPRITE_KEY = "animal_track";
const BLOOD_SPRITE_KEY = "blood_drop";
const SKY_GLOW_SPRITE_KEY = "sky_glow";
const EYESHINE_SPRITE_KEY = "fx_eyeshine";
import { prunePaintedCache } from "./painted-cache.js"; // ADR-550: prune stale painted-PNG hashes after boot
import { createPaintWorkerPool } from "./painted-parallel.js"; // ADR-551: paint the 13 groups in parallel / in Workers
import { createPaletteEncoder } from "./palette-parallel.js"; // ADR-649: palette page-ins encode in a worker pool
import { LightPassageIndex, isLightRelevant, lightTileKey } from "./light-passage.js"; // ADR-650: light-travel provider fed from the piece pass; ADR-911 numeric hatch keys
import { installGuideArt } from "./task364-art.js";
import { FootprintStore, sampleFootprints, collectFootprintOverlays, footprintTuning, noteTrackAtPlayer, snowCoverOf } from "./footprints.js"; // ADR-455
import { stumpKeys, regrowStageAt, regrowProgress, regrowGrowScale } from "./stumps.js";
import { RoofTiler, rfxStandIn, roofWallMaterial } from "./roof-tiler.js";
import { runWarmQueue } from "./panel-warm.js"; // ADR-896: deferred icon painters ride the warm-queue rules
import { drawMark, drawPhase, noteSyncCounts } from "./draw-phase.js"; // ADR-907; ADR-911 counts
/** ADR-520: iso px past the screen edges that still count as on screen for vehicle page streaming (the largest sheets ~1000 px). */
const VEH_VIEW_MARGIN = 600;
/** `?cam=animal`: debug camera that follows the first ambient animal instead of the player. */
const CAM_ANIMAL = typeof location !== "undefined" && new URLSearchParams(location.search).get("cam") === "animal";
/** Max bytes for the sprite texture array (mips included) before customization layers are dropped. */
/** ADR-110 clutter quality: lowend / safe = 0.35 density, radius 1 chunk, 400 sprites; else 1, 2 chunks, 1600. */
const CLUTTER = (() => { const q = new URLSearchParams(globalThis.location?.search ?? ""); const low = q.get("gl") === "lowend" || q.get("safe") === "1" || ["lowend", "safe", "debug"].includes(effectiveLevel(globalThis.location?.search ?? ""));
  return q.get("clutter") === "0" ? { density: 0, radius: 0, cap: 0 } : low ? { density: 0.35, radius: 1, cap: 400 } : { density: 1, radius: 2, cap: 1600 }; })();
/** ADR-795: chunks of clutter filled per syncClutter call. One call used to fill the whole
 *  (2R+1)^2 = 25-chunk neighbourhood at once on area entry (a 1,024-tile scan + entity creation
 *  per chunk, unbudgeted); the fill now spreads over consecutive frames and settles identically. */
const CLUTTER_FILL_PER_CALL = 4;
/** ?gl=lowend: characters beyond the nearest N draw body-only. */
const DRESSED_LOWEND = 8;
let lowendDress = false;
/** Set when the paper-doll atlases were left out, so Appearance layers are not bound to missing sprites. */
let noCosmetics = false;
const PLAYER_KEYS = ["player", "player_b", "player_c"];

/** Camera fallback when no player is replicated for CAMERA_GRACE_FRAMES: the legacy origin spawn (server SPAWN). */
/** World z of an entity at (x, y): the sim's z, lifted onto the terrain step (tile height) it stands on. */
const gz: { tiles: TileMap | undefined; cx: number; cy: number; c: ReturnType<TileMap["getChunk"]> } = { tiles: undefined, cx: 0, cy: 0, c: undefined };
/** Drop groundZ's chunk cache (chunks can be replaced between frames). */
export function resetGroundCache(): void { gz.tiles = undefined; gz.c = undefined; }
export function groundZ(tiles: TileMap | undefined, x: number, y: number, z: number): number {
  if (!tiles) return z; const tx = Math.floor(x), ty = Math.floor(y); const cx = tileToChunk(tx), cy = tileToChunk(ty);
  // ADR-157: one-entry chunk cache (getChunk builds a string key: 2 lookups per entity per frame); reset every view frame
  if (gz.tiles !== tiles || gz.cx !== cx || gz.cy !== cy) { gz.tiles = tiles; gz.cx = cx; gz.cy = cy; gz.c = tiles.getChunk(cx, cy); }
  const c = gz.c;
  if (!c) return z; const i = tileToLocal(ty) * CHUNK_SIZE + tileToLocal(tx);
  const h = renderTileHeight((c.tiles as Uint16Array | undefined)?.[i] ?? 0, c.height[i] ?? 0); // ADR-182: swimmers sit on the flat water surface
  return h < 0 ? z + h : Math.max(z, h); // ADR-263: sim z is clamped >= 0, so a shovel pit (negative height) lowers the body
}
/** ADR-265: ground surfaces on the two sides of the snapped terrain face. */
export function ladderFaceHeights(tiles: TileMap | undefined, x: number, y: number, rot: number): { low: number; high: number } {
  const tx = Math.floor(x), ty = Math.floor(y);
  const a = groundZ(tiles, tx + .5, ty + .5, 0);
  const b = (rot & 1) ? groundZ(tiles, tx - .5, ty + .5, 0) : groundZ(tiles, tx + .5, ty - .5, 0);
  return { low: Math.min(a, b), high: Math.max(a, b) };
}

/** ADR-162 / ADR-303: terrain lift for a build piece. Story height (`round(z / levelHeight) * levelHeight`) is stripped
 *  so the renderer can add it back with `floorToTerrainZ(level, …)` — passing the full sim z here used to draw upper
 *  floors a whole story too high (they looked like they were floating with no support). Extra lift above that floor
 *  (decor on a table) is kept on top of the terrain step. */
export function pieceGroundZ(tiles: TileMap | undefined, x: number, y: number, z: number, lh: number): number {
  const step = lh || 1; const floor = Math.round(z / step) * step; const off = z - floor;
  return groundZ(tiles, x, y, 0) + off;
}
/** Raw terrain height of one tile (renderTileHeight), or undefined when its chunk is not resident.
 * Reuses groundZ's one-entry chunk cache when the tile is in it, otherwise reads the chunk directly
 * (a boundary anchor can touch tiles in up to 4 chunks) without disturbing the cache. */
function tileHeightAt(tiles: TileMap, tx: number, ty: number): number | undefined {
  const cx = tileToChunk(tx), cy = tileToChunk(ty);
  const c = gz.tiles === tiles && gz.cx === cx && gz.cy === cy ? gz.c : tiles.getChunk(cx, cy);
  if (!c) return undefined;
  const i = tileToLocal(ty) * CHUNK_SIZE + tileToLocal(tx);
  return renderTileHeight((c.tiles as Uint16Array | undefined)?.[i] ?? 0, c.height[i] ?? 0);
}
/**
 * ADR-412: terrain lift for a build piece whose anchor sits exactly on a tile boundary. A wall on the
 * south/east edge of its structure — and the `wall_corner_outer` L at a vertex — anchors on the boundary
 * line itself, so groundZ's floor() reads the NEIGHBOUR tile outside the structure; when that neighbour
 * is raised ground the piece rendered a whole step (or more) above its own floor, floating over a visible
 * gap. That is the reported ruin defect: ADR-384 only gates the footprint itself, so a flat-footprint site
 * bumped up against raised tiles stamps fine and then floats. Take the lowest ground among the tiles
 * touching the anchor (2 for an edge, 4 for a vertex): the structure's own tile is always one of them, so
 * a raised neighbour can no longer lift the piece. A lower neighbour only sinks the base behind the higher
 * ground — it reads as a foundation down the slope, never a floating gap. Off-boundary anchors touch
 * exactly one tile, so this is identical to pieceGroundZ for every other piece (foundations, furniture,
 * interior walls). Render-side, so ruins already standing in saved worlds are fixed in place: no
 * regeneration, no persist/schema change, and generation/placement are untouched (a placement-time nudge
 * would desync Transform from the derived slot and leave old ruins floating). Story lift / decor offset
 * handling is pieceGroundZ's, unchanged.
 *
 * ADR-433: the ADR-412 comment above is true at the bottom and false at the top. A lower neighbour
 * sinking the base IS a gap when a roof/floor deck sits above the wall: the wall top is base + one
 * floor (3 levels) while the deck above sits on the footprint's own tile, so a one-level drop outside
 * opens a one-level (16 px) see-through gap between wall top and roof seat (ADR-432). `min` satisfies
 * ADR-412 but breaks the roof pair; `max` satisfies the roof pair but re-opens ADR-412. The fix needs
 * inside/outside information, and facing cannot supply it: stamped straight walls all carry rot 0
 * (`packages/gameplay/src/building/abandoned.ts` walls()), so Transform.facing encodes only the edge
 * orientation (a North-edge wall faces 0 or PI, a West-edge wall PI/2 — `slotTransform` in
 * `packages/gameplay/src/building/structure.ts`), and a house's north and south walls share side North
 * and facing 0 with the inside on opposite sides. PieceSlot knows the edge side but is sim-local and
 * never replicated, so the client cannot use it either. The only inside signal the client has is deck
 * adjacency: a deck piece (foundation / floor / roof family) on a tile marks that tile as inside the
 * building. So this function takes an optional `decks` set (keys from `deckTileKey`, built by the
 * render loop from the pieces it already iterates): among the touching tiles, prefer one carrying a
 * deck at level+1 — the deck the wall top must meet, roof or floor above — else one carrying a deck
 * at the wall's own level — the deck it stands on, e.g. walls placed before their roof — and take the
 * MAX height among the preferred tiles; with no decked touching tile, fall back to the ADR-412 min.
 * The max matters only where two decked tiles at different heights touch one anchor: a vertex on a
 * step line, or a party wall decked on both sides at different levels. No single wall top can meet
 * both roof heights there; max meets the higher roof (the gap it would leave is the see-through
 * defect being fixed) and the lower roof's step reads as the corner post continuing past it. With
 * no `decks` argument the behaviour is exactly ADR-412's min, so every bare call — including all
 * ADR-412 pins and a freestanding wall with no deck above — is unchanged. A wall whose inside tile
 * is LOWER than outside still grounds on the inside tile: it stands on inside ground and the higher
 * outside ground buries its lower portion like a retaining wall.
 */
/** ADR-433: numeric key for a deck tile (tx, ty, level): exact in a float64 for |tx|,|ty| < 2^20, level < 2^11. */
export function deckTileKey(tx: number, ty: number, level: number): number {
  const OFF = 1 << 20;
  return (tx + OFF) + (ty + OFF) * (1 << 21) + level * (1 << 42);
}
/** ADR-433: the deck-set key for one placed piece, or undefined when it is not a deck piece. Deck
 * families are foundation / floor / roof (`family` in pieces.json — foundations, floors, all roof
 * forms, including ramp / stilt / triangle variants); walls, doors, furniture, stations and decor
 * never contribute. The level is the piece's story, round(z / lh). */
export function deckKeyFor(family: string | undefined, x: number, y: number, z: number, lh: number): number | undefined {
  if (family !== "foundation" && family !== "floor" && family !== "roof") return undefined;
  return deckTileKey(Math.floor(x), Math.floor(y), Math.round(z / (lh || 1)));
}
export function pieceBoundaryGroundZ(tiles: TileMap | undefined, x: number, y: number, z: number, lh: number, decks?: ReadonlySet<number>): number {
  const step = lh || 1; const floor = Math.round(z / step) * step; const off = z - floor;
  if (!tiles) return off; // no tiles → sim z stripped of story, like pieceGroundZ(undefined, …)
  const onX = Math.abs(x - Math.round(x)) < 1e-4, onY = Math.abs(y - Math.round(y)) < 1e-4;
  if (!onX && !onY) return groundZ(tiles, x, y, 0) + off;
  const xs = onX ? [Math.round(x) - 1, Math.round(x)] : [Math.floor(x)];
  const ys = onY ? [Math.round(y) - 1, Math.round(y)] : [Math.floor(y)];
  const level = Math.round(z / step); // the wall's story: the deck above it is at level + 1
  let h: number | undefined; // ADR-412 min over touching tiles (fallback: no decked tile, or no decks given)
  let upper: number | undefined; // ADR-433 max over touching tiles carrying a deck at level + 1
  let own: number | undefined; // ADR-433 max over touching tiles carrying a deck at this level
  for (const ty of ys) for (const tx of xs) {
    const th = tileHeightAt(tiles, tx, ty); if (th === undefined) continue;
    h = h === undefined ? th : Math.min(h, th);
    if (decks !== undefined) {
      if (decks.has(deckTileKey(tx, ty, level + 1))) upper = upper === undefined ? th : Math.max(upper, th);
      else if (decks.has(deckTileKey(tx, ty, level))) own = own === undefined ? th : Math.max(own, th);
    }
  }
  if (h === undefined) return groundZ(tiles, x, y, 0) + off; // no resident tile touched: same as before
  if (upper !== undefined) return upper + off; // the deck above fixes the wall top: base = inside height
  if (own !== undefined) return own + off; // no deck above yet: stand on the deck the wall stands on
  return h + off; // groundZ(…, 0) semantics: the raw height (max(0, h) for h >= 0, h for a pit)
}
/** ADR-299: pin a shaft hatch (and anyone standing on its lid) to the surrounding rim instead of the pit floor. */
export function shaftRimGroundZ(tiles: TileMap | undefined, x: number, y: number, z: number): number {
  const tx = Math.floor(x), ty = Math.floor(y);
  const h = Math.max(groundZ(tiles, tx + 1.5, ty + .5, 0), groundZ(tiles, tx - .5, ty + .5, 0), groundZ(tiles, tx + .5, ty + 1.5, 0), groundZ(tiles, tx + .5, ty - .5, 0));
  return h < 0 ? z + h : Math.max(z, h);
}
/** ADR-155 camera z easing: time constant (s) and the jump (world z) beyond which it snaps (teleport / respawn). */
/** ADR-157: Transform-shaped read straight from the typed arrays into a scratch object (no allocation, no keyed stores). */
function readXform(w: World, e: Entity, def: typeof Transform | typeof PrevTransform, out: { x: number; y: number; z: number; facing: number }): typeof out | undefined {
  if (!w.isAlive(e)) return undefined; const st = w.store(def); const i = entityIndex(e); if (!st.has(i)) return undefined; const k = st.slot(i), d = st.data as Record<"x" | "y" | "z" | "facing", Float32Array>;
  out.x = d.x[k]!; out.y = d.y[k]!; out.z = d.z[k]!; out.facing = d.facing[k]!; return out;
}
/** ADR-508: view Transform / PrevTransform write that skips the set() (init object + per-field walk + change mark) when
 *  every stored f32 field already holds the value — static pieces, trees and idle bodies, i.e. most entities, most
 *  frames. Missing component: falls through to set() (which throws, as before). Nothing reads the view world's
 *  change marks (the renderer re-gathers every frame), so skipping an identical write changes no output. */
export function writeXform(w: World, e: Entity, def: typeof Transform | typeof PrevTransform, x: number, y: number, z: number, facing: number): void {
  const st = w.store(def); const i = entityIndex(e);
  if (w.isAlive(e) && st.has(i)) {
    const k = st.slot(i), d = st.data as Record<"x" | "y" | "z" | "facing", Float32Array>;
    if (d.x[k] === Math.fround(x) && d.y[k] === Math.fround(y) && d.z[k] === Math.fround(z) && d.facing[k] === Math.fround(facing)) return;
  }
  if (def === Transform) w.set(e, Transform, { x, y, z, facing }); else w.set(e, PrevTransform, { x, y, z, facing });
}
export const CAM_Z_TAU = 0.15, CAM_Z_SNAP = 4;
/** Camera x/y follow easing (s): the camera used to sit exactly on the interpolated player position, so every tick
 * jitter, collision slide and reconciliation remnant moved the whole screen. Easing x/y like z (tau 0.08 s, ~0.2-tile
 * lag at walk speed) smooths that out; large jumps (teleport / respawn) still snap, like z. */
export const CAM_XY_TAU = 0.08, CAM_XY_SNAP = 4;
/** Task 17: camera-easing dt cap — one sim tick. A hitch frame (menu-close DOM
 * teardown, atlas upload) used to ease with dt up to 0.25 s, nearly snapping the
 * camera to the target in a single frame (k≈0.96) so the whole screen jumped;
 * normal frames (16–33 ms) are below the cap and behave exactly as before. */
export const CAM_DT_CAP_S = 0.05;
/** Task 17: one camera-follow step (x/y). Snap only past CAM_XY_SNAP (teleports);
 * otherwise exponential ease with tau CAM_XY_TAU. Pure so the hitch behaviour is
 * testable: with dt capped by the caller, a long frame can never snap the camera
 * most of the way to a moving target (the visible carrier of menu-close judder —
 * every entity on screen moves with the camera). Mutates `cur` on ease (the old
 * allocation behaviour); allocates only on snap / first frame. */
export function stepCameraXY(cur: { x: number; y: number } | undefined, want: { x: number; y: number }, dt: number): { x: number; y: number } {
  if (cur === undefined || Math.hypot(want.x - cur.x, want.y - cur.y) > CAM_XY_SNAP) return { x: want.x, y: want.y };
  const k = 1 - Math.exp(-dt / CAM_XY_TAU);
  cur.x += (want.x - cur.x) * k; cur.y += (want.y - cur.y) * k; return cur;
}
export const CAMERA_FALLBACK = { x: 16, y: 16, z: 0 };
const CAMERA_GRACE_FRAMES = 300;
export interface ViewStatus { localServer: string; snapshots: number; error?: string }
export interface ViewOverrides {
  /** ADR-837: fired as soon as the merged manifest + wear shards have populated registry.cosmetics (before setRegistry/upload/warmup) so the singleplayer Web Worker can boot in parallel. */
  onCatalogReady?: (catalog: import("@engine/core").CosmeticCatalogLike | undefined) => void; hours?: number; weather?: number; intensity?: number;
  /** ADR-239 `?season=`: 0 summer, 1 fall, 2 winter, 3 spring; a fraction blends toward the next season (1.5 = half fall/winter). */ season?: number;
  /** ADR-747 `?sday=`: pin the year day (0 = summer start, fractional; 60-day year at lengthDays 15) on the real season clock, so
   *  the gradual transition schedule draws exactly as the replicated clock would on that day (QA / screenshots). */ sday?: number }
/** ADR-239: the season to draw: the override, else the replicated Season at the client's server-tick day count. */
export function viewSeason(net: World, days: number, ov?: number, sday?: number): SeasonInfo {
  if (sday !== undefined && Number.isFinite(sday) && net.isRegistered(Season) && net.has(net.environment, Season)) { const s = net.env(Season); return seasonFromDays(sday, s.lengthDays, s.blendDays); }
  if (ov === undefined || !Number.isFinite(ov)) return seasonAtDays(net, days);
  const p = ((ov % 4) + 4) % 4, index = Math.floor(p), next = (index + 1) % 4, blend = p - index;
  const weights: [number, number, number, number] = [0, 0, 0, 0]; weights[index] = 1 - blend; weights[next] = weights[next]! + blend;
  return { index, next, blend, into: 0, lengthDays: 1, weights, year: 0 };
}

/** Resource Timing watcher (ADR-118): calls back with the count and transfer bytes of matching responses since start. */
function watchResources(match: RegExp, cb: (count: number, bytes: number) => void): () => void {
  if (typeof PerformanceObserver !== "function") return () => {};
  let n = 0, bytes = 0;
  try {
    const po = new PerformanceObserver((list) => { let hit = false; for (const e of list.getEntries()) if (match.test(e.name)) { n++; bytes += (e as PerformanceResourceTiming).transferSize || (e as PerformanceResourceTiming).encodedBodySize || 0; hit = true; } if (hit) cb(n, bytes); });
    po.observe({ type: "resource", buffered: false }); return () => po.disconnect();
  } catch { return () => {}; }
}
/** ADR-183: black-frame self-check state carried by the view. */
export interface BlackCheckState { checks: number; blackFrames: number; blackCheck: BlackFrameCheck | undefined; lost?: boolean }
/**
 * One step of the all-black self-check after a frame. ADR-183: the Canvas2D renderer has no `gl`; before this guard
 * `blackCheck?.gl !== r.gl` was `undefined !== undefined` (false), so no check was created and `bc.pending` threw
 * "reading 'pending'" every frame (shown as a Frame error overlay under ?renderer=canvas). No GL → nothing to read back.
 */
export function blackFrameStep(st: BlackCheckState, r: { gl?: WebGL2RenderingContext | undefined; heldFrames: number }, held0: number, daylight: () => number = () => daylightOf(r as never)): void {
  if (!r.gl) return;
  // ADR-199: a lost (or lost-then-restored, pre-reload) context reads back zeros and its readback buffer is dead
  // (glError 0x502) — that showed a false "World rendered black" overlay after every GPU reset. Stop checking this page.
  if (st.lost || r.gl.isContextLost()) { st.lost = true; st.blackCheck = undefined; st.blackFrames = 0; return; }
  if (st.blackCheck?.gl !== r.gl) st.blackCheck = new BlackFrameCheck(r.gl); const bc = st.blackCheck;
  if (bc.pending) { const black = bc.poll(); if (black === true) { if (++st.blackFrames >= 2) showRenderError("World rendered black", glInfo(r.gl)); } else if (black === false) { st.blackFrames = 0; st.checks = 90; } }
  else if (r.heldFrames === held0 && st.checks < 90 && ++st.checks % 30 === 0 && daylight() > 0.5) bc.start(); // held (settling) frames draw nothing: not a black frame
}
/** ADR-360: apply VehicleView rider placements to the rider's view entity — the seat anchor of whatever vehicle
 * (motor or drawn) the rider sits in, in every view rotation. The sim snaps a rider to the vehicle centre; the
 * placement is the seat (the doll's `vehicle` seat socket lands on it, sprites.ts). PrevTransform matches so the
 * rider does not interpolate from the centre. Riders with no view entity yet are skipped. */
export function applyVehicleRiderPlacements(net: World, view: World, map: Map<Entity, Entity>, placements: readonly RiderPlacement[], windows?: Map<number, { bottom: number; top: number; glass?: { lo: number; hi: number; vehicle: number } }>): void {
  windows?.clear(); // ADR-518: rider window clips (true-scale cab seats), rebuilt from this frame's placements
  for (const p of placements) {
    const ne = netIdEntity(net, p.rider); if (ne === undefined) continue;
    const ve = map.get(ne); if (ve === undefined || !view.has(ve, Transform)) continue;
    if (windows && p.clip) windows.set(ve, p.clip);
    view.set(ve, Transform, { x: p.x, y: p.y, z: p.z, facing: p.facing });
    if (view.has(ve, PrevTransform)) view.set(ve, PrevTransform, { x: p.x, y: p.y, z: p.z, facing: p.facing });
  }
}
/**
 * ADR-912: negative classify cache. Entities classify() returns undefined for (vehicles drawn
 * elsewhere, non-light piece attachments, hidden regrow markers, sprite-less kinds) were
 * re-classified EVERY frame — the phone read new 304/0 on every long frame and syMirror paid
 * the full probe + sibling scans for all 304. A negative is cached against a signature of the
 * component set classify() probes (plus defs/own bits): any component gain/loss re-classifies
 * the same frame (no pop-in delay), while value-only changes (regrow stage turning, a light
 * sibling appearing, emitter kind) are caught by a staggered recheck, 1/64 of the cached set
 * per frame. Entries not seen for 256 frames are pruned (despawned / streamed out).
 */
export class NoVisualCache {
  private m = new Map<number, { sig: number; seen: number }>();
  private frame = 0;
  beginFrame(): void {
    this.frame++;
    if ((this.frame & 255) === 0) for (const [e, v] of this.m) if (this.frame - v.seen > 256) this.m.delete(e);
  }
  /** True when this entity's cached negative still holds and this is not its recheck frame. */
  skip(e: number, sig: number): boolean {
    const v = this.m.get(e); if (!v || v.sig !== sig) return false;
    v.seen = this.frame;
    return ((this.frame + (e & 63)) & 63) !== 0;
  }
  note(e: number, sig: number): void { this.m.set(e, { sig, seen: this.frame }); }
  forget(e: number): void { this.m.delete(e); }
  get size(): number { return this.m.size; }
}
/** ADR-912: signature of the component set classify() probes, from hoisted stores (bit per store). */
export function noVisualSig(stores: readonly ({ has(i: number): boolean } | undefined)[], ei: number, seed: number): number {
  let sig = seed;
  for (let i = 0; i < stores.length; i++) { const s = stores[i]; if (s && s.has(ei)) sig |= 1 << (i + 2); }
  return sig;
}
export class IsoView {
  readonly view = new World({ seed: 1 });
  /** ADR-735: chunked spatial index over the view world's Sprite entities, fed from the
   * view world's own change bits by syncSpatialIndex() each frame. */
  private readonly spatialIndex = new ChunkedSpatialIndex();
  private spatialOn = false;
  private map = new Map<Entity, Entity>();
  /** ADR-912: cached classify() negatives (see NoVisualCache). */
  private noVisual = new NoVisualCache();
  /** ADR-397: continuous roofs (Art's rfx scheme): per-level region picks, cached until a roof on that level changes. */
  private roofs = new RoofTiler({ roofSpriteId: (key) => { const id = this.sid(key); if (id === undefined) return undefined; const sp = this.registry.sprite(id); return sp.building && (sp.building.piece ?? sp.key).startsWith("roof") ? id : undefined; } });
  private roofPreview: { sig: string; fx: import("@engine/render").RoofFxBinding | undefined } | undefined;
  private nodeAmt = new Map<Entity, number>(); private nodeHit = new Map<Entity, { at: number; dx: number; dy: number }>(); // ADR-128 wiggle
  private seen = new Set<Entity>();
  /** ADR-134: net entity -> last seen HitReact.startTick + local receive time; view entity -> current flinch pose. */
  private hitSeen = new Map<Entity, { tick: number; at: number; dir: number; directed: boolean }>(); private hitPoseOf = new Map<Entity, { scale: number; tilt: number; flash: number; base: number }>();
  /** Light emitters (net entity -> table spec), re-evaluated every frame from replicated Fuel.lit / Emitter.strength. */
  private lightOf = new Map<Entity, { spec: LightSpec; fuel?: Entity }>();
  /** Piece view entity -> building state index (e.g. "unlit") for the renderer's pieceState binding. */
  private pieceStates = new Map<number, number>();
  /** ADR-314: door open state + render-clock swing per view entity. */
  private readonly doors = new DoorView();
  /** ADR-218: fired piece view entity -> FireState (0 out, 1 lit, 2 lit hearth); drives flame anim + embers/smoke. */
  private pieceLit = new Map<number, number>();
  /** Pack A: view piece entity -> live weather-station draw state (wind sock dir/stage, copper dial tendency). */
  private weatherStations = new Map<number, { tier: 1 | 2 | 3; dir: number; stage: number; anim?: string }>();
  private syncWeatherStation(net: World, e: Entity, ve: Entity, defs: ReturnType<typeof gameplayDefs> | undefined): void {
    const p = net.get(e, GPiece); const key = p && defs ? defs.pieces.get(p.type)?.key : undefined;
    const tier = key === "windsock" ? 1 : key === "barometer_copper" ? 2 : key === "barometer_powered" ? 3 : 0;
    if (!tier) { if (this.weatherStations.size) this.weatherStations.delete(ve); return; }
    const t = net.get(e, Transform); if (!t) return;
    const w = windsockReading(net, t.x, t.y);
    if (tier === 2) {
      const td = barometerReading(net, t.x, t.y).tendency;
      this.weatherStations.set(ve, { tier: 2, dir: w.dir, stage: w.stage, anim: td === Tendency.Rising ? "rising" : td === Tendency.Falling ? "falling" : td === Tendency.FallingFast ? "falling_fast" : "steady" });
    } else this.weatherStations.set(ve, { tier: tier as 1 | 3, dir: w.dir, stage: w.stage });
  } private litHearths = new Map<number, number>();
  /** ADR-230: clan-tinted piece view entity -> [primary, secondary] RGBA8 (tintmask R/G) + the tint index it was built from. */
  private pieceTintPairs = new Map<number, readonly [number, number]>(); private pieceTintIdx = new Map<number, number>();
  /** ADR-919: cached per-piece-type dynamic-state flag so static walls/floors/roofs skip syncPieceState + syncWeatherStation. */
  private dynamicPieceDefs: ReturnType<typeof gameplayDefs> | undefined;
  private dynamicPieceTypes = new Map<number, boolean>();
  /** ADR-125: character view entities (players/human bots); their Walk plays at walkAnimRate so feet match ground speed. */
  private characters = new Set<number>(); private walkRate = 1;
  /** ADR-305: last nonzero travel heading per net entity, used so idle does not snap to north. */
  private lastFace = new Map<Entity, number>();
  private constructor(readonly renderer: IsoRenderer, readonly registry: AssetRegistry, private readonly ov: ViewOverrides, readonly lights: LightTable) {
    IsoRenderer.registerComponents(this.view);
    // ADR-735: hand the renderer the spatial index so SpriteBatch.prepare() visits only
    // visible chunks (+ the prefetch ring) instead of every sprite entity every frame.
    // Feeding it from the view world's change bits covers every sprite-bearing subsystem
    // (mirror, vehicles, mounts, ladders, ghost, VFX) with no per-system hooks — nothing
    // else in the client or render packages consumes those bits. The full-scan path is
    // the default; ?spatial=1 enables the index for A/B diagnosis on device (ADR-737).
    // (Canvas2DRenderer — the Xbox fallback — has no setSpatialIndex and does its own
    // gather; it is detected by capability, not by class.)
    const canSpatial = typeof (renderer as { setSpatialIndex?: unknown }).setSpatialIndex === "function";
    // ADR-737: spatial culling is OPT-IN (?spatial=1) until its on-device cost is
    // understood. Playtest verdict 2026-12-11: with ADR-735 live the game was "much
    // more choppy" on the user's phone, and ?nospatial=1 (the full-scan path) was
    // "much much less choppy" — the headless bench win did not survive contact with
    // a real device, so the proven full-scan path is the default again.
    this.spatialOn = canSpatial && new URLSearchParams(globalThis.location?.search ?? "").get("spatial") === "1";
    if (this.spatialOn) renderer.setSpatialIndex(this.spatialIndex);
    for (const c of [VAnim, VPiece, VWet, VTemp, VFuel, VEquip, VOffHand, VBurn, VSlotDye]) this.view.register(c);
    useRaidBurning(renderer.burning, registry); // ADR-242: pvp_clan raid flames when served
    const cat = noCosmetics ? undefined : registry.cosmetics;
    // ADR-555: the boot catalog exists but is empty until the wear shards lazy-load, so Appearance
    // is registered (and the appearance binding installed) on the catalog's presence, not its size —
    // resolveLayers already skips unknown wearables, so characters draw body-only until the shards
    // land instead of losing their replicated Appearance entirely.
    if (cat) this.view.register(Appearance);
    renderer.bindGameplay({ animState: VAnim, buildPiece: VPiece, wetness: VWet, bodyTemp: VTemp, lit: VFuel, burning: VBurn, pieceState: (e) => this.pieceStates.get(e), pieceSwing: (e, now) => this.doors.swing(e, now), pieceRoofFx: (e) => (e === this.ghost?.entity ? this.roofPreview?.fx : this.roofs.binding(e)), pieceRoofPlane: (x, y, l) => this.roofs.planeOver(x, y, l), pieceSwingSprite: (e) => this.doors.swingSprite(e), pieceScale: (e) => this.pieceScales.get(e), pieceLit: (e) => this.pieceLit.get(e), pieceWeatherStation: (e) => this.weatherStations.get(e), pieceTints: (e) => this.pieceTintPairs.get(e), litPieces: () => this.litHearths,
      carriedSprite: (e) => this.carriedOf.get(e), bedFit: (e) => this.bedOf.get(e)?.fit, riderClip: (e) => this.riderClipOf.get(e), riderWindow: (e) => this.riderWinOf.get(e), // ADR-244 carry socket / bed fit
      hitFlash: (e) => this.hitPoseOf.get(e)?.flash ?? 0, hitTilt: (e) => this.hitPoseOf.get(e)?.tilt ?? 0,
      animRate: (e, st) => (st === 1 && this.characters.has(e) ? this.walkRate : undefined),
      animChain: (e, st, elapsed) => ((st === 3 || st >= 13) && this.characters.has(e) ? animChainFor(st, this.animCtx(e, elapsed)) : undefined), // ADR-241
      equipment: VEquip, heldSprite: (item) => this.heldSpriteOf(item), heldPose: (e) => this.fishingFx.heldPose(e), heldDye: (e, slot) => { const a = this.view.getArray(e as Entity, VSlotDye, "colors"); const c = a?.[slot] ?? 0; return c !== 0 ? c : undefined; }, offHand: VOffHand, offHandSprite: (item) => this.offHandSpriteOf(item),
      ...(cat ? { appearance: this.appearanceBinding() } : {}) });
  }
  /** ADR-370: boot warm-up result (first-view page-ins), read by main.ts for the load-cost breakdown. */
  warmupResult: WarmupResult | undefined;
  /** ADR-380: ms per boot sub-phase inside IsoView.create (renderer / manifest / painted / registry.* / warmup /
   *  variants / lighting), read by main.ts into the ?diag=1 load-cost breakdown. The registry step is split by
   *  atlas.rebuildTimings; without it (Canvas2D) the whole setRegistry call is one "registry" phase.
   *  ADR-548: entries with `parent` are parts of the named phase (painted.<group>, registry.* splits) —
   *  main.ts renders them but keeps them out of the "other" residual, so they never double-count. */
  bootPhases: { name: string; ms: number; parent?: string }[] = [];
  /** ADR-548: painted PNG bytes per atlas (blob.size), read by main.ts for the ?diag=1 load-cost note. */
  paintedAtlasBytes: { key: string; bytes: number }[] = [];
  /** ADR-548: cold-atlas bytes + body-page count note (not ms — see IsoView.create), read by main.ts. */
  registryNote: string | undefined;
  /** ADR-240: `charArt` setting (?charArt= / localStorage): v1 (default), v2s = local player only, v2s-all = every character. */
  charArt: CharArt = parseCharArt(new URLSearchParams(globalThis.location?.search ?? "").get("charArt"), (() => { try { return globalThis.localStorage?.getItem("charArt"); } catch { return null; } })());
  private charArtMapper?: CharArtMapper;
  /** v2 hits by twin (`v2s_`+key) / slot alias, and v1 fallbacks (diagnostics). */
  get charArtStats(): { twin: number; alias: number; v1: number } { return this.charArtMapper?.stats ?? { twin: 0, alias: 0, v1: 0 }; }
  private charArtOn(ve: number): boolean { return this.charArt === "v2s-all" || (this.charArt === "v2s" && ve === this.focusVe); }
  /** ADR-711: the paper-doll binding, built from the CURRENT cosmetics catalog. mergeWearShard
   * REPLACES registry.cosmetics on every shard merge, so a binding built once at construction
   * keeps resolving against the empty boot catalog and no customization layer ever draws in the
   * world (the creator reads the live catalog, so it looked fine there). ensureWearShards rebinds
   * after each load — a fresh binding object also resets the renderer's LayerCache, which is
   * keyed by binding identity (sprites.ts), so already-synced looks re-resolve and dress. */
  private appearanceBinding() {
    const cat = noCosmetics ? undefined : this.registry.cosmetics;
    if (!cat) return undefined as never;
    return { ...coreAppearanceBinding(cat), override: (_w: unknown, ve: number) => { const g = this.gearOf.get(ve) ?? null; const bed = this.bedOf.get(ve); const extra = (this.charArtOn(ve) ? 7919 : 0) + (bed ? bed.salt : 0); return extra ? { salt: (g?.salt ?? 0) + extra, parts: g?.parts ?? [] } : g; }, mapLayers: <L extends { sprite: number; slot: string; layerName?: string }>(ve: number, ls: readonly L[]): L[] => this.charArtLayers(ve, ls) };
  }
  private charArtLayers<L extends { sprite: number; slot: string; layerName?: string }>(ve: number, ls: readonly L[]): L[] {
    const bed = this.bedOf.get(ve);
    if (bed) return mapSleepTuckLayers(this.registry.ids.sprites, ls, bed);
    if (!this.charArtOn(ve)) return [...ls];
    return (this.charArtMapper ??= new CharArtMapper(this.registry.ids.sprites)).map(ls);
  }
  /** ADR-135: view entity -> worn-gear paper-doll overrides (salt = hash of the worn items). */
  private gearOf = new Map<number, { salt: number; parts: Array<[number, number]> }>();
  private heldCache = new Map<number, number | undefined>();
  /** ADR-241 anim chain context: view entities moving this sync / in a driver seat; item id -> [key, weaponClassOf]. */
  private movingVe = new Set<number>(); private driverVe = new Set<number>();
  /** ADR-244: sleeper ve -> bed lie kind + bedFits offset; carrier ve -> carried bag sprite; net bags hidden while carried. */
  private bedOf = new Map<number, SleepTuckBedInfo & { fit: { x: number; y: number }; salt: number }>(); private carriedOf = new Map<number, number>(); private carriedNet = new Set<Entity>();
  /** ADR-256: GrazedTile tiles from the net world. ADR-505: per-chunk revisions, so a graze rebuilds one terrain chunk
   *  (WebGL2) / the gt blocks over it (Canvas2D) instead of every chunk; numeric keys, no per-frame Set/string churn. */
  private readonly grazed = new GrazedTiles(); private grazedBound = false; private microBiomeBound = false; private microBiomeSeed = -1;

  /** ADR-256: mirror GrazedTile entities from the net world onto the renderer (view World has no GrazedTile). */
  private syncGrazed(net: World, tiles?: TileMap): void {
    const g = this.grazed; g.begin();
    if (net.isRegistered(GrazedTile)) for (const e of net.query([GrazedTile])) { const t = net.get(e, GrazedTile)!; g.add(t.tx, t.ty); }
    g.commit();
    if (!this.grazedBound) { this.renderer.setGrazedTiles(g); this.grazedBound = true; }
    // ADR-874: the replicated client world keeps seed 1, so sample micro-biomes with the server seed carried on WorldRules.
    if (tiles) {
      const rules = net.isRegistered(WorldRules) ? net.get(net.environment, WorldRules) : undefined;
      const seed = rules && rules.seedKnown ? rules.seed >>> 0 : undefined;
      if (seed !== undefined && (!this.microBiomeBound || this.microBiomeSeed !== seed)) {
        const tm = tiles;
        this.renderer.setMicroBiomeAt((tx, ty) => { const t = tm.getTile(tx, ty); if (t === 0 || t === 1 || t === 8) return null; const c = tm.getChunk(Math.floor(tx / CHUNK_SIZE), Math.floor(ty / CHUNK_SIZE)); const h = c ? terrainLevel(t, c.getHeight(((tx % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE, ((ty % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE)) : 0; return sampleMicroBiome(seed, tx, ty, t, h, (x, y) => tm.getTile(x, y)); });
        this.microBiomeBound = true;
        this.microBiomeSeed = seed;
        const tt = (this.renderer as unknown as { tiles?: { grazedRev: number } }).tiles;
        if (tt) tt.grazedRev = (tt.grazedRev + 1) | 0;
      }
    }
  }
  private syncStance(net: World, e: Entity, ve: Entity): void {
    const s = net.isRegistered(Stance) ? net.get(e, Stance) : undefined;
    if (s && s.mode === StanceMode.Sleep && s.lie) {
      const b = netIdEntity(net, s.bedNetId); let fit = { x: 0, y: 0 }; let spriteKey = "bed"; let spot = "single";
      if (b !== undefined && net.has(b, GPiece)) {
        const key = gameplayDefs(net).pieces.get(net.getField(b, GPiece, "type")!)?.key ?? "bed";
        spot = bedSpots(key)[s.spot] ?? "single";
        fit = bedFit(key, spot, bedRot(net.getField(b, Transform, "facing") ?? 0));
        const bve = this.map.get(b);
        if (bve !== undefined && this.view.has(bve, VPiece)) {
          try { spriteKey = this.registry.ids.sprites.key(this.view.getField(bve, VPiece, "visualId")!) ?? key; } catch { spriteKey = key; }
        } else spriteKey = key;
      }
      const lie: "lie" | "under" = s.lie === 2 ? "under" : "lie";
      let salt = 31337 + (lie === "under" ? 1 : 0);
      for (let i = 0; i < spriteKey.length; i++) salt = (Math.imul(salt, 31) + spriteKey.charCodeAt(i)) | 0;
      for (let i = 0; i < spot.length; i++) salt = (Math.imul(salt, 31) + spot.charCodeAt(i)) | 0;
      this.bedOf.set(ve, { lie, fit, spriteKey, spot, salt: (salt & 0xffff) || 1 });
    } else this.bedOf.delete(ve);
    const b = s && s.mode === StanceMode.Carry && s.carriedNetId ? netIdEntity(net, s.carriedNetId) : undefined;
    const bve = b !== undefined ? this.map.get(b) : undefined;
    if (b !== undefined) this.carriedNet.add(b);
    if (bve !== undefined && this.view.has(bve, Sprite)) this.carriedOf.set(ve, this.view.getField(bve, Sprite, "spriteId")!); else this.carriedOf.delete(ve);
  }
  private itemClass = new Map<number, readonly [string, string]>();
  private chainCtx: AnimChainCtx = {};
  private animCtx(ve: number, elapsed: number): AnimChainCtx {
    const c = this.chainCtx; c.moving = this.movingVe.has(ve); c.driver = this.driverVe.has(ve); c.elapsed = elapsed; c.bed = this.bedOf.get(ve)?.lie; c.ride = this.rideOf.get(ve); // ADR-244 (c), ADR-319 ride gait
    const item = this.view.has(ve as Entity, VEquip) ? this.view.getField(ve as Entity, VEquip, "mainHandItem") ?? 0 : 0;
    let ic = this.itemClass.get(item);
    if (!ic) { const key = item && this.netRef ? gameplayDefs(this.netRef).items.get(item)?.key ?? "" : ""; ic = [key, weaponClassOf(key || undefined)]; if (this.netRef || !item) this.itemClass.set(item, ic); }
    c.itemKey = ic[0]; c.weaponClass = ic[1];
    return c;
  }
  private heldSpriteOf(item: number): number | undefined {
    if (this.heldCache.has(item)) return this.heldCache.get(item);
    const key = this.netRef ? gameplayDefs(this.netRef).items.get(item)?.key : undefined; if (!key) return undefined;
    const id = this.registry.ids.sprites.tryId(`held_${key}`); this.heldCache.set(item, id); return id;
  }
  private offCache = new Map<number, number | undefined>();
  private offHandSpriteOf(item: number): number | undefined {
    if (this.offCache.has(item)) return this.offCache.get(item);
    const key = this.netRef ? gameplayDefs(this.netRef).items.get(item)?.key : undefined; if (!key) return undefined;
    const id = resolveOffHandSprite(key, (k) => this.registry.ids.sprites.tryId(k)); this.offCache.set(item, id); return id;
  }
  /** ADR-216: character view entity -> its held-light view entity (separate so the character sprite never gets BloomSource). */
  private heldLights = new Map<number, number>(); private heldLightCache = new Map<number, LightSpec | undefined>();
  private heldLightSpec(item: number): LightSpec | undefined {
    if (!item || !this.netRef) return undefined; if (this.heldLightCache.has(item)) return this.heldLightCache.get(item);
    const def = gameplayDefs(this.netRef).items.get(item); const hl = def?.heldLight ?? 0;
    // ADR-217: the drawn radius is the item's gameplay heldLight (what repels zombies); any heldLight item without its own held_<key> look borrows the torch's
    const base = this.lights.held(def?.key) ?? (hl > 0 ? this.lights.held("torch") : undefined);
    const spec = base ? LightTable.withRadius(base, hl) : undefined; this.heldLightCache.set(item, spec); return spec;
  }
  private dropHeldLight(ve: number): void { const le = this.heldLights.get(ve); if (le !== undefined) { this.view.destroy(le); this.heldLights.delete(ve); } }
  private syncHeldLight(net: World, e: Entity, ve: number): void {
    this.netRef = net;
    const mh = net.isRegistered(Equipment) && net.has(e, Equipment) ? (net.getField(e, Equipment, "mainHandItem") ?? 0) : 0;
    const oh = net.isRegistered(Worn) && net.has(e, Worn) ? (net.get(e, Worn)?.item[OFFHAND_SLOT] ?? 0) : 0;
    const sm = net.has(e, Dead) ? undefined : this.heldLightSpec(mh), so = net.has(e, Dead) ? undefined : this.heldLightSpec(oh);
    const spec = sm && so ? (so.radius > sm.radius ? so : sm) : sm ?? so; // ADR-217: larger of main / off hand, = gameplay heldLightRadius
    if (!spec) { this.dropHeldLight(ve); return; }
    const v = this.view; const t = v.get(ve, Transform)!, p = v.get(ve, PrevTransform) ?? t; let le = this.heldLights.get(ve);
    if (le === undefined) { le = v.create(); this.heldLights.set(ve, le); v.add(le, Transform, { x: t.x, y: t.y, z: t.z, facing: 0 }); v.add(le, PrevTransform, { x: p.x, y: p.y, z: p.z, facing: 0 }); v.add(le, LightSource, { ...spec }); return; }
    v.set(le, PrevTransform, { x: p.x, y: p.y, z: p.z }); v.set(le, Transform, { x: t.x, y: t.y, z: t.z });
    const L = v.get(le, LightSource)!; if (L.radius !== spec.radius || L.intensity !== spec.intensity || L.r !== spec.r) v.set(le, LightSource, { ...spec });
  }
  private netRef: World | null = null;
  get appearanceEnabled(): boolean { return this.view.isRegistered(Appearance); }

  /** ADR-555: wear shards excluded from the boot manifest, in index order; empty once loaded. */
  deferredWearShards: ManifestShardRef[] = [];
  private wearIO: WearShardIO | undefined;
  private wearArtPackBase = "";
  private wearLoad: Promise<void> | undefined;
  /** ADR-797: the pending wear-shard load was triggered from inside the world (a replicated look),
   *  so its registry rebuild keeps resize slicing on; pre-entry triggers leave this false. */
  private wearLoadInWorld = false;
  private wearDisabled = false;
  /**
   * ADR-555: lazy-load every deferred wear shard into the boot registry (in place — sprite ids are
   * stable via ids.lock.json, so entities already holding wearable ids keep working), extend the
   * atlas sources with the merged wear atlases (painted blob sources already in the map are never
   * overwritten; paper-doll pages stay 1x-only as at boot), and rebuild the atlas registry so the
   * wear pages can stream. Idempotent and in-flight-guarded: concurrent triggers share one load,
   * and a failed shard stays deferred for a later retry. Called before the character creator opens
   * (main.ts), at world entry (main.ts drainFirstView, ADR-797 — phones otherwise boot with an
   * empty cosmetics catalog), and when a replicated look first names a wearable the boot catalog
   * does not know.
   * The rebuild is a one-off menu/entry cost, not a boot cost — it never runs before first paint.
   */
  async ensureWearShards(): Promise<void> {
    if (this.wearDisabled || !this.deferredWearShards.length) return;
    if (!this.wearLoad) {
      // ADR-797: an in-world trigger (a replicated look naming an unknown wearable) keeps resize
      // slicing ON for the registry rebuild — the unsliced fast path is a menu/entry affordance,
      // and mid-world it ran the whole rebuild as one unbroken main-thread block. Pre-entry
      // callers (creator, server start, the entry drain) keep the unsliced fast path. The first
      // caller wins for a shared in-flight load (wearLoadInWorld is read once, here).
      const inWorld = this.wearLoadInWorld;
      this.wearLoad = (async () => {
        const io = this.wearIO; if (!io) return;
        // hair ships as two shards (hair.1 + hair.2) that share the category "hair"; loadWearShard merges every
        // shard of a category at once, so load each category once (a second call would reject "already merged").
        const cats = [...new Set(this.deferredWearShards.map((s) => s.category))];
        await Promise.all(cats.map((c) => loadWearShard(this.registry, c, io)));
        this.deferredWearShards = [];
        const sources = new Map(this.renderer.atlas.sources);
        for (const [k, src] of sourcesFromManifest(this.registry, `${this.wearArtPackBase}manifest.json`, {}, { probeSiblings: false })) {
          if (sources.has(k)) continue;
          // Character @2x pages stay available: magnified dolls pick the 2x art (character pools), Canvas2D draws it when magnified.
          sources.set(k, src);
        }
        if (!inWorld) setResizeSlicing(false);
        try { await this.renderer.atlas.setRegistry(this.registry, sources); } finally { if (!inWorld) setResizeSlicing(true); }
        // ADR-711: the merges above replaced registry.cosmetics — rebind the paper-doll binding
        // against the full catalog, or in-world characters keep resolving against the empty
        // boot catalog and customization never shows.
        const ab = this.appearanceBinding(); if (ab) this.renderer.bindGameplay({ appearance: ab });
      })().catch((e) => {
        // Keep the shards that did not land deferred so a later trigger retries only those.
        const loaded = this.registry.wearMerge?.loaded ?? [];
        this.deferredWearShards = this.deferredWearShards.filter((s) => !loaded.includes(s.category));
        this.wearLoad = undefined;
        console.warn("[view] wear shards failed to load", e);
      });
    }
    await this.wearLoad;
  }

  static async create(canvas: HTMLCanvasElement, base: string, ov: ViewOverrides = {}, onStage: (stage: string, f: number, label?: string) => void = () => {}): Promise<IsoView> {
    // ADR-380: split the boot load-cost bucket into sub-phases (cheap performance.now() marks, no allocations per
    // frame — this runs once at boot; the split is what Tracey's next ?diag=1 shows, so the 28.5 s boot can be cut
    // where it actually costs instead of by guessing).
    const phases: { name: string; ms: number; parent?: string }[] = [];
    const phase = (name: string, t0: number): void => { phases.push({ name, ms: Math.round(performance.now() - t0) }); };
    let t0 = performance.now();
    onStage("renderer", 0);
    const q0 = new URLSearchParams(location.search);
    // ADR-918: manifest and wearable metadata do not depend on the graphics context.
    // Start their downloads now so they overlap renderer creation and shader setup.
    setPrefetchPaused(true);
    const manifestEarly = loadMergedManifest(base + "art/").then((m) => {
      const { registry, deferredWearShards, wearIO } = m;
      const wearPreload = deferredWearShards.length && q0.get("cz") !== "0"
        ? Promise.all([...new Set(deferredWearShards.map((s) => s.category))].map((c) => loadWearShard(registry, c, wearIO))).then(() => true, (e) => { console.warn("[view] boot wear shards failed; deferring", e); return false; })
        : Promise.resolve(false);
      return { m, wearPreload };
    });
    void manifestEarly.catch(() => undefined); // rethrown where the manifest is awaited
    // WebGL2 -> Canvas2D sprites -> (main.ts) debug. Probe a FRESH canvas: a lost/blocked context on #game must not decide.
    const probe = (k: "webgl2" | "2d"): unknown => { const c = document.createElement("canvas"); const ctx = c.getContext(k, k === "webgl2" ? { powerPreference: "default" } : undefined); if (ctx && k === "webgl2") (ctx as WebGL2RenderingContext).getExtension("WEBGL_lose_context")?.loseContext(); return !!ctx; };
    const kind = chooseRenderer(probe, { forceCanvas: q0.get("renderer") === "canvas" });
    const lightIndex = new LightPassageIndex(); // ADR-650: one provider instance shared by whichever renderer is built
    // ADR-913: #game may already own a WebGL2 context (IsoRenderer got far enough to claim it, then threw) —
    // getContext("2d") on it returns null, so the sprite fallback draws on an overlay canvas (input stays on
    // #game, as main.ts's debug fallback does) instead of dying into the debug dots.
    const make2d = (): IsoRenderer => { console.warn("[view] WebGL2 unavailable: Canvas2D sprite renderer"); let r2: Canvas2DRenderer; try { r2 = new Canvas2DRenderer(canvas); } catch { const c = document.createElement("canvas"); c.id = "game-canvas2d"; c.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none"; canvas.after(c); r2 = new Canvas2DRenderer(c); } r2.occlusion = lightIndex; return r2 as unknown as IsoRenderer; };
    let renderer: IsoRenderer;
    const glFlags = levelFlags(effectiveLevel(location.search)) ?? (q0.get("safe") === "1" && !q0.get("gl") ? ["lowend" as const] : undefined);
    const onRenderError = (e: RenderError): void => { if (e.kind !== "context-restored" && e.kind !== "context-lost") /* ADR-199: gl-recovery already reports the loss (one overlay, not two) */ showRenderError(`Renderer: ${e.kind}`, `${e.message}${e.detail ? `\n${e.detail.slice(0, 300)}` : ""}\nTry ?gl=lowend or ?safe=1 — please report this text.`); };
    // ADR-653: makeWebGpu() — only under ?renderer=webgpu, and only when WebGL2 exists (its probe sets the budgets);
    // any failure falls through to the WebGL2 IsoRenderer below.
    const makeWebGpu = async (): Promise<IsoRenderer | null> => (await tryWebGpu<IsoRenderer>({
      gpu: navigatorGpu() as GpuEntryLike | undefined, canvas, probeCanvas: () => document.createElement("canvas"),
      glCaps: () => { const g = document.createElement("canvas").getContext("webgl2", { antialias: false, depth: false, stencil: false, powerPreference: "default" }); if (!g) return null; const c = detectCapabilities(g, { flags: glFlags ?? parseGlFlags(location.search) }); g.getExtension("WEBGL_lose_context")?.loseContext(); return c; },
      build: (gpu, caps) => new WebGpuRenderer(canvas, gpu, caps, { paletteEncoder: createPaletteEncoder(), lightOcclusion: lightIndex, onError: onRenderError,
        onDeviceLost: () => { showRenderError("WebGPU device lost", "Reloading on WebGL2 for this tab."); setTimeout(() => location.reload(), 1500); } }) as unknown as IsoRenderer,
      reload: () => location.reload(),
    })).renderer;
    const gpuR = kind === "webgl2" && wantsWebGpu(location.search) ? await makeWebGpu() : null;
    // ADR-655/656: ?parity=sprites|lights (QA only) — the WebGL2 session's atlas also feeds a WebGPU storage; sprites are compared per frame
    const parity = !gpuR && kind === "webgl2" && wantsParity(location.search) ? await setupSpriteParity(navigatorGpu() as GpuEntryLike | undefined) : null;
    if (gpuR) renderer = gpuR;
    else if (kind === "canvas2d") renderer = make2d();
    else if (kind === "debug") throw new Error("no WebGL2 and no Canvas2D");
    else try { renderer = new IsoRenderer(canvas, { preserveDrawingBuffer: q0.has("shot"), paletteEncoder: createPaletteEncoder(), lightOcclusion: lightIndex, ...(parity ? { atlasGl: parity.atlasGl } : {}),
      // ?safe=1 implies ?gl=lowend (mediump, no float targets, low texture memory)
      // after a context loss gl-recovery.ts steps the level down (sessionStorage) so a reload starts lower and never loops
      ...(levelFlags(effectiveLevel(location.search)) ? { gl: levelFlags(effectiveLevel(location.search))! } : q0.get("safe") === "1" && !q0.get("gl") ? { gl: ["lowend" as const] } : {}),
      onError: onRenderError });
    } catch (e) { console.warn("[view] IsoRenderer failed", e); try { renderer = make2d(); } catch { throw e; } } // ADR-913: surface the original GL failure, never the secondary Canvas2D one
    if (parity && renderer instanceof IsoRenderer) parity.attach(renderer);
    if (renderer instanceof IsoRenderer && q0.get("sun") === "off") renderer.sunShadows = false; // ADR-664 A/B: the pre-sun blob shadows
    if (renderer instanceof IsoRenderer && q0.get("sun") === "on") renderer.sunForce = true; // ADR-664 QA: sun shadows even past the low-tier budget fallback
    { const c = renderer.capabilities; console.info(`[view] gl ${c.renderer} mobile=${c.mobile} lowEnd=${c.lowEnd} flags=${c.flags.join(",")} fallbacks=${c.fallbacks.join("; ")}`); (globalThis as { __renderCaps?: unknown }).__renderCaps = c; }
    phase("renderer", t0); t0 = performance.now();
    onStage("manifest", 0);
    setPrefetchPaused(true);
    const packBase = `${base}art/pack/`;
    const early = await manifestEarly; const { registry, deferredWearShards, wearIO } = early.m; const earlyWearPreload = early.wearPreload;
    let bootWearShards = deferredWearShards;
    // ADR-903: start wear shard loads at manifest end (was after painted setup; warm painted
    // left only ~0.24s overlap, wearWait paid 2.995s serially before setRegistry).
    const wearPreload = earlyWearPreload;
    void wearPreload.then(() => { ov.onCatalogReady?.(registry.cosmetics?.size ? registry.cosmetics : undefined); });
    onStage("atlases", 0);
    const sources = sourcesFromManifest(registry, packBase + "manifest.json", {}, { probeSiblings: false });
    phase("manifest", t0); t0 = performance.now();
    // ADR-548: time one painter group + record its PNG bytes (diag only — same painters,
    // same sources). ADR-900: byte counts are reported by the group orchestrator through
    // env.reportBytes (hits + fresh encodes; task410's 1x/@2x variant keys aggregate onto
    // the atlas key) instead of fetching every blob: URL back sequentially after the group.
    // ADR-551: the groups run concurrently, so a group's ms is its own start-to-finish wall
    // time and groups may overlap; start order is still the listed order below.
    const paintedGroups: { name: string; ms: number }[] = [];
    const paintedAtlasBytes: { key: string; bytes: number }[] = [];
    const paintGroup = async (name: string, run: (env: { reportBytes: (key: string, bytes: number) => void }) => Promise<Map<string, AtlasSource>>): Promise<void> => {
      const g0 = performance.now();
      const bytesByKey = new Map<string, number>();
      const out = await run({ reportBytes: (key, bytes) => { const k = key.replace(/@2x$/, ""); bytesByKey.set(k, (bytesByKey.get(k) ?? 0) + bytes); } });
      for (const [k, src] of out) if (registry.atlases.has(k)) sources.set(k, src);
      for (const k of out.keys()) { const bytes = bytesByKey.get(k); if (bytes !== undefined) paintedAtlasBytes.push({ key: k, bytes }); }
      paintedGroups.push({ name: `painted.${name}`, ms: Math.round(performance.now() - g0) });
    };
    // ADR-900: overlap the small JSON legs (piece variants, hand maps, render tuning) with
    // the painted phase — they were fetched sequentially after warmup, on the critical path,
    // while the paint workers ran. Fetches start now; results are awaited at the same
    // phases as before (modeled saving: the variants+lighting fetch latency, ~3 sequential
    // round trips on a cold cache, hidden under painted/registry/warmup).
    const tuningUrl = `${base}art/survival_fx/render_tuning.json`;
    const fetchJson = (url: string): Promise<unknown> => assetFetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const variantsFetch = fetchJson(packBase + "piece_variants.json");
    const handsFetch = ["characters", "characters_b", "characters_c"].filter((a) => registry.atlases.has(a))
      .map((a) => fetchJson(`${packBase}atlases/${a}.hands.json`).then((h) => [a, h] as const));
    const tuningFetch = fetchJson(tuningUrl);
    // ADR-551: the 13 painter groups run CONCURRENTLY (one Promise.all), not one after another.
    // Each group is still cache-first (ADR-550: a warm boot paints nothing anywhere); on a cold
    // boot the misses paint in the Worker pool (2–4 paint-worker.ts threads, created lazily on
    // the first miss, so a warm boot pays nothing for threads it never uses) and fall back to
    // main-thread paint if no Worker exists or a worker fails. Per-group ms may therefore
    // OVERLAP, so the group entries can sum past the painted parent — partitionPhase drops
    // the (negative) residual instead of showing it, as ADR-548 already documents. The pool
    // is terminated once the phase closes: painting is boot-only work.
    // ADR-837: preload deferred wear shards concurrently with painted atlases on ALL platforms
    // (extending ADR-751's single-rebuild win from consoles to PC & mobile). Singleplayer / host /
    // character-creator always call ensureWearShards() immediately after boot, which previously
    // forced a SECOND full 417-image setRegistry() rebuild. Overlapping shard JSON loads with
    // painted keeps boot manifest excludeWearShards: true (ADR-555) while avoiding the 2nd rebuild.
    const paintPool = createPaintWorkerPool();
    try {
      await Promise.all([
        paintGroup("task355", (env) => task355AtlasSources(env, paintPool)),
        paintGroup("task361", (env) => task361AtlasSources(env, paintPool)),
        paintGroup("task410", (env) => task410AtlasSources(env, paintPool)),
        paintGroup("task420", (env) => task420AtlasSources(env, paintPool)),
        paintGroup("task421", (env) => task421AtlasSources(env, paintPool)),
        paintGroup("task422", (env) => task422AtlasSources(env, paintPool)),
        paintGroup("task479", (env) => task479AtlasSources(env, paintPool)),
        paintGroup("adr608", (env) => adr608AtlasSources(env, paintPool)),
        paintGroup("adr636", (env) => adr636AtlasSources(env, paintPool)),
        paintGroup("adr707", (env) => adr707AtlasSources(env, paintPool)),
      ]);
    } finally {
      paintPool?.terminate();
    }
    // ADR-548: the menu-icon paints below are one group (painted.icons) — ~31 small (128x128) icons, each
    // re-painting a cell and doing a synchronous toDataURL("image/png") on the same thread.
    const iconsT0 = performance.now();
    // ADR-837: defer UI CSS menu-icon & guide-art painters off the boot critical path — none of
    // these ~100 data-URL icons are read by setRegistry() or frame 1 of the world, and running
    // them synchronously cost 1.0–2.7 s on every cold and warm boot. Run them in yielded chunks
    // right after boot resolves so every menu icon is ready without stalling the loading screen.
    const deferredIconPainters: (() => void)[] = [
      installStoreMenuIcons, installTask420MenuIcons, installAdr608MenuIcons, installAdr636MenuIcons,
      installAdr707MenuIcons,
      installGuideArt,
    ];
    const scheduleDeferredIcons = (): void => {
      // ADR-896: each painter is one unsliced 90-250 ms block; the old setTimeout(0) chain ran
      // them back-to-back from boot resolve straight through world entry, landing in the first
      // controllable seconds. They now ride the ADR-846/860 warm-queue rules as one-shot units:
      // genuine idle room, or a timeout slot only while frames are in budget (governor EMA at
      // its 20 ms target and samples not held for entry) — menu idle still finishes them before
      // entry; entry churn defers them. The icons are not on screen until a menu opens.
      runWarmQueue(
        deferredIconPainters.map((p, i) => ({ name: `deferred-icons-${i}`, oneShot: true, run: () => { p(); return true; } })),
        {
          paused: () => typeof document !== "undefined" && document.hidden,
          overBudget: () => !!renderer.quality?.isHoldingSamples || (renderer.quality?.governor?.ema ?? Infinity) > 20,
        },
      );
    };
    // ADR-387: the Guide's own book icon (its menu entry carried the 📖 emoji) — painted at runtime
    // from the guide-art painter and registered in ICON_DATA, so the pause/settings Guide buttons and
    // the Guide panel headers render it. Safe no-op without a canvas.
    // ADR-815: guide_book now ships as public/icons/guide_book.png + items_veh_extra static CSS.
    // wet_wood, dung, dung_fertilizer, harness, fishing_rod, the cured meats, smoked fish and the four well-water
    // containers now ship binary icons (items_old atlas), so their runtime painters (ADR-457 / ADR-493 / the ADR-361
    // harness tile) are gone; the CSS [data-icon] rules come from the generated gameplay-panels.css block.
    paintedGroups.push({ name: "painted.icons", ms: Math.round(performance.now() - iconsT0) });
    // Art's customization pack (~220 paper-doll atlases, 1008x960): the renderer packs every atlas into one 2048² texture
    // array, so these alone need ~1.7 GiB of VRAM ("Texture total allocation size is too large" -> every sprite black).
    // Until Render loads outfit layers on demand, keep them out unless the array fits (?cz=1 forces them in).
    // Paper-doll layers are ON by default: Render streams wearable pages through a refcounted pool within the VRAM budget
    // (renderer.vram). ?cz=0 turns them off; under ?gl=lowend only the nearest DRESSED_LOWEND characters are dressed.
    const custom = [...registry.atlases.values()].filter((a) => /(^|\/)customization\//.test(a.image)).map((a) => a.key);
    // Character @2x pages stay available (were stripped to 1x): magnified dolls pick the 2x art.
    lowendDress = renderer.capabilities.lowEnd || renderer.capabilities.flags.includes("lowend");
    if (q0.get("cz") === "1") lowendDress = false;
    if (custom.length && q0.get("cz") === "0") {
      for (const k of custom) { (registry.atlases as Map<string, unknown>).delete(k); sources.delete(k); }
      noCosmetics = true;
    }
    // ADR-555: with ?cz=0 the wear shards stay out for good (their atlases were just deleted above).
    // ADR-118: count atlas/KTX2 image responses as they land (Resource Timing works for fetch and <img>); expected =
    // the eager atlases (paper-doll/streamed ones load on demand later), so the fraction stays honest and capped < 1.
    // Task 34 blob URLs carry no file extension, so the png-regex watcher never counts them; exclude them so the fraction stays honest.
    const paintedAtlas = new Set<string>([...(TASK355_ATLAS_KEYS as readonly string[]), ...(TASK361_ATLAS_KEYS as readonly string[]), ...(TASK410_ATLAS_KEYS as readonly string[]), ...(TASK420_ATLAS_KEYS as readonly string[]), ...(TASK421_ATLAS_KEYS as readonly string[]), ...(TASK422_ATLAS_KEYS as readonly string[]), ...(ADR608_ATLAS_KEYS as readonly string[]), ...(ADR636_ATLAS_KEYS as readonly string[])]);
    const expected = [...registry.atlases.keys()].filter((k) => !custom.includes(k) && !paintedAtlas.has(k)).length;
    const stopWatch = watchResources(/\.(png|webp|ktx2|avif|jpe?g)(\?|$)/i, (n, bytes) => onStage("atlases", countFraction(n, expected), `Loading sprite atlases (${n}/${expected}${bytes ? `, ${(bytes / 1048576).toFixed(1)} MB` : ""})`));
    // ADR-380: the initial setRegistry has no frames to protect — disable the ADR-190 resize slicer for it (its
    // per-6ms frame yields turn resize CPU into several seconds of wall time during boot); re-tiers keep slicing.
    // The registry split comes from atlas.rebuildTimings; without it (Canvas2D) the whole call is one phase.
    phase("painted", t0); t0 = performance.now();
    // ADR-550: prune painted PNGs from retired painter hashes — bounded, async, never blocks
    // boot (fire-and-forget; prunePaintedCache never throws). The keep-set is the keys this
    // boot looked up or stored.
    void prunePaintedCache();
    // ADR-548: per-group split of the painted bracket (one entry per painter group + icons; the
    // residual — paper-doll loop, watcher setup — lands in painted.other). The groups sum to the
    // parent (up to ~1 ms of rounding per group); main.ts renders them via the parent marker.
    for (const e of partitionPhase("painted", phases[phases.length - 1]!.ms, paintedGroups)) phases.push(e);
    // ADR-751 / ADR-837: merge the preloaded wear shards BEFORE the single boot rebuild on ALL
    // platforms so ensureWearShards() never triggers a second 417-image setRegistry() rebuild.
    if (bootWearShards.length && !noCosmetics) {
      const wearT0 = performance.now(); // ADR-902: this wait was unattributed boot "other" (painted warm unmasked it)
      const ok = await wearPreload;
      phases.push({ name: "wearWait", ms: Math.round(performance.now() - wearT0) });
      if (ok) {
        for (const [k, src] of sourcesFromManifest(registry, packBase + "manifest.json", {}, { probeSiblings: false })) {
          if (sources.has(k)) continue;
          // Character @2x pages stay available (see the boot note above).
          sources.set(k, src);
        }
        bootWearShards = [];
      } else {
        const loaded = registry.wearMerge?.loaded ?? [];
        bootWearShards = bootWearShards.filter((s) => !loaded.includes(s.category));
      }
    }
    setResizeSlicing(false);
    applyTierSeed(renderer.atlas as unknown as TierSeedAtlas); // ADR-662: plan the boot from the last entry's drawn set
    const registryT0 = performance.now(); // ADR-902: registry wall vs sum of rebuild brackets
    try { await renderer.atlas.setRegistry(registry, sources); } finally { stopWatch(); }
    const registryWallMs = performance.now() - registryT0;
    const rt = renderer.atlas?.rebuildTimings;
    let registryNote: string | undefined;
    if (rt) {
      // ADR-548: the rebuild sub-splits ride as parent-marked entries (parts of registry.fetch /
      // registry.fitBudget / registry.upload — never double-counted; see partitionPhase/main.ts).
      // Existing phase names/fields are intact — only sub-fields are added.
      const rtPairs: { key: keyof typeof rt; label: string; parent?: string }[] = [
        { key: "fetchDecode", label: "registry.fetch" },
        { key: "fetchDecodeFetch", label: "registry.fetch.fetch", parent: "registry.fetch" },
        { key: "fetchDecodeDecode", label: "registry.fetch.decode", parent: "registry.fetch" },
        { key: "fetchDecodeWait", label: "registry.fetch.wait", parent: "registry.fetch" },
        { key: "fitBudget", label: "registry.fitBudget" },
        { key: "fitBudgetSearch", label: "registry.fitBudget.search", parent: "registry.fitBudget" },
        { key: "fitBudgetResizes", label: "registry.fitBudget.resizes", parent: "registry.fitBudget" },
        { key: "halveSide", label: "registry.halveSide" },
        { key: "layout", label: "registry.layout" },
        { key: "upload", label: "registry.upload" },
        { key: "uploadAlloc", label: "registry.upload.alloc", parent: "registry.upload" },
        { key: "uploadCopies", label: "registry.upload.copies", parent: "registry.upload" },
        { key: "uploadMips", label: "registry.upload.mips", parent: "registry.upload" },
        { key: "tables", label: "registry.tables" },
        { key: "bodies", label: "registry.bodies" },
        { key: "restore", label: "registry.restore" },
      ];
      for (const p of rtPairs) phases.push({ name: p.label, ms: Math.round(rt[p.key]), ...(p.parent ? { parent: p.parent } : {}) });
      const registryNamed = rtPairs.filter((p) => !p.parent).reduce((sum, p) => sum + rt[p.key], 0);
      if (registryWallMs > registryNamed) phases.push({ name: "registry.other", ms: Math.round(registryWallMs - registryNamed) });
      // ADR-548: cold-atlas bytes + body-page count are not ms, so they ride as a load-cost note
      // (main.ts), not a sub-phase — the byte share ADR-552 needs and the count ADR-553 needs.
      const vs = renderer.atlas?.vramStats;
      registryNote = `registry: ${vs?.coldAtlases ?? 0} cold atlases (${(rt.coldAtlasBytes / 1048576).toFixed(1)} MB) · ${rt.bodyPages} body pages` +
        // ADR-557: load/source counts + slot peak + resize chain split are not phases — they ride
        // the note like the cold/body counts above (main.ts renders it verbatim).
        ` · ${rt.fetchDecodeLoads} loads (cache ${rt.fetchDecodeCacheHits} / network ${rt.fetchDecodeNetwork}, slot peak ${rt.fetchDecodePeak}, decode peak ${rt.fetchDecodeDecodePeak}) · resize chain wait ${Math.round(rt.resizeChainWait)}ms / run ${Math.round(rt.resizeChainRun)}ms`;
    } else phases.push({ name: "registry", ms: Math.round(performance.now() - t0) });
    t0 = performance.now();
    // ADR-370: warm-up window — page the visible-pin lazy sheets (furniture / buildings / openings /
    // defenses stream pages, in view at almost any spawn) in before the first paint, at near-player
    // priority, bounded so a slow device just gets a soft start instead of a stalled boot.
    // Resident atlases are already on the GPU; the window only covers lazy pages.
    // ADR-374: no firstView set is knowable here — no world, player or camera target exists yet,
    // so tier-0 ordering cannot happen at boot (it happens at world entry in main.ts
    // drainFirstView, once frames have synced the view). The page count is clamped to the
    // stream pool (warmupPageBudget: 12 on a low-memory pool, not 24); warmupFirstView clamps
    // again internally, so the cap holds even if this call site is ever bypassed.
    const warmupKeys = [...registry.atlases.keys()].filter((k) => isWarmupCandidate(k));
    let warmupResult: WarmupResult | undefined;
    try {
      warmupResult = await renderer.atlas.warmupFirstView?.(warmupKeys, { maxPages: warmupPageBudget(renderer.atlas.streamPoolSlots?.()) });
    } finally { setResizeSlicing(true); }
    phase("warmup", t0); t0 = performance.now();
    onStage("atlases", 1); onStage("variants", 0);
    const pv = await variantsFetch as { pieces?: Record<string, string[]> } | null; // ADR-900: fetched during painted
    if (pv?.pieces) renderer.atlas.setPieceVariants(pv.pieces);
    onStage("variants", 0.5); // ADR-694: honest midpoint — variant table in, per-atlas hand maps still loading
    for (const [a, h] of await Promise.all(handsFetch)) {
      const hands = h as Parameters<typeof renderer.atlas.setHands>[1] | null;
      if (hands?.hands) renderer.atlas.setHands(a, hands);
    }
    phase("variants", t0); t0 = performance.now();
    onStage("lighting", 0);
    const look = await renderer.loadLook(tuningUrl); // ADR-900: tuningUrl + its JSON fetch started during painted
    onStage("lighting", 0.5); // ADR-694: honest midpoint — look/shaders compiled, light table still loading
    const lights = new LightTable(); lights.load(await tuningFetch);
    if (look.warnings.length) console.info("render tuning:", look.warnings);
    renderer.camera.zoom = DESKTOP_ZOOM; // main.ts attachZoom then sizes it per viewport (ADR-100)
    phase("lighting", t0);
    onStage("ready", 0);
    const view = new IsoView(renderer, registry, ov, lights); view.lightIndex = lightIndex; view.base = base; view.warmupResult = warmupResult ?? undefined; view.bootPhases = phases; view.paintedAtlasBytes = paintedAtlasBytes; view.registryNote = registryNote;
    // ADR-555: the boot manifest excluded the wear shards — the view owns the lazy load from here.
    view.deferredWearShards = bootWearShards; view.wearIO = wearIO; view.wearArtPackBase = packBase; view.wearDisabled = noCosmetics;
    // ADR-843: keep speculative menu prefetching paused once the renderer has booted — resuming
    // warmAssetCache(warmUrls) on a cold cache floods first-session mobile gameplay with fetch + arrayBuffer + Cache.put storms.
    scheduleDeferredIcons();
    return view;
  }

  private ghost: BuildGhost | undefined;
  /** Build-placement ghost from the client's buildMode.preview (call every frame; undefined removes it). Free-rotation
   *  pieces (rotSteps 16) are shown at the nearest quarter turn, triangles (12) on their exact art row (pieceArtRow); Tri/Free
   *  pieces pivot at the exact snapped x/y; variant goes by name (defs variantNames). */
  private lastTiles: TileMap | undefined;
  /** ADR-433: deck tiles (foundation / floor / roof) placed in the net world, rebuilt every render frame
   *  from the GPiece pass below — the inside signal for boundary-piece grounding. Reused, never reallocated. */
  private deckKeys = new Set<number>();
  /** ADR-650: light-travel tile index (fed per frame in the piece pass below); create() swaps in the instance the renderers were built with. */
  lightIndex: LightPassageIndex = new LightPassageIndex();
  /** ADR-196: world z the ghost is drawn at (terrain-lifted), for the snap overlay. */
  ghostZ: number | undefined;
  private presentedPivot: { x: number; y: number; z: number } | undefined;
  rotationPivot(): { x: number; y: number; z: number } | undefined { return this.presentedPivot; }
  private ladderSections = new Map<Entity, Entity[]>();
  /** ADR-299: tiles where someone is InShaft, so the hatch lid uses Art's open state. */
  private openHatchTiles = new Set<number>(); // ADR-911: numeric tile keys, no per-frame string allocs
  /** ADR-299: pit-floor landing companion for each shaft hatch (net entity -> view entity). */
  private hatchBottoms = new Map<Entity, Entity>();
  syncGhost(p: import("@engine/gameplay").BuildPreview | undefined, net: World): void {
    if (!p && !this.ghost) return;
    this.ghost ??= new BuildGhost(this.view, VPiece as never, this.registry);
    if (!p) { if (this.ghost.entity !== null) this.pieceScales.delete(this.ghost.entity); this.ghost.sync(null); this.ghostZ = undefined; return; }
    const names = gameplayDefs(net).pieces.get(p.piece)?.variantNames ?? [];
    const def = gameplayDefs(net).pieces.get(p.piece);
    // ADR-142: lifted onto the terrain step like the placed piece (view mirror `ground`); at z=0 it sank under raised ground
    // ADR-412: boundary-anchored pieces (walls, corners) ground on the lowest touching tile, not the neighbour — a wall
    // ghost previewed against raised ground must sit on the structure's own tile, like the placed piece.
    // ADR-433: pass the deck set (previous frame's render; syncGhost runs before render in main.ts, so a deck
    // placed this frame reaches the ghost next frame — one frame of the old min grounding, invisible in practice;
    // the first frame has an empty set and also falls back to min). A wall ghost previewed against a dropped
    // outside neighbour now sits on its inside tile, like the placed piece, so the preview shows no gap either.
    const baseZ = pieceBoundaryGroundZ(this.lastTiles, p.x, p.y, p.z, gameplayDefs(net).building.levelHeight, this.deckKeys);
    // Overlay uses the drawn world z (story restored); the ghost entity keeps the stripped base so sprites.ts
    // `floorToTerrainZ(level, Transform.z)` does not double the story again.
    this.ghostZ = floorToTerrainZ(p.level, baseZ);
    // ADR-268: the visible hologram is the exact snapped request that Build confirms.
    // Easing between cells showed a different location from the authoritative preview.
    const gx = p.x, gy = p.y;
    const si = def?.roof && this.registry.spriteForPiece(this.pk(p.pieceKey) ?? p.pieceKey) === undefined ? this.roofStandIn(def.key, quarterTurn(p.rot, p.rotSteps), p.tier ?? 0) : undefined; // ADR-400
    if (si) this.ghost.sync({ pieceKey: si.pieceKey, x: gx, y: gy, rot: si.row, valid: p.valid }, { z: baseZ, level: p.level, rotFlags: pieceRotFlags(def), variant: si.variant });
    else this.ghost.sync({ pieceKey: this.pk(p.pieceKey) ?? p.pieceKey, x: gx, y: gy, rot: p.rot, valid: p.valid }, { z: baseZ, level: p.level, tier: p.tier, rotSteps: p.rotSteps, rotFlags: pieceRotFlags(def), ...(names[p.variant] ? { variant: names[p.variant]! } : { variant: p.variant }) });
    this.previewRoof(p, def, net);
    { const ge = this.ghost.entity, sc = this.pieceArtScale(p.pieceKey); if (ge !== null) { if (sc !== 1) this.pieceScales.set(ge, sc); else this.pieceScales.delete(ge); } } // ADR-227
  }
  /** ADR-400: see rfxStandIn (roof-tiler.ts). */
  private roofStandIn(key: string, rot: number, tier: number): ReturnType<typeof rfxStandIn> {
    return rfxStandIn(key, rot, tier, (k) => { const id = this.sid(k); return id === undefined ? undefined : this.registry.sprite(id).building?.piece; });
  }
  /** ADR-397: the placement preview runs the same continuous-roof selection, with the ghost tile as a member (memoised per level version). */
  private previewRoof(p: import("@engine/gameplay").BuildPreview, def: ReturnType<ReturnType<typeof gameplayDefs>["pieces"]["get"]>, net: World): void {
    if (!def?.roof) { this.roofPreview = undefined; return; }
    const x = Math.floor(p.x), y = Math.floor(p.y), rot = quarterTurn(p.rot, p.rotSteps); const tier = p.tier ?? 0;
    const sig = `${def.key},${x},${y},${p.level},${rot},${tier},${this.roofs.version.get(p.level) ?? 0}`;
    if (this.roofPreview?.sig === sig) return;
    const wm = roofWallMaterial(net, x, y, p.level - 1);
    const r = this.roofs.preview({ x, y, key: def.key, rot, tier, ...(wm !== undefined ? { wallMaterial: wm } : {}) }, p.level);
    this.roofPreview = { sig, fx: r?.fx };
  }
  /** A ladder covers the whole terrain face with native-size painted sections, never a stretched sprite. */
  private syncTerrainLadders(net: World, tiles: TileMap | undefined): void {
    const v = this.view, active = new Set<Entity>();
    for (const e of net.query([GPiece, Transform])) {
      const bp = net.get(e, GPiece)!; if (!gameplayDefs(net).pieces.get(bp.type)?.features.terrainLadder) continue;
      const base = this.map.get(e); if (base === undefined || !v.has(base, VPiece)) continue;
      active.add(e); const t = net.get(e, Transform)!;
      const { low, high } = ladderFaceHeights(tiles, t.x, t.y, bp.rot);
      const count = Math.max(1, Math.min(77, high - low));
      let sections = this.ladderSections.get(e); if (!sections) this.ladderSections.set(e, (sections = []));
      while (sections.length > count - 1) v.destroy(sections.pop()!);
      while (sections.length < count - 1) { const part = v.create(); v.add(part, Transform).add(part, PrevTransform).add(part, VPiece); sections.push(part); }
      for (let n = 0; n < count; n++) {
        const part = n === 0 ? base : sections[n - 1]!;
        const tf = { x: t.x, y: t.y, z: low + n, facing: t.facing };
        v.set(part, Transform, tf); v.set(part, PrevTransform, tf);
        if (n > 0) v.set(part, VPiece, v.get(base, VPiece)!);
      }
    }
    for (const [e, parts] of this.ladderSections) if (!active.has(e)) { for (const part of parts) v.destroy(part); this.ladderSections.delete(e); }
  }

  /** ADR-299: draw Art's shaft_hatch_bottom at the live hole floor under each placed hatch. */
  private syncHatchBottoms(net: World, tiles: TileMap | undefined): void {
    const v = this.view, active = new Set<Entity>();
    let defs: ReturnType<typeof gameplayDefs> | undefined;
    try { defs = gameplayDefs(net); } catch { defs = undefined; }
    if (!defs) {
      for (const [, part] of this.hatchBottoms) v.destroy(part);
      this.hatchBottoms.clear();
      return;
    }
    for (const e of net.query([GPiece, Transform])) {
      const bp = net.get(e, GPiece)!; if (!defs.pieces.get(bp.type)?.features.shaftHatch) continue;
      const base = this.map.get(e); if (base === undefined || !v.has(base, VPiece)) continue;
      const tierKey = bp.tier ? `shaft_hatch_bottom@tier${bp.tier}` : "shaft_hatch_bottom";
      const visualId = this.registry.spriteForPiece(this.pk(tierKey) ?? tierKey)
        ?? this.registry.spriteForPiece(this.pk("shaft_hatch_bottom") ?? "shaft_hatch_bottom");
      if (!visualId) continue;
      active.add(e);
      let part = this.hatchBottoms.get(e);
      if (!part) { part = v.create(); v.add(part, Transform).add(part, PrevTransform).add(part, VPiece); this.hatchBottoms.set(e, part); }
      const t = net.get(e, Transform)!;
      const z = groundZ(tiles, t.x, t.y, t.z);
      const tf = { x: t.x, y: t.y, z, facing: t.facing };
      v.set(part, Transform, tf); v.set(part, PrevTransform, tf);
      const src = v.get(base, VPiece)!;
      v.set(part, VPiece, { visualId, variant: src.variant, tint: src.tint, damageStage: src.damageStage, rotation: src.rotation, level: 0, layer: 0, ghost: 0 });
      const idx = this.pieceTintIdx.get(base);
      if (idx) this.setPieceTint(part, visualId, idx);
    }
    for (const [e, part] of this.hatchBottoms) if (!active.has(e)) { v.destroy(part); this.hatchBottoms.delete(e); }
  }

  resize(w: number, h: number, dpr: number): void {
    const safe = new URLSearchParams(location.search).get("safe") === "1" || this.renderer.capabilities.safe || this.renderer.capabilities.lowEnd;
    try { this.renderer.resize(w, h, safe ? 1 : dpr); } catch (e) { showRenderError("Resize failed", `${e instanceof Error ? e.message : String(e)}\n${glInfo(this.renderer.gl)}`); }
  }

  private sid(key: string | undefined): number | undefined { return key ? this.registry.ids.sprites.tryId(key) : undefined; }
  /** ADR-110: sprite with data-driven fallback (sprite_fallbacks.json); real art wins whenever the pack has the key. */
  private rsCache = new Map<string, (ResolvedSprite & { id: number }) | null>();
  private rs(key: string | undefined): (ResolvedSprite & { id: number }) | undefined {
    if (!key) return undefined; let r = this.rsCache.get(key);
    if (r === undefined) { const x = resolveSprite(key, (k) => this.sid(k) !== undefined); r = x ? { ...x, id: this.sid(x.key)! } : null; this.rsCache.set(key, r); }
    return r ?? undefined;
  }

  /** ADR-112: build-piece art fallback (sprite_fallbacks.json `to` chain over piece keys the pack has). */
  private pkCache = new Map<string, string>(); private pkScaleCache = new Map<string, number>();
  /** ADR-227: the fallback chain's `scale` for a build-piece key (campfire -> bonfire art at 0.55); 1 when the pack has the key. */
  pieceArtScale(key: string | undefined): number {
    if (!key) return 1; let r = this.pkScaleCache.get(key);
    if (r === undefined) { r = resolveSprite(key, (k) => this.registry.spriteForPiece(k) !== undefined)?.scale ?? 1; this.pkScaleCache.set(key, r); }
    return r;
  }
  /** ADR-227: per view piece entity draw scale (fallback `scale`), read by both renderers; absent = 1. */
  private pieceScales = new Map<number, number>();
  private pk(key: string | undefined): string | undefined {
    if (!key) return key; let r = this.pkCache.get(key);
    if (r === undefined) { r = resolveSprite(key, (k) => this.registry.spriteForPiece(k) !== undefined)?.key ?? key; this.pkCache.set(key, r); }
    return r;
  }
  /**
   * ADR-735: fold this frame's view-world sprite/transform changes into the spatial index.
   * Removals first (destroyed entities appear in removed() for every component they had),
   * then position inserts for anything whose Transform or Sprite changed — insert() is
   * idempotent and cheap when the entity stayed in its cell. clearChanges() is safe here:
   * this is the only consumer of the view world's change bits / removal lists.
   */
  private syncSpatialIndex(): void {
    if (!this.spatialOn) return;
    const v = this.view, idx = this.spatialIndex;
    const sp = v.store(Sprite), tf = v.store(Transform);
    for (const e of v.removed(Sprite)) idx.remove(e);
    for (const e of v.removed(Transform)) idx.remove(e);
    for (const i of tf.changedIndices()) {
      if (!sp.has(i)) continue;
      const s = tf.slot(i); idx.insert(tf.dense[s]!, tf.data.x[s]!, tf.data.y[s]!);
    }
    for (const i of sp.changedIndices()) {
      if (!tf.has(i)) continue;
      const s = tf.slot(i); idx.insert(tf.dense[s]!, tf.data.x[s]!, tf.data.y[s]!);
    }
    v.clearChanges();
  }

  /** Mirror `net` into the view World and draw. */
  /** `dayFrac`: the shared smoothed day clock (day-clock.ts, server-tick driven); falls back to net's tick-derived time. */
  render(net: World, tiles: TileMap | undefined, player: Entity | undefined, alpha: number, dayFrac?: number): void {
    const drawT0 = drawMark(); // ADR-907: sync segment (no clock read without diag)
    let syT = drawT0; let syCreated = 0, syDestroyed = 0, syXf = 0, sySkip = 0, syAnim = 0, syPieceN = 0; // ADR-911/914: sync interior + burst/mirror counts
    this.raidN = 0; // ADR-914: pooled raid pieces refilled this frame
    const v = this.view, r = this.renderer;
    r.tilemap = tiles;
    v.tick = net.tick;
    const td = v.env(TimeOfDay), nt = net.env(TimeOfDay); td.dayLengthTicks = nt.dayLengthTicks || 72000; // fallback = 3600 s day @ 20 Hz (ADR-106)
    // ADR-115: never re-derive time from the view's own tick (that desynced peers); draw the shared server-tick clock.
    const frac = this.ov.hours !== undefined ? this.ov.hours / 24 : dayFrac;
    td.epochTick = frac !== undefined ? Math.round(v.tick - frac * td.dayLengthTicks) : nt.epochTick;
    { const len = td.dayLengthTicks, days = dayFrac !== undefined ? dayCount() : (net.tick - nt.epochTick) / len; setSeasonState(v, viewSeason(net, days, this.ov.season, this.ov.sday));
      // ADR-283: lighting reads the seasonal sun fraction (sunrise 0.25 / sunset 0.75); the wall clock stays on the HUD.
      setDayFraction(v, frac !== undefined ? sunFraction(net, frac, days, this.ov.season) : undefined); }
    const w = v.env(Weather), nw = net.env(Weather) as unknown as Record<string, number>;
    for (const k of Object.keys(w)) (w as unknown as Record<string, number>)[k] = nw[k] ?? 0;
    if (this.ov.weather !== undefined) { w.kind = this.ov.weather; w.intensity = this.ov.intensity ?? 1; }

    let defs: ReturnType<typeof gameplayDefs> | undefined; try { defs = gameplayDefs(net); } catch { defs = undefined; }
    const seen = this.seen; seen.clear(); this.swimN = 0;
    // the sim moves on the z=0 plane; lift entities onto the terrain step they stand on (tile height = world z)
    this.lastTiles = tiles; resetGroundCache(); this.deckKeys.clear(); const ground = (x: number, y: number, z: number): number => groundZ(tiles, x, y, z);
    const lhv = (defs as unknown as { building?: { levelHeight?: number } } | undefined)?.building?.levelHeight ?? 3;
    // ADR-162: a piece raised above its level floor (decor on a table) keeps that lift over terrain steps
    const groundPiece = (x: number, y: number, z: number): number => pieceGroundZ(tiles, x, y, z, lhv);
    // ADR-412: build pieces ground on the lowest tile touching a boundary anchor (walls, corners); walkers keep pieceGroundZ.
    // ADR-433: the boundary lift takes the deck set, so a wall with a deck above it grounds on its inside tile and its
    // top meets the roof — the Canvas2D fallback reads the same lifted Transform.z (canvas2d.ts gatherPieces), so
    // this one lift covers WebGL2, Canvas2D/Xbox and the ghost; no second, Canvas2D-only fix exists.
    const groundBoundaryPiece = (x: number, y: number, z: number): number => pieceBoundaryGroundZ(tiles, x, y, z, lhv, this.deckKeys);
    const hatchTiles = new Set<number>(); // ADR-911
    this.lightIndex.begin(); // ADR-650: the light-travel index rebuilds with this same pass
    if (defs && net.isRegistered(GPiece)) {
      for (const pe of net.query([GPiece, Transform])) {
        const pd = defs.pieces.get(net.getField(pe, GPiece, "type")!);
        // ADR-433: deck tiles for boundary grounding, from the same pass that already iterates every piece
        // (no extra query, one numeric Set.add per deck piece). The set is rebuilt every frame, so shovel
        // edits and demolitions are picked up immediately — the grounding is derived, never persisted.
        const pt = net.get(pe, Transform)!;
        const dk = deckKeyFor(pd?.family, pt.x, pt.y, pt.z, lhv);
        if (dk !== undefined) this.deckKeys.add(dk);
        // ADR-650: feed the light index (door state from the piece's Door attachment,
        // replicated like the door art reads it; shaft-hatch state from the open-hatch tiles)
        if (pd && isLightRelevant(pd)) {
          let doorOpen: boolean | undefined, hatchOpen: boolean | undefined;
          if (pd.door) { const att = resolveAttachment(net, pe, AttachKind.Door); doorOpen = att !== undefined ? (net.getField(att, DoorState, "open") ?? 0) !== 0 : false; }
          if (pd.features.shaftHatch) hatchOpen = this.openHatchTiles.has(lightTileKey(Math.floor(pt.x), Math.floor(pt.y), 0));
          this.lightIndex.addPiece(pd, pt.x, pt.y, pt.z, net.getField(pe, GPiece, "rot") ?? 0, lhv, doorOpen, hatchOpen);
        }
        if (!pd?.features.shaftHatch) continue;
        hatchTiles.add(lightTileKey(Math.floor(pt.x), Math.floor(pt.y), 0));
      }
    }
    this.lightIndex.end();
    this.openHatchTiles.clear();
    if (net.isRegistered(InShaft)) {
      for (const te of net.query([InShaft, Transform])) {
        if (!net.getField(te, InShaft, "down")) continue;
        const tt = net.get(te, Transform)!;
        const k = lightTileKey(Math.floor(tt.x), Math.floor(tt.y), 0);
        if (hatchTiles.has(k)) this.openHatchTiles.add(k);
      }
    }
    const rimPiece = (x: number, y: number, z: number): number => {
      const off = z - Math.round(z / lhv) * lhv;
      return off > 1e-3 ? shaftRimGroundZ(tiles, x, y, z - off) + off : shaftRimGroundZ(tiles, x, y, z);
    };
    let dressed: Set<Entity> | undefined;
    if (lowendDress && this.appearanceEnabled && net.isRegistered(Appearance)) { // nearest N to the camera keep their layers
      const cx = this.renderer.camera.x, cy = this.renderer.camera.y;
      const d = [...net.query([Appearance, Transform])].map((e) => { const t = net.get(e, Transform)!; return { e, d: (t.x - cx) ** 2 + (t.y - cy) ** 2 }; });
      dressed = new Set(d.sort((a, b) => a.d - b.d).slice(0, DRESSED_LOWEND).map((x) => x.e));
    }
    this.carriedNet.clear(); if (net.isRegistered(Stance)) for (const p of net.query([Stance])) { const id = net.getField(p, Stance, "carriedNetId"); const b = id ? netIdEntity(net, id) : undefined; if (b !== undefined) this.carriedNet.add(b); }
    // ADR-834: hoist all hot ComponentStores once per render frame and iterate Transform densely
    // (eliminates ~30,000+ per-frame world.has/get/getField lookups, ~1,600 performance.now() calls
    // in syncHitReact, and ~3,000 redundant groundZ/tile lookups for stationary world props).
    const netTf = net.store(Transform); const netPrev = net.store(PrevTransform);
    const netTfX = netTf.data.x, netTfY = netTf.data.y, netTfZ = netTf.data.z, netTfF = netTf.data.facing;
    const netPrevX = netPrev.data.x, netPrevY = netPrev.data.y, netPrevZ = netPrev.data.z, netPrevF = netPrev.data.facing;
    const netPiece = net.isRegistered(GPiece) ? net.store(GPiece) : undefined;
    const netAnim = net.isRegistered(GAnim) ? net.store(GAnim) : undefined;
    const netRes = net.isRegistered(ResourceNode) ? net.store(ResourceNode) : undefined;
    const netHit = net.isRegistered(HitReact) ? net.store(HitReact) : undefined;
    const netLoot = net.isRegistered(LootBag) ? net.store(LootBag) : undefined;
    const netRegrow = net.isRegistered(NodeRegrow) ? net.store(NodeRegrow) : undefined;
    const netApp = this.appearanceEnabled && net.isRegistered(Appearance) ? net.store(Appearance) : undefined;
    const netEquip = net.isRegistered(Equipment) ? net.store(Equipment) : undefined;
    const netWorn = net.isRegistered(Worn) ? net.store(Worn) : undefined;
    const netSlotDye = net.isRegistered(SlotDye) ? net.store(SlotDye) : undefined;
    const netCrop = net.isRegistered(Crop) ? net.store(Crop) : undefined;
    const netRoad = net.isRegistered(Road) ? net.store(Road) : undefined;
    const netSign = net.isRegistered(Sign) ? net.store(Sign) : undefined;
    const netInShaft = net.isRegistered(InShaft) ? net.store(InShaft) : undefined;
    // ADR-914: hoisted animated-branch stores (was ~8 net.has/getField per animated entity per frame).
    const netDead = net.isRegistered(Dead) ? net.store(Dead) : undefined;
    const netZombie = net.isRegistered(Zombie) ? net.store(Zombie) : undefined;
    const netAnimal = net.isRegistered(Animal) ? net.store(Animal) : undefined;
    const netDriver = net.isRegistered(Driver) ? net.store(Driver) : undefined;
    const netWet = net.isRegistered(Wetness) ? net.store(Wetness) : undefined;
    const netBurning = net.isRegistered(Burning) ? net.store(Burning) : undefined;
    const vTf = v.store(Transform); const vPrev = v.store(PrevTransform);
    const vAnim = v.store(VAnim); const vSprite = v.store(Sprite); const vPiece = v.store(VPiece); const vFuel = v.store(VFuel);
    const vApp = v.isRegistered(Appearance) ? v.store(Appearance) : undefined;
    const vOffHand = v.isRegistered(VOffHand) ? v.store(VOffHand) : undefined;
    const vSlotDye = v.isRegistered(VSlotDye) ? v.store(VSlotDye) : undefined;
    // ADR-912: hoisted classify-probe stores for the no-visual signature (registered ones only).
    const probeStores = [GVehicle, Animal, Mount, Survival, Zombie, PlayerId, Appearance, Health, GAnim, LootBag, LiveExplosive, NodeRegrow, ResourceNode, Road, Sign, Crop, PieceLink, Emitter, Fuel, CraftingStation, GPiece]
      .map((d) => net.isRegistered(d) ? net.store(d) : undefined);
    this.noVisual.beginFrame();
    const tileGen = tiles ? tiles.structureGen : -1;
    const tilesStable = tiles !== undefined && tileGen === this.lastTileGen && !tiles.hasPendingEdits && hatchTiles.size === 0;
    const hasLightOf = this.lightOf.size > 0;
    const hasHitSeen = this.hitSeen.size > 0;
    const hasNodeHit = this.nodeHit.size > 0;
    // ADR-919: hoist non-empty store flags outside the 3,300+ entity loop so empty/rare stores cost 1 boolean test.
    const hasNetRes = netRes !== undefined && netRes.size > 0;
    const hasNetHit = netHit !== undefined && netHit.size > 0;
    const hasNetLoot = netLoot !== undefined && netLoot.size > 0;
    const hasNetRegrow = netRegrow !== undefined && netRegrow.size > 0;
    const hasNetApp = (netApp !== undefined && netApp.size > 0) || (vApp !== undefined && vApp.size > 0);
    const hasNetEquip = netEquip !== undefined && netEquip.size > 0;
    const hasNetWorn = (netWorn !== undefined && netWorn.size > 0) || (vOffHand !== undefined && vOffHand.size > 0);
    const hasNetCrop = netCrop !== undefined && netCrop.size > 0;
    const hasNetRoad = netRoad !== undefined && netRoad.size > 0;
    const hasNetSign = netSign !== undefined && netSign.size > 0;
    const hasVPiece = vPiece.size > 0;
    const hasVFuel = vFuel.size > 0;
    const netPower = net.isRegistered(GPower) ? net.store(GPower) : undefined;
    const netWorking = net.isRegistered(GWorking) ? net.store(GWorking) : undefined;
    const hasNetPower = netPower !== undefined && netPower.size > 0;
    const hasNetWorking = netWorking !== undefined && netWorking.size > 0;
    if (defs !== this.dynamicPieceDefs) { this.dynamicPieceDefs = defs; this.dynamicPieceTypes.clear(); }
    const sCur = this.sCur, sPrev = this.sPrev;
    syT = drawPhase("syPiece", syT); // ADR-911: env + piece/light pass + store hoist ends
    for (let ts = netTf.size - 1; ts >= 0; ts--) {
      const e = netTf.dense[ts]!;
      if (e === net.environment) continue;
      const ei = entityIndex(e);
      sCur.x = netTfX[ts]!; sCur.y = netTfY[ts]!; sCur.z = netTfZ[ts]!; sCur.facing = netTfF[ts]!;
      const cur = sCur;
      let prev: { x: number; y: number; z: number; facing: number };
      const pSlot = netPrev.slot(ei);
      if (pSlot >= 0) { sPrev.x = netPrevX[pSlot]!; sPrev.y = netPrevY[pSlot]!; sPrev.z = netPrevZ[pSlot]!; sPrev.facing = netPrevF[pSlot]!; prev = sPrev; }
      else prev = cur;
      const isPiece = netPiece !== undefined && netPiece.has(ei), isAnim = !isPiece && netAnim !== undefined && netAnim.has(ei);
      const grBase = isPiece ? groundBoundaryPiece : isAnim ? groundPiece : ground; // ADR-212: walkers on a deck keep their stand height over terrain steps
      const pinToRim = hatchTiles.size > 0 && hatchTiles.has(lightTileKey(Math.floor(cur.x), Math.floor(cur.y), 0)) && (isPiece || !(netInShaft !== undefined && netInShaft.has(ei) && netInShaft.data.down[netInShaft.slot(ei)]));
      const gr = pinToRim ? (isPiece || (netAnim !== undefined && netAnim.has(ei)) ? rimPiece : shaftRimGroundZ.bind(null, tiles)) : grBase;
      if (this.corrections && net.predicted.has(e)) prev = this.corrSampler.apply(this.corrections, e, net.tick, cur, prev, sPrev);
      let ve = this.map.get(e);
      const created = ve === undefined;
      if (ve === undefined) {
        // ADR-912: cached negative (signature unchanged, not its recheck frame) skips classify;
        // syCreated counts only real creates (ADR-911 counted every map miss, incl. the 304
        // permanently-unclassifiable entities re-probed each frame).
        const sig = noVisualSig(probeStores, ei, (defs ? 2 : 0) | (e === player ? 1 : 0));
        if (this.noVisual.skip(e, sig)) continue;
        const spec = this.classify(net, e, defs, e === player);
        if (!spec) { this.noVisual.note(e, sig); continue; }
        this.noVisual.forget(e); syCreated++;
        ve = v.create(); this.map.set(e, ve);
        v.add(ve, Transform, { x: cur.x, y: cur.y, z: gr(cur.x, cur.y, cur.z), facing: cur.facing }).add(ve, PrevTransform, { x: prev.x, y: prev.y, z: gr(prev.x, prev.y, prev.z), facing: prev.facing });
        if (spec.pieceVisual !== undefined && spec.roofRot !== undefined && spec.pieceKey) { const wm = roofWallMaterial(net, Math.floor(cur.x), Math.floor(cur.y), (spec.level ?? 0) - 1); this.roofs.add({ ve, x: Math.floor(cur.x), y: Math.floor(cur.y), level: spec.level ?? 0, key: spec.pieceKey, rot: spec.roofRot, tier: spec.roofTier ?? 0, ...(wm !== undefined ? { wallMaterial: wm } : {}) }); }
        if (spec.pieceVisual !== undefined) { v.add(ve, VPiece, { visualId: spec.pieceVisual, variant: spec.variant ?? 0, tint: spec.tint ?? 0, damageStage: spec.damage ?? 0, rotation: spec.rot ?? 0, level: spec.level ?? 0, layer: spec.layer ?? 1, ghost: 0 }); const sc = this.pieceArtScale(spec.pieceKey); if (sc !== 1) this.pieceScales.set(ve, sc); if (spec.tintIndex) this.setPieceTint(ve, spec.pieceVisual, spec.tintIndex); }
        else if (spec.sprite !== undefined) v.add(ve, Sprite, { spriteId: spec.sprite!, frameId: spec.frame ?? 0, flags: spec.flags ?? 0, scale: spec.scale ?? 1, tint: spec.tint ?? 0 });
        if (spec.shadow) v.add(ve, Shadow, { alpha: spec.shadow, length: 1 });
        if (spec.occluder) v.add(ve, Occluder, { fade: 0.35 });
        else if (spec.noOcclude) v.add(ve, Occluder, { fade: 1 }); // ADR-152: low prop whose frame anchor is tall but art is short -> never fade
        if (spec.light) { v.add(ve, LightSource, { ...spec.light, intensity: 0 }); this.lightOf.set(e, { spec: spec.light, ...(spec.fuelOf !== undefined ? { fuel: spec.fuelOf } : {}) }); }
        if (spec.character) { this.characters.add(ve); if (defs) this.walkRate = walkAnimRate(net); }
        if (spec.animated) { v.add(ve, VAnim, { state: 0, startTick: 0 }); v.add(ve, VWet, { level: 0 }); v.add(ve, VTemp, { cold: 0, heat: 0, shivering: 0 }); }
        if (spec.fuel) v.add(ve, VFuel, { burnUntilTick: 0, lit: 1 });
        if (spec.onCreate) this.scales.set(ve, spec.onCreate);
        if (e === player) { r.setFocusEntity(ve); this.focusVe = ve; }
        if (CAM_ANIMAL && net.has(e, Animal) && (this.camAnimal === undefined || !this.map.has(this.camAnimal))) this.camAnimal = e;
      }
      seen.add(e);
      const vei = entityIndex(ve);
      const hasVAnim = vAnim.has(vei);
      const hasVSprite = vSprite.has(vei);
      // ADR-293: zero is a valid world heading, not an unset facing.
      // ADR-305: when they stop, keep the last travel heading so a southbound walk does not snap to north.
      const dx = cur.x - prev.x, dy = cur.y - prev.y, moving = dx * dx + dy * dy > 1e-6;
      // ADR-919: inline facingAfterTravel without allocating 3,300+ { facing, last } objects per frame.
      let facing: number;
      if (moving) {
        this.lastFace.set(e, Math.atan2(dy, dx));
        facing = cur.facing;
      } else {
        const lf = this.lastFace.size > 0 ? this.lastFace.get(e) : undefined;
        facing = lf !== undefined ? lf : cur.facing;
      }
      // ADR-834: stationary non-animated entities (trees, rocks, buildings, props) skip redundant groundZ + writeXform when tiles & coords haven't changed.
      const vtfSlot = vTf.slot(vei), vpSlot = vPrev.slot(vei);
      // ADR-914: a chunk insert/delete bumps structureGen, so tilesStable went false and EVERY
      // stationary entity paid gr() twice + two writeXform checks that frame (the 85-112 ms
      // syMirror spikes while moving, new 0/0). Stationary prev==cur, so one gr() settles it:
      // if the view already holds that exact x/y/z/facing in both transforms, skip — identical
      // output, no dependence on the global gen. tilesStable keeps the zero-gr fast path.
      const stationary = !created && !moving && !hasVAnim && cur.x === prev.x && cur.y === prev.y && cur.z === prev.z
        && (!hasNodeHit || !this.nodeHit.has(e)) && (!hasHitSeen || !this.hitSeen.has(e))
        && vtfSlot >= 0 && vpSlot >= 0
        && vTf.data.x[vtfSlot] === cur.x && vTf.data.y[vtfSlot] === cur.y && vTf.data.facing[vtfSlot] === facing
        && vPrev.data.x[vpSlot] === cur.x && vPrev.data.y[vpSlot] === cur.y && vPrev.data.facing[vpSlot] === facing;
      if (stationary && tilesStable) sySkip++;
      else if (stationary && vTf.data.z[vtfSlot] === Math.fround(gr(cur.x, cur.y, cur.z)) && vPrev.data.z[vpSlot] === vTf.data.z[vtfSlot]) sySkip++;
      else {
        syXf++;
        const curFacing = vtfSlot >= 0 ? vTf.data.facing[vtfSlot]! : facing;
        if (!moving && cur.x === prev.x && cur.y === prev.y && cur.z === prev.z) { const gz2 = gr(cur.x, cur.y, cur.z); writeXform(v, ve, PrevTransform, prev.x, prev.y, gz2, curFacing); writeXform(v, ve, Transform, cur.x, cur.y, gz2, facing); }
        else { writeXform(v, ve, PrevTransform, prev.x, prev.y, gr(prev.x, prev.y, prev.z), curFacing); writeXform(v, ve, Transform, cur.x, cur.y, gr(cur.x, cur.y, cur.z), facing); }
      }
      if (hasVAnim) {
        syAnim++;
        const ga = net.getInto(e, GAnim, this.sAnim); const dead = netDead !== undefined && netDead.has(ei);
        let state = dead ? 5 : ga && ga.anim > 1 ? animMap(ga.anim) : moving ? (netZombie !== undefined && netZombie.has(ei) ? 6 : 1) : 0;
        const an = netAnimal !== undefined && netAnimal.has(ei) ? net.get(e, Animal) : undefined;
        if (an) state = this.animalAnim(net, e, an, moving, dead, player);
        // ADR-107: anything on a swim tile at ground level swims (players have no replicated AnimState; locomotion only)
        // ADR-181: only DEEP water swims; shallow water wades (walk anim, body sunk to the shins, splashy wet particles)
        const depth = cur.z < 0.5 && defs && tiles ? waterDepthAt((x, y) => tiles.getTile(x, y), Math.floor(cur.x), Math.floor(cur.y), defs.movement.shallowRadius) : WaterDepth.None;
        if (!dead && (state <= 2 || state === 6 || state === 14) && depth === WaterDepth.Deep) state = 14;
        else if (state === 14 && depth !== WaterDepth.Deep) state = moving ? 1 : 0;
        if (depth === WaterDepth.Shallow) { v.setField(ve, Transform, "z", gr(cur.x, cur.y, cur.z) - WADE_SINK); if (moving && (v.getField(ve, VWet, "level") ?? 0) < WADE_WET) v.has(ve, VWet) ? v.set(ve, VWet, { level: WADE_WET }) : v.add(ve, VWet, { level: WADE_WET }); }
        if (v.getField(ve, VAnim, "state") !== state) v.set(ve, VAnim, { state, startTick: v.tick });
        if (state === 14 && !dead) this.noteSwimmer(e as number, prev.x, prev.y, cur.x, cur.y, gr(cur.x, cur.y, cur.z), facing, alpha); // Pack 1A swim VFX
        if (moving) this.movingVe.add(ve); else this.movingVe.delete(ve); // ADR-241 crouch/carry walk
        if (netDriver !== undefined && netDriver.has(ei)) this.driverVe.add(ve); else this.driverVe.delete(ve);
        this.syncStance(net, e, ve); // ADR-244
        const wet = netWet !== undefined && netWet.has(ei) ? netWet.data.level[netWet.slot(ei)] : undefined; if (wet !== undefined && v.getField(ve, VWet, "level") !== wet && !(depth === WaterDepth.Shallow && moving && wet < WADE_WET)) v.set(ve, VWet, { level: wet });
        const bt = net.getInto(e, BodyTemp, this.sTemp); if (bt && (v.getField(ve, VTemp, "cold") !== bt.cold || v.getField(ve, VTemp, "heat") !== bt.heat || v.getField(ve, VTemp, "shivering") !== bt.shivering)) v.set(ve, VTemp, { cold: bt.cold, heat: bt.heat, shivering: bt.shivering });
      }
      if (hasVSprite && hasNetRes && netRes!.has(ei)) { // depleted nodes fade out
        const amt = netRes!.data.amount[netRes!.slot(ei)]!;
        // ADR-128 / ADR-919: skip Map write, nodeHit lookup and Sprite.scale check when a resource node's amount is unchanged.
        const was = this.nodeAmt.get(e);
        if (was !== amt) {
          this.nodeAmt.set(e, amt);
          if (was !== undefined && amt < was) { const pt = player !== undefined ? net.get(player, Transform) : undefined; const ang = pt ? Math.atan2(cur.y - pt.y, cur.x - pt.x) : 0; this.nodeHit.set(e, { at: performance.now(), dx: Math.cos(ang), dy: Math.sin(ang) }); }
          const want = amt === 0 ? 0.0001 : this.baseScale(ve); if (vSprite.data.scale[vSprite.slot(vei)] !== want) v.set(ve, Sprite, { scale: want });
        }
        if (hasNodeHit) {
          const hit = this.nodeHit.get(e);
          if (hit) { const o = nodeWiggle(performance.now() - hit.at); if (o === undefined) this.nodeHit.delete(e); else v.set(ve, Transform, { x: cur.x + hit.dx * o, y: cur.y + hit.dy * o }); }
        }
      }
      if ((hasNetHit && netHit!.has(ei)) || (hasHitSeen && this.hitSeen.has(e))) this.syncHitReact(net, e, ve, cur);
      if (hasVSprite && hasNetLoot && netLoot && netLoot.has(ei)) this.syncLootFade(net, e, ve, alpha); // ADR-238: gentle fade of the bag itself before it despawns
      if (hasVSprite && hasNetRegrow && netRegrow!.has(ei)) { // ADR-799: the marker's stage follows its timestamps — stump, then the growing young tree, then gone (the Crop stage-sync pattern)
        const vis = this.regrowVisual(net, e, defs, 0); const spCur = v.get(ve, Sprite)!;
        if (!vis) { if (spCur.scale !== 0.0001) v.set(ve, Sprite, { scale: 0.0001 }); }
        else if (spCur.spriteId !== vis.sprite || spCur.scale !== vis.scale) { v.set(ve, Sprite, { spriteId: vis.sprite, scale: vis.scale, ...(vis.tint ? { tint: vis.tint } : {}) }); this.scales.set(ve, vis.scale); }
      }
      const lo = hasLightOf ? this.lightOf.get(e) : undefined;
      if (lo) { // light follows the replicated lit state every frame (fires go out / get relit)
        const em = net.get(e, Emitter); const fu = net.get(lo.fuel ?? e, Fuel);
        const on = fu ? fu.lit === 1 : em ? em.strength > 0 : true;
        const want = on ? lo.spec.intensity : 0; const L = v.get(ve, LightSource)!; if (L.intensity !== want) v.set(ve, LightSource, { intensity: want });
        if (em?.kind === 2 && em.radius > 0 && L.radius !== em.radius) v.set(ve, LightSource, { radius: em.radius }); // ADR-216: radius follows the replicated Emitter
      }
      if (hasNetApp && netApp !== undefined && (netApp.has(ei) || (vApp !== undefined && vApp.has(vei)))) { // paper-doll look (server-assigned, replicated)
        const a = dressed && !dressed.has(e) ? undefined : net.get(e, Appearance);
        if (!a && vApp !== undefined && vApp.has(vei)) v.remove(ve, Appearance); const va = a ? v.get(ve, Appearance) : undefined;
        if (a && (!va || va.version !== a.version)) { const init = { bodyType: a.bodyType, skinTone: a.skinTone, version: a.version, parts: [...a.parts], primary: [...a.primary], secondary: [...a.secondary] }; if (va) v.set(ve, Appearance, init); else v.add(ve, Appearance, init); }
        // ADR-555: a replicated look naming a wearable the boot catalog does not know yet is the
        // first wear-page request — load the wear shards (fire-and-forget; the character draws
        // body-only until the load lands and the atlas rebuilds, then dresses on the next sync).
        if (a && this.deferredWearShards.length && a.parts.some((id) => id !== 0 && !this.registry.cosmetics?.wearable(id))) { this.wearLoadInWorld = true; void this.ensureWearShards(); }
      }
      if (hasNetEquip && netEquip!.has(ei)) { // ADR-135 held item + worn gear
        this.netRef = net; const eq = net.get(e, Equipment); const mh = eq?.mainHandItem ?? 0; const ms = eq?.mainHandSlot ?? 255;
        if (eq && !v.has(ve, VEquip)) v.add(ve, VEquip, { mainHandItem: mh, mainHandSlot: ms }); else if (v.has(ve, VEquip) && (v.getField(ve, VEquip, "mainHandItem") !== mh || v.getField(ve, VEquip, "mainHandSlot") !== ms)) v.set(ve, VEquip, { mainHandItem: mh, mainHandSlot: ms });
        const cat = this.registry.cosmetics; const gear = cat ? wornCosmetics(net, e, (k) => cat.byKey(k) !== undefined) : [];
        if (gear.length && cat) { let salt = 7; const parts: Array<[number, number]> = []; for (const [s, k] of gear) { const id = cat.byKey(k)?.id; if (id === undefined) continue; parts.push([slotIndex(s as WearableSlot), id]); salt = (Math.imul(salt, 31) + id * 8 + slotIndex(s as WearableSlot)) >>> 0; } // ADR-797: 32-bit salt (the old 15-bit modulus collided distinct gear sets into one LayerCache entry, drawing another set's layers)
          if (parts.length) this.gearOf.set(ve, { salt: salt + 1, parts }); else this.gearOf.delete(ve); }
        else this.gearOf.delete(ve);
      }
      if (hasNetWorn && netWorn !== undefined && (netWorn.has(ei) || (vOffHand !== undefined && vOffHand.has(vei)))) { // ADR-135 off-hand worn slot
        const oh = netWorn.has(ei) ? (net.get(e, Worn)?.item[OFFHAND_SLOT] ?? 0) : 0;
        if (oh) { this.netRef = net; if (vOffHand === undefined || !vOffHand.has(vei)) v.add(ve, VOffHand, { offHandItem: oh }); else if (v.getField(ve, VOffHand, "offHandItem") !== oh) v.set(ve, VOffHand, { offHandItem: oh }); }
        else if (vOffHand !== undefined && vOffHand.has(vei)) v.remove(ve, VOffHand);
      }
      if (netSlotDye !== undefined && (netSlotDye.has(ei) || (vSlotDye !== undefined && vSlotDye.has(vei)))) { // Task 25: dyed inventory slots (held-item tint)
        const sd = net.get(e, SlotDye);
        if (sd) { const colors = [...sd.colors]; const curArr = vSlotDye !== undefined && vSlotDye.has(vei) ? v.getArray(ve, VSlotDye, "colors") : undefined;
          const same = curArr !== undefined && curArr.length === colors.length && colors.every((c, i) => c === curArr[i]);
          if (!same) { if (vSlotDye !== undefined && vSlotDye.has(vei)) v.set(ve, VSlotDye, { colors }); else v.add(ve, VSlotDye, { colors }); } }
        else if (vSlotDye !== undefined && vSlotDye.has(vei)) v.remove(ve, VSlotDye);
      }
      if (hasVAnim) this.syncHeldLight(net, e, ve); // ADR-216: a held torch/lantern/candle lights the area around its bearer
      if (hasVSprite && hasNetCrop && netCrop!.has(ei)) { const c = net.get(e, Crop)!; const r = this.rs(cropSpriteKey(c.kind, c.stage)); if (r && (v.get(ve, Sprite)!.spriteId !== r.id || v.get(ve, Sprite)!.scale !== r.scale)) { v.set(ve, Sprite, { spriteId: r.id, scale: r.scale, tint: r.tint }); this.scales.set(ve, r.scale); } }
      if (hasVSprite && hasNetRoad && netRoad!.has(ei)) { const r0 = net.get(e, Road)!; const r = this.roadSprite(r0.surface, r0.mask); if (r && v.get(ve, Sprite)!.spriteId !== r.id) v.set(ve, Sprite, { spriteId: r.id }); } // neighbours placed / removed
      if (hasVSprite && hasNetSign && netSign!.has(ei)) { const sp = v.get(ve, Sprite)!; const fid = this.signFrame(sp.spriteId, net.get(e, Sign)!.rot); if (sp.frameId !== fid) v.set(ve, Sprite, { frameId: fid }); } // rotated
      if (hasVPiece && vPiece.has(vei)) {
        syPieceN++;
        // ADR-919: static structural pieces (plain walls/floors/roofs/pillars without power/working)
        // skip syncPieceState and syncWeatherStation — avoids 500+ net.get(GPiece) allocs per frame.
        let dynPiece = (hasNetPower && netPower!.has(ei)) || (hasNetWorking && netWorking!.has(ei));
        if (!dynPiece && defs && netPiece !== undefined && netPiece.has(ei)) {
          const pType = (netPiece.data.type as Uint16Array)[netPiece.slot(ei)]!;
          let cached = this.dynamicPieceTypes.get(pType);
          if (cached === undefined) {
            const pd = defs.pieces.get(pType);
            const pdf = pd as { fired?: boolean } | undefined;
            cached = !!(pd && (pd.features.shaftHatch || pd.door || pd.features.trap || pd.features.floodBarrier || isStorePieceKey(pd.key) || pdf?.fired || pd.key === "weather_station"));
            this.dynamicPieceTypes.set(pType, cached);
          }
          dynPiece = cached;
        }
        if (dynPiece) { this.syncPieceState(net, e, ve, defs); this.syncWeatherStation(net, e, ve, defs); }
        this.syncPieceTint(net, e, ve, netPiece);
        this.syncRaid(net, e, ve, netPiece, netBurning, vTf, vPiece);
      }
      if (hasVFuel && vFuel.has(vei)) { const f = net.get(e, Fuel); if (f) { v.set(ve, VFuel, { lit: f.lit, burnUntilTick: f.burnUntilTick }); if (hasVSprite) { const sp = v.get(ve, Sprite)!; const fid = this.fireFrame(sp.spriteId, f.lit !== 0); if (sp.frameId !== fid) v.set(ve, Sprite, { frameId: fid }); } } }
    }
    syT = drawPhase("syMirror", syT); // ADR-911: entity mirror loop ends
    this.lastTileGen = tiles && !tiles.hasPendingEdits ? tileGen : -1;
    this.raidPieces.length = this.raidN; if (r.vfx) this.raid.step(this.registry, r.vfx, this.raidPieces, performance.now() / 1000); // ADR-242/914 pooled (Canvas2D: no vfx layer)
    for (const [ne, ve] of this.map) if (!seen.has(ne)) { syDestroyed++; this.roofs.remove(ve); if (ve === this.focusVe) { r.setFocusEntity(-1); this.focusVe = -1; } v.destroy(ve); this.map.delete(ne); this.corrSampler.forget(ne); this.lastFace.delete(ne); this.characters.delete(ve); this.movingVe.delete(ve); this.driverVe.delete(ve); this.bedOf.delete(ve); this.carriedOf.delete(ve); this.lightOf.delete(ne); this.dropHeldLight(ve); this.pieceStates.delete(ve); this.doors.forget(ve); this.pieceScales.delete(ve); this.pieceLit.delete(ve); this.weatherStations.delete(ve); this.litHearths.delete(ve); this.pieceTintPairs.delete(ve); this.pieceTintIdx.delete(ve); this.nodeAmt.delete(ne); this.nodeHit.delete(ne); this.animalHp.delete(ne); this.animalPrev.delete(ne); this.scales.delete(ve); this.hitSeen.delete(ne); this.hitPoseOf.delete(ve); this.gearOf.delete(ve); }

    this.roofs.refreshWalls((x, y, l) => roofWallMaterial(net, x, y, l)); // ADR-402: wall material changes reach the roof
    this.roofs.flush(); // ADR-397: re-picks only levels where a roof was placed / removed
    this.syncTerrainLadders(net, tiles);
    this.syncHatchBottoms(net, tiles);
    this.syncClutter(tiles, ground);
    this.syncMounts(net);
    this.syncVehicles(net, player, ground, frac, alpha);
    const camE = CAM_ANIMAL && this.camAnimal !== undefined ? this.camAnimal : player;
    const pv = camE !== undefined ? this.map.get(camE) : undefined;
    let want: { x: number; y: number; z: number } | undefined;
    if (pv !== undefined) { const t = v.get(pv, Transform)!, p = v.get(pv, PrevTransform) ?? t; want = this.sWant; want.x = p.x + (t.x - p.x) * alpha; want.y = p.y + (t.y - p.y) * alpha; want.z = p.z + (t.z - p.z) * alpha; }
    // Capture the actual interpolated player before camera-follow smoothing mutates sWant.
    this.presentedPivot = want ? { x: want.x, y: want.y, z: want.z } : undefined;
    const st = this.status;
    const why = player === undefined ? `no player entity (entities ${this.map.size}, local server ${st?.localServer ?? "?"}, snapshots ${st?.snapshots ?? 0}${st?.error ? `: ${st.error}` : ""})` : "player not mirrored into the view";
    // ADR-155: the target z is lifted onto stepped tile heights, so a step jerked the whole screen for 2-3 frames
    // (camera speed 3.8x). Ease only the camera's z (tau CAM_Z_TAU s); x/y stay exact, sprites stay on their steps.
    // Camera x/y follow is eased the same way (tau CAM_XY_TAU s): exact follow passed every tick jitter straight
    // to the screen. Sprites themselves still sit on their interpolated steps; only the camera lags slightly.
    if (want) { const now = performance.now(), dt = this.camZAt ? Math.min(CAM_DT_CAP_S, (now - this.camZAt) / 1000) : 0; this.camZAt = now;
      if (this.camZ === undefined || Math.abs(want.z - this.camZ) > CAM_Z_SNAP) this.camZ = want.z; else this.camZ += (want.z - this.camZ) * (1 - Math.exp(-dt / CAM_Z_TAU));
      want.z = this.camZ;
      this.camXY = stepCameraXY(this.camXY, want, dt);
      want.x = this.camXY.x; want.y = this.camXY.y; }
    const hadErr = this.camGuard.error; const tgt = this.camGuard.resolve(want, camE !== player ? "follow" : "player", why);
    if (this.camGuard.error && !hadErr) console.warn(`[render] ${this.camGuard.error}`);
    r.camera.lookAt(tgt.x + this.camShake.x, tgt.y + this.camShake.y, tgt.z); // ADR-214: screen shake offset (tiles; 0 when off)
    // ADR-825: sub-pixel camera center while moving; snap to whole device pixels once settled.
    const camNow = performance.now();
    const camStep = Number.isFinite(this.prevCamX) ? Math.hypot(r.camera.x - this.prevCamX, r.camera.y - this.prevCamY) : 0;
    this.prevCamX = r.camera.x; this.prevCamY = r.camera.y;
    if (camStep > 0.05) { this.camPanSettleAt = camNow + 150; r.camera.panMoving = true; }
    else if (camNow >= this.camPanSettleAt) r.camera.panMoving = false;
    r.sceneDiag = { entities: this.map.size, playerEid: player, cameraTarget: tgt, localServer: st?.localServer, snapshots: st?.snapshots, lastError: st?.error ?? this.camGuard.error };
    v.runPhase("renderPrep", 0);
    syT = drawPhase("sySweep", syT); // ADR-911: sweep/roofs/clutter/vehicles/camera ends
    const held0 = r.heldFrames;
    this.syncGrazed(net, tiles); // ADR-256: grazed grass art on the tilemap
    // ADR-455: footprints in snow and mud (client-side transient decals). Sample mover positions from
    // the net world (replicated Transforms) every 5 ticks and draw the current prints as one-frame VFX
    // overlays (flat ground decals). No sim state, no replication — each client stamps its own. The
    // snow cover comes from the view world (its season is set above); the wetness from the net world's
    // replicated ChunkSurface. Canvas2D has no VFX layer (r.vfx undefined), so footprints render on
    // WebGL2 only.
    if (player !== undefined) {
      const pt = net.get(player, Transform);
      if (pt) {
        const ft = footprintTuning(defs?.environment);
        if (this.snowStepPuffId === undefined) this.snowStepPuffId = this.rs("fx_snow_step_puff")?.id;
        const snowPuffId = this.snowStepPuffId;
        sampleFootprints(this.footprints, net, pt.x, pt.y, net.tick, ft, snowCoverOf(v), r.vfx && snowPuffId !== undefined ? (sx, sy) => {
          r.vfx!.spawn({ spriteId: snowPuffId, x: sx, y: sy, z: groundZ(tiles, sx, sy, 0) + 0.05, lifetime: 0.4, scale: 0.85, emissive: false, fade: true, alpha: 0.85 });
        } : undefined);
        noteTrackAtPlayer(this.footprints, player, pt.x, pt.y, net.tick); // ADR-724: stepping on a fresh track describes it
        if (this.footprintSpriteId === undefined) this.footprintSpriteId = this.rs(FOOTPRINT_SPRITE_KEY)?.id;
      if (this.snowBootSpriteId === undefined) this.snowBootSpriteId = this.rs("snow_track_boot")?.id;
      if (this.snowPawSpriteId === undefined) this.snowPawSpriteId = this.rs("snow_track_paw")?.id;
      if (this.snowWheelSpriteId === undefined) this.snowWheelSpriteId = this.rs("snow_track_wheel")?.id;
        if (this.trackSpriteId === undefined) this.trackSpriteId = this.rs(TRACK_SPRITE_KEY)?.id;
        if (this.bloodSpriteId === undefined) this.bloodSpriteId = this.rs(BLOOD_SPRITE_KEY)?.id; // ADR-724
        if (this.skyGlowSpriteId === undefined) this.skyGlowSpriteId = this.rs(SKY_GLOW_SPRITE_KEY)?.id; // ADR-721
        if (this.eyeshineSpriteId === undefined) this.eyeshineSpriteId = this.rs(EYESHINE_SPRITE_KEY)?.id; // ADR-807
        if (r.vfx && (this.footprintSpriteId !== undefined || this.skyGlowSpriteId !== undefined || this.eyeshineSpriteId !== undefined)) {
          if (this.footprintSpriteId !== undefined) {
            collectFootprintOverlays(this.footprints, { boot: this.footprintSpriteId, ...(this.trackSpriteId === undefined ? {} : { track: this.trackSpriteId }), ...(this.bloodSpriteId === undefined ? {} : { blood: this.bloodSpriteId }), ...(this.snowBootSpriteId === undefined ? {} : { snowBoot: this.snowBootSpriteId }), ...(this.snowPawSpriteId === undefined ? {} : { snowPaw: this.snowPawSpriteId }), ...(this.snowWheelSpriteId === undefined ? {} : { snowWheel: this.snowWheelSpriteId }) }, net.tick, Math.max(1, Math.round(ft.fadeSeconds * 20)), this.footprintOverlays, 128, (x, y) => groundZ(tiles, x, y, 0)); // ADR-794: decals take the same terrain lift as entities
          } else this.footprintOverlays.length = 0;
          // ADR-721: sky-event light pools drift/streak over the ground near the player
          if (this.skyGlowSpriteId !== undefined) {
            const tod = timeOfDay(net);
            const pools = skyPoolsAt(tod.day + tod.t, this.skyPoolScratch);
            for (const p of pools) {
              const meteor = p.kind === "meteor";
              const px = pt.x + (meteor ? p.dirX * (p.phase - 0.5) * 140 : p.dirX * 38);
              const py = pt.y + (meteor ? p.dirY * (p.phase - 0.5) * 140 : p.dirY * 38);
              this.footprintOverlays.push({ spriteId: this.skyGlowSpriteId, x: px, y: py, z: groundZ(tiles, px, py, 0), anim: 0, lifetime: 1 / 20, scale: meteor ? 10 : 26, facing: 0, emissive: true, alpha: (meteor ? 0.4 : 0.13) * p.strength, flat: true }); // ADR-794: ground pools take the terrain lift too
            }
          }
          // ADR-807: animal eyeshine — two tiny glints per animal the view already mirrors,
          // only in darkness and only where a view-world light actually reaches (the same
          // LightSource list the light pass shades from, the same falloff). An animal the
          // light does not touch gets nothing, so eyeshine reveals nothing the light
          // does not already show. Rides this same one-frame overlay; no sim state.
          if (this.eyeshineSpriteId !== undefined) {
            const daylight = computeDayLighting(readDayFraction(v)).daylight;
            if (daylight < 0.55) {
              const lights: { x: number; y: number; radius: number; intensity: number }[] = [];
              for (const le of v.query([Transform, LightSource])) { const lt = v.get(le, Transform)!; const ls = v.get(le, LightSource)!; if (ls.intensity > 0 && ls.radius > 0) lights.push({ x: lt.x, y: lt.y, radius: ls.radius, intensity: ls.intensity }); }
              if (lights.length > 0) for (const [ne, ve] of this.map) {
                if (!net.has(ne, Animal) || net.has(ne, Dead)) continue;
                const sp = v.get(ve, Sprite); const ct = v.get(ve, Transform); if (!sp || !ct) continue;
                const pv = v.get(ve, PrevTransform) ?? ct;
                let def: ReturnType<typeof this.registry.sprite>; try { def = this.registry.sprite(sp.spriteId); } catch { continue; }
                const glints = animalEyeGlints({ x: pv.x + (ct.x - pv.x) * alpha, y: pv.y + (ct.y - pv.y) * alpha, z: pv.z + (ct.z - pv.z) * alpha, facing: ct.facing, frameW: def.atlas.frameW, frameH: def.atlas.frameH, anchorX: def.anchor.x, anchorY: def.anchor.y, scale: sp.scale || 1 }, lights, daylight);
                for (const g of glints) this.footprintOverlays.push({ spriteId: this.eyeshineSpriteId, x: g.x, y: g.y, z: g.z, anim: 0, lifetime: 1 / 20, scale: g.scale, facing: 0, emissive: true, alpha: g.alpha, flat: false });
              }
            }
          }
          r.vfx.overlay = this.footprintOverlays;
        }
        // ADR-808: jumping fish — catch leaps from the FishCaught presentation event
        // (subscribed once per net world; the event fires on both peers at bite
        // resolution, so the predicted catch leaps the same species at the same tile)
        // plus ambient leaps over nearby water. The ambient species sampler reads the
        // REAL fishing tables (rollFishSpecies over gameplayDefs(net).fishing) with a
        // render-local roll — the sim's rng stream is never touched, and a species is
        // only ever shown where the table at that tile + season could yield it.
        // WebGL2 only (r.vfx), like the footprints/eyeshine above. No sim state.
        if (r.vfx) {
          if (this.fishLeapWorld !== net) {
            this.fishLeapOff?.(); this.fishLeapQueue.length = 0; this.fishingFx.clear(r.vfx);
            this.fishLeapWorld = net;
            // ADR-835: the catch also starts the rod choreography (bite dip, bend, thrash, lift); the leap waits for the lift (due, renderer clock)
            this.fishLeapOff = net.events.on(FishCaught, (p: { entity: Entity; item: number; count: number; x: number; y: number }) => { const wait = this.fishingFx.onCaught(p.entity); if (wait >= 0 && this.fishLeapQueue.length < 8) this.fishLeapQueue.push({ x: p.x, y: p.y, item: p.item, due: this.fishingFx.time + wait }); });
          }
          const idOf = (k: string): number | undefined => this.rs(k)?.id;
          // ADR-835: fishing presentation: every fisher with a line out (the local predicted one on a client) drives the held rod pose + line and the fx_fishing water VFX
          const fishers = this.fisherScratch; fishers.length = 0;
          if (net.isRegistered(Fishing)) for (const fe of net.query([Fishing, Transform])) {
            const fve = this.map.get(fe); if (fve === undefined) continue;
            fishers.push({ ne: fe, ve: fve, castX: net.getField(fe, Fishing, "castX")!, castY: net.getField(fe, Fishing, "castY")!, waitTick: net.getField(fe, Fishing, "waitUntilTick")!, x: net.getField(fe, Transform, "x")!, y: net.getField(fe, Transform, "y")! });
          }
          if (fishers.length > 0 || this.fishingFx.active > 0) this.fishingFx.update(r.vfx.now, fishers, r.vfx, idOf, (x, y) => (tiles ? groundZ(tiles, x, y, 0) : 0));
          if (defs && tiles) {
            const q = this.fishLeapQueue; let w = 0;
            for (const c of q) {
              if (c.due > r.vfx.now) { q[w++] = c; continue; }
              const key = defs.items.get(c.item)?.key;
              if (key) this.fishLeaps.catchLeap(r.vfx, idOf, c.x, c.y, groundZ(tiles, c.x, c.y, 0), key, Math.random, r.camera.view); // event x/y are the cast tile's centre already
            }
            q.length = w;
          } else this.fishLeapQueue.length = 0;
          const nowMs = performance.now(); const ldt = this.fishLeapLastMs ? Math.min(0.1, (nowMs - this.fishLeapLastMs) / 1000) : 0; this.fishLeapLastMs = nowMs;
          if (ldt > 0) {
            let frozen = false;
            try { frozen = isWaterFrozen(net); } catch { frozen = seasonAt(net).index === 2; }
            this.fishLeaps.scale = r.quality?.tier.particles ?? 1;
            this.fishLeaps.update(r.vfx, idOf, {
              view: { x0: pt.x - 18, y0: pt.y - 14, x1: pt.x + 18, y1: pt.y + 14 },
              kind: net.env(Weather).kind, frozen, outdoors: 1, viewQuarter: r.camera.view,
              ...(tiles ? { isWater: (x: number, y: number) => isWaterTile(tiles.getTile(Math.floor(x), Math.floor(y))) } : {}),
              ...(defs && tiles ? { speciesAt: (x: number, y: number) => {
                const tx = Math.floor(x), ty = Math.floor(y);
                if (!isWaterTile(tiles.getTile(tx, ty))) return undefined;
                let river = false; try { river = isRiverAt(net, tx, ty); } catch { river = false; }
                const depth = waterDepthAt((gx, gy) => tiles.getTile(gx, gy), tx, ty, defs.movement.shallowRadius);
                const id = rollFishSpecies(defs.fishing, fishWaterClass(river, depth === WaterDepth.Deep), seasonAt(net).index, Math.random(), defs.itemId("fish"));
                const key = defs.items.get(id)?.key;
                return key ? { key: fishSpriteKey(key), z: groundZ(tiles, x, y, 0) } : undefined;
              } } : {}),
            }, ldt);
            this.syncFishArtRetention(this.fishLeaps.activeCount() > 0);
          }
        }
      }
    }
    this.syncSpatialIndex();
    if (r.vfx) { // Pack 1A: swim wake / foam / entry splash for the swimmers collected above (no sim state)
      const sNow = performance.now(), sdt = this.swimLastMs ? Math.min(0.1, (sNow - this.swimLastMs) / 1000) : 0; this.swimLastMs = sNow;
      this.swimFx.scale = r.quality?.tier.particles ?? 1;
      this.swimFx.update(r.vfx, this.spriteIdOf, this.swimSamples, this.swimN, sdt);
    } else if (this.swimLastMs) { this.swimFx.clear(undefined); this.swimLastMs = 0; }
    drawPhase("syTail", syT); noteSyncCounts(syCreated, syDestroyed, syXf, sySkip, syAnim, syPieceN); // ADR-911: tail fx/spatial ends
    const glT0 = drawPhase("sync", drawT0); // ADR-907: mirror/sync ends, renderer wall begins
    try { r.render(v, alpha); } catch (e) { drawPhase("gl", glT0); showRenderError("Renderer exception", `${e instanceof Error ? e.stack ?? e.message : String(e)}\n${glInfo(r.gl)}`); return; }
    // all-black self-check over the first frames (daytime only, where black means a broken pass)
    // ADR-148: async readback (no pipeline stall during startup); the default framebuffer is read right after the frame
    blackFrameStep(this, r, held0);
    drawPhase("gl", glT0); // ADR-907
  }
  private camZ: number | undefined; private camZAt = 0;
  private camXY: { x: number; y: number } | undefined;
  /** ADR-157 per-frame scratch components (render loop reads without allocating). */
  /** ADR-208: NetClient (or any provider) whose reconciliation offsets are rendered on predicted entities. */
  corrections: CorrectionSource | undefined; private corrSampler = new CorrectionSampler();
  private sWant = { x: 0, y: 0, z: 0 };
  private sBag = { owner: 0, despawnAtTick: 0, spawnTick: 0, kind: 0, emptiedTick: 0 };
  /** ADR-238: SpriteAlpha from the replicated despawn timer (server ticks; `alpha` = interpolation into the next tick). */
  private syncLootFade(net: World, e: Entity, ve: Entity, alpha: number): void {
    const v = this.view; const lb = net.getInto(e, LootBag, this.sBag); if (!lb) return;
    const a = this.carriedNet.has(e) ? 0 : despawnFadeAlpha(lb, net.tick + alpha); // ADR-244: a carried bag draws at its carrier's socket
    if (a >= 0.999) { if (v.has(ve, SpriteAlpha)) v.remove(ve, SpriteAlpha); }
    else if (v.has(ve, SpriteAlpha)) v.setField(ve, SpriteAlpha, "alpha", a); else v.add(ve, SpriteAlpha, { alpha: a });
  }
  private sCur = { x: 0, y: 0, z: 0, facing: 0 }; private sPrev = { x: 0, y: 0, z: 0, facing: 0 }; private sAnim: Record<string, number> & { anim: number } = { anim: 0 }; private sTemp = { cold: 0, heat: 0, shivering: 0 }; private sHit: Record<string, number> & { startTick: number; dir: number } = { startTick: 0, dir: 0 };
  /** ADR-214: per-frame camera shake offset in tiles, written by the VFX layer (fx/) before render. */
  readonly camShake = { x: 0, y: 0 };
  checks = 0; blackFrames = 0; blackCheck: BlackFrameCheck | undefined;
  /** View entity currently given to setFocusEntity; cleared when destroyed so a recycled id (a remote player) never inherits the focus silhouette. */
  private focusVe = -1;
  /** ADR-110 render-only ground clutter: view-World sprites for chunks around the camera (never networked). Density 1,
   *  ~0.35 under ?gl=lowend / ?safe=1; hard cap on live sprites; ?clutter=0 disables. Missing clutter_* art = nothing. */
  private clutter = new Map<string, Entity[]>(); private clutterFrame = 0; private clutterCount = 0;
  /** ADR-795: a capped fill left chunks missing — keep filling on the next frames (not the 15-frame cadence). */
  private clutterPending = false;
  private syncClutter(tiles: TileMap | undefined, ground: (x: number, y: number, z: number) => number): void {
    if (!tiles || CLUTTER.density <= 0) return;
    if (++this.clutterFrame % 15 !== 1 && !this.clutterPending) return;
    const v = this.view; const ccx = tileToChunk(Math.floor(this.renderer.camera.x)), ccy = tileToChunk(Math.floor(this.renderer.camera.y)); const R = CLUTTER.radius;
    for (const [k, list] of this.clutter) { const [x, y] = k.split(",").map(Number) as [number, number];
      if (Math.abs(x - ccx) > R + 1 || Math.abs(y - ccy) > R + 1) { for (const ve of list) v.destroy(ve); this.clutterCount -= list.length; this.clutter.delete(k); } }
    // ADR-795: fill at most CLUTTER_FILL_PER_CALL chunks per call, in the same fixed order as before;
    // the has() skip makes the next call resume where this one stopped, and the settled result is
    // identical — the neighbourhood just takes a few frames to complete instead of one burst.
    let filled = 0; this.clutterPending = false;
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const cx = ccx + dx, cy = ccy + dy, k = `${cx},${cy}`; if (this.clutter.has(k) || !tiles.getChunk(cx, cy)) continue;
      if (filled === CLUTTER_FILL_PER_CALL) { this.clutterPending = true; return; }
      filled++;
      const list: Entity[] = [];
      for (const it of clutterForChunk(0x5eed, cx, cy, CHUNK_SIZE, (tx, ty) => tiles.getTile(tx, ty), CLUTTER.density)) {
        if (this.clutterCount + list.length >= CLUTTER.cap) break;
        const r = this.rs(it.key); if (!r) continue; // no art and no fallback: skipped
        const ve = v.create(); const z = ground(it.x, it.y, 0);
        v.add(ve, Transform, { x: it.x, y: it.y, z, facing: 0 }).add(ve, PrevTransform, { x: it.x, y: it.y, z, facing: 0 }).add(ve, Sprite, { spriteId: r.id, frameId: 0, flags: it.flip ? SpriteFlag.FlipX : 0, scale: it.scale * r.scale, tint: r.tint });
        list.push(ve);
      }
      this.clutter.set(k, list); this.clutterCount += list.length;
    }
  }
  /** ADR-242: raid hit / repair / collapse fx input + Burning mirror for one piece. */
  private readonly raid = new RaidFx(); private readonly raidPieces: RaidPiece[] = []; private raidN = 0; // ADR-914 pooled slots
  /** ADR-455: client-side transient footprints (snow/mud) + their one-frame VFX overlay (reused scratch). */
  private readonly footprints = new FootprintStore(); private readonly footprintOverlays: VfxSpawn[] = [];
  /** ADR-808: jumping-fish driver + the FishCaught subscription (per net world) and its queue. */
  /** Pack 1A: swim wake / tread foam / entry splash sprite VFX (render-side, WebGL2 VFX layer only), fed by the swim-state entities of the mirror loop. */
  private readonly swimFx = new SwimFx(); private readonly swimSamples: SwimSample[] = []; private swimN = 0; private swimLastMs = 0;
  private readonly spriteIdOf = (k: string): number | undefined => this.rs(k)?.id;
  /** A wading footstep (shallow water) from the fx layer: a ripple when walking, the splash crown when running. No-op without a VFX layer. */
  waterStep(x: number, y: number, z: number, run: boolean): void { const vfx = this.renderer.vfx; if (vfx) this.swimFx.step(vfx, this.spriteIdOf, x, y, z, run); }
  private noteSwimmer(id: number, px: number, py: number, cx: number, cy: number, z: number, facing: number, alpha: number): void {
    const a = this.swimSamples[this.swimN] ?? (this.swimSamples[this.swimN] = { id: 0, x: 0, y: 0, z: 0, facing: 0 });
    a.id = id; a.x = px + (cx - px) * alpha; a.y = py + (cy - py) * alpha; a.z = z; a.facing = facing; this.swimN++;
  }
  private readonly fishLeaps = new FishLeapFx(); private fishLeapWorld: World | undefined; private fishLeapOff: (() => void) | undefined;
  private readonly fishLeapQueue: { x: number; y: number; item: number; due: number }[] = []; private fishLeapLastMs = 0;
  /** ADR-835: rod pose / line / water VFX driver (heldPose binding) + its per-frame fisher scratch list. */
  private readonly fisherScratch: FisherInput[] = [];
  private readonly fishingFx = new FishingFx({ retain: () => this.streamFishingFx(1), release: () => this.streamFishingFx(-1) });
  /** ADR-835: hold the streamed fx_fishing page while anyone fishes (retainSprite is WebGL2-only, like the other page streams). */
  private streamFishingFx(d: 1 | -1): void {
    const a = this.renderer.atlas as unknown as { retainSprite?: (id: number) => void; releaseSprite?: (id: number) => void } | undefined; const id = this.sid("fx_bobber_idle");
    if (id === undefined) return; if (d > 0) a?.retainSprite?.(id); else a?.releaseSprite?.(id);
  }
  /** ADR-841: keep streamed fx_fish & fx_swim_vfx atlases resident while lake fish are active so the first leap/swim never drops frames. */
  private fishArtRetained = false;
  private syncFishArtRetention(want: boolean): void {
    if (want === this.fishArtRetained) return;
    const a = this.renderer.atlas as unknown as { retainSprite?: (id: number) => void; releaseSprite?: (id: number) => void } | undefined;
    if (!a?.retainSprite || !a?.releaseSprite) return;
    const fishId = this.sid("fx_splash"), swimId = this.sid("fx_swim_ripple");
    if (want) { if (fishId !== undefined) a.retainSprite(fishId); if (swimId !== undefined) a.retainSprite(swimId); }
    else { if (fishId !== undefined) a.releaseSprite(fishId); if (swimId !== undefined) a.releaseSprite(swimId); }
    this.fishArtRetained = want;
  }
  private footprintSpriteId: number | undefined;
  private snowBootSpriteId: number | undefined; private snowStepPuffId: number | undefined;
  private snowPawSpriteId: number | undefined;
  private snowWheelSpriteId: number | undefined;
  /** ADR-501: the animal-track sprite id (undefined until resolved, like footprintSpriteId). */
  private trackSpriteId: number | undefined;
  /** ADR-724: the blood-drop sprite id (undefined until resolved, like trackSpriteId). */
  private bloodSpriteId: number | undefined;
  /** ADR-721: the sky-glow sprite id + scratch pool list (reused per frame). */
  private skyGlowSpriteId: number | undefined;
  private readonly skyPoolScratch: SkyPool[] = [];
  /** ADR-807: the eyeshine glint sprite id (undefined until resolved, like skyGlowSpriteId). */
  private eyeshineSpriteId: number | undefined;
  private syncRaid(net: World, e: Entity, ve: Entity, netPiece: ReturnType<World["store"]> | undefined, netBurning: ReturnType<World["store"]> | undefined, vTf: ReturnType<World["store"]>, vPiece: ReturnType<World["store"]>): void {
    // ADR-914: was net.get/v.get allocs + a fresh RaidPiece object per piece per frame.
    // Hoisted store reads + pooled slots; same values into RaidFx.step and VBurn.
    const v = this.view; const ei = entityIndex(e), vei = entityIndex(ve);
    if (!netPiece || !netPiece.has(ei) || !vTf.has(vei)) return;
    const ps = netPiece.slot(ei), ts = vTf.slot(vei);
    const tx = (vTf.data.x as Float32Array)[ts]!, ty = (vTf.data.y as Float32Array)[ts]!, tz = (vTf.data.z as Float32Array)[ts]!;
    const level = vPiece.has(vei) ? (vPiece.data.level as Uint8Array)[vPiece.slot(vei)]! : 0;
    let rp = this.raidPieces[this.raidN];
    if (!rp) { rp = { e: 0, x: 0, y: 0, z: 0, hp: 0, tier: 0 }; this.raidPieces[this.raidN] = rp; }
    rp.e = e; rp.x = Math.floor(tx) + 0.5; rp.y = Math.floor(ty) + 0.5; rp.z = floorToTerrainZ(level, tz);
    rp.hp = (netPiece.data.hp as Uint16Array)[ps]!; rp.tier = (netPiece.data.tier as Uint8Array)[ps]!;
    this.raidN++;
    const bs = netBurning !== undefined && netBurning.has(ei) ? netBurning.slot(ei) : -1;
    const lit = bs >= 0 ? (netBurning!.data.lit as Uint8Array)[bs]! : 0; const has = v.has(ve, VBurn);
    if (lit) { const inten = (netBurning!.data.intensity as Uint8Array)[bs]!; if (!has) v.add(ve, VBurn, { lit: 1, intensity: inten, startTick: (netBurning!.data.startTick as Uint32Array)[bs]! }); else if (v.getField(ve, VBurn, "intensity") !== inten) v.set(ve, VBurn, { intensity: inten }); }
    else if (has) v.remove(ve, VBurn);
  }
  /** ADR-134: replicated HitReact -> flinch (knockback nudge on the view Transform, squash on Sprite.scale, flash/tilt bindings). */
  private syncHitReact(net: World, e: Entity, ve: Entity, cur: { x: number; y: number }): void {
    const h = net.getInto(e, HitReact, this.sHit); const v = this.view; const now = performance.now();
    if (h) { const s = this.hitSeen.get(e);
      if (!s) this.hitSeen.set(e, { tick: h.startTick, at: net.tick - h.startTick <= 6 ? now : -1e9, dir: hitDirRad(h.dir), directed: h.src !== 0 }); // late joiners skip stale hits
      else if (s.tick !== h.startTick) { s.tick = h.startTick; s.at = now; s.dir = hitDirRad(h.dir); s.directed = h.src !== 0; } }
    const s = this.hitSeen.get(e); const pose = s ? hitPose(now - s.at, s.dir, s.directed) : undefined;
    const had = this.hitPoseOf.get(ve);
    if (!pose) { if (had) { this.hitPoseOf.delete(ve); if (v.has(ve, Sprite)) v.set(ve, Sprite, { scale: had.base }); } return; }
    const base = had?.base ?? v.get(ve, Sprite)?.scale ?? 1;
    this.hitPoseOf.set(ve, { ...pose, base });
    const t = v.get(ve, Transform)!; v.set(ve, Transform, { x: cur.x + pose.dx, y: cur.y + pose.dy, z: t.z, facing: t.facing });
    if (v.has(ve, Sprite)) v.set(ve, Sprite, { scale: base * pose.scale });
  }
  /** ADR-134 test/diag hook: current flinch pose of a net entity's view, if any. */
  hitPoseFor(netEntity: Entity): { scale: number; tilt: number; flash: number } | undefined { const ve = this.map.get(netEntity); return ve === undefined ? undefined : this.hitPoseOf.get(ve); }
  /** Set by the app each frame (local-server state, snapshots received, startup error) for diag + the camera fallback. */
  status: ViewStatus | undefined;
  readonly camGuard = new CameraTargetGuard(CAMERA_FALLBACK, CAMERA_GRACE_FRAMES);
  private animalHp = new Map<Entity, { hp: number; hitUntil: number }>();
  /** Animal anim (render state ids: 0 idle, 1 walk, 2 run, 4 hit, 5 death) from Animal.state (0 idle, 1 wander, 2 flee), movement and Health. */
  private animalAnim(net: World, e: Entity, an: { kind: number; state: number }, moving: boolean, dead: boolean, _player: Entity | undefined): number {
    const now = performance.now(); const hp = net.getField(e, Health, "hp"); const rec = this.animalHp.get(e) ?? { hp: hp ?? 0, hitUntil: 0 };
    if (hp !== undefined) { if (hp < rec.hp - 1e-3) rec.hitUntil = now + 250; rec.hp = hp; } this.animalHp.set(e, rec); // ADR-117: animal sounds come from the audio director
    let st = dead || (hp !== undefined && hp <= 0) ? 5 : now < rec.hitUntil ? 4 : an.state === 2 && moving ? 2 : moving ? 1 : petSits(net, e) ? 13 : 0; // ADR-146: Stay -> sit
    if (st === 0 && this.grazes(net, e, an.kind)) st = 9; // ADR-322: graze (mount sheets: tamed mounts, wild horse / donkey / yak)
    this.animalPrev.set(e, st === 5 ? 5 : an.state);
    return st;
  }
  private animalPrev = new Map<Entity, number>();
  /** ADR-322: a standing, unridden mount-sheet animal grazes: when just fed (AnimState Eat / Graze) or on its idle cycle. */
  private grazes(net: World, e: Entity, kind: number): boolean {
    const tamed = net.isRegistered(Mount) && net.has(e, Mount);
    if (!tamed && !MOUNT_SHEET_WILD.has(animalDefs()[kind]?.key ?? "")) return false;
    if (tamed && (net.getField(e, Mount, "riderNetId") ?? 0) !== 0) return false;
    const ga = net.getInto(e, GAnim, this.sAnim); if (ga && (ga.anim === 8 || ga.anim === 9)) return true;
    return idleGrazing(net.tick, this.renderer.tickHz || 20, (entityIndex(e) * 2654435761) >>> 0);
  }
  base = "/"; private camAnimal: Entity | undefined;

  private scales = new Map<Entity, number>();

  /** Owning piece of an attachment: the BuildPiece standing at the same position (attachments copy its Transform). */
  private pieceAt(net: World, e: Entity): Entity | undefined {
    const t = net.get(e, Transform); if (!t) return undefined;
    for (const p of net.query([GPiece, Transform])) { const pt = net.get(p, Transform)!; if (Math.abs(pt.x - t.x) < 1e-3 && Math.abs(pt.y - t.y) < 1e-3 && Math.abs(pt.z - t.z) < 1e-3) return p; }
    return undefined;
  }
  private pieceKeyAt(net: World, e: Entity, defs: ReturnType<typeof gameplayDefs> | undefined): string | undefined {
    const p = this.pieceAt(net, e); return p !== undefined ? defs?.pieces.get(net.get(p, GPiece)!.type)?.key : undefined;
  }
  private siblings(net: World, e: Entity): Entity[] {
    const t = net.get(e, Transform)!; const out: Entity[] = [];
    for (const o of net.query([PieceLink, Transform])) { if (o === e) continue; const ot = net.get(o, Transform)!; if (Math.abs(ot.x - t.x) < 1e-3 && Math.abs(ot.y - t.y) < 1e-3 && Math.abs(ot.z - t.z) < 1e-3) out.push(o); }
    return out;
  }
  private hasLightSibling(net: World, e: Entity): boolean { return this.siblings(net, e).some((o) => net.get(o, Emitter)?.kind === 2); }
  private fuelSibling(net: World, e: Entity): Entity | undefined { return this.siblings(net, e).find((o) => net.has(o, Fuel)); }
  /** Fired pieces show their "unlit" building state while their fire attachment is out. */
  /** ADR-230: clan tint pair for a piece whose art carries a tintmask (else none: an unmasked frame would be multiplied whole). */
  private setPieceTint(ve: Entity, visualId: number, idx: number): boolean {
    const t = clanPieceTintPair(this.registry, visualId, idx); const had = this.pieceTintPairs.get(ve);
    this.pieceTintIdx.set(ve, idx);
    if (!t) { if (had) { this.pieceTintPairs.delete(ve); return true; } return false; }
    if (had && had[0] === t[0] && had[1] === t[1]) return false;
    this.pieceTintPairs.set(ve, t); return true;
  }
  /** ADR-230: repaint / clan change -> retint (staggered every 15 ticks; only a changed index touches VPiece, so static chunks stay cached). */
  private syncPieceTint(net: World, e: Entity, ve: Entity, netPiece?: ReturnType<World["store"]>): void {
    const ei = entityIndex(e);
    if ((net.tick + ei) % 15 !== 0) return;
    let idx: number;
    if (netPiece !== undefined && netPiece.has(ei)) { const ps = netPiece.slot(ei); idx = (netPiece.data.paint as Uint8Array)[ps]! || (netPiece.data.tint as Uint8Array)[ps]!; }
    else { const p = net.get(e, GPiece); if (!p) return; idx = p.paint || p.tint; }
    if ((this.pieceTintIdx.get(ve) ?? 0) === idx) return;
    const vid = this.view.get(ve, VPiece)!.visualId; this.setPieceTint(ve, vid, idx);
    const t = this.pieceTintPairs.get(ve); this.view.set(ve, VPiece, { tint: t ? t[0] : 0 });
  }
  private syncPieceState(net: World, e: Entity, ve: Entity, defs: ReturnType<typeof gameplayDefs> | undefined): void {
    const p0 = net.get(e, GPiece); if (!p0 || !defs) return;
    const pieceDef = defs.pieces.get(p0.type);
    if (pieceDef?.features.shaftHatch) {
      const t = net.get(e, Transform)!;
      const open = this.openHatchTiles.has(lightTileKey(Math.floor(t.x), Math.floor(t.y), 0));
      // ADR-632: a powered-tier hatch carries Power like any tier-5 piece: show the lit / unlit form of the pose
      const powered = net.isRegistered(GPower) && net.has(e, GPower);
      const active = powered && net.getField(e, GPower, "active") === 1;
      const state = open ? (powered && !active ? "open_unlit" : "open") : (powered && !active ? "unlit" : "closed");
      const vis = buildPieceVisual(this.registry, { type: p0.type, ...pieceArt(net, p0.type, p0.rot), tint: p0.tint, paint: p0.paint, damageStage: p0.damageStage, state }, { tier: p0.tier, pieceKey: (typ) => this.pk(defs.pieces.get(typ)?.key), ...pieceVariantOpts(pieceDef.variantNames, p0.variant) });
      this.pieceStates.set(ve, vis.stateIndex);
      if (powered) this.pieceLit.set(ve, active ? 1 : 0);
      return;
    }
    if (pieceDef?.door) { // ADR-314: DoorState lives on the Door attachment (replicated); draw open / closed / breached and swing on change
      const att = resolveAttachment(net, e, AttachKind.Door); const open = att !== undefined ? net.getField(att, DoorState, "open") ?? 0 : 0;
      const vid = this.view.get(ve, VPiece)?.visualId ?? 0;
      const opts = { tier: p0.tier, pieceKey: (typ: number) => this.pk(defs.pieces.get(typ)?.key), ...pieceVariantOpts(pieceDef.variantNames, p0.variant) };
      // ADR-608: motor swing while a powered gate has power. ADR-663: a powered-tier door (it carries Power like every
      // tier-5 piece) also motor-swings while powered, and shows its dark unlit / open_unlit poses while it is not.
      const hasPower = net.isRegistered(GPower) && net.has(e, GPower); const active = hasPower && net.getField(e, GPower, "active") === 1;
      const motor = active && (pieceDef.features.poweredGate !== undefined || p0.tier === 5);
      const st = this.doors.sync(ve, open, () => doorArt(this.registry, pieceDef.key, { type: p0.type, ...pieceArt(net, p0.type, p0.rot), tint: p0.tint, paint: p0.paint, damageStage: p0.damageStage }, opts), vid, motor, hasPower && !active);
      if (st >= 0) this.pieceStates.set(ve, st); else this.pieceStates.delete(ve);
      return;
    }
    if (pieceDef?.features.trap && net.isRegistered(Defense) && net.has(e, Defense)) {
      // ADR-842: bear_trap & spike_trap switch between authored "armed" and "sprung" states from replicated Defense.readyTick
      const sprung = (net.getField(e, Defense, "readyTick") ?? 0) > net.tick;
      const vis = buildPieceVisual(this.registry, { type: p0.type, ...pieceArt(net, p0.type, p0.rot), tint: p0.tint, paint: p0.paint, damageStage: p0.damageStage, state: sprung ? "sprung" : "armed" }, { tier: p0.tier, pieceKey: (typ) => this.pk(defs.pieces.get(typ)?.key), ...pieceVariantOpts(pieceDef.variantNames, p0.variant) });
      this.pieceStates.set(ve, vis.stateIndex);
      return;
    }
    if (pieceDef?.features.floodBarrier) {
      if ((net.tick + entityIndex(e)) % 15 !== 0 && this.pieceStates.has(ve)) return;
      const tr = net.get(e, Transform);
      const bracing = tr !== undefined && sandbagBracingAt(this.lastTiles, Math.floor(tr.x), Math.floor(tr.y));
      // Art pack B: dry art is the piece sprite (`sandbag` / `sandbag_corner`); wet / flood-bracing art is the separate
      // `<piece>_wet` sprite (4-frame loop @ 6 fps). The renderer swaps both to `<key>_<season>` for fall / winter / spring.
      const key = pieceDef.key;
      const dryId = this.sid(key);
      const wetId = bracing ? this.sid(`${key}_wet`) : undefined;
      const want = wetId ?? dryId;
      const cur = this.view.get(ve, VPiece);
      // Pack B v2: wet art rotation is the one whose outer water apron faces the adjacent flood tile,
      // not necessarily the rotation the player placed. Dry art keeps the placed rotation.
      const placedRot = pieceArt(net, p0.type, p0.rot).rot & 3;
      const drawRot = wetId !== undefined && tr !== undefined
        ? sandbagWetRotation(this.lastTiles, Math.floor(tr.x), Math.floor(tr.y), key === "sandbag_corner", placedRot)
        : placedRot;
      if (cur) {
        const rot = (cur.rotation & ~3) | drawRot;
        const patch: { visualId?: number; tint?: number; rotation?: number } = {};
        if (want !== undefined && cur.visualId !== want) { patch.visualId = want; patch.tint = 0; }
        else if (cur.tint === 0x6f8498ff) patch.tint = 0;
        if (cur.rotation !== rot) patch.rotation = rot;
        if (patch.visualId !== undefined || patch.tint !== undefined || patch.rotation !== undefined) this.view.set(ve, VPiece, patch);
      }
      this.pieceStates.set(ve, -1);
      // pieceLit 1 = play the wet sprite's looping idle (per-rotation rows) on the render clock; 0 = static dry art.
      this.pieceLit.set(ve, wetId !== undefined ? 1 : 0);
      return;
    }
    const def = pieceDef as { fired?: boolean } | undefined;
    if (isStorePieceKey(pieceDef?.key)) { // ADR-356: store fill state (StoreFill, mirrored by gameplay.storeFill)
      if ((net.tick + entityIndex(e)) % 15 !== 0 && this.pieceStates.has(ve)) return; // cheap: fill changes are rare
      const level = net.isRegistered(StoreFill) && net.has(e, StoreFill) ? net.getField(e, StoreFill, "level") ?? 0 : 0;
      const p = net.get(e, GPiece)!;
      const vis = buildPieceVisual(this.registry, { type: p.type, ...pieceArt(net, p.type, p.rot), tint: p.tint, paint: p.paint, damageStage: p.damageStage, state: level }, { tier: p0.tier, pieceKey: (typ) => this.pk(defs.pieces.get(typ)?.key), ...pieceVariantOpts(pieceDef?.variantNames, p0.variant) });
      this.pieceStates.set(ve, vis.stateIndex);
      return;
    }
    const hasPower = net.isRegistered(GPower) && net.has(e, GPower); const hasWork = !hasPower && net.isRegistered(GWorking) && net.has(e, GWorking); // ADR-597/598: unpowered machines (drying rack, kilns, coop...) loop `idle` from Working.on
    if (hasPower || hasWork) { // ADR-590: powered pieces play their `idle` loop only while powered AND in use (Power.active), else `unlit`
      if ((net.tick + entityIndex(e)) % 10 !== 0 && this.pieceStates.has(ve)) return; // cheap: active flips at most once per 1 Hz grid solve
      const active = (hasPower ? net.getField(e, GPower, "active") : net.getField(e, GWorking, "on")) === 1; const p = net.get(e, GPiece)!;
      const vis = buildPieceVisual(this.registry, { type: p.type, ...pieceArt(net, p.type, p.rot), tint: p.tint, paint: p.paint, damageStage: p.damageStage, state: active ? "idle" : "unlit" }, { tier: p0.tier, pieceKey: (t) => this.pk(defs.pieces.get(t)?.key), ...pieceVariantOpts(pieceDef?.variantNames, p.variant) });
      this.pieceStates.set(ve, vis.stateIndex); this.pieceLit.set(ve, active ? 1 : 0); // FireState.Lit = idle loop, no hearth particles
      return;
    }
    if (!def?.fired) return;
    if ((net.tick + entityIndex(e)) % 15 !== 0 && this.pieceStates.has(ve)) return; // cheap: lit flips are rare
    const fire = this.siblings(net, e).find((o) => net.has(o, Fuel)); const lit = fire !== undefined && net.get(fire, Fuel)!.lit === 1;
    const p = net.get(e, GPiece)!;
    const vis = buildPieceVisual(this.registry, { type: p.type, ...pieceArt(net, p.type, p.rot), tint: p.tint, paint: p.paint, state: lit ? "idle" : "unlit" }, { pieceKey: (t) => this.pk(defs?.pieces.get(t)?.key), ...pieceVariantOpts(defs?.pieces.get(p.type)?.variantNames, p.variant) });
    this.pieceStates.set(ve, vis.stateIndex);
    const fs = pieceFireState(defs?.pieces.get(p.type)?.key, lit); this.pieceLit.set(ve, fs);
    if (fs === 2) this.litHearths.set(ve, fs); else this.litHearths.delete(ve);
  }
  /** ADR-119: autotile variant for the replicated mask, else the plain surface tile (with sprite_fallbacks). */
  private roadSprite(surface: number, mask: number): (ResolvedSprite & { id: number }) | undefined {
    const [m, base] = roadSpriteKeys(surfaceDef(surface)?.key, mask); const exact = this.sid(m);
    return exact !== undefined ? { key: m, id: exact, scale: 1, tint: 0 } as ResolvedSprite & { id: number } : this.rs(base);
  }
  private fireFrame(sid: number, lit: boolean): number {
    let names: string[] = []; try { names = this.registry.sprite(sid).animList.map((a) => a.name ?? ""); } catch { /* unknown sprite */ }
    return stationFireFrame(names, lit);
  }
  private signFrame(sid: number, rot: number): number {
    let names: string[] = []; try { names = this.registry.sprite(sid).animList.map((a) => a.name ?? ""); } catch { /* unknown sprite */ }
    return signFrameId(names, rot);
  }
  private baseScale(ve: Entity): number { return this.scales.get(ve) ?? 1; }

  /** ADR-170: vehicles were never drawn in the client (render's VehicleView had no caller). Mirror every net Vehicle as a
   * VehicleSnapshot (key = NetId) into VehicleView, which owns the segment sprites + headlight lights in the view World. */
  private vehicleView: VehicleView | undefined; private vehAt = 0;
  /** ADR-825: track camera iso-px velocity so IsoCamera.panMoving uses sub-pixel center during motion and re-snaps when settled. */
  private lastTileGen = -1;
  private prevCamX = NaN; private prevCamY = NaN; private camPanSettleAt = 0;
  readonly vehicleSnaps: VehicleSnapshot[] = [];
  /** ADR-319 rider gait per rider view entity (anim chain ride_idle / ride_walk / ride_gallop). */
  private rideOf = new Map<number, 0 | 1 | 2>();
  /** ADR-322: rider ve -> swim clip (px above the seat pivot); mount -> {act, tick it began} (rider own clock). */
  private riderClipOf = new Map<number, number>(); /** ADR-518: vehicle rider view entity -> window clip */ private riderWinOf = new Map<number, { bottom: number; top: number; glass?: { lo: number; hi: number; vehicle: number } }>(); private mountAct = new Map<Entity, { act: MountAct; at: number }>();
  /** ADR-319 / ADR-320 view-only layers of a mount: saddle overlay and (while ridden) the fore layer drawn over the rider. ADR-361: the harness overlay, one step below the saddle. */
  private mountLayers = new Map<Entity, { harness?: Entity; saddle?: Entity; fore?: Entity }>();
  /**
   * ADR-319 / ADR-320 mounts on every peer, from replicated Mount / Riding:
   * - a tamed mount switches to its true-scale `mount_<art>` sheet (taming happens after the view entity exists);
   * - the mount takes the rider's (predicted or interpolated) pose, so it never slides under them; gait idle / walk / gallop
   *   from Riding.speed, and the rider's ride_<gait> restarts on the same tick so both play frame-locked (1:1 frames, same fps);
   * - the rider sits at the mount frame's `seat` anchor (the doll's own ride_* seat socket lands there, see sprites.ts);
   * - draw order mount -> saddle `mount_saddle_<art>_<tier>` -> rider -> `mount_<art>_fore`, by screen-neutral depth shifts.
   */
  private syncMounts(net: World): void {
    const v = this.view; const riders = new Set<number>();
    if (net.isRegistered(Mount)) {
      const q = (this.renderer.iso.view ?? 0) & 3; const live = new Set<Entity>();
      for (const m of net.query([Mount])) {
        const mve = this.map.get(m); if (mve === undefined || !v.has(mve, Transform)) continue; live.add(m);
        const mm = net.get(m, Mount)!; const sp = mm.species;
        const want = this.rs(mountSpriteKeyOf(sp)); const cur = v.get(mve, Sprite);
        if (want && cur && cur.spriteId !== want.id && !net.has(m, Dead)) { v.set(mve, Sprite, { spriteId: want.id, scale: want.scale, tint: want.tint }); this.scales.set(mve, want.scale); }
        const rider = mm.riderNetId ? netIdEntity(net, mm.riderNetId) : undefined;
        const rve = rider !== undefined && net.has(rider, Riding) ? this.map.get(rider) : undefined;
        const L = this.mountLayers.get(m) ?? {}; this.mountLayers.set(m, L);
        // ADR-322: the mount's action (hit / graze / moose swim; death = the rider is off) from its view anim state
        const mst = v.getField(mve, VAnim, "state") ?? 0; const act = mountActOf(mst, this.spriteHasAnim(mve, "swim"));
        if (act) { const was = this.mountAct.get(m); if (!was || was.act !== act) this.mountAct.set(m, { act, at: v.tick }); } else this.mountAct.delete(m);
        if (rider !== undefined && rve !== undefined && v.has(rve, Transform) && act !== "death" && !net.has(m, Dead)) {
          const t = v.get(rve, Transform)!, p = v.get(rve, PrevTransform);
          v.set(mve, Transform, { x: t.x, y: t.y, z: t.z, facing: t.facing }); if (p && v.has(mve, PrevTransform)) v.set(mve, PrevTransform, { x: p.x, y: p.y, z: p.z, facing: p.facing });
          const gait = mountGait(net.getField(rider, Riding, "speed") ?? 0, sp);
          if (v.has(mve, VAnim) && !act) { const st = v.getField(mve, VAnim, "state") ?? 0; if (st !== gait && st <= 2) v.set(mve, VAnim, { state: gait, startTick: v.tick }); }
          // gaits: rider frame fi = mount frame fi (same start tick, same fps); actions: ride_idle on the rider's own clock
          const rs = riderStartTick(act, v.getField(mve, VAnim, "startTick") ?? v.tick, this.mountAct.get(m)?.at ?? v.tick);
          if (v.has(rve, VAnim) && (v.getField(rve, VAnim, "state") !== 13 || v.getField(rve, VAnim, "startTick") !== rs)) v.set(rve, VAnim, { state: 13, startTick: rs });
          this.rideOf.set(rve, act ? 0 : gait); riders.add(rve); this.driverVe.add(rve); this.movingVe.delete(rve);
          const an = this.mountAnchors(mve, act ?? MOUNT_GAIT_ANIM[gait], q);
          if (act === "swim" && an?.seat && an.water) this.riderClipOf.set(rve, swimClipPx(an.seat.y, an.water.y)); else this.riderClipOf.delete(rve);
          const pose = riderPose(sp, an?.seat, q);
          v.set(rve, Transform, { x: t.x + pose.dx, y: t.y + pose.dy, z: t.z + pose.dz }); if (p) v.set(rve, PrevTransform, { x: p.x + pose.dx, y: p.y + pose.dy, z: p.z + pose.dz });
          const fore = this.layerOn(mve, L.fore, mountForeKey(sp), LAYER_KEY.fore, q); if (fore !== undefined) L.fore = fore; else delete L.fore;
        } else if (L.fore !== undefined) { v.destroy(L.fore); delete L.fore; }
        const sad = this.layerOn(mve, L.saddle, mm.saddle ? saddleOverlayKey(mm.saddle, sp) : "", LAYER_KEY.saddle, q); if (sad !== undefined) L.saddle = sad; else delete L.saddle;
        // ADR-361: the harness overlay, exactly while MountHarness is present (drops with the mount's death loot).
        const har = this.layerOn(mve, L.harness, isHarnessed(net, m) ? harnessOverlayKey(sp) : "", LAYER_KEY.harness, q); if (har !== undefined) L.harness = har; else delete L.harness;
      }
      for (const [m, L] of this.mountLayers) if (!live.has(m)) { if (L.harness !== undefined) v.destroy(L.harness); if (L.saddle !== undefined) v.destroy(L.saddle); if (L.fore !== undefined) v.destroy(L.fore); this.mountLayers.delete(m); }
    }
    for (const ve of this.rideOf.keys()) if (!riders.has(ve)) this.rideOf.delete(ve);
    for (const ve of this.riderClipOf.keys()) if (!riders.has(ve)) this.riderClipOf.delete(ve);
    for (const m of this.mountAct.keys()) if (!net.isAlive(m)) this.mountAct.delete(m);
  }
  /** True when the sprite on view entity `ve` has an animation named `anim`. */
  private spriteHasAnim(ve: Entity, anim: string): boolean {
    const sp = this.view.get(ve, Sprite); if (!sp) return false;
    try { return this.registry.sprite(sp.spriteId).animations.has(anim); } catch { return false; }
  }
  /** Creates / updates / removes one overlay layer (`key` sprite) on mount view entity `mve`, `k` sort steps above it. */
  private layerOn(mve: Entity, ve: Entity | undefined, key: string, k: number, q: number): Entity | undefined {
    const v = this.view; const r = key ? this.rs(key) : undefined;
    if (!r) { if (ve !== undefined) v.destroy(ve); return undefined; }
    const t = v.get(mve, Transform)!, p = v.get(mve, PrevTransform) ?? t; const a = v.get(mve, VAnim); const sh = screenNeutralShift(k, q);
    if (ve === undefined) { ve = v.create(); v.add(ve, Transform, { x: 0, y: 0, z: 0, facing: 0 }).add(ve, PrevTransform, { x: 0, y: 0, z: 0, facing: 0 }).add(ve, Sprite, { spriteId: r.id, frameId: 0, flags: 0, scale: r.scale, tint: r.tint }).add(ve, VAnim, { state: 0, startTick: 0 }); }
    else if (v.getField(ve, Sprite, "spriteId") !== r.id) v.set(ve, Sprite, { spriteId: r.id, scale: r.scale, tint: r.tint });
    v.set(ve, Transform, { x: t.x + sh.dx, y: t.y + sh.dy, z: t.z + sh.dz, facing: t.facing }); v.set(ve, PrevTransform, { x: p.x + sh.dx, y: p.y + sh.dy, z: p.z + sh.dz, facing: p.facing });
    if (a && (v.getField(ve, VAnim, "state") !== a.state || v.getField(ve, VAnim, "startTick") !== a.startTick)) v.set(ve, VAnim, { state: a.state, startTick: a.startTick });
    return ve;
  }
  /** Current frame's `seat` (and moose swim `water`) anchors of a mount sheet's `anim` (gait or ADR-322 action), 1x px from
   *  the pivot; undefined = no anchor (table seat height). Non-looping anims (death) hold their last frame. */
  private mountAnchors(mve: Entity, anim: string, q: number): { seat?: { x: number; y: number }; water?: { x: number; y: number } } | undefined {
    const v = this.view; const sp = v.get(mve, Sprite); const a = v.get(mve, VAnim); if (!sp) return undefined;
    try {
      const def = this.registry.sprite(sp.spriteId).animations.get(anim); if (!def) return undefined;
      const n = def.frames.length || 1; const hz = this.renderer.tickHz || 20; const raw = Math.floor(((v.tick - (a?.startTick ?? 0)) / hz) * (def.fps || 1));
      const i = def.loop === false ? Math.min(Math.max(0, raw), n - 1) : ((raw % n) + n) % n;
      const facing = (v.getField(mve, Transform, "facing") ?? 0) + q * (Math.PI / 2); const dirs = def.directions ?? 8;
      const an = this.registry.dirFrameAnchors(sp.spriteId, anim, i * dirs + AssetRegistryClass.directionIndex(facing, dirs)); const k = sp.scale || 1;
      const seat = an?.["seat"], water = an?.["water"];
      return { ...(seat ? { seat: { x: seat.x * k, y: seat.y * k } } : {}), ...(water ? { water: { x: water.x * k, y: water.y * k } } : {}) };
    } catch { return undefined; }
  }
  /** ADR-520: off-screen vehicles (VEH_VIEW_MARGIN iso px past the edges) don't touch their streamed page, so the
   *  LRU hands the slots to the vehicles on screen (was: every vehicle in the loaded world requested its page each frame). */
  private vehInView(): (x: number, y: number) => boolean {
    const r = this.renderer.camera.visibleRect(VEH_VIEW_MARGIN); const iso = this.renderer.iso;
    return (x, y) => { const p = worldToScreen(x, y, 0, iso); return p.sx >= r.x0 && p.sx <= r.x1 && p.sy >= r.y0 && p.sy <= r.y1; };
  }
  private syncVehicles(net: World, player: Entity | undefined, ground: (x: number, y: number, z: number) => number, frac: number | undefined, alpha = 1): void {
    if (!net.isRegistered(GVehicle)) return;
    const list = this.vehicleSnaps; list.length = 0;
    for (const e of net.query([GVehicle, Transform])) {
      const d = vehicleDefOf(net, e); if (!d) continue;
      const t = net.get(e, Transform)!, vh = net.get(e, GVehicle)!; const key = netIdOf(net, e) ?? entityIndex(e) + 1;
      // ADR-825: interpolate vehicle transform at render alpha so VehicleView and rider seats stay locked smoothly every frame.
      const hasPrev = net.isRegistered(PrevTransform) && net.has(e, PrevTransform);
      const pt = hasPrev ? net.get(e, PrevTransform)! : t;
      const vx = pt.x + (t.x - pt.x) * alpha, vy = pt.y + (t.y - pt.y) * alpha, vz = pt.z + (t.z - pt.z) * alpha;
      const heading = hasPrev ? lerpAngle(pt.facing, vh.heading, alpha) : vh.heading;
      const seats = net.has(e, VehicleSeats) ? Array.from((net.get(e, VehicleSeats) as unknown as { occupant: ArrayLike<number> }).occupant) : undefined;
      const parent = net.has(e, Hitch) ? net.getField(e, Hitch, "parentNetId") ?? 0 : 0;
      const state = net.has(e, VehicleState) ? net.getField(e, VehicleState, "flags") ?? 0 : undefined;
      list.push({ key, def: d as unknown as VehicleRenderDef, x: vx, y: vy, z: ground(vx, vy, vz), heading, drift: vh.drift, speed: vh.speed, paint: (vh as { paint?: number }).paint ?? 0,
        ...(seats ? { occupants: seats } : {}), ...(parent ? { parent } : {}), ...(state !== undefined ? { state } : {}) });
    }
    if (!list.length && !this.vehicleView) return;
    // ADR-519: only the WebGL2 AtlasManager streams vehicle pages; the Canvas2D fallback's atlas has no retainSprite (every
    // frame with a vehicle threw "retainSprite is not a function" there) and draws Art straight from the loaded images
    const pages = this.renderer.atlas as unknown as { retainSprite?: unknown } | undefined;
    this.vehicleView ??= new VehicleView(this.view, this.registry, { art: true, ...(typeof pages?.retainSprite === "function" ? { pages: pages as never } : {}) });
    const now = performance.now(), dt = this.vehAt ? Math.min(0.25, (now - this.vehAt) / 1000) : 0; this.vehAt = now;
    const f = frac ?? 0.5, darkness = Math.max(0, Math.min(1, Math.cos(f * 2 * Math.PI) * 1.6 + 0.2));
    // ADR-360: the placements are the riders' seats — the sim snaps a rider to the vehicle centre, so without
    // this a driver renders in the middle of the wagon instead of on its bench. Same path for motor and drawn.
    applyVehicleRiderPlacements(net, this.view, this.map, this.vehicleView.sync(list, dt, { darkness, lowEnd: this.renderer.capabilities.lowEnd, ...(player !== undefined ? { localVehicle: localPlayerVehicle(net, player) } : {}), riderShadows: false, view: this.renderer.iso.view ?? 0, inView: this.vehInView() }), this.riderWinOf);
  }
  /**
   * ADR-799: what a regrow marker draws right now — the ADR-134 stump, a growing young
   * tree, or nothing — derived from the marker's replicated timestamps only (stumps.ts),
   * so the view is identical whether you watched it regrow or returned later. classify()
   * resolves it at creation; the per-frame sync re-resolves it as the stage turns.
   * Only tree kinds stage past the stump: a species with a farming sapling draws that
   * sapling's first stage; the rest (generic `tree`, `resin_tree` — the ResourceNode
   * branch's "tall" sprite-key test) draw their own sprite. Both scale up across the
   * window and reach full size as the real node/sapling replaces the marker (no pop).
   * Other kinds (bushes, grass, rocks) keep the ADR-134 behaviour: stump, then nothing.
   */
  private regrowVisual(net: World, e: Entity, defs: ReturnType<typeof gameplayDefs> | undefined, h: number): { sprite: number; scale: number; tint?: number; flags: number; shadow: number } | undefined {
    const g = net.get(e, NodeRegrow)!;
    const stage = regrowStageAt(g.stumpUntilTick, g.respawnAtTick, net.tick);
    if (stage === "hidden") return undefined;
    const def = defs?.resources.get(g.kind);
    if (stage === "stump") { // ADR-134: <species>_tree_stump, else tree_stump
      const sk = stumpKeys(def?.spriteKey); const r = this.rs(sk[0]) ?? this.rs(sk[1]); if (!r) return undefined;
      return { sprite: r.id, scale: r.scale, ...(r.tint ? { tint: r.tint } : {}), flags: h & 1 ? SpriteFlag.FlipX : 0, shadow: 0.6 };
    }
    const grow = regrowGrowScale(regrowProgress(g.stumpUntilTick, g.respawnAtTick, net.tick));
    const sapling = def ? wildSaplingKind(def.key) : 0;
    if (sapling > 0) {
      const r = this.rs(cropSpriteKey(sapling, 0)); if (!r) return undefined;
      return { sprite: r.id, scale: r.scale * grow, ...(r.tint ? { tint: r.tint } : {}), flags: (h & 1 ? SpriteFlag.FlipX : 0) | SpriteFlag.Sway, shadow: 0.5 };
    }
    const key = def?.spriteKey; const tall = key === "tree" || !!key?.startsWith("tree_") || !!key?.endsWith("_tree");
    if (!tall) return undefined;
    const r = this.rs(key); if (!r) return undefined;
    return { sprite: r.id, scale: r.scale * 1.1 * grow, ...(r.tint ? { tint: r.tint } : {}), flags: (h & 1 ? SpriteFlag.FlipX : 0) | SpriteFlag.Sway, shadow: 0.9 };
  }
  private classify(net: World, e: Entity, defs: ReturnType<typeof gameplayDefs> | undefined, own: boolean): Spec | undefined {
    const h = (entityIndex(e) * 2654435761) >>> 0;
    if (net.isRegistered(GVehicle) && net.has(e, GVehicle)) return undefined; // ADR-170: drawn by VehicleView (syncVehicles)
    // characters: own player (Survival is owner-only) + other players and human bots (PlayerId / Appearance / Health+AnimState)
    if (net.has(e, Animal)) {
      const a = net.get(e, Animal)!;
      const k = animalDefs()[a.kind];
      // ADR-319: a tamed mount draws on its dedicated true-scale sheet (mount_<art>, scale 1); wild animals keep their own sheet
      const mk = net.isRegistered(Mount) && net.has(e, Mount) ? this.rs(mountSpriteKeyOf(net.getField(e, Mount, "species") ?? 0)) : undefined;
      const r = mk ?? this.rs(k?.spriteKey);
      if (r) {
        // ADR-485: live-art draw scale — only when the resolved art IS the species' own key (real art)
        // and it is not a mount sheet (mounts are already true-scale). A fallback resolution already
        // carries its own corrected scale from sprite_fallbacks.json, so it must not be multiplied again.
        const live = !mk && r.key === k?.spriteKey ? animalDrawScale(k?.key) : 1;
        // ADR-496: a rare old animal draws larger — the same sprite, scaled. Only real-art species
        // can be old (the sim never marks a fallback species), and mounts are never old either.
        const old = !mk && a.old === 1 ? (k?.oldScaleMul ?? 1) : 1;
        const sc = r.scale * live * old;
        return { sprite: r.id, animated: true, shadow: 0.8, ...(r.tint ? { tint: r.tint } : {}), ...(sc !== 1 ? { scale: sc, onCreate: sc } : {}) };
      }
      const ph = this.sid(`animal_${k?.key ?? ""}`) ?? this.sid("player"); // species key fallback; base sprite only if the pack lacks animal art
      return ph === undefined ? undefined : { sprite: ph, animated: true, shadow: 0.6, ...(this.sid(`animal_${k?.key ?? ""}`) === undefined ? { scale: 0.55, onCreate: 0.55 } : {}) };
    }
    if (net.has(e, Survival) || (!net.has(e, Zombie) && (net.has(e, PlayerId) || net.has(e, Appearance) || (net.has(e, Health) && net.has(e, GAnim))))) {
      const s = this.sid(own ? "player" : PLAYER_KEYS[h % PLAYER_KEYS.length]) ?? this.sid("player");
      return s === undefined ? undefined : { sprite: s, animated: true, shadow: 1, character: true };
    }
    if (net.has(e, Zombie)) {
      const z = net.get(e, Zombie)!; const key = defs?.zombies.get(z.kind)?.spriteKey;
      const s = this.sid(key) ?? this.sid("zombie_walker");
      return s === undefined ? undefined : { sprite: s, animated: true, shadow: 1, frame: z.variant };
    }
    if (net.has(e, LootBag)) { // ADR-166: death bags / zombie+animal loot / supply crates were never given a sprite (label only)
      const r = this.rs(LOOT_BAG_SPRITE); if (!r) return undefined;
      return { sprite: r.id, frame: 0, shadow: 0.6, noOcclude: true, flags: h & 1 ? SpriteFlag.FlipX : 0, ...(r.tint ? { tint: r.tint } : {}), ...(r.scale !== 1 ? { scale: r.scale, onCreate: r.scale } : {}) };
    }
    if (net.has(e, LiveExplosive)) {
      const lx = net.get(e, LiveExplosive)!;
      const def = defs?.items.get(lx.item);
      const ex = def?.explosive;
      const armed = def ? this.rs(`${def.key}_armed`) : undefined;
      const r = armed ?? (def ? this.rs(def.spriteKey) : undefined) ?? this.rs(LOOT_BAG_SPRITE);
      if (!r) return undefined;
      const fam = def?.family ?? "";
      const isPlaced = ex?.mode === "proximity" || ex?.mode === "remote";
      const light = isPlaced
        ? { r: 1.0, g: 0.22, b: 0.16, radius: 1.6, intensity: 0.55, flicker: 0.45 }
        : fam === "emp"
          ? { r: 0.35, g: 0.85, b: 1.0, radius: 1.8, intensity: 0.6, flicker: 0.35 }
          : { r: 1.0, g: 0.62, b: 0.22, radius: 1.8, intensity: 0.65, flicker: 0.4 };
      const scale = (r.scale !== 1 ? r.scale : 1) * (armed ? 1 : isPlaced ? 0.52 : 0.46);
      const tint = armed ? r.tint : (r.tint ?? (fam === "emp" ? 0x58d4ff : fam === "smoke" ? 0xa8b0b8 : fam === "flashbang" ? 0xf6f0c8 : fam === "mine" ? 0x808c78 : fam === "charge" ? 0xd88858 : 0xe86838));
      return { sprite: r.id, frame: 0, animated: !!armed, shadow: 0.4, noOcclude: true, ...(tint ? { tint } : {}), scale, onCreate: scale, light };
    }
    if (net.has(e, NodeRegrow)) { // ADR-134 stump, then the ADR-799 growing stage; resolved per stage by regrowVisual
      const vis = this.regrowVisual(net, e, defs, h); if (!vis) return undefined;
      return { sprite: vis.sprite, flags: vis.flags, scale: vis.scale, shadow: vis.shadow, onCreate: vis.scale, ...(vis.tint ? { tint: vis.tint } : {}) };
    }
    if (net.has(e, ResourceNode)) {
      const n = net.get(e, ResourceNode)!; const key = defs?.resources.get(n.kind)?.spriteKey;
      const r = this.rs(key); if (!r) return undefined; const s = r.id;
      const tall = key === "tree" || !!key?.startsWith("tree_") || !!key?.endsWith("_tree"); // ADR-110 species: <x>_tree
      const sways = tall || !!key?.endsWith("_bush") || !!key?.startsWith("plant_");
      const nightGlow = key === "prop_mush_glowing" ? SpriteFlag.Cutaway : 0; // ADR-874: night-only emissive mask (birch_hollow_props_emissive)
      const scale = (tall ? 1.1 + (h % 50) / 100 : 1) * r.scale;
      return { sprite: s, ...(r.tint ? { tint: r.tint } : {}), flags: (h & 1 ? SpriteFlag.FlipX : 0) | (sways ? SpriteFlag.Sway : 0) | nightGlow, scale, shadow: 0.9, occluder: !!tall, onCreate: scale };
    }
    if (net.has(e, Road)) { // ADR-119: flat road_<surface>_m<mask> autotile -> road_<surface> -> sprite_fallbacks chain
      const r0 = net.get(e, Road)!; const r = this.roadSprite(r0.surface, r0.mask); if (!r) return undefined;
      return { sprite: r.id, flags: ROAD_FLAGS, ...(r.tint ? { tint: r.tint } : {}), ...(r.scale !== 1 ? { scale: r.scale, onCreate: r.scale } : {}) };
    }
    if (net.has(e, Sign)) { // ADR-120: the sign post art at its facing (idle / idle_r1..r3); its text is a DOM world label (world-labels.ts)
      const s0 = net.get(e, Sign)!; const r = this.rs(signDef(s0.kind)?.key ?? "sign_wooden_post");
      return r ? { sprite: r.id, frame: this.signFrame(r.id, s0.rot), shadow: 0.6, ...(r.tint ? { tint: r.tint } : {}), ...(r.scale !== 1 ? { scale: r.scale, onCreate: r.scale } : {}) } : undefined;
    }
    if (net.has(e, Crop)) { // ADR-110: farm_soil / crop_<plant>_<stage> / sapling_<tree|bush>_<stage> (stage synced per frame)
      const c = net.get(e, Crop)!; const r = this.rs(cropSpriteKey(c.kind, c.stage)); if (!r) return undefined;
      return { sprite: r.id, scale: r.scale, onCreate: r.scale, ...(r.tint ? { tint: r.tint } : {}), flags: (h & 1 ? SpriteFlag.FlipX : 0) | (c.kind > 0 ? SpriteFlag.Sway : 0), shadow: c.kind > 0 ? 0.5 : 0 };
    }
    // Piece attachments (fire/fuel, light, door, storage) share the piece's position: no sprite of their own, but a
    // light Emitter (kind 2) or a fired attachment becomes a renderer light keyed by the owning piece.
    if (net.has(e, PieceLink)) {
      const key = this.pieceKeyAt(net, e, defs);
      const em = net.get(e, Emitter);
      const isLight = em?.kind === 2 || (net.has(e, Fuel) && !this.hasLightSibling(net, e));
      const base = isLight ? this.lights.get(key) ?? (key && POWERED_TIER_KEYS.has(key) ? this.lights.get("powered_tier") : undefined) ?? this.lights.get("campfire") : undefined; // ADR-593
      const spec = base ? LightTable.withRadius(base, em?.kind === 2 ? em.radius : undefined) : undefined; // ADR-216: draw the gameplay light radius
      return spec ? { light: spec, ...(em?.kind === 2 ? { fuelOf: this.fuelSibling(net, e) } : {}) } : undefined;
    }
    if (isFreeStandingStation(net.has(e, CraftingStation), net.has(e, GPiece))) { // free-standing station (spawnStation): bonfire sprite + light following Fuel.lit
      const camp = net.getField(e, CraftingStation, "kind") === StationKind.Campfire ? this.rs("campfire") : undefined; // ADR-227: campfire stations draw the campfire fallback (bonfire art scaled)
      const s = camp?.id ?? this.sid("bonfire") ?? this.sid("campfire_lit") ?? this.sid("fx_fire"); if (s === undefined) return undefined;
      const fired = net.has(e, Fuel); const bf = fired ? this.lights.get("bonfire") : undefined;
      const spec = bf ? LightTable.withRadius(bf, STATION_LIGHT_RADIUS[net.getField(e, CraftingStation, "kind") ?? 0]) : undefined; // ADR-216: = gameplay light grid
      return { sprite: s, frame: fired ? this.fireFrame(s, (net.getField(e, Fuel, "lit") ?? 0) !== 0) : 0, ...(camp && camp.scale !== 1 ? { scale: camp.scale } : {}), shadow: 0.6, fuel: fired, noOcclude: true, ...(spec ? { light: spec } : {}) };
    }
    if (net.has(e, GPiece) && defs) {
      const p = net.get(e, GPiece)!; const def = defs.pieces.get(p.type);
      let vis = buildPieceVisual(this.registry, { type: p.type, ...pieceArt(net, p.type, p.rot), tint: p.tint, paint: p.paint, damageStage: p.damageStage }, { tier: p.tier, pieceKey: (t) => this.pk(defs.pieces.get(t)?.key), ...pieceVariantOpts(def?.variantNames, p.variant) });
      const si = !vis.visualId && def?.roof ? this.roofStandIn(def.key, quarterTurn(p.rot), p.tier) : undefined; // ADR-400: rfx-only roof forms
      if (si) vis = buildPieceVisual(this.registry, { type: p.type, rot: si.row, tint: p.tint, paint: p.paint, damageStage: p.damageStage }, { pieceKey: () => si.pieceKey, variant: si.variant });
      if (!vis.visualId) return undefined;
      const lh = (defs as unknown as { building?: { levelHeight?: number } }).building?.levelHeight ?? 1;
      const z = net.get(e, Transform)!.z; const level = Math.max(0, Math.round(z / (lh || 1)));
      return { pieceVisual: vis.visualId, variant: p.variant, rot: vis.rotation | pieceRotFlags(def) | (LOW_PROP_PIECES.has(def?.key ?? "") ? ROT_NO_OCCLUDE : 0), tint: clanPieceTint(this.registry, vis), tintIndex: vis.tintIndex, damage: vis.damageStage, level, layer: vis.layer, pieceKey: def?.key, ...(def?.roof ? { roofRot: vis.rotation, roofTier: p.tier } : {}) };
    }
    // emissive sprites (e.g. glow mushrooms) carry a light when the table knows their key
    return undefined;
  }
}

/** gameplay Placement.Tri (4) and the vertex-snapped Free (3) corner walls (ADR-104): drawn at the exact Transform x/y
 *  (centroid / vertex), not the floored tile. Other Free pieces keep the tile-centre pivot. */
/** ADR-152: low ground props never auto-fade as occluders (their frame is far taller than the art). */
/** ADR-166: every LootBag entity (death bag, zombie/animal loot, supply crate) draws this pack sprite. */
export const LOOT_BAG_SPRITE = "death_bag";
export const LOW_PROP_PIECES: ReadonlySet<string> = new Set(["campfire"]);

/** rot/rotSteps for buildPieceVisual: triangles (12 steps of 30°) map exactly onto an art row (pieceArtRow), no quarter-turn snap. */
/** ADR-174: art rot of a placed piece (off-grid free pieces carry FINE_ROT; their 15° step maps to the nearest art row). */
const pieceArt = (net: World, type: number, rot: number): { rot: number; rotSteps: number } => { const def = gameplayDefs(net).pieces.get(type); if (!def) return artRot(rot, rotationSteps(net, type)); const r = rotParts(def, rot); return artRot(r.rot, r.steps); };
const artRot = (rot: number, steps: number): { rot: number; rotSteps: number } => (steps === 12 ? { rot: pieceArtRow(rot, 12), rotSteps: 4 } : { rot, rotSteps: steps });

interface Spec {
  sprite?: number; frame?: number; flags?: number; scale?: number; shadow?: number; occluder?: boolean; /** ADR-152: explicit Occluder{fade:1} so a short prop never auto-fades */ noOcclude?: boolean; animated?: boolean; character?: boolean; fuel?: boolean;
  light?: { r: number; g: number; b: number; radius: number; intensity: number; flicker: number };
  pieceVisual?: number; /** ADR-397: roof piece (quarter turn, tier) -> continuous-roof picks */ roofRot?: number; roofTier?: number; /** ADR-230: effective clan tint index (paint || tint) */ tintIndex?: number; variant?: number; rot?: number; onCreate?: number; tint?: number; damage?: number; level?: number; layer?: number; pieceKey?: string | undefined;
  /** light gated by this sibling's Fuel.lit (light attachment of a fired piece) */ fuelOf?: Entity | undefined;
}

/** Art's sfx_animal_<species> (2 variants, ogg); silently skipped if audio is unavailable or blocked before a user gesture. */

/** `<art>/manifests.index.json` (written by vite.config.ts with only the served fragments) or MANIFEST_INDEX (manifest-index.ts). */
async function loadMergedManifest(art: string): Promise<ReturnType<typeof loadManifest> & { deferredWearShards: ManifestShardRef[]; wearIO: WearShardIO }> {
  const get = async (u: string): Promise<unknown> => { try { const r = await assetFetch(u); return r.ok ? await r.json() : undefined; } catch { return undefined; } };
  let idx = (await get(art + "manifests.index.json")) as { fragments?: ManifestFragmentRef[]; gz?: boolean } | undefined;
  // ADR-406: the index is a single point of failure for the whole manifest load — if it 404s (a stale
  // 404 in the browser HTTP cache / CDN edge, the same stuck-cache class as the top shard), the loader
  // falls back to plain-JSON fragment loads and every gz-only fragment 404s. One retry against a
  // cache-busting URL (a fresh key at every layer) before falling back to MANIFEST_INDEX; if the index
  // genuinely does not exist the busted fetch 404s too and the fallback proceeds exactly as before.
  idx ??= (await get(cacheBustUrl(art + "manifests.index.json"))) as { fragments?: ManifestFragmentRef[]; gz?: boolean } | undefined;
  // ADR-394: a built dist ships the fragments, shards and ids.lock as `.json.gz` (the dev server serves plain JSON)
  // ADR-405: no `.catch(() => undefined)` here: assetJsonGz returns undefined ONLY for a genuinely missing file
  // (a 404 on every attempt); a fetch/gunzip/parse failure throws with its cause, so the boot error names the
  // real failure instead of every failure surfacing as "manifest shard missing". Optional fragments still skip
  // when missing; a real failure fails the boot (and the safe-retry reload) loudly rather than silently booting
  // without the fragment. Prefetch (prefetch-art.ts) keeps its best-effort catch.
  const getManifest = idx?.gz ? assetJsonGz : get;
  // ADR-406: shards of a v2 index (and required fragments) are REQUIRED — load them through a loader that
  // throws with the cause (URL, HTTP 404, attempts) instead of returning undefined, so a genuinely missing
  // shard reads as a 404 after a cache-busting retry, never as "manifest shard missing".
  const getManifestRequired = idx?.gz ? (u: string) => assetJsonGz(u, { required: true }) : undefined;
  const charArt = parseCharArt(new URLSearchParams(globalThis.location?.search ?? "").get("charArt"), (() => { try { return globalThis.localStorage?.getItem("charArt"); } catch { return null; } })());
  const list = withCharArtFragment(idx?.fragments?.length ? idx.fragments : MANIFEST_INDEX, charArt); // ADR-240: v2 sample only with charArt
  // ADR-248: shared with the dedicated server (@engine/assets loadMergedManifestWith); atlas paths become absolute per
  // fragment, so sourcesFromManifest (pack base) loads each PNG from its one source.
  // ADR-555: the boot manifest excludes the wear shards (deferWear) — loadMergedManifestWith returns them as
  // deferredWearShards for IsoView.ensureWearShards; ADR-549's parallel fragment fetch is unchanged.
  const { result, collisions, warnings, deferredWearShards } = await loadMergedManifestWith(list, { get: getManifest, getRequired: getManifestRequired, artUrl: new URL(art, location.href).href, excludeWearShards: true });
  if (collisions.length) console.info(`[view] manifest: ${collisions.length} duplicate keys kept from the first fragment (${collisions.slice(0, 5).map((c) => `${c.section}.${c.key}`).join(", ")}...)`);
  for (const w of warnings) if (!/ defined in /.test(w)) console.warn(`[view] manifest: ${w}`);
  return { ...result, deferredWearShards, wearIO: { get: getManifest, getRequired: getManifestRequired, artUrl: new URL(art, location.href).href, lock: result.lock } };
}

/** Daylight for the black-frame self-check; renderers without a `lighting` state (Canvas2D) count as night (check skipped). */
export function daylightOf(r: { lighting?: { daylight?: number } | undefined }): number { return r.lighting?.daylight ?? 0; }

/** ADR-228: ghost easing rate (1/s; ~40 ms to close 2/3 of the gap) and the jump (tiles) past which it snaps instead. */
export const GHOST_EASE_RATE = 25, GHOST_EASE_SNAP = 3;
