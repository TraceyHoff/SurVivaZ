import { WIND_SEASON_NAMES, resolveWindsockSprite, windsockStage, windsockSwayParams, type WindDir8 } from "./wind.js";
/**
 * Sprite pipeline: gathers drawables from the ECS (Sprite+Transform, BuildPiece+Transform, optional
 * AnimState), resolves frames through the AtlasManager (one texture array -> one draw call),
 * interpolates PrevTransform->Transform, culls, and writes instances.
 *
 * - Dynamic sprites (characters, zombies, items, resources, ghosts, cut-away pieces): sorted back-to-
 *   front each frame (packed u32 key sort), one instanced draw.
 * - Static build pieces: per-chunk cached instance buffers, rebuilt only when a chunk's checksum
 *   changes; one instanced draw per visible chunk.
 * - Depth: per-vertex iso depth (billboards as vertical planes, Flat pieces on the ground plane) into
 *   the depth buffer, so terrain cliffs, walls and sprites interleave correctly. Multi-tile pieces are
 *   split into per-column slices, each keyed by its front-most footprint tile.
 */
import { fireAnimTime } from "./fire-anim.js";
import { BAROMETER_VANE_LIFT_PX, BAROMETER_VANE_SPRITE, WINDSOCK_SOCK_LIFT_PX, WINDSOCK_SOCK_SPRITE, vaneAnim, windArtDir, windsockSockAnim, windsockSockBehindPole, type WeatherStationDraw } from "./building/weatherStation.js";
import { lineDots, rodTipOffset, LINE_MAX_DOTS, type HeldPose } from "./heldLine.js";
import { snowSurfaceCapFor, snowStructureOverlayFor, snowDepthBucket } from "./snowDepth.js";
import { wildfireVegetationSprite, fireStructOverlayKey, fireStructAnimState } from "./forestFire.js";
import { SEASON_SPRITE_GLSL, SEASON_FOLIAGE, SEASON_SNOWCAP, SEASON_GROUND, SEASON_ROOFSNOW, SUMMER_VISUAL, SeasonArt, type SeasonVisual } from "./season.js";
import { AnimState as CoreAnimState, entityIndex, lerpAngle, PrevTransform, Transform, sxResourceStage, SxFamily, type ComponentDef, type World } from "@engine/core";
import { CHUNK_SIZE, VIEW_COS, VIEW_SIN, fromView, viewRect, chunkKey, floorToTerrainZ, terrainZToFloor, type BuildingGrid, type ChunkedSpatialIndex, type IsoConfig } from "@engine/world";
import { FacingHysteresis } from "./facingHysteresis.js";
import { AnimPhaseTracker } from "./animPhase.js";
import { createProgram, GLSL_COMMON, type FrameStats, type Program } from "./gl/util.js";
import { SUN_LOW_MIN_CASTER } from "./sun.js";
import { Sprite, Shadow, Occluder, SpriteFlag, LightSource, TintSecondary, SpriteAlpha, TintNeutral } from "./components.js";
import { newResolved, STREAM_MARGIN_PX, STREAM_MARGIN_ANIMAL_PX, STREAM_KEEP_FACTOR, type AtlasManager, type ResolvedFrame, type HandAnchor } from "./assets/atlasManager.js";
import { offHandAnchor, offHandBehind } from "./character/offhand.js";
import { CARRY_SOCKET, SEAT_SOCKET } from "./character/animChain.js";
/** ADR-244 (c): a sleeper shares the bed's footprint centre (same depth key); this nudge draws it after the bed. */
export const BED_SORT_EPS = 0.02;
/** Subtle negative mip LOD bias for crisp world sprites (keeps mip 0 crisp near 1:1 scale without shimmering). */
export const CRISP_LOD_BIAS = -0.5;
/** ADR-241: carried sprite ids ride emitHeld's item slot as id + 1 (item 0 = none). */
const carriedId = (n: number): number => n - 1;
import type { Rect } from "./camera.js";
import type { StyleConfig } from "./style.js";
import type { TransformSource } from "./transformSource.js";
import type { VfxLayer } from "./vfx.js";
import { LayerCache, activeExpression, readAppearanceSlot, type AppearanceBinding, type CachedLayer } from "./character/layers.js";
import { nearestCutoff } from "./gl/fallback.js";
import { PRIO_NEAR } from "./gl/vram.js";
import { DeckNeighbors, rotSideMask, deckTopPx, pieceTieBreak, exactTieBreak, vertexPostGlBias, DECK_EDGE_EPS, DECK_SEAM_BAND, DECK_SEAM_SHIFT } from "./building/deckFaces.js";
import { crackAnim, lCornerArmPivots, PieceCoverIndex, pieceHiddenByStory, pieceShouldCutaway, tileKey, ROT_EXACT_PIVOT, ROT_NO_OCCLUDE, ROT_DECK_LIFT, ROT_VERTEX_POST } from "./building/modular.js";
import { InteriorRoute, inInteriorRegion, interiorOrder, type InteriorRegion } from "./vehicles/interiorPass.js";
import { clampGlassRectToRoofline } from "./vehicles/seats.js";

export const INSTANCE_FLOATS = 40;
/** ADR-381: per-part static-cache signature fields (see gatherPieces) — every input to a static part's instances. */
export const PIECE_SIG_N = 35;
/** ADR-648: per-piece fast-path signature fields (see tryFastPiece in gatherPieces) — the cheap inputs that,
 *  together with the deck-set epoch, imply a single-part piece's full PIECE_SIG_N signature is unchanged:
 *  entity index, visual id, variant, rotation, level, layer, tint pair, state, scale, transform, the season
 *  pick, the stream-resolved draw sprite, view quarter, atlas layout version, night-emissive membership and
 *  gate, piece anchor, deck-set epoch, roof-fx state, the occlusion/cutaway style values, damage and ghost. */
export const PIECE_FAST_SIG_N = 28;
/** ADR-576: per-sprite static-node cache signature fields (see emitStaticNode in prepare) — every input to a
 *  static resource node's instance row: entity index, sprite id/frame/flags/tint/scale, transform, the season
 *  amounts + dominant art that feed seasonPick, view quarter, atlas layout version, shadow alpha/length and
 *  the style blob-shadow width factor. */
export const NODE_SIG_N = 20;
/**
 * ADR-195: Flat (deck) pieces take ground-plane depth, so two same-level neighbours have EXACTLY equal depth on
 * every pixel they share (an edge strip / thickness face of one over the other's top) and z-fight. Each Flat instance
 * adds (pivotKey - keyMin) * FLAT_TIE_BREAK, so the piece further front always wins a shared pixel (<= ~0.05 key
 * over a whole screen: no effect on interleaving with characters, ~20x the 24-bit depth step).
 */
export const FLAT_TIE_BREAK = 2e-4;
/** CPU mirror of the vertex shader's Flat depth key (tests). */
export function flatDepthKey(pivotKey: number, hpPx: number, hh: number, keyMin: number): number {
  return pivotKey + 0.01 - hpPx / hh + (pivotKey - keyMin) * FLAT_TIE_BREAK;
}
/** Depth offset of held items vs the body (must exceed depth-key precision; < the next tile row). */
export const HELD_BIAS = 0.05;
/**
 * ADR-188: where a paper-doll layer's frame comes from this frame. `complete` = every layer the character should draw is
 * resident. Complete -> the current frame. Otherwise the character holds its last fully-composited look: a slot shows its
 * last good frame (`held`) unless the same piece is resident (keeps animating); a character never composited yet draws
 * what is resident (`partial`, first sight only). Never a mix of old and new outfit pieces, never a dropped slot that
 * has a held frame.
 */
export function layerSource(complete: boolean, rdy: boolean, heldSprite: number, heldReady: boolean, sprite: number): "current" | "held" | "partial" | "skip" {
  if (complete) return "current";
  if (rdy && heldSprite === sprite) return "current";
  if (heldSprite >= 0 && heldReady) return "held";
  if (rdy) return heldSprite >= 0 ? "current" : "partial";
  return "skip";
}
/** ADR-188: characters within this many px outside the draw margin prefetch their wardrobe/hair pages. */
export const PREFETCH_RING_PX = 768;
const PREFETCH_EVERY = 8;
/** ring requests rank just behind on-screen characters at the same distance */
const PREFETCH_PRIO_PAD = 64;
/** ADR-575: this many NEW chunks in the visible chunk set (vs last frame) is a material change —
 *  an area entry — and opens the atlas entry window (AtlasManager.noteAreaEntry). One new chunk is
 *  ordinary walking along an edge; two or more means a new area is streaming in. */
const ENTRY_CHUNK_TRIGGER = 2;
const OPEN = 1e5;
/** Swim fallback (ADR-107): fraction of the pivot height hidden below the waterline, and the bob amplitude in sprite px. */
const SWIM_CLIP = 0.45, SWIM_BOB_PX = 1.5;
/** ADR-242: body cold (0..1) above which characters puff fx_breath_puff even before they shiver (breath shows in cold air). */
export const COLD_BREATH = 0.4;
/** Depth-key step between a character's paper-doll layers (10 layers < HELD_BIAS; far below one tile = 1.0). */
export const LAYER_BIAS = 0.001;
/** ADR-528: per-vertex depth margin the window-glass quad keeps over the riders it tints — just enough to
 * clear the foremost paper-doll layer (10 x LAYER_BIAS) and a held item in front (HELD_BIAS). With this
 * margin the quad loses the depth test to anything more than ~0.045 tiles in front of the deepest rider's
 * plane (a pedestrian that close is inside the vehicle body), while still tinting every rider behind the glass. */
export const GLASS_DEPTH_MARGIN = HELD_BIAS + 10 * LAYER_BIAS;
/** Frame px of slack below the body cell for wear cells / outline that reach lower than the body (see paper-doll depth). */
const CHAR_DEPTH_MARGIN = 24;
/**
 * Paper-doll depth for a dressed character: footDy (sliceFootDy, o[15]) lifts every vertex above the below-pivot extent
 * so the shader's per-vertex max(hp + footDy, 0) never clamps (body / trimmed wear / held quads share one depth slope),
 * and the drawn key drops by footDy x zPerPx so the depth at and above the pivot equals the unlifted max(hp, 0) one.
 */
export function paperDollDepth(key: number, frameH: number, anchorY: number, scale: number, zPerPx: number): { footDy: number; key: number } {
  const footDy = (Math.max(0, frameH - anchorY) + CHAR_DEPTH_MARGIN) * scale; return { footDy, key: key - footDy * zPerPx };
}

/**
 * ADR-527 (2): a window-sized glass quad, as the writeOne inputs for one merged window rect (screen px, y down).
 * The quad is one stretched frame: the vertex shader's slice bounds (aC.zw) and top clip (aJ.w) crop it to the
 * rect, so the frame's own dims bound the rect — the scale is max(rectW / frameW, rectH / frameH). The anchor
 * is VIRTUAL, at the frame's bottom centre: the authored anchor of a rider's body frame sits ~5 px above the
 * frame bottom (feet, ay 59 of h 64), which would hang the glass (h - ay) * scale below the window. With the
 * virtual anchor the pivot sits on the rect's bottom edge (x = centre, y = y1), the slice spans the frame width
 * and the top clip the frame height, so the quad IS the rect exactly. Returns undefined for a degenerate
 * rect/frame. The caller passes the frame (entry + dims) and sets o[39] = topClip after writeOne; the instance
 * also needs flags NoOutline | GLASS_QUAD, alpha 1 and shadow alpha 0 (see emitWindowGlassQuad).
 */
export interface WindowGlassQuad { x: number; y: number; key: number; scale: number; entry: number; ax: number; ay: number; sliceL: number; sliceR: number; topClip: number }
export function windowGlassQuad(rect: { x0: number; y0: number; x1: number; y1: number }, key: number, frame: Pick<ResolvedFrame, "entry" | "w" | "h">): WindowGlassQuad | undefined {
  const w = rect.x1 - rect.x0, h = rect.y1 - rect.y0;
  if (!(w > 0) || !(h > 0) || !(frame.w > 0) || !(frame.h > 0)) return undefined;
  const s = Math.max(w / frame.w, h / frame.h);
  return { x: rect.x0 + w / 2, y: rect.y1, key, scale: s, entry: frame.entry, ax: frame.w / 2, ay: frame.h, sliceL: -w / (2 * s), sliceR: w / (2 * s), topClip: h / s };
}

/** ADR-527 (2): one merged window rect per vehicle for the WebGL2 glass quad, accumulated in prepare() and
 * flushed before the sort. roof is the roofline's absolute endpoints (from the first rider); maxPivotKey the
 * deepest rider's UNDROPPED pivot key and pivotY that rider's pivot screen-y — the quad's pivot sits on the
 * merged rect's bottom edge, (y1 - pivotY) px below that pivot, so its key is maxPivotKey less that drop
 * (ADR-528: the old maxKey + maxBelt x zPerPx formula double-counted the beltline drop the vertex shader
 * already adds per row, lifting the quad ~0.26 above the riders and tinting over a pedestrian within ~half a
 * tile in front of the window); frame the first rider's body frame (entry + dims only — the quad uses a
 * virtual anchor, see windowGlassQuad). */
export interface WindowGlassAcc { vehicle: number; x0: number; y0: number; x1: number; y1: number; roof: { x0: number; y0: number; x1: number; y1: number } | undefined; maxPivotKey: number; pivotY: number; frame: { entry: number; w: number; h: number } }
/**
 * Depth key of the behind-wall silhouette (drawn with depth GREATER): in front of every paper-doll layer of its own
 * character (layers draw at key + j * LAYER_BIAS, nearer than the body), so it only passes where a real occluder wrote
 * depth nearer than the whole doll - never against the character's own wear/face/hair.
 */
export function silhouetteKey(bodyKey: number, layerCount: number): number { return bodyKey + (layerCount + 2) * LAYER_BIAS; }
/**
 * Task 21: final alpha of an explicit Occluder at smoothed occlusion amount `occT` (0 = clear, 1 = fully
 * covering the focus). It interpolates from opaque to the Occluder's own `fade` value — it does NOT divide by
 * (1 - styleAlpha): the old formula `1 - (1 - fade) * occT / (1 - styleAlpha)` evaluated to 0 at full occlusion
 * for the standard tree setup (fade 0.35, style alpha 0.35), so trees went fully invisible behind the player
 * instead of translucent. The shader's own mix(1, uOccAlpha, vOcc) does not apply here: explicit occluders
 * zero occT after this computation, so this value IS the final alpha. `fade` 1 (never-fade props) stays opaque.
 */
export function occluderFade(fade: number, occT: number): number {
  const t = Math.max(0, Math.min(1, occT)); return 1 - (1 - fade) * t;
}
/**
 * ADR-635: building pieces fade toward `occlusion.pieceAlpha` (0.6), not the shared prop alpha
 * (0.35) — at 0.35 a crafting station in front of the player all but vanished. The sprite shader
 * mixes toward the one global uOccAlpha (= style alpha), so the piece path scales its occlusion
 * amount by this factor: mix(1, styleAlpha, occT * scale) lands exactly on pieceAlpha at full
 * occlusion and stays proportional on the way there.
 */
export function pieceOccScale(styleAlpha: number, pieceAlpha: number): number {
  return styleAlpha >= 1 ? 0 : Math.max(0, (1 - pieceAlpha) / (1 - styleAlpha));
}
/** Render-internal instance flag (above the u8 SpriteFlag range): draw only the outline ring of this frame. */
export const OUTLINE_ONLY = 256;
/** ADR-401: instance flag on rfx roof parts: un-darken the bilinear edge band (see the sprite FS). */
export const RFX_EDGE = 32768;
/** ADR-404 instance flag: an upright under a seated rfx roof. aF carries its clip line: x = px above the pivot at the pivot column, y = change per
 *  screen px, z = 1 when a far roof corner bends it down (V), w = that corner's screen px, and its wet / cold / heat inputs are unused (build pieces never set them). */
export const ROOF_CLIP = 65536;
/** ADR-527 (2): instance flag for a window-sized glass quad (one per vehicle): the fragment shader outputs flat
 * glass tint + screen-anchored sheen and ignores the texel, so the tint reads as one window instead of following
 * each rider. Bit 131072 is free: SpriteFlag uses 1..128, the shaders use 256..65536 (see the flag survey in the
 * ADR-527 DECISIONS entry). The quad carries NoOutline too (no outline ring on the glass) and no Flat. */
export const GLASS_QUAD = 131072;
/** ADR-269: default character-only silhouette outline (union of body + worn layers): 1 atlas texel of dark plum, a
 *  little darker / more defined than the baked line art alone. Independent of the global StyleConfig.outline (off). */
export const CHARACTER_OUTLINE = { widthPx: 1, color: [0.08, 0.05, 0.09, 0.72] as const };
/** Render-internal instance flag: face/eyes paper-doll layer (mip bias, small contrast lift, partial darkness bypass; see characterOpts.face*). */
export const FACE_LAYER = 512;
/** Render-internal instance flag (ADR-145): crisp pixel-art sampling (sharp bilinear: texel-snapped UVs, 1 device px AA seam) when magnified. */
export const CRISP = 1024;
/** Paper-doll slots that carry the character's face: never crowd-LOD'd or dress-capped, drawn with FACE_LAYER. */
export const FACE_SLOTS: readonly string[] = ["face", "eyes"];

/** Gameplay-owned components the renderer reads (schemas as agreed with Survival Systems). */
export type BuildPieceDefT = ComponentDef<{ visualId: "u16"; variant: "u8"; tint: "u32"; damageStage: "u8"; rotation: "u8"; level: "u8"; layer: "u8"; ghost: "u8" }>;
export type AnimStateDefT = ComponentDef<{ state: "u8"; startTick: "u32" }>;
export type WetnessDefT = ComponentDef<{ level: "u8" }>;
export type BodyTempDefT = ComponentDef<{ cold: "u8"; heat: "u8"; shivering: "u8" }>;
/** Gameplay-owned components the renderer reads (injected; render does not depend on gameplay). Emitter/lit come from core. */
export interface GameplayBindings {
  buildPiece?: BuildPieceDefT; animState?: AnimStateDefT;
  /** Per-entity anim playback rate for an AnimState state (ADR-125 character walk vs. ground speed); undefined = 1. */
  animRate?: (entity: number, state: number) => number | undefined;
  /** ADR-241: per-entity anim chain for an AnimState state (character/animChain.ts animChainFor: weapon class, moving,
   *  driver, bed) given `elapsed` seconds in the state; undefined = the state's default chain (STATE_ANIMS). */
  animChain?: (entity: number, state: number, elapsed: number) => readonly string[] | undefined;
  /** ADR-241: sprite id carried in both arms (Carry state), drawn at the body frame's `carry` socket; undefined = none. */
  carriedSprite?: (entity: number) => number | undefined;
  /** ADR-244 (c): a sleeper's bed fit (sample.v2.json sleepLie.bedFits[piece][spot][rot], 1x px): the sleep_lie /
   *  sleep_lie_under frame's pivot lands on the bed footprint centre + (x, y), drawn just after (in front of) the bed. */
  bedFit?: (entity: number) => { x: number; y: number } | undefined;
  /** ADR-322: rider on a swimming moose: water row as px above the doll's seat pivot (negative = below); clip pixels under it. */
  riderClip?: (entity: number) => number | undefined;
  /** ADR-518: vehicle rider window (VehicleView RiderPlacement.clip): rows shown, 1x px above the doll's seat pivot; pixels
   *  below `bottom` (door / beltline) and above `top` (roof underside; 0 = none) are clipped. ADR-522: Canvas2D
   *  honours the same band (riderWindowBand) + glass sheen; WebGL2 adds the glass tint in the sprite FS. */
  riderWindow?: (entity: number) => { bottom: number; top: number; glass?: { lo: number; hi: number; vehicle: number; roof?: { x0: number; y0: number; x1: number; y1: number } } } | undefined;
  /** Wetness {level u8 0..255} (art's 0-3 intensity maps onto 0..255). */
  wetness?: WetnessDefT;
  /** BodyTemp {cold, heat u8; shivering 0/1}: shivering gates the shiver, cold scales it and drives the frost rim, heat drives flush. */
  bodyTemp?: BodyTempDefT;
  /** gameplay Burning {lit, intensity 0-255, startTick} on build pieces: fire/ember/smoke VFX (see burning.ts). */
  burning?: ComponentDef<{ lit: "u8"; intensity: "u8"; startTick: "u32" }>;
  /** gameplay Equipment {mainHandItem u16 (0 = empty)}: the item is drawn at the character frame's hand anchor (frameMeta handR via AssetRegistry.anchorPoint; legacy hands.json fallback). */
  equipment?: ComponentDef<{ mainHandItem: "u16"; mainHandSlot: { type: "u8"; default: number } }>;
  /** Item id -> held sprite id (`held_<item key>` in the `held` atlas); undefined = draw nothing. */
  heldSprite?: (itemId: number) => number | undefined;
  /** Task 25: per-entity dye colour (packed 0xRRGGBB) of the item in an inventory slot; undefined = undyed. The main-hand held sprite is multiplied by it (whole-sprite tint — held sprites have no tintmask). */
  heldDye?: (entity: number, slot: number) => number | undefined;
  /** ADR-835: per-entity pose of the MAIN-hand held sprite: a named animation (fishing rod cast / bend / lift) on its own clock, plus
   *  the fishing line from the rod tip to the water (heldLine.ts). undefined = the sprite's default / looping idle, no line. Called once per
   *  drawn main-hand item, so it must be a cheap lookup. */
  heldPose?: (entity: number) => HeldPose | undefined;
  /** ADR-135 replicated off-hand worn slot {offHandItem u16 (0 = empty)}: drawn at the frame's handL anchor (handR mirrored while Art lacks handL). */
  offHand?: ComponentDef<{ offHandItem: "u16" }>;
  /** Item id -> off-hand sprite id (`offhand_<key>`, falling back to `held_<key>`; see character/offhand.ts); undefined = draw nothing. */
  offHandSprite?: (itemId: number) => number | undefined;
  /** Exhaustion {level u8 0..255}: drives the `exhausted` status tint (SpriteDef.tints / render_tuning). */
  exhausted?: ComponentDef<{ level: "u8" }>;
  /** core Emitter {kind, radius, strength, falloff} (kinds mapped by the emitter table). */
  emitter?: ComponentDef;
  /** Fuel/Burning {lit}: an Emitter on an entity with this component only shows while lit != 0. */
  lit?: ComponentDef;
  /** Night-only emissive art (stall lanterns): atlas-emissive pixels of these sprites are multiplied by `gate` (StallLayer: 0 by day, flicker at night). */
  nightEmissive?: { readonly sprites: ReadonlySet<number>; gate: number };
  /** Per build-piece [primary, secondary] RGBA8 tint override (clan palette for tintmask R/G); undefined = BuildPiece.tint, no secondary. */
  pieceTints?: (entity: number) => readonly [number, number] | undefined;
  /** Per build-piece state index override (e.g. stall closed/open from StallHeader.open); undefined = BuildPiece.state. */
  pieceState?: (entity: number) => number | undefined;
  /** ADR-314 door swing: the `<sprite>_swing` sprite and its swing1..4 state index to draw at render time `now` (s), or undefined
   *  for the piece's own (open / closed / breached) art. A swinging door is drawn dynamically (never baked into a static chunk). */
  pieceSwing?: (entity: number, now: number) => { vis: number; state: number } | undefined;
  /** ADR-314: swing sprite of a door piece (undefined = not a door): its streamed page is warmed while the door is on screen. */
  pieceSwingSprite?: (entity: number) => number | undefined;
  /** ADR-397 continuous roofs: once the rfx sprite `vis`'s streamed page is resident, the piece draws it at rotation row `row`,
   *  raised by `liftPx` (1x px), with its overlay instances (verge / gable wall / chimney stack) right after it. Until then
   *  BuildPiece.visualId (the legacy roof) draws as before (Art's §4 fallback; 0 for the ADR-398 forms: nothing). Canvas2D
   *  reads the same binding once the page image is loaded (ADR-400). undefined = not an rfx roof. */
  pieceRoofFx?: (entity: number) => RoofFxBinding | undefined;
  /** Pack A: placed wind sock / copper barometer / powered weather station -> its live wind + dial state (undefined = not a station). */
  pieceWeatherStation?: (entity: number) => WeatherStationDraw | undefined;
  /** ADR-404: height (1x px above the upright's floor: one level + the roof's seat) of the seated rfx roof plane one level
   *  above an upright piece whose pivot (world tiles) touches its tile, else undefined. Both renderers drop the upright's
   *  pixels above that plane (`roofClipLine`). */
  pieceRoofPlane?: (x: number, y: number, level: number) => number | undefined;
  /** ADR-218 fired pieces: FireState (0 out, 1 lit, 2 lit hearth with embers/smoke); undefined = not a fired piece. Lit pieces whose
   *  sprite has a looping multi-frame `idle` anim animate it on the render clock (drawn dynamically, never baked into a static
   *  chunk); out pieces show the sprite's `unlit` anim frame when the building has no own unlit state. */
  pieceLit?: (entity: number) => number | undefined;
  /** ADR-227: per build-piece uniform draw scale about its pivot (sprite_fallbacks `scale`, e.g. campfire = bonfire art x0.55); undefined = 1. */
  pieceScale?: (entity: number) => number | undefined;
  /** ADR-218: every lit fired piece (view entity -> FireState) for hearth embers/smoke; read once per frame. */
  litPieces?: () => ReadonlyMap<number, number>;
  /** core Appearance + resolveLayers (character customization): entities with Appearance draw their resolved layers. */
  appearance?: AppearanceBinding;
  /** Hit flash 0..1 per entity (white flash on the body and all its layers); undefined/0 = none. */
  hitFlash?: (entity: number) => number;
  /** ADR-134 flinch tilt in radians about the sprite's foot (Canvas2D only; WebGL shows flash + scale pulse). */
  hitTilt?: (entity: number) => number;
  /** ADR-256: gameplay GrazedTile {tx, ty, regrowTick} — depleted grass tiles drawn as gt_grass_grazed. */
  grazedTile?: ComponentDef<{ tx: "i32"; ty: "i32"; regrowTick: "u32" }>;
}

const VS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
layout(location=0) in vec4 aA; // sx, sy, key, scale
layout(location=1) in vec4 aB; // entry, flags, seed, alpha
layout(location=2) in vec4 aC; // ax, ay, sliceL, sliceR
layout(location=3) in vec4 aD; // tint rgb, sliceFootDy
layout(location=4) in vec4 aE; // shadowAlpha, ghost, damageOverlay, shadowWidth
layout(location=5) in vec4 aF; // wet 0..1, cold 0..1, shivering 0/1, heat 0..1
layout(location=6) in vec4 aG; // sway amp (px), freq (Hz), stiffness, occlusion 0..1
layout(location=7) in vec4 aH; // secondary tint rgb (tintmask G; 0 = none), exhausted 0..1
layout(location=8) in vec4 aI; // rotation (radians, screen, around the pivot; held items), unused x3
layout(location=9) in vec4 aJ; // ADR-107 swim fallback: hidden sprite px above the pivot (lower body clip), bob amp px; ADR-197 deck: closed-side mask | fw<<4 | fh<<8, top px
${GLSL_COMMON}
uniform highp sampler2D uFrames;
uniform highp sampler2D uPalInfo; // ADR-647: per-entry palette routing (page origin texels, slot, class; class -1 = none)
uniform float uZPerPx, uHH, uHW, uTime, uWind, uOutline;
uniform int uShadowPass, uShadowMode, uShadowQ;
uniform vec2 uShadowDir; uniform float uBlobAspect; uniform vec2 uWindVec; // screen-x wind direction, effective strength
uniform vec4 uWindDir; // normalized screen wind (sx, sy), seasonal freqMul, seasonal stiffBias
out vec4 vFx; out highp vec3 vUvRaw; flat out int vLayer; out float vAlpha; flat out int vFlags; flat out highp vec4 vRect; out vec3 vTint; flat out vec3 vMisc; out vec2 vLocal; out highp vec2 vScr; flat out float vOcc; flat out ivec2 vFB; flat out vec4 vTint2; flat out vec2 vSwayUv; flat out vec4 vLT; out vec2 vDeck; flat out ivec2 vDeckM; flat out highp float vSeed; out vec2 vRoofClip; flat out vec3 vRoofLine; flat out float vWinGlass; // ADR-915: atlas uv/rect, screen px, seed highp under mobile mediump // ADR-522: rider seen through a window (aJ.w > 0, not Flat)
flat out highp vec4 vPalInfo; // ADR-647: palette routing for this sprite's frame entry (ADR-915: page-origin texels to 2048 need highp)
uniform vec2 uViewPx; // drawing-buffer size (device px): sprite pivots snap to whole device pixels (no shimmer / half-texel blur)
vec2 snapPivot(vec2 p) {
  if (uViewPx.x <= 0.0) return p;
  vec2 k = uView.zw * uViewPx * 0.5; // iso px -> device px
  return uView.xy + floor((p - uView.xy) * k + 0.5) / k;
}
void main() {
  int entry = int(aB.x + 0.5); int flags = int(aB.y + 0.5);
  ivec2 tc = ivec2((entry % 1024) * 2, entry / 1024);
  vec4 uvr = texelFetch(uFrames, tc, 0);
  vec4 dim = texelFetch(uFrames, tc + ivec2(1, 0), 0); // w, h, layer, hasEmissive
  vPalInfo = texelFetch(uPalInfo, ivec2(entry % 1024, entry / 1024), 0); // ADR-647
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  float s = aA.w;
  vFx = (flags & ${ROOF_CLIP}) != 0 ? vec4(0.0) : aF; vFlags = flags; vRect = uvr; vTint = aD.rgb; int fw = int(dim.w + 0.5); vFB = ivec2(fw & 15, fw >> 4); vMisc = vec3(aE.y, aE.z, float(fw & 1)); vAlpha = aB.w;
  vTint2 = aH; vSwayUv = vec2(0.0); vLT = aI; vSeed = aB.z;
  vLocal = c * 2.0 - 1.0; vOcc = aG.w; vScr = aA.xy; vDeck = vec2(0.0); vDeckM = ivec2(0); vRoofClip = vec2(-1.0, 0.0); vRoofLine = vec3(0.0);
  vWinGlass = (flags & 8) == 0 && aJ.w > 0.0 ? 1.0 : 0.0; // ADR-522: window top clip (same condition as yTop below)
  if (uShadowPass == 1) {
    if (aE.x <= 0.0 || (uShadowMode == 1 && uShadowQ == 1 && aE.x < ${SUN_LOW_MIN_CASTER.toFixed(2)})) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // ADR-664: low/medium sun: small props cast none
    vAlpha = aE.x;
    vec2 iso; float key = aA.z + 0.004;
    if (uShadowMode == 0) { // blob
      float hw = dim.x * s * aE.w * 0.5;
      iso = aA.xy + uShadowDir * 6.0 + vLocal * vec2(hw, hw * uBlobAspect);
      vUvRaw = vec3(0.0, 0.0, dim.z); vLayer = int(dim.z + 0.5);
    } else { // projected silhouette
      float x = c.x * dim.x, y = c.y * dim.y; float flip = (flags & 1) != 0 ? -1.0 : 1.0;
      float px = (x - aC.x) * s * flip, hp = (aC.y - y) * s;
      iso = aA.xy + vec2(px, 0.0) + uShadowDir * hp;
      vUvRaw = vec3(mix(uvr.xy, uvr.zw, vec2(x / dim.x, y / dim.y)), dim.z); vLayer = int(dim.z + 0.5);
      key += 1.25 * max(0.0, iso.y - aA.y) / uHH; // ADR-664: the part toward the camera lies on nearer ground rows (else the terrain depth hides it)
    }
    gl_Position = vec4(isoToClip(iso), keyToNdc(key), 1.0);
    return;
  }
  float ow = (flags & 16) != 0 ? 0.0 : uOutline;
  // slice bounds are screen-relative to the pivot; for mirrored sprites map them back into frame space
  vec2 sl = (flags & 1) != 0 ? vec2(-aC.w, -aC.z) : aC.zw;
  bool maskSway = (vFB.x & 4) != 0 && aG.x > 0.0; float m = maskSway ? aG.x + 1.0 : 0.0; // sway mask: per-pixel UV shift, quad grows by amp
  float x0 = max(-ow - m, aC.x + sl.x), x1 = min(dim.x + ow + m, aC.x + sl.y);
  float yTop = (flags & 8) == 0 && aJ.w > 0.0 ? clamp(aC.y - aJ.w, -ow, dim.y + ow) : -ow; // ADR-518: rider window top clip (roof underside), px above the pivot
  float x = mix(x0, x1, c.x), y = mix(yTop, aJ.x > 0.0 || aJ.y < 0.0 ? max(yTop, clamp(aC.y - aJ.x, -ow, dim.y + ow)) : dim.y + ow, c.y); // swim: lower body clipped; ADR-322 aJ.y < 0: clip only (rider below the swim waterline), any sign
  float flip = (flags & 1) != 0 ? -1.0 : 1.0;
  float px = (x - aC.x) * s * flip;
  float hp = (aC.y - y) * s;
  if ((flags & ${ROOF_CLIP}) != 0) { vRoofClip = vec2(hp - aF.x, px); vRoofLine = aF.yzw; } // ADR-404: height over the roof plane at the pivot column, screen px
  float wFreq = aG.y * uWindDir.z;
  float wStiff = clamp(aG.z + uWindDir.w, 0.0, 1.0);
  if (maskSway) {
    float wave = 0.65 + 0.35 * sin(uTime * wFreq * 6.283 + aB.z * 6.283);
    vSwayUv = vec2(uWindDir.x * flip, uWindDir.y * 0.45) * (uWindVec.y * aG.x * wave) * (uvr.zw - uvr.xy) / dim.xy;
  } else if (aG.x > 0.0) { // directional 2D wind sway: weight from height above pivot, seasonal freq/stiffness + gusts
    float wgt = pow(clamp(hp / max(1.0, aC.y * s), 0.0, 1.0), 1.0 + 2.0 * wStiff);
    float wave = 0.65 + 0.35 * sin(uTime * wFreq * 6.283 + aB.z * 6.283);
    float flutter = 0.16 * sin(uTime * wFreq * 9.425 + aB.z * 11.3);
    float disp = uWindVec.y * aG.x * s * wgt;
    px += disp * (uWindDir.x * wave - uWindDir.y * flutter);
    hp -= disp * (uWindDir.y * 0.42 * wave);
  } else if ((flags & 4) != 0) {
    float lWave = 0.4 + 0.6 * sin(uTime * 1.6 * uWindDir.z + aB.z * 6.283);
    px += uWindDir.x * uWind * max(hp, 0.0) * 0.06 * lWave;
    hp -= uWindDir.y * uWind * max(hp, 0.0) * 0.025 * lWave;
  }
  if (aF.z > 0.5 && (flags & ${ROOF_CLIP}) == 0) px += sin(uTime * 52.0 + aB.z * 40.0) * (0.4 + 1.4 * aF.y) * s; // shiver (aF is the ADR-404 clip line on ROOF_CLIP pieces)
  vUvRaw = vec3(mix(uvr.xy, uvr.zw, vec2(x / dim.x, y / dim.y)), dim.z); vLayer = int(dim.z + 0.5);
  vec2 off = vec2(px, -hp);
  if (aJ.x > 0.0 && aJ.y >= 0.0) off.y += (aJ.x + sin(uTime * 3.0 + aB.z * 6.283) * aJ.y) * s; // swim: sink the upper body to the waterline + bob
  if (aI.x != 0.0) { float cr = cos(aI.x), sr = sin(aI.x); off = vec2(cr * off.x - sr * off.y, sr * off.x + cr * off.y); }
  vec2 iso = snapPivot(aA.xy) + off; vScr = iso;
  int dm = int(aJ.z + 0.5); vDeckM = ivec2(dm & 15, dm >> 4); // ADR-197: tile offset of this pixel on the deck top plane
  if ((flags & 8) != 0 && (dm & 15) != 0) { float dy = off.y + aJ.w; vDeck = vec2(off.x / uHW + dy / uHH, dy / uHH - off.x / uHW) * 0.5; } else { vDeckM.x = 0; vDeck = vec2(0.0); }
  float hpd = hp + aD.w; // Footprint (128): pixels below the pivot are ground-level box faces nearer the camera
  float key = (flags & 8) != 0 ? aA.z + 0.01 - hp / uHH + (aA.z - uDepth.x) * ${FLAT_TIE_BREAK.toFixed(6)} // ADR-195 seam tie-break
    : (flags & 192) == 192 ? aA.z + 0.62 + max(-hpd, 0.0) / uHH // Footprint|Cutaway: open interior, no height term (low walls/floor never out-rank occupants drawn upright)
    : aA.z + 0.02 + max(hpd, 0.0) * uZPerPx + ((flags & 128) != 0 ? max(-hpd, 0.0) / uHH + 0.6 : 0.0); // Footprint: near walls beat terrain skirts
  gl_Position = vec4(isoToClip(iso), keyToNdc(key), 1.0);
}`;

/** ADR-519: aI.y (vLT.y) code of the TintNeutral paint contract: multiply through tintmask R only (layer modes are 1..4). */
export const PAINT_MASK_ONLY = 9;
const FS = /* glsl */ `#version 300 es
precision highp float; precision highp int;
in vec4 vFx; in highp vec3 vUvRaw; flat in int vLayer; in float vAlpha; flat in int vFlags; flat in highp vec4 vRect; in vec3 vTint; flat in vec3 vMisc; in vec2 vLocal; in highp vec2 vScr; flat in float vOcc; flat in ivec2 vFB; flat in vec4 vTint2; flat in vec2 vSwayUv; flat in vec4 vLT; in vec2 vDeck; flat in ivec2 vDeckM; flat in highp float vSeed; in vec2 vRoofClip; flat in vec3 vRoofLine; flat in float vWinGlass; flat in highp vec4 vPalInfo;
uniform vec3 uSeason; // ADR-239: fall, winter, snow cap
uniform highp sampler2DArray uAtlas, uPoolTex, uEmis, uSheenM, uSwayM, uTintM; uniform highp sampler2D uTints;
// ADR-647: palette pools (wear = 8-bit index, body = 16-bit): index + palette + MID per class
uniform highp usampler2DArray uPalIndexW, uPalIndexB; uniform highp sampler2DArray uPalPaletteW, uPalPaletteB, uPalMidW, uPalMidB;
float palLodBase = 0.0; // set once in main() from the uniform-flow footprint (no derivatives inside palFetch's conditional callers)
vec4 palTexel(ivec2 tc, int slot, bool body) {
  ivec2 sz = body ? textureSize(uPalIndexB, 0).xy : textureSize(uPalIndexW, 0).xy;
  ivec2 c = clamp(tc, ivec2(0), sz - 1);
  uvec4 raw = body ? texelFetch(uPalIndexB, ivec3(c, slot), 0) : texelFetch(uPalIndexW, ivec3(c, slot), 0);
  uint idx = body ? raw.r + raw.g * 256u : raw.r;
  return body ? texelFetch(uPalPaletteB, ivec3(int(idx & 255u), int(idx >> 8u), slot), 0) : texelFetch(uPalPaletteW, ivec3(int(idx & 255u), 0, slot), 0);
}
vec4 palFetch(highp vec3 uv, float bias) {
  bool body = vPalInfo.w > 0.5; int slot = int(vPalInfo.z + 0.5);
  float S = float(textureSize(uAtlas, 0).x);
  vec2 lp = uv.xy * S - vPalInfo.xy; // page-local texel coords (the page sits at its slot's origin)
  float lod = palLodBase + bias;
  if (lod <= 0.0) return palTexel(ivec2(floor(lp)), slot, body);
  vec2 msz = vec2(body ? textureSize(uPalMidB, 0).xy : textureSize(uPalMidW, 0).xy);
  vec4 mid = body ? texture(uPalMidB, vec3(lp / (2.0 * msz), float(slot))) : texture(uPalMidW, vec3(lp / (2.0 * msz), float(slot)));
  if (lod >= 1.0) return mid;
  vec2 p = lp - 0.5; ivec2 t0 = ivec2(floor(p)); vec2 f = fract(p);
  vec4 bil = mix(mix(palTexel(t0, slot, body), palTexel(t0 + ivec2(1, 0), slot, body), f.x),
                 mix(palTexel(t0 + ivec2(0, 1), slot, body), palTexel(t0 + ivec2(1, 1), slot, body), f.x), f.y);
  return mix(bil, mid, lod);
}
#define vUv vec3(vUvRaw.xy, float(vLayer)) // flat int array layer (no interpolated layer index)
uniform int uShadowPass, uShadowMode, uShadowQ;
uniform float uShadowSoft; // ADR-664: sun-shadow edge softness (atlas texels; 0 = legacy hard edge) and quality (2 = 5-tap)
uniform float uShadowAlpha, uOutline, uTexel, uTime, uEmisStrength, uAlphaMul, uNightGate, uFaceBias, uFaceContrast, uFaceUnlit;
uniform vec4 uOutlineColor, uCharOutlineColor; uniform float uCharOutline; uniform vec3 uShadowColor, uFrostColor, uFlushTint; uniform float uWetDarken, uWetSheen;
uniform int uOccMode, uSilhouette; uniform float uOccAlpha, uOccRadius; uniform vec2 uFocusScr; uniform vec4 uSilColor;
const float BAYER[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
layout(location=0) out vec4 oColor;
layout(location=1) out vec4 oEmissive;
float inRect(highp vec2 uv) { if (vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0) return 0.0; return step(vRect.x, uv.x) * step(uv.x, vRect.z) * step(vRect.y, uv.y) * step(uv.y, vRect.w); } // ADR-899: zeroed row (evicted/refused page) samples nothing — never opaque black/white
uniform int uPoolFirst;
// ADR-510: side arrays (emissive / sheen / sway / tint mask) store only their layer windows: (split, off0, off1)
uniform ivec3 uWinE, uWinS, uWinW, uWinT;
highp vec3 sideUv(highp vec3 uv, ivec3 w) { int l = int(uv.z + 0.5); return vec3(uv.xy, float(l < w.x ? l - w.y : l - w.z)); }
vec4 atlasAt(highp vec3 uv) { if (vPalInfo.w >= 0.0) return palFetch(uv, 0.0); int l = int(uv.z + 0.5); return l >= uPoolFirst ? texture(uPoolTex, vec3(uv.xy, float(l - uPoolFirst))) : texture(uAtlas, uv); }
// face/eyes layers: negative LOD bias so 1-3 px pupils/lashes are not averaged away in the minified mips
vec4 atlasAtBias(highp vec3 uv, float b) { if (vPalInfo.w >= 0.0) return palFetch(uv, b); int l = int(uv.z + 0.5); return l >= uPoolFirst ? texture(uPoolTex, vec3(uv.xy, float(l - uPoolFirst)), b) : texture(uAtlas, uv, b); }
// ADR-145 sharp bilinear: inside a texel sample its centre, blend only across a ~1 device px seam (crisp at any
// non-integer magnification, no shimmer); minified (>= 1 texel per px) it is left to the mips.
highp vec3 crispUv(highp vec3 uv, highp vec2 w) {
  int l = int(uv.z + 0.5); vec2 sz = vec2(l >= uPoolFirst ? textureSize(uPoolTex, 0).xy : textureSize(uAtlas, 0).xy);
  vec2 p = uv.xy * sz, d = w * sz; if (max(d.x, d.y) >= 1.0) return uv;
  vec2 f = fract(p) - 0.5; p = floor(p) + 0.5 + clamp(f / max(d, vec2(1e-4)), -0.5, 0.5); return vec3(p / sz, uv.z);
}
// ADR-251 bleed fix: sample inside the frame rect inset by half a texel of the sampled footprint (>= half a base texel), so
// bilinear / mip taps never reach a neighbouring slot or frame (the magenta fringes); inRect still masks the unclamped uv.
highp vec2 rectClamp(highp vec2 uv, int l, highp vec2 fw) {
  vec2 sz = vec2(l >= uPoolFirst ? textureSize(uPoolTex, 0).xy : textureSize(uAtlas, 0).xy);
  vec2 h = min(max(0.5 / sz, 0.5 * fw), 0.5 * max(vRect.zw - vRect.xy, vec2(0.0)));
  return clamp(uv, vRect.xy + h, vRect.zw - h);
}
highp vec3 inUv(highp vec3 uv, highp vec2 fw) { return vec3(rectClamp(uv.xy, int(uv.z + 0.5), fw), uv.z); }
float alphaAt(highp vec2 uv) { return atlasAt(vec3(rectClamp(uv, int(vUv.z + 0.5), vec2(0.0)), vUv.z)).a * inRect(uv); }
// ADR-664: one cheap tap for a shadow silhouette — palette pages read their half-res mid texture (1 fetch instead of
// 4 index + 4 palette fetches), RGBA pages one mip down. A soft shadow never needs the full-res texel.
float shadowAt(highp vec2 uv) { vec3 c = vec3(rectClamp(uv, int(vUv.z + 0.5), vec2(0.0)), vUv.z); return (vPalInfo.w >= 0.0 ? palFetch(c, 8.0) : atlasAtBias(c, 1.0)).a * inRect(uv); }
${SEASON_SPRITE_GLSL}
// status tint row (AtlasManager tint table: per sprite SpriteDef.tints, row 0 = render_tuning globals)
vec3 statusTint(vec3 c, int idx, float amount) {
  if (amount <= 0.003) return c;
  vec4 a = texelFetch(uTints, ivec2(idx * 2, vFB.y), 0), b = texelFetch(uTints, ivec2(idx * 2 + 1, vFB.y), 0);
  float l = dot(c, vec3(0.299, 0.587, 0.114)); c = mix(vec3(l), c, mix(1.0, b.y, amount));
  float k = a.w * amount; int mode = int(b.x + 0.5);
  vec3 r = mode == 0 ? c * a.rgb : mode == 1 ? c + a.rgb : mode == 2 ? 1.0 - (1.0 - c) * (1.0 - a.rgb) : a.rgb;
  return mix(c, r, k);
}
// character layer tint (resolveLayers, ADR-082 pinned contract). tc arrives pre-divided by tintNeutral for multiply/lerp
// (CPU side), so multiply is exactly out = base * mix(1, color / tintNeutral, strength * mask): a tintNeutral grey pixel
// becomes color at full strength. No pre-saturation; tintSaturation adjusts the tinted result afterwards.
vec3 layerTint(vec3 c, vec3 tc, int mode, float k, float sat) {
  if (k <= 0.003) return c;
  vec3 r = mode == 0 ? c * mix(vec3(1.0), tc, k) : mode == 1 ? mix(c, c + tc, k) : mode == 2 ? mix(c, 1.0 - (1.0 - c) * (1.0 - tc), k)
    : mix(c, tc * dot(c, vec3(0.299, 0.587, 0.114)), k);
  r = clamp(r, 0.0, 1.0);
  return sat == 1.0 ? r : clamp(mix(vec3(dot(r, vec3(0.299, 0.587, 0.114))), r, mix(1.0, sat, k)), 0.0, 1.0);
}
float ringW(highp vec2 uv, float w) {
  float o = 0.0; vec2 d = vec2(w * uTexel);
  o = max(o, alphaAt(uv + vec2(d.x, 0.0))); o = max(o, alphaAt(uv - vec2(d.x, 0.0)));
  o = max(o, alphaAt(uv + vec2(0.0, d.y))); o = max(o, alphaAt(uv - vec2(0.0, d.y)));
  o = max(o, alphaAt(uv + d * 0.7071)); o = max(o, alphaAt(uv - d * 0.7071));
  o = max(o, alphaAt(uv + vec2(d.x, -d.y) * 0.7071)); o = max(o, alphaAt(uv + vec2(-d.x, d.y) * 0.7071));
  return o;
}
float ringAt(highp vec2 uv) { return ringW(uv, uOutline); }
float h21(highp vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  if (uShadowPass == 1 && uShadowMode == 1 && uShadowSoft > 0.0) { // ADR-664: soft sun silhouette, first and alone — skips the colour prologue (derivatives, palette LOD, roof/deck clips; all inactive in the shadow pass). Smooth alpha threshold (+ a 5-tap blur on high, not inside the solid core), lighter toward the far tip
    float a0 = shadowAt(vUv.xy);
    if (uShadowQ >= 2 && a0 < 0.999) { float r = uShadowSoft * uTexel; a0 = (2.0 * a0 + shadowAt(vUv.xy + vec2(r, 0.0)) + shadowAt(vUv.xy - vec2(r, 0.0)) + shadowAt(vUv.xy + vec2(0.0, r)) + shadowAt(vUv.xy - vec2(0.0, r))) / 6.0; }
    float a = smoothstep(0.08, 0.6, a0) * (0.55 + 0.45 * clamp(vLocal.y * 0.5 + 0.5, 0.0, 1.0));
    if (a <= 0.01) discard;
    oColor = vec4(uShadowColor, a * uShadowAlpha * vAlpha); oEmissive = vec4(0.0); return;
  }
  highp vec2 cw = fwidth(vUvRaw.xy); // uniform control flow: crispUv's footprint (ADR-145)
  palLodBase = log2(max(max(cw.x, cw.y) * float(textureSize(uAtlas, 0).x), 1e-4)); // ADR-647: palette fetch LOD, from the same uniform-flow footprint
  highp mat2 deckJu = mat2(dFdx(vUvRaw.xy), dFdy(vUvRaw.xy)); mat2 deckJd = mat2(dFdx(vDeck), dFdy(vDeck)); // ADR-210 seam remap Jacobians
  // ADR-899: degenerate frame rect = zeroed row (page evicted/refused after the instance was
  // built). Discard rather than sample texture (0,0,0) — opaque black on some drivers, and a
  // tintmask bit over a zero mask read as a greyscale-white ghost. The glass quad (flat tint,
  // no art sample) and the blob shadow (no art sample) are exempt.
  if ((vRect.z - vRect.x <= 0.0 || vRect.w - vRect.y <= 0.0) && (vFlags & ${GLASS_QUAD}) == 0 && !(uShadowPass == 1 && uShadowMode == 0)) discard;
  if ((vFlags & ${ROOF_CLIP}) != 0 && vRoofClip.x > (vRoofLine.y > 0.5 ? min(vRoofLine.x * vRoofClip.y, vRoofLine.x * vRoofLine.z - 0.5 * abs(vRoofClip.y - vRoofLine.z)) : vRoofLine.x * vRoofClip.y)) discard; // ADR-404 (after the derivatives)
  if (vDeckM.x != 0) { // ADR-197: a side face/rim is drawn only toward an open side (no deck neighbour there)
    float ha = float(vDeckM.y & 15) * 0.5 + ${DECK_EDGE_EPS}, hb = float((vDeckM.y >> 4) & 15) * 0.5 + ${DECK_EDGE_EPS};
    float ea = abs(vDeck.x) - ha, eb = abs(vDeck.y) - hb; int sd = (ea > 0.0 && ea >= eb) ? (vDeck.x > 0.0 ? 1 : 4) : (eb > 0.0 ? (vDeck.y > 0.0 ? 2 : 8) : 0); // ADR-210 owning face
    if ((vDeckM.x & sd) != 0) discard;
  }
  if (uShadowPass == 1) {
    float a;
    if (uShadowMode == 0) { float d = length(vLocal); a = 1.0 - smoothstep(0.35, 1.0, d); }
    else a = step(0.3, alphaAt(vUv.xy)); // legacy hard projected edge (uShadowSoft 0)
    if (a <= 0.01) discard;
    oColor = vec4(uShadowColor, a * uShadowAlpha * vAlpha);
    oEmissive = vec4(0.0);
    return;
  }
  if ((vFlags & ${GLASS_QUAD}) != 0) { // ADR-527 (2): a window-sized glass quad (one per vehicle): flat glass tint
    // + the same screen-anchored sheen as the rider glass (ADR-522), no art — the tint reads as one window.
    // The quad's instance alpha is 1, so the output alpha is the Canvas2D tint's 0.12 (RIDER_GLASS_TINT).
    vec3 gc = vec3(0.69, 0.81, 0.91);
    float ph = fract((vScr.x + vScr.y * 0.6) / 110.0);
    gc = mix(gc, vec3(1.0), (1.0 - smoothstep(0.0, 0.10, abs(ph - 0.5))) * 0.08);
    float ga = 0.12 * vAlpha * uAlphaMul;
    oColor = vec4(gc, ga);
    oEmissive = vec4(0.0, 0.0, 0.0, ga);
    return;
  }
  highp vec3 uv = vUv;
  if ((vFB.x & 4) != 0 && (vSwayUv.x != 0.0 || vSwayUv.y != 0.0)) { // sway mask (R = weight): sample shifted against 2D wind
    float w = texture(uSwayM, sideUv(vUv, uWinW)).r; uv.xy = clamp(uv.xy - vSwayUv * w, vRect.xy, vRect.zw);
  }
  if (vDeckM.x != 0) { // ADR-210 connected top: the border band toward a CLOSED side samples the interior instead
    float ia = float(vDeckM.y & 15) * 0.5 - ${DECK_SEAM_BAND}, ib = float((vDeckM.y >> 4) & 15) * 0.5 - ${DECK_SEAM_BAND};
    vec2 sh = vec2(((vDeckM.x & 1) != 0 && vDeck.x > ia) ? -${DECK_SEAM_SHIFT} : ((vDeckM.x & 4) != 0 && vDeck.x < -ia) ? ${DECK_SEAM_SHIFT} : 0.0,
                   ((vDeckM.x & 2) != 0 && vDeck.y > ib) ? -${DECK_SEAM_SHIFT} : ((vDeckM.x & 8) != 0 && vDeck.y < -ib) ? ${DECK_SEAM_SHIFT} : 0.0);
    float det = determinant(deckJd);
    if ((sh.x != 0.0 || sh.y != 0.0) && abs(det) > 1e-12) uv.xy += deckJu * (inverse(deckJd) * sh);
  }
  if ((vFlags & 1024) != 0) uv = crispUv(uv, cw);
  highp vec3 su = inUv(uv, cw); vec4 t = ((vFlags & 512) != 0 ? atlasAtBias(su, uFaceBias) : (vFlags & 1024) != 0 ? atlasAtBias(su, ${CRISP_LOD_BIAS}) : atlasAt(su)) * inRect(uv.xy);
  if (uSilhouette == 1) { // focus drawn through occluders (depth GREATER)
    if (t.a < 0.35) discard;
    oColor = uSilColor; oEmissive = vec4(0.8, 0.0, 0.0, uSilColor.a); return;
  }
  if ((vFlags & 256) != 0) { // outline-only pass of a character layer (drawn just behind the body: union silhouette outline)
    // ADR-269: the character-only outline (characterOpts.outline*) when the global sprite outline is off
    bool gOut = uOutline > 0.0; float ow2 = gOut ? uOutline : uCharOutline; vec4 oc4 = gOut ? uOutlineColor : uCharOutlineColor;
    if (t.a >= 0.5 || ow2 <= 0.0 || ringW(vUv.xy, ow2) <= 0.5) discard;
    float oa = oc4.a * vAlpha * uAlphaMul * (uOccMode == 0 ? mix(1.0, uOccAlpha, vOcc) : 1.0);
    oColor = vec4(oc4.rgb, oa); oEmissive = vec4(0.0, 0.0, 0.0, oa); return;
  }
  // ADR-401: rfx roof tiles meet edge to edge. Straight-alpha pages sampled bilinearly mix the transparent (0,0,0,0) texels
  // into the edge colour, and SRC_ALPHA blending then darkens that band again: a dark line on every tile joint. The
  // filtered colour over the filtered alpha is the alpha-weighted average of the opaque texels (the art's own colours).
  // Coverage is then solid from a = 0.5 (the art's own edge): neighbours overlap by ~1.5 px, so two half-transparent edge
  // bands no longer let the wall / ground below show through as a hairline. A lower cut drew the edge texels' course lines
  // over the neighbour as a dotted joint; a higher one opened the joints again.
  if ((vFlags & ${RFX_EDGE}) != 0) { if (t.a < 0.5) discard; t.rgb = min(t.rgb / t.a, vec3(1.0)); t.a = 1.0; }
  vec3 col; float a = t.a;
  if (vLT.y > 0.5) { // character layer: tintmask R <- primary (vTint), G <- secondary (vTint2); no mask = whole frame primary
    // ADR-519: vLT.y >= ${PAINT_MASK_ONLY} = paint contract (TintNeutral): mask only, no mask resident = unpainted
    bool paintOnly = vLT.y > ${PAINT_MASK_ONLY - 0.5};
    vec4 tm = (vFB.x & 8) != 0 ? texture(uTintM, sideUv(su, uWinT)) : paintOnly ? vec4(0.0) : vec4(1.0, 0.0, 0.0, 1.0); int mode = int(vLT.y - 0.5) & 7;
    col = layerTint(t.rgb, vTint, mode, vLT.z * tm.r, vLT.w);
    if (dot(vTint2.rgb, vec3(1.0)) > 0.0) col = layerTint(col, vTint2.rgb, mode, vLT.z * tm.g, vLT.w);
  } else if ((vFB.x & 8) != 0) { // two-tone tint mask: R = primary (Sprite.tint), G = secondary (aH rgb)
    vec4 tm = texture(uTintM, sideUv(su, uWinT)); vec3 t2 = dot(vTint2.rgb, vec3(1.0)) > 0.0 ? vTint2.rgb : vTint;
    col = t.rgb * mix(vec3(1.0), vTint, tm.r) * mix(vec3(1.0), t2, tm.g);
  } else col = t.rgb * vTint;
  if (a < 0.5 && uOutline > 0.0 && (vFlags & 16) == 0) {
    if (ringAt(vUv.xy) > 0.5) { col = uOutlineColor.rgb; a = uOutlineColor.a; }
  }
  if (a < 0.35) discard;
  if ((vFlags & ${SEASON_FOLIAGE | SEASON_SNOWCAP | SEASON_GROUND}) != 0 && t.a >= 0.5) col = seasonSprite(col, vFlags, uv.xy, vSeed, vUv.xy / uTexel); // ADR-239
  if ((vFlags & ${SEASON_ROOFSNOW}) != 0 && t.a >= 0.5) col = roofSnow(col, vScr); // ADR-399
  if (vOcc > 0.001 && uOccMode == 1) { // dithered circle cut around the focus
    float d = length((vScr - uFocusScr) * vec2(1.0, 1.15)) / uOccRadius;
    ivec2 p = ivec2(gl_FragCoord.xy) & 3;
    if ((1.0 - smoothstep(0.6, 1.0, d)) * vOcc * 1.02 > (BAYER[p.y * 4 + p.x] + 0.5) / 16.0) discard;
  }
  // procedural crack overlay when the atlas has no damage-stage frames
  float dmg = vMisc.y;
  if (dmg > 0.5) {
    vec2 g = vUv.xy / uTexel / 3.0; float n = h21(floor(g));
    float crack = step(1.0 - 0.06 * dmg, n) + step(0.985 - 0.01 * dmg, h21(floor(g * 0.5) + 7.0));
    col *= 1.0 - min(1.0, crack) * 0.55 - 0.08 * dmg;
  }
  // survival FX: wetness (darken + sheen + drips), frost rim (cold), flush (heat)
  if (vFx.x > 0.003) {
    vec4 sm = (vFB.x & 2) != 0 ? texture(uSheenM, sideUv(su, uWinS)) : vec4(-1.0); // sheen mask: R sheen, G darken, B drip
    col *= mix(1.0, uWetDarken, vFx.x * (sm.g >= 0.0 ? sm.g : 1.0));
    float sheen = sm.r >= 0.0 ? sm.r : pow(max(0.0, 1.0 - length((vLocal - vec2(-0.35, -0.45)) * vec2(1.2, 0.9))), 3.0);
    vec2 px = vUv.xy / uTexel;
    float drip = step(0.94, h21(vec2(floor(px.x / 2.0), floor((px.y - uTime * 24.0) / 5.0)))) * (sm.b >= 0.0 ? step(0.5, sm.b) : 1.0);
    col += vec3(0.75, 0.85, 1.0) * vFx.x * uWetSheen * (sheen + drip * 0.6) * t.a;
  }
  if (vFx.y > 0.25) {
    float d = uTexel * 1.5; float m = min(min(alphaAt(vUv.xy + vec2(d, 0.0)), alphaAt(vUv.xy - vec2(d, 0.0))), min(alphaAt(vUv.xy + vec2(0.0, d)), alphaAt(vUv.xy - vec2(0.0, d))));
    float f = smoothstep(0.25, 1.0, vFx.y);
    col = mix(col, uFrostColor, f * (1.0 - m) * 0.85 + f * 0.12);
  }
  if (vFx.w > 0.003) col = mix(col, col * uFlushTint, vFx.w);
  // typed status tints (wet, frost, flush, exhausted) with mode + saturation, scaled by the status amount
  col = statusTint(col, 0, vFx.x); col = statusTint(col, 1, vFx.y); col = statusTint(col, 2, vFx.w); col = statusTint(col, 3, vTint2.w);
  if (dmg < -0.001) col = mix(col, vec3(1.0), -dmg); // hit flash (dynamic sprites store -flash in the damage slot)
  float alpha = smoothstep(0.35, 0.75, a) * vAlpha * uAlphaMul;
  if (uOccMode == 0) alpha *= mix(1.0, uOccAlpha, vOcc);
  int ghost = int(vMisc.x + 0.5);
  if (ghost > 0) {
    vec3 gc = ghost == 1 ? vec3(0.3, 1.0, 0.4) : vec3(1.0, 0.22, 0.22);
    col = mix(col, gc, 0.68); alpha *= 0.62 + 0.08 * sin(uTime * 4.0); // ADR-196: clearer green/red, ~0.6 alpha, subtle pulse
  }
  if ((vFlags & 512) != 0) col = clamp((col - 0.5) * uFaceContrast + 0.5, 0.0, 1.0); // face/eyes: small contrast lift (after tint + status)
  if (vWinGlass > 0.5) { // ADR-522: glass tint + sheen over a rider seen through the window (Canvas2D: drawRiderGlass)
    col = mix(col, vec3(0.78, 0.87, 0.93), 0.12);
    float ph = fract((vScr.x + vScr.y * 0.6) / 110.0);
    col = mix(col, vec3(1.0), (1.0 - smoothstep(0.0, 0.10, abs(ph - 0.5))) * 0.08);
  }
  float e = (vFlags & 2) != 0 ? 1.0 : 0.0;
  if (vMisc.z > 0.5) { vec4 em = texture(uEmis, sideUv(vUv, uWinE)); e = max(e, max(em.r, max(em.g, em.b)) * em.a * ((vFlags & 64) != 0 ? uNightGate : 1.0)); } // 64: night-only emissive
  oColor = vec4(col, alpha);
  // r: darkness bypass (emissive); g: bloom source (emissive pixels + light-source sprites)
  // ghosts (build preview) bypass the lightmap (r) so they stay readable at night, but never feed bloom (g)
  // face/eyes: partial darkness bypass (r only, never bloom) so eyes stay readable at night / in fog
  oEmissive = vec4(ghost > 0 ? 1.0 : e * uEmisStrength, (vFlags & 32) != 0 ? max(e, 0.6) : e, 0.0, alpha);
  if ((vFlags & 512) != 0) oEmissive.r = max(oEmissive.r, uFaceUnlit);
}`;
/** ADR-655: the GL sprite program sources (the WGSL port in webgpu/spriteWgsl.ts mirrors them line for line). */
export const SPRITE_GLSL = { vs: VS, fs: FS } as const;

/** Secondary tint (RGBA8 packed) into instance floats 28..30 (0 = reuse primary). */
/** ADR-519: Sprite.tint as Art's paint (out = base * mix(1, tint / neutral, strength * mask.r)) via the layer-tint path. */
export function writePaint(o: Float32Array, tint: number, neutral: number, strength: number): void {
  if (tint === 0 || !(strength > 0)) return; const d = 1 / (neutral > 0 ? neutral : 1);
  o[12] = ((tint >>> 24) & 255) / 255 * d; o[13] = ((tint >>> 16) & 255) / 255 * d; o[14] = ((tint >>> 8) & 255) / 255 * d;
  o[28] = o[29] = o[30] = 0; o[33] = PAINT_MASK_ONLY; o[34] = strength; o[35] = 1;
}
export function writeTint2(o: Float32Array, t: number): void { if (t === 0) { o[28] = o[29] = o[30] = 0; return; } o[28] = ((t >>> 24) & 255) / 255 || 1e-3; o[29] = ((t >>> 16) & 255) / 255; o[30] = ((t >>> 8) & 255) / 255; }

/** ADR-655: `data` keeps the chunk's sorted instance rows CPU-side (the same Float32Array handed to bufferData) so a
 *  second submission backend (WebGPU) draws exactly the rows the GL buffer holds. */
interface StaticChunk { vao: WebGLVertexArrayObject; vbo: WebGLBuffer; count: number; checksum: number; cx: number; cy: number; maxZ: number; seen: number; born: number; data?: Float32Array }
/** ADR-655: uniform values of the sprite program (see SpriteBatch.spriteUniforms). */
export interface SpriteUniforms {
  view: [number, number, number, number]; depth: [number, number]; viewPx: [number, number]; season: [number, number, number];
  zPerPx: number; hh: number; hw: number; time: number; wind: number; windVec: [number, number]; windDir: [number, number, number, number]; shadowColor: [number, number, number];
  frostColor: [number, number, number]; flushTint: [number, number, number]; wetDarken: number; wetSheen: number;
  shadowPass: number; shadowMode: number; blobAspect: number; shadowDir: [number, number]; shadowAlpha: number;
  /** ADR-664: sun-shadow softness (texels; 0 = legacy) and quality (1 single tap, 2 five taps). */ shadowSoft: number; shadowQ: number;
  outline: number; outlineColor: [number, number, number, number]; charOutline: number; charOutlineColor: [number, number, number, number];
  occMode: number; occAlpha: number; occRadius: number; focusScr: [number, number]; silhouette: number; silColor: [number, number, number, number];
  alphaMul: number; texel: number; emisStrength: number; nightGate: number; faceBias: number; faceContrast: number; faceUnlit: number;
  poolFirst: number; winE: [number, number, number]; winS: [number, number, number]; winW: [number, number, number]; winT: [number, number, number];
}
/** ADR-655: one instanced stream (rows of INSTANCE_FLOATS). */
export interface InstanceStream { data: Float32Array; count: number }
export interface SpriteDrawList { main: InstanceStream; interior: InstanceStream; late: InstanceStream; silhouette: Float32Array | null }
/** ADR-655: one static chunk draw of the frame (CPU-decided: painter order, cull, fade-in alpha). */
export interface StaticDraw { key: string; vao: WebGLVertexArrayObject; data: Float32Array | undefined; count: number; alphaMul: number; checksum: number }

export interface PrepareContext {
  world: World; alpha: number; rect: Rect; atlas: AtlasManager; depthMin: number; depthRange: number;
  tickHz: number; style: StyleConfig; bindings: GameplayBindings;
  spatial?: { index: ChunkedSpatialIndex; activeKeys?: ReadonlySet<string> } | undefined;
  activeKeys?: ReadonlySet<string> | undefined;
  grid?: BuildingGrid | undefined;
  /** Terrain height under a tile (for the focus' floor index); 0 when unknown. */
  groundZAt?: ((tx: number, ty: number) => number) | undefined;
  /** Where building sprites' pivot sits on the footprint (default "center"). */
  pieceAnchor?: "center" | "front";
  transformSource?: TransformSource | undefined;
  vfx?: VfxLayer | undefined;
  /** renderer clock, seconds (static chunk fade-in, vfx) */
  now: number;
  /** Camera zoom (character crowd LOD). */
  zoom?: number;
  /** Status particle hook (drips when wet, breath when cold, sweat when hot); called per visible entity with level 0..1. */
  statusFx?: ((kind: "wet" | "cold" | "heat", x: number, y: number, z: number, level: number) => void) | undefined;
}

/** ADR-232: sprite a build piece draws this frame. Building-tier pages fall back to resident tier art; manifest stream
 *  sheets (decor: rugs, vases, ...) are requested (pageReady at near priority) and draw their placeholder, or nothing (-1),
 *  until uploaded. Before this the stream case was never requested, so streamed decor stayed invisible. */
export function pieceDrawSprite(atlas: Pick<AtlasManager, "streamClass" | "pageReady" | "buildingFallback" | "placeholderOf">, vis: number): number {
  const cls = atlas.streamClass(vis); if (cls === null || atlas.pageReady(vis, PRIO_NEAR)) return vis;
  return cls === "bld" ? atlas.buildingFallback(vis, PRIO_NEAR) : atlas.placeholderOf(vis);
}

/** ADR-397: see SpriteBindings.pieceRoofFx. Overlays: sprite id, rotation row, lift (1x px). */
export interface RoofFxBinding { vis: number; row: number; liftPx: number; overlays: readonly { vis: number; row: number; liftPx: number }[] }
/** ADR-397: max draw parts per piece (L-corner arms + tile + roof overlays); the static-cache key is k * PIECE_PARTS_MAX + part. */
export const PIECE_PARTS_MAX = 48; // ADR-400: a 12-deep shed corner carries 3 x 12 + 3 wall / verge overlays
/** ADR-397: depth bias per roof overlay step, so each overlay wins the equal-depth test against its own tile (drawn after it). */
export const ROOF_OVERLAY_BIAS = 0.002;
/** ADR-404: extra depth for every rfx roof part, so the roof seated on the wall tops always wins over the caps and posts of the
 *  walls it rests on (front edge wall top key = edge +0.45 + ~92 px x uZPerPx on the ADR-511 80 px floor; a vertex post +0.53 more) instead of the eave
 *  pixels (below the tile pivot, no height term) losing to them. Canvas2D gets the same result from its level-major painter order.
 *  ADR-511: 1.1 -> 1.5: an edge wall's high end (its end post, 16 px higher on screen than the pivot) and log L-corner posts out-ranked
 *  the overhanging eave by up to ~0.3 rows and drew over it (barn post tips / corners above the gambrel eave). */
export const RFX_SEAT_BIAS = 1.5;
/**
 * ADR-404: the line on an upright piece's art (px above its pivot, as a function of screen px from the pivot) where the
 * seated roof plane above it cuts it. An edge wall's art lies along its edge, so the line follows the edge's screen slope
 * (view u edge: down-right, view v edge: down-left); posts and centre pivots get a level line.
 */
export function roofClipLine(pu: number, pv: number, planePx: number, liftPx: number, hh: number, hw: number,
  roofAt?: (du: number, dv: number) => boolean): { h0: number; k: number; apex: boolean; c: number } {
  const fu = pu - Math.floor(pu), fv = pv - Math.floor(pv), half = (f: number): boolean => Math.abs(f - 0.5) < 0.1, whole = (f: number): boolean => f < 0.1 || f > 0.9;
  const uEdge = half(fu) && whole(fv), vEdge = whole(fu) && half(fv);
  let k = uEdge ? -hh / hw : vEdge ? hh / hw : 0, apex = false, c = 0;
  // the roof's far corner at view vertex (pu + du, pv + dv): roofed only in the view cell in front of it
  const farCorner = (du: number, dv: number): boolean => !!roofAt && roofAt(du + 0.5, dv + 0.5) && !roofAt(du - 0.5, dv - 0.5) && !roofAt(du - 0.5, dv + 0.5) && !roofAt(du + 0.5, dv - 0.5);
  if (roofAt && whole(fu) && whole(fv)) { // a vertex post: the roof boundary through it, from the roofed view cells around it
    const b = roofAt(-0.5, -0.5), f = roofAt(0.5, 0.5), l = roofAt(-0.5, 0.5), r = roofAt(0.5, -0.5);
    if (f && !b && !l && !r) apex = true; // the far corner of a roof: both eaves fall away from the post (V line)
    else if (f && r && !b && !l) k = hh / hw; else if (f && l && !b && !r) k = -hh / hw; // on a far edge: that edge's line
  } else if (uEdge || vEdge) { // an edge wall whose end is a far corner: past that end its post follows the other eave down
    for (const e of [-0.5, 0.5]) {
      const du = uEdge ? e : 0, dv = uEdge ? 0 : e;
      if (farCorner(du, dv)) { apex = true; c = (du - dv) * hw; break; } // screen px of that end (view u -> +hw, v -> -hw)
    }
  }
  return { h0: planePx - liftPx, k, apex, c };
}
/** ADR-404: the clip line's height over h0 at screen px `x` (the wall keeps pixels at or below it). */
export const roofClipAt = (l: { k: number; apex: boolean; c: number }, x: number, hh = 16, hw = 32): number =>
  l.apex ? Math.min(l.k * x, l.k * l.c - (hh / hw) * Math.abs(x - l.c)) : l.k * x;

export class SpriteBatch {
  private prog: Program;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;
  private capacity = 0;
  private inst = new Float32Array(0);
  private tmp = new Float32Array(0);
  private sortKeys = new Uint32Array(0);
  private gpuBytes = 0;
  private n = 0;
  private depthMin = 0; private depthRange = 1;
  private res: ResolvedFrame = newResolved();
  private crackRes: ResolvedFrame = newResolved();
  /** Pack A overlay frame scratch + sprite ids (sock, vane). */
  private wxRes: ResolvedFrame = newResolved(); private wxIds: { reg: unknown; sock: number; vane: number } | null = null;
  private wxOverlayId(atlas: AtlasManager, which: "sock" | "vane"): number {
    const reg = atlas.registry; if (!reg) return -1;
    if (!this.wxIds || this.wxIds.reg !== reg) this.wxIds = { reg, sock: reg.ids.sprites.tryId(WINDSOCK_SOCK_SPRITE) ?? -1, vane: reg.ids.sprites.tryId(BAROMETER_VANE_SPRITE) ?? -1 };
    return this.wxIds[which];
  }
  private snowCapRes: ResolvedFrame = newResolved();
  /** ADR-816: progressive snow accumulation depth (0..1); retains snow_surface_caps only while >= 0.15. */
  snowDepth = 0; private snowCapIds: number[] = []; private snowCapReady = false;
  /** Gridless cutaway (client has no BuildingGrid): cover of the pieces drawn last frame / being gathered this frame. */
  private cover = new PieceCoverIndex(); private coverNext = new PieceCoverIndex();
  /** ADR-381: cached cutaway region (see prepare) — invalidated by player tile/level or cover/grid change. */
  private cutCache: { grid: BuildingGrid | undefined; tx: number; ty: number; level: number; rev: number; fp: number; size: number; result: Set<number> | null } | null = null;
  /** Pieces drawn with streaming fallback art this frame (tier page not resident yet) / crack overlays drawn. */
  tierFallbacks = 0; crackOverlays = 0;
  private statics = new Map<string, StaticChunk>();
  private staticOrder: { sc: StaticChunk; ck: string; x0: number; y0: number }[] = [];
  private staticScratch = new Map<string, number[]>();
  /** ADR-328: chunk keys with a piece drawn dynamically this frame (swinging door, faded occluder), cleared per
   * gather — a chunk emptied only because its pieces went dynamic must not be deleted (see the rebuild loop). */
  private dynamicChunkKeys = new Set<string>();
  // per-frame scratch reused across frames (no allocations in the gather/sort hot paths)
  private pieceTmp: number[] = [];
  private pieceParts: { vis: number; rot: number; layer: number; x: number; y: number; last: boolean; liftPx: number; bias: number; snow: boolean; rfx: boolean; wxAnim?: string }[] = [];
  /** ADR-381: scratch single-part object — the common case (no L-corner arms) reuses it instead of allocating one per piece per frame. */
  private piecePartScratch: { vis: number; rot: number; layer: number; x: number; y: number; last: boolean; liftPx: number; bias: number; snow: boolean; rfx: boolean; wxAnim?: string } = { vis: 0, rot: 0, layer: 0, x: 0, y: 0, last: true, liftPx: 0, bias: 0, snow: false, rfx: false };
  private roofParts: { vis: number; rot: number; layer: number; x: number; y: number; last: boolean; liftPx: number; bias: number; snow: boolean; rfx: boolean; wxAnim?: string }[] = [];
  /** ADR-381: per-part static cache. A static piece's instances are a pure function of its signature (see PIECE_SIG_N):
   *  on a hit the slice loop, crack block and per-frame FNV hash are skipped and the chunk sum comes from the stored
   *  per-part hashes. Keyed by dense slot * 4 + part index (≤3 parts: 2 L arms + post); the signature (incl. entity
   *  index) guards slot reuse after swap-remove. */
  private pieceCache = new Map<number, { sig: Float64Array; tmp: Float32Array; len: number; hash: number; crack: boolean }>();
  private pieceSig = new Float64Array(PIECE_SIG_N);
  /** ADR-648: per-piece fast-path signatures, keyed by dense piece slot (the lite signature carries the entity
   *  index, guarding slot reuse). A piece whose lite signature still matches and whose per-frame gates stay
   *  clear is served straight from its ADR-381 part entry, skipping the resolve/deck/roof/crack verification
   *  body — the ADR-576 discipline applied to pieces: every input the body reads is either in the lite
   *  signature, in the deck-set epoch, re-probed cheaply (roof plane), or re-run as a gate (story, cutaway,
   *  occlusion), so the served rows are exactly what the full path would have produced. */
  private pieceFast = new Map<number, Float64Array>();
  private pieceFastSig = new Float64Array(PIECE_FAST_SIG_N);
  private pieceFastReg: unknown = null;
  /** ADR-648: deck-set epoch of the last DeckNeighbors rebuild, and the current frame's epoch. */
  private deckEpoch = -1; private pieceEpoch = 0;
  /** ?diag: pieces served by the ADR-648 fast path, cumulative. */
  pieceFastHits = 0;
  /** ADR-648: bench/test switch — false takes the pre-648 path for every piece. */
  pieceFastEnabled = true;
  /** ADR-576: resolved instance rows for static resource-node sprites, keyed by dense sprite slot (the
   *  signature carries the entity index, guarding slot reuse after swap-remove — the ADR-381 pieceCache
   *  pattern applied to the dynamic sprite loop). A node's row is a pure function of its signature while
   *  its atlas page is resident art (non-streamed): on a hit, prepare() copies the row instead of paying
   *  the per-frame resolve + writeOne the dense-area profiling indicted (~74% of dynamic prepare cost).
   *  Anything that can vary per frame outside the signature — occlusion fade state, hit flash, movement
   *  interpolation, appearance/anim/lit/fade bindings — makes the sprite ineligible or forces the full
   *  emitSprite path for that frame, so output is byte-identical to the uncached pipeline. */
  private nodeCache = new Map<number, { sig: Float64Array; row: Float32Array; w: number; atlas: number; crisp: boolean }>();
  private nodeSig = new Float64Array(NODE_SIG_N);
  private nodeCacheReg: unknown = null;
  /** ?diag: static-node rows served from the ADR-576 cache / (re)built, cumulative. */
  nodeCacheHits = 0; nodeCacheBuilds = 0;
  /** ADR-576: bench/test switch — false takes the pre-576 dynamic path for every sprite. */
  nodeCacheEnabled = true;
  /** ADR-381: per-frame chunk aggregates (chunk key -> xor of part hashes, total floats, static/dynamic part counts). */
  private chunkAgg = new Map<string, { xor: number; floats: number; statics: number; dynamics: number }>();
  /** ADR-381: per-frame static-part slots per chunk (packed slot*4+partIdx, dense order) — the rebuild list is built from these. */
  private chunkSlots = new Map<string, number[]>();
  /** ADR-381: AtlasManager.pieceInfo allocates a fresh {fw,fh,layer} per call; its result is stable per layout version. */
  private pieceInfoCache = new Map<number, { fw: number; fh: number; layer: number } | null>(); private pieceInfoLayout = -1;
  private ckCache = new Map<number, string>();
  private lateOrder = new Uint32Array(0); private lateBuf = new Float32Array(0);
  /** Adaptive sort stats: frames where the incremental (insertion) pass sufficed vs fell back to a full sort. */
  sortIncremental = 0; sortFull = 0;
  /** Static chunks skipped by the chunk-grid cull this frame (kept cached, not re-gathered). */
  culledChunks = 0;
  /** Sprites drawn as their placeholder this frame because their stream sheet was still loading. */
  streamPlaceholders = 0;
  /** ADR-244 (b): bodies drawn on the resident core idle while their streamed v2 sheet page loads (last frame). */
  streamBodyFallbacks = 0;
  /** ADR-123: per (entity, layer slot) last resolved frame, drawn while the current one is not resident */
  /** ADR-220: atlas layout the held frames (entry/atlas indices) belong to; a rebuild renumbers both. */
  private lastGoodLayout = -1;
  /** ADR-896: held entries carry sprite/atlas keys + frame so they re-resolve across a layout
   *  change instead of being dropped (the entry/atlas indices are layout-local; keys are not). */
  private lastGood = new Map<string, { sprite: number; atlas: number; entry: number; ax: number; ay: number; spriteKey: string | undefined; atlasKey: string | null; frame: number; layout: number }>();
  lastGoodHits = 0;
  /** ADR-188: layers drawn for a character that has never been fully composited (first sight while its pages stream). */
  partialLayers = 0;
  /** ADR-188: prefetch-ring page requests/touches this session. */
  prefetches = 0;
  private layerPlan: { l: CachedLayer; j: number; faceL: boolean; rdy: boolean; atlas: number; entry: number; ax: number; ay: number; frame: number }[] = [];
  /** Chunk screen bounds (any height up to 1024 px above ground) against the view rect grown by 512 px. */
  private chunkOnScreen(cx: number, cy: number, r: Rect, hw: number, hh: number): boolean {
    const vr = viewRect(cx * CHUNK_SIZE, cy * CHUNK_SIZE, CHUNK_SIZE, CHUNK_SIZE, this.iso.view ?? 0); // ADR-253: view-space square
    const x0 = vr.x, y0 = vr.y, x1 = x0 + CHUNK_SIZE, y1 = y0 + CHUNK_SIZE;
    const sl = (x0 - y1) * hw, sr = (x1 - y0) * hw, st = (x0 + y0) * hh - 1024, sb = (x1 + y1) * hh;
    return sr >= r.x0 - 512 && sl <= r.x1 + 512 && sb >= r.y0 - 512 && st <= r.y1 + 512;
  }
  private prevPerm = new Uint16Array(0); private prevN = 0; private seedBuf = new Uint32Array(0); private seedUsed = new Uint8Array(0);
  private chunkKeyOf(cx: number, cy: number): string {
    const n = (cx + 32768) * 65536 + (cy + 32768); let k = this.ckCache.get(n);
    if (k === undefined) { k = chunkKey(cx, cy); if (this.ckCache.size > 65536) this.ckCache.clear(); this.ckCache.set(n, k); }
    return k;
  }
  private frameNo = 0;
  /** ADR-575: last frame's visible chunk keys (spatial path), for the entry-window trigger. */
  private chunkKeysPrev: Set<string> | null = null;
  private xf = new Float32Array(4);
  /** Seconds for newly streamed static chunks to fade in (0 = pop). */
  chunkFadeIn = 0.35;
  visible = 0;
  staticInstances = 0; staticChunksDrawn = 0; staticRebuilds = 0; /** ADR-232: pieces drawn as their placeholder (or skipped) while a stream page loads */ streamFallbacks = 0;
  focusEntity = -1;
  /** ADR-239: current season visual (IsoRenderer sets it per frame) + snow-cap amount for Snowcap sprites. */
  season: SeasonVisual = SUMMER_VISUAL; seasonSnowCap = 0;
  private seasonArt: SeasonArt | null = null; private seasonArtReg: unknown = null;
  /** ADR-606: seasonPick is called per sprite + per piece per frame, but its result depends only on the
   *  sprite id and the season's discrete art index (plus whether any season amount is non-zero) — both
   *  change a handful of times per game year, not per frame. Memoize per sid in flat arrays stamped with
   *  a season epoch; the scratch result object is reused (callers read sid/flags immediately). */
  private pickSid = new Int32Array(0); private pickFlags = new Int32Array(0); private pickStamp = new Int32Array(0); private pickEpoch = 0; private pickKey = -1;
  private pickOut = { sid: 0, flags: 0 };
  /** `<key>_<season>` art when the registry has it (no procedural pass), else the sprite + its season class flags. */
  seasonPick(atlas: AtlasManager, sid: number, wx?: number, wy?: number): { sid: number; flags: number } {
    const out = (this.pickOut ??= { sid: 0, flags: 0 }); // lazy: tests Object.create this class without field initializers
    const reg = atlas.registry; if (!reg) { out.sid = sid; out.flags = 0; return out; }
    if (this.seasonArtReg !== reg) { this.seasonArt = new SeasonArt(reg); this.seasonArtReg = reg; this.pickKey = -1; }
    const vis = this.season;
    // ADR-747: staged resources (trees, bushes, grass, flowers, pine) pick per tile from the transition schedule; the
    // (sid, stage) -> sprite map is cached in SeasonArt, the stage itself is a few float ops (no allocation).
    if (wx !== undefined && wy !== undefined && vis.sx) {
      const fam = this.seasonArt!.family(sid);
      if (fam !== SxFamily.None) {
        const st = sxResourceStage(fam, vis.yday!, vis.L!, Math.floor(wx), Math.floor(wy)); const id = this.seasonArt!.stageSprite(sid, st);
        out.sid = id; out.flags = id !== sid ? 0 : fam === SxFamily.Pine ? this.seasonArt!.flags(sid) : 0; return out;
      }
    } const key = vis.art * 2 + (vis.fall + vis.winter + vis.spring > 0 ? 1 : 0); // numeric epoch key: no per-call string
    if (key !== this.pickKey) { this.pickKey = key; this.pickEpoch = (this.pickEpoch ?? 0) + 1; }
    this.pickSid ??= new Int32Array(0); this.pickFlags ??= new Int32Array(0); this.pickStamp ??= new Int32Array(0);
    if (sid >= this.pickSid.length) { const n = Math.max(1024, sid + 1); const a = new Int32Array(n); a.set(this.pickSid); this.pickSid = a; const b = new Int32Array(n); b.set(this.pickFlags); this.pickFlags = b; const c = new Int32Array(n); c.set(this.pickStamp); this.pickStamp = c; }
    if (this.pickStamp[sid] !== this.pickEpoch) {
      const r = this.seasonArt!.resolve(sid, vis);
      this.pickSid[sid] = r.sid; this.pickFlags[sid] = r.flags; this.pickStamp[sid] = this.pickEpoch;
    }
    out.sid = this.pickSid[sid]!; out.flags = this.pickFlags[sid]!;
    return out;
  }
  /** occlusion fade state per entity index (smoothed 0..1) */
  private occT = new Float32Array(1024); private occLast = -1;
  private silVbo: WebGLBuffer | null = null; private silVao: WebGLVertexArrayObject | null = null;
  private silInst = new Float32Array(INSTANCE_FLOATS); private silOn = false;
  private focusScr: [number, number] = [0, 0];
  private occ: { occAmount: (i: number, hit: boolean) => number; peek: (i: number) => number; overlapsFocus: (l: number, r: number, t: number, b: number) => boolean; occOn: boolean; fk: number } =
    { occAmount: () => 0, peek: () => 0, overlapsFocus: () => false, occOn: false, fk: 0 };
  /** Character layer cache (per entity; re-resolved on Appearance change or facing bucket change). */
  layerCache: LayerCache | null = null;
  /** ADR-825: per-entity facing-angle hysteresis (~12° deadzone) to stop 4/8-way boundary flicker. */
  private facingHyst?: FacingHysteresis;
  /** Per-entity phase-integrated locomotion cadence tracker (speed-proportional, Walk<->Run continuity). */
  private animPhase?: AnimPhaseTracker;
  /** Character layers: outline mode ("union" = one outline around body+layers, "body" = body only); crowd LOD zoom. */
  characterOpts = { outline: "union" as "union" | "body", minorLayerMinZoom: 0.75,
    /** ADR-269: character-only union silhouette outline (atlas texels; 0 = off) + RGBA colour, drawn even with the global
     *  sprite outline off so survivors / AI humans / zombies read a little darker and more defined against the world. */
    outlineWidthPx: CHARACTER_OUTLINE.widthPx, outlineColor: [...CHARACTER_OUTLINE.color] as [number, number, number, number],
    /** face/eyes layers (FACE_LAYER): LOD bias (negative = sharper when minified), contrast around mid-grey, darkness bypass 0..1 */
    faceMipBias: -0.75, faceContrast: 1.12, faceUnlit: 0.3 };
  /** Per-frame stats: characters with Appearance drawn, extra layer instances pushed. */
  characters = 0; layerInstances = 0;
  /** ?diag: local player + characters within PRIO_NEAR this frame (layer count, resident pages, worst pool scale). */
  readonly nearInfo: { e: number; d: number; layers: number; resident: number; drawn: number; scale: number; missing: string[] }[] = Array.from({ length: 8 }, () => ({ e: -1, d: 0, layers: 0, resident: 0, drawn: 0, scale: 1, missing: [] }));
  nearN = 0;
  /** Fallback step 2: only the nearest `maxDressed` layered characters (to the view centre) draw their wearables; the rest body-only. */
  maxDressed = Infinity;
  /** Dress-capped characters still draw their face/eyes layers (small pages; a faceless body reads as a mannequin). */
  dressFaces = true;
  /** Characters drawn body-only by the maxDressed cap last frame. */
  dressCapped = 0;
  private dressD2 = new Float32Array(64); private dressN = 0; private dressCut = Infinity; private dressDrawn = 0;
  private layerRes = newResolved();
  /** Entities whose pieces are currently cut away (debug/stat). */
  cutawayActive = false;
  /** Night-only emissive gate (GameplayBindings.nightEmissive.gate), latched in prepare. */
  nightGate = 1;

  constructor(private gl: WebGL2RenderingContext, private iso: IsoConfig, private zFactor: number) {
    this.prog = createProgram(gl, VS, FS, "sprites");
    this.vbo = gl.createBuffer()!;
    this.vao = this.makeVao(this.vbo);
    this.ensure(4096);
  }

  private makeVao(vbo: WebGLBuffer): WebGLVertexArrayObject {
    const gl = this.gl; const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    for (let a = 0; a < 10; a++) { gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 4, gl.FLOAT, false, INSTANCE_FLOATS * 4, a * 16); gl.vertexAttribDivisor(a, 1); }
    gl.bindVertexArray(null);
    return vao;
  }

  private ensure(n: number): void {
    if (n <= this.capacity) return;
    let c = Math.max(this.capacity, 1024); while (c < n) c *= 2;
    c = Math.min(c, 65536);
    const tmp = new Float32Array(c * INSTANCE_FLOATS); tmp.set(this.tmp.subarray(0, Math.min(this.tmp.length, tmp.length)));
    const keys = new Uint32Array(c); keys.set(this.sortKeys.subarray(0, Math.min(this.sortKeys.length, c)));
    this.capacity = c; this.tmp = tmp; this.sortKeys = keys; this.inst = new Float32Array(c * INSTANCE_FLOATS);
    const rt = new Uint8Array(c); rt.set(this.route.subarray(0, Math.min(this.route.length, c))); this.route = rt;
  }

  /** Append one dynamic instance. */
  /**
   * Faded occluders (fade mode, occlusion > 0.5) go to a separate late batch drawn after the focus silhouette with
   * depth writes off, so the silhouette only shows behind occluders that are still opaque.
   */
  // ---- camper interior pass (interiorPass.ts): floor -> occupants -> cutaway walls, drawn after the world, depth test off ----
  /** Interior regions active this frame (vehicles whose cutaway is open for the local player); set by the renderer. */
  interiorRegions: InteriorRegion[] = [];
  /** Sprite ids routed as interior floor (the vehicle's _int cutaway segments). */
  interiorFloorIds = new Set<number>();
  /** Art wall piece (camper_interior_wall) placed along the long sides; -1 = none. */
  interiorWallSprite = -1;
  /** Near walls dropped instead of faded. */
  interiorCut = false;
  private route = new Uint8Array(0); private curRoute = 0;
  private intBuf = new Float32Array(0); private intCount = 0; private intVbo: WebGLBuffer | null = null; private intVao: WebGLVertexArrayObject | null = null;
  private intKeys: number[] = []; private intRoutes: number[] = []; private intIdx: number[] = [];
  private late: number[] = []; private lateVbo: WebGLBuffer | null = null; private lateVao: WebGLVertexArrayObject | null = null; private lateCount = 0;
  private pushOcc(o: Float32Array | number[], src: number, occT: number, mode: "fade" | "dither"): void {
    if (mode === "fade" && occT > 0.5) { for (let q = 0; q < INSTANCE_FLOATS; q++) this.late.push(o[src + q]!); }
    else this.push(o, src);
  }
  private push(o: Float32Array | number[], src: number): void {
    if (this.n >= this.capacity) { if (this.capacity >= 65536) return; this.ensure(this.n + 1); }
    const d = this.n * INSTANCE_FLOATS; const t = this.tmp;
    for (let q = 0; q < INSTANCE_FLOATS; q++) t[d + q] = o[src + q]!;
    const key = t[d + 2]!;
    const qd = Math.max(0, Math.min(65535, ((key - this.depthMin) / this.depthRange) * 65535)) | 0;
    this.sortKeys[this.n] = ((qd << 16) | this.n) >>> 0;
    this.route[this.n] = this.curRoute;
    this.n++;
  }

  /** screen-x wind direction (-1..1), strength 0..1; set by the renderer each frame. */
  /** ADR-647: 1x1x1 dummy arrays bound for palette classes with no textures (flag off / pool absent):
   *  the palette uniforms are active in the shader, so they must hold valid textures of the right kind. */
  private palDummyInt: WebGLTexture | null = null;
  private palDummyRgba: WebGLTexture | null = null;
  private palInfoDummyTex: WebGLTexture | null = null;
  /** ADR-647: 1x1 routing dummy (class -1 = no palette) for draws before the first atlas upload. */
  private palInfoDummy(): WebGLTexture {
    if (this.palInfoDummyTex) return this.palInfoDummyTex;
    const gl = this.gl; const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([0, 0, 0, -1]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.palInfoDummyTex = t;
    return t;
  }
  private palDummy(kind: "int" | "rgba"): WebGLTexture {
    const got = kind === "int" ? this.palDummyInt : this.palDummyRgba;
    if (got) return got;
    const gl = this.gl; const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, kind === "int" ? gl.RG8UI : gl.RGBA8, 1, 1, 1);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    if (kind === "int") this.palDummyInt = t; else this.palDummyRgba = t;
    return t;
  }
  windVec = new Float32Array([1, 0]);
  /** Normalized screen-space wind (sx, sy), seasonal freqMul, seasonal stiffBias. */
  windDir = new Float32Array([1, 0, 1, 0]);
  /** Live world wind speed (tiles/s) for windsock inflation stage 0..3. */
  windSpeed = 0;
  /** Live 8-way view-space wind direction suffix for directional windsock/vane art. */
  windDirName: WindDir8 = "e";
  /** Shadow colour (style.shadowTint or the grading keyframe's). */
  shadowColor = new Float32Array(3);
  private one = new Float32Array(INSTANCE_FLOATS);
  private writeOne(sx: number, sy: number, key: number, scale: number, r: ResolvedFrame, flags: number, seed: number, alpha: number,
    sliceL: number, sliceR: number, tint: number, footDy: number, shadowA: number, ghost: number, dmgOverlay: number, shadowW: number): Float32Array {
    const o = this.one;
    o[0] = sx; o[1] = sy; o[2] = key; o[3] = scale;
    o[4] = r.entry; o[5] = flags; o[6] = seed; o[7] = alpha;
    o[8] = r.ax; o[9] = r.ay; o[10] = sliceL; o[11] = sliceR;
    if (tint === 0) { o[12] = 1; o[13] = 1; o[14] = 1; } else { o[12] = ((tint >>> 24) & 255) / 255; o[13] = ((tint >>> 16) & 255) / 255; o[14] = ((tint >>> 8) & 255) / 255; }
    o[15] = footDy;
    o[16] = shadowA; o[17] = ghost; o[18] = dmgOverlay; o[19] = shadowW;
    o.fill(0, 20, INSTANCE_FLOATS);
    return o;
  }

  /** ADR-527 (2): emit one glass quad for a merged window rect (the WebGL2 twin of the Canvas2D merged glass).
   * The rect is clamped to the roofline first (shared with Canvas2D); the quad's key sits just above the riders
   * at every row of the window. The quad's pivot is on the rect's bottom edge, (y1 - pivotY) px below the
   * deepest rider's pivot, and each px of height adds zFactor / zStep to the vertex key, so the pivot key is
   * maxPivotKey less that drop plus GLASS_DEPTH_MARGIN (ADR-528: the old maxKey + maxBelt * zPerPx + HELD_BIAS
   * added the beltline drop the vertex shader already adds per row, lifting the quad ~0.26 above the riders —
   * enough to tint over a pedestrian within ~half a tile in front of the window. The margin is the same at
   * every window row and for every rider: the deepest rider's margin is exactly GLASS_DEPTH_MARGIN, and other
   * riders' margins are larger by their key/pivot offsets. The quad casts no shadow (shadow alpha 0) and
   * carries NoOutline | GLASS_QUAD; the fragment shader outputs flat glass tint + screen-anchored sheen for it
   * and ignores the texel. */
  emitWindowGlassQuad(acc: WindowGlassAcc): void {
    const rect = clampGlassRectToRoofline(acc, acc.roof);
    if (!rect) return;
    const zPerPx = this.zFactor / this.iso.zStep;
    const key = acc.maxPivotKey - (acc.y1 - acc.pivotY) * zPerPx + GLASS_DEPTH_MARGIN;
    const q = windowGlassQuad(rect, key, acc.frame);
    if (!q) return;
    const o = this.writeOne(q.x, q.y, q.key, q.scale, { entry: q.entry, ax: q.ax, ay: q.ay } as ResolvedFrame, SpriteFlag.NoOutline | GLASS_QUAD, 0, 1, q.sliceL, q.sliceR, 0, 0, 0, 0, 0, 0);
    o[39] = q.topClip;
    this.push(o, 0);
  }

  private layerBase = new Float32Array(INSTANCE_FLOATS);
  /** Layer tint: primary -> rgb 12..14, secondary -> 28..30, mode+1 / strength / saturation -> 33..35. multiply / lerp
   *  colours are divided by the layer's tintNeutral here (see layerTint). */
  private writeLayerTint(o: Float32Array, l: CachedLayer): void {
    const t = l.tint; const d = l.mode === 0 || l.mode === 3 ? 1 / l.neutral : 1;
    if (t === 0) { o[12] = o[13] = o[14] = 1; } else { o[12] = ((t >>> 24) & 255) / 255 * d; o[13] = ((t >>> 16) & 255) / 255 * d; o[14] = ((t >>> 8) & 255) / 255 * d; }
    writeTint2(o, l.tint2);
    if (l.tint2 !== 0 && d !== 1) { o[28] = o[28]! * d; o[29] = o[29]! * d; o[30] = o[30]! * d; }
    o[33] = t === 0 && l.tint2 === 0 ? 0 : l.mode + 1; o[34] = l.strength; o[35] = l.saturation;
  }
  private heldRes = newResolved();
  /** debug: held items [with item, with hand anchor, drawn] since start */
  readonly heldStats: [number, number, number] = [0, 0, 0];
  /** debug: off-hand items [with item, with anchor, drawn, drawn on the mirrored-handR fallback (no handL art)] since start */
  readonly offHandStats: [number, number, number, number] = [0, 0, 0, 0];
  /**
   * Held item: pivot (grip) at the hand anchor of the character's current frame, rotated by the anchor angle, sorted just
   * behind / in front of the character, mirrored with the character's flipX. No anchor for the frame = not drawn.
   */
  private emitHeld(atlas: AtlasManager, heldOf: (item: number) => number | undefined, item: number, body: ResolvedFrame, sx: number, sy: number, key: number,
    scale: number, facing: number, flip: boolean, fade: number, occT: number, mode: "fade" | "dither", lift = 0, off = false, animT = 0, socket?: string, tint = 0, pose?: HeldPose): void {
    if (!item) return; const hid = heldOf(item); if (hid === undefined) return; const st = off ? this.offHandStats : this.heldStats; st[0]++;
    let h: HandAnchor | undefined; let behind: boolean;
    if (socket) { h = atlas.handOf(body, socket); if (!h) return; behind = h.behind; }
    else if (off) { const a = offHandAnchor((b: ResolvedFrame, n?: string) => atlas.handOf(b, n), body); if (!a) return; h = a.anchor; behind = offHandBehind(facing, h.behind); if (a.fallback) this.offHandStats[3]++; }
    else { h = atlas.handOf(body); if (!h) return; behind = h.behind; }
    st[1]++;
    const r = this.heldRes; const hfa = atlas.fireAnim(hid); const pa = pose ? atlas.namedAnim(hid, pose.anim) : -1; // ADR-835: a named pose (rod cast / bend / lift) plays on its own clock
    if (!(pa >= 0 ? atlas.resolve(hid, pa, facing, pose!.t, 0, r) : atlas.resolve(hid, hfa >= 0 ? hfa : 0, facing, hfa >= 0 ? animT : 0, 0, r))) return; st[2]++; // ADR-218: held torches flicker (render clock)
    // ADR-270: sprite origin is a packing pivot, not necessarily the visible handle.
    // Rebase before rotation/mirroring so the authored grip lands exactly on either hand.
    if (!socket) { const grip = atlas.handOf(r, "grip"); if (grip) { r.ax = grip.x; r.ay = grip.y; } }
    const m = flip ? -1 : 1;
    const hx = sx + (h.x - body.ax) * scale * m, hy = sy + (h.y - body.ay) * scale;
    // Task 25: dye tint is packed 0xRRGGBB; writeOne wants (r<<24)|(g<<16)|(b<<8). 0 = no tint.
    const o = this.writeOne(hx, hy, key + (behind ? -HELD_BIAS : HELD_BIAS), scale, r, (flip ? SpriteFlag.FlipX : 0) | SpriteFlag.NoOutline | (atlas.isCrisp(r.atlas) ? CRISP : 0), 0, fade, -OPEN, OPEN, tint ? (tint << 8) >>> 0 : 0, 0, 0, 0, 0, 0);
    // anchor (pivot) height above the body pivot keeps the item's depth on the body's column
    o[15] = (body.ay - h.y) * scale + lift; o[32] = (h.angle * Math.PI / 180) * m; o[27] = occT;
    const rodKey = o[2]!, rodAngle = o[32]!, rodCell = r.frame; // read before pushOcc / the dot writes reuse this.one
    this.pushOcc(o, 0, occT, mode);
    if (pose?.line && !off && !socket) this.emitHeldLine(atlas, pose.line, hx, hy, rodKey, rodAngle, rodCell, m < 0, scale, fade);
  }

  private lineRes = newResolved(); private lineXY = new Float32Array(LINE_MAX_DOTS * 2); private lineT = new Float32Array(LINE_MAX_DOTS); private lineTip = { x: 0, y: 0 };
  /**
   * ADR-835: the fishing line: 1-art-pixel dots from the rod tip of the cell just drawn (rotated about the grip like the vertex shader
   * rotates the sprite) to the projected water point, depth key blended from the rod's to the end point's so the line sorts like the
   * bobber at the water and like the rod at the hand.
   */
  private emitHeldLine(atlas: AtlasManager, ln: NonNullable<HeldPose["line"]>, hx: number, hy: number, rodKey: number, angle: number, cell: number, flip: boolean, scale: number, fade: number): void {
    const tip = this.lineTip; if (!rodTipOffset(cell, flip, angle, scale, tip, ln.tips)) return;
    if (!atlas.resolve(ln.dot, 0, 0, 0, 0, this.lineRes)) return;
    const vq = (this.iso.view ?? 0) & 3, vc = VIEW_COS[vq]!, vs = VIEW_SIN[vq]!;
    const xu = vc * ln.x - vs * ln.y, xv = vs * ln.x + vc * ln.y;
    let ex = (xu - xv) * (this.iso.tileW / 2) + ln.dx, ey = (xu + xv) * (this.iso.tileH / 2) - ln.z * this.iso.zStep + ln.dy;
    const endKey = xu + xv + ln.z * this.zFactor + 0.05 + HELD_BIAS;
    const x0 = Math.round(hx + tip.x), y0 = Math.round(hy + tip.y);
    const u = ln.flight; if (u !== undefined && u < 1) { const k = Math.max(0, u); ex = x0 + (ex - x0) * k; ey = y0 + (ey - y0) * k - (ln.arc ?? 0) * 4 * k * (1 - k); } // cast flight: the free end arcs from the tip to the water
    const n = lineDots(x0, y0, Math.round(ex), Math.round(ey), ln.sag, this.lineXY, this.lineT);
    const k0 = rodKey + HELD_BIAS * 0.5;
    for (let i = 0; i < n; i++) {
      const o = this.writeOne(this.lineXY[i * 2]!, this.lineXY[i * 2 + 1]!, k0 + (endKey - k0) * this.lineT[i]!, 0.25, this.lineRes, SpriteFlag.NoOutline | CRISP, 0, fade, -OPEN, OPEN, 0, 0, 0, 0, 0, 0);
      this.push(o, 0);
    }
  }

  /** CPU phase: gather, interpolate, resolve, cull, sort. */
  prepare(cx: PrepareContext): void {
    const { world, alpha, rect, atlas } = cx;
    this.frameNo++;
    this.n = 0; this.depthMin = cx.depthMin; this.depthRange = cx.depthRange;
    // ADR-527 (2): one merged window rect per vehicle for the glass quad, flushed before the sort
    const glassAcc = new Map<number, WindowGlassAcc>();
    if (!atlas.registry) { this.visible = 0; return; }
    const sp = world.store(Sprite), tr = world.store(Transform), pv = world.store(PrevTransform);
    const sh = world.store(Shadow), oc = world.store(Occluder), ls = world.store(LightSource);
    const an = cx.bindings.animState ? world.store(cx.bindings.animState) : null;
    const wet = cx.bindings.wetness ? world.store(cx.bindings.wetness) : null;
    const bt = cx.bindings.bodyTemp ? world.store(cx.bindings.bodyTemp) : null;
    const exh = cx.bindings.exhausted ? world.store(cx.bindings.exhausted) : null;
    const eq = cx.bindings.equipment ? world.store(cx.bindings.equipment) : null; const heldOf = cx.bindings.heldSprite;
    const litSt = cx.bindings.lit && world.isRegistered(cx.bindings.lit) ? world.store(cx.bindings.lit) : null;
    const bn = cx.bindings.burning && world.isRegistered(cx.bindings.burning) ? world.store(cx.bindings.burning) : null; const litData = litSt?.data as Record<string, ArrayLike<number>> | undefined;
    const oh = cx.bindings.offHand ? world.store(cx.bindings.offHand) : null; const offOf = cx.bindings.offHandSprite ?? heldOf;
    const t2s = world.isRegistered(TintSecondary) ? world.store(TintSecondary) : null;
    const tns = world.isRegistered(TintNeutral) ? world.store(TintNeutral) : null; // ADR-519 paint contract
    const sa = world.isRegistered(SpriteAlpha) ? world.store(SpriteAlpha) : null; // ADR-238 despawn fade
    const apB = cx.bindings.appearance; const ap0 = apB && world.isRegistered(apB.def) ? world.store(apB.def) : null; const ap = ap0 && (ap0.data as Record<string, unknown>).version ? ap0 : null;
    atlas.beginFrame();
    // ADR-576: static-node row cache housekeeping (lazy init: headless Object.create stubs skip the
    // class-field initializers). A new registry (hot reload / test swap) invalidates every row; the size
    // guard mirrors pieceCache's — slots recycle as entities die, so the map stays bounded by live sprites.
    this.nodeCache ??= new Map(); this.nodeSig ??= new Float64Array(NODE_SIG_N);
    this.nodeCacheHits ??= 0; this.nodeCacheBuilds ??= 0;
    if (this.nodeCacheReg !== atlas.registry) { this.nodeCache.clear(); this.nodeCacheReg = atlas.registry; }
    if (this.nodeCache.size > sp.size * 2 + 64) this.nodeCache.clear();
    if (apB && (!this.layerCache || this.layerCache.binding !== apB)) {
      this.layerCache?.clear();
      const lc = (this.layerCache = new LayerCache(apB));
      // streamed wearable pages are refcounted by the cached layer sets (released on change / prune)
      lc.onLayers = (prev, next) => { if (next) for (const l of next) atlas.retainSprite(l.sprite); if (prev) for (const l of prev) atlas.releaseSprite(l.sprite); };
    }
    const apData = ap ? ap.data as Record<string, ArrayLike<number>> : null; const apLen = ap ? (ap as unknown as { lengths: Record<string, number> }).lengths : {};
    const apVer = apData?.version ?? null;
    const lodMinor = (cx.zoom ?? 1) < this.characterOpts.minorLayerMinZoom; const hitOf = cx.bindings.hitFlash;
    const outlineOn = (cx.style.outline.enabled || this.characterOpts.outlineWidthPx > 0) && this.characterOpts.outline === "union";
    this.streamPlaceholders = 0; this.streamBodyFallbacks = 0; this.characters = 0; this.layerInstances = 0; this.nearN = 0;
    // nearest-N cutoff from last frame's candidate distances (one frame lag, no per-frame sort of all sprites)
    this.dressCut = nearestCutoff(this.dressD2, this.dressN, this.maxDressed); this.dressN = 0; this.dressDrawn = 0; this.dressCapped = 0;
    if (this.layerCache && (this.frameNo & 255) === 0) this.layerCache.prune((e) => world.isAlive(e));
    const hw = this.iso.tileW / 2, hh = this.iso.tileH / 2, zs = this.iso.zStep, zf = this.zFactor;
    // ADR-253 view rotation: projections / depth keys use view coords (u, v) = R_q (x, y); art facings get + q quarter turns;
    // world coords stay for distances, interiors, streaming priority. q = 0: u = x, v = y (bit-identical to before).
    const vq = (this.iso.view ?? 0) & 3, vc = VIEW_COS[vq]!, vs = VIEW_SIN[vq]!, vFace = vq * (Math.PI / 2);
    const margin = 256;
    const r0x = rect.x0 - margin, r1x = rect.x1 + margin, r0y = rect.y0 - margin * 0.5, r1y = rect.y1 + margin * 2;
    const tx = tr.data.x, ty = tr.data.y, tz = tr.data.z, tf = tr.data.facing;
    const px = pv.data.x, py = pv.data.y, pz = pv.data.z, pf = pv.data.facing;
    const tickTime = world.tick - 1 + alpha;
    const res = this.res;
    const blobW = cx.style.blobShadow.widthFactor;
    const src = cx.transformSource; const xf = this.xf;

    // focus (local player) for occluder fading + cutaway
    let fx = 1e9, fy = 1e9, fk = -1e9, fwx = 0, fwy = 0, fwz = 0, hasFocus = false;
    if (this.focusEntity >= 0 && world.isAlive(this.focusEntity)) {
      const fi = entityIndex(this.focusEntity); const ts = tr.slot(fi);
      if (ts >= 0) {
        const ps = pv.slot(fi);
        fwx = ps >= 0 ? px[ps]! + (tx[ts]! - px[ps]!) * alpha : tx[ts]!;
        fwy = ps >= 0 ? py[ps]! + (ty[ts]! - py[ps]!) * alpha : ty[ts]!;
        fwz = ps >= 0 ? pz[ps]! + (tz[ts]! - pz[ps]!) * alpha : tz[ts]!;
        if (cx.transformSource?.entities.has(this.focusEntity) && cx.transformSource.sample(world, this.focusEntity, alpha, this.xf)) { fwx = this.xf[0]!; fwy = this.xf[1]!; fwz = this.xf[2]!; }
        const fu = vc * fwx - vs * fwy, fv = vs * fwx + vc * fwy;
        fx = (fu - fv) * hw; fy = (fu + fv) * hh - fwz * zs - 20; fk = fu + fv + fwz * zf; hasFocus = true;
      }
    }
    const playerLevel = hasFocus ? terrainZToFloor(fwz, Math.max(0, cx.groundZAt?.(Math.floor(fwx), Math.floor(fwy)) ?? 0)) : 0;
    // ADR-381: the cutaway region is recomputed only when its inputs change — the player tile/level, or the
    // cover content (gridless path: PieceCoverIndex.fingerprint, bumped per piece added) / grid version
    // (grid path: BuildingGrid.version, bumped on place/remove). A standing-still player indoors used to pay
    // a 600-tile BFS with a string key per tile every frame; the region is read-only downstream, so returning
    // the cached Set is safe.
    let cut: Set<number> | null = null;
    if (hasFocus) {
      const ctx = Math.floor(fwx), cty = Math.floor(fwy);
      const cc = this.cutCache;
      if (cx.grid) {
        if (!cc || cc.grid !== cx.grid || cc.tx !== ctx || cc.ty !== cty || cc.level !== playerLevel || cc.rev !== cx.grid.version) {
          cut = cutawayRegion(cx.grid, ctx, cty, playerLevel, 600, (sid) => atlas.isRoof(sid));
          this.cutCache = { grid: cx.grid, tx: ctx, ty: cty, level: playerLevel, rev: cx.grid.version, fp: 0, size: 0, result: cut };
        } else cut = cc.result;
      } else if (!cc || cc.grid !== undefined || cc.tx !== ctx || cc.ty !== cty || cc.level !== playerLevel || cc.fp !== this.cover.fingerprint || cc.size !== this.cover.size) {
        cut = this.cover.region(ctx, cty, playerLevel);
        this.cutCache = { grid: undefined, tx: ctx, ty: cty, level: playerLevel, rev: 0, fp: this.cover.fingerprint, size: this.cover.size, result: cut };
      } else cut = cc.result;
    }
    this.cutawayActive = !!cut;
    const hideOtherStory = (x: number, y: number, z: number): boolean => {
      if (!cut) return false;
      const tx = Math.floor(x), ty = Math.floor(y);
      if (!cut.has(tileKey(tx, ty))) return false;
      return terrainZToFloor(z, Math.max(0, cx.groundZAt?.(tx, ty) ?? 0)) !== playerLevel;
    };
    // focus screen rect (from its current frame; fallback 32x56) for the occlusion test
    const occ = cx.style.occlusion; const occOn = occ.enabled && hasFocus;
    let fl = 0, fr = 0, ft = 0, fb = 0;
    if (occOn) {
      const fsl = sp.slot(entityIndex(this.focusEntity));
      const ok = fsl >= 0 && atlas.resolve(sp.data.spriteId[fsl]!, -1, 0, 0, sp.data.frameId[fsl]!, res);
      const sc = fsl >= 0 ? sp.data.scale[fsl]! || 1 : 1;
      const w = ok ? res.w * sc : 32, h = ok ? res.h * sc : 56, ax = ok ? res.ax * sc : 16, ay = ok ? res.ay * sc : 56;
      const fu = vc * fwx - vs * fwy, fv = vs * fwx + vc * fwy; const sx0 = (fu - fv) * hw, sy0 = (fu + fv) * hh - fwz * zs;
      fl = sx0 - ax + w * 0.2; fr = sx0 - ax + w * 0.8; ft = sy0 - ay + h * 0.1; fb = sy0 - ay + h * 0.95;
      this.focusScr = [sx0, sy0 - Math.min(ay, h) * 0.5];
    }
    const dtOcc = this.occLast < 0 ? 1 : Math.min(0.25, Math.max(0, cx.now - this.occLast)); this.occLast = cx.now;
    const occStep = Math.min(1, dtOcc * occ.fadeSpeed);
    /** Smoothed occlusion amount for entity index i given whether it occludes this frame. */
    const occAmount = (i: number, hit: boolean): number => {
      if (i >= this.occT.length) { const n = new Float32Array(Math.max(i + 1, this.occT.length * 2)); n.set(this.occT); this.occT = n; }
      const v = this.occT[i]! + ((hit ? 1 : 0) - this.occT[i]!) * occStep;
      this.occT[i] = v < 0.004 ? 0 : v; return this.occT[i]!;
    };
    /** Screen rect [l, r] x [t, b] of a sprite overlaps the focus rect. */
    const overlapsFocus = (l: number, r: number, t: number, b: number): boolean => occOn && r > fl && l < fr && b > ft && t < fb;
    this.silOn = false; this.late.length = 0;
    this.occ = { occAmount, peek: (i: number): number => this.occT[i] ?? 0, overlapsFocus, occOn, fk };

    // ADR-575: resource prefetch ring — mirrors the character wardrobe ring in emitSprite (same
    // PREFETCH_RING_PX band outside the draw margin, same PREFETCH_EVERY stagger, same priority pad):
    // a STATIC stream sprite (no Appearance — characters have their own ring; no AnimState — animals
    // already load at the wider STREAM_MARGIN_ANIMAL_PX) in the ring band requests its page ahead of
    // entry, so the sheet is resident by the time the sprite is drawn. Missing pages only: a resident
    // page's LRU priority is never rewritten by a padded touch, and a loading page is on its way.
    // What the stream-margin resolve did NOT cover before this: beyond the keep margin (512 px for
    // resources) nothing was ever requested — a page started loading only inside the 256 px load margin.
    const ringPrefetch = (i: number, sid: number, sx: number, sy: number, prio: number): void => {
      if (ap && ap.slot(i) >= 0) return;
      if (an && an.slot(i) >= 0) return;
      if (((this.frameNo + i) % PREFETCH_EVERY) !== 0) return;
      if (sx < r0x - PREFETCH_RING_PX || sx > r1x + PREFETCH_RING_PX || sy < r0y - PREFETCH_RING_PX || sy > r1y + PREFETCH_RING_PX) return;
      const info = atlas.pageInfo?.(sid); if (!info?.streamed || info.state !== "missing") return;
      atlas.streamNear(sid, true, prio + PREFETCH_PRIO_PAD); this.prefetches++;
    };
    /** ADR-575: ring-band visit for a sprite in a chunk outside the draw set (spatial path): position
     *  + stream check only, never a draw. Static nodes do not interpolate, so the current transform is
     *  the drawn position. */
    const ringVisit = (k: number): void => {
      const i = entityIndex(sp.dense[k]!); const ts = tr.slot(i); if (ts < 0) return;
      const x = tx[ts]!, y = ty[ts]!, z = tz[ts]!;
      const vu = vc * x - vs * y, vv = vs * x + vc * y;
      const sid = this.seasonPick(atlas, sp.data.spriteId[k]!, x, y).sid;
      if (!atlas.isStreamSprite(sid)) return;
      ringPrefetch(i, sid, (vu - vv) * hw, (vu + vv) * hh - z * zs, hasFocus ? (x - fwx) * (x - fwx) + (y - fwy) * (y - fwy) : Infinity);
    };

    // ---- ADR-576: static resource-node row cache ----
    /** If sprite slot k is a cacheable static node, fill this.nodeSig with its row signature and return the
     *  season-picked sprite id; else return -1. Cacheable = nothing about the sprite can change outside the
     *  signature: no Appearance (paper doll), no AnimState, no transform-source override, no interpolation
     *  (PrevTransform absent or identical), no Occluder / lit-fire / SpriteAlpha / wetness / body-temp /
     *  exhaustion / dye / paint / equipment / off-hand bindings, no live hit flash, not the focus entity,
     *  and the picked art is NOT stream-paged (a stream page's residency flips outside the signature —
     *  those sprites keep the dynamic path, placeholders and all). */
    const staticNodeSig = (k: number): number => {
      const e = sp.dense[k]!; const i = entityIndex(e);
      if (e === this.focusEntity) return -1;
      const ts = tr.slot(i); if (ts < 0) return -1;
      if (ap && ap.slot(i) >= 0) return -1;
      if (an && an.slot(i) >= 0) return -1;
      if (src && src.entities.has(e)) return -1;
      const x = tx[ts]!, y = ty[ts]!, z = tz[ts]!, f = tf[ts]!;
      const ps = pv.slot(i);
      if (ps >= 0 && (px[ps]! !== x || py[ps]! !== y || pz[ps]! !== z || pf[ps]! !== f)) return -1;
      if (oc.slot(i) >= 0) return -1;
      if (litSt && litSt.slot(i) >= 0) return -1;
      if (sa && sa.slot(i) >= 0) return -1;
      if (wet && wet.slot(i) >= 0) return -1;
      if (bt && bt.slot(i) >= 0) return -1;
      if (exh && exh.slot(i) >= 0) return -1;
      if (t2s && t2s.slot(i) >= 0) return -1;
      if (tns && tns.slot(i) >= 0) return -1;
      if (eq && eq.slot(i) >= 0) return -1;
      if (oh && oh.slot(i) >= 0) return -1;
      if (hitOf && hitOf(e) > 0) return -1;
      const picked = this.seasonPick(atlas, sp.data.spriteId[k]!, x, y).sid; // ADR-747: per-tile stage
      if (atlas.isStreamSprite(picked)) return -1;
      const sg = this.nodeSig, ss = sh.slot(i), sn = this.season;
      sg[0] = i; sg[1] = sp.data.spriteId[k]!; sg[2] = sp.data.frameId[k]!; sg[3] = sp.data.flags[k]!;
      sg[4] = sp.data.tint[k]!; sg[5] = sp.data.scale[k]!; sg[6] = x; sg[7] = y; sg[8] = z; sg[9] = f;
      sg[10] = sn.spring; sg[11] = sn.summer; sg[12] = sn.fall; sg[13] = sn.winter; sg[14] = sn.art + 4 * picked; // ADR-747: the picked stage sprite is part of the row
      sg[15] = vq; sg[16] = atlas.layoutVersion;
      sg[17] = ss >= 0 ? sh.data.alpha[ss]! : -1; sg[18] = ss >= 0 ? sh.data.length[ss]! : 0; sg[19] = blobW;
      return picked;
    };
    /** Serve sprite slot k from the ADR-576 row cache. Returns true when the sprite is fully handled
     *  (drawn from its cached row, or correctly not drawn); false hands it to the full emitSprite path —
     *  no cached row yet, a stale signature, or a per-frame gate (occlusion fade) only the full path may
     *  advance. The gates below mirror emitSprite's order for an eligible sprite exactly: story cutaway,
     *  margin cull, interior route, markUsed, occlusion. */
    let sigReadyFor = -1; // ADR-899: slot whose nodeSig emitStaticNode just filled (emitWithCapture reuse)
    const emitStaticNode = (k: number): boolean => {
      if (!this.nodeCacheEnabled) return false;
      const picked = staticNodeSig(k); if (picked < 0) return false;
      sigReadyFor = k;
      const entry = this.nodeCache.get(k); if (!entry) return false;
      const sg = this.nodeSig;
      for (let q = 0; q < NODE_SIG_N; q++) if (sg[q] !== entry.sig[q]) return false;
      const x = sg[6]!, y = sg[7]!, z = sg[8]!;
      if (hideOtherStory(x, y, z)) return true;
      const row = entry.row, sx = row[0]!, sy = row[1]!;
      if (sx < r0x || sx > r1x || sy < r0y || sy > r1y) return true;
      this.curRoute = 0;
      for (const rg of this.interiorRegions) if (inInteriorRegion(rg, x, y)) { this.curRoute = this.interiorFloorIds.has(picked) ? InteriorRoute.Floor : InteriorRoute.Occupant; break; }
      atlas.markUsed(picked);
      if (entry.crisp) atlas.markUsedAt(entry.atlas);
      if (occOn) {
        // any live fade state belongs to the full path (it owns the smoothing); a fresh overlap starts there too
        if (this.occ.peek(sg[0]!) > 0) return false;
        const scale = sg[5]! || 1;
        if (row[9]! * scale >= occ.minHeightPx && !(sg[3]! & SpriteFlag.Footprint) && row[2]! > fk + 0.05) {
          const left = sx - row[8]! * scale, top = sy - row[9]! * scale;
          if (overlapsFocus(left, left + entry.w * scale, top, sy)) return false;
        }
      }
      this.pushOcc(row, 0, 0, occ.mode);
      this.nodeCacheHits++;
      return true;
    };
    /** emitSprite with ADR-576 capture: when the full path draws exactly one instance for a cacheable
     *  static node, keep that instance as the node's cached row for later frames. The row is the full
     *  path's own output, so a warm cache can only ever replay what the dynamic path would have written. */
    const emitWithCapture = (k: number): void => {
      sigReadyFor = -1;
      if (!(this.snowDepth >= 0.15) && (!bn || bn.size === 0) && emitStaticNode(k)) return;
      const n0 = this.n, late0 = this.late.length;
      emitSprite(k);
      if (!this.nodeCacheEnabled || this.n !== n0 + 1 || this.late.length !== late0) return;
      // ADR-899: reuse the signature emitStaticNode just computed for this slot instead of
      // recomputing it (seasonPick + ~15 slot probes per captured node per frame). Parity:
      // staticNodeSig only fills nodeSig; emitSprite never writes nodeSig, and the row being
      // captured was built from the pre-emit state the reused signature describes. When the
      // snow/burning gate skipped emitStaticNode (or it bailed before filling), recompute.
      if (sigReadyFor !== k && staticNodeSig(k) < 0) return;
      const rowOff = n0 * INSTANCE_FLOATS;
      if (this.res.entry !== this.tmp[rowOff + 4]) return; // the frame's last resolve was not this sprite's
      const row = new Float32Array(INSTANCE_FLOATS);
      row.set(this.tmp.subarray(rowOff, rowOff + INSTANCE_FLOATS));
      const sig = new Float64Array(NODE_SIG_N); sig.set(this.nodeSig);
      this.nodeCache.set(k, { sig, row, w: this.res.w, atlas: this.res.atlas, crisp: atlas.isCrisp(this.res.atlas) });
      this.nodeCacheBuilds++;
    };

    // ---- dynamic Sprite entities ----
    const emitSprite = (k: number): void => {
      const e = sp.dense[k]!; const i = entityIndex(e);
      const ts = tr.slot(i); if (ts < 0) return;
      const ps = pv.slot(i);
      let x = tx[ts]!, y = ty[ts]!, z = tz[ts]!, f = tf[ts]!;
      if (src && src.entities.has(e) && src.sample(world, e, alpha, xf)) { x = xf[0]!; y = xf[1]!; z = xf[2]!; f = xf[3]!; }
      else if (ps >= 0) { x = px[ps]! + (x - px[ps]!) * alpha; y = py[ps]! + (y - py[ps]!) * alpha; z = pz[ps]! + (z - pz[ps]!) * alpha; f = lerpAngle(pf[ps]!, f, alpha); }
      if (e !== this.focusEntity && hideOtherStory(x, y, z)) return;
      const vu = vc * x - vs * y, vv = vs * x + vc * y; f += vFace; // ADR-253: view position + art facing
      if (ps >= 0 || (src && src.entities.has(e))) f = (this.facingHyst ??= new FacingHysteresis()).filter(i, f, this.frameNo); // ADR-825
      const sx = (vu - vv) * hw, sy = (vu + vv) * hh - z * zs;
      let sid = sp.data.spriteId[k]!;
      const spk = this.seasonPick(atlas, sid, x, y); const seasonGr = spk.sid === sid && this.season.fall + this.season.winter > 0.002 ? SEASON_GROUND : 0; sid = spk.sid; const seasonFl = spk.flags;
      // ADR-817: swap burning/smoldering vegetation entities to dedicated ff_trees_* / ff_props sprites (streamed on demand).
      if (bn && atlas.registry) {
        const bsl = bn.slot(i);
        if (bsl >= 0 && bn.data.lit[bsl]) {
          let bKey: string | undefined; try { bKey = atlas.registry.ids.sprites.key(sp.data.spriteId[k]!); } catch { /* ignore */ }
          const wfKey = bKey ? wildfireVegetationSprite(bKey, bn.data.intensity[bsl]! <= 32 ? "smolder" : "burning") : undefined;
          const wfId = wfKey ? atlas.registry.ids.sprites.tryId(wfKey) : undefined;
          if (wfId !== undefined) sid = wfId;
        }
      } // ADR-239 (ADR-246: flat decals w/o season art get the ground pass)
      // manifest "stream" sheets: page in inside view + margin (animals: wider, they walk into view), keep resident inside
      // margin x STREAM_KEEP_FACTOR (hysteresis); outside both the page times out (AtlasManager.unloadIdleStream)
      const sprio = hasFocus ? (x - fwx) * (x - fwx) + (y - fwy) * (y - fwy) : Infinity;
      if (atlas.isStreamSprite(sid)) {
        const m = an && an.slot(i) >= 0 ? STREAM_MARGIN_ANIMAL_PX : STREAM_MARGIN_PX; const km = m * STREAM_KEEP_FACTOR;
        const inLoad = sx >= rect.x0 - m && sx <= rect.x1 + m && sy >= rect.y0 - m && sy <= rect.y1 + m;
        if (sx >= rect.x0 - km && sx <= rect.x1 + km && sy >= rect.y0 - km && sy <= rect.y1 + km)
          atlas.streamNear(sid, inLoad, sprio);
        // ADR-575: outside the load margin, the prefetch ring still requests a missing page ahead of
        // entry (staggered, padded priority); inside it, streamNear above already requested it.
        if (!inLoad) ringPrefetch(i, sid, sx, sy, sprio);
      }
      if (sx < r0x || sx > r1x || sy < r0y || sy > r1y) {
        // ADR-188: wardrobe/hair prefetch ring: a character walking toward the view requests its layer pages before it is
        // drawn, so it enters fully dressed (staggered: each entity every PREFETCH_EVERY frames)
        const pm = PREFETCH_RING_PX; const aps0 = ap ? ap.slot(i) : -1;
        if (aps0 >= 0 && this.layerCache && ((this.frameNo + i) % PREFETCH_EVERY) === 0 && sx >= r0x - pm && sx <= r1x + pm && sy >= r0y - pm && sy <= r1y + pm) {
          const ov = this.layerCache.binding.override?.(world, e) ?? null;
          const read = () => { const v = readAppearanceSlot(apData!, apLen, aps0); if (ov) { const parts = Array.from(v.parts); for (const [s2, w] of ov.parts) if (s2 >= 0 && s2 < parts.length) parts[s2] = w; return { ...v, parts }; } return v; };
          for (const l of this.layerCache.get(i, e, apVer![aps0]! + (ov ? ov.salt * 65536 : 0), f, read, {})) if (atlas.isStreamed(l.sprite)) { atlas.pageReady(l.sprite, sprio + PREFETCH_PRIO_PAD); this.prefetches++; }
        }
        // ADR-651: deferred-pool ring — an approaching zombie (no Appearance slot; characters are
        // covered by the wardrobe ring above, whose layer pass already requests their ride-pose
        // pages) requests its sheet ahead of entry: same band, stagger and priority pad as the
        // other rings, missing pages only. Without it a deferred sheet starts loading only on
        // the first drawn frame.
        if (aps0 < 0 && (atlas.isDeferredSprite?.(sid) || atlas.isZombieSprite?.(sid)) && ((this.frameNo + i) % PREFETCH_EVERY) === 0 && sx >= r0x - PREFETCH_RING_PX && sx <= r1x + PREFETCH_RING_PX && sy >= r0y - PREFETCH_RING_PX && sy <= r1y + PREFETCH_RING_PX) {
          const info = atlas.pageInfo?.(sid); if (info?.state === "missing") { atlas.pageReady(sid, sprio + PREFETCH_PRIO_PAD); this.prefetches++; }
        }
        return;
      }
      this.curRoute = 0;
      for (const rg of this.interiorRegions) if (inInteriorRegion(rg, x, y)) { this.curRoute = this.interiorFloorIds.has(sid) ? InteriorRoute.Floor : InteriorRoute.Occupant; break; }
      atlas.markUsed(sid); // hot/cold tiers: drawn-near-camera atlases stay (or are re-tiered) full res
      // character customization: resolved paper-doll layers (cached); the "body" layer replaces Sprite.spriteId
      let layers: CachedLayer[] | null = null; let bodyL: CachedLayer | null = null;
      let ch0: readonly string[] | undefined; let chSt = -1; // ADR-241 per-entity anim chain (+ the state it was picked for)
      const aps = ap ? ap.slot(i) : -1;
      if (aps >= 0 && this.layerCache) {
        // key (entity, Appearance.version, facing4); version wraps (u16) so the cache compares it for equality only
        // resolveLayers gets the body's current anim name (face/eyes expressions via faceAnims, ADR-082): the AnimState
        // anim resolved on the body sprite (re-resolved once when the body sprite's anim name differs from the guess)
        const as0 = an ? an.slot(i) : -1; const st0 = as0 >= 0 && an ? an.data.state[as0]! : -1;
        const ov = this.layerCache.binding.override?.(world, e) ?? null;
        const read = () => { const v = readAppearanceSlot(apData!, apLen, aps); if (ov) { const parts = Array.from(v.parts); for (const [s, w] of ov.parts) if (s >= 0 && s < parts.length) parts[s] = w; return { ...v, parts }; } return v; };
        const ver = apVer![aps]! + (ov ? ov.salt * 65536 : 0); // equality-only cache key (u16 version + gear salt)
        const expr = activeExpression(world as never, e, this.layerCache.binding);
        const ro = (anim: string | undefined) => ({ ...(anim !== undefined ? { anim } : {}), ...(expr !== undefined ? { expression: expr } : {}) });
        chSt = st0; ch0 = st0 >= 0 && cx.bindings.animChain ? cx.bindings.animChain(e, st0, (tickTime - an!.data.startTick[as0]!) / cx.tickHz) : undefined; // ADR-241
        let animName = st0 >= 0 ? atlas.animName(sid, atlas.chainAnim(sid, ch0, st0)) : undefined;
        layers = this.layerCache.get(i, e, ver, f, read, ro(animName));
        for (const l of layers) if (l.slot === "body") { bodyL = l; sid = l.sprite; break; }
        if (bodyL && st0 >= 0) { const nm = atlas.animName(sid, atlas.chainAnim(sid, ch0, st0)); if (nm !== animName) { animName = nm;
          layers = this.layerCache.get(i, e, ver, f, read, ro(nm)); bodyL = null;
          for (const l of layers) if (l.slot === "body") { bodyL = l; sid = l.sprite; break; } } }
        else if (bodyL && st0 < 0 && bodyL.animName) { layers = this.layerCache.get(i, e, ver, f, read, ro(bodyL.animName)); bodyL = null;
          for (const l of layers) if (l.slot === "body") { bodyL = l; sid = l.sprite; break; } }
      }
      if (bodyL && atlas.isStreamed(sid)) atlas.pageReady(sid, 0); // ADR-240: request a streamed (v2) body page at top priority (v1 body pages are paged in eagerly)
      if (bodyL) atlas.markUsed(sid); // the paper-doll body sheet is visible art too: keep it in the hot (full-res) tier
      let ok: boolean;
      const as = an ? an.slot(i) : -1;
      let st = -1, t = 0; let dollAnim = "";
      if (as >= 0 && an) {
        st = an.data.state[as]!; const baseRate = cx.bindings.animRate?.(e, st) ?? 1; const gSpeed = ps >= 0 ? Math.hypot(tx[ts]! - px[ps]!, ty[ts]! - py[ps]!) * cx.tickHz : -1; t = (this.animPhase ??= new AnimPhaseTracker()).sample(i, st, an.data.startTick[as]!, tickTime, cx.tickHz, baseRate, gSpeed, this.frameNo);
        // paper doll: body + wear play one shared anim (frame-aligned across multi-page sheets, e.g. swim/punch pages)
        if (st !== chSt) ch0 = cx.bindings.animChain?.(e, st, (tickTime - an.data.startTick[as]!) / cx.tickHz);
        const bai = bodyL && layers ? (ch0 ? atlas.sharedChainAnim(sid, layers, ch0, st) : atlas.sharedStateAnim(sid, layers, st)) : atlas.chainAnim(sid, ch0, st);
        ok = atlas.resolve(sid, bai, f, t, 0, res);
        // ADR-244 (b): a v2 combat/ranged/pose/sleep sheet streams; until its page is in, the doll plays the resident core
        // idle (body + every layer follow dollAnim), never a missing/placeholder body
        // ADR-322: the same while the lazy cz_ride body page streams in (requested here: only riders ever ask for it)
        if (bodyL && ok && res.atlas >= 0 && (!atlas.streamPageReady(res.atlas, sprio) || ((res.anim.startsWith("ride_") || res.anim.startsWith("crouch_")) && !atlas.pageReadyAt(res.atlas, sprio)))) { const ia = atlas.animIndex(sid, res.anim === "crouch_walk" ? "walk" : "idle"); /* ADR-388: a first crouch while moving keeps stepping (resident walk), never a sliding idle */ if (ia >= 0 && atlas.resolve(sid, ia, f, t, 0, res)) this.streamBodyFallbacks++; }
        if (bodyL) { dollAnim = res.anim; if (ok && res.atlas >= 0) atlas.markUsedAt(res.atlas); }
      } else {
        // ADR-218: a lit fire sprite (station bonfire: Fuel.lit, frame 0 = idle) loops its idle anim on the render clock
        const ls = litSt && !bodyL && sp.data.frameId[k]! === 0 ? litSt.slot(i) : -1; const fa = ls >= 0 && litData!.lit?.[ls] ? atlas.fireAnim(sid) : -1;
        ok = fa >= 0 ? atlas.resolve(sid, fa, f, fireAnimTime(cx.now, i), 0, res) : atlas.resolve(sid, bodyL ? atlas.animIndex(sid, bodyL.animName) : -1, f, 0, sp.data.frameId[k]!, res);
      }
      // stream sheet still loading: its placeholder (resident sprout/stub) or nothing
      if (ok && !bodyL && res.atlas >= 0 && !atlas.streamPageReady(res.atlas, sprio)) {
        const ph = atlas.placeholderOf(sid);
        if (ph < 0 && res.anim === "swim") {
          // Pack 1A: the streamed swim page (swim_animals / swim_pets) is still loading (the call above requested it): draw the
          // resident walk frames through the ADR-107 sunk-at-the-waterline fallback below instead of dropping the animal for a few frames.
          const wi = atlas.animIndex(sid, "walk");
          if (wi < 0 || !atlas.resolve(sid, wi, f, t, 0, res) || (res.atlas >= 0 && !atlas.streamPageReady(res.atlas, sprio))) return;
        } else {
          if (ph < 0) return;
          sid = ph; ok = atlas.resolve(ph, -1, f, 0, 0, res); this.streamPlaceholders++;
        }
      }
      if (!ok) return;
      // ADR-899: body instance residency gate, mirroring the layer plan's pageReadyAt below.
      // The body row was emitted unconditionally: when its page was evicted/refused (or the
      // ADR-244 idle fallback page was itself not resident) the row referenced a zeroed
      // frame-table entry — opaque black, or a greyscale-white ghost when the TintMask bit
      // survived over a zero mask. Layers keep drawing (each gated on its own page); the
      // body, its silhouette and the rider glass merge wait for the page. o0 is still built
      // as the layers' base (pivot/tint/status channels are geometric, not page state).
      const bodyReady = !bodyL || res.atlas < 0 || atlas.pageReadyAt(res.atlas, sprio);
      // ADR-241 seat socket: a v2 sit/vehicle frame's `seat` anchor (pelvis contact) lands on the entity position (the
      // vehicle seat socket) instead of the feet pivot; body + layers shift together. v1 frames have no seat: unchanged.
      let seatDx = 0, seatDy = 0;
      if (bodyL && (res.anim === "vehicle" || res.anim === "sit" || res.anim.startsWith("ride_"))) { /* ADR-319: ride_* seat on the mount seat */ const sa = atlas.handOf(res, SEAT_SOCKET); if (sa) { seatDx = sa.x - res.ax; seatDy = sa.y - res.ay; res.ax += seatDx; res.ay += seatDy; } }
      // ADR-244 (c): sleep_lie* frames sit on the bed (pivot = bed footprint centre + bedFits offset) and sort after it
      let bedBias = 0;
      if (bodyL && res.anim.startsWith("sleep_lie")) { const bf = cx.bindings.bedFit?.(e); if (bf) { res.ax -= bf.x; res.ay -= bf.y; seatDx -= bf.x; seatDy -= bf.y; bedBias = BED_SORT_EPS; } }
      const scale = sp.data.scale[k]! || 1;
      const key = vu + vv + z * zf + bedBias;
      // occlusion: tall sprites (or explicit Occluders) in front of the focus whose rect overlaps it
      let occT = 0, fade = 1;
      if (occOn && e !== this.focusEntity) {
        const os = oc.slot(i); const hgt = res.ay * scale;
        // characters / animated actors never auto-occlude (only tall static props); an explicit Occluder still opts in
        const actor = aps >= 0 || as >= 0;
        let hit = false;
        if ((os >= 0 || (hgt >= occ.minHeightPx && !actor && !(sp.data.flags[k]! & SpriteFlag.Footprint))) && key > fk + 0.05) { // Footprint (vehicles) only via explicit Occluder
          const left = sx - res.ax * scale, top = sy - res.ay * scale;
          hit = overlapsFocus(left, left + res.w * scale, top, sy);
        }
        // actors without an explicit Occluder never fade: also reset the smoothed state (entity indices are reused, e.g.
        // a character spawned on a destroyed tree's slot inherited its fade -> semi-transparent character in chars_lineup)
        if (actor && os < 0) { if (i < this.occT.length) this.occT[i] = 0; occT = 0; } else occT = occAmount(i, hit);
        // explicit Occluder.fade overrides the style alpha (fade mode); see occluderFade (Task 21)
        if (os >= 0 && occT > 0 && occ.mode === "fade") { fade = occluderFade(oc.data.fade[os]!, occT); occT = 0; }
      }
      const ss = sh.slot(i); const crisp = atlas.isCrisp(res.atlas); if (crisp) atlas.markUsedAt(res.atlas);
      else if (occOn && oc.slot(i) >= 0 && oc.data.fade[oc.slot(i)]! >= 1) atlas.markUsedAt(res.atlas); // ADR-152: never-fade props (campfire) keep their atlas hot
      let sAl = 1; if (sa) { const s2 = sa.slot(i); if (s2 >= 0) { sAl = Math.max(0, Math.min(1, sa.data.alpha[s2]!)); fade *= sAl; } } // ADR-238: whole-sprite fade
      // ADR-253 fallback: non-directional art (props, decor) mirrors on odd view quarters (no art for the other facings)
      const mir = (vq & 1) && !atlas.isDirectional(sid) ? SpriteFlag.FlipX : 0;
      const o0 = this.writeOne(sx, sy, key, scale, res, (sp.data.flags[k]! ^ mir) | (ls.slot(i) >= 0 ? SpriteFlag.BloomSource : 0) | (crisp ? CRISP : 0) | ((sp.data.flags[k]! & SpriteFlag.Flat) ? seasonGr : seasonFl), (i * 0.618034) % 1, fade, -OPEN, OPEN, sp.data.tint[k]! >>> 0, 0,
        ss >= 0 ? sh.data.alpha[ss]! * sAl : 0, 0, 0, ss >= 0 ? blobW * (sh.data.length[ss]! || 1) : 0);
      if (wet) { const s2 = wet.slot(i); if (s2 >= 0) { o0[20] = wet.data.level[s2]! / 255; if (o0[20] > 0.3) cx.statusFx?.("wet", x, y, z, o0[20]); } }
      if (bt) { const s2 = bt.slot(i); if (s2 >= 0) { o0[21] = bt.data.cold[s2]! / 255; o0[22] = bt.data.shivering[s2]! ? 1 : 0; o0[23] = (bt.data.heat[s2]! / 255) * cx.style.fx.flushStrength;
        if (o0[22] || o0[21] > COLD_BREATH) cx.statusFx?.("cold", x, y, z, Math.max(o0[21], o0[22] * 0.5)); else if (bt.data.heat[s2]! > 150) cx.statusFx?.("heat", x, y, z, bt.data.heat[s2]! / 255); } }
      if (exh) { const s2 = exh.slot(i); if (s2 >= 0) o0[31] = exh.data.level[s2]! / 255; }
      if (t2s) { const s2 = t2s.slot(i); if (s2 >= 0) writeTint2(o0, t2s.data.tint[s2]! >>> 0); }
      if (tns) { const s2 = tns.slot(i); if (s2 >= 0) writePaint(o0, sp.data.tint[k]! >>> 0, tns.data.neutral[s2]!, tns.data.strength[s2]!); }
      const sw = atlas.swayOf(sid);
      if (sw) { o0[24] = sw[0]!; o0[25] = sw[1]!; o0[26] = sw[2]!; }
      o0[27] = occT;
      if (hitOf) { const hf = hitOf(e); if (hf > 0) o0[18] = -Math.min(1, hf); }
      // ADR-107 swim fallback: no "swim" frames on this sprite -> walk frames, lower body clipped at the waterline + bob
      if (st === CoreAnimState.Swim && res.anim !== "swim") { o0[36] = res.ay * SWIM_CLIP; o0[37] = SWIM_BOB_PX; }
      // ADR-322: a rider on a swimming moose: clip the doll below the water row (px above the seat pivot; clip only, no sink)
      if (bodyL && res.anim.startsWith("ride_")) { const rc = cx.bindings.riderClip?.(e); if (rc !== undefined) { o0[36] = rc; o0[37] = -1; } }
      // ADR-518: a rider in a true-scale vehicle cab shows only through the window band (beltline .. roof underside)
      if (bodyL) { const rw = cx.bindings.riderWindow?.(e); if (rw) { const sc = sp.data.scale[k]! || 1; o0[36] = rw.bottom / sc; o0[37] = -1; o0[39] = rw.top > 0 ? rw.top / sc : 0; } }
      if (bodyL) this.writeLayerTint(o0, bodyL);
      // paper-doll depth: the vertex shader clamps the height term per vertex (max(hp, 0)), so a quad reaching below the
      // pivot gets a flatter interpolated depth slope than one that doesn't. Body and wear quads have different extents
      // (trimmed wear cells), so their slopes crossed and the body won below a straight line through the hat. Lift the whole
      // character by its below-pivot extent (same sliceFootDy channel held items use) so no vertex clamps: identical slope.
      // ...and the drawn key drops by the same lift x uZPerPx (paperDollDepth): pivot depth unchanged, so dressed characters
      // do not sort ahead of walls/props they stand behind. `key` (occlusion tests) is not changed.
      let dkey = key; if (bodyL) { const pd = paperDollDepth(key, res.h, res.ay, scale, this.zFactor / this.iso.zStep); o0[15] = pd.footDy; o0[2] = dkey = pd.key; }
      if (bodyReady && e === this.focusEntity && occ.silhouette) { this.silInst.set(o0.subarray(0, INSTANCE_FLOATS)); this.silInst[27] = 0; this.silInst[2] = silhouetteKey(dkey, layers?.length ?? 0); this.silOn = true; }
      if (bodyReady) this.pushOcc(o0, 0, occT, occ.mode); // ADR-899: see bodyReady gate above
      // ADR-527 (2): merge this rider's window rect into its vehicle's glass quad (the binding is a pure
      // lookup, so re-reading it here is cheap). The rect is the window's own outline in screen px (same as
      // the Canvas2D merged rect); the roofline is absolute from the first rider (the line is the same from
      // every rider: one z per def's cabin seats). maxPivotKey / pivotY track the deepest rider's UNDROPPED
      // pivot key and pivot screen-y (ADR-528: the quad's key is computed from those, not from dkey).
      if (bodyL && bodyReady) { const rw = cx.bindings.riderWindow?.(e); if (rw?.glass) { // ADR-899: glass quad carries the body frame entry
        const g = rw.glass, sc = scale;
        const r = { x0: sx + g.lo * sc, x1: sx + g.hi * sc, y0: sy - rw.top * sc, y1: sy - rw.bottom * sc };
        const a = glassAcc.get(g.vehicle);
        if (a) { a.x0 = Math.min(a.x0, r.x0); a.x1 = Math.max(a.x1, r.x1); a.y0 = Math.min(a.y0, r.y0); a.y1 = Math.max(a.y1, r.y1); if (key > a.maxPivotKey) { a.maxPivotKey = key; a.pivotY = sy; } }
        else glassAcc.set(g.vehicle, { ...r, vehicle: g.vehicle, roof: g.roof ? { x0: sx + g.roof.x0 * sc, y0: sy - g.roof.y0 * sc, x1: sx + g.roof.x1 * sc, y1: sy - g.roof.y1 * sc } : undefined, maxPivotKey: key, pivotY: sy, frame: { entry: res.entry, w: res.w, h: res.h } });
      } }
      let dress = true;
      // page priority: 0 = local player, else squared tile distance to them; near characters (<= PRIO_NEAR) are
      // exempt from the dress cap and the ladder's wearable eviction and win pool slots over farther ones
      const cdx = x - fwx, cdy = y - fwy; const prio = e === this.focusEntity ? 0 : hasFocus ? cdx * cdx + cdy * cdy : Infinity;
      const nearC = prio <= PRIO_NEAR;
      if (layers && layers.length && Number.isFinite(this.maxDressed) && !nearC) {
        const dx = sx - (r0x + r1x) * 0.5, dy = sy - (r0y + r1y) * 0.5, d2 = dx * dx + dy * dy;
        if (this.dressN >= this.dressD2.length) { const g = new Float32Array(this.dressD2.length * 2); g.set(this.dressD2); this.dressD2 = g; }
        this.dressD2[this.dressN++] = d2;
        dress = d2 <= this.dressCut && this.dressDrawn < this.maxDressed; if (dress) this.dressDrawn++; else this.dressCapped++;
      }
      if (layers && layers.length && (dress || this.dressFaces)) {
        if (dress) this.characters++;
        if (nearC && this.nearN < this.nearInfo.length) { const ni = this.nearInfo[this.nearN]!; ni.e = e; ni.d = Math.sqrt(prio); ni.layers = 0; ni.resident = 0; ni.drawn = 0; ni.scale = 1; ni.missing.length = 0; }
        // copy the body instance (pivot, flip, seed -> same shiver, status fx, occlusion, flash) and swap frame + tint;
        // keys step by LAYER_BIAS in resolveLayers order so a character's layers stay contiguous; outline-only copies
        // sit just behind the body so only the ring outside the union silhouette survives
        const base = this.layerBase; base.set(o0.subarray(0, INSTANCE_FLOATS));
        const lr = this.layerRes; let j = 0;
        // ADR-128 neck: head-group layers (face, eyes, hair, headwear) follow the body frame's head anchor
        const ho = atlas.headOffsetOf(res); const hoOn = ho.x !== 0 || ho.y !== 0;
        // ADR-188: plan every layer first, draw after. When any layer that should draw is not resident, the character keeps
        // its previous fully-composited look (each slot's last good frame) instead of drawing a partial set (pale body-only
        // flash, hair dropping out and back); the composite is only refreshed (lastGood) when every layer is resident.
        // ADR-220: held entries are frame-table / atlas indices of the layout they were recorded in; after a rebuild they
        // point at other frames (a stranger's sleeve on the torso, a shifted UV rect) - never replay them across layouts.
        // ADR-896: instead of dropping every held layer at a re-tier (the pop-out the user sees), each entry
        // re-resolves lazily by sprite/atlas key + frame on first use in the new layout (below); an entry whose
        // sprite or atlas vanished is dropped there. Anchors are 1x px and layout-independent.
        if (this.lastGoodLayout !== atlas.layoutVersion) this.lastGoodLayout = atlas.layoutVersion;
        const plan = this.layerPlan; let pn = 0; let complete = true;
        for (const l of layers) {
          if (l === bodyL) continue; j++;
          const faceL = FACE_SLOTS.includes(l.slot);
          if (!dress && !faceL) continue; // dress-capped: body + face only (eyes keep the character readable)
          if (lodMinor && l.minor && !nearC && !faceL) continue;
          // the body's shared anim when this layer has it (same frame index + facing -> aligned, whichever page holds it),
          // else the layer's own state anim (face/eyes expression layers)
          const lai = st >= 0 ? (dollAnim ? atlas.findAnim(l.sprite, dollAnim) : -1) : -1;
          const okL = st >= 0 ? atlas.resolve(l.sprite, lai >= 0 ? lai : atlas.chainAnim(l.sprite, ch0, st), f, t, 0, lr) : atlas.resolve(l.sprite, atlas.animIndex(l.sprite, l.animName), f, 0, sp.data.frameId[k]!, lr);
          // readiness of the page this frame actually lives on (a swim/punch wear page streams on its own)
          // face/eyes pages request at 1/4 of the character's distance priority: they win pool slots over farther clothing
          const lp = faceL ? prio * 0.25 : prio; const rdy = okL && (lr.atlas >= 0 ? atlas.pageReadyAt(lr.atlas, lp) : atlas.pageReady(l.sprite, lp));
          // hot/cold tiers: a drawn layer's page is visible art like the body sheet; unmarked, hair/face/wear pages could be
          // re-tiered to the cold (downscaled) size under a full-res body (soft hair edge -> scalp shows at the hairline)
          if (rdy && lr.atlas >= 0) atlas.markUsedAt(lr.atlas);
          if (nearC && this.nearN < this.nearInfo.length) { const ni = this.nearInfo[this.nearN]!; if (ni.e === e) { ni.layers++; if (rdy) ni.resident++; else ni.missing.push(l.slot); const pi = atlas.pageInfo(l.sprite); ni.scale = Math.min(ni.scale, pi.scale); } }
          if (pn >= plan.length) plan.push({ l, j: 0, faceL: false, rdy: false, atlas: -1, entry: 0, ax: 0, ay: 0, frame: 0 });
          const q = plan[pn++]!; q.l = l; q.j = j; q.faceL = faceL; q.rdy = rdy; q.atlas = lr.atlas; q.entry = lr.entry; q.ax = lr.ax; q.ay = lr.ay; q.frame = lr.frame;
          if (!rdy) complete = false;
        }
        for (let pi = 0; pi < pn; pi++) {
          const q = plan[pi]!; const l = q.l; const faceL = q.faceL; const lp = faceL ? prio * 0.25 : prio;
          const lgk = `${e}|${l.slot}`; let g = this.lastGood.get(lgk);
          if (g && g.layout !== atlas.layoutVersion) {
            // ADR-896: re-resolve the held layer in the new layout by key; drop it if the
            // sprite/atlas is gone (never replay a stale index — ADR-220).
            const sid = g.spriteKey !== undefined ? atlas.spriteIdForKey(g.spriteKey) : g.sprite;
            const r = sid !== undefined && g.atlasKey ? atlas.heldFrameEntry(g.atlasKey, g.frame) : null;
            if (sid !== undefined && r) { g.sprite = sid; g.atlas = r.atlas; g.entry = r.entry; g.layout = atlas.layoutVersion; }
            else { this.lastGood.delete(lgk); g = undefined; }
          }
          const gr = !!g && (g.atlas >= 0 ? atlas.pageReadyAt(g.atlas, lp) : atlas.pageReady(g.sprite, lp));
          const lsrc = layerSource(complete, q.rdy, g ? g.sprite : -1, gr, l.sprite);
          if (lsrc === "skip") continue;
          if (complete) {
            const rec = { sprite: l.sprite, atlas: q.atlas, entry: q.entry, ax: q.ax, ay: q.ay, spriteKey: atlas.spriteKey(l.sprite), atlasKey: q.atlas >= 0 ? atlas.atlasKeyAt(q.atlas) : null, frame: q.frame, layout: atlas.layoutVersion };
            if (g) Object.assign(g, rec);
            else { if (this.lastGood.size > 8192) this.lastGood.clear(); this.lastGood.set(lgk, rec); }
          }
          if (lsrc === "held") { lr.entry = g!.entry; lr.ax = g!.ax; lr.ay = g!.ay; this.lastGoodHits++; }
          else { lr.entry = q.entry; lr.ax = q.ax; lr.ay = q.ay; if (lsrc === "partial") this.partialLayers++; }
          const j = q.j;
          o0.set(base); o0[4] = lr.entry; o0[8] = lr.ax + seatDx; o0[9] = lr.ay + seatDy; o0[16] = 0;
          if (hoOn && atlas.isHeadSprite(l.sprite)) { o0[8] = lr.ax + seatDx - ho.x; o0[9] = lr.ay + seatDy - ho.y; }
          if (outlineOn && l.outline && !(sp.data.flags[k]! & SpriteFlag.NoOutline)) {
            o0[2] = dkey - LAYER_BIAS * 0.5; o0[5] = (base[5]! & ~SpriteFlag.NoOutline) | OUTLINE_ONLY;
            this.pushOcc(o0, 0, occT, occ.mode); this.layerInstances++;
          }
          if (nearC && this.nearN < this.nearInfo.length && this.nearInfo[this.nearN]!.e === e) this.nearInfo[this.nearN]!.drawn++;
          o0[2] = dkey + j * LAYER_BIAS; o0[5] = base[5]! | SpriteFlag.NoOutline | (faceL ? FACE_LAYER : 0);
          this.writeLayerTint(o0, l);
          this.pushOcc(o0, 0, occT, occ.mode); this.layerInstances++;
        }
        o0.set(base);
        if (nearC && this.nearN < this.nearInfo.length) this.nearN++;
      }
      // ADR-816: progressive snow surface cap on trees, rocks, and outdoor props (streamed on demand).
      if (!layers && this.snowCapReady && this.snowDepth >= 0.15 && atlas.registry) {
        let sKey: string | undefined; try { sKey = atlas.registry.ids.sprites.key(sid); } catch { /* ignore */ }
        const cap = sKey ? snowSurfaceCapFor(sKey, this.snowDepth, f & 3) : undefined;
        if (cap) {
          const capId = atlas.registry.ids.sprites.tryId(cap.key);
          if (capId !== undefined && atlas.resolve(capId, -1, 0, 0, 0, this.snowCapRes)) {
            const co = this.writeOne(sx + cap.dx * scale, sy + cap.dy * scale, dkey + 0.002, scale, this.snowCapRes, SpriteFlag.NoOutline, 0, fade, -OPEN, OPEN, 0, 0, 0, 0, 0, 0);
            this.pushOcc(co, 0, occT, occ.mode);
          }
        }
      }
      // ADR-249: no held / carried / off-hand items while sleeping (sleep, sleep_lie, sleep_lie_under): hands are empty in bed
      const asleep = res.anim.startsWith("sleep");
      // ADR-818: optional cute Zzz FX floating above a tucked-in sleeper's head.
      if (bodyL && res.anim.startsWith("sleep_lie") && atlas.registry) {
        const zzzId = atlas.registry.ids.sprites.tryId("fx_sleep_zzz");
        if (zzzId !== undefined && atlas.resolve(zzzId, -1, 0, cx.now + (i % 7) * 0.35, 0, this.snowCapRes)) {
          const bf = cx.bindings.bedFit?.(e);
          const zx = sx + ((bf?.x ?? 0) + 6) * scale, zy = sy + ((bf?.y ?? 0) - 8) * scale;
          const zo = this.writeOne(zx, zy, dkey + 0.02, scale, this.snowCapRes, SpriteFlag.NoOutline | (atlas.isCrisp(this.snowCapRes.atlas) ? CRISP : 0), 0, fade, -OPEN, OPEN, 0, 0, 0, 0, 0, 0);
          this.pushOcc(zo, 0, occT, occ.mode);
        }
      }
      if (eq && heldOf && !asleep) { const s2 = eq.slot(i); if (s2 >= 0) { const hs = eq.data.mainHandSlot[s2]!; const dye = hs !== 255 ? (cx.bindings.heldDye?.(e, hs) ?? 0) : 0; this.emitHeld(atlas, heldOf, eq.data.mainHandItem[s2]!, res, sx, sy, dkey, scale, f, (sp.data.flags[k]! & SpriteFlag.FlipX) !== 0, fade, occT, occ.mode, bodyL ? o0[15]! : 0, false, fireAnimTime(cx.now, i), undefined, dye, cx.bindings.heldPose?.(e)); } }
      const cs = cx.bindings.carriedSprite?.(e); // ADR-241 carry socket
      if (cs !== undefined && bodyL && !asleep) this.emitHeld(atlas, carriedId, cs + 1, res, sx, sy, dkey, scale, f, (sp.data.flags[k]! & SpriteFlag.FlipX) !== 0, fade, occT, occ.mode, o0[15]!, false, 0, CARRY_SOCKET);
      if (oh && offOf && !asleep) { const s3 = oh.slot(i); if (s3 >= 0) this.emitHeld(atlas, offOf, oh.data.offHandItem[s3]!, res, sx, sy, dkey, scale, f, (sp.data.flags[k]! & SpriteFlag.FlipX) !== 0, fade, occT, occ.mode, bodyL ? o0[15]! : 0, true, fireAnimTime(cx.now, i)); }
    };
    if (cx.spatial) {
      // chunk-level culling through the shared spatial index
      // culled with the sprite margin too: a character standing just past a chunk's diamond edge was dropped with its chunk
      const keys = visibleChunkKeys({ x0: r0x, y0: r0y, x1: r1x, y1: r1y }, hw, hh, zs, 16, vq);
      // ADR-575: a material change in the visible chunk set (ENTRY_CHUNK_TRIGGER or more chunks that
      // were not visible last frame) is an area entry: open the atlas entry window so the new area's
      // stream sheets page in at the boost rate while it streams in.
      const prevKeys = this.chunkKeysPrev ?? null; let freshKeys = 0;
      if (prevKeys) for (const k of keys) if (!prevKeys.has(k)) freshKeys++;
      if (prevKeys && freshKeys >= ENTRY_CHUNK_TRIGGER) atlas.noteAreaEntry?.();
      const keySet = new Set(keys); this.chunkKeysPrev = keySet;
      for (const ck of keys) {
        if (cx.spatial.activeKeys && !cx.spatial.activeKeys.has(ck)) continue;
        for (const e of cx.spatial.index.entitiesInChunk(ck)) { const s = sp.slot(entityIndex(e)); if (s >= 0) emitWithCapture(s); }
      }
      // ADR-575: chunks inside the prefetch ring but outside the draw set: visit their static stream
      // sprites (no drawing) so resource pages are requested ahead of entry.
      const ringKeys = visibleChunkKeys({ x0: r0x - PREFETCH_RING_PX, y0: r0y - PREFETCH_RING_PX, x1: r1x + PREFETCH_RING_PX, y1: r1y + PREFETCH_RING_PX }, hw, hh, zs, 16, vq);
      for (const ck of ringKeys) {
        if (keySet.has(ck)) continue;
        if (cx.spatial.activeKeys && !cx.spatial.activeKeys.has(ck)) continue;
        for (const e of cx.spatial.index.entitiesInChunk(ck)) { const s = sp.slot(entityIndex(e)); if (s >= 0) ringVisit(s); }
      }
    } else for (let k = 0; k < sp.size; k++) emitWithCapture(k);
    this.curRoute = 0;
    // interior cutaway walls: Art wall pieces along both long sides of each open interior
    if (this.interiorWallSprite >= 0 && this.interiorRegions.length && atlas.resolve(this.interiorWallSprite, -1, 0, 0, 0, res)) {
      this.curRoute = InteriorRoute.Wall;
      for (const rg of this.interiorRegions) {
        const c = Math.cos(rg.heading), sn = Math.sin(rg.heading), nSeg = Math.max(1, Math.round(rg.length));
        for (const side of [-1, 1]) for (let j = 0; j < nSeg; j++) {
          const u = -rg.length / 2 + (j + 0.5) * (rg.length / nSeg), v = side * rg.width / 2;
          const x = rg.cx + u * c - v * sn, y = rg.cy + u * sn + v * c;
          const wu = vc * x - vs * y, wv = vs * x + vc * y;
          this.push(this.writeOne((wu - wv) * hw, (wu + wv) * hh, wu + wv, 1, res, SpriteFlag.NoOutline | (side > 0 ? SpriteFlag.FlipX : 0), 0, 1, -OPEN, OPEN, 0, 0, 0, 0, 0, 0), 0);
        }
      }
      this.curRoute = 0;
    }

    // ---- VFX (render-side, short-lived) ----
    if (cx.vfx) for (const v of cx.vfx.active) {
      if (hideOtherStory(v.x, v.y, v.z)) continue;
      const xu = vc * v.x - vs * v.y, xv = vs * v.x + vc * v.y;
      const sx = (xu - xv) * hw, sy = (xu + xv) * hh - v.z * zs;
      if (sx < r0x || sx > r1x || sy < r0y || sy > r1y) continue;
      if (atlas.isStreamed(v.spriteId) && !atlas.pageReady(v.spriteId, PRIO_NEAR, v.facing + vFace)) continue; // Pack 1A: a streamed VFX sheet (fx_swim_vfx / fx_fish) is requested on first use, drawn once its page is in
      if (!atlas.resolve(v.spriteId, v.anim, v.facing + vFace, v.animTime ?? (cx.now - v.born), 0, res)) continue;
      const life = Math.min(1, (cx.now - v.born) / Math.max(1e-3, v.lifetime));
      const fadeOut = (v.fade ? 1 - life : Math.min(1, (v.lifetime - (cx.now - v.born)) / 0.15)) * v.alpha;
      const sc = v.scale * (v.s0 + (v.s1 - v.s0) * life);
      const flipFlag = v.flipX ? SpriteFlag.FlipX : 0;
      if (v.shadowZ !== undefined && v.z > v.shadowZ + 0.03) { // ADR-841: flat water-surface silhouette directly below airborne fish/VFX
        const h = v.z - v.shadowZ;
        const shSy = (xu + xv) * hh - v.shadowZ * zs;
        const shScale = sc * Math.max(0.55, 1 - h * 0.14);
        const shAlpha = Math.max(0.14, 0.42 - h * 0.11) * fadeOut;
        this.push(this.writeOne(sx, shSy, xu + xv + v.shadowZ * zf - 0.18, shScale, res, SpriteFlag.Flat | SpriteFlag.NoOutline | flipFlag, 0, shAlpha, -OPEN, OPEN, 0x0a1c2800, 0, 0, 0, 0, 0), 0);
      }
      const o = this.writeOne(sx, sy, xu + xv + v.z * zf + (v.sortBias ?? 0.05), sc, res, (v.emissive ? SpriteFlag.Emissive : 0) | SpriteFlag.NoOutline | (v.flat ? SpriteFlag.Flat : 0) | flipFlag, 0, fadeOut, -OPEN, OPEN, v.tint ?? 0, 0, 0, 0, 0, 0);
      if (v.rotation) o[32] = v.rotation;
      this.push(o, 0);
    }

    // ---- build pieces ----
    this.staticInstances = 0;
    const bpDef = cx.bindings.buildPiece;
    if (bpDef) this.gatherPieces(cx, world.store(bpDef), hasFocus, fwx, fwy, playerLevel, cut);

    // ADR-527 (2): one window-sized glass quad per vehicle, after every rider (so the quad's key clears the
    // riders' keys) and before the sort (so it is sorted with the rest of the frame).
    for (const acc of glassAcc.values()) this.emitWindowGlassQuad(acc);

    // ---- sort ----
    const n = this.n; const sorted = this.sortKeys.subarray(0, n);
    { // incremental: seed with last frame's sorted slot order (gather order is stable), then a budgeted insertion pass
      const keys = this.sortKeys, P = this.prevPerm, pn = this.prevN; let w = 0;
      if (this.seedBuf.length < keys.length) this.seedBuf = new Uint32Array(keys.length);
      const S = this.seedBuf, used = this.seedUsed.length < n ? (this.seedUsed = new Uint8Array(keys.length)) : this.seedUsed; used.fill(0, 0, n);
      for (let j = 0; j < pn; j++) { const sl = P[j]!; if (sl < n) { S[w++] = keys[sl]!; used[sl] = 1; } }
      for (let sl = 0; sl < n; sl++) if (!used[sl]) S[w++] = keys[sl]!;
      sorted.set(S.subarray(0, n));
      if (insertionSortBudget(sorted, n * 4 + 64)) this.sortIncremental++; else { sorted.sort(); this.sortFull++; }
      if (P.length < n) this.prevPerm = new Uint16Array(keys.length);
      for (let j = 0; j < n; j++) this.prevPerm[j] = sorted[j]! & 0xffff;
      this.prevN = n;
    }
    const inst = this.inst, tmp = this.tmp, route = this.route;
    const ik = this.intKeys, ir = this.intRoutes, ix = this.intIdx; ik.length = ir.length = ix.length = 0;
    let m = 0;
    for (let j = 0; j < n; j++) {
      const si = sorted[j]! & 0xffff, src = si * INSTANCE_FLOATS;
      if (route[si]) { ix.push(si); ik.push(tmp[src + 2]!); ir.push(route[si]!); continue; }
      const dst = m * INSTANCE_FLOATS; m++;
      for (let q = 0; q < INSTANCE_FLOATS; q++) inst[dst + q] = tmp[src + q]!;
    }
    this.visible = m;
    // interior pass: floor -> occupants -> walls (near walls faded/cut), drawn after the world so terrain never clips the floor
    this.intCount = 0;
    if (ix.length) {
      const rg = this.interiorRegions[0]; const centre = rg ? rg.cx + rg.cy : -Infinity;
      const { order, alpha } = interiorOrder(ir, ik, ix.length, this.interiorCut, centre);
      if (this.intBuf.length < order.length * INSTANCE_FLOATS) this.intBuf = new Float32Array(Math.max(1024, order.length * 2) * INSTANCE_FLOATS);
      const B = this.intBuf;
      for (let o = 0; o < order.length; o++) {
        const k2 = order[o]!, src = ix[k2]! * INSTANCE_FLOATS, dst = o * INSTANCE_FLOATS;
        for (let q = 0; q < INSTANCE_FLOATS; q++) B[dst + q] = tmp[src + q]!;
        B[dst + 7] = B[dst + 7]! * alpha[k2]!;
      }
      this.intCount = order.length;
    }
    // late (faded) batch: back-to-front by key
    const L = this.late, lc = L.length / INSTANCE_FLOATS; this.lateCount = lc;
    if (lc > 0) {
      if (this.lateOrder.length < lc) { this.lateOrder = new Uint32Array(lc * 2); this.lateBuf = new Float32Array(lc * 2 * INSTANCE_FLOATS); }
      const order = this.lateOrder; for (let j = 0; j < lc; j++) order[j] = j;
      for (let a = 1; a < lc; a++) { const v = order[a]!, kv = L[v * INSTANCE_FLOATS + 2]!; let b = a - 1; while (b >= 0 && L[order[b]! * INSTANCE_FLOATS + 2]! > kv) { order[b + 1] = order[b]!; b--; } order[b + 1] = v; }
      const buf = this.lateBuf.subarray(0, L.length);
      for (let o = 0; o < lc; o++) { const j = order[o]!; for (let q = 0; q < INSTANCE_FLOATS; q++) buf[o * INSTANCE_FLOATS + q] = L[j * INSTANCE_FLOATS + q]!; }
      const gl = this.gl;
      if (!this.lateVbo) { this.lateVbo = gl.createBuffer()!; this.lateVao = this.makeVao(this.lateVbo); }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lateVbo); gl.bufferData(gl.ARRAY_BUFFER, buf, gl.DYNAMIC_DRAW);
    }
  }

  private decks = new DeckNeighbors(); private deckTops = new Map<number, number | undefined>();
  private deckTop(atlas: AtlasManager, vis: number): number | undefined {
    if (this.deckTops.has(vis)) return this.deckTops.get(vis);
    let key: string | undefined; try { key = atlas.registry?.sprite(vis).key; } catch { key = undefined; }
    const t = deckTopPx(key); if (atlas.registry) this.deckTops.set(vis, t); return t;
  }
  /** ADR-381: AtlasManager.pieceInfo allocates a fresh object per call and is called twice per piece per frame
   *  (decks pass + main loop); the result is stable per atlas layout version, so cache it per visual id. */
  private cachedPieceInfo(atlas: AtlasManager, vis: number): { fw: number; fh: number; layer: number } | null {
    if (this.pieceInfoLayout !== atlas.layoutVersion) { this.pieceInfoCache.clear(); this.pieceInfoLayout = atlas.layoutVersion; }
    let v = this.pieceInfoCache.get(vis);
    if (v === undefined) { v = atlas.pieceInfo(vis); this.pieceInfoCache.set(vis, v); }
    return v;
  }
  private gatherPieces(cx: PrepareContext, bp: ReturnType<World["store"]>, hasFocus: boolean, fwx: number, fwy: number, playerLevel: number, cut: Set<number> | null): void {
    const { world, atlas, rect } = cx; const tr = world.store(Transform);
    const bn = cx.bindings.burning && world.isRegistered(cx.bindings.burning) ? world.store(cx.bindings.burning) : null;
    // ADR-648: lazy init (headless Object.create stubs skip the class-field initializers); a registry swap
    // invalidates every fast-path signature (the resolve memo is keyed on the registry the same way).
    this.pieceFast ??= new Map(); this.pieceFastSig ??= new Float64Array(PIECE_FAST_SIG_N); this.pieceFastHits ??= 0; this.deckEpoch ??= -1; this.pieceEpoch ??= 0; this.pieceFastEnabled ??= true;
    if (this.pieceFastReg !== atlas.registry) { this.pieceFast.clear(); this.pieceFastReg = atlas.registry; }
    const pieceLit = cx.bindings.pieceLit, pieceScale = cx.bindings.pieceScale; const roofFx = cx.bindings.pieceRoofFx, roofPlane = cx.bindings.pieceRoofPlane; // ADR-397, ADR-404
    const d = bp.data as Record<string, ArrayLike<number>>;
    const bnPieces = cx.bindings.burning && world.isRegistered(cx.bindings.burning) ? world.store(cx.bindings.burning) : null;
    const hw = this.iso.tileW / 2, hh = this.iso.tileH / 2, zs = this.iso.zStep, zf = this.zFactor;
    // ADR-253: footprints / cover / cutaway / decks stay in world tiles; screen pivot, occlusion rect, column slices and depth
    // keys use the view footprint (viewRect) and pivot; art resolves at rotation (rot + q) & 3 (+ mirror fallback)
    const vq = (this.iso.view ?? 0) & 3, vc = VIEW_COS[vq]!, vs = VIEW_SIN[vq]!;
    const res = this.res;
    this.coverNext.clear(); this.tierFallbacks = 0; this.streamFallbacks = 0; this.crackOverlays = 0;
    const focusFront = hasFocus ? (() => { const pr = viewRect(Math.floor(fwx), Math.floor(fwy), 1, 1, vq); return pr.x + pr.y + pr.w + pr.h; })() : 0;
    const scratch = this.staticScratch; for (const v of scratch.values()) v.length = 0;
    // ADR-381: per-frame chunk aggregates + slot lists (see the rebuild loop below); the piece cache is bounded —
    // on heavy churn it is dropped wholesale and rebuilt (one frame of full recompute, then cached again).
    const chunkAgg = this.chunkAgg; chunkAgg.clear();
    for (const s of this.chunkSlots.values()) s.length = 0;
    if (this.pieceCache.size > bp.size * 2 + 64) { this.pieceCache.clear(); this.pieceFast.clear(); }
    const aggFor = (ck: string): { xor: number; floats: number; statics: number; dynamics: number } => {
      let a = chunkAgg.get(ck); if (!a) chunkAgg.set(ck, (a = { xor: 0, floats: 0, statics: 0, dynamics: 0 })); return a;
    };
    this.dynamicChunkKeys.clear(); let lastCx = NaN, lastCy = NaN, lastVis = true; this.culledChunks = 0;
    // ADR-648: deck-set epoch — a sequence hash of every input the DeckNeighbors structure is built from
    // (each deck-eligible piece's visual, rotation, level and tile, plus the piece count and the atlas layout
    // version the deck tops and footprints derive from). While it is unchanged, last frame's structure is
    // still exact, so the rebuild below is skipped; the piece fast path keys on the same epoch, since a static
    // piece's deck lift and side mask are pure functions of this set. A false change (dense reorder after a
    // swap-remove) only costs a rebuild, never a stale structure.
    let epoch = 2166136261 >>> 0;
    const mixE = (v: number): void => { epoch = Math.imul(epoch ^ (v | 0), 16777619) >>> 0; };
    mixE(atlas.layoutVersion); mixE(bp.size);
    for (let k = 0; k < bp.size; k++) {
      if (d.ghost![k]! || !flatLayer(d.layer![k]!, false)) continue; const vis0 = d.visualId![k]!; if (atlas.isRoof(vis0)) continue;
      if (this.deckTop(atlas, vis0) === undefined) continue;
      const ts0 = tr.slot(entityIndex(bp.dense[k]!)); if (ts0 < 0) continue;
      mixE(vis0); mixE(d.rotation![k]!); mixE(d.level![k]!); mixE(Math.floor(tr.data.x[ts0]!)); mixE(Math.floor(tr.data.y[ts0]!));
    }
    this.pieceEpoch = epoch;
    // ADR-197: deck neighbour map (every non-ghost deck, not chunk-culled: a visible piece's neighbour may be off screen)
    const decks = this.decks;
    if (epoch !== this.deckEpoch) {
      this.deckEpoch = epoch;
      decks.clear();
      for (let k = 0; k < bp.size; k++) {
        if (d.ghost![k]! || !flatLayer(d.layer![k]!, false)) continue; const vis0 = d.visualId![k]!; if (atlas.isRoof(vis0)) continue;
        const top0 = this.deckTop(atlas, vis0); if (top0 === undefined) continue;
        const ts0 = tr.slot(entityIndex(bp.dense[k]!)); if (ts0 < 0) continue; const inf = this.cachedPieceInfo(atlas, vis0); const r0 = d.rotation![k]! & 3;
        const w0 = inf ? (r0 & 1 ? inf.fh : inf.fw) : 1, h0 = inf ? (r0 & 1 ? inf.fw : inf.fh) : 1;
        decks.add(Math.floor(tr.data.x[ts0]!), Math.floor(tr.data.y[ts0]!), w0, h0, d.level![k]!, top0);
      }
    }
    const tmp = this.pieceTmp; const nightSet = cx.bindings.nightEmissive?.sprites; this.nightGate = cx.bindings.nightEmissive?.gate ?? 1;
    // ADR-648: record the lite signature of a single-part piece whose part-0 entry the full path just served
    // (hit) or stored, so later frames can try the fast path. Any frame where part 0 is written by a
    // multi-part piece (L arms, rfx overlays) deletes the record instead — its entry no longer belongs to
    // the lite signature (see the call sites in the part loop).
    const writePieceFast = (k: number, i: number, e: number, vis: number, variant: number, rotRaw: number, level: number, layer: number, tint: number, tint2: number, pst: number, psc: number, x: number, y: number, z: number, spkSid: number, spkFlags: number, drawVis: number): void => {
      let f = this.pieceFast.get(k); if (!f) { f = new Float64Array(PIECE_FAST_SIG_N); this.pieceFast.set(k, f); }
      const fx = roofFx ? roofFx(e) : undefined;
      f[0] = i; f[1] = vis; f[2] = variant; f[3] = rotRaw; f[4] = level; f[5] = layer;
      f[6] = tint; f[7] = tint2; f[8] = pst; f[9] = psc; f[10] = x; f[11] = y; f[12] = z;
      f[13] = spkSid; f[14] = spkFlags; f[15] = drawVis; f[16] = vq; f[17] = atlas.layoutVersion;
      f[18] = nightSet?.has(vis) ? 1 : 0; f[19] = this.nightGate; f[20] = cx.pieceAnchor === "front" ? 1 : 0;
      f[21] = this.pieceEpoch; f[22] = fx ? (atlas.pageReady(fx.vis, PRIO_NEAR) ? 2 : 1) : 0;
      f[23] = cx.style.occlusion.alpha; f[24] = cx.style.occlusion.pieceAlpha; f[25] = cx.style.cutawayAlpha;
      f[26] = 0; f[27] = 0; // damage / ghost: the fast path only ever records undamaged, non-ghost pieces
    };
    // ADR-648: serve a single-part static piece straight from its ADR-381 entry. Returns true when the piece
    // is fully handled (served, or correctly skipped exactly as the full path would skip it); false hands the
    // piece to the full path below. Eligibility mirrors the inputs the full body can act on: ghosts, damaged
    // pieces (crack chain), lit pieces (fire/unlit art), swinging doors, L corners and rfx-active roofs are
    // never eligible. Everything else the body reads is either compared in the lite signature (the piece's own
    // fields and bindings, the season pick, the stream-resolved draw sprite — pieceDrawSprite and resolvePiece
    // are pure functions of lite fields + layout version), covered by the deck-set epoch (deck lift / mask),
    // re-probed (the roof plane over an upright), or re-run as a per-frame gate in the full path's order
    // (cover insert, story hide, cutaway, occlusion).
    const tryFastPiece = (k: number, e: number, i: number, ts: number): boolean => {
      if (d.ghost![k]! > 0 || d.damageStage![k]! > 0) return false;
      if (pieceLit && pieceLit(e) !== undefined) return false;
      if (cx.bindings.pieceSwingSprite && cx.bindings.pieceSwingSprite(e) !== undefined) return false;
      const vis0 = d.visualId![k]!;
      if (typeof atlas.flapAnim === "function" && atlas.flapAnim(vis0, 0) >= 0) return false; // ADR-842: wind-flapping banners animate dynamically
      if (cx.bindings.pieceWeatherStation?.(e) !== undefined) return false; // Pack A: weather stations animate + carry overlays
      if (atlas.lArmOf(vis0) >= 0) return false;
      const fx = roofFx ? roofFx(e) : undefined;
      const fxState = fx ? (atlas.pageReady(fx.vis, PRIO_NEAR) ? 2 : 1) : 0;
      if (fxState === 2) return false;
      const spk = this.seasonPick(atlas, vis0);
      let drawVis = pieceDrawSprite(atlas, spk.sid);
      if (drawVis < 0) return true; // the full path continues here too: no cover insert, no rows
      const entry = this.pieceCache.get(k * PIECE_PARTS_MAX); if (!entry) return false;
      const fast = this.pieceFast.get(k); if (!fast) return false;
      const tints = cx.bindings.pieceTints?.(e);
      const tint = tints ? tints[0]! : (d.tint![k]! >>> 0);
      const pst = cx.bindings.pieceState?.(e) ?? (d.state ? d.state[k]! - 1 : -1);
      const psc = pieceScale ? pieceScale(e) ?? 1 : 1;
      const s = this.pieceFastSig;
      s[0] = i; s[1] = vis0; s[2] = d.variant![k]!; s[3] = d.rotation![k]!; s[4] = d.level![k]!; s[5] = d.layer![k]!;
      s[6] = tint; s[7] = tints?.[1] ?? 0; s[8] = pst; s[9] = psc;
      s[10] = tr.data.x[ts]!; s[11] = tr.data.y[ts]!; s[12] = tr.data.z[ts]!;
      s[13] = spk.sid; s[14] = spk.flags; s[15] = drawVis;
      s[16] = vq; s[17] = atlas.layoutVersion; s[18] = nightSet?.has(vis0) ? 1 : 0; s[19] = this.nightGate;
      s[20] = cx.pieceAnchor === "front" ? 1 : 0; s[21] = this.pieceEpoch; s[22] = fxState;
      s[23] = cx.style.occlusion.alpha; s[24] = cx.style.occlusion.pieceAlpha; s[25] = cx.style.cutawayAlpha;
      s[26] = 0; s[27] = 0;
      for (let q = 0; q < PIECE_FAST_SIG_N; q++) if (s[q] !== fast[q]) return false;
      if (drawVis !== spk.sid) { if (atlas.streamClass(vis0) === "bld") this.tierFallbacks++; else this.streamFallbacks++; }
      // ---- per-frame gates, in the full path's order ----
      const level = d.level![k]!, layer = d.layer![k]!, rotRaw = d.rotation![k]!, rot = rotRaw & 3;
      if (entry.sig[18]! >= 0) atlas.markUsedAt(entry.sig[18]!); // the full path's markUsedAt(res.atlas)
      const info = this.cachedPieceInfo(atlas, vis0);
      const fw = info ? (rot & 1 ? info.fh : info.fw) : 1, fh = info ? (rot & 1 ? info.fw : info.fh) : 1;
      const ax = Math.floor(s[10]!), ay = Math.floor(s[11]!);
      let vax: number, vay: number, vfw: number, vfh: number;
      if (vq === 1) { vax = -ay - fh; vay = ax; vfw = fh; vfh = fw; }
      else if (vq === 2) { vax = -ax - fw; vay = -ay - fh; vfw = fw; vfh = fh; }
      else if (vq === 3) { vax = ay; vay = -ax - fw; vfw = fh; vfh = fw; }
      else { vax = ax; vay = ay; vfw = fw; vfh = fh; }
      const roof = atlas.isRoof(vis0);
      const z = floorToTerrainZ(level, s[12]!);
      const inCut = !!cut && footprintHits(cut, ax, ay, fw, fh);
      // The cover insert is the point of no return: the full path inserts exactly once, before its
      // hidden/cutaway/occlusion outcomes are known, so every return-false gate must run BEFORE it —
      // a piece handed to the full path after inserting would be inserted twice, and the cover
      // fingerprint the cutaway cache keys on would churn (ADR-381's phases test pins this).
      if (pieceHiddenByStory(inCut, level, playerLevel)) { this.coverNext.add(ax, ay, fw, fh, level, layer === PIECE_LAYER_DECK, roof); return true; }
      const flat = flatLayer(layer, roof);
      if (pieceShouldCutaway(inCut, level, playerLevel, roof, atlas.isEnclosure(vis0), (rot + vq) & 3, vax + vay + vfw + vfh, focusFront)) return false;
      if (!flat && !(rotRaw & ROT_NO_OCCLUDE) && this.occ.occOn) {
        const bottom = (vax + vay + vfw + vfh) * hh - z * zs;
        const pivotY = cx.pieceAnchor === "front" ? bottom : (vax + vay + (vfw + vfh) / 2) * hh - z * zs;
        const top = pivotY - entry.sig[20]!; // res.ay, from the stored full signature
        const left = (vax - (vay + vfh)) * hw, right = (vax + vfw - vay) * hw;
        const front = vax + vfw + vay + vfh - 2 + 1.95 + z * zf;
        const hit = entry.sig[20]! >= cx.style.occlusion.minHeightPx && front > this.occ.fk + 0.05 && this.occ.overlapsFocus(left, right, top, bottom);
        // a hit steps the fade integrator and a live fade is dynamic state: both belong to the full path.
        // (occAmount(i, false) at a zero peek is the identity, so skipping it here changes nothing.)
        if (hit || this.occ.peek(i) > 0) return false;
      }
      // ADR-404 roof plane: one cheap binding probe for uprights. Any plane overhead — or one the stored
      // entry was clipped by that is gone now — hands the piece to the full path, which recomputes the clip.
      if (roofPlane && !roof && !flat) {
        const pvx = (rotRaw & ROT_EXACT_PIVOT) !== 0 ? s[10]! : ax + fw / 2, pvy = (rotRaw & ROT_EXACT_PIVOT) !== 0 ? s[11]! : ay + fh / 2;
        if (roofPlane(pvx, pvy, level) !== undefined || entry.sig[32]! >= 0) return false;
      }
      this.coverNext.add(ax, ay, fw, fh, level, layer === PIECE_LAYER_DECK, roof);
      const ck = this.chunkKeyOf(Math.floor(ax / CHUNK_SIZE), Math.floor(ay / CHUNK_SIZE));
      const agg = aggFor(ck); agg.xor ^= entry.hash; agg.floats += entry.len; agg.statics++;
      let slots = this.chunkSlots.get(ck); if (!slots) this.chunkSlots.set(ck, (slots = []));
      slots.push(k * PIECE_PARTS_MAX);
      if (entry.crack) this.crackOverlays++;
      this.pieceFastHits++;
      return true;
    };
    for (let k = 0; k < bp.size; k++) {
      const e = bp.dense[k]!; const i = entityIndex(e); const ts = tr.slot(i); if (ts < 0) continue;
      { // chunk-grid cull: pieces in chunks well off screen keep their cached static buffer and skip resolve/write entirely
        const gcx = Math.floor(tr.data.x[ts]! / CHUNK_SIZE), gcy = Math.floor(tr.data.y[ts]! / CHUNK_SIZE);
        if (gcx !== lastCx || gcy !== lastCy) { lastCx = gcx; lastCy = gcy; lastVis = this.chunkOnScreen(gcx, gcy, rect, hw, hh); }
        if (!lastVis) continue;
      }
      // ADR-648: fast path for verified-static single-part pieces (skips the parts construction + part body)
      if (this.pieceFastEnabled && tryFastPiece(k, e, i, ts)) continue;
      // ADR-211: an L corner draws its two arm walls (same tier straight wall at the arm edge pivots) then its post art
      const parts = this.pieceParts; parts.length = 0;
      const wsPiece = cx.bindings.pieceWeatherStation?.(e); // Pack A
      { const v0 = d.visualId![k]!, r0 = d.rotation![k]!, arm = atlas.lArmOf(v0);
        if (arm >= 0) for (const a of lCornerArmPivots(tr.data.x[ts]!, tr.data.y[ts]!, r0)) parts.push({ vis: arm, rot: a.rot | ROT_EXACT_PIVOT | ROT_DECK_LIFT, layer: 1, x: a.x, y: a.y, last: false, liftPx: 0, bias: 0, snow: false, rfx: false });
        // ADR-381: the common single-part case reuses one scratch object instead of allocating one per piece per frame.
        const p0 = this.piecePartScratch; p0.vis = v0; p0.rot = r0; p0.layer = d.layer![k]!; p0.x = tr.data.x[ts]!; p0.y = tr.data.y[ts]!; p0.last = true; p0.liftPx = 0; p0.bias = 0; p0.snow = false; p0.rfx = false; delete p0.wxAnim;
        const ws = d.ghost![k]! > 0 ? undefined : cx.bindings.pieceWeatherStation?.(e);
        let wsBehind = false, wsFront: { vis: number; anim: string; lift: number } | undefined;
        if (ws && ws.tier !== 2) {
          const wd = windArtDir(ws.dir, vq);
          const oid = this.wxOverlayId(atlas, ws.tier === 1 ? "sock" : "vane");
          if (oid >= 0 && atlas.pageReady(oid, PRIO_NEAR)) {
            if (ws.tier === 1 && windsockSockBehindPole(wd)) wsBehind = true;
            const ov = { vis: oid, anim: ws.tier === 1 ? windsockSockAnim(ws.stage, wd) : vaneAnim(wd), lift: ws.tier === 1 ? WINDSOCK_SOCK_LIFT_PX : BAROMETER_VANE_LIFT_PX };
            if (wsBehind) parts.push({ vis: ov.vis, rot: r0 & ~3, layer: p0.layer, x: p0.x, y: p0.y, last: false, liftPx: ov.lift, bias: -0.004, snow: false, rfx: false, wxAnim: ov.anim });
            else wsFront = ov;
          } else if (oid >= 0) atlas.pageReady(oid, PRIO_NEAR);
        }
        parts.push(p0);
        if (wsFront) parts.push({ vis: wsFront.vis, rot: r0 & ~3, layer: p0.layer, x: p0.x, y: p0.y, last: false, liftPx: wsFront.lift, bias: 0.004, snow: false, rfx: false, wxAnim: wsFront.anim });
        const fx = roofFx ? roofFx(e) : undefined;
        if (fx) { // ADR-397: rfx tile raised by its band, overlays right after it; legacy art until the rfx page is resident
          if (atlas.pageReady(fx.vis, PRIO_NEAR)) {
            p0.vis = fx.vis; p0.rot = (r0 & ~3) | (fx.row & 3); p0.liftPx = fx.liftPx; p0.snow = true; p0.rfx = true; // ADR-399: the roof surface takes whole-roof snow
            for (let oi = 0; oi < fx.overlays.length && parts.length < PIECE_PARTS_MAX; oi++) {
              const o = fx.overlays[oi]!; if (!atlas.pageReady(o.vis, PRIO_NEAR)) continue; // never a streaming stand-in for an overlay
              const rp = (this.roofParts[oi] ??= { vis: 0, rot: 0, layer: 0, x: 0, y: 0, last: false, liftPx: 0, bias: 0, snow: false, rfx: false });
              rp.vis = o.vis; rp.rot = (r0 & ~3) | (o.row & 3); rp.layer = p0.layer; rp.x = p0.x; rp.y = p0.y; rp.liftPx = o.liftPx; rp.bias = ROOF_OVERLAY_BIAS * (oi + 1); rp.rfx = true; parts.push(rp);
            }
          }
        } }
      let anyHit = false;
      for (let pi = 0; pi < parts.length; pi++) {
        const part = parts[pi]!;
        const vis = part.vis; if (vis === 0) continue; // visualId 0 = no art (an ADR-398 roof form before its rfx page is resident)
        const rotRaw = part.rot; const rot = rotRaw & 3; const exact = (rotRaw & ROT_EXACT_PIVOT) !== 0; const level = d.level![k]!; const layer = part.layer;
        const ghost = d.ghost![k]!; const dmg = d.damageStage![k]!; const tints = cx.bindings.pieceTints?.(e); const tint = tints ? tints[0] : d.tint![k]! >>> 0;
        // tier page streaming in: draw the bare-key / other resident tier / family default art instead of nothing
        const spk = ghost > 0 ? { sid: vis, flags: 0 } : this.seasonPick(atlas, vis); // ADR-239: <key>_<season> piece art, else procedural
        const drawVis = pieceDrawSprite(atlas, spk.sid); if (drawVis < 0) continue;
        if (drawVis !== spk.sid) { if (atlas.streamClass(vis) === "bld") this.tierFallbacks++; else this.streamFallbacks++; }
        const pst = cx.bindings.pieceState?.(e) ?? (d.state ? d.state[k]! - 1 : -1);
        // ADR-314: a door mid-swing draws its <sprite>_swing step (render clock) once that streamed page is resident; until
        // then (or when not swinging) its own open / closed art. On-screen doors keep the swing page warm.
        let swung = false;
        if (ghost === 0 && part.last && cx.bindings.pieceSwingSprite) {
          const swv = cx.bindings.pieceSwingSprite(e);
          if (swv !== undefined && atlas.pageReady(swv, PRIO_NEAR)) {
            const sw = cx.bindings.pieceSwing?.(e, cx.now);
            if (sw && atlas.resolvePiece(sw.vis, 0, (rot + vq) & 3, dmg, res, sw.state)) swung = true;
          }
        }
        if (part.wxAnim !== undefined) { // Pack A: windsock sock / weather-station vane overlay (plain animated sprite, no building frames)
          const wa = atlas.namedAnim(drawVis, part.wxAnim);
          if (wa < 0 || !atlas.resolve(drawVis, wa, 0, cx.now, 0, res)) continue;
          res.flipX = false;
        } else if (!swung && !atlas.resolvePiece(drawVis, d.variant![k]!, (rot + vq) & 3, dmg, res, pst)) continue;
        if ((vq & 1) && !atlas.isDirectional(swung ? cx.bindings.pieceSwingSprite!(e)! : drawVis)) res.flipX = !res.flipX; // ADR-253 fallback: no facing art -> mirror
        // ADR-218: lit fires animate their idle loop on the render clock (per-entity phase); out fires show their unlit frame
        let animated = swung;
        const fire = pieceLit ? pieceLit(e) : undefined;
        const psc = pieceScale ? pieceScale(e) ?? 1 : 1; // ADR-227
        if (fire !== undefined && dmg === 0 && ghost === 0) {
          const flip = res.flipX, hd = res.hasDamageFrames;
          if (fire > 0) {
            const fa = atlas.fireAnim(drawVis);
            // Sandbag flood-bracing: a looping idle with per-rotation rows plays that rotation's own frames (unique4 wet art)
            if (fa >= 0 && typeof atlas.rotIdleAnim === "function" && atlas.rotIdleAnim(drawVis)) { if (atlas.resolveAnimRot(drawVis, "idle", (rot + vq) & 3, fireAnimTime(cx.now, i), res)) { animated = true; res.hasDamageFrames = hd; } }
            else if (fa >= 0 && atlas.resolve(drawVis, fa, 0, fireAnimTime(cx.now, i), 0, res)) { animated = true; res.flipX = flip; res.hasDamageFrames = hd; }
          }
          else if (pst < 0) { const ua = atlas.namedAnim(drawVis, "unlit"); if (ua >= 0 && atlas.resolve(drawVis, ua, 0, 0, 0, res)) { res.flipX = flip; res.hasDamageFrames = hd; } }
        } else if (!animated && dmg === 0 && ghost === 0) {
          // Directional windsock: snap to Art & Assets <key>[_<season>]_<dir>_s<stage> when present;
          // otherwise flip to face downwind and modulate flutter by inflation stage 0..3.
          if (typeof atlas.isWindsock === "function" && atlas.isWindsock(vis) && atlas.registry) {
            const baseKey = atlas.spriteKey(vis);
            if (baseKey) {
              const stage = windsockStage(this.windSpeed);
              const sName = WIND_SEASON_NAMES[this.season.art];
              const resolved = resolveWindsockSprite((k: string) => atlas.registry!.ids.sprites.tryId(k), baseKey, this.windDirName, stage, sName);
              if (resolved && resolved.id !== drawVis && atlas.resolvePiece(resolved.id, 0, (rot + vq) & 3, dmg, res, pst)) {
                animated = true;
              } else if (!resolved?.hasDirectionalArt) {
                res.flipX = this.windDir[0]! < -0.05;
              }
            }
          }
          // ADR-842: clan banners / flags / weather stations play their looping "flap" / "flap_r1" wind animation scaled by live wind strength
          const fl = !animated && typeof atlas.flapAnim === "function" ? atlas.flapAnim(drawVis, (rot + vq) & 3) : -1;
          if (fl >= 0) {
            const flip = res.flipX, hd = res.hasDamageFrames;
            const flapSpeed = 0.55 + 0.9 * Math.min(1.5, this.windVec[1]!);
            if (atlas.resolve(drawVis, fl, 0, fireAnimTime(cx.now * flapSpeed, i), 0, res)) { animated = true; res.flipX = flip; res.hasDamageFrames = hd; }
          }
        }
        if (part.wxAnim === undefined && dmg === 0 && ghost === 0 && wsPiece?.tier === 2 && wsPiece.anim) { // Pack A: copper barometer dial loop by pressure tendency
          const ca = atlas.namedAnim(drawVis, wsPiece.anim);
          if (ca >= 0) { const flip = res.flipX, hd = res.hasDamageFrames; if (atlas.resolve(drawVis, ca, 0, cx.now, 0, res)) { animated = true; res.flipX = flip; res.hasDamageFrames = hd; } }
        }
        if (part.wxAnim !== undefined || wsPiece !== undefined) animated = true; // Pack A: never cache a station (its loops change every frame)
        const info = this.cachedPieceInfo(atlas, part.wxAnim !== undefined ? d.visualId![k]! : vis);
        const wsStageSway = part.wxAnim === undefined && typeof atlas.isWindsock === "function" && atlas.isWindsock(vis) ? windsockSwayParams(windsockStage(this.windSpeed)) : undefined;
        const sway = part.wxAnim !== undefined ? undefined : (wsStageSway ?? atlas.swayOf(vis));
        if (res.atlas >= 0) atlas.markUsedAt(res.atlas); // drawn building art counts as recently used: without this, fitBudget's idle demotion could cold-shrink walls/foundations/ceilings while characters stayed pinned at 1x
        const fw = info ? (rot & 1 ? info.fh : info.fw) : 1, fh = info ? (rot & 1 ? info.fw : info.fh) : 1;
        const ax = Math.floor(part.x), ay = Math.floor(part.y);
        // ADR-381: viewRect inlined — it allocates a fresh {x,y,w,h} per call (once per piece per frame).
        let vax: number, vay: number, vfw: number, vfh: number;
        if (vq === 1) { vax = -ay - fh; vay = ax; vfw = fh; vfh = fw; }
        else if (vq === 2) { vax = -ax - fw; vay = -ay - fh; vfw = fw; vfh = fh; }
        else if (vq === 3) { vax = ay; vay = -ax - fw; vfw = fh; vfh = fw; }
        else { vax = ax; vay = ay; vfw = fw; vfh = fh; } // view footprint
        const roof = atlas.isRoof(vis);
        this.coverNext.add(ax, ay, fw, fh, level, layer === PIECE_LAYER_DECK, roof);
        // roofs are deck-layer (0) pieces placed on the level above the walls and drawn from that level's floor (= wall top)
        const z = floorToTerrainZ(level, tr.data.z[ts]!);
        const inCut = !!cut && footprintHits(cut, ax, ay, fw, fh);
        if (pieceHiddenByStory(inCut, level, playerLevel)) continue;
        const cutaway = pieceShouldCutaway(inCut, level, playerLevel, roof, atlas.isEnclosure(vis), (rot + vq) & 3, vax + vay + vfw + vfh, focusFront);
        // occlusion (walls etc. not in cutaway): a hit, or a still-fading piece, is drawn dynamically this frame
        let occT = 0;
        if (!cutaway && !flatLayer(layer, roof) && !(rotRaw & ROT_NO_OCCLUDE) && this.occ.occOn) {
          const bottom = (vax + vay + vfw + vfh) * hh - z * zs; // front footprint corner
          const pivotY = cx.pieceAnchor === "front" ? bottom : (vax + vay + (vfw + vfh) / 2) * hh - z * zs;
          const top = pivotY - res.ay; const left = (vax - (vay + vfh)) * hw, right = (vax + vfw - vay) * hw;
          const front = vax + vfw + vay + vfh - 2 + 1.95 + z * zf;
          const hit = res.ay >= cx.style.occlusion.minHeightPx && front > this.occ.fk + 0.05 && this.occ.overlapsFocus(left, right, top, bottom);
          anyHit ||= hit; occT = part.last ? this.occ.occAmount(i, anyHit) : this.occ.peek(i); // ADR-211: an L fades as one piece (arms read the smoothed value, the post steps it)
        }
        const pOccT = occT * pieceOccScale(cx.style.occlusion.alpha, cx.style.occlusion.pieceAlpha); // ADR-635: pieces fade toward pieceAlpha, not the prop alpha
        const bnSlot = bnPieces ? bnPieces.slot(i) : -1;
        const bnLit = bnSlot >= 0 ? bnPieces!.data.lit[bnSlot]! : 0;
        const bnInt = bnSlot >= 0 ? bnPieces!.data.intensity[bnSlot]! : 0;
        const dynamic = ghost > 0 || cutaway || occT > 0 || animated || bnLit > 0;
        const alpha = cutaway ? cx.style.cutawayAlpha : 1;
        // footprint far corner (fx, fy); sprite pivot = footprint centre on the ground (art guide / sample manifest)
        // or the front-most footprint corner (cx.pieceAnchor === "front")
        const fx = vax + vfw, fy = vay + vfh; // view space
        // exact pivot (triangle centroid / vertex-snapped corner): the Transform position itself (world pvx/pvy; view pu/pv)
        const pvx = exact ? part.x : ax + fw / 2, pvy = exact ? part.y : ay + fh / 2;
        const pu = exact ? vc * part.x - vs * part.y : cx.pieceAnchor === "front" ? fx : vax + vfw / 2, pv = exact ? vs * part.x + vc * part.y : cx.pieceAnchor === "front" ? fy : vay + vfh / 2;
        // ADR-210: uprights on a deck stand on its top, not the ground under it
        const lift = (rotRaw & ROT_DECK_LIFT ? (exact ? decks.topNear(pvx, pvy, level) : decks.topOver(ax, ay, fw, fh, level)) : 0) + part.liftPx; // ADR-397: + roof band lift (1x art px = world px: tileW 64)
        const sx = (pu - pv) * hw, sy = (pu + pv) * hh - z * zs - lift;
        const flat = flatLayer(layer, roof); // deck pieces (floors/foundations), never roofs
        // ADR-404: an upright under a seated rfx roof loses its pixels above the roof plane (no cap / post past or through the roof)
        const planeAbove = roofPlane && !roof && !flat && !part.rfx ? roofPlane(pvx, pvy, level) : undefined;
        const rclip = planeAbove === undefined ? undefined : roofClipLine(pu, pv, planeAbove, lift, hh, hw, (du, dv) => { const w = fromView(pu + du, pv + dv, vq); return roofPlane!(w.x, w.y, level) !== undefined; });
        // Build pieces were never crisp-sampled (only the character doll path set CRISP, and only for creatures):
        // walls at ~3x phone magnification were plain LINEAR, i.e. blurry on every preset. Same flag as the doll path.
        const flags = (flat ? SpriteFlag.Flat : 0) | (res.flipX ? SpriteFlag.FlipX : 0) | (nightSet?.has(vis) ? 64 : 0) | (flat || cutaway ? 0 : spk.flags) | (atlas.isCrisp(res.atlas) ? CRISP : 0) | (part.snow && !cutaway && ghost === 0 ? SEASON_ROOFSNOW : 0) | (part.rfx ? RFX_EDGE : 0) | (rclip ? ROOF_CLIP : 0);
        // damage 1-3: Art's crack overlay sprite (building.crackOverlay = bld_crack, anim stage<N>) on top of the (baked)
        // damage frame. Where bld_crack covers the stage, no procedural shader crack at all (a not-yet-resident page just
        // shows the bare damage frame for a moment); the procedural crack is kept only for sets with no overlay declared
        const crackSid = dmg > 0 ? atlas.crackOverlayOf(drawVis) : -1; const ca = crackAnim(dmg);
        const crackCovered = crackSid >= 0 && ca !== undefined;
        const crack = crackCovered && atlas.pageReady(crackSid, PRIO_NEAR) && atlas.resolve(crackSid, atlas.animIndex(crackSid, ca), 0, 0, 0, this.crackRes);
        const dmgOverlay = dmg > 0 && !res.hasDamageFrames && !crackCovered ? dmg : 0;
        let pKey: string | undefined;
        if ((this.snowDepth >= 0.12 || bnLit > 0) && atlas.registry) {
          try { pKey = atlas.registry.ids.sprites.key(drawVis); } catch { /* ignore */ }
        }
        let snowCapSpec: ReturnType<typeof snowSurfaceCapFor>;
        if (this.snowDepth >= 0.12 && !cutaway && ghost === 0 && pKey) {
          const sheltered = (flat || pKey.includes("stairs")) && !!roofPlane && roofPlane(pvx, pvy, level) !== undefined;
          snowCapSpec = snowStructureOverlayFor(pKey, this.snowDepth, rotRaw & 3, sheltered) ?? snowSurfaceCapFor(pKey, this.snowDepth, rotRaw & 3);
        }
        const snowCapBucket = snowCapSpec ? snowDepthBucket(this.snowDepth) : 0;
        const bias = (roof ? 0.05 : layer * 0.01) + part.bias + (part.rfx ? RFX_SEAT_BIAS : 0) + (exact ? exactTieBreak(pu, pv, ghost > 0) : pieceTieBreak(vax, vay, ghost > 0)) + (rotRaw & ROT_VERTEX_POST ? vertexPostGlBias(hh, zf / zs) : 0) + (zs > 0 ? (lift / zs) * zf : 0); // roofs above every other layer of the cell; ADR-197 unique tie-break
        const deckTop = flat && !exact && cx.pieceAnchor !== "front" ? this.deckTop(atlas, vis) : undefined;
        const deckMask = deckTop === undefined ? 0 : rotSideMask(decks.mask(ax, ay, fw, fh, level, deckTop), vq); // view sides
        // ADR-381: static-part cache. A static part's instances are a pure function of the signature below
        // (every resolve input + the resolved frame + deck/crack state + view/layout epoch + entity index, so
        // slot reuse after swap-remove cannot alias). Dynamic parts (ghost / cutaway / fading / animated) are
        // never cached: their tmp changes per frame. On a hit, skip the slice loop, crack block and per-frame
        // FNV hash; the chunk sum comes from the stored per-part hashes and the rebuild list is built from
        // entries only if the chunk sum changed (see the rebuild loop below).
        const cacheKey = k * PIECE_PARTS_MAX + pi;
        let cacheHit = false;
        let entry = dynamic ? undefined : this.pieceCache.get(cacheKey);
        if (!dynamic) {
          const s = this.pieceSig;
          s[0] = vis; s[1] = d.variant![k]!; s[2] = rotRaw; s[3] = level; s[4] = layer; s[5] = ghost; s[6] = dmg;
          s[7] = tint; s[8] = tints?.[1] ?? 0; s[9] = pst; s[10] = psc;
          s[11] = tr.data.x[ts]!; s[12] = tr.data.y[ts]!; s[13] = tr.data.z[ts]!;
          s[14] = spk.sid; s[15] = spk.flags; s[16] = drawVis;
          s[17] = res.entry; s[18] = res.atlas; s[19] = res.ax; s[20] = res.ay; s[21] = res.flipX ? 1 : 0; s[22] = res.hasDamageFrames ? 1 : 0;
          s[23] = deckTop ?? -1; s[24] = deckMask; s[25] = lift; s[26] = (crack ? 1 : 0) | (snowCapBucket << 1);
          s[27] = vq; s[28] = atlas.layoutVersion; s[29] = i; s[30] = nightSet?.has(vis) ? 1 : 0; s[31] = cx.pieceAnchor === "front" ? 1 : 0; s[32] = rclip?.h0 ?? -1; s[33] = rclip?.k ?? 0; s[34] = rclip?.apex ? 1 + rclip.c : 0;
          if (entry) {
            cacheHit = true;
            for (let q = 0; q < PIECE_SIG_N; q++) if (s[q] !== entry.sig[q]) { cacheHit = false; break; }
          }
          if (cacheHit) {
            const ck = this.chunkKeyOf(Math.floor(ax / CHUNK_SIZE), Math.floor(ay / CHUNK_SIZE));
            const agg = aggFor(ck); agg.xor ^= entry!.hash; agg.floats += entry!.len; agg.statics++;
            let slots = this.chunkSlots.get(ck); if (!slots) this.chunkSlots.set(ck, (slots = []));
            slots.push(cacheKey);
            if (entry!.crack) this.crackOverlays++;
            // ADR-648: a single-part piece served from its entry earns a fast-path record; a multi-part
            // piece's part-0 entry belongs to another part set, so any record is dropped instead.
            if (pi === 0) { if (parts.length === 1) writePieceFast(k, i, e, d.visualId![k]!, d.variant![k]!, rotRaw, level, layer, tint, tints?.[1] ?? 0, pst, psc, tr.data.x[ts]!, tr.data.y[ts]!, tr.data.z[ts]!, spk.sid, spk.flags, drawVis); else this.pieceFast.delete(k); }
          }
        }
        if (!cacheHit) {
          tmp.length = 0;
          // per-column slices: columns c = x - y over the footprint
          const cMin = vax - (fy - 1), cMax = (fx - 1) - vay;
          const single = flat || exact || cMin === cMax;
          for (let c = cMin; c <= cMax; c++) {
            // front-most tile in column c: maximise x+y with x-y=c inside footprint
            let best = -1e9;
            for (let tyy = vay; tyy < fy; tyy++) { const txx = c + tyy; if (txx >= vax && txx < fx) best = Math.max(best, txx + tyy); }
            // depth anchor: the front-most tile's centre (front-corner pivot) or its front corner (centre pivot, whose
            // pixels extend down to that corner and must not be clipped by the terrain in front of the pivot)
            const front = cx.pieceAnchor === "front" ? 1 : 1.95;
            const key = (exact ? pu + pv - 1 + front : single ? fx + fy - 2 + front : best + front) + z * zf + bias;
            const colCenter = c * hw - sx; // relative to pivot (px)
            const sliceL = single || c === cMin ? -OPEN : colCenter - hw / 2;
            const sliceR = single || c === cMax ? OPEN : colCenter + hw / 2;
            // slice foot = screen y of the front corner of its front-most tile, relative to pivot
            const footDy = single ? 0 : (best + 2) * hh - z * zs - sy;
            const o = this.writeOne(sx, sy, key, psc, res, flags, (i * 0.618034) % 1, alpha, sliceL, sliceR, tint, footDy, 0, ghost, dmgOverlay, 0);
            o[27] = pOccT; if (rclip) { o[20] = rclip.h0; o[21] = rclip.k; o[22] = rclip.apex ? 1 : 0; o[23] = rclip.c; }
            if (deckMask) { o[38] = deckMask | (vfw << 4) | (vfh << 8); o[39] = deckTop!; }
            if (sway) { o[24] = sway[0]!; o[25] = sway[1]!; o[26] = sway[2]!; } // SpriteDef.sway (+ masks.sway weights in the shader)
            if (tints?.[1]) writeTint2(o, tints[1]);
            for (let q = 0; q < INSTANCE_FLOATS; q++) tmp.push(o[q]!);
            if (single) break;
          }
          if (crack) {
            const r = this.crackRes; const ck0 = tmp[2]!; // on top of the piece (its first instance's key + epsilon)
            const o = this.writeOne(sx, sy, ck0 + 0.002, 1, r, flags, 0, alpha, -OPEN, OPEN, 0, 0, 0, 0, 0, 0);
            o[27] = pOccT; for (let q = 0; q < INSTANCE_FLOATS; q++) tmp.push(o[q]!); this.crackOverlays++;
          }
          if (snowCapSpec && atlas.registry) {
            const ck0 = tmp[2]!;
            const capId = atlas.registry.ids.sprites.tryId(snowCapSpec.key);
            if (capId !== undefined && atlas.pageReady(capId, PRIO_NEAR) && atlas.resolve(capId, -1, 0, 0, 0, this.snowCapRes)) {
              const o = this.writeOne(sx + snowCapSpec.dx, sy + snowCapSpec.dy, ck0 + 0.0025, psc, this.snowCapRes, SpriteFlag.NoOutline | (atlas.isCrisp(this.snowCapRes.atlas) ? CRISP : 0), 0, alpha, -OPEN, OPEN, 0, 0, 0, 0, 0, 0);
              o[27] = pOccT; for (let q = 0; q < INSTANCE_FLOATS; q++) tmp.push(o[q]!);
            }
            if (snowCapSpec.icicle) {
              const icId = atlas.registry.ids.sprites.tryId(snowCapSpec.icicle);
              if (icId !== undefined && atlas.pageReady(icId, PRIO_NEAR) && atlas.resolve(icId, -1, 0, 0, 0, this.snowCapRes)) {
                const o = this.writeOne(sx + snowCapSpec.dx, sy + snowCapSpec.dy, ck0 + 0.003, psc, this.snowCapRes, SpriteFlag.NoOutline | (atlas.isCrisp(this.snowCapRes.atlas) ? CRISP : 0), 0, alpha, -OPEN, OPEN, 0, 0, 0, 0, 0, 0);
                o[27] = pOccT; for (let q = 0; q < INSTANCE_FLOATS; q++) tmp.push(o[q]!);
              }
            }
          }
          // ADR-820: Wildfire burning/scorched overlay on flammable Tier 0/1 base pieces (strictly tier < 2).
          if (bnLit > 0 && ghost === 0 && pKey && atlas.registry) {
            const fsKey = fireStructOverlayKey(pKey, rotRaw & 3);
            const fsAnim = fsKey ? fireStructAnimState(bnLit, bnInt) : null;
            if (fsKey && fsAnim) {
              const fsId = atlas.registry.ids.sprites.tryId(fsKey);
              if (fsId !== undefined && atlas.pageReady(fsId, PRIO_NEAR)) {
                const aIdx = atlas.animIndex(fsId, fsAnim);
                if (atlas.resolve(fsId, aIdx, 0, fireAnimTime(cx.now, i), 0, this.snowCapRes)) {
                  const ck0 = tmp[2]!;
                  const o = this.writeOne(sx, sy, ck0 + 0.004, psc, this.snowCapRes, SpriteFlag.NoOutline | (atlas.isCrisp(this.snowCapRes.atlas) ? CRISP : 0), 0, alpha, -OPEN, OPEN, 0, 0, 0, 0, 0, 0);
                  o[27] = pOccT; for (let q = 0; q < INSTANCE_FLOATS; q++) tmp.push(o[q]!);
                }
              }
            }
          }
          if (dynamic) {
            if (pi === 0) this.pieceFast.delete(k); // ADR-648: dynamic frames own no fast-path record
            // ADR-328: remember the chunk even when the piece is off screen (below): it is empty of static
            // pieces only while this piece is dynamic, and deleting it would reset its fade-in clock.
            const dck = this.chunkKeyOf(Math.floor(ax / CHUNK_SIZE), Math.floor(ay / CHUNK_SIZE));
            this.dynamicChunkKeys.add(dck);
            aggFor(dck).dynamics++;
            if (sx < rect.x0 - 512 || sx > rect.x1 + 512 || sy < rect.y0 - 256 || sy > rect.y1 + 1024) continue;
            for (let j = 0; j < tmp.length; j += INSTANCE_FLOATS) this.pushOcc(tmp, j, occT, cx.style.occlusion.mode);
          } else {
            const ck = this.chunkKeyOf(Math.floor(ax / CHUNK_SIZE), Math.floor(ay / CHUNK_SIZE));
            // per-part FNV over tmp (fresh seed per part — the chunk sum XORs part hashes, so dense
            // reordering alone does not change the sum and does not rebuild).
            let h = 0x811c9dc5;
            for (let j = 0; j < tmp.length; j++) h = Math.imul(h ^ Math.round(tmp[j]! * 64), 16777619) >>> 0;
            if (!entry) { entry = { sig: new Float64Array(PIECE_SIG_N), tmp: new Float32Array(0), len: 0, hash: 0, crack: false }; this.pieceCache.set(cacheKey, entry); }
            entry.sig.set(this.pieceSig); // filled above; the slice loop does not touch the scratch
            entry.len = tmp.length;
            if (entry.tmp.length < tmp.length) entry.tmp = new Float32Array(tmp.length);
            entry.tmp.set(tmp as unknown as ArrayLike<number>);
            entry.hash = h; entry.crack = crack;
            const agg = aggFor(ck); agg.xor ^= h; agg.floats += tmp.length; agg.statics++;
            let slots = this.chunkSlots.get(ck); if (!slots) this.chunkSlots.set(ck, (slots = []));
            slots.push(cacheKey);
            // ADR-648: same record/drop rule as the cache-hit branch.
            if (pi === 0) { if (parts.length === 1) writePieceFast(k, i, e, d.visualId![k]!, d.variant![k]!, rotRaw, level, layer, tint, tints?.[1] ?? 0, pst, psc, tr.data.x[ts]!, tr.data.y[ts]!, tr.data.z[ts]!, spk.sid, spk.flags, drawVis); else this.pieceFast.delete(k); }
          }
        }
      }
    }
    { const t = this.cover; this.cover = this.coverNext; this.coverNext = t; }
    // ADR-381: rebuild only chunks whose static content changed. A chunk's sum is the XOR of its static parts'
    // per-part hashes ^ its total float count (order-independent, so dense reordering alone does not rebuild).
    // Unchanged chunks keep their GPU buffer and are just marked seen; the instance list is rebuilt from the
    // per-part cache entries only for changed chunks. Chunks with no static parts this frame are kept alive
    // only while their pieces are dynamic (ADR-328); otherwise the sweep below drops them when on screen
    // (off-screen chunks are kept by that sweep either way — a hidden off-screen chunk's buffer used to be
    // deleted here via its stale empty scratch entry and rebuilt on return; keeping it is correct because the
    // sum comparison still rebuilds it if any piece changed while it was hidden).
    for (const [ck, agg] of chunkAgg) {
      const sum = (agg.xor ^ agg.floats) >>> 0;
      let sc = this.statics.get(ck);
      if (agg.statics === 0) {
        if (sc && agg.dynamics > 0) {
          // ADR-328: every static piece in this chunk is dynamic this frame (a swinging door, a faded
          // occluder) — keep the chunk alive but empty instead of deleting it, so its fade-in clock
          // (born) survives the swing and the piece does not blink back in on the swing's last frame.
          if (sc.count !== 0) { sc.count = 0; sc.checksum = sum; sc.maxZ = 0; this.staticRebuilds++; }
          sc.seen = this.frameNo;
        } else if (sc) { this.gl.deleteBuffer(sc.vbo); this.gl.deleteVertexArray(sc.vao); this.statics.delete(ck); }
        continue;
      }
      if (sc && sc.checksum === sum) { sc.seen = this.frameNo; this.staticInstances += sc.count; continue; }
      // changed: rebuild the instance list from the per-part cache entries (fresh or cached tmp)
      let list = scratch.get(ck); if (!list) scratch.set(ck, (list = [])); else list.length = 0;
      const slots = this.chunkSlots.get(ck) ?? [];
      for (const key of slots) { const en = this.pieceCache.get(key)!; for (let j = 0; j < en.len; j++) list.push(en.tmp[j]!); }
      const gl = this.gl;
      if (!sc) { const vbo = gl.createBuffer()!; const [cxs, cys] = ck.split(",").map(Number) as [number, number]; sc = { vbo, vao: this.makeVao(vbo), count: 0, checksum: 0, cx: cxs, cy: cys, maxZ: 0, seen: 0, born: cx.now }; this.statics.set(ck, sc); }
      // sort within chunk back-to-front for nicer edge blending
      const cnt = list.length / INSTANCE_FLOATS; const F = INSTANCE_FLOATS; const order = Array.from({ length: cnt }, (_, j) => j).sort((a, b) => (list[a * F + 2]! - list[b * F + 2]!) || (list[a * F + 1]! - list[b * F + 1]!) || (list[a * F]! - list[b * F]!) || (list[a * F + 4]! - list[b * F + 4]!)); // ADR-197: total order
      const buf = new Float32Array(list.length); let maxZ = 0;
      order.forEach((j, o) => { for (let q = 0; q < INSTANCE_FLOATS; q++) buf[o * INSTANCE_FLOATS + q] = list[j * INSTANCE_FLOATS + q]!; });
      for (let j = 0; j < cnt; j++) maxZ = Math.max(maxZ, -(buf[j * INSTANCE_FLOATS + 1]! - 0));
      gl.bindBuffer(gl.ARRAY_BUFFER, sc.vbo); gl.bufferData(gl.ARRAY_BUFFER, buf, gl.STATIC_DRAW);
      sc.data = buf; sc.count = cnt; sc.checksum = sum; sc.maxZ = maxZ; this.staticRebuilds++;
      sc.seen = this.frameNo;
      this.staticInstances += sc.count;
    }
    for (const sc of this.statics.values()) if (sc.seen !== this.frameNo && !this.chunkOnScreen(sc.cx, sc.cy, rect, hw, hh)) { sc.seen = this.frameNo; this.culledChunks++; }
    for (const [ck, sc] of this.statics) if (sc.seen !== this.frameNo) { this.gl.deleteBuffer(sc.vbo); this.gl.deleteVertexArray(sc.vao); this.statics.delete(ck); scratch.delete(ck); this.chunkSlots.delete(ck); }
  }

  upload(): void {
    if (this.intCount > 0) {
      const gl = this.gl;
      if (!this.intVbo) { this.intVbo = gl.createBuffer()!; this.intVao = this.makeVao(this.intVbo); }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.intVbo); gl.bufferData(gl.ARRAY_BUFFER, this.intBuf.subarray(0, this.intCount * INSTANCE_FLOATS), gl.DYNAMIC_DRAW);
    }
    if (this.visible === 0) return;
    const gl = this.gl; const bytes = this.visible * INSTANCE_FLOATS * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    if (bytes > this.gpuBytes) { this.gpuBytes = this.capacity * INSTANCE_FLOATS * 4; gl.bufferData(gl.ARRAY_BUFFER, this.gpuBytes, gl.DYNAMIC_DRAW); }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.inst, 0, this.visible * INSTANCE_FLOATS);
  }

  /** ADR-655 (CPU half of setup): every uniform value the sprite program reads for `pass`, as plain numbers, so a second
   *  submission backend binds exactly what the GL path binds. Pinned against the GL setup() call stream by
   *  adr655_sprite_split.test.ts. `viewPx` = the drawing-buffer size (GL: gl.drawingBufferWidth/Height). */
  spriteUniforms(pass: "shadow" | "sprite", view: Float32Array, depth: Float32Array, atlas: AtlasManager, time: number, wind: number,
    shadowDir: readonly [number, number], shadowAlpha: number, style: StyleConfig, viewPx: readonly [number, number]): SpriteUniforms {
    const oc = style.occlusion, sw = atlas.sideWindows, co = this.characterOpts;
    const win = (w: { split: number; off0: number; off1: number }): [number, number, number] => [w.split, w.off0, w.off1];
    return {
      view: [view[0]!, view[1]!, view[2]!, view[3]!], depth: [depth[0]!, depth[1]!], viewPx: [viewPx[0], viewPx[1]],
      season: [this.season.fall, this.season.winter, this.seasonSnowCap], zPerPx: this.zFactor / this.iso.zStep, hh: this.iso.tileH / 2, hw: this.iso.tileW / 2,
      time, wind, windVec: [this.windVec[0]!, this.windVec[1]!], windDir: [this.windDir[0]!, this.windDir[1]!, this.windDir[2]!, this.windDir[3]!], shadowColor: [this.shadowColor[0]!, this.shadowColor[1]!, this.shadowColor[2]!],
      frostColor: [...style.fx.frostColor] as [number, number, number], flushTint: [...style.fx.flushTint] as [number, number, number], wetDarken: style.fx.wetDarken, wetSheen: style.fx.wetSheen,
      shadowPass: pass === "shadow" ? 1 : 0, shadowMode: this.shadowModeFor(style), blobAspect: style.blobShadow.aspect, shadowSoft: this.sun ? this.sun.soft : 0, shadowQ: this.sun ? this.sun.q : 0,
      shadowDir: [shadowDir[0], shadowDir[1]], shadowAlpha, outline: style.outline.enabled ? style.outline.widthPx : 0,
      outlineColor: [...style.outline.color] as [number, number, number, number], charOutline: co.outlineWidthPx, charOutlineColor: [...co.outlineColor] as [number, number, number, number],
      occMode: oc.mode === "dither" ? 1 : 0, occAlpha: oc.alpha, occRadius: oc.radiusPx, focusScr: [this.focusScr[0], this.focusScr[1]], silhouette: 0,
      silColor: [...oc.silhouetteColor] as [number, number, number, number], alphaMul: 1, texel: 1 / atlas.layerSize, emisStrength: style.emissiveStrength, nightGate: this.nightGate,
      faceBias: co.faceMipBias, faceContrast: co.faceContrast, faceUnlit: co.faceUnlit, poolFirst: atlas.poolFirst,
      winE: win(sw.emis), winS: win(sw.sheen), winW: win(sw.sway), winT: win(sw.tint),
    };
  }

  /** ADR-655: the per-frame instance streams prepare() produced, in submission order (statics via staticDraws). */
  drawList(): SpriteDrawList {
    return {
      main: { data: this.inst, count: this.visible }, interior: { data: this.intBuf, count: this.intCount },
      late: { data: this.lateBuf, count: this.lateCount }, silhouette: this.silOn ? this.silInst : null,
    };
  }

  /** ADR-664: sun shadows this frame (IsoRenderer sets it; null = the style's own mode, e.g. blob). `soft` texels, `q` 1|2,
   *  `interiorAlpha` = the blob alpha interior (roofed cutaway) rows keep: no sun reaches under a roof. */
  sun: { soft: number; q: number; interiorAlpha: number } | null = null;
  /** Shadow mode uniform: 0 blob, 1 projected (sun shadows force projected). */
  shadowModeFor(style: StyleConfig): number { return this.sun || style.shadowMode !== "blob" ? 1 : 0; }
  /** The values last bound to uShadowMode / uShadowSoft / uShadowQ (GL zero-initialises uniforms at link), so the legacy
   *  blob path issues exactly the pre-ADR-664 call stream (adr655 golden) and sun mode adds only the calls that change. */
  private glShadow?: { mode: number; soft: number; q: number };
  private shadowModeUniforms(u: Program["u"], style: StyleConfig, force = false): void {
    const gl = this.gl, c = (this.glShadow ??= { mode: -1, soft: 0, q: 0 }); const mode = this.shadowModeFor(style), soft = this.sun ? this.sun.soft : 0, q = this.sun ? this.sun.q : 0;
    if (force || mode !== c.mode) { gl.uniform1i(u.uShadowMode!, mode); c.mode = mode; }
    if (soft !== c.soft) { gl.uniform1f(u.uShadowSoft ?? null, soft); c.soft = soft; }
    if (q !== c.q) { gl.uniform1i(u.uShadowQ ?? null, q); c.q = q; }
  }
  private setupFrame = -1; private setupTex: WebGLTexture | null = null;
  private static readonly ZERO2: readonly [number, number] = [0, 0];
  private setup(pass: "shadow" | "sprite", u: Program["u"], view: Float32Array, depth: Float32Array, atlas: AtlasManager, time: number, wind: number,
    shadowDir: readonly [number, number], shadowAlpha: number, style: StyleConfig): void {
    const gl = this.gl;
    gl.useProgram(this.prog.prog);
    // first sprite pass of the frame uploads everything; later passes (shadow / sprite / silhouette / late) only the
    // per-pass uniforms: textures + frame constants stay bound (nothing else draws in between). ~110 fewer GL calls/frame.
    if (this.setupFrame === this.frameNo && this.setupTex === atlas.tex) {
      gl.uniform1f(u.uWind!, wind); gl.uniform1i(u.uShadowPass!, pass === "shadow" ? 1 : 0);
      gl.uniform2f(u.uShadowDir!, shadowDir[0], shadowDir[1]); gl.uniform1f(u.uShadowAlpha!, shadowAlpha);
      if (pass === "shadow") this.shadowModeUniforms(u, style); // ADR-664: the sun mode can differ from the frame's first setup
      gl.uniform1i(u.uSilhouette!, 0); gl.uniform1f(u.uAlphaMul!, 1); gl.uniform1f(u.uOutline!, style.outline.enabled ? style.outline.widthPx : 0);
      return;
    }
    this.setupFrame = this.frameNo; this.setupTex = atlas.tex;
    gl.uniform4fv(u.uView!, view); gl.uniform2fv(u.uDepth!, depth); gl.uniform2f(u.uViewPx!, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform3f(u.uSeason ?? null, this.season.fall, this.season.winter, this.seasonSnowCap);
    gl.uniform1f(u.uZPerPx!, this.zFactor / this.iso.zStep); gl.uniform1f(u.uHH!, this.iso.tileH / 2); gl.uniform1f(u.uHW ?? null, this.iso.tileW / 2);
    gl.uniform1f(u.uTime!, time); gl.uniform1f(u.uWind!, wind);
    gl.uniform2fv(u.uWindVec!, this.windVec); gl.uniform4fv(u.uWindDir!, this.windDir); gl.uniform3fv(u.uShadowColor!, this.shadowColor);
    gl.uniform3fv(u.uFrostColor!, style.fx.frostColor); gl.uniform3fv(u.uFlushTint!, style.fx.flushTint);
    gl.uniform1f(u.uWetDarken!, style.fx.wetDarken); gl.uniform1f(u.uWetSheen!, style.fx.wetSheen);
    gl.uniform1i(u.uShadowPass!, pass === "shadow" ? 1 : 0);
    this.shadowModeUniforms(u, style, true);
    gl.uniform1f(u.uBlobAspect!, style.blobShadow.aspect);
    gl.uniform2f(u.uShadowDir!, shadowDir[0], shadowDir[1]); gl.uniform1f(u.uShadowAlpha!, shadowAlpha);
    gl.uniform1f(u.uOutline!, style.outline.enabled ? style.outline.widthPx : 0);
    gl.uniform4fv(u.uOutlineColor!, style.outline.color);
    gl.uniform1f(u.uCharOutline ?? null, this.characterOpts.outlineWidthPx); gl.uniform4fv(u.uCharOutlineColor ?? null, this.characterOpts.outlineColor);
    const oc = style.occlusion;
    gl.uniform1i(u.uOccMode!, oc.mode === "dither" ? 1 : 0); gl.uniform1f(u.uOccAlpha!, oc.alpha); gl.uniform1f(u.uOccRadius!, oc.radiusPx);
    gl.uniform2f(u.uFocusScr!, this.focusScr[0], this.focusScr[1]); gl.uniform1i(u.uSilhouette!, 0); gl.uniform4fv(u.uSilColor!, oc.silhouetteColor);
    gl.uniform1f(u.uAlphaMul!, 1); gl.uniform1f(u.uTexel!, 1 / atlas.layerSize); gl.uniform1f(u.uEmisStrength!, style.emissiveStrength); gl.uniform1f(u.uNightGate!, this.nightGate);
    gl.uniform1f(u.uFaceBias!, this.characterOpts.faceMipBias); gl.uniform1f(u.uFaceContrast!, this.characterOpts.faceContrast); gl.uniform1f(u.uFaceUnlit!, this.characterOpts.faceUnlit);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlas.tex); gl.uniform1i(u.uAtlas!, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, atlas.frameTex); gl.uniform1i(u.uFrames!, 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlas.emisTex); gl.uniform1i(u.uEmis!, 2);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlas.sheenTex); gl.uniform1i(u.uSheenM!, 3);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlas.swayTex); gl.uniform1i(u.uSwayM!, 4);
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlas.tintMaskTex); gl.uniform1i(u.uTintM!, 5);
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, atlas.tintTex); gl.uniform1i(u.uTints!, 6);
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlas.poolTex); if (u.uPoolTex) gl.uniform1i(u.uPoolTex, 7); if (u.uPoolFirst) gl.uniform1i(u.uPoolFirst, atlas.poolFirst);
    // ADR-647: palette routing table (vertex) + the two classes' texture trios (fragment, units 9-14).
    // Skipped whole when the program has no palette uniforms (a stripped/mock program never samples them).
    if (u.uPalInfo) {
      gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_2D, atlas.palFrameTex ?? this.palInfoDummy()); gl.uniform1i(u.uPalInfo, 8);
      const palW = atlas.palTex.get("wear"), palB = atlas.palTex.get("body");
      gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D_ARRAY, palW?.indexTex ?? this.palDummy("int")); if (u.uPalIndexW) gl.uniform1i(u.uPalIndexW, 9);
      gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D_ARRAY, palW?.paletteTex ?? this.palDummy("rgba")); if (u.uPalPaletteW) gl.uniform1i(u.uPalPaletteW, 10);
      gl.activeTexture(gl.TEXTURE11); gl.bindTexture(gl.TEXTURE_2D_ARRAY, palW?.midTex ?? this.palDummy("rgba")); if (u.uPalMidW) gl.uniform1i(u.uPalMidW, 11);
      gl.activeTexture(gl.TEXTURE12); gl.bindTexture(gl.TEXTURE_2D_ARRAY, palB?.indexTex ?? this.palDummy("int")); if (u.uPalIndexB) gl.uniform1i(u.uPalIndexB, 12);
      gl.activeTexture(gl.TEXTURE13); gl.bindTexture(gl.TEXTURE_2D_ARRAY, palB?.paletteTex ?? this.palDummy("rgba")); if (u.uPalPaletteB) gl.uniform1i(u.uPalPaletteB, 13);
      gl.activeTexture(gl.TEXTURE14); gl.bindTexture(gl.TEXTURE_2D_ARRAY, palB?.midTex ?? this.palDummy("rgba")); if (u.uPalMidB) gl.uniform1i(u.uPalMidB, 14);
    }
    const sw = atlas.sideWindows; // ADR-510
    if (u.uWinE) gl.uniform3i(u.uWinE, sw.emis.split, sw.emis.off0, sw.emis.off1); if (u.uWinS) gl.uniform3i(u.uWinS, sw.sheen.split, sw.sheen.off0, sw.sheen.off1);
    if (u.uWinW) gl.uniform3i(u.uWinW, sw.sway.split, sw.sway.off0, sw.sway.off1); if (u.uWinT) gl.uniform3i(u.uWinT, sw.tint.split, sw.tint.off0, sw.tint.off1);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Static (cached) build-piece chunks: opaque, depth-written, one draw per visible chunk. */
  drawStatic(view: Float32Array, depth: Float32Array, atlas: AtlasManager, time: number, now: number, rect: Rect, activeKeys: ReadonlySet<string> | undefined, style: StyleConfig, stats: FrameStats): void {
    if (!atlas.tex || this.statics.size === 0) { this.staticChunksDrawn = 0; return; }
    const gl = this.gl; const { u } = this.prog;
    this.setup("sprite", u, view, depth, atlas, time, 0, SpriteBatch.ZERO2, 0, style);
    let drawn = 0;
    for (const d of this.staticDraws(now, rect, activeKeys)) {
      gl.uniform1f(u.uAlphaMul!, d.alphaMul);
      gl.bindVertexArray(d.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, d.count);
      stats.drawCalls++; drawn++;
    }
    gl.bindVertexArray(null);
    gl.uniform1f(u.uAlphaMul!, 1);
    this.staticChunksDrawn = drawn;
  }

  private staticDrawsOut: StaticDraw[] = [];
  /** ADR-655 (CPU half of drawStatic): the static chunks to draw this frame in painter order, culled to `rect`, with their
   *  fade-in alpha. Both submission backends consume this list; the GL one is drawStatic above. */
  staticDraws(now: number, rect: Rect, activeKeys: ReadonlySet<string> | undefined): readonly StaticDraw[] {
    const out = (this.staticDrawsOut ??= []); out.length = 0;
    const hw = this.iso.tileW / 2, hh = this.iso.tileH / 2, S = CHUNK_SIZE;
    const order = this.staticOrder; order.length = 0; const vq = this.iso.view ?? 0;
    for (const [ck, sc] of this.statics) {
      if (activeKeys && !activeKeys.has(ck)) continue;
      const vr = viewRect(sc.cx * S, sc.cy * S, S, S, vq); order.push({ sc, ck, x0: vr.x, y0: vr.y });
    }
    // ADR-599: far chunks first (view-space painter order: u + v, then u). Map insertion order is arbitrary and every static
    // instance writes depth, so a nearer chunk drawn first made its half-transparent edge texels block the farther chunk's
    // wall behind them: a 1-3 px see-through slit on every wall joint that straddles a chunk seam.
    order.sort((a, b) => (a.x0 + a.y0) - (b.x0 + b.y0) || a.x0 - b.x0);
    for (const { sc, ck, x0, y0 } of order) {
      const sxMin = (x0 - (y0 + S)) * hw - 128, sxMax = (x0 + S - y0) * hw + 128;
      const syMin = (x0 + y0) * hh - 1024, syMax = (x0 + y0 + 2 * S) * hh + 64;
      if (sxMax < rect.x0 || sxMin > rect.x1 || syMax < rect.y0 || syMin > rect.y1) continue;
      out.push({ key: ck, vao: sc.vao, data: sc.data, count: sc.count, checksum: sc.checksum, alphaMul: this.chunkFadeIn > 0 ? Math.min(1, (now - sc.born) / this.chunkFadeIn) : 1 });
    }
    return out;
  }

  draw(pass: "shadow" | "sprite", view: Float32Array, depth: Float32Array, atlas: AtlasManager, time: number, wind: number,
    shadowDir: readonly [number, number], shadowAlpha: number, style: StyleConfig, stats: FrameStats): void {
    if ((this.visible === 0 && this.intCount === 0) || !atlas.tex) return;
    const intSun = pass === "shadow" && !!this.sun; // ADR-664: roofed interior rows keep the blob contact shadow
    if (pass === "shadow" && ((shadowAlpha <= 0 && !(intSun && this.sun!.interiorAlpha > 0 && this.intCount > 0)) || style.shadowMode === "none")) return;
    const gl = this.gl; const { u } = this.prog;
    this.setup(pass, u, view, depth, atlas, time, wind, shadowDir, shadowAlpha, style);
    if (this.visible > 0 && (pass === "sprite" || shadowAlpha > 0)) {
      gl.bindVertexArray(this.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.visible);
      stats.drawCalls++;
    }
    if (this.intCount > 0 && this.intVao) {
      // interior pass in painter's order (floor, occupants, cutaway walls): no depth test so the floor is never clipped
      const dt = gl.isEnabled(gl.DEPTH_TEST); if (pass === "sprite") gl.disable(gl.DEPTH_TEST);
      if (intSun) { gl.uniform1i(u.uShadowMode!, 0); (this.glShadow ??= { mode: -1, soft: 0, q: 0 }).mode = 0; gl.uniform1f(u.uShadowAlpha!, this.sun!.interiorAlpha); }
      if (!intSun || this.sun!.interiorAlpha > 0) { gl.bindVertexArray(this.intVao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.intCount); stats.drawCalls++; }
      if (dt) gl.enable(gl.DEPTH_TEST);
    }
    gl.bindVertexArray(null);
    if (pass === "sprite") stats.sprites = this.visible + this.intCount + this.staticInstances;
  }

  /** Faded occluders (late batch): depth-tested, no depth write. Call after drawSilhouette. */
  drawLate(view: Float32Array, depth: Float32Array, atlas: AtlasManager, time: number, wind: number, style: StyleConfig, stats: FrameStats): void {
    if (this.lateCount === 0 || !atlas.tex || !this.lateVao) return;
    const gl = this.gl; const { u } = this.prog;
    this.setup("sprite", u, view, depth, atlas, time, wind, SpriteBatch.ZERO2, 0, style);
    gl.depthMask(false);
    gl.bindVertexArray(this.lateVao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.lateCount); gl.bindVertexArray(null);
    gl.depthMask(true);
    stats.drawCalls++; stats.sprites += this.lateCount;
  }

  /** Focus (local player) silhouette through occluders: one instance, depth GREATER, no depth write. Call after draw("sprite"). */
  drawSilhouette(view: Float32Array, depth: Float32Array, atlas: AtlasManager, time: number, wind: number, style: StyleConfig, stats: FrameStats): void {
    if (!this.silOn || !style.occlusion.enabled || !style.occlusion.silhouette || !atlas.tex) return;
    const gl = this.gl; const { u } = this.prog;
    if (!this.silVbo) { this.silVbo = gl.createBuffer()!; this.silVao = this.makeVao(this.silVbo); }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.silVbo); gl.bufferData(gl.ARRAY_BUFFER, this.silInst, gl.DYNAMIC_DRAW);
    this.setup("sprite", u, view, depth, atlas, time, wind, SpriteBatch.ZERO2, 0, style);
    gl.uniform1i(u.uSilhouette!, 1); gl.uniform1f(u.uOutline!, 0);
    gl.depthFunc(gl.GREATER); gl.depthMask(false);
    gl.bindVertexArray(this.silVao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1); gl.bindVertexArray(null);
    gl.depthMask(true); gl.depthFunc(gl.LESS); gl.uniform1i(u.uSilhouette!, 0);
    stats.drawCalls++;
  }
}

/**
 * Deck layer (floors, foundations; gameplay building/structure.ts LAYER_DECK, world BuildingGrid layer 0). Roofs share
 * that layer but are not flat, so they are told apart by sprite (AtlasManager.isRoof), never by a layer number.
 * TODO(world): import a named layer enum once @engine/world exports one.
 */
export let PIECE_LAYER_DECK = 0;
/** Override the deck layer index (inject gameplay's LAYER_DECK). */
export function setPieceLayers(l: { deck: number }): void { PIECE_LAYER_DECK = l.deck; }
const flatLayer = (layer: number, roof: boolean): boolean => layer === PIECE_LAYER_DECK && !roof;

/** Chunk keys whose tiles may project into the iso rect (tile box from inverted rect corners). ADR-253: the box is in
 *  view space (quarter `view`); each view-space chunk cell maps back to its world chunk (chunk squares stay aligned). */
export function visibleChunkKeys(rect: Rect, hw: number, hh: number, zs: number, maxZ: number, view = 0): string[] {
  const a0 = rect.x0 / hw, a1 = rect.x1 / hw; // u - v
  const b0 = rect.y0 / hh, b1 = (rect.y1 + maxZ * zs) / hh; // u + v
  const xMin = Math.floor((a0 + b0) / 2) - 2, xMax = Math.ceil((a1 + b1) / 2) + 2;
  const yMin = Math.floor((b0 - a1) / 2) - 2, yMax = Math.ceil((b1 - a0) / 2) + 2;
  const out: string[] = []; const q = view & 3;
  for (let cy = Math.floor(yMin / CHUNK_SIZE); cy <= Math.floor(yMax / CHUNK_SIZE); cy++)
    for (let cx = Math.floor(xMin / CHUNK_SIZE); cx <= Math.floor(xMax / CHUNK_SIZE); cx++) {
      // reject chunks whose diamond misses the rect horizontally/vertically
      const x0 = cx * CHUNK_SIZE, y0 = cy * CHUNK_SIZE, S = CHUNK_SIZE;
      if ((x0 + S - y0) * hw < rect.x0 - hw || (x0 - y0 - S) * hw > rect.x1 + hw) continue;
      if ((x0 + y0 + 2 * S) * hh < rect.y0 || (x0 + y0) * hh - maxZ * zs > rect.y1 + hh) continue;
      // view chunk cell (cx, cy) -> world chunk (inverse of viewRect on a chunk square)
      out.push(q === 0 ? chunkKey(cx, cy) : q === 1 ? chunkKey(cy, -cx - 1) : q === 2 ? chunkKey(-cx - 1, -cy - 1) : chunkKey(-cy - 1, cx));
    }
  return out;
}

/** Set of packed tile keys (tileKey, see building/modular.ts) forming the building the focus stands in, or null when not in a roofed building. */
export function cutawayRegion(grid: BuildingGrid, tx: number, ty: number, level: number, maxTiles = 600, isRoofSprite: (spriteId: number) => boolean = () => false): Set<number> | null {
  // anything on a higher level (roofs included: deck pieces of level+1) covers the tile; isRoofSprite is kept for
  // roof pieces gameplay places on the walls' own level. ADR-309: a floor under a missing ceiling still counts if
  // this connected footprint has cover somewhere (so indoor zoom does not pop in roof holes).
  const roofAt = (x: number, y: number): boolean => {
    const id = grid.at(x, y, level, PIECE_LAYER_DECK); if (!id) return false;
    const inst = grid.get(id); if (!inst) return false; const sp = grid.pieces.get(inst.piece).sprite;
    return (sp !== undefined && isRoofSprite(sp)) || grid.pieces.get(inst.piece).key.startsWith("roof");
  };
  const covered = (x: number, y: number): boolean => {
    for (let lv = level + 1; lv < 16; lv++) if (grid.at(x, y, lv) !== 0) return true;
    return roofAt(x, y);
  };
  const inside = (x: number, y: number): boolean => covered(x, y) || grid.at(x, y, level, PIECE_LAYER_DECK) !== 0;
  if (!inside(tx, ty)) return null;
  const seen = new Set<number>([tileKey(tx, ty)]);
  // ADR-381: index queue, not q.shift() — shift() is O(n) per dequeue, so a 600-tile fill was ~180k moves/frame.
  const qx: number[] = [tx], qy: number[] = [ty]; let head = 0;
  let anyCover = covered(tx, ty);
  while (head < qx.length && seen.size < maxTiles) {
    const x = qx[head]!, y = qy[head]!; head++;
    for (let d = 0; d < 4; d++) {
      const nx = x + (d === 0 ? 1 : d === 1 ? -1 : 0), ny = y + (d === 2 ? 1 : d === 3 ? -1 : 0), k = tileKey(nx, ny);
      if (!seen.has(k) && inside(nx, ny)) { seen.add(k); qx.push(nx); qy.push(ny); if (covered(nx, ny)) anyCover = true; }
    }
  }
  return anyCover ? seen : null;
}

function footprintHits(region: Set<number>, ax: number, ay: number, fw: number, fh: number): boolean {
  for (let y = ay - 1; y <= ay + fh; y++) for (let x = ax - 1; x <= ax + fw; x++) if (region.has(tileKey(x, y))) return true;
  return false;
}

/**
 * Incremental sort for frame-coherent keys: insertion sort that gives up after `budget` element moves (returns false; the
 * caller falls back to a full sort). Last frame's order is mostly preserved (gather order is stable and depth keys move
 * slowly), so this is ~O(n) in the steady state instead of O(n log n).
 */
export function insertionSortBudget(a: Uint32Array, budget: number): boolean {
  let moves = 0;
  for (let i = 1; i < a.length; i++) {
    const v = a[i]!; let j = i - 1;
    if (a[j]! <= v) continue;
    while (j >= 0 && a[j]! > v) { a[j + 1] = a[j]!; j--; if (++moves > budget) { a[j + 1] = v; return false; } }
    a[j + 1] = v;
  }
  return true;
}
