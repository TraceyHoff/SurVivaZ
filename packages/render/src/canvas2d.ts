import { reportRenderError } from "./report.js";
/**
 * Canvas2DRenderer: sprite fallback when WebGL2 cannot be created (console browsers after a GPU reset, WebGL blocked for
 * the origin, software-only devices). Draws the REAL sprite art from the same manifest + atlas PNGs and the same view
 * World IsoView fills for IsoRenderer: terrain diamonds, depth-sorted sprites (Transform + Sprite + AnimState), and a
 * day/night lightmap (ambient + iso light ellipses, multiplied; ADR-216), and paper-doll wearables (tinted on the CPU, ADR-128 head offset).
 * No bloom or masks. Building pieces (ADR-197) are painted level by level in a total order, with deck side faces
 * clipped where a neighbouring deck covers them. ADR-417: indoor cutaway + Occluder fading, the same pass WebGL2
 * runs in SpriteBatch.prepare — roofs / upper floors / front walls above or in front of the focus entity fade to
 * the cutaway alpha instead of hiding the player, and tall sprites in front of the player fade to their
 * Occluder.fade. Without it the console browser (which lands here whenever WebGL2 cannot be created) drew every
 * ceiling and front wall opaque over the player indoors.
 *
 * Presents the subset of the IsoRenderer surface the client uses (camera, capabilities, atlas.setRegistry, bindGameplay,
 * loadLook, resize, render, tilemap, setFocusEntity, diagReport) so IsoView can drive either one.
 */
import { Transform, PrevTransform, entityIndex, getAppearance, sxResourceStage, SxFamily, sxBaseSeason, sxOverlays, sxOverlayKey, sxWaterState, sxWaterOverlayKey, sxParticleRates, type World, type Entity } from "@engine/core";
import { GrazedTiles } from "./grazedTiles.js";
import { fireAnimTime, hearthParticles, pieceFireFrame, isFireAnim, type HearthParticle } from "./fire-anim.js";
import { BAROMETER_VANE_LIFT_PX, BAROMETER_VANE_SPRITE, WINDSOCK_SOCK_LIFT_PX, WINDSOCK_SOCK_SPRITE, vaneAnim, windArtDir, windsockSockAnim, windsockSockBehindPole } from "./building/weatherStation.js";
import { previewLayers2D, tintPixels, type PreviewLayer2D } from "./character/preview2d.js";
import { worldToScreen, toView, fromView, viewRect, DEFAULT_ISO, CHUNK_SIZE, floorToTerrainZ, terrainZToFloor, renderTileHeight, isWaterId, waterShoreTint, VIEW_COS, VIEW_SIN, type TileMap, type Chunk , type MicroBiomeSample } from "@engine/world";
import { C2D_GT_Z_CLAMP, c2dClampHeight, c2dCliffShade, c2dGroundGeometry, c2dGtDatum, c2dGtPads, c2dNeighbourLow, c2dTileHeight, drawC2DGroundCell, drawC2DLedgeLips, fillC2DPoly, offsetC2DPoly, type C2DGroundGeom, type C2DSide } from "./canvasGroundHeight.js";
import { allWaterfallArtKeys, planWaterfallArt, tileSurfaceHeight, WATERFALL_ANIM } from "./waterfallTiles.js";
import { planDrainArt, drainArtResident, drainFlowAt, drainFloodCoreAt, drainFloodSlopeEligibleAt, worldToViewDelta, DRAIN_DECAL_MODE, DRAIN_VTILE_MODE, type DrainArtInstance, type DrainArtInput } from "./drainArt.js";
import { makeWaterSlope, waterCornerDropsPx } from "./waterSlope.js";
import type { AssetRegistry } from "@engine/assets";
import { IsoCamera } from "./camera.js";
import { Sprite, LightSource, Occluder, SpriteAlpha, TintNeutral } from "./components.js";
import { frameAnim } from "./frame-select.js";
import { Canvas2DLightmap, lightRadiusPx, type C2DLight } from "./canvasLight.js";
import { floodSpill, LightVisibilityCache, LIGHT_MAX_RADIUS, type LightOcclusionProvider } from "./lightOcclusion.js";
import { DEFAULT_STYLE } from "./style.js";
import { SpriteFlag, TileId } from "./ids.js";
import { GroundArt, groundHash, groundLayers, GroundLayerKind, microBiomeDecalKey, type GroundLayer } from "./groundArt.js";
import { STATE_ANIMS, type AtlasSource } from "./assets/atlasManager.js";
import { applySkyEvents, computeDayLighting, dimForWeather, undergroundInto } from "./timeOfDay.js";
import { precipDrops, visibilityFromWeather, canvasFogDensityParams, canvasFogOuterAlpha, fogLightingLevel, weatherTargetsAt, sleetBlendLevels, type WeatherLevels } from "./weather.js";
import { WIND_SEASON_NAMES, createScreenWind, defaultSwayForKey, projectWindToScreen, seasonWindProfile, windGustFactor } from "./wind.js";
import { SEASON_GROUND, SeasonArt, seasonGroundRgb, seasonSpritePixels, seasonVisual, SUMMER_VISUAL, type SeasonVisual } from "./season.js";
import { readDayFraction, readDayNumber, readWeather, readWind } from "./env.js";
import { VfxLayer } from "./vfx.js";
import { WeatherFx } from "./weatherFx.js";
import { snowAccOverlayKey, snowDepthBucket, tileSnowDepth, updateSnowDepth } from "./snowDepth.js";
import { newStats, type FrameStats } from "./gl/util.js";
import { BED_SORT_EPS, occluderFade, roofClipAt, roofClipLine, type GameplayBindings } from "./sprites.js";
import { clampGlassRectToRoofline } from "./vehicles/seats.js";
import { DeckNeighbors, rotSideMask, deckTopPx, deckClipPolygon, deckSeamPatches, pieceTieBreak, exactTieBreak, pieceOrder, VERTEX_POST_BIAS } from "./building/deckFaces.js";
import { lCornerArmPiece, lCornerArmPivots, PieceCoverIndex, pieceShouldCutaway, pieceHiddenByStory, isEnclosurePieceKey, tileKey, ROT_EXACT_PIVOT, ROT_DECK_LIFT, ROT_VERTEX_POST, ROT_NO_OCCLUDE } from "./building/modular.js";
import { isoZDepthFactor } from "./depth.js";

export type FallbackRendererKind = "webgl2" | "canvas2d" | "debug";
export interface ContextProbe { (kind: "webgl2" | "2d"): unknown }
/** Pick the renderer for a device: WebGL2 (IsoRenderer) -> Canvas2D sprites -> debug dots. Probes a FRESH canvas so a
 *  lost/blocked context on #game cannot poison the probe. */
export function chooseRenderer(probe: ContextProbe, opts: { forceDebug?: boolean; forceCanvas?: boolean } = {}): FallbackRendererKind {
  if (opts.forceDebug) return "debug";
  const ok = (k: "webgl2" | "2d"): boolean => { try { return !!probe(k); } catch { return false; } };
  if (!opts.forceCanvas && ok("webgl2")) return "webgl2";
  if (ok("2d")) return "canvas2d";
  return "debug";
}

/** Flat ground fill per world tile id (world DEFAULT_BANDS: 1 water, 2 sand, 3 grass, 4 forest, 5 rock; 0 = none). The old
 * table was shifted by one, so grass (3) drew brown, forest blue and water green. */
export const TILE_COLORS = ["#1b1f1a", "#2d5d8a", "#c8b47a", "#4f8a43", "#3f7a3a", "#6b6b6b", "#e8eef0", "#35552c", "#4f93bf", "#5e4a33"]; // [8] ADR-181 shallow water (lighter than deep [1]); ADR-246: [6] snow / [7] forest were swapped, [9] mud

/** ADR-414: cliff-face base colours (tilemap.ts SIDE: the mesh cliff colour per material). */
/** ADR-583: cliff-face colours — mirrors tilemap.ts SIDE exactly (dirt faces brown, every other
 *  tile's face matches its own tile deepened; before ADR-583 Dirt/Stone/Snow/Forest/Mud fell
 *  back to magenta here). */
export const C2D_SIDE: Record<number, [number, number, number]> = {
  [TileId.Grass]: [112, 84, 56], [TileId.Sand]: [168, 140, 92], [TileId.Water]: [38, 92, 140],
  [TileId.ShallowWater]: [38, 92, 140], [TileId.Dirt]: [128, 92, 58], [TileId.Stone]: [150, 144, 140],
  [TileId.Snow]: [205, 219, 233], [TileId.Forest]: [74, 110, 52], [TileId.Mud]: [110, 84, 56],
};

/** ADR-145: snap a sprite origin to a whole device pixel (x*s + o integer) so nearest-neighbour pixel art keeps even texel widths. */
export function snapPx(v: number, s: number, o: number): number { return s >= 1 ? (Math.round(v * s + o) - o) / s : v; }

/**
 * Character all-zoom sampling (Canvas2D): a paper doll magnified on screen (device px per 1x texel > 1) asks for the
 * @2x page; the draw is nearest-sampled unless the chosen source is minified (source texels denser than device px),
 * in which case high-quality smoothing downsamples cleanly. `pageScale` is the page actually drawn (2 or 1).
 */
export function dollSampling(devicePxPerTexel: number, pageScale: number): { want2x: boolean; smooth: boolean } {
  return { want2x: devicePxPerTexel > 1.001, smooth: devicePxPerTexel / pageScale < 0.999 };
}
/** ADR-522: clip-rect half-width (pivot-relative px) for the rider window band: far wider than any doll, so the
 *  band clips rows only (beltline..roof); the glass sheen is as wide as the rider, so the vehicle body outside the
 *  rider stays untouched. */
export const RIDER_WINDOW_HALF_W = 512;
/** ADR-522: glass over a rider seen through a window (Canvas2D fill styles; WebGL2 uses the same tint in sprites.ts). */
export const RIDER_GLASS_TINT = "rgba(176, 206, 232, 0.12)";
export const RIDER_GLASS_SHEEN = "rgba(255, 255, 255, 0.10)";
/**
 * ADR-522: a rider window band (VehicleView RiderPlacement.clip, 1x px above the seat pivot) as a pivot-relative
 * clip rect at drawn scale `k` (y = the roof underside, h = the visible rows), or undefined when there is no band:
 * no clip = draw whole, and a clip whose top is at/below its bottom = no window (hidden behind the body).
 */
export function riderWindowBand(clip: { bottom: number; top: number } | undefined, k: number): { y: number; h: number } | undefined {
  if (!clip || clip.top <= clip.bottom) return undefined;
  return { y: -clip.top * k, h: (clip.top - clip.bottom) * k };
}
/**
 * ADR-522: glass tint + a diagonal sheen stripe over a rider clipped to its window band, inside the
 * pivot-translated, band-clipped context. `halfW` is the rider's half-width in drawn px (the tint covers the rider,
 * not the whole window). The band clip contains the stripe, so it never spills onto the roof or door.
 */
export function drawRiderGlass(g: CanvasRenderingContext2D, band: { y: number; h: number }, halfW: number): void {
  g.fillStyle = RIDER_GLASS_TINT; g.fillRect(-halfW, band.y, halfW * 2, band.h);
  const slant = band.h * 0.35, w = Math.max(8, band.h * 0.22), x0 = -halfW * 0.3;
  g.fillStyle = RIDER_GLASS_SHEEN;
  g.beginPath(); g.moveTo(x0, band.y); g.lineTo(x0 + slant, band.y + band.h); g.lineTo(x0 + slant + w, band.y + band.h); g.lineTo(x0 + w, band.y); g.closePath(); g.fill();
}

/**
 * ADR-525 (c): glass tint + a diagonal sheen stripe over a whole vehicle window, in iso-px (the renderer's loop-level
 * coordinate space: pivot screen position + window interval, band rows). Unlike drawRiderGlass (the rider-width
 * fallback for seats with no window outline), the tint spans the window's own outline and the stripe is anchored to
 * the window (30% across it), so it reads as light on the glass instead of following the rider.
 */
export function drawWindowGlass(g: CanvasRenderingContext2D, r: { x0: number; y0: number; x1: number; y1: number }): void {
  const w = r.x1 - r.x0, h = r.y1 - r.y0; if (w <= 0 || h <= 0) return;
  g.fillStyle = RIDER_GLASS_TINT; g.fillRect(r.x0, r.y0, w, h);
  const slant = h * 0.35, sw = Math.max(8, h * 0.22), x0 = r.x0 + w * 0.3;
  g.fillStyle = RIDER_GLASS_SHEEN;
  g.beginPath(); g.moveTo(x0, r.y0); g.lineTo(x0 + slant, r.y1); g.lineTo(x0 + slant + sw, r.y1); g.lineTo(x0 + sw, r.y0); g.closePath(); g.fill();
}

/** ADR-182: water colour from deep (#3484bc) toward shallow (#4f93bf) by shore tint 0..1. */
/** ADR-184: deep blue -> shore turquoise (same endpoints as the WebGL2 mesh). */
export const C2D_DEEP = [0x18, 0x46, 0x90] as const, C2D_SHALLOW = [0x41, 0xb5, 0xcc] as const; // #41b5cc: matches the shallow shore overlays (50a10091)
export function waterRgb(k: number): [number, number, number] { const m = (j: 0 | 1 | 2): number => Math.round(C2D_DEEP[j] + (C2D_SHALLOW[j] - C2D_DEEP[j]) * k); return [m(0), m(1), m(2)]; }
/** ADR-253: true when a sprite has art per facing (building rows or a multi-direction / pre-rotated anim); otherwise the
 *  odd view quarters mirror it (the WebGL path: AtlasManager.isDirectional). */
export function spriteIsDirectional(reg: AssetRegistry, sid: number): boolean {
  let s; try { s = reg.sprite(sid); } catch { return false; } if (s.building) return true;
  for (const a of s.animList) if (a && (a.directions > 1 || (a.rotations?.length ?? 0) > 1)) return true; return false;
}
/** ADR-405: cap on decoded atlas/mask images held by Canvas2DRenderer (was unbounded: every atlas ever touched
 *  stayed decoded for the session). 256 covers the resident set (~237 atlas pages on a console-tier boot) with
 *  headroom; streamed one-off pages (ride/crouch doll pages, vehicle previews) evict LRU and reload from the
 *  cached PNG on next use, the same tradeoff as the WebGL2 cold-page eviction. */
export const CANVAS2D_IMAGES_MAX = 256;

/**
 * ADR-760: draw a ground frame warped onto a sloped tile's tilted top. The diamond's corners
 * (T/R/B/L, frame-local around the anchor) drop by `drops` px; the quad warp is the standard
 * two-affine-triangle split (T,R,B) + (T,B,L), each clipped to its dest triangle. Bake-time
 * only (gtBlock), so the per-frame cost is zero — the console path's slopes finally tilt like
 * the mesh instead of reading as flat diamonds.
 */
function drawWarpedFrame(g: CanvasRenderingContext2D, img: CanvasImageSource, f: { x: number; y: number; w: number; h: number; anchorX: number; anchorY: number }, dx: number, dy: number, drops: [number, number, number, number]): void {
  const src: [number, number][] = [[f.x + f.anchorX, f.y + f.anchorY - 16], [f.x + f.anchorX + 32, f.y + f.anchorY], [f.x + f.anchorX, f.y + f.anchorY + 16], [f.x + f.anchorX - 32, f.y + f.anchorY]];
  const dst: [number, number][] = [[dx, dy - 16 + drops[0]!], [dx + 32, dy + drops[1]!], [dx, dy + 16 + drops[2]!], [dx - 32, dy + drops[3]!]];
  for (const tri of [[0, 1, 2], [0, 2, 3]] as const) {
    const s0 = src[tri[0]]!, s1 = src[tri[1]]!, s2 = src[tri[2]]!, d0 = dst[tri[0]]!, d1 = dst[tri[1]]!, d2 = dst[tri[2]]!;
    const denom = (s1[0] - s0[0]) * (s2[1] - s0[1]) - (s2[0] - s0[0]) * (s1[1] - s0[1]); if (!denom) continue;
    const a11 = ((d1[0] - d0[0]) * (s2[1] - s0[1]) - (d2[0] - d0[0]) * (s1[1] - s0[1])) / denom;
    const a12 = ((d2[0] - d0[0]) * (s1[0] - s0[0]) - (d1[0] - d0[0]) * (s2[0] - s0[0])) / denom;
    const a21 = ((d1[1] - d0[1]) * (s2[1] - s0[1]) - (d2[1] - d0[1]) * (s1[1] - s0[1])) / denom;
    const a22 = ((d2[1] - d0[1]) * (s1[0] - s0[0]) - (d1[1] - d0[1]) * (s2[0] - s0[0])) / denom;
    const e = d0[0] - a11 * s0[0] - a12 * s0[1], fo = d0[1] - a21 * s0[0] - a22 * s0[1];
    g.save(); g.beginPath(); g.moveTo(d0[0], d0[1]); g.lineTo(d1[0], d1[1]); g.lineTo(d2[0], d2[1]); g.closePath(); g.clip();
    g.setTransform(a11, a21, a12, a22, e, fo);
    g.drawImage(img, 0, 0);
    g.restore();
  }
}

export class Canvas2DRenderer {
  /** ADR-263 (Task 36): 0..1 underground darkness around the camera focus. */
  underground = 0;
  /** ADR-867 W6: the local player's air temperature (deg C), written by the client each frame —
   *  precipitation type follows it (see weatherTargetsAt). Undefined = the kind's own precip.
   *  The fallback has no smoothing state, so the swap lands at once here (it cross-fades on
   *  WebGL2 / WebGPU through WeatherState); cloud shadows do not exist on this path at all —
   *  there is no composite pass — so ADR-867's cloud cover changes nothing here. */
  precipTempC: number | undefined = undefined;
  readonly kind = "canvas2d" as const;
  readonly ctx: CanvasRenderingContext2D;
  readonly camera = new IsoCamera({ ...DEFAULT_ISO });
  /** ADR-253: the camera's projection (carries the view quarter). */ get iso() { return this.camera.iso; }
  /** ADR-253: current 90-degree view quarter 0..3. */ get viewRotation(): number { return this.camera.view; }
  /** ADR-253: rotate the view (instant 90-degree snap), keeping `pivot` (e.g. the player) at the same screen spot. */
  setViewRotation(q: number, pivot?: { x: number; y: number; z?: number }): void { this.camera.setView(q, pivot); }
  readonly capabilities = { renderer: "Canvas2D (no WebGL2)", vendor: "", mobile: false, lowEnd: true, basicAdapter: false, console: false, safe: true, flags: ["lowend"] as string[], fallbacks: ["Canvas2D sprite renderer (WebGL2 unavailable)"], problems: [] as string[], textureBudgetMB: 0 };
  /** ADR-628: weather defaults ON now that the fallback draws real precipitation (drawPrecip);
   *  previews opt out explicitly. fog stays a separate (unused-here) toggle for parity with IsoRenderer. */
  readonly settings = { lights: true, shadows: true, weather: true, fog: false };
  stats: FrameStats = newStats();
  tilemap: TileMap | undefined;
  private tintCache = new WeakMap<Chunk, { stamp: string; t: Float32Array }>(); private waterCanvas: HTMLCanvasElement | undefined;
  bindings: GameplayBindings = {};
  readonly vram = undefined;
  readonly gl = undefined;
  private registry: AssetRegistry | undefined;
  private sources = new Map<string, AtlasSource>();
  private images = new Map<string, HTMLImageElement | ImageBitmap | null>();
  private focus = -1; private w = 0; private h = 0;
  private readonly lightmap = new Canvas2DLightmap();
  /** ADR-650: occlusion provider (client-supplied); null = every light renders as before. */
  occlusion: LightOcclusionProvider | null = null;
  private occCache: LightVisibilityCache | null = null;
  /** ADR-214: renderer-clock rate (hit-stop); the clock accumulates scaled frame time instead of reading wall time. */
  timeScale = 1; private clock = 0; private clockAt = -1;
  /** Image loader (tests inject one). */
  loadImage: (url: string) => Promise<HTMLImageElement | ImageBitmap> = (url) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(url)); i.src = url; });
  readonly atlas = {
    // ADR-652: the client reads atlas.sources through the IsoRenderer cast (ensureWearShards
    // merges into it), so the stub exposes the live map; setRegistry fills it in place to keep
    // this reference current (the class's only sources assignment lives here).
    sources: this.sources,
    setRegistry: async (r: AssetRegistry, s: Map<string, AtlasSource>): Promise<void> => { this.registry = r; this.sources.clear(); for (const [k, v] of s) this.sources.set(k, v); },
    setPieceVariants: (_p: unknown): void => {}, setHands: (_a: string, _h: unknown): void => {},
    // ADR-652: main.ts awaits this after character creation (ADR-553) on every backend. The
    // WebGL manager pages the local body sheets in; Canvas2D holds no pooled body pages — its
    // atlas images load on first use — so the call is a no-op here. It must EXIST: when it was
    // missing, the await threw, the start flow's catch swallowed it, and entry stalled forever
    // on the "Preparing your character…" screen (the Xbox report, 2026-12-04).
    setLocalBodyType: async (_bodyType: unknown): Promise<void> => {},
  };

  constructor(readonly canvas: HTMLCanvasElement, ctx?: CanvasRenderingContext2D | null) {
    const c = ctx ?? canvas.getContext("2d", { alpha: false }); if (!c) throw new Error("Canvas2D unavailable");
    this.ctx = c;
  }
  bindGameplay(b: GameplayBindings): void { this.bindings = { ...this.bindings, ...b }; } // merge, like IsoRenderer (ADR-711: the client rebinds single bindings, e.g. appearance after wear shards load)
  /** ADR-256: grazed grass lookup (world tile coords) + revision so gt blocks rebuild. */
  setGrazed(at: ((tx: number, ty: number) => boolean) | undefined, rev = 0): void { this.grazedAt = at; this.grazedRev = rev | 0; this.grazedTiles = undefined; }
  setMicroBiomeAt(at: ((tx: number, ty: number) => MicroBiomeSample | null) | undefined): void { this.microBiomeAt = at; this.gBlocks.clear(); }
  /** ADR-505: grazed tiles with per-chunk revisions — a graze re-bakes only the gt blocks over that chunk. */
  setGrazedTiles(g: GrazedTiles): void { this.grazedAt = g.at; this.grazedRev = 0; this.grazedTiles = g; }
  private syncGrazedBinding(world: World): void {
    const def = this.bindings.grazedTile; if (!def || !world.isRegistered(def)) return;
    const gt = this.grazedBind; gt.begin(); for (const e of world.query([def])) { const g = world.get(e, def)!; gt.add(g.tx, g.ty); }
    if (gt.commit()) this.setGrazedTiles(gt);
  }
  private grazedBind = new GrazedTiles();
  setFocusEntity(e: number): void { this.focus = e; }
  /** ADR-417: indoor cutaway state (parity with IsoRenderer.indoor / SpriteBatch.cutawayActive): the last frame had a roof/upper-floor cutaway around the focus entity. */
  cutawayActive = false;
  /** ADR-417: the focus entity is indoors (a roof/upper-floor cutaway is active around it) — the same signal the indoor zoom reads on WebGL2. */
  get indoor(): boolean { return this.cutawayActive; }
  /** ADR-417: gridless piece cover (last frame / being gathered this frame), the same PieceCoverIndex SpriteBatch.prepare uses when the client has no BuildingGrid. */
  private cover = new PieceCoverIndex(); private coverNext = new PieceCoverIndex();
  /** ADR-417: cutaway region around the focus from last frame's cover (null = outdoors / no focus), the player level it was computed for, the focus front edge (viewRect sum) pieces compare against, and the focus's continuous view position + z for the in-front test. */
  private cut: Set<number> | null = null; private cutPlayerLevel = 0; private cutFocusFront = 0; private cutFu = 0; private cutFv = 0; private cutFz = 0;
  /** ADR-417: cache key of the cut above (focus tile/level + view quarter + cover fingerprint/size). */
  private cutKey = "";
  /** ADR-417: smoothed occlusion amount per entity index (WebGL occT), and the clock of the last occlusion step. */
  private occT = new Map<number, number>(); private occLast = -1;
  /** ADR-417: focus occlusion context of this frame (screen rect + continuous focus depth key + fade dt), or null when occlusion is off / no focus. Recomputed at most once per clock value so render() and gatherPieces() share one step. */
  private occCtx: { fl: number; fr: number; ft: number; fb: number; fk: number; dt: number } | null = null; private occCtxTime = -1;

  /** ADR-417: terrain height under a world tile (tileHeight in tilemap.ts, inlined so this file stays GL-free): 0 when the tilemap / chunk / tile is missing. */
  private groundZAt(x: number, y: number): number {
    const tm = this.tilemap; if (!tm) return 0;
    const ch = tm.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)); if (!ch) return 0;
    const li = (((y % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((x % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE);
    const id = ch.tiles[li]!; if (!id) return 0;
    return renderTileHeight(id, ch.height[li]!);
  }
  /** ADR-417: footprintHits (sprites.ts, same -1/+1 margin the WebGL piece path uses): any tile of the piece's footprint (plus a 1-tile ring) lies in the cutaway region. */
  private footprintHits(region: Set<number>, ax: number, ay: number, fw: number, fh: number): boolean {
    for (let y = ay - 1; y <= ay + fh; y++) for (let x = ax - 1; x <= ax + fw; x++) if (region.has(tileKey(x, y))) return true;
    return false;
  }
  /**
   * ADR-417: cutaway region around the focus entity (local player) from LAST frame's piece cover — the gridless path
   * SpriteBatch.prepare uses when the client has no BuildingGrid (the client never calls setBuildingGrid, so the grid
   * path never runs). Cached on the focus tile/level + view quarter + cover fingerprint, like ADR-381: a second call
   * in the same frame (render + gatherPieces) is a cache hit, and the region is recomputed only when its inputs move.
   * One frame of lag, as on WebGL2: the cover is filled by gatherPieces and swapped in at its end. The focus position
   * is the current Transform (not interpolated: the region is tile-granular, and gatherPieces has no alpha).
   */
  private updateCutaway(world: World): void {
    const q = (this.camera.iso.view ?? 0) & 3;
    let fx = 0, fy = 0, fz = 0, hasFocus = false;
    if (this.focus >= 0 && world.isAlive(this.focus) && world.isRegistered(Transform)) {
      const t = world.get(this.focus, Transform);
      if (t) { fx = t.x; fy = t.y; fz = t.z; hasFocus = true; }
    }
    const ctx = hasFocus ? Math.floor(fx) : 0, cty = hasFocus ? Math.floor(fy) : 0;
    const level = hasFocus ? terrainZToFloor(fz, Math.max(0, this.groundZAt(ctx, cty))) : 0;
    const key = `${ctx},${cty},${level},${q},${this.cover.fingerprint},${this.cover.size}`;
    if (key === this.cutKey) return;
    this.cutKey = key;
    this.cut = hasFocus ? this.cover.region(ctx, cty, level) : null;
    this.cutPlayerLevel = level;
    const fv = hasFocus && q ? toView(fx, fy, q) : null;
    this.cutFu = fv ? fv.u : fx; this.cutFv = fv ? fv.v : fy; this.cutFz = fz;
    this.cutFocusFront = hasFocus ? (() => { const pr = viewRect(ctx, cty, 1, 1, q); return pr.x + pr.y + pr.w + pr.h; })() : 0;
    this.cutawayActive = !!this.cut;
  }
  /**
   * ADR-417: focus occlusion context for this frame (WebGL sprites.ts prepare): the focus screen rect (from its idle
   * frame, 32x56 fallback when unresolvable), the continuous focus depth key (view x + y + z * zFactor), and the fade
   * dt for the smoothed occlusion step. Recomputed at most once per clock value.
   */
  private occContext(world: World, reg: AssetRegistry | undefined, time: number): { fl: number; fr: number; ft: number; fb: number; fk: number; dt: number } | null {
    if (time === this.occCtxTime) return this.occCtx;
    this.occCtxTime = time;
    const dt = this.occLast < 0 ? 1 : Math.min(0.25, Math.max(0, time - this.occLast)); this.occLast = time;
    this.occCtx = null;
    const occ = DEFAULT_STYLE.occlusion;
    if (!occ.enabled || this.focus < 0 || !world.isAlive(this.focus) || !reg || !world.isRegistered(Transform) || !world.isRegistered(Sprite)) return null;
    const t = world.get(this.focus, Transform)!; const sp = world.get(this.focus, Sprite)!;
    const iso = this.camera.iso; const q = (iso.view ?? 0) & 3;
    const p = worldToScreen(t.x, t.y, t.z, iso);
    let w = 32, h = 56, ax = 16, ay = 56;
    try { const f = reg.dirFrame(sp.spriteId, "idle", t.facing + q * (Math.PI / 2), 0); const sc = sp.scale || 1; w = f.w * sc; h = f.h * sc; ax = f.anchorX * sc; ay = f.anchorY * sc; } catch { /* fallback rect, as WebGL */ }
    this.occCtx = { fl: p.sx - ax + w * 0.2, fr: p.sx - ax + w * 0.8, ft: p.sy - ay + h * 0.1, fb: p.sy - ay + h * 0.95, fk: this.cutFu + this.cutFv + this.cutFz * isoZDepthFactor(iso), dt };
    return this.occCtx;
  }
  /**
   * ADR-417: smoothed occlusion alpha for one entity this frame (WebGL sprites.ts occlusion math, Task 21): an
   * explicit Occluder fades toward its own `fade`, a tall static prop toward the style alpha; characters / animated
   * actors never auto-occlude and reset the reused entity-index slot. `rect` is the drawn frame's screen rect
   * ([l, r, t, b]); `inFront` is the caller's depth comparison against the focus key (WebGL: key > fk + 0.05).
   * Returns 1 when nothing occludes. Dither mode falls back to the same fade (Canvas2D has no dither pattern; the
   * player stays visible either way).
   */
  private occAlpha(world: World, e: Entity, occ: { fl: number; fr: number; ft: number; fb: number; fk: number; dt: number } | null, inFront: boolean, rect: [number, number, number, number] | null, hgt: number, flags: number, isActor: boolean, targetAlpha?: number): number {
    if (!occ || e === this.focus) return 1;
    const idx = entityIndex(e);
    const oc = world.isRegistered(Occluder) ? world.store(Occluder) : null;
    const os = oc ? oc.slot(idx) : -1;
    if (isActor && os < 0) { this.occT.delete(idx); return 1; }
    if (!rect) return 1;
    const occSt = DEFAULT_STYLE.occlusion;
    const canOcclude = os >= 0 || (hgt >= occSt.minHeightPx && !isActor && !(flags & SpriteFlag.Footprint));
    const hit = canOcclude && inFront && rect[1] > occ.fl && rect[0] < occ.fr && rect[3] > occ.ft && rect[2] < occ.fb;
    const prev = this.occT.get(idx) ?? 0;
    const step = Math.min(1, occ.dt * occSt.fadeSpeed);
    const v = prev + ((hit ? 1 : 0) - prev) * step;
    const occT = v < 0.004 ? 0 : v;
    if (occT === 0) this.occT.delete(idx); else this.occT.set(idx, occT);
    if (occT <= 0) return 1;
    return occluderFade(os >= 0 ? oc!.data.fade[os]! : (targetAlpha ?? occSt.alpha), occT);
  }
  private fullRes = false;
  /** Full preset: do not cap the backbuffer at 1.5x DPR (see resize). Any other preset restores the 1.5x cap. */
  setQualityPreset(p: unknown): void { this.fullRes = p === "full"; }
  async loadLook(_url: string): Promise<{ warnings: string[]; loaded: string[] }> { return { warnings: [], loaded: [] }; }
  resize(cssW: number, cssH: number, dpr: number): void {
    if (!(cssW > 0) || !(cssH > 0)) return;
    const d = this.fullRes ? dpr : Math.min(dpr, 1.5); this.w = Math.round(cssW * d); this.h = Math.round(cssH * d);
    this.canvas.width = this.w; this.canvas.height = this.h; this.camera.setViewport(this.w, this.h, d);
  }
  diagReport(): string { return `renderer: Canvas2D sprites (WebGL2 unavailable); indoor ${this.cutawayActive}; images ${[...this.images.values()].filter(Boolean).length}/${this.images.size}; draws ${this.stats.drawCalls}`; }
  dispose(): void {}

  /** ADR-405: store a loaded image (LRU: refresh recency, then evict the oldest LOADED images past the cap;
   *  in-flight null placeholders never count toward the cap and are never evicted — their load re-sets the
   *  entry on completion. `imagesLoaded` tracks the loaded count so a hit never scans the map. */
  private imagesLoaded = 0;
  private putImage(key: string, img: HTMLImageElement | ImageBitmap): void {
    const prev = this.images.get(key);
    this.images.delete(key); this.images.set(key, img);
    if (!prev) this.imagesLoaded++;
    while (this.imagesLoaded > CANVAS2D_IMAGES_MAX) {
      let victim: string | undefined;
      for (const [k, v] of this.images) if (v && k !== key) { victim = k; break; }
      if (victim === undefined) break;
      this.images.delete(victim); this.imagesLoaded--;
    }
  }

  /** Atlas image for an atlas key (PNG at scale 1), loaded on first use; null while loading / failed. */
  /** ADR-401: the sprite's atlas image is loaded (starts the load when not). */
  private spriteImageReady(reg: AssetRegistry, vis: number): boolean { let a; try { a = reg.sprite(vis).atlas; } catch { return false; } return this.image(a.key) !== null; }
  image(atlasKey: string): HTMLImageElement | ImageBitmap | null {
    const hit = this.images.get(atlasKey);
    if (hit !== undefined) { if (hit) this.putImage(atlasKey, hit); return hit; }
    this.images.set(atlasKey, null);
    const src = this.sources.get(atlasKey); if (src) this.loadImage(src.url).then((i) => this.putImage(atlasKey, i), (e: unknown) => reportRenderError(`canvas2d atlas load ${src.url}`, e));
    return null;
  }

  /** Image by URL (tint masks), loaded on first use; null while loading / failed. */
  private urlImage(url: string): HTMLImageElement | ImageBitmap | null {
    const k = `url:${url}`; const hit = this.images.get(k);
    if (hit !== undefined) { if (hit) this.putImage(k, hit); return hit; }
    this.images.set(k, null); this.loadImage(url).then((i) => this.putImage(k, i), (e: unknown) => reportRenderError(`canvas2d image load ${url}`, e)); return null;
  }
  private tinted = new Map<string, CanvasImageSource>();
  private tintedPieces = new Map<string, HTMLCanvasElement>();
  /** ADR-230: a build-piece frame tinted through its atlas tintmask (cached per frame rect + tint pair); null = draw untinted (no mask / no DOM / mask loading). */
  private tintedPiece(img: CanvasImageSource, f: { atlas: { key: string }; x: number; y: number; w: number; h: number }, primary: number, secondary: number, paint?: { neutral: number; strength: number }): HTMLCanvasElement | null {
    if (typeof document === "undefined") return null;
    const key = `${f.atlas.key}|${f.x},${f.y},${f.w},${f.h}|${primary}|${secondary}${paint ? `|p${paint.neutral},${paint.strength}` : ""}`; const c0 = this.tintedPieces.get(key); if (c0) return c0;
    const m = this.sources.get(f.atlas.key)?.masks?.tintmask; const url = Array.isArray(m) ? m[0] : m; if (!url) return null;
    const mi = this.urlImage(url); if (!mi) return null;
    const c = document.createElement("canvas"); c.width = f.w; c.height = f.h; const g = c.getContext("2d", { willReadFrequently: true }); if (!g) return null;
    g.drawImage(img, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
    try { const d = g.getImageData(0, 0, f.w, f.h); const mc = document.createElement("canvas"); mc.width = f.w; mc.height = f.h; const mg = mc.getContext("2d", { willReadFrequently: true })!;
      mg.drawImage(mi, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h); const md = mg.getImageData(0, 0, f.w, f.h).data;
      if (paint) tintPaintPixels(d.data, md, primary, paint.neutral, paint.strength); else tintPiecePixels(d.data, md, primary, secondary); g.putImageData(d, 0, 0); } catch { return null; }
    if (this.tintedPieces.size > 512) this.tintedPieces.clear(); this.tintedPieces.set(key, c); return c;
  }
  /** A paper-doll layer's frame, tinted through its tintmask (cached); the raw sheet when untinted or no DOM canvas. */
  /** ADR-244: a paper doll picks its anim from the body layer it actually draws (v2 twin via mapLayers, e.g. sleep_lie), not the entity's v1 sprite. */
  private dollBodySprite(world: World, e: Entity, spriteId: number): number {
    const apB = this.bindings.appearance; if (!apB?.mapLayers || !world.has(e, apB.def)) return spriteId;
    const look = getAppearance(world, e); if (!look) return spriteId;
    try { const ls = apB.mapLayers(e, apB.resolve(look as never, 0, {}) as readonly { sprite: number; slot: string }[]); return ls.find((l) => l.slot === "body")?.sprite ?? spriteId; } catch { return spriteId; }
  }
  /** @2x page URL of a character atlas, when the source kept one. */
  private twoXUrl(atlasKey: string): string | undefined { return this.sources.get(atlasKey)?.pages?.find((q) => q.scale === 2)?.url; }
  /**
   * Paper-doll layer image. `want2x`: the doll is magnified on screen, so draw the @2x page (frame rects are 1x px,
   * so the caller multiplies the source rect by the returned `ps`). Falls back to 1x while the @2x page loads.
   */
  private layerImage(p: PreviewLayer2D, want2x = false): { img: CanvasImageSource; x: number; y: number; ps: number } | null {
    const r = p.ref, l = p.layer;
    let ps = 1; let img: CanvasImageSource | null = null;
    const u2 = want2x ? this.twoXUrl(r.atlas.key) : undefined;
    if (u2) { const im2 = this.urlImage(u2); if (im2) { img = im2; ps = 2; } }
    if (!img) img = this.image(r.atlas.key);
    if (!img) return null;
    if ((l.tintR === undefined && l.tintG === undefined) || typeof document === "undefined") return { img, x: r.x * ps, y: r.y * ps, ps };
    const key = `${r.atlas.key}|${ps}|${r.x},${r.y},${r.w},${r.h}|${l.tintR}|${l.tintG}|${l.tintMode}|${l.tintStrength}`; const c0 = this.tinted.get(key); if (c0) return { img: c0, x: 0, y: 0, ps };
    const mi = p.maskUrl ? this.urlImage(p.maskUrl) : null; if (p.maskUrl && !mi) return { img, x: r.x * ps, y: r.y * ps, ps };
    const W = r.w * ps, H = r.h * ps;
    const c = document.createElement("canvas"); c.width = W; c.height = H; const g = c.getContext("2d", { willReadFrequently: true }); if (!g) return { img, x: r.x * ps, y: r.y * ps, ps };
    g.imageSmoothingEnabled = false;
    g.drawImage(img, r.x * ps, r.y * ps, W, H, 0, 0, W, H);
    try { const d = g.getImageData(0, 0, W, H); let mask: Uint8ClampedArray | undefined;
      if (mi) { const mc = document.createElement("canvas"); mc.width = W; mc.height = H; const mg = mc.getContext("2d", { willReadFrequently: true })!; mg.imageSmoothingEnabled = false; mg.drawImage(mi, r.x, r.y, r.w, r.h, 0, 0, W, H); mask = mg.getImageData(0, 0, W, H).data; }
      tintPixels(d.data, mask, l); g.putImageData(d, 0, 0); } catch { /* tainted: untinted */ }
    if (this.tinted.size > 512) this.tinted.clear(); this.tinted.set(key, c); return { img: c, x: 0, y: 0, ps };
  }

  /** ADR-184: cached per-chunk shore tints (re-derived when this chunk or a neighbour changes). */
  private chunkTint(tm: TileMap, ch: Chunk): Float32Array {
    let st = ""; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const n = tm.getChunk(ch.cx + dx, ch.cy + dy); st += n ? n.version + "," : "x,"; }
    const hit = this.tintCache.get(ch); if (hit && hit.stamp === st) return hit.t;
    const t = new Float32Array(CHUNK_SIZE * CHUNK_SIZE); const at = (a: number, b: number): number => tm.getTile(a, b);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) t[ly * CHUNK_SIZE + lx] = waterShoreTint(at, ch.cx * CHUNK_SIZE + lx, ch.cy * CHUNK_SIZE + ly);
    this.tintCache.set(ch, { stamp: st, t }); return t;
  }
  /**
   * ADR-184: water as one image, 1 px per tile (land = full shore tint so the blend under sand is turquoise), drawn
   * through the iso affine with bilinear smoothing: a continuous shore->deep gradient instead of one fill per tile.
   */
  private drawWater(tm: TileMap, x0: number, y0: number, n: number): void {
    if (typeof document === "undefined") return;
    const cv = (this.waterCanvas ??= document.createElement("canvas")); if (cv.width !== n || cv.height !== n) { cv.width = n; cv.height = n; }
    const wg = cv.getContext("2d"); if (!wg) return; const img = wg.createImageData(n, n); const d = img.data; let any = false; const ice = this.sv.ice;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = x0 + i, y = y0 + j; const ch = tm.getChunk(Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)); if (!ch) continue;
      const li = (((y % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE) * CHUNK_SIZE + (((x % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE); const id = ch.tiles[li]!;
      const k = isWaterId(id) ? (any = true, this.chunkTint(tm, ch)[li]!) : 1; const c = waterRgb(k); const o = (j * n + i) * 4;
      if (ice > 0) { // ADR-239 winter ice: shallow water freezes first, a few darker cracks
        const crack = ((x * 2654435761) ^ (y * 40503)) % 7 === 0 ? 0.82 : 1; const a = Math.min(1, ice * (0.75 + 0.25 * k)); const ic = [196 * crack, 220 * crack, 232 * crack];
        d[o] = c[0] + (ic[0]! - c[0]) * a; d[o + 1] = c[1] + (ic[1]! - c[1]) * a; d[o + 2] = c[2] + (ic[2]! - c[2]) * a;
      } else { d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; }
      d[o + 3] = 255;
    }
    if (!any) return; wg.putImageData(img, 0, 0);
    const g = this.ctx; const iso = this.camera.iso; const o = worldToScreen(x0 - 0.5, y0 - 0.5, 0, iso); // affine: rotates with the view
    const a = worldToScreen(x0 + 0.5, y0 - 0.5, 0, iso), b = worldToScreen(x0 - 0.5, y0 + 0.5, 0, iso);
    g.save(); g.transform(a.sx - o.sx, a.sy - o.sy, b.sx - o.sx, b.sy - o.sy, o.sx, o.sy); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
    g.drawImage(cv, 0, 0); g.restore();
  }

  /** ADR-389: draw Art's waterfall frames when resident. Pools (then lips) paint over the dest/source
   *  water already drawn; sheets come last so the curtain sits in front and stacks with the pool foam. */
  private drawWaterfallArt(tm: TileMap, x0: number, y0: number, n: number, time: number): void {
    const reg = this.registry; if (!reg) return;
    if (this.waterfallArtOn === undefined) this.waterfallArtOn = allWaterfallArtKeys().some((k) => reg.ids.sprites.tryId(k) !== undefined);
    if (!this.waterfallArtOn) return;
    const has = (k: string): boolean => reg.ids.sprites.tryId(k) !== undefined;
    const g = this.ctx, iso = this.camera.iso, q = (iso.view ?? 0) & 3;
    const insts: ReturnType<typeof planWaterfallArt> = [];
    const drain = this.drainArtOn(has);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (const w of planWaterfallArt(tm, x0 + i, y0 + j, has, q)) {
      if (drain && this.drainTallFace(tm, x0 + i, y0 + j, w.dir)) continue; // ADR-744: gt_drain_fall_* draws >= 3-level faces
      insts.push(w);
    }
    insts.sort((a, b) => (a.role === "pool" ? 0 : a.role === "lip" ? 1 : 2) - (b.role === "pool" ? 0 : b.role === "lip" ? 1 : 2));
    for (const inst of insts) {
      const id = reg.ids.sprites.tryId(inst.key); if (id === undefined) continue;
      let f; try { f = reg.dirFrame(id, WATERFALL_ANIM, 0, time); } catch { continue; }
      const img = this.image(f.atlas.key); if (!img) continue;
      const p = worldToScreen(inst.x + 0.5, inst.y + 0.5, inst.z, iso);
      g.save(); g.translate(p.sx, p.sy); if (inst.flipX) g.scale(-1, 1);
      g.drawImage(img, f.x, f.y, f.w, f.h, -f.anchorX, -f.anchorY, f.w, f.h); g.restore();
    }
  }

  /** ADR-744: drainage art on Canvas2D (Xbox): falls (static faces), lips, fall bases, mist, mouths, outlets and seams as
   *  plain sprites after the waterfall art. Flow surfaces, shore pieces and wet banks are WebGL2 / WebGPU only (they
   *  need the shader scroll and would add hundreds of drawImage calls per frame on the console browser). */
  private drawDrainArt(tm: TileMap, x0: number, y0: number, n: number, time: number): void {
    const reg = this.registry; if (!reg) return;
    const has = (k: string): boolean => reg.ids.sprites.tryId(k) !== undefined;
    if (!this.drainArtOn(has)) return;
    const g = this.ctx, iso = this.camera.iso, q = (iso.view ?? 0) & 3;
    // view cell <-> world tile for quarter q (TileTerrain's mapping)
    const wx = (X: number, Y: number): number => (q === 0 ? X : q === 1 ? Y : q === 2 ? -X - 1 : -Y - 1);
    const wy = (X: number, Y: number): number => (q === 0 ? Y : q === 1 ? -X - 1 : q === 2 ? -Y - 1 : X);
    const vx = (tx: number, ty: number): number => (q === 0 ? tx : q === 1 ? -ty - 1 : q === 2 ? -tx - 1 : ty);
    const vy = (tx: number, ty: number): number => (q === 0 ? ty : q === 1 ? tx : q === 2 ? -ty - 1 : -tx - 1);
    const winter = (this.sv.art | 0) === 2; // ADR-745: season index of the gt art (2 = winter)
    const input: DrainArtInput = {
      isWater: (X, Y) => isWaterId(tm.getTile(wx(X, Y), wy(X, Y))),
      level: (X, Y) => tileSurfaceHeight(tm, wx(X, Y), wy(X, Y)),
      flow: (X, Y) => { const f = drainFlowAt(tm, wx(X, Y), wy(X, Y)); if (!f) return undefined; const [a, b] = worldToViewDelta(f.x, f.y, q); return { x: a, y: b, ...(f.flood ? { flood: true as const } : {}) }; },
      frozen: (X, Y) => winter && (this.drainFrozenAt ? this.drainFrozenAt(wx(X, Y), wy(X, Y)) : true),
      has,
    };
    const all: DrainArtInstance[] = []; const one: DrainArtInstance[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const tx = x0 + i, ty = y0 + j; if (!isWaterId(tm.getTile(tx, ty))) continue;
      for (const d of planDrainArt(input, vx(tx, ty), vy(tx, ty), one)) if ((d.mode === DRAIN_DECAL_MODE && d.layer >= 2) || d.mode === DRAIN_VTILE_MODE) all.push(d);
    }
    all.sort((a, b) => a.layer - b.layer);
    for (const d of all) {
      const id = reg.ids.sprites.tryId(d.key); if (id === undefined) continue;
      let f; try { f = reg.dirFrame(id, "idle", 0, time); } catch { continue; }
      const img = this.image(f.atlas.key); if (!img) continue;
      const p = worldToScreen(wx(d.x, d.y) + 0.5, wy(d.x, d.y) + 0.5, d.z, iso);
      g.drawImage(img, f.x, f.y, f.w, f.h, p.sx - f.anchorX, p.sy - f.anchorY, f.w, f.h);
    }
  }
  /** ADR-744: cached drain-art residency (reset with the registry). */
  private drainOn: boolean | undefined;
  private drainArtOn(has: (k: string) => boolean): boolean { return (this.drainOn ??= drainArtResident(has)); }
  private drainTallFace(tm: TileMap, tx: number, ty: number, d: string): boolean {
    const [dx, dy] = d === "px" ? [1, 0] : d === "py" ? [0, 1] : d === "nx" ? [-1, 0] : [0, -1];
    if (!isWaterId(tm.getTile(tx, ty)) || !isWaterId(tm.getTile(tx + dx!, ty + dy!))) return false;
    return tileSurfaceHeight(tm, tx, ty) - tileSurfaceHeight(tm, tx + dx!, ty + dy!) >= 3;
  }
  /** ADR-745: frozen-water test for the drainage art in winter (default: all water). */
  drainFrozenAt: ((tx: number, ty: number) => boolean) | undefined;

  // ---- ADR-246 gt_ ground art: cached B x B tile blocks (all layers baked once per season / chunk edit) ----
  private gArt: GroundArt | null = null; private gArtReg: AssetRegistry | undefined;
  /** ADR-389: cached "any waterfall sprite is in the pack"; undefined = not scanned yet. */
  private waterfallArtOn: boolean | undefined;
  private gBlocks = new Map<string, { cv: HTMLCanvasElement; stamp: string; used: number; topPad: number; datum: number }>(); private gFrame = 0;
  /** false = flat legacy diamonds (tests / diag). */ groundArtEnabled = true;
  /** ADR-256: world-tile grazed lookup; undefined = ungrazed. */ grazedAt: ((tx: number, ty: number) => boolean) | undefined;
  /** ADR-874: world-tile micro-biome lookup. */ microBiomeAt: ((tx: number, ty: number) => MicroBiomeSample | null) | undefined;
  /** ADR-256: bumped when the grazed set changes so gt blocks rebuild. */ grazedRev = 0;
  /** ADR-505: per-chunk grazed revisions folded into each gt block's stamp (undefined = legacy global grazedRev). */ grazedTiles: GrazedTiles | undefined;
  /** gt blocks drawn / built this frame (diag). */ groundStats = { blocks: 0, built: 0, cached: 0 };
  private groundArtOf(reg: AssetRegistry): GroundArt | null {
    if (this.gArtReg !== reg) { this.gArtReg = reg; const g = new GroundArt(reg); this.gArt = g.available ? g : null; this.gBlocks.clear(); this.waterfallArtOn = undefined; this.drainOn = undefined; }
    return this.gArt;
  }
  /** One baked block (null = an art page is still loading or no DOM). Back-to-front so skirts sit under front cells. */
  private gtBlock(tm: TileMap, reg: AssetRegistry, ga: GroundArt, bx: number, by: number, season: number, build: boolean, q = 0): { cv: HTMLCanvasElement; topPad: number; datum: number } | null {
    // ADR-253: (bx, by) and the cells below are VIEW indices (U, V) of quarter q; tile (x, y) sits at view point toView(x, y)
    // (C2D centres tile (x, y) on the point (x, y)), so view index -> world tile = fromView. q = 0 is unchanged.
    const B = GT_BLOCK, x0 = bx * B, y0 = by * B; let st = `${season}:g${this.grazedRev | 0}`; // ADR-256
    // ADR-747: per-tile base season + transition overlays at the epoch's mid-hour (same schedule as WebGL2); the block
    // stamp carries the epoch, so blocks rebake once per game-hour inside a transition (GT_BUILDS_PER_FRAME budget).
    const sv = this.sv, sx = !!sv.sx; const yq = sx ? (sv.epoch! >= 0 ? (sv.epoch! + 0.5) / 24 : sv.yday!) : 0, todq = yq - Math.floor(yq); const OV: number[] = [];
    if (sx) st += `:x${sv.epoch}:${sv.waterArt}`;
    const ca = fromView(x0 - 1, y0 - 1, q), cb = fromView(x0 + B, y0 + B, q); // world tile bounds of the block (+1 ring)
    const wx0 = Math.min(ca.x, cb.x), wx1 = Math.max(ca.x, cb.x), wy0 = Math.min(ca.y, cb.y), wy1 = Math.max(ca.y, cb.y);
    for (let cy = Math.floor(wy0 / CHUNK_SIZE); cy <= Math.floor(wy1 / CHUNK_SIZE); cy++) for (let cx = Math.floor(wx0 / CHUNK_SIZE); cx <= Math.floor(wx1 / CHUNK_SIZE); cx++) { const n = tm.getChunk(cx, cy); st += n ? `,${n.version}` : ",x"; if (this.grazedTiles) st += `g${this.grazedTiles.chunkRev(cx, cy)}`; }
    const k = `${q}:${bx},${by}`; const hit = this.gBlocks.get(k); if (hit && hit.stamp === st) { hit.used = this.gFrame; return { cv: hit.cv, topPad: hit.topPad, datum: hit.datum }; }
    if (!build || typeof document === "undefined") return hit ? { cv: hit.cv, topPad: hit.topPad, datum: hit.datum } : null; // stale block until rebuilt (no flash)
    const at = q === 0 ? (a: number, b: number): number => tm.getTile(a, b) : (a: number, b: number): number => { const w = fromView(a, b, q); return tm.getTile(w.x, w.y); };
    const tintAt = (a: number, b: number): number => waterShoreTint(at, a, b);
    // ADR-864: corner-shared water heights for flood sheets, in view space. Level space is
    // c2dTileHeight (no 0.25 inset — it cancels in the averages, as in the other paths).
    // In-scope water is collected in the first pass below so its art bakes at its true
    // height, warped onto the ramped corners; out-of-scope water keeps the flat z = 0 bake.
    const wOf = (vx: number, vy: number): { x: number; y: number } => (q === 0 ? { x: vx, y: vy } : fromView(vx, vy, q));
    const wslope = makeWaterSlope({
      isWater: (vx, vy) => isWaterId(at(vx, vy)),
      level: (vx, vy) => { const w2 = wOf(vx, vy); const h = c2dTileHeight(tm, w2.x, w2.y); return h === undefined ? NaN : h; },
      floodCore: (vx, vy) => { const w2 = wOf(vx, vy); return drainFloodCoreAt(tm, w2.x, w2.y); },
      canExtend: (vx, vy) => { const w2 = wOf(vx, vy); return drainFloodSlopeEligibleAt(tm, w2.x, w2.y); },
    });
    const wRaw = new Map<string, { zRaw: number; corners: [number, number, number, number] }>();
    // ADR-414: per-cell heights + geometry (view-space neighbours), and the canvas pads.
    // ADR-758: heights are baked relative to a per-block datum (c2dGtDatum) so terrain beyond
    // the old absolute +/-32 clamp keeps its relief; the clamp still bounds each block's span.
    const rawLowAt = (vx: number, vy: number): number | undefined => { const w2 = q === 0 ? { x: vx, y: vy } : fromView(vx, vy, q); return c2dNeighbourLow(tm, w2.x, w2.y); };
    interface GtCell { x: number; y: number; lx: number; d: number; t: number; wx: number; wy: number; z: number; geom: C2DGroundGeom }
    const rawCells: { x: number; y: number; lx: number; d: number; t: number; wx: number; wy: number; zRaw: number }[] = [];
    let zHiRaw = 0, zLoRaw = 0;
    for (let d = 0; d <= 2 * (B - 1); d++) for (let lx = Math.max(0, d - B + 1); lx <= Math.min(B - 1, d); lx++) {
      const x = x0 + lx, y = y0 + d - lx; const id = at(x, y); if (!id) continue;
      if (isWaterId(id)) { // ADR-864: in-scope flood water joins the height range + warp set
        if (wslope.scope(x, y)) {
          const w = q === 0 ? { x, y } : fromView(x, y, q);
          const zRaw = c2dTileHeight(tm, w.x, w.y);
          if (zRaw !== undefined) {
            const wc = wslope.corners(x, y) ?? [zRaw, zRaw, zRaw, zRaw] as [number, number, number, number];
            wRaw.set(`${x},${y}`, { zRaw, corners: wc });
            zHiRaw = Math.max(zHiRaw, zRaw); zLoRaw = Math.min(zLoRaw, zRaw, wc[0], wc[1], wc[2], wc[3]);
          }
        }
        continue;
      }
      const w = q === 0 ? { x, y } : fromView(x, y, q);
      const zRaw = c2dTileHeight(tm, w.x, w.y); if (zRaw === undefined) continue;
      rawCells.push({ x, y, lx, d, t: id, wx: w.x, wy: w.y, zRaw });
      zHiRaw = Math.max(zHiRaw, zRaw); zLoRaw = Math.min(zLoRaw, zRaw);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const lo = rawLowAt(x + dx, y + dy); if (lo !== undefined) zLoRaw = Math.min(zLoRaw, lo); }
    }
    const datum = c2dGtDatum(zHiRaw, zLoRaw);
    const lowAt = (vx: number, vy: number): number | undefined => { const h = rawLowAt(vx, vy); return h === undefined ? undefined : c2dClampHeight(h - datum); };
    const cells: GtCell[] = []; let zHi = 0, zLo = 0;
    for (const rc of rawCells) {
      const z = c2dClampHeight(rc.zRaw - datum);
      const geom = c2dGroundGeometry(z, (dx, dy) => lowAt(rc.x + dx, rc.y + dy));
      cells.push({ ...rc, z, geom });
      zHi = Math.max(zHi, z); zLo = Math.min(zLo, z, geom.minLow);
    }
    // ADR-864: in-scope water cells — true (datum-relative) height + per-corner warp drops.
    const wCells = new Map<string, { z: number; drops: [number, number, number, number] }>();
    for (const [wk, wr] of wRaw) {
      const z = c2dClampHeight(wr.zRaw - datum);
      const cc = wr.corners.map((h) => c2dClampHeight(h - datum)) as [number, number, number, number];
      wCells.set(wk, { z, drops: waterCornerDropsPx(cc, z) });
      zHi = Math.max(zHi, z); zLo = Math.min(zLo, z, cc[0], cc[1], cc[2], cc[3]);
    }
    const { topPad, botPad } = c2dGtPads(zHi, zLo);
    const L: GroundLayer[] = [];
    type GtOp = { img: CanvasImageSource; f: { x: number; y: number; w: number; h: number; anchorX: number; anchorY: number }; dx: number; dy: number; br: number | undefined; drops: [number, number, number, number] | undefined }
      | { poly: [number, number][]; style: string }
      | { ltop: [number, number][]; lips: [boolean, boolean, boolean, boolean] };
    // Perf: grazed / micro-biome callbacks are identical for every cell of the block — built once per block, not per
    // cell. groundLayers only asks the micro-biome of the cell itself (already sampled as mbHere), so the callback
    // answers that cell from mbHere and falls back to the lookup for any other coordinate.
    const grazedAtFn = this.grazedAt, mbAtFn = this.microBiomeAt;
    const grazedCb = grazedAtFn ? (a: number, b: number): boolean => { if (q === 0) return grazedAtFn(a, b); const ww = fromView(a, b, q); return grazedAtFn(ww.x, ww.y); } : undefined;
    let mbCurX = NaN, mbCurY = NaN, mbCur: MicroBiomeSample | null = null;
    const mbCb = mbAtFn ? (a: number, b: number): MicroBiomeSample | null => { if (a === mbCurX && b === mbCurY) return mbCur; if (q === 0) return mbAtFn(a, b); const ww = fromView(a, b, q); return mbAtFn(ww.x, ww.y); } : undefined;
    const ops: GtOp[] = [];
    const zOf = new Map<string, GtCell>(cells.map((c) => [`${c.x},${c.y}`, c]));
    for (let d = 0; d <= 2 * (B - 1); d++) for (let lx = Math.max(0, d - B + 1); lx <= Math.min(B - 1, d); lx++) {
      const x = x0 + lx, y = y0 + d - lx; if (!at(x, y)) continue;
      const cell = zOf.get(`${x},${y}`);
      const wcell = wCells.get(`${x},${y}`); // ADR-864: in-scope flood water bakes at its true height
      const dx = (lx - (d - lx)) * 32 + GT_OX, dy = d * 16 + GT_OY - (cell?.z ?? wcell?.z ?? 0) * 16 + topPad;
      const w = q === 0 ? null : fromView(x, y, q);
      const grazed = grazedCb;
      // ALL cliff faces first, in full, under the cell art (the art paints over their overlap, as
      // the mesh depth test does). ADR-572: near (camera-facing) faces used to be filled only
      // below the art skirt (c2dGtFaceBelowSkirt, from z-1 down), on the assumption the skirt
      // covers the first level — measured false: the skirt covers ~21% of a 1-level face, so
      // every camera-facing 1-level face leaked the background through the art (268 px for an
      // isolated +1 tile at zoom 0.709). The full near-face polygon in the same cliff colour the
      // far faces use is drawn under the art instead, subsuming the below-skirt fill: a present
      // skirt still wins visually, the fill shows only where the art is transparent. Near faces
      // fill as geom.fillFaces' flat-top quads, which also subsume the sliver where a tilted
      // top edge (one corner dropped, e.g. a step beside water) protrudes below the flat diamond.
      if (cell) for (const f of cell.geom.fillFaces)
        ops.push({ poly: offsetC2DPoly(f.poly, dx, d * 16 + GT_OY + topPad), style: this.cliffColor(cell.t, cell.wx, cell.wy, c2dCliffShade(f.side)) });
      // ADR-572: camera-facing slope sides likewise — the gt path draws sloped tiles as flat art
      // at full height, so the strip between the flat diamond's edge and the tilted top edge is
      // an uncovered near face; fill its quad (geom.slopeFaces) under the art too. (Far slope
      // sides need none: their strip is covered by the tiles behind, as the oracle measures 0.)
      if (cell) for (const f of cell.geom.slopeFaces) if (f.side === 0 || f.side === 2)
        ops.push({ poly: offsetC2DPoly(f.poly, dx, d * 16 + GT_OY + topPad), style: this.cliffColor(cell.t, cell.wx, cell.wy, c2dCliffShade(f.side)) });
      // ADR-760: a sloped cell's art is warped onto its tilted top at bake time (two affine
      // triangles) — the flat diamond it used to draw is why slopes read as flat ground on the
      // console path while the mesh tilts the same texture. Drops are the geom's per-corner
      // y offsets of the tilted top vs the flat diamond (0 or +16 px).
      const drops: [number, number, number, number] | undefined = cell && cell.geom.top.some((p, i) => p[1] !== cell.geom.topFlat[i]![1])
        ? [0, 1, 2, 3].map((i) => cell.geom.top[i]![1] - cell.geom.topFlat[i]![1]) as [number, number, number, number] : undefined;
      const wt = w ?? { x, y }; const isW = isWaterId(at(x, y));
      const mbHere = this.microBiomeAt ? this.microBiomeAt(wt.x, wt.y) : null;
      mbCurX = x; mbCurY = y; mbCur = mbHere;
      const ts = sx ? (isW ? Math.max(0, Math.min(3, sv.waterArt ?? season)) : sxBaseSeason(yq, sv.L!, wt.x, wt.y)) : season;
      const gh = groundHash(wt.x, wt.y);
      groundLayers(at, x, y, ts, tintAt, L, w ? gh : undefined, grazed, mbCb);
      if (!isW && L.length) {
        const mbDecal = microBiomeDecalKey(mbHere, ts, gh);
        if (mbDecal) L.push({ key: mbDecal, kind: GroundLayerKind.Leaves });
        const snowKey = !mbHere?.hotSpringPool && this.snowDepth >= 0.08 ? snowAccOverlayKey(tileSnowDepth(this.snowDepth, wt.x, wt.y), wt.x, wt.y) : undefined;
        if (sx) { const n = sxOverlays(yq, sv.L!, wt.x, wt.y, ts, todq, OV); for (let o = 0; o < n; o++) { const ovk = sxOverlayKey(OV[o]!, wt.x, wt.y); if (snowKey && ovk.startsWith("gt_sx_snow_")) continue; L.push({ key: ovk, kind: GroundLayerKind.Leaves }); } }
        if (snowKey) L.push({ key: snowKey, kind: GroundLayerKind.Leaves });
      } else if (isW && sx && L.length) {
        const lead = !isWaterId(at(x - 1, y)) || !isWaterId(at(x + 1, y)) || !isWaterId(at(x, y - 1)) || !isWaterId(at(x, y + 1));
        const wOvKey = sxWaterOverlayKey(sxWaterState(yq, sv.L!, wt.x, wt.y, lead), wt.x, wt.y);
        if (wOvKey) L.push({ key: wOvKey, kind: GroundLayerKind.Leaves });
      }
      for (const l of L) {
        // ADR-415: water tiles draw their gt_water art here (baked colour, ADR-251) with the same deep->shallow
        // brightness ramp the WebGL2 shader applies (0.80 deep -> 1.06 shallow). The old skip left the console
        // fallback path (Canvas2D) with only the flat drawWater gradient underneath, so water showed no tiles.
        const id = ga.id(l.key); if (id < 0) continue; let f; try { f = reg.dirFrame(id, "idle", 0, 0); } catch { continue; }
        const img = this.image(f.atlas.key); if (!img) return hit ? { cv: hit.cv, topPad: hit.topPad, datum: hit.datum } : null;
        const br = l.kind === GroundLayerKind.Water ? 0.80 + 0.26 * tintAt(x, y) : undefined;
        ops.push({ img, f, dx, dy, br, drops: drops ?? (wcell ? wcell.drops : undefined) }); // ADR-864: flood water warps onto its ramped corners
      }
      // ADR-759: ledge lips over the cell art (the mesh's ADR-254 top-vertex darkening, which the
      // flat art otherwise loses — far-side ledges showed no dark line on the console path).
      if (cell && cell.geom.lips.some(Boolean)) ops.push({ ltop: offsetC2DPoly(cell.geom.topFlat, dx, d * 16 + GT_OY + topPad), lips: cell.geom.lips });
    }
    const cv = hit?.cv ?? document.createElement("canvas"); cv.width = GT_W; cv.height = GT_H + topPad + botPad; const g = cv.getContext("2d"); if (!g) return null;
    g.clearRect(0, 0, GT_W, GT_H + topPad + botPad);
    for (const o of ops) {
      if ("poly" in o) { g.filter = "none"; fillC2DPoly(g, o.poly, 0, 0, o.style); }
      else if ("ltop" in o) { g.filter = "none"; drawC2DLedgeLips(g, o.ltop, o.lips, 0, 0); }
      else { g.filter = o.br !== undefined ? `brightness(${o.br.toFixed(3)})` : "none"; if (o.drops) drawWarpedFrame(g, o.img, o.f, o.dx, o.dy, o.drops); else g.drawImage(o.img, o.f.x, o.f.y, o.f.w, o.f.h, o.dx - o.f.anchorX, o.dy - o.f.anchorY, o.f.w, o.f.h); }
    }
    g.filter = "none";
    this.gBlocks.set(k, { cv, stamp: st, used: this.gFrame, topPad, datum }); this.groundStats.built++; return { cv, topPad, datum };
  }
  /** Draws the visible gt blocks (iso order); blocks not baked yet fall back to flat diamonds. Returns false = no gt art. */
  private drawGroundArt(tm: TileMap, reg: AssetRegistry, cx: number, cy: number, R: number, s: number, ox: number, oy: number, stats: FrameStats): boolean {
    const ga = this.groundArtEnabled ? this.groundArtOf(reg) : null; if (!ga) return false;
    const g = this.ctx, B = GT_BLOCK, season = Math.max(0, Math.min(3, this.sv.art | 0)); this.gFrame++; this.groundStats = { blocks: 0, built: 0, cached: this.gBlocks.size }; // ADR-747: spring art too (the clamp predated ADR-260)
    const vx0 = -ox / s, vx1 = (this.w - ox) / s, vy0 = -oy / s, vy1 = (this.h - oy) / s; let budget = GT_BUILDS_PER_FRAME;
    const q = this.camera.view; const cv0 = toView(cx, cy, q); cx = cv0.u; cy = cv0.v; // ADR-253: view indices
    const bx0 = Math.floor((cx - R) / B), bx1 = Math.floor((cx + R) / B), by0 = Math.floor((cy - R) / B), by1 = Math.floor((cy + R) / B);
    for (let d = bx0 + by0; d <= bx1 + by1; d++) for (let bx = Math.max(bx0, d - by1); bx <= Math.min(bx1, d - by0); bx++) {
      const by = d - bx; const sx = (bx - by) * B * 32 - GT_OX, sy = (bx + by) * B * 16 - GT_OY; // block canvas origin (world px)
      if (sx > vx1 || sx + GT_W < vx0 || sy - (C2D_GT_Z_CLAMP + 250) * 16 > vy1 || sy + GT_H + (C2D_GT_Z_CLAMP + 250) * 16 < vy0) continue; // ADR-758: pre-cull band covers the +/-250 world height range; baked blocks cull exactly below
      { const w0 = fromView(bx * B, by * B, q), w1 = fromView(bx * B + B - 1, by * B + B - 1, q); // any chunk under the block
        if (!tm.getChunk(Math.floor(w0.x / CHUNK_SIZE), Math.floor(w0.y / CHUNK_SIZE)) && !tm.getChunk(Math.floor(w1.x / CHUNK_SIZE), Math.floor(w1.y / CHUNK_SIZE))) continue; }
      const nb = this.groundStats.built; const blk = this.gtBlock(tm, reg, ga, bx, by, season, budget > 0, q); if (this.groundStats.built > nb) budget--;
      if (blk) { const dyTop = sy - blk.topPad + blk.datum * 16; if (dyTop > vy1 || dyTop + blk.cv.height < vy0) continue; g.drawImage(blk.cv, sx, dyTop); stats.drawCalls++; this.groundStats.blocks++; stats.tiles += B * B; continue; }
      this.flatTiles(tm, bx * B, by * B, B, stats, q); // still loading / over budget: flat diamonds
    }
    const cap = Math.max(48, this.groundStats.blocks + 24); // LRU: drop the least recently drawn blocks
    if (this.gBlocks.size > cap) { const old = [...this.gBlocks.entries()].sort((a, b) => a[1].used - b[1].used); for (let i = 0; i < old.length - cap; i++) this.gBlocks.delete(old[i]![0]); }
    return true;
  }
  /** ADR-628: screen-space precipitation + fog veil for the fallback (the WebGL2 WeatherPass's
   *  counterpart), drawn over the scene and under the lightmap so the light pass tints it too.
   *  Rain streaks are batched into three alpha buckets (three strokes total, not one per drop). */
  private drawPrecip(wt: WeatherLevels, time: number, stats: FrameStats): void {
    if (!this.settings.weather) return;
    const g = this.ctx, w = this.w, h = this.h;
    if (w <= 0 || h <= 0) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    const dens = canvasFogDensityParams(wt); // three fog densities (non-fog weather keeps the original 0.32 veil)
    if (wt.fog > 0.02) { g.fillStyle = `rgba(203,212,220,${(wt.fog * dens.veil).toFixed(3)})`; g.fillRect(0, 0, w, h); }
    // Three fog densities: Light / Medium add soft drifting mist wisps. Heavy Fog (roll 0) is a denser, translucent veil.
    if (dens.roll > 0 && wt.fog > 0.02) {
      const edge = 0.6;
      for (let i = 0; i < 5; i++) {
        const ph = time * (0.05 + 0.015 * i) + i * 1.7;
        const cx = w * (0.5 + 0.55 * Math.sin(ph * 0.7 + i)), cy = h * (0.5 + 0.5 * Math.cos(ph * 0.5 + i * 2.1));
        const rr = Math.max(w, h) * (0.22 + 0.06 * (i % 3));
        const dist = Math.min(1, Math.hypot((cx - w / 2) / (w / 2), (cy - h / 2) / (h / 2)));
        const a = wt.fog * dens.roll * (0.35 + edge * dist) * (0.7 + 0.3 * Math.sin(ph));
        if (a <= 0.005) continue;
        const bank = g.createRadialGradient(cx, cy, 0, cx, cy, rr);
        bank.addColorStop(0, `rgba(214,221,228,${Math.min(0.6, a).toFixed(3)})`);
        for (let j = 1; j < 4; j++) { const t = j / 4; bank.addColorStop(t, `rgba(214,221,228,${(Math.min(0.6, a) * (1 - t * t * (3 - 2 * t))).toFixed(4)})`); }
        bank.addColorStop(1, "rgba(214,221,228,0)");
        g.fillStyle = bank; g.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
      }
      stats.drawCalls++;
    }
    // ADR-756: the same shortened sight as the WebGL2 composite — a radial veil that reaches
    // full fog at visibilityFromWeather's radius (in half-heights from the screen centre).
    const vis = visibilityFromWeather(wt);
    if (vis.strength > 0) {
      const R = vis.radius * h / 2;
      const grad = g.createRadialGradient(w / 2, h / 2, R * dens.inner, w / 2, h / 2, Math.max(R, R * dens.inner + 1));
      const outer = canvasFogOuterAlpha(wt, vis.strength);
      grad.addColorStop(0, "rgba(203,212,220,0)");
      // All fog tiers: match the shaders' smoothstep so the fade has no visible inner or outer ring.
      const soft = dens.tier;
      if (soft > 0) {
        for (let i = 1; i < 8; i++) {
          const t = i / 8, s = t * t * (3 - 2 * t);
          grad.addColorStop(t, `rgba(203,212,220,${(outer * (t + (s - t) * soft)).toFixed(4)})`);
        }
      }
      grad.addColorStop(1, `rgba(203,212,220,${outer.toFixed(3)})`);
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
    }
    const wStr = this.weatherWindStr || wt.wind;
    if (wt.rain > 0.01) {
      const drops = precipDrops("rain", wt.rain, w, h, time, wStr, 260, this.windDirPair);
      g.strokeStyle = "rgb(174,194,224)"; g.lineWidth = 1;
      for (const a of [0.3, 0.5, 0.7]) {
        g.globalAlpha = a * Math.min(1, wt.rain * 1.5); g.beginPath();
        for (const d of drops) { if (Math.abs(d.alpha - a) > 0.15) continue; g.moveTo(d.x, d.y); g.lineTo(d.x + d.dx, d.y + d.dy); }
        g.stroke();
      }
      stats.particles += drops.length; stats.drawCalls++;
    }
    if (wt.snow > 0.01) {
      const drops = precipDrops("snow", wt.snow, w, h, time, wStr, 200, this.windDirPair);
      g.fillStyle = "rgb(240,246,252)"; g.strokeStyle = "rgb(240,246,252)"; g.globalAlpha = 0.75 * Math.min(1, wt.snow * 1.5);
      g.beginPath();
      for (const d of drops) {
        if (d.dx !== 0 || d.dy !== 0) { g.moveTo(d.x, d.y); g.lineTo(d.x + d.dx, d.y + d.dy); }
        else g.fillRect(d.x - d.size / 2, d.y - d.size / 2, d.size, d.size);
      }
      if (wStr > 0.35) { g.lineWidth = 1.4; g.stroke(); }
      stats.particles += drops.length; stats.drawCalls++;
    }
    const windLevel = wt.wind >= 0.25 ? Math.min(1, (wt.wind - 0.2) / 0.8) : (wt.fog >= 0.3 && wt.wind >= 0.15 ? Math.min(0.6, wt.wind * 1.5) : 0);
    if (windLevel > 0.01) {
      const streaks = precipDrops("wind", windLevel, w, h, time, wStr, 48, this.windDirPair);
      g.strokeStyle = wt.snow > 0.2 ? "rgb(235,244,255)" : "rgb(215,225,238)"; g.lineWidth = 1.2;
      g.globalAlpha = 0.28 * Math.min(1, windLevel * 1.5); g.beginPath();
      for (const d of streaks) { g.moveTo(d.x, d.y); g.lineTo(d.x + d.dx, d.y + d.dy); }
      g.stroke();
      stats.particles += streaks.length; stats.drawCalls++;
    }
    g.globalAlpha = 1;
  }
  private wvfx = new VfxLayer(); readonly weatherFx = new WeatherFx(); snowDepth = 0;
  private readonly screenWind = createScreenWind();
  private readonly windDirPair: [number, number] = [1, 0];
  private weatherWindStr = 0;
  private drawWeatherFx(world: World, reg: AssetRegistry, kind: number, wt: { snow: number; wind: number }, daylight: number, time: number, s: number, ox: number, oy: number, stats: FrameStats): void {
    const dt = Math.max(0, Math.min(0.1, time - this.wvfx.now)); this.wvfx.update(time); this.weatherFx.scale = 0.5;
    this.snowDepth = updateSnowDepth(this.snowDepth, this.sv.snow, wt.snow, wt.wind, false, dt);
    this.weatherFx.snowDepth = this.snowDepth;
    sxParticleRates(this.sv.sx ? this.sv.yday! : 0, this.sv.sx ? this.sv.L! : 0, this.weatherFx.season); // ADR-747
    const w = readWind(world); const wSpeed = w.speed > 0 ? w.speed : DEFAULT_STYLE.wind.defaultSpeed * (1 + 3 * wt.wind); const wv = Math.min(2, wSpeed / Math.max(0.1, DEFAULT_STYLE.wind.refSpeed)); const dir = w.speed > 0 ? w.dir : DEFAULT_STYLE.wind.defaultDir;
    const sw = projectWindToScreen(dir, wSpeed, DEFAULT_STYLE.wind.refSpeed, this.camera.iso.view ?? 0, this.camera.iso.tileH / Math.max(1, this.camera.iso.tileW), this.screenWind);
    const sWind = seasonWindProfile(this.sv, 0);
    const gust = windGustFactor(time, 0, Math.max(wt.wind, sw.strength));
    this.windDirPair[0] = sw.sx; this.windDirPair[1] = sw.sy;
    this.weatherWindStr = Math.max(wt.wind, sw.strength) * gust * sWind.ampMul;
    this.weatherFx.viewQuarter = this.camera.iso.view ?? 0; this.weatherFx.seasonName = WIND_SEASON_NAMES[this.sv.art]; this.weatherFx.seasonWeights = this.sv; this.weatherFx.localTempC = this.precipTempC;
    const iso = this.camera.iso, hw = iso.tileW / 2, hh = iso.tileH / 2; const sx0 = -ox / s, sx1 = (this.w - ox) / s, sy0 = -oy / s, sy1 = (this.h - oy) / s;
    const t = (a: number, b: number): [number, number] => { const w = fromView((a / hw + b / hh) / 2, (b / hh - a / hw) / 2, iso.view ?? 0); return [w.x, w.y]; }; const A = t(sx0, sy0), B = t(sx1, sy0), C = t(sx0, sy1), D = t(sx1, sy1);
    this.weatherFx.update(this.wvfx, (k) => reg.ids.sprites.tryId(k), kind, wt, daylight, { x: Math.cos(dir) * wv, y: Math.sin(dir) * wv },
      { x0: Math.min(A[0], B[0], C[0], D[0]), x1: Math.max(A[0], B[0], C[0], D[0]), y0: Math.min(A[1], B[1], C[1], D[1]), y1: Math.max(A[1], B[1], C[1], D[1]), tiles: ((sx1 - sx0) * (sy1 - sy0)) / (2 * hw * hh) }, dt);
    const g = this.ctx;
    for (const v of this.wvfx.active) {
      const age = time - v.born; let f; try { f = reg.dirFrame(v.spriteId, "idle", 0, age); } catch { continue; } const img = this.image(f.atlas.key); if (!img) continue;
      const p = worldToScreen(v.x, v.y, v.z, iso); const k = v.scale; g.globalAlpha = Math.max(0, Math.min(1, v.alpha * (v.fade ? 1 - age / v.lifetime : 1)));
      // Pack C: honour VfxSpawn rotation (screen radians around the anchor) + flipX so directional wind ribbons,
      // blowing rain / sleet / blizzard streaks and downwind splashes orient exactly like WebGL2 / WebGPU.
      if (v.rotation || v.flipX) {
        g.save(); g.translate(p.sx, p.sy); if (v.rotation) g.rotate(v.rotation); if (v.flipX) g.scale(-1, 1);
        g.drawImage(img, f.x, f.y, f.w, f.h, -f.anchorX * k, -f.anchorY * k, f.w * k, f.h * k); g.restore();
      } else g.drawImage(img, f.x, f.y, f.w, f.h, p.sx - f.anchorX * k, p.sy - f.anchorY * k, f.w * k, f.h * k);
      stats.drawCalls++;
    }
    g.globalAlpha = 1;
  }
  /** Legacy flat land diamonds for an n x n tile square (water: the gradient image below). */
  private flatTiles(tm: TileMap, x0: number, y0: number, n: number, stats: FrameStats, q = 0): void { // (x0, y0): view indices
    const g = this.ctx;
    // ADR-414: diagonal painter order (a later low tile must not paint over an earlier high tile's cliff face)
    for (let d = 0; d <= 2 * (n - 1); d++) for (let lx = Math.max(0, d - n + 1); lx <= Math.min(n - 1, d); lx++) {
      const x = x0 + lx, y = y0 + d - lx;
      const w = fromView(x, y, q); const t = tm.getTile(w.x, w.y); if (!t || isWaterId(t)) { if (t) stats.tiles++; continue; }
      const z = c2dTileHeight(tm, w.x, w.y); if (z === undefined) continue;
      const lowAt = (vx: number, vy: number): number | undefined => { const w2 = fromView(vx, vy, q); return c2dNeighbourLow(tm, w2.x, w2.y); };
      const geom = c2dGroundGeometry(z, (dx, dy) => lowAt(x + dx, y + dy));
      const p = worldToScreen(x, y, 0, DEFAULT_ISO);
      drawC2DGroundCell(g, geom, p.sx, p.sy, this.groundColor(t, w.x, w.y), (s) => this.cliffColor(t, w.x, w.y, c2dCliffShade(s)));
      stats.tiles++;
    }
  }

  // ---- ADR-239 seasons (CPU mirror of the WebGL2 shader pass, quantised so the recoloured frames cache) ----
  private sv: SeasonVisual = SUMMER_VISUAL; private seasonArt: SeasonArt | undefined; private seasonArtReg: AssetRegistry | undefined;
  private seasonCache = new Map<string, HTMLCanvasElement | null>(); private seasonBuilds = 0;
  /** Frames recoloured per frame at most (the rest draw plain until the next frame): no hitch when the season turns. */
  static SEASON_BUILDS_PER_FRAME = 24; static SEASON_CACHE_MAX = 900;
  private seasonPick(reg: AssetRegistry, sid: number, wx?: number, wy?: number): { sid: number; flags: number } {
    if (this.seasonArtReg !== reg) { this.seasonArt = new SeasonArt(reg); this.seasonArtReg = reg; }
    const sv = this.sv; // ADR-747: staged resources pick per tile (same schedule as WebGL2)
    if (wx !== undefined && wy !== undefined && sv.sx && this.seasonArt!.family(sid) !== SxFamily.None)
      return this.seasonArt!.resolveStage(sid, sxResourceStage(this.seasonArt!.family(sid), sv.yday!, sv.L!, Math.floor(wx), Math.floor(wy)));
    return this.seasonArt!.resolve(sid, this.sv);
  }
  /** Recoloured copy of one frame (fall palette / bare winter / snow caps) or null (summer, budget, tainted image). */
  private seasonFrame(img: CanvasImageSource, f: { atlas: { key: string }; x: number; y: number; w: number; h: number }, flags: number, seed: number, salt = ""): HTMLCanvasElement | null {
    const sv = this.sv; if (!flags || typeof document === "undefined" || f.w <= 0 || f.h <= 0) return null;
    const qf = Math.round(sv.fall * 8), qw = Math.round(sv.winter * 8), qs = Math.round(Math.min(1, sv.snow * 1.15) * 8); if (qf + qw === 0) return null;
    const b = seed % 3, key = `${f.atlas.key}|${f.x},${f.y},${f.w},${f.h}|${flags}|${b}|${qf},${qw},${qs}|${salt}`;
    const hit = this.seasonCache.get(key); if (hit !== undefined) return hit;
    if (this.seasonBuilds >= Canvas2DRenderer.SEASON_BUILDS_PER_FRAME) return null; this.seasonBuilds++;
    if (this.seasonCache.size >= Canvas2DRenderer.SEASON_CACHE_MAX) this.seasonCache.clear();
    let out: HTMLCanvasElement | null = document.createElement("canvas"); out.width = f.w; out.height = f.h;
    try { const g = out.getContext("2d", { willReadFrequently: true })!; g.drawImage(img, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
      const d = g.getImageData(0, 0, f.w, f.h); seasonSpritePixels(d.data, f.w, f.h, flags, [0.03, 0.08, 0.125][b]!, qf / 8, qw / 8, qs / 8); g.putImageData(d, 0, 0); } catch { out = null; }
    this.seasonCache.set(key, out); return out;
  }
  private groundCache = new Map<string, string>();
  /** Season-recoloured ground diamond colour (2 noise variants per tile type), snow blanket + quantised like the frames. */
  private groundColor(t: number, x: number, y: number): string {
    const base = TILE_COLORS[t % TILE_COLORS.length]!; const sv = this.sv; if (sv.fall + sv.winter < 0.01) return base;
    const v = ((x * 73856093) ^ (y * 19349663)) & 1, qf = Math.round(sv.fall * 16), qw = Math.round(sv.winter * 16), qs = Math.round(sv.snow * 16);
    const key = `${t}|${v}|${qf}|${qw}|${qs}`; let c = this.groundCache.get(key); if (c) return c;
    const h = parseInt(base.slice(1), 16); const rgb = [(h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255];
    let [r, g, b] = seasonGroundRgb(rgb, qf / 16, qw / 16, v ? 0.7 : 0.3); const sn = (qs / 16) * (t === 5 ? 0.6 : 0.92); // bare rock holds less snow
    r += (0.9 - r) * sn; g += (0.93 - g) * sn; b += (0.98 - b) * sn;
    c = `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`; if (this.groundCache.size > 512) this.groundCache.clear(); this.groundCache.set(key, c); return c;
  }
  /** ADR-414: cliff-face colour for a ground tile (C2D_SIDE, season-tinted like the mesh cliff
   *  faces in tilemap.ts, shaded by view side via c2dCliffShade). Shares groundCache with a `c` key. */
  private cliffColor(t: number, x: number, y: number, shade: number): string {
    const side = C2D_SIDE[t] ?? [255, 0, 255]; // unknown tile: magenta, as the mesh palette fallback
    const sv = this.sv;
    const plain = `rgb(${Math.round(side[0] * shade)},${Math.round(side[1] * shade)},${Math.round(side[2] * shade)})`;
    if (sv.fall + sv.winter < 0.01) return plain;
    const v = ((x * 73856093) ^ (y * 19349663)) & 1, qf = Math.round(sv.fall * 16), qw = Math.round(sv.winter * 16), qs = Math.round(sv.snow * 16);
    const key = `c${t}|${v}|${qf}|${qw}|${qs}|${shade}`; let c = this.groundCache.get(key); if (c) return c;
    let [r, g, b] = seasonGroundRgb([side[0] / 255, side[1] / 255, side[2] / 255], qf / 16, qw / 16, v ? 0.7 : 0.3);
    const sn = (qs / 16) * (t === 5 ? 0.6 : 0.92); // bare rock holds less snow (same as groundColor)
    r += (0.9 - r) * sn; g += (0.93 - g) * sn; b += (0.98 - b) * sn;
    c = `rgb(${Math.round(r * 255 * shade)},${Math.round(g * 255 * shade)},${Math.round(b * 255 * shade)})`;
    if (this.groundCache.size > 512) this.groundCache.clear(); this.groundCache.set(key, c); return c;
  }

  private decks = new DeckNeighbors();
  /** ADR-197: building pieces as painter items: level-major, decks under their floor's uprights, iso order, unique tie-break. */
  gatherPieces(world: World, reg: AssetRegistry, time = this.clock): C2DPiece[] {
    const bpd = this.bindings.buildPiece; if (!bpd || !world.isRegistered(bpd)) return [];
    const iso = this.camera.iso; const hw = iso.tileW / 2, hh = iso.tileH / 2; const q = (iso.view ?? 0) & 3; const raw: { e: Entity; ax: number; ay: number; fw: number; fh: number; level: number; layer: number; z: number; vis: number; rot: number; dmg: number; ghost: boolean; deck: boolean; top: number | undefined; px: number; py: number; tint: number; lift: number; ordFrac: number ; roof: boolean; wxAnim?: string; ws?: import("./building/weatherStation.js").WeatherStationDraw }[] = [];
    this.decks.clear();
    this.updateCutaway(world); // ADR-417: cutaway region from last frame's cover (cache hit when render() already ran it)
    this.coverNext.clear();
    const occ = this.occContext(world, reg, time); // ADR-417: focus occlusion context (one step per clock value)
    const zf = isoZDepthFactor(iso);
    for (const e of world.query([bpd, Transform])) {
      const b = world.get(e, bpd)!; const t = world.get(e, Transform)!;
      // ADR-401: continuous roof (same binding and fallback as WebGL2): the rfx tile raised by its band once its page image is
      // loaded, its overlays right after it; else the legacy piece art. ADR-398 forms have no legacy art (visualId 0).
      const fx = this.bindings.pieceRoofFx?.(e); const fxOn = fx !== undefined && this.spriteImageReady(reg, fx.vis);
      const vis0 = fxOn ? fx.vis : b.visualId, rot0 = fxOn ? (b.rotation & ~3) | (fx.row & 3) : b.rotation;
      let sd; try { sd = reg.sprite(vis0); } catch { continue; } if (!sd.building) continue;
      const ws = b.ghost > 0 ? undefined : this.bindings.pieceWeatherStation?.(e); // Pack A
      const rot = rot0 & 3; const fw = rot & 1 ? sd.building.footprint.h : sd.building.footprint.w, fh = rot & 1 ? sd.building.footprint.w : sd.building.footprint.h;
      const roof = (sd.building.piece ?? sd.key).startsWith("roof"); const deck = b.layer === 0 && !roof; const top = deck ? deckTopPx(sd.key) : undefined;
      const r: (typeof raw)[number] = { e, ax: Math.floor(t.x), ay: Math.floor(t.y), fw, fh, level: b.level, layer: b.layer, z: floorToTerrainZ(b.level, t.z), vis: vis0, rot: rot0, dmg: b.damageStage, ghost: b.ghost > 0, deck, top, px: t.x, py: t.y, tint: (b as { tint?: number }).tint ?? 0, lift: fxOn ? fx.liftPx : 0, ordFrac: 0, roof };
      let wsOverlay: typeof r | undefined = undefined;
      if (ws && ws.tier !== 2) { // Pack A: windsock sock / weather-station vane overlay, lifted to its mount
        const wd = windArtDir(ws.dir, q); const key = ws.tier === 1 ? WINDSOCK_SOCK_SPRITE : BAROMETER_VANE_SPRITE;
        const oid = reg.ids.sprites.tryId(key);
        if (oid !== undefined && this.spriteImageReady(reg, oid)) {
          const behind = ws.tier === 1 && windsockSockBehindPole(wd);
          wsOverlay = { ...r, vis: oid, lift: ws.tier === 1 ? WINDSOCK_SOCK_LIFT_PX : BAROMETER_VANE_LIFT_PX, ordFrac: behind ? -0.5 : 0.5, wxAnim: ws.tier === 1 ? windsockSockAnim(ws.stage, wd) : vaneAnim(wd) };
          if (behind) raw.push(wsOverlay);
        }
      }
      if (ws) r.ws = ws;
      raw.push(r);
      if (wsOverlay && wsOverlay.ordFrac > 0) raw.push(wsOverlay);
      if (fxOn) for (let oi = 0; oi < fx.overlays.length; oi++) { const o = fx.overlays[oi]!; if (this.spriteImageReady(reg, o.vis)) raw.push({ ...r, vis: o.vis, rot: (b.rotation & ~3) | (o.row & 3), lift: o.liftPx, ordFrac: (oi + 1) / (fx.overlays.length + 2) }); } if (deck && !r.ghost && top !== undefined) this.decks.add(r.ax, r.ay, fw, fh, r.level, top);
      // ADR-211: an L corner = its tier's straight wall on both arm edges (same pivots/flags as an edge wall) + the post art
      const armKey = lCornerArmPiece(sd.building.piece); const arm = armKey ? reg.spriteForPiece(armKey) : undefined;
      if (arm !== undefined) { let ad; try { ad = reg.sprite(arm); } catch { ad = undefined; }
        if (ad?.building) for (const a of lCornerArmPivots(t.x, t.y, b.rotation)) {
          const afw = a.rot & 1 ? ad.building.footprint.h : ad.building.footprint.w, afh = a.rot & 1 ? ad.building.footprint.w : ad.building.footprint.h;
          raw.push({ ...r, ax: Math.floor(a.x), ay: Math.floor(a.y), fw: afw, fh: afh, layer: 1, vis: arm, rot: a.rot | ROT_EXACT_PIVOT | ROT_DECK_LIFT, deck: false, top: undefined, px: a.x, py: a.y, lift: 0, ordFrac: 0 });
        } }
    }
    const out: C2DPiece[] = [];
    for (const r of raw) {
      // ADR-218: piece state (bonfire "unlit") + lit fires play their idle flame loop on the render clock (per-entity phase)
      const fire = this.bindings.pieceLit?.(r.e); const pst = this.bindings.pieceState?.(r.e) ?? -1;
      const spk = r.ghost ? { sid: r.vis, flags: 0 } : this.seasonPick(reg, r.vis); // ADR-239: <key>_<season> piece art, else procedural
      const ar = (r.rot + q) & 3; // ADR-253: the art row seen from this view
      let f; try {
        if (r.wxAnim !== undefined) f = reg.animFrame(r.vis, r.wxAnim, 0, time); // Pack A overlay
        else {
          f = pieceFireFrame(reg, spk.sid, ar, r.dmg, pst, fire, r.ghost, time, entityIndex(r.e));
          if (r.ws?.tier === 2 && r.ws.anim && r.dmg === 0 && !r.ghost && reg.sprite(spk.sid).animations.has(r.ws.anim)) f = { ...reg.animFrame(spk.sid, r.ws.anim, ar, time), flipX: !!f.flipX }; // Pack A copper dial
        }
      } catch { try { f = pieceFireFrame(reg, r.vis, ar, r.dmg, pst, fire, r.ghost, time, entityIndex(r.e)); } catch { continue; } } let img: CanvasImageSource | null = this.image(f.atlas.key); if (!img) continue;
      // ADR-417: every resolved piece counts as cover for the NEXT frame's cutaway (WebGL: coverNext.add before the cutaway test)
      this.coverNext.add(r.ax, r.ay, r.fw, r.fh, r.level, r.layer === 0, r.roof);
      if (!r.ghost && this.bindings.pieceSwing && r.vis === world.get(r.e, bpd)?.visualId) { // ADR-314: a swinging door draws its swing step once that atlas image is loaded
        const sw = this.bindings.pieceSwing?.(r.e, time);
        if (sw) { try { const sf = reg.buildingFrame(sw.vis, ar, r.dmg, sw.state); const si = this.image(sf.atlas.key); if (si) { f = sf; img = si; } } catch { /* no swing art */ } }
      }
      const f0 = f; let tintSalt = "";
      { // ADR-230: clan tint through the atlas tintmask (R primary, G secondary), as the WebGL2 shader does
        const tp = r.ghost ? undefined : this.bindings.pieceTints?.(r.e) ?? (r.tint ? [r.tint >>> 0, 0] as const : undefined);
        if (tp && tp[0]) { const ti = this.tintedPiece(img, f, tp[0], tp[1]); if (ti) { img = ti; f = { ...f, x: 0, y: 0 }; tintSalt = `${tp[0]},${tp[1]}`; } } }
      if (spk.flags) { const sc = this.seasonFrame(img, { ...f, atlas: f0.atlas, x: f.x, y: f.y }, spk.flags, entityIndex(r.e), tintSalt ? `${f0.x},${f0.y}|${tintSalt}` : ""); if (sc) { img = sc; f = { ...f, x: 0, y: 0 }; } }
      // ADR-210: exact pivot (edge midpoint / vertex / tri centroid) and deck-top lift, mirroring the WebGL2 path
      const exact = (r.rot & ROT_EXACT_PIVOT) !== 0; const pvx = exact ? r.px : r.ax + r.fw / 2, pvy = exact ? r.py : r.ay + r.fh / 2;
      const lift = (r.rot & ROT_DECK_LIFT ? (exact ? this.decks.topNear(pvx, pvy, r.level) : this.decks.topOver(r.ax, r.ay, r.fw, r.fh, r.level)) : 0) + r.lift; // + ADR-401 roof band lift
      const p0 = worldToScreen(pvx, pvy, r.z, iso); const p = { sx: p0.sx, sy: p0.sy - lift };
      // ADR-253: depth / tie-breaks / deck sides from the VIEW footprint and pivot (decks.mask stays in world tiles)
      const vr = viewRect(r.ax, r.ay, r.fw, r.fh, q); const pv = toView(pvx, pvy, q);
      const mask = r.top === undefined || exact ? 0 : rotSideMask(this.decks.mask(r.ax, r.ay, r.fw, r.fh, r.level, r.top), q);
      const isoD = (exact ? pv.u + pv.v - 1 : vr.x + vr.w - 1 + vr.y + vr.h - 1) + r.layer * 0.01 + (exact ? exactTieBreak(pv.u, pv.v, r.ghost) : pieceTieBreak(vr.x, vr.y, r.ghost)) + (r.rot & ROT_VERTEX_POST ? VERTEX_POST_BIAS : 0);
      // ADR-404: an upright under a seated rfx roof is clipped to below the roof plane, as the WebGL2 ROOF_CLIP discard
      const plane = !r.roof && !r.deck && r.top === undefined && this.bindings.pieceRoofPlane ? this.bindings.pieceRoofPlane(pvx, pvy, r.level) : undefined;
      const rl = plane === undefined ? undefined : roofClipLine(pv.u, pv.v, plane, lift, hh, hw, (du, dv) => { const w = fromView(pv.u + du, pv.v + dv, q); return this.bindings.pieceRoofPlane!(w.x, w.y, r.level) !== undefined; });
      const roofClip: [number, number][] | undefined = rl && [...[-256, ...(rl.apex ? [rl.c] : []), 256].map((x): [number, number] => [x, -(rl.h0 + roofClipAt(rl, x, hh, hw))]), [256, 512], [-256, 512]];
      // ADR-417: indoor cutaway + front occlusion (WebGL sprites.ts piece path): a piece on another level inside the
      // cutaway region is hidden outright; a roof / upper floor / front enclosure wall in the region fades to the
      // cutaway alpha; any other tall piece in front of the focus whose art rect overlaps it fades like a sprite
      // occluder (smoothed, toward the style alpha). Flat decks never occlude.
      const inCut = !!this.cut && this.footprintHits(this.cut, r.ax, r.ay, r.fw, r.fh);
      if (pieceHiddenByStory(inCut, r.level, this.cutPlayerLevel)) continue;
      let drawnDef; try { drawnDef = reg.sprite(spk.sid); } catch { drawnDef = undefined; }
      const enclosure = isEnclosurePieceKey(drawnDef?.building?.piece ?? drawnDef?.key ?? "");
      const cutaway = pieceShouldCutaway(inCut, r.level, this.cutPlayerLevel, r.roof, enclosure, ar, vr.x + vr.y + vr.w + vr.h, this.cutFocusFront);
      const pscale = this.bindings.pieceScale?.(r.e) ?? 1;
      let alpha = cutaway ? DEFAULT_STYLE.cutawayAlpha : 1;
      if (!cutaway && !r.deck && !(r.rot & ROT_NO_OCCLUDE) && occ) {
        const front = vr.x + vr.w + vr.y + vr.h - 2 + 1.95 + r.z * zf;
        const rect: [number, number, number, number] = [p.sx - f.anchorX * pscale, p.sx - f.anchorX * pscale + f.w * pscale, p.sy - f.anchorY * pscale, p.sy];
        alpha = this.occAlpha(world, r.e, occ, front > occ.fk + 0.05, rect, f.anchorY * pscale, 0, false, DEFAULT_STYLE.occlusion.pieceAlpha); // ADR-635: pieces fade toward pieceAlpha
      }
      out.push({ e: r.e, sx: p.sx, sy: p.sy, depth: r.level * LEVEL_DEPTH + (r.deck ? DECK_DEPTH : 0) + isoD, ord: pieceOrder(r.level, r.layer, vr.x, vr.y) * 2 + (r.ghost ? 1 : 0) + r.ordFrac, img, f,
        clip: mask ? deckClipPolygon(vr.w, vr.h, mask, r.top!, hw, hh) : roofClip, seams: mask ? deckSeamPatches(vr.w, vr.h, mask, r.top!, hw, hh) : undefined, ghost: r.ghost, hearth: fire === 2 && !r.ghost && r.dmg === 0, scale: pscale, alpha });
    }
    { const t = this.cover; this.cover = this.coverNext; this.coverNext = t; } // ADR-417: this frame's cover is next frame's cutaway input (WebGL: swap at end of prepare)
    return out;
  }
  private hearthBuf: HearthParticle[] = [];
  /** ADR-218: stateless embers (additive) + smoke puffs over a lit hearth (Canvas2D has no particle layer). */
  private drawHearth(sx: number, sy: number, time: number, seed: number, s: number, ox: number, oy: number, sc = 1): void {
    const g = this.ctx; const ps = hearthParticles(time, seed, 9, DEFAULT_ISO.tileW * sc, this.hearthBuf);
    g.save(); g.translate(snapPx(sx, s, ox), snapPx(sy, s, oy));
    for (const p of ps) {
      if (p.alpha <= 0.01) continue;
      g.globalCompositeOperation = p.ember ? "lighter" : "source-over"; g.globalAlpha = Math.min(1, p.alpha);
      g.fillStyle = p.ember ? "rgb(255,170,60)" : "rgb(120,116,110)";
      g.beginPath(); g.arc(p.dx, p.dy, p.size, 0, Math.PI * 2); g.fill(); this.stats.drawCalls++;
    }
    g.restore();
  }
  private drawPiece(pc: C2DPiece, s: number, ox: number, oy: number): void {
    const g = this.ctx; const f = pc.f; g.save(); g.translate(snapPx(pc.sx, s, ox), snapPx(pc.sy, s, oy));
    if (pc.clip) { g.beginPath(); pc.clip.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.clip(); }
    g.globalAlpha = pc.alpha * (pc.ghost ? 0.6 : 1); // ADR-417: cutaway alpha (0.10) x ghost alpha
    if (pc.scale !== 1) g.scale(pc.scale, pc.scale); // ADR-227: about the pivot
    if (f.flipX) g.scale(-1, 1);
    g.drawImage(pc.img, f.x, f.y, f.w, f.h, -f.anchorX, -f.anchorY, f.w, f.h); g.restore(); this.stats.sprites++; this.stats.drawCalls++;
    if (pc.seams) for (const sp of pc.seams) { // ADR-210 connected top: closed-side border bands repainted from the interior
      g.save(); g.translate(snapPx(pc.sx, s, ox), snapPx(pc.sy, s, oy));
      g.beginPath(); sp.poly.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.clip();
      g.globalAlpha = pc.alpha * (pc.ghost ? 0.6 : 1); // ADR-417: cutaway alpha (0.10) x ghost alpha
      g.translate(-sp.dx, -sp.dy); if (f.flipX) g.scale(-1, 1);
      g.drawImage(pc.img, f.x, f.y, f.w, f.h, -f.anchorX, -f.anchorY, f.w, f.h); g.restore(); this.stats.drawCalls++;
    }
  }

  completeFrames = 0;
  /** ADR-643: Canvas2D draws tiles directly every frame (no terrain mesh queue, no atlas settle
   *  hold), so nothing is ever pending here — a completed frame is a finished frame. */
  viewRenderPending(): { terrain: number; settling: boolean } { return { terrain: 0, settling: false }; }
  render(world: World, alpha: number): void {
    const g = this.ctx, cam = this.camera, s = cam.scale; const stats = (this.stats = newStats());
    const nowMs = performance.now(); if (this.clockAt >= 0) this.clock += Math.min(0.1, (nowMs - this.clockAt) / 1000) * (this.timeScale > 0 ? Math.min(1, this.timeScale) : 1); this.clockAt = nowMs; const time = this.clock; const wr = readWeather(world), wt = weatherTargetsAt(wr.kind, wr.intensity, this.precipTempC); // ADR-115: same curve + weather dimming as WebGL2 (no smoothing state: cheap); ADR-867: precip type follows the player's local temperature
    const day = undergroundInto(applySkyEvents(dimForWeather(computeDayLighting(readDayFraction(world), readDayNumber(world)), { overcast: Math.max(wt.rain, fogLightingLevel(wt), wt.snow * 0.7), storm: wt.storm }), readDayNumber(world) + readDayFraction(world)), this.underground); // ADR-263; ADR-721 sky events
    this.sv = seasonVisual(world); this.seasonBuilds = 0; // ADR-239
    this.syncGrazedBinding(world); // ADR-256
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = "source-over"; g.globalAlpha = 1;
    g.fillStyle = rgb(day.sky); g.fillRect(0, 0, this.w, this.h);
    const ox = Math.round(this.w / 2 - cam.x * s), oy = Math.round(this.h / 2 - cam.y * s); g.setTransform(s, 0, 0, s, ox, oy); g.imageSmoothingEnabled = s < 1; // ADR-197: whole-pixel camera origin
    const iso = this.camera.iso; const tw = iso.tileW, th = iso.tileH; const vq = (iso.view ?? 0) & 3, vFace = vq * (Math.PI / 2);
    // terrain: diamonds around the camera
    const tm = this.tilemap; const c = cam.cssToWorld(cam.viewW / cam.dpr / 2, cam.viewH / cam.dpr / 2);
    const R = Math.ceil(Math.max(this.w, this.h) / (s * th)) + 2;
    if (tm) this.drawWater(tm, Math.floor(c.x) - R, Math.floor(c.y) - R, 2 * R + 1); // ADR-184: smooth gradient under the land diamonds
    if (tm && !(this.registry && this.drawGroundArt(tm, this.registry, Math.floor(c.x), Math.floor(c.y), R, s, ox, oy, stats))) {
      const vc = toView(Math.floor(c.x), Math.floor(c.y), vq);
      this.flatTiles(tm, vc.u - R, vc.v - R, 2 * R, stats, vq);
    }
    if (tm) this.drawWaterfallArt(tm, Math.floor(c.x) - R, Math.floor(c.y) - R, 2 * R + 1, time); // ADR-389: art hook after ground (no-op without frames)
    if (tm) this.drawDrainArt(tm, Math.floor(c.x) - R, Math.floor(c.y) - R, 2 * R + 1, time); // ADR-744
    // sprites: gather, sort by iso depth (screen y of the foot), draw
    const wEnv = readWind(world); const wSpd = wEnv.speed > 0 ? wEnv.speed : DEFAULT_STYLE.wind.defaultSpeed * (1 + 3 * wt.wind); const wAng = wEnv.speed > 0 ? wEnv.dir : DEFAULT_STYLE.wind.defaultDir;
    const swFrame = projectWindToScreen(wAng, wSpd, DEFAULT_STYLE.wind.refSpeed, vq, iso.tileH / Math.max(1, iso.tileW), this.screenWind);
    const sWindFrame = seasonWindProfile(this.sv, wt.storm);
    const gustFrame = windGustFactor(time, wt.storm, Math.max(wt.wind, swFrame.strength));
    this.windDirPair[0] = swFrame.sx; this.windDirPair[1] = swFrame.sy;
    this.weatherWindStr = Math.max(wt.wind, swFrame.strength) * gustFrame;
    const reg = this.registry; const items: { e: Entity; sx: number; sy: number; depth: number; ord: number; front: boolean; pc?: C2DPiece; wx?: number; wy?: number }[] = [];
    this.updateCutaway(world); // ADR-417: indoor cutaway region from last frame's cover (also sets indoor)
    const occ = this.occContext(world, reg, time); // ADR-417: focus occlusion context for this frame
    const zf = isoZDepthFactor(iso); // ADR-417: continuous depth key (WebGL: key = u + v + z * zFactor)
    if (reg && world.isRegistered(Sprite)) for (const e of world.query([Transform, Sprite])) {
      const cur = world.get(e, Transform)!; const prev = world.get(e, PrevTransform) ?? cur;
      const x = prev.x + (cur.x - prev.x) * alpha, y = prev.y + (cur.y - prev.y) * alpha, z = prev.z + (cur.z - prev.z) * alpha;
      const p = worldToScreen(x, y, z, iso); const flat = (world.get(e, Sprite)!.flags & SpriteFlag.Flat) !== 0;
      const lvl = z >= FLOOR_Z - 1e-6 ? terrainZToFloor(z, 0) : 0;
      // ADR-417: other-story sprites under the cutaway roof stay hidden (WebGL hideOtherStory in prepare)
      if (this.cut && e !== this.focus && lvl !== this.cutPlayerLevel && this.cut.has(tileKey(Math.floor(x), Math.floor(y)))) continue;
      const bed = this.bindings.bedFit?.(e) ? BED_SORT_EPS : 0; // ADR-244 (c): a lying sleeper sorts just after its bed (as WebGL)
      const vp = vq ? toView(x, y, vq) : null; // ADR-253: depth along the view axes
      items.push({ e, sx: p.sx, sy: p.sy, depth: lvl * LEVEL_DEPTH + flatSortDepth(vp ? vp.u + vp.v : x + y, flat) + bed, ord: 1e15 + e, front: !!occ && (vp ? vp.u + vp.v : x + y) + z * zf > occ.fk + 0.05, wx: x, wy: y });
    }
    if (reg) for (const pc of this.gatherPieces(world, reg)) items.push({ e: pc.e, sx: pc.sx, sy: pc.sy, depth: pc.depth, ord: pc.ord, front: false, pc });
    items.sort((a, b) => (a.depth - b.depth) || (a.ord - b.ord)); // ADR-197: total order (no equal-key coin flips) // Flat ground decals (roads) first: always under feet and entities
    const an = this.bindings.animState; const tick = world.tick;
    // ADR-525 (c): one merged window-glass rect per vehicle (iso-px), drawn once in depth order (ADR-528:
    // flushed inside the loop once its riders are drawn) so the tint never stacks per rider. Riders without
    // a window outline (open seats) keep the rider-width glass inline.
    // ADR-527 (1): each entry also carries the roofline (absolute endpoints, from the first rider — the line is
    // the same from every rider: all cabin seats of a def share one z, and the v-dependence cancels), so the
    // merged rect's top can be clamped to it at draw time and the glass never rises above the roof.
    // ADR-528: the merged glass must draw in depth order, not after the whole loop — a pedestrian in front of
    // a window was tinted by the post-loop flush. The per-vehicle depth is precomputed here (the max item depth
    // over the vehicle's riders with a visible glass band — the same gate the loop uses), because the rect is
    // not complete until every rider is drawn and the loop cannot know the last rider until it has passed them.
    // Items are sorted by depth, so once the loop reaches an item deeper than a vehicle's glass depth, every
    // rider of that vehicle has been drawn and its rect is complete.
    const glassDepth = new Map<number, number>();
    for (const it of items) {
      if (it.pc) continue;
      const sp = world.get(it.e, Sprite)!; if (sp.scale > 0 && sp.scale < 0.01) continue;
      const rw = this.bindings.riderWindow?.(it.e);
      if (!rw?.glass || !riderWindowBand(rw, sp.scale || 1)) continue;
      glassDepth.set(rw.glass.vehicle, Math.max(glassDepth.get(rw.glass.vehicle) ?? -Infinity, it.depth));
    }
    const vehicleGlass = new Map<number, { x0: number; y0: number; x1: number; y1: number; roof: { x0: number; y0: number; x1: number; y1: number } | undefined }>();
    const recordGlass = (glass: { lo: number; hi: number; vehicle: number; roof?: { x0: number; y0: number; x1: number; y1: number } }, px: number, py: number, b: { y: number; h: number }, kk: number): void => {
      const r = { x0: px + glass.lo * kk, x1: px + glass.hi * kk, y0: py + b.y, y1: py + b.y + b.h,
        roof: glass.roof ? { x0: px + glass.roof.x0 * kk, y0: py - glass.roof.y0 * kk, x1: px + glass.roof.x1 * kk, y1: py - glass.roof.y1 * kk } : undefined };
      const m = vehicleGlass.get(glass.vehicle);
      if (m) { m.x0 = Math.min(m.x0, r.x0); m.x1 = Math.max(m.x1, r.x1); m.y0 = Math.min(m.y0, r.y0); m.y1 = Math.max(m.y1, r.y1); if (!m.roof) m.roof = r.roof; }
      else vehicleGlass.set(glass.vehicle, r);
    };
    /** Draw (and drop) every merged glass rect whose vehicle's riders are all drawn — its precomputed depth
     * below `upto` — in depth order. Called before each item deeper than the glass, and once after the loop
     * for the deepest glass. */
    const flushGlass = (upto: number): void => {
      if (!vehicleGlass.size) return;
      const due = [...vehicleGlass.keys()].filter((v) => (glassDepth.get(v) ?? Infinity) < upto)
        .sort((a, b) => (glassDepth.get(a) ?? 0) - (glassDepth.get(b) ?? 0));
      for (const v of due) {
        const r = vehicleGlass.get(v)!;
        const clamped = clampGlassRectToRoofline(r, r.roof);
        if (clamped) drawWindowGlass(g, clamped);
        vehicleGlass.delete(v);
      }
    };
    for (const it of items) {
      if (vehicleGlass.size) flushGlass(it.depth);
      if (it.pc) { this.drawPiece(it.pc, s, ox, oy); if (it.pc.hearth) this.drawHearth(it.pc.sx, it.pc.sy, time, entityIndex(it.e), s, ox, oy, it.pc.scale); continue; }
      const sp = world.get(it.e, Sprite)!; if (sp.scale > 0 && sp.scale < 0.01) continue;
      let anim = "idle"; let tAnim = time;
      const fa = frameAnim(sp.frameId); if (fa >= 0) { try { anim = reg!.sprite(sp.spriteId).animList[fa]?.name ?? "idle"; } catch { /* unknown sprite */ } tAnim = 0; }
      if (an && world.has(it.e, an)) { const a = world.get(it.e, an)!; const names = this.bindings.animChain?.(it.e, a.state, Math.max(0, (tick - a.startTick) / 20)) ?? STATE_ANIMS[a.state] ?? ["idle"]; /* ADR-241 per-entity chain */ let def; try { def = reg!.sprite(this.dollBodySprite(world, it.e, sp.spriteId)); } catch { def = undefined; }
        anim = names.find((n) => def?.animations.has(n)) ?? "idle"; tAnim = Math.max(0, (tick - a.startTick) / 20) * (this.bindings.animRate?.(it.e, a.state) ?? 1); }
      // ADR-218: a lit fire sprite (station bonfire) loops its flame at its own phase, with embers + smoke
      const litB = this.bindings.lit; let hearth = false;
      if (fa < 0 && !(an && world.has(it.e, an)) && litB && world.isRegistered(litB) && world.has(it.e, litB) && (world.get(it.e, litB) as { lit?: number }).lit) {
        let def; try { def = reg!.sprite(sp.spriteId); } catch { def = undefined; }
        if (def && isFireAnim(def)) { anim = "idle"; tAnim = fireAnimTime(time, entityIndex(it.e)); hearth = true; }
      }
      const facing = world.get(it.e, Transform)!.facing + vFace; const k = sp.scale || 1; // ADR-253: art facing = world facing + view
      // ADR-522: a rider in a true-scale vehicle cab shows only through the window band (beltline..roof), as WebGL2
      // (sprites.ts riderWindow binding). A band with no visible rows = no window: hidden behind the body.
      const rw = this.bindings.riderWindow?.(it.e);
      const band = riderWindowBand(rw, k);
      if (rw && !band) continue;
      // ADR-134 flinch: brief brightness flash + tilt about the foot (same bindings as WebGL's hitFlash)
      const hf = this.bindings.hitFlash?.(it.e) ?? 0; const tilt = this.bindings.hitTilt?.(it.e) ?? 0;
      const fx = (): void => { if (tilt) g.rotate(tilt); if (hf > 0) g.filter = `brightness(${(1 + 2.5 * Math.min(1, hf)).toFixed(2)})`; };
      // paper doll (same layer list + per-frame anchors as the creator's 2D preview; head layers follow the body's head anchor)
      const apB = this.bindings.appearance; const look = apB && world.has(it.e, apB.def) ? getAppearance(world, it.e) : undefined;
      // ADR-417: characters / animated actors never auto-occlude (WebGL: only an explicit Occluder opts one in)
      const isActor = !!(an && world.has(it.e, an)) || look !== undefined;
      if (look && apB) {
        let ls: PreviewLayer2D[] = []; try { ls = previewLayers2D(reg!, apB.mapLayers ? { ...apB, resolve: (a, fa, o) => apB.mapLayers!(it.e, apB.resolve(a, fa, o)) } : apB, look, 0, tAnim, this.sources, anim, facing); } catch { ls = []; }
        if (ls.length) {
          // ADR-244 (c): sleep_lie* frames put their pivot on the bed footprint centre + bedFits offset (WebGL: sprites.ts)
          const bf = anim.startsWith("sleep_lie") ? this.bindings.bedFit?.(it.e) : undefined; const bx = (bf?.x ?? 0) * k, by = (bf?.y ?? 0) * k;
          // ADR-417: an explicit Occluder on a doll fades the whole doll (rect from the body layer); actors without one reset the slot
          const body = ls.find((p) => p.layer.slot === "body");
          const bRect: [number, number, number, number] | null = body ? [it.sx + bx - body.ref.anchorX * k, it.sx + bx - body.ref.anchorX * k + body.ref.w * k, it.sy + by - body.ref.anchorY * k, it.sy + by] : null;
          const occA = this.occAlpha(world, it.e, occ, it.front, bRect, body ? body.ref.anchorY * k : 0, 0, isActor);
          // ADR-522: clip every layer to the window band, then glass over the clipped doll (same band on WebGL2)
          if (band) { g.save(); g.translate(snapPx(it.sx + bx, s, ox), snapPx(it.sy + by, s, oy)); g.beginPath(); g.rect(-RIDER_WINDOW_HALF_W, band.y, RIDER_WINDOW_HALF_W * 2, band.h); g.clip(); }
          // All-zoom crispness: magnified dolls (device px per 1x texel > 1) draw the @2x page with nearest sampling so
          // close-ups stay razor sharp; minified dolls (< 1) use high-quality smoothing for clean, halo-free silhouettes.
          const dollDev = s * k; const want2x = dollSampling(dollDev, 1).want2x;
          const prevSmooth = g.imageSmoothingEnabled;
          for (const p of ls) { const li = this.layerImage(p, want2x); if (!li) continue; const r = p.ref;
            g.save(); g.translate(snapPx(it.sx + bx, s, ox), snapPx(it.sy + by, s, oy)); fx(); if (occA < 1) g.globalAlpha = occA; if (r.flipX) g.scale(-1, 1);
            g.imageSmoothingEnabled = dollSampling(dollDev, li.ps).smooth; if (g.imageSmoothingEnabled) g.imageSmoothingQuality = "high";
            g.drawImage(li.img, li.x, li.y, r.w * li.ps, r.h * li.ps, (p.dx - r.anchorX) * k, (p.dy - r.anchorY) * k, r.w * k, r.h * k); g.restore(); stats.drawCalls++; }
          g.imageSmoothingEnabled = prevSmooth;
          if (band) { const halfW = (body ? body.ref.w : Math.max(...ls.map((p) => p.ref.w))) * k / 2 + 2; g.globalAlpha = occA; if (rw?.glass) recordGlass(rw.glass, snapPx(it.sx + bx, s, ox), snapPx(it.sy + by, s, oy), band, k); else drawRiderGlass(g, band, halfW); g.restore(); }
          if (anim.startsWith("sleep_lie")) {
            const zzzId = reg!.ids.sprites.tryId("fx_sleep_zzz");
            if (zzzId !== undefined) { try { const zf = reg!.dirFrame(zzzId, "idle", 0, tAnim); const zi = this.image(zf.atlas.key);
              if (zi) { g.save(); g.translate(snapPx(it.sx + bx + 6 * k, s, ox), snapPx(it.sy + by - 8 * k, s, oy)); if (occA < 1) g.globalAlpha = occA; g.drawImage(zi, zf.x, zf.y, zf.w, zf.h, -zf.anchorX * k, -zf.anchorY * k, zf.w * k, zf.h * k); g.restore(); stats.drawCalls++; } } catch { /* ignore */ } }
          }
          stats.sprites++; continue;
        }
      }
      const flatS = (sp.flags & SpriteFlag.Flat) !== 0; const spk = this.seasonPick(reg!, sp.spriteId, it.wx, it.wy); // ADR-239: <key>_<season> art first (ADR-747: per-tile stage)
      let f; try { f = reg!.dirFrame(spk.sid, anim, facing, tAnim); } catch { try { f = reg!.dirFrame(sp.spriteId, anim, facing, tAnim); } catch { continue; } }
      let img: CanvasImageSource | null = this.image(f.atlas.key); if (!img) continue;
      if ((vq & 1) && !spriteIsDirectional(reg!, spk.sid)) f = { ...f, flipX: !f.flipX }; // ADR-253 fallback: mirror single-facing art
      const sFl = flatS ? (spk.sid === sp.spriteId && this.sv.fall + this.sv.winter > 0.002 ? SEASON_GROUND : 0) : spk.flags; // ADR-246: seasonal roads
      if (sFl) { const sc = this.seasonFrame(img, f, sFl, entityIndex(it.e)); if (sc) { img = sc; f = { ...f, x: 0, y: 0 }; } }
      if (sp.tint && world.isRegistered(TintNeutral) && world.has(it.e, TintNeutral)) { // ADR-519: vehicle paint through the tintmask, as WebGL2
        const tn = world.get(it.e, TintNeutral)!; const ti = this.tintedPiece(img, f, sp.tint >>> 0, 0, tn); if (ti) { img = ti; f = { ...f, x: 0, y: 0 }; } }
      const dw = f.w * k, dh = f.h * k;
      const sAl = world.isRegistered(SpriteAlpha) ? world.getField(it.e, SpriteAlpha, "alpha") : undefined; // ADR-238 despawn fade
      if (sAl !== undefined && sAl <= 0.01) continue;
      // ADR-417: tall static props / explicit Occluders in front of the focus whose rect overlaps it fade (WebGL occlusion)
      const occA = this.occAlpha(world, it.e, occ, it.front, [it.sx - f.anchorX * k, it.sx - f.anchorX * k + dw, it.sy - f.anchorY * k, it.sy], f.anchorY * k, sp.flags, isActor);
      g.save(); g.translate(snapPx(it.sx, s, ox), snapPx(it.sy, s, oy)); fx();
      if (!flatS && !isActor && !band && f.anchorY > 4) {
        let spDef; try { spDef = reg!.sprite(sp.spriteId); } catch { spDef = undefined; }
        const swP = spDef ? (spDef.sway ?? defaultSwayForKey(spDef.key)) : undefined;
        if (swP || (sp.flags & SpriteFlag.Sway) !== 0) {
          const amp = swP ? swP.amp : 3.5; const freq = (swP ? swP.freq : 1.0) * sWindFrame.freqMul;
          const seed = (entityIndex(it.e) * 0.618034) % 1;
          const wave = 0.65 + 0.35 * Math.sin(time * freq * 6.283 + seed * 6.283);
          const eff = Math.min(1.8, swFrame.strength * sWindFrame.ampMul * gustFrame);
          const shearX = -(swFrame.sx * eff * amp * wave) / Math.max(12, f.anchorY);
          const scaleY = 1 + (swFrame.sy * 0.14 * eff * amp * wave) / Math.max(16, f.anchorY);
          if (Math.abs(shearX) > 1e-4 || Math.abs(scaleY - 1) > 1e-4) g.transform(1, 0, shearX, scaleY, 0, 0);
        }
      }
      if (f.flipX) g.scale(-1, 1); if (sAl !== undefined || occA < 1) g.globalAlpha = Math.min(1, sAl ?? 1) * occA;
      if (band) { g.beginPath(); g.rect(-RIDER_WINDOW_HALF_W, band.y, RIDER_WINDOW_HALF_W * 2, band.h); g.clip(); } // ADR-522: window band
      g.drawImage(img, f.x, f.y, f.w, f.h, -f.anchorX * k, -f.anchorY * k, dw, dh);
      if (band) { if (rw?.glass) recordGlass(rw.glass, snapPx(it.sx, s, ox), snapPx(it.sy, s, oy), band, k); else drawRiderGlass(g, band, f.w * k / 2 + 2); } // ADR-522: glass over the clipped rider; ADR-525 (c): window glass is merged and drawn once after the loop
      g.restore(); stats.sprites++; stats.drawCalls++;
      if (hearth) this.drawHearth(it.sx, it.sy, time, entityIndex(it.e), s, ox, oy, k);
    }
    // ADR-525 (c): window glass, once per vehicle over all its riders (the merged rects are the windows' own
    // outlines, so the tint never stacks per rider and the sheen stripe stays on the glass).
    // ADR-527 (1): the merged rect's top is clamped to the roofline first — the glass never draws above the
    // roof (the RV's rear roof is higher than its front cab roof, so the unclamped union overhung ~7 px).
    // A rect the clamp empties draws nothing (the window is entirely above its own roofline).
    // ADR-528: most glass already flushed inside the loop, in depth order; this is the tail for the deepest glass.
    flushGlass(Infinity);
    // ADR-246: weather sprites (same spawner as WebGL2, half the rate), over the scene and under the lightmap
    if (reg) this.drawWeatherFx(world, reg, wr.kind, wt, day.daylight, time, s, ox, oy, stats);
    this.drawPrecip(sleetBlendLevels(wt, this.precipTempC, wr.kind), time, stats); // ADR-628: the fallback's own rain / snow / fog (was: no precipitation at all)
    // ADR-216: real lightmap (ambient + additive iso light ellipses) multiplied onto the scene, like the WebGL LightPass
    g.setTransform(1, 0, 0, 1, 0, 0);
    const a = day.ambient;
    if (a[0] + a[1] + a[2] < 2.9) {
      const lights: C2DLight[] = [];
      if (this.settings.lights && world.isRegistered(LightSource)) for (const e of world.query([Transform, LightSource])) {
        const L = world.get(e, LightSource)!; if (!(L.intensity > 0) || !(L.radius > 0)) continue; const t = world.get(e, Transform)!; const p = worldToScreen(t.x, t.y, t.z, iso);
        const light: C2DLight = { sx: p.sx, sy: p.sy, r: lightRadiusPx(L.radius, tw), color: [L.r, L.g, L.b], intensity: L.intensity, flicker: L.flicker };
        if (this.occlusion && L.radius <= LIGHT_MAX_RADIUS) {
          // ADR-650: occlude by the light's visibility flood, banded to the focus floor
          // (the cutaway's player level) exactly like the WebGL LightPass
          const tx = Math.floor(t.x), ty = Math.floor(t.y);
          const level = terrainZToFloor(t.z, this.groundZAt(tx, ty));
          const cache = (this.occCache ??= new LightVisibilityCache(this.occlusion));
          const flood = cache.floodFor(entityIndex(e), tx, ty, level, L.radius);
          const focus = this.cutPlayerLevel;
          let columnOpen = 1;
          for (let l = Math.min(level, focus); l < Math.max(level, focus); l++) columnOpen *= this.occlusion.verticalPassageAt(tx, ty, l);
          if (level === focus || columnOpen > 0.02) {
            const vq = (iso.view ?? 0) & 3, vc = VIEW_COS[vq]!, vs = VIEW_SIN[vq]!, hw = tw / 2, hh = iso.tileH / 2;
            light.occ = { flood, fracX: t.x - tx, fracY: t.y - ty, a: (vc - vs) * hw, b: (vc + vs) * hh, c: (-vs - vc) * hw, d: (-vs + vc) * hh };
            lights.push(light);
          }
          if (level !== focus) {
            const spill = floodSpill(flood, focus);
            if (spill) {
              const remR = L.radius - spill.dist;
              if (remR > 0.75) {
                const sp = worldToScreen(spill.x + 0.5, spill.y + 0.5, floorToTerrainZ(focus, this.groundZAt(spill.x, spill.y)), iso);
                lights.push({ sx: sp.sx, sy: sp.sy, r: lightRadiusPx(remR, tw), color: light.color, intensity: L.intensity * spill.vis, flicker: L.flicker * 0.5 });
              }
            }
          }
          continue;
        }
        lights.push(light);
      }
      stats.lights = lights.length;
      this.lightmap.apply(g, this.w, this.h, { s, ox: this.w / 2 - cam.x * s, oy: this.h / 2 - cam.y * s }, a, C2D_DAYLIGHT_LIGHT_SCALE + (1 - C2D_DAYLIGHT_LIGHT_SCALE) * day.glow, time, lights);
    }
    g.globalCompositeOperation = "source-over";
    this.completeFrames++;
  }
}
const FLOOR_Z = floorToTerrainZ(1, 0);
/** ADR-246 Canvas2D gt blocks: B x B tiles per cached canvas (cell 68x52, centre at frame px 34, 18). */
export const GT_BLOCK = 8; const GT_OX = (GT_BLOCK - 1) * 32 + 34, GT_OY = 18;
const GT_W = (2 * GT_BLOCK - 2) * 32 + 68, GT_H = (2 * GT_BLOCK - 2) * 16 + 52; const GT_BUILDS_PER_FRAME = 4;
const C2D_DAYLIGHT_LIGHT_SCALE = DEFAULT_STYLE.daylightLightScale;
/** Painter layers: everything on floor N draws after floor N-1; decks draw below the uprights of their own floor. */
const LEVEL_DEPTH = 1e6, DECK_DEPTH = -5e5;
/**
 * ADR-230: the WebGL2 two-tone tintmask multiply on the CPU: rgb *= mix(1, primary, mask.r) * mix(1, secondary || primary, mask.g).
 * primary / secondary are RGBA8 (0xRRGGBBAA, as Sprite.tint / pieceTints); secondary 0 = reuse the primary.
 */
export function tintPiecePixels(px: Uint8ClampedArray, mask: Uint8ClampedArray, primary: number, secondary: number): void {
  const p = [(primary >>> 24) & 255, (primary >>> 16) & 255, (primary >>> 8) & 255].map((v) => v / 255) as [number, number, number];
  const s2 = secondary >>> 8 ? secondary : primary; const q = [(s2 >>> 24) & 255, (s2 >>> 16) & 255, (s2 >>> 8) & 255].map((v) => v / 255) as [number, number, number];
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] === 0) continue; const mr = mask[i]! / 255, mg = mask[i + 1]! / 255; if (mr === 0 && mg === 0) continue;
    for (let c = 0; c < 3; c++) px[i + c] = px[i + c]! * (1 + (p[c]! - 1) * mr) * (1 + (q[c]! - 1) * mg);
  }
}
/**
 * ADR-519: Art's paint contract on the CPU (WebGL2: writePaint): rgb *= mix(1, tint / neutral, strength * mask.r).
 * Only the mask's R channel paints (vehicle masks are greyscale, so G must not tint a second time).
 */
export function tintPaintPixels(px: Uint8ClampedArray, mask: Uint8ClampedArray, tint: number, neutral: number, strength: number): void {
  const n = neutral > 0 ? neutral : 1; const p = [(tint >>> 24) & 255, (tint >>> 16) & 255, (tint >>> 8) & 255].map((v) => v / 255 / n) as [number, number, number];
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] === 0) continue; const m = (mask[i]! / 255) * strength; if (m <= 0) continue;
    for (let c = 0; c < 3; c++) px[i + c] = px[i + c]! * (1 + (p[c]! - 1) * m);
  }
}
interface C2DPiece { e: Entity; sx: number; sy: number; depth: number; ord: number; img: CanvasImageSource; f: { x: number; y: number; w: number; h: number; anchorX: number; anchorY: number; flipX?: boolean }; clip: [number, number][] | undefined; seams?: { poly: [number, number][]; dx: number; dy: number }[] | undefined; ghost: boolean; hearth?: boolean; scale: number; /** ADR-417: cutaway / occlusion alpha (1 = opaque, 0.10 = cut away). */ alpha: number }
const rgb = (c: readonly number[]): string => `rgb(${Math.round(Math.min(1, c[0]!) * 255)},${Math.round(Math.min(1, c[1]!) * 255)},${Math.round(Math.min(1, c[2]!) * 255)})`;

/** Canvas2D sort key: Flat ground decals (roads, ADR-119) draw in a layer below every upright sprite, in iso order. */
export const flatSortDepth = (isoDepth: number, flat: boolean): number => (flat ? isoDepth - 1e7 : isoDepth);
