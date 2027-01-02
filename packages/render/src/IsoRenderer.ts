import { updateSnowDepth } from "./snowDepth.js";
import { WildfireTileTracker } from "./forestFire.js";
import { reportRenderError } from "./report.js";
/**
 * IsoRenderer: WebGL2 2.5D isometric renderer. Read-only consumer of the ECS World.
 *
 * Per frame, render(world, alpha):
 *   0. prep (CPU)  sync terrain chunk meshes; gather/interpolate/resolve/cull/sort sprites; rebuild
 *                  dirty static build-piece chunks; gather lights
 *   1. scene pass  -> sceneFBO [color, emissive] + depth24
 *        a. terrain chunks              (opaque, depth write; 1 draw / visible chunk)
 *        b. static build-piece chunks   (cached instances, alpha-tested, depth write; 1 draw / visible chunk)
 *        c. shadows                     (blob or projected; instanced, blended, depth test only; 1 draw)
 *        d. dynamic sprites             (sorted back-to-front, alpha-tested, per-vertex depth; 1 draw)
 *   2. light pass  -> half-res lightmap: clear to ambient(time of day) + additive point lights (1 draw)
 *   3. composite   -> canvas: scene x light (emissive bypass), banding/night floor, fog, grading (1 draw)
 *   4. weather     -> canvas: instanced rain streaks, splashes, snow (<= 3 draws)
 */
import { buildSceneTarget, type SceneDepth } from "./gl/sceneTarget.js";
import { formatSceneDiag, type SceneDiag } from "./sceneDiag.js";
import { AssetManager, entityIndex, Transform, sxParticleRates, sxChanging, type World } from "@engine/core";
import { computeSun, newSunState, type SunState } from "./sun.js";
import { DEFAULT_ISO, screenToWorld, terrainZToFloor, tileToChunk, toView, type BuildingGrid, type ChunkedSpatialIndex, type IsoConfig, type TileMap , type MicroBiomeSample } from "@engine/world";
import { IsoCamera, type Rect } from "./camera.js";
import { BloomPass } from "./bloom.js";
import { lightningStrikeAnim } from "./frame-select.js";
import { TileTerrain } from "./terrainTiles.js";
import { GrazedTiles } from "./grazedTiles.js";
import { tileHeight } from "./tilemap.js";
import { parseGradingKeyframes, sampleKeyframes, lutSizeFromImage, type GradingKeyframe } from "./grading.js";
import { DEFAULT_EMITTER_KINDS, type EmitterVisual } from "./lighting.js";
import { loadRenderTuning } from "./style.js";
import type { SurfaceProvider } from "./tilemap.js";
import type { CompositeFrameArgs, CompositeParams, LutBinding } from "./composite.js";
import { AtlasManager, type PaletteEncoder } from "./assets/atlasManager.js";
import { BuildingTierStreamer } from "./assets/buildingTiers.js";
import { basisTranscoder, setKtx2Transcoder } from "./assets/ktx2.js";
import { TilemapRenderer } from "./tilemap.js";
import { waterfallArtResident } from "./waterfallTiles.js";
import { SpriteBatch, type GameplayBindings } from "./sprites.js";
import type { AtlasGl } from "./assets/atlasGl.js";
import type { SpriteFrameArgs } from "./webgpu/spritePass.js";
import type { LightPassArgs } from "./webgpu/lightPass.js";
import type { TerrainFrameArgs } from "./webgpu/terrainParity.js";
import { LightPass } from "./lighting.js";
import type { LightOcclusionProvider } from "./lightOcclusion.js";
import { CompositePass, cloudShadowAlpha } from "./composite.js";
import { SHEET_LIGHTNING_FLASH, WeatherPass, WeatherState, sheetLightningInterval, visibilityFromWeather, fogDensityLevel, fogTierLevel, fogLightingLevel, weatherDraws, weatherTargetsAt, sleetBlendLevels, type WeatherDraw } from "./weather.js";
import { WIND_SEASON_NAMES, createScreenWind, projectWindToScreen, seasonWindProfile, windGustFactor } from "./wind.js";
import type { WeatherFrame } from "./webgpu/postPass.js";
import { applySkyEvents, computeDayLighting, dimWeatherInto, newDayLighting, undergroundInto, type DayLighting } from "./timeOfDay.js";
import { isoZDepthFactor } from "./depth.js";
import { assertFramebuffer, createTexture, newStats, PhaseTimer, RenderGLError, setFragmentMediump, type FrameStats } from "./gl/util.js";
import { clampDrawingBuffer, detectCapabilities, parseGlFlags, type GlFlag, type RenderCapabilities, type RenderError } from "./gl/capabilities.js";
import { RENDER_COMPONENTS } from "./components.js";
import { DEFAULT_STYLE, mergeStyle, type StyleConfig, type StylePatch } from "./style.js";
import { readDayFraction, readDayNumber, readWeather, readWind } from "./env.js";
import { WeatherFx, fireflyHabitat, butterflyHabitat, dragonflyHabitat } from "./weatherFx.js";
import { LightSource } from "./components.js";
import { seasonVisual } from "./season.js";
import type { TransformSource } from "./transformSource.js";
import { VfxLayer } from "./vfx.js";
import { BurningFx, HearthFx } from "./burning.js";
import { ChimneySmoke } from "./building/chimney.js";
import type { Renderer } from "./types.js";
import { atlasPageScaleForPreset, loadPreset, parsePreset, QualityController, QUALITY_TIERS, type QualityPreset } from "./quality.js";
import { benchAdjust, deviceSignature, rememberLevel, startLevel } from "./deviceTier.js";
import { BlankWatchdog, FallbackLadder, FallbackStep, FALLBACK_STEP_NAMES } from "./gl/fallback.js";
import { AsyncReadback } from "./gl/readback.js";
import { fboStatusName, formatDiagReport, glErrorName, isEmptyScene, newDiag, parseDiagFlag, SAMPLE_POINTS, type DiagReadback, type RenderDiag, type Rgba } from "./gl/diag.js";

export interface IsoRendererOptions {
  iso?: IsoConfig;
  /** Terrain to draw (TileMap or a streaming ChunkManager). */
  tilemap?: TileMap;
  /** Shared ref-counted asset cache (core). A private one is created if omitted. */
  assets?: AssetManager;
  /** ADR-649: palette page encoder for the atlas manager (the client injects a worker-pool
   *  encoder; omitted = the manager's inline main-thread encoder). */
  paletteEncoder?: PaletteEncoder;
  /** ADR-650: light-travel occlusion provider for the light pass (the client builds one
   *  from its building replica; omitted = lights render unoccluded, as before). */
  lightOcclusion?: LightOcclusionProvider;
  /** Texture-array layer size for atlases (2048 default, 4096 on desktop). */
  atlasLayerSize?: number;
  /** Sim tick rate, for AnimState timing (default 20). */
  tickHz?: number;
  /** Keep the drawing buffer (needed for toDataURL/readPixels screenshots). */
  preserveDrawingBuffer?: boolean;
  /** Transparent canvas (premultiplied alpha): clears to (0,0,0,0) and composites with the scene's coverage alpha, so
   *  page content behind the canvas (e.g. the panel behind the creator preview) shows through. Default false (opaque, sky clear). */
  transparent?: boolean;
  style?: StylePatch;
  /** Building sprite pivot convention: footprint centre (default; art guide + @engine/assets sample) or front-most corner. */
  pieceAnchor?: "center" | "front";
  /** Forced fallbacks for testing ("lowend" = all). Default: parsed from `?gl=` in location.search. */
  gl?: GlFlag[];
  /** Runtime render errors (context loss, OOM). Construction errors are thrown as RenderGLError (`.info`). */
  onError?: (e: RenderError) => void;
  /** `?diag=1` diagnostics (frame-1/60 readbacks, per-pass errors, diagReport()). Default: parsed from location.search. */
  diag?: boolean;
  /** ADR-655 (dev parity harness only): wrap the atlas storage seam (e.g. a GL + WebGPU tee). Omitted = the GL context itself. */
  atlasGl?: (gl: WebGL2RenderingContext) => AtlasGl;
  /** ADR-657 (WebGpuRenderer only): draw with this context instead of acquiring WebGL2 from the canvas. */
  glContext?: WebGL2RenderingContext;
  /** ADR-657 (WebGpuRenderer only): capabilities decided elsewhere (the GL probe + the WebGPU device). */
  capabilities?: RenderCapabilities;
  /** ADR-657 (WebGpuRenderer only): the backend that encodes the frame from its CPU halves. */
  frameSink?: FrameSink;
}

/** ADR-657: a second backend fed by IsoRenderer.render() — the GL submit's CPU halves, in frame order. */
export interface FrameSink {
  /** Scene targets cleared to `clear` (colour) / 0 (emissive) / 1 (depth). */
  sceneBegin(clear: ArrayLike<number>, w: number, h: number): void;
  terrain(terrain: TilemapRenderer, a: TerrainFrameArgs): void;
  sprites(sprites: SpriteBatch, f: SpriteFrameArgs): void;
  lights(lights: LightPass, a: LightPassArgs): void;
  bloom(radiusPx: number): void;
  composite(f: CompositeFrameArgs): void;
  weather(f: WeatherFrame, draws: readonly WeatherDraw[]): void;
  /** Submit; false = nothing reached the screen (the frame must not count as complete). */
  end(): boolean;
}

export interface RenderSettings { lights: boolean; shadows: boolean; weather: boolean; fog: boolean }

/** ADR-115: weight of Art's daynight_grading ambient vs the DAY_CURVE ambient. */
const GRADING_AMBIENT_MIX = 0.35;
/** ADR-848: frames the camera must hold still (standing / paused / a menu open) before the first watchdog readback counts the moment as quiet. */
const QUIET_FRAMES = 30;
/** Longest an atlas rebuild may hold the last frame before drawing resumes regardless (ms).
 *  ADR-797: raised from 1500 to a pathological bound only. AtlasManager.settling is asserted from
 *  the layout swap until the rebuild's restore step completes, so the hold already tracks the
 *  restore — the cap's only job is to free the frame if a restore ever wedges; at 1500 ms it cut
 *  slow-but-healthy phone restores short and let drawing resume into half-restored art. */
export const SETTLE_HOLD_MS = 4000;
/** Holds drawing while the atlas settles after a rebuild, at most SETTLE_HOLD_MS per rebuild. */
export class SettleHold { private since = -1; hold(settling: boolean, now: number): boolean { if (!settling) { this.since = -1; return false; } if (this.since < 0) this.since = now; return now - this.since < SETTLE_HOLD_MS; } }
/** Atlas texel footprint (device px per texel) for tiering: zoom x device DPR, independent of the quality tier's resScale,
 *  so an adaptive-quality step never changes wear scale / mip range and never triggers an atlas re-tier. */
export function atlasFootprint(zoom: number, deviceDpr: number): number { return zoom * deviceDpr; }
export class IsoRenderer implements Renderer {
  /** The WebGL2 context (undefined on WebGpuRenderer: its frame runs over a null GL, see webgpu/nullGl.ts). */
  readonly gl: WebGL2RenderingContext;
  /** ADR-657: the context every internal pass draws with (the real one, or the null GL under a frame sink). */
  protected readonly glc: WebGL2RenderingContext;
  /** ADR-657: receives the frame's CPU halves for another backend (WebGpuRenderer); null = WebGL2 draws the frame. */
  protected readonly sink: FrameSink | null;
  readonly camera: IsoCamera;
  readonly iso: IsoConfig;
  readonly zFactor: number;
  readonly atlas: AtlasManager;
  /** Atlas VRAM accounting: bytes resident / reserved pool / streamed wearable pages vs capabilities.textureBudgetMB, page-ins, evictions. */
  get vram(): AtlasManager["vramStats"] { return this.atlas.vramStats; }
  /** Device capabilities and every fallback chosen (formats, precision, limits, DPR cap, texture budget). */
  readonly capabilities: RenderCapabilities;
  /** Runtime errors for the client overlay: context-lost / context-restored / oom. After "context-restored" recreate the renderer. */
  onError: ((e: RenderError) => void) | null = null;
  /** True between webglcontextlost and webglcontextrestored; render() is a no-op meanwhile. */
  contextLost = false;
  private onLost = (ev: Event): void => { ev.preventDefault(); this.contextLost = true; this.emit({ kind: "context-lost", message: "WebGL context lost (GPU reset or out of memory); waiting for restore" }); };
  private onRestored = (): void => { this.contextLost = false; this.w = 0; this.h = 0; this.watchVerified = false; this.watchSteadySkip = 0; this.emit({ kind: "context-restored", message: "WebGL context restored: recreate the renderer to re-upload GPU resources" }); };
  private emit(e: RenderError): void { console.warn(`[render] ${e.kind}: ${e.message}`); this.onError?.(e); }
  /** Override the sky clear colour (linear-ish 0..1 RGB), e.g. a neutral backdrop for the character preview. */
  backdrop: [number, number, number] | null = null;
  /** IsoRendererOptions.transparent (fixed at construction: it is a context attribute). */
  readonly transparent: boolean;
  readonly settings: RenderSettings = { lights: true, shadows: true, weather: true, fog: true };
  /** ADR-664: sun-cast silhouette shadows (the quality tier picks the edge quality); false = the pre-ADR-664 blob (`?sun=off`). */
  sunShadows = true;
  /** ADR-664 QA knobs (A/B measurement only; undefined = the shipped values): shadow length cap (m per m) and edge quality. */
  sunMaxLen: number | undefined = undefined; sunQ: number | undefined = undefined; /** ADR-664 `?sun=on`: keep sun shadows even when the governor would fall back to blob */ sunForce = false;
  /** ADR-664: this frame's sun (diag / tests). */
  readonly sun: SunState = newSunState();
  /** Adaptive quality: Settings preset (Auto/Low/Medium/High/Ultra, persisted; ADR-116 probe-based Auto start) + frame-time governor (Auto). */
  readonly quality = new QualityController(parsePreset(typeof location !== "undefined" ? new URLSearchParams(location.search).get("quality") : null) ?? loadPreset());
  /** Change the Settings preset (persisted to localStorage); re-lays out the backbuffer at the new resolution scale. */
  /** Camper interior pass input (VehicleView.interiors / interiorIds / interiorWall): floor -> occupants -> cutaway walls. */
  setInterior(regions: readonly import("./vehicles/interiorPass.js").InteriorRegion[], floorIds: ReadonlySet<number>, wallSprite = -1, cut = false): void {
    const s = this.sprites; s.interiorRegions = regions as never; s.interiorFloorIds = floorIds as Set<number>; s.interiorWallSprite = wallSprite; s.interiorCut = cut;
  }
  setQualityPreset(p: QualityPreset): void { this.quality.setPreset(p); this.applyQuality(); }
  private readonly settleHold = new SettleHold();
  /** Reusable per-frame scratch buffers/objects (zero-alloc render hot path). */
  private readonly zeroRgba = new Float32Array([0, 0, 0, 0]);
  private readonly oneDepth = new Float32Array([1]);
  private readonly drawBufs = [0, 0];
  private readonly smokeWindScratch = { x: 0, y: 0 };
  private readonly emitterCtxScratch: { emitter?: GameplayBindings["emitter"]; lit?: GameplayBindings["lit"]; kinds: Record<number, EmitterVisual> } = { kinds: {} };
  private readonly boundGroundZAt = (x: number, y: number): number => (this.tilemap ? tileHeight(this.tilemap, x, y) : 0);
  private readonly sunInfoScratch = { soft: 0, q: 0, interiorAlpha: 0 };
  private readonly shadowArgsScratch: { wind: number; dir: readonly [number, number]; alpha: number } = { wind: 0, dir: [0, 0], alpha: 0 };
  private readonly compOriginScratch: [number, number] = [0, 0];
  private readonly compSizeScratch: [number, number] = [0, 0];
  private readonly compCloudScratch: [number, number] = [0, 0];
  /** ADR-847: true once initial entry finishes (stampRetierClock); mid-play atlas re-tiers must never freeze live gameplay frames. */
  private livePlay = false;
  get isLivePlay(): boolean { return this.livePlay; }
  /** Frames skipped while an atlas rebuild settled (diag / tests). */
  heldFrames = 0;
  /** Presentation serial: unchanged on held, lost-context or incomplete frames. */
  completeFrames = 0;
  /** ADR-656: called right after the GL light pass (parity harness only). */
  onLightFrame: ((lights: LightPass, a: LightPassArgs) => void) | undefined = undefined;
  /** ADR-656: QA parity hook — called after the whole GL ground sequence (tiles, mesh, overlays), scene pass state live (?parity=terrain only). */
  onTerrainFrame: ((terrain: TilemapRenderer, a: TerrainFrameArgs) => void) | undefined = undefined;
  /** ADR-655 (dev parity harness only): called right after the frame's sprite draws with the prepared batch and the exact
   *  arguments the GL sprite calls received. Undefined (the default) = nothing happens. */
  onSpriteFrame: ((sprites: SpriteBatch, f: SpriteFrameArgs) => void) | undefined;
  /** ADR-657 (dev parity harness only): called right after the GL composite (default framebuffer bound, before weather)
   *  with its inputs and exact params (null = safe-mode composite). */
  onCompositeFrame: ((f: CompositeFrameArgs) => void) | undefined = undefined;
  /** ADR-643: what the current view still owes before it counts as rendered — terrain chunk builds
   *  the latest sync deferred (ADR-577 budget) and whether the atlas is mid-settle (a retier is
   *  rebuilding residency; the renderer holds its last frame and completeFrames stops meanwhile). */
  viewRenderPending(): { terrain: number; settling: boolean; retierDue?: boolean } {
    // ADR-660: retierDue — the drawn view still owes a re-tier (a sheet below x1 the next rebuild would lift); the
    // entry drain settles it behind the loading screen (settleForEntry) instead of after entry.
    return { terrain: this.tilemap ? this.terrain.syncDeferred : 0, settling: this.atlas.settling, retierDue: this.atlas.retierRunning || this.atlas.needsRetier };
  }
  /** ADR-837: temporarily override the per-frame terrain chunk build budget (e.g. Infinity behind the loading screen). */
  setTerrainSyncBudget(ms: number): number { const prev = this.terrain.syncBudgetMs; this.terrain.syncBudgetMs = ms; return prev; }
  /** ADR-660: run the pending re-tier for the view about to be entered (AtlasManager.settleForEntry) on the same
   *  re-tier clock as the periodic check; true when a rebuild ran. */
  async settleForEntry(spriteIds: Iterable<number> = []): Promise<boolean> {
    const r = await this.atlas.settleForEntry(spriteIds, this.totalFrames);
    if (r) { this.w = 0; console.info(`[render] entry re-tier: ${this.atlas.tiers.hot.length} hot x${this.atlas.tiers.hotScale}`); }
    return r;
  }
  /** ADR-797/847: stamp the atlas re-tier spacing clock at overlay-lift and mark live gameplay active (disables mid-play SettleHold).
   *  ADR-859: this is also Auto's entry-settle signal — the quality controller starts consuming frame samples here
   *  (it held them from construction, so world-entry frames never judged the device). */
  stampRetierClock(): void { this.livePlay = true; this.quality.releaseSamples(); this.atlas.stampRetierClock(this.totalFrames); }
  private prepareQuarter = false;
  private applyQuality(): void {
    // @2x pages were dead code before: setPageScale was never called, so Ultra / Full rendered
    // 1x pages into a native-DPR backbuffer -- a sharp canvas holding soft art. Wire the preset's
    // page scale here (and in the constructor, before the first setRegistry), so changing the
    // preset rebuilds the atlases at the scale it asks for. Full also lifts the atlas budget to
    // 256 MB before that rebuild, so the @2x pages do not immediately force fitBudget to halve
    // the rest of the visible art; a real OOM still halves on upload as before.
    if (this.quality.fullResolution) this.atlas.textureBudgetMB = Math.max(this.atlas.textureBudgetMB, 256);
    void this.atlas.setPageScale(atlasPageScaleForPreset(this.quality.preset)).catch((e: unknown) => reportRenderError("atlas page scale", e));
    this.resize(this.lastCss[0], this.lastCss[1], this.lastCss[2]);
  }
  readonly weatherState = new WeatherState();
  /** ADR-867 W6: the local player's air temperature (deg C), written by the client each frame
   *  (the same model the HUD gauge reads). Precipitation type follows it — see weatherTargetsAt.
   *  Undefined = fall back to the spell kind's own precipitation. */
  precipTempC: number | undefined = undefined;
  readonly vfx = new VfxLayer();
  /** ADR-246: weather sprite spawner (fx_snowflake / fx_blizzard / fx_heat_haze). */
  readonly weatherFx = new WeatherFx();
  private readonly screenWind = createScreenWind();
  private readonly windDirPair: [number, number] = [1, 0];
  /** Burning -> fire/ember/smoke VFX (keys in burning.cfg). */
  readonly burning = new BurningFx();
  /** ADR-817: per-tile wildfire ground tracker (feeds gt_ff_ground overlay pass on demand). */
  readonly wildfire = new WildfireTileTracker();
  /** ADR-218: embers + smoke over lit hearths (litPieces binding) and lit fire stations. */
  readonly hearth = new HearthFx();
  /** roof_chimney smoke attach point -> campfire_smoke particles (building/chimney.ts). */
  readonly chimneySmoke = new ChimneySmoke();
  style: StyleConfig;
  stats: FrameStats = newStats(); private prevTiles = 0; // ADR-749: last frame's ground tile count
  private prevTerrainBuilds = 0; private prevTerrainBuildMs = 0; private prevTerrainVisitBuilds = 0; // ADR-795/797: TileTerrain cumulative counters at the last frame
  /** ADR-915: GPU timer query (other-spike subdivision): the phone's other 76-128 ms with adv
   *  12-20 ms, flat heap and no longtask is main-thread idle — GPU/vsync wait. One query in
   *  flight, polled (never sync-read) at the next render; disjoint results dropped. */
  private gpuTimer: { ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }; q: WebGLQuery | null; active: boolean; ms: number | undefined } | undefined;
  /** ADR-381: per-phase render CPU (last frame, ms) — reused record, attached to stats each frame for ?diag=1. */
  readonly phaseTimer = new PhaseTimer();
  lighting: DayLighting = computeDayLighting(0.5, undefined, newDayLighting());
  /** ADR-263 (Task 36): 0..1 underground darkness around the camera focus (the client eases it from the player's depth). */
  underground = 0;
  private mixFog(a: readonly number[], b: readonly number[]): [number, number, number] { const o = this.fogScratch; o[0] = (a[0]! + b[0]!) / 2; o[1] = (a[1]! + b[1]!) / 2; o[2] = (a[2]! + b[2]!) / 2; return o; }
  private clearScratch = new Float32Array(4);
  private ambScratch: [number, number, number] = [0, 0, 0]; private fogScratch: [number, number, number] = [0, 0, 0];
  tilemap: TileMap | undefined;
  tickHz: number;
  pieceAnchor: "center" | "front";
  bindings: GameplayBindings = {};
  grid: BuildingGrid | undefined;
  spatial: { index: ChunkedSpatialIndex; activeKeys?: ReadonlySet<string> } | undefined;
  /** Chunks to draw (e.g. ChunkManager.activeKeys); undefined = all resident. */
  activeKeys: ReadonlySet<string> | undefined;
  transformSource: TransformSource | undefined;
  /** Emitter kind id -> visual (gameplay-defined ids; unknown kinds ignored). */
  emitterKinds: Record<number, EmitterVisual> = { ...DEFAULT_EMITTER_KINDS };
  /** Surface wetness/snow: derived from Weather over time unless a per-chunk provider is set. */
  readonly surface = { wet: 0, snow: 0 };
  /** ADR-239: [fall, winter, ground snow floor, ice] for the terrain shaders. */
  private readonly seasonU: [number, number, number, number] = [0, 0, 0, 0];
  /** Grading keyframes (time-of-day sun/ambient/fog/shadow tint + optional LUT per keyframe). */
  gradingKeyframes: GradingKeyframe[] = [];
  protected luts = new Map<string, LutBinding>();
  private styleLut: LutBinding | null = null;
  protected shimmerTex: WebGLTexture | null = null;
  /** ADR-657: shimmer noise size (parity readback). */
  protected shimmerSize: readonly [number, number] = [0, 0];
  private bloom: BloomPass;
  private tiles: TileTerrain;
  /** Use the textured tile atlas for terrain when the registry has tile sprites (else vertex colours only). */
  texturedTerrain = true;
  /** ADR-507: draw the opaque tile art before the vertex-colour under-mesh (same image, the mesh's hidden fragments
   *  fail early-Z). false = the pre-ADR-507 mesh-first order (A/B and pixel-identity checks only). */
  tilesFirst = true;
  private flash = 0; private nextBolt = 3; private cloudOff = [0, 0];
  /** ADR-866: fires when a REAL strike's bolt is drawn (world tile coords of the strike point). */
  onLightning: ((x: number, y: number) => void) | null = null;
  /**
   * ADR-866: draw a real lightning strike at world (x, y) — the bolt sprite at the strike point
   * (visible when the point is on screen) plus a screen flash at `flashScale` (1 = overhead,
   * fading with distance; the client computes it). Replaces the pre-866 cosmetic bolts, which
   * spawned at random view positions unconnected to any actual strike.
   */
  strikeLightning(x: number, y: number, flashScale = 1): void {
    if (!this.style.lightning.enabled) return;
    this.flash = Math.max(this.flash, Math.max(0, Math.min(1, flashScale)));
    if (!this.lightningFxIds.length) { const lid = this.atlas.registry?.ids.sprites.tryId("fx_lightning"); if (lid !== undefined) { this.atlas.retainSprite(lid); this.lightningFxIds = [lid]; } }
    const bolt = this.atlas.registry?.ids.sprites.tryId("fx_lightning");
    if (bolt !== undefined) { // ADR-242: random strike_a/b/c variant per bolt
      let names: string[] = []; try { names = this.atlas.registry!.sprite(bolt).animList.map((a) => a.name ?? ""); } catch { /* unknown sprite */ }
      this.vfx.spawn({ spriteId: bolt, anim: lightningStrikeAnim(names, Math.random()), x, y, lifetime: 0.25, scale: 2 });
    }
    this.onLightning?.(x, y);
  }
  /** Status particle sprites by key (Art's survival_fx status atlas); missing keys disable that particle. rate = spawns/s per entity at level 1. */
  statusFx = { wet: { sprite: "fx_drip", rate: 1.2, lifetime: 0.6 }, cold: { sprite: "fx_breath_puff", rate: 0.8, lifetime: 1.0 }, heat: { sprite: "fx_sweat_drop", rate: 0.6, lifetime: 0.7 } };
  private statusDt = 0;
  private statusHook = (kind: "wet" | "cold" | "heat", x: number, y: number, z: number, level: number): void => {
    const c = this.statusFx[kind]; if (Math.random() > c.rate * level * this.statusDt) return;
    const id = this.atlas.registry?.ids.sprites.tryId(c.sprite); if (id === undefined) return;
    const up = kind === "wet" ? 1.2 + Math.random() * 0.8 : 2.4; // height above the feet in z units
    this.vfx.spawn({ spriteId: id, x: x - 0.15 + Math.random() * 0.3, y: y - 0.15 + Math.random() * 0.3, z: z + up, lifetime: c.lifetime, scale: 1, emissive: false });
  };

  private terrain: TilemapRenderer;
  private sprites: SpriteBatch;
  /** debug counters of held-item drawing: [with item, with hand anchor, drawn] */
  get heldStats(): readonly number[] { return this.sprites.heldStats; }
  /** ADR-135 off-hand draws [with item, with anchor, drawn, on mirrored-handR fallback]. */
  get offHandStats(): readonly number[] { return this.sprites.offHandStats; }
  /** layered characters drawn last frame, extra layer instances, and total resolveLayers calls (cache misses) */
  get characterStats(): { characters: number; layerInstances: number; resolves: number; cached: number } {
    const s = this.sprites; return { characters: s.characters, layerInstances: s.layerInstances, resolves: s.layerCache?.resolves ?? 0, cached: s.layerCache?.size ?? 0 };
  }
  /** Character layer options: outline "union" (all layers) | "body"; minor layers (accessory/shoes/face/eyes) skipped below this zoom. */
  setCharacterOptions(o: Partial<{ outline: "union" | "body"; minorLayerMinZoom: number; outlineWidthPx: number; outlineColor: [number, number, number, number] }>): void { Object.assign(this.sprites.characterOpts, o); }
  private lights: LightPass;
  private composite: CompositePass;
  private weather: WeatherPass;
  private sceneFbo: WebGLFramebuffer | null = null;
  private sceneTex: WebGLTexture | null = null;
  private emisTex: WebGLTexture | null = null;
  private depthRb: WebGLRenderbuffer | null = null;
  private w = 0; private h = 0;
  private viewU = new Float32Array(4);
  private depthU = new Float32Array(2);
  private rect: Rect = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private lastNow = -1;
  private firstFrame = true;
  private firstFrame2 = true;
  /** ADR-816 / ADR-842: progressive snow depth scalar (0..1) + on-demand stream retention for snow_weather_fx, nature_lightning, and ff_flames/ff_atmosphere. */
  snowDepth = 0; private snowFxIds: number[] = []; private windFxIds: number[] = []; private windRibbonIds: number[] = []; private lightningFxIds: number[] = []; private wildfireFxIds: number[] = [];
  /** Frames rendered (diagnostic readbacks on 1 and 60). */
  frameCount = 0;
  /** Safe mode: no float targets, bloom or LUT; direct composite (`?gl=safe`, or auto after an empty-scene readback). */
  get safeMode(): boolean { return this.diagState.safe; }
  private diagState: RenderDiag;
  /** Diagnostics (also at capabilities.diag). */
  get diag(): RenderDiag { return this.diagState; }
  /** Seconds of renderer time (animation clock for water, flicker, particles). */
  time = 0;
  /** Freeze `time` (dt = 0) and adaptive quality: pixel-stable frames for screenshot diffs (character preview freeze). */
  freezeClock = false;
  /** ADR-214: renderer-clock rate (hit-stop dilates particles/weather/flicker for ~60 ms; the sim and input never pause). */
  timeScale = 1;
  /** Runtime GPU-memory fallback ladder (wearables -> dressed cap -> low atlas tier -> safe); see gl/fallback.ts. */
  readonly fallback = new FallbackLadder();
  /** Ongoing blank-frame watchdog (centre pixels every 60 frames for the whole session). */
  readonly watchdog = new BlankWatchdog();
  /** Dressed characters kept at fallback step 2 (nearest to the view centre). */
  static DRESS_CAP = 6;
  /** Frames rendered since construction (frameCount restarts on a safe-mode retry). */
  private totalFrames = 0;
  /** GPU sync points (diag probe readbacks + watchdog readPixels). Profilers set false so frame timings stay pipelined. */
  get syncPoints(): boolean { return this._sync; }
  set syncPoints(v: boolean) { this._sync = v; this.atlas.syncChecks = v; }
  private _sync = true;
  /** building_t1..t4 pages retained per tier present nearby (see updateBuildingTiers). */
  private tierStream: BuildingTierStreamer | null = null; private tierLayout = -1;
  /** Streamed building tier pages currently held (diagnostics / tests). */
  get buildingTiersHeld(): string[] { return this.tierStream?.heldKeys() ?? []; }
  /** ADR-206: last frame had a roof/upper-floor cutaway around the focus entity (player is indoors). Allocation-free. */
  get indoor(): boolean { return this.sprites.cutawayActive; }
  /** Modular building stats of the last frame: pieces drawn with streaming fallback art, crack overlays, gridless/grid cutaway active. */
  get buildingStats(): { tierFallbacks: number; crackOverlays: number; cutaway: boolean; chimneys: number; smoke: number } {
    return { tierFallbacks: this.sprites.tierFallbacks, crackOverlays: this.sprites.crackOverlays, cutaway: this.sprites.cutawayActive, chimneys: this.chimneySmoke.chimneys, smoke: this.chimneySmoke.spawned };
  }
  /** Report a GPU allocation / render-target fault: steps the fallback ladder down once (with cooldown). */
  fault(source: string, detail: string): void {
    const step = this.fallback.fault(source, detail, this.totalFrames);
    this.diagState.messages.push(`${source}: ${detail}`); if (this.diagState.messages.length > 16) this.diagState.messages.shift();
    if (step === null) return;
    const msg = `GPU fallback step ${step} (${FALLBACK_STEP_NAMES[step]}) after ${source}: ${detail}`;
    this.capabilities.fallbacks.push(`runtime fallback: ${FALLBACK_STEP_NAMES[step]}`);
    this.applyFallback(step);
    this.emit({ kind: "oom", message: msg, detail: this.diagReport() });
  }
  private applyFallback(step: number): void {
    this.watchVerified = false; this.watchSteadySkip = 0;
    if (step >= FallbackStep.EvictWearables) this.atlas.setWearables(false);
    if (step >= FallbackStep.CapDressed) this.sprites.maxDressed = IsoRenderer.DRESS_CAP;
    if (step === FallbackStep.LowTier) {
      this.atlas.forceLowTier().then(() => { this.w = 0; }, (e: unknown) => this.fault("atlas", `low-tier rebuild failed: ${String(e)}`));
    }
    if (step >= FallbackStep.Safe) this.enterSafe("fallback ladder");
  }
  /** Ladder recovery: undo the step we just left (wearables back on, dressed cap lifted, default atlas tiers). */
  private recoverFallback(step: number): void {
    if (step < FallbackStep.LowTier) this.atlas.restoreTier().then(() => { this.w = 0; }, (e: unknown) => this.fault("atlas", `tier restore failed: ${String(e)}`));
    if (step < FallbackStep.CapDressed) this.sprites.maxDressed = Infinity;
    if (step < FallbackStep.EvictWearables) this.atlas.setWearables(true);
    this.diagState.messages.push(`GPU fallback recovered to step ${step} (${FALLBACK_STEP_NAMES[step]})`);
  }
  private enterSafe(why: string): void {
    const d = this.diagState; if (d.safe) return;
    d.safe = true; d.autoSafe++; this.capabilities.safe = true; this.capabilities.fallbacks.push(`auto safe mode (${why})`);
    const w = this.canvas.clientWidth || this.w, h = this.canvas.clientHeight || this.h; this.w = 0; this.h = 0; this.resize(w, h, this.camera.dpr); this.frameCount = 0;
  }

  constructor(readonly canvas: HTMLCanvasElement, opts: IsoRendererOptions = {}) {
    // no failIfMajorPerformanceCaveat (software/console adapters must still get a context); retry with the default
    // power preference — some ANGLE/D3D11 adapters (Xbox Edge) refuse "high-performance" after a GPU reset
    this.transparent = opts.transparent ?? false;
    const ctxOpts = { antialias: false, alpha: this.transparent, premultipliedAlpha: true, depth: false, stencil: false, preserveDrawingBuffer: opts.preserveDrawingBuffer ?? false };
    const gl = opts.glContext ?? canvas.getContext("webgl2", { ...ctxOpts, powerPreference: "high-performance" }) ?? canvas.getContext("webgl2", { ...ctxOpts, powerPreference: "default" });
    this.sink = opts.frameSink ?? null;
    if (!gl) throw new RenderGLError({ kind: "webgl2", message: "WebGL2 is not available in this browser/GPU" });
    this.glc = gl; this.gl = gl;
    if (opts.onError) this.onError = opts.onError;
    const flags = opts.gl ?? parseGlFlags(typeof location !== "undefined" ? location.search : undefined);
    const caps = (this.capabilities = opts.capabilities ?? detectCapabilities(gl, { flags, ...(opts.atlasLayerSize !== undefined ? { layerSize: opts.atlasLayerSize } : {}) }));
    setFragmentMediump(gl, caps.fragmentMediump); // ADR-915: mobile mediump-default fragment policy
    this.diagState = caps.diag = newDiag(opts.diag ?? parseDiagFlag(typeof location !== "undefined" ? location.search : undefined), caps.safe);
    console.info(`[render] ${caps.renderer} | frag ${caps.precision.fragment} | atlas ${caps.atlasLayerSize}px budget ${caps.textureBudgetMB}MB | dpr<=${caps.maxDpr}` + (caps.fallbacks.length ? `\n  fallbacks: ${caps.fallbacks.join("; ")}` : ""));
    if (caps.problems.length) { console.error("[render] GPU limits: " + caps.problems.join("; ")); }
    { // ADR-116: Auto starts at the probed (or remembered-good) tier, never above the device ceiling; bench promotes/demotes once
      const dv = caps.device; const sig = deviceSignature({ renderer: caps.renderer, userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "" });
      const st = startLevel(dv, sig, caps.flags.includes("high") || caps.lowEnd ? 2 : 3);
      this.quality.configure({ klass: dv.klass, name: QUALITY_TIERS[st.level]!.name, start: st.level, ceiling: dv.ceiling, remembered: st.remembered, reasons: dv.reasons }, (m) => benchAdjust({ ...dv, start: st.level }, m));
      this.quality.onStable = (lvl) => rememberLevel(sig, lvl);
      // ADR-859: Auto judges nothing until world entry settles — frames rendered behind the
      // loading overlay (worldgen / streaming / atlas build) are the session's slowest and used
      // to drag the probed start down to low before play began. Released in stampRetierClock.
      this.quality.holdSamples();
      console.info(`[render] device ${dv.klass}: auto ${QUALITY_TIERS[st.level]!.name}${st.remembered ? " (remembered)" : ""} (ceiling ${QUALITY_TIERS[dv.ceiling]!.name}; ${dv.reasons.join("; ")})`);
    }
    if (!this.sink) { canvas.addEventListener("webglcontextlost", this.onLost, false); canvas.addEventListener("webglcontextrestored", this.onRestored, false); }
    this.iso = { ...(opts.iso ?? DEFAULT_ISO) }; // own copy: the ADR-253 view rotation lives on it (camera + passes share it)
    this.zFactor = isoZDepthFactor(this.iso);
    this.camera = new IsoCamera(this.iso);
    this.tilemap = opts.tilemap;
    this.tickHz = opts.tickHz ?? 20;
    this.pieceAnchor = opts.pieceAnchor ?? "center";
    this.style = mergeStyle(DEFAULT_STYLE, opts.style ?? {});
    this.atlas = new AtlasManager(opts.atlasGl ? opts.atlasGl(gl) : gl, opts.assets ?? new AssetManager(), { layerSize: caps.atlasLayerSize, textureBudgetMB: caps.textureBudgetMB, ...(caps.mobile && !opts.atlasGl && caps.textureBudgetMB <= 256 ? { phoneMemory: true } : {}), ...(opts.paletteEncoder ? { paletteEncoder: opts.paletteEncoder } : {}) });
    // Preset's page scale before the first setRegistry, so a persisted Full / Ultra preset does
    // not first build at 1x and only switch after the user re-picks it in Settings. setPageScale
    // with no registry yet just records the scale; the first rebuild then uses it.
    void this.atlas.setPageScale(atlasPageScaleForPreset(this.quality.preset));
    { // KTX2 wearables: Basis transcoder (vendored, lazy) unless ?ktx2=0 or safe mode; probe target from compressed caps
      const off = caps.safe || (typeof location !== "undefined" && /[?&]ktx2=0\b/.test(location.search));
      setKtx2Transcoder(off ? null : basisTranscoder); this.atlas.setCompressed(off ? null : caps.compressed);
    }
    this.atlas.onError = (e) => this.emit(e);
    this.atlas.onFault = (src, detail) => this.fault(src, detail);
    if (caps.safe) this.fallback.atLeast(FallbackStep.Safe);
    this.atlas.setStatusTints(this.style.statusTints);
    this.terrain = new TilemapRenderer(gl, this.iso, this.zFactor);
    this.sprites = new SpriteBatch(gl, this.iso, this.zFactor);
    this.lights = new LightPass(gl, this.iso);
    this.lights.occlusion = opts.lightOcclusion ?? null; // ADR-650
    this.composite = new CompositePass(gl);
    this.weather = new WeatherPass(gl);
    this.bloom = new BloomPass(gl);
    this.tiles = new TileTerrain(gl, this.iso, this.zFactor);
    if (this.capabilities.mobile) { this.tiles.prewarmRotations = false; this.tiles.prewarmBudgetMs = 1.5; this.terrain.syncBudgetMs = 3; }
  }

  /** Make sure the render components exist on this world (idempotent). */
  /**
   * Building tier streaming: every 15 frames, count BuildPiece sprites whose pivot is within the visible rect grown by
   * half a screen per side ("nearby") per streamed tier page; tiers present are retained, absent ones released.
   */
  private updateBuildingTiers(world: World, rect: { x0: number; y0: number; x1: number; y1: number }): void {
    const bpDef = this.bindings.buildPiece; if (!bpDef || !this.atlas.streamBuildingTiers) return;
    if (this.tierLayout !== this.atlas.layoutVersion) { this.tierStream = new BuildingTierStreamer(this.atlas); this.tierLayout = this.atlas.layoutVersion; }
    else if (this.totalFrames % 15 !== 1) return;
    const ts = this.tierStream!; const bp = world.store(bpDef); const tr = world.store(Transform); const vis = (bp.data as Record<string, ArrayLike<number>>).visualId!;
    const hw = this.iso.tileW / 2, hh = this.iso.tileH / 2, q = this.iso.view ?? 0; const mx = (rect.x1 - rect.x0) / 2, my = (rect.y1 - rect.y0) / 2;
    const x0 = rect.x0 - mx, x1 = rect.x1 + mx, y0 = rect.y0 - my, y1 = rect.y1 + my * 3; // + tall pieces below the bottom edge
    ts.begin();
    for (let k = 0; k < bp.size; k++) {
      const t = tr.slot(entityIndex(bp.dense[k]!)); if (t < 0) continue;
      const p = toView(tr.data.x[t]!, tr.data.y[t]!, q); const sx = (p.u - p.v) * hw, sy = (p.u + p.v) * hh;
      if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) ts.add(vis[k]!);
    }
    ts.end();
  }
  static registerComponents(world: World): void { for (const c of RENDER_COMPONENTS) world.register(c); }

  /** Entity (the local player) used for Occluder fading and roof/upper-floor cutaways. */
  setFocusEntity(e: number): void { this.sprites.focusEntity = e; }
  /** ADR-253: view rotation in quarter turns (0..3). */
  get viewRotation(): number { return this.camera.view; }
  /** ADR-253: snap the view to quarter `q` keeping `pivot` (default: the view centre) fixed on screen. All passes read the
   *  shared IsoConfig, so terrain, sprites, buildings, lights and shadows follow on the next frame. */
  setViewRotation(q: number, pivot?: { x: number; y: number; z?: number }): void { this.camera.setView(q, pivot); this.prepareQuarter = true; }
  /** Gameplay components the renderer reads (BuildPiece, AnimState). */
  bindGameplay(b: GameplayBindings): void { this.bindings = { ...this.bindings, ...b }; }
  /** ADR-256: grazed grass lookup (world tile coords) + revision so TileTerrain chunk caches rebuild. */
  setGrazed(at: ((tx: number, ty: number) => boolean) | undefined, rev = 0): void { this.tiles.grazedAt = at; this.tiles.grazedRev = rev | 0; this.tiles.grazedTiles = undefined; }
  /** ADR-874: bind world-tile micro-biome lookup for ground tiles, decals, and ambient FX. */
  setMicroBiomeAt(at: ((tx: number, ty: number) => MicroBiomeSample | null) | undefined): void { this.tiles.microBiomeAt = at; this.microBiomeAt = at; }
  private microBiomeAt: ((tx: number, ty: number) => MicroBiomeSample | null) | undefined;
  /** ADR-505: grazed tiles with per-chunk revisions — a graze rebuilds only the chunk that holds the tile. */
  setGrazedTiles(g: GrazedTiles): void { this.tiles.grazedAt = g.at; this.tiles.grazedRev = 0; this.tiles.grazedTiles = g; }
  private syncGrazedBinding(world: World): void {
    const def = this.bindings.grazedTile; if (!def || !world.isRegistered(def)) return;
    const gt = this.grazedTiles; gt.begin(); for (const e of world.query([def])) { const g = world.get(e, def)!; gt.add(g.tx, g.ty); }
    if (gt.commit()) this.setGrazedTiles(gt);
  }
  private grazedTiles = new GrazedTiles();
  /** BuildingGrid used for cutaway detection (multi-level). */
  setBuildingGrid(g: BuildingGrid | undefined): void { this.grid = g; }
  /** Use a ChunkedSpatialIndex for sprite culling (iterate only visible, active chunks). */
  setSpatialIndex(index: ChunkedSpatialIndex | undefined, activeKeys?: ReadonlySet<string>): void { this.spatial = index ? { index, ...(activeKeys ? { activeKeys } : {}) } : undefined; }
  setActiveChunks(keys: ReadonlySet<string> | undefined): void { this.activeKeys = keys; }
  setTransformSource(s: TransformSource | undefined): void { this.transformSource = s; }
  setStyle(patch: StylePatch): void { this.style = mergeStyle(this.style, patch); this.atlas.setStatusTints(this.style.statusTints); }
  /** Gameplay's per-chunk surface value (wet/snow 0..1); undefined -> derive from Weather. */
  setSurfaceProvider(p: SurfaceProvider | undefined): void { this.terrain.perChunk = p; }

  /** Tileable RG offset noise for heat shimmer (e.g. survival_fx/textures/heat_shimmer_rg_128.png). */
  setShimmerNoise(img: TexImageSource): void {
    const gl = this.glc; if (!this.shimmerTex) this.shimmerTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shimmerTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    const dim = img as { width?: number; height?: number }; this.shimmerSize = [dim.width ?? 0, dim.height ?? 0];
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  }
  /** Upload a grading LUT strip (16³ 256x16 or 32³ 1024x32; size auto-detected). */
  addLut(key: string, img: TexImageSource & { width: number; height: number }): LutBinding {
    const size = lutSizeFromImage(img.width, img.height);
    if (!size) throw new Error(`LUT ${key}: ${img.width}x${img.height} is not an N²xN strip`);
    const gl = this.glc; const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const b = { tex, size }; const old = this.luts.get(key); if (old) gl.deleteTexture(old.tex); this.luts.set(key, b); return b;
  }

  /**
   * Load Art & Assets' look layer: render_tuning.json (validated; unknown keys warn) merged over the neutral
   * defaults, plus the grading LUT / keyframes it references (relative URLs). Missing files keep procedural fallbacks.
   */
  async loadLook(tuningUrl: string, fetcher: typeof fetch = fetch): Promise<{ warnings: string[]; loaded: string[] }> {
    const warnings: string[] = []; const loaded: string[] = [];
    const base = tuningUrl.replace(/[^/]*$/, ""); const abs = (u: string): string => /^(\/|[a-z]+:)/i.test(u) ? u : base + u;
    const res = await fetcher(tuningUrl).catch(() => null);
    if (!res || !res.ok) return { warnings: [`render tuning not found: ${tuningUrl} (using defaults)`], loaded };
    const t = loadRenderTuning(await res.json(), this.style); warnings.push(...t.warnings); this.style = t.style; this.atlas.setStatusTints(this.style.statusTints); loaded.push(tuningUrl);
    const img = async (u: string): Promise<ImageBitmap | null> => { try { const r = await fetcher(u); if (!r.ok) return null; return await createImageBitmap(await r.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" }); } catch { return null; } };
    const g = this.style.gradingLut;
    if (g.url) { const b = await img(abs(g.url)); if (b) { try { this.styleLut = this.addLut(g.url, b); loaded.push(abs(g.url)); } catch (e) { warnings.push(String(e)); } } else warnings.push(`LUT not found: ${abs(g.url)}`); }
    if (g.keyframes) {
      const r = await fetcher(abs(g.keyframes)).catch(() => null);
      if (r && r.ok) {
        const k = parseGradingKeyframes(await r.json()); warnings.push(...k.issues.map((i) => `keyframes ${i}`)); this.gradingKeyframes = k.keyframes; loaded.push(abs(g.keyframes));
        for (const kf of k.keyframes) if (kf.lut && !this.luts.has(kf.lut)) { const b = await img(abs(kf.lut)); if (b) { try { this.addLut(kf.lut, b); } catch (e) { warnings.push(String(e)); } } else warnings.push(`keyframe LUT not found: ${abs(kf.lut)}`); }
      } else warnings.push(`keyframes not found: ${abs(g.keyframes)}`);
    }
    return { warnings, loaded };
  }

  /** Depth format the scene FBO ended up with ("none" = painter order only). */
  sceneDepth: SceneDepth = "DEPTH_COMPONENT24";
  private lastCss: [number, number, number] = [0, 0, 1];
  private lightDs = 0;
  resize(cssW: number, cssH: number, dprIn: number): void {
    // lost context / hidden canvas: every GL call is a no-op and clientWidth may be 0 -> never size targets to 0x0
    if (this.contextLost || this.glc.isContextLost() || !(cssW > 0) || !(cssH > 0)) return;
    this.lastCss = [cssW, cssH, dprIn]; this.lights.downscale = this.quality.tier.lightDownscale;
    // Full preset: native DPR, soft DPR / pixel-budget caps bypassed (opt-in only; Auto keeps them). Hard
    // MAX_TEXTURE/RENDERBUFFER/VIEWPORT clamp inside clampDrawingBuffer still applies (an oversized scene FBO is
    // incomplete -> black world) (mobile 2, low-end 1): phones report DPR 2.6-3.5
    const full = this.quality.fullResolution;
    const { w, h, dpr } = clampDrawingBuffer(cssW, cssH, full ? dprIn : dprIn * this.quality.tier.resScale, this.capabilities, { bypassSoftCaps: full });
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.camera.setViewport(w, h, dpr);
    if (w === this.w && h === this.h && this.lights.downscale === this.lightDs) return;
    this.lightDs = this.lights.downscale;
    if (w === this.w && h === this.h) { this.lights.resize(w, h); return; }
    this.w = w; this.h = h; this.watchVerified = false; this.watchSteadySkip = 0;
    const gl = this.glc;
    if (this.sceneTex) gl.deleteTexture(this.sceneTex); if (this.emisTex) gl.deleteTexture(this.emisTex);
    if (this.depthRb) gl.deleteRenderbuffer(this.depthRb); if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);
    this.sceneTex = createTexture(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST);
    this.emisTex = createTexture(gl, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST);
    const tgt = buildSceneTarget(gl, this.sceneTex, this.emisTex, w, h, this.diagState.safe);
    this.sceneFbo = tgt.fbo; this.depthRb = tgt.depthRb; this.sceneDepth = tgt.depth;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    if (tgt.depth !== (this.diagState.safe ? "DEPTH_COMPONENT16" : "DEPTH_COMPONENT24")) {
      const f = `scene depth ${tgt.depth} (tried ${tgt.tried.join(", ")})`;
      console.warn(`[render] ${f}`); if (!this.capabilities.fallbacks.includes(f)) this.capabilities.fallbacks.push(f);
    }
    const fst = gl.checkFramebufferStatus(gl.FRAMEBUFFER); const allocErr = gl.getError();
    this.diagState.fbo.scene = fboStatusName(fst);
    if (fst !== gl.FRAMEBUFFER_COMPLETE || allocErr === gl.OUT_OF_MEMORY) {
      // out of memory / incomplete after the resize: step down (frees atlas memory or drops to safe targets) and retry
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.fault("fbo", `scene ${w}x${h} ${fboStatusName(fst)}${allocErr ? " " + glErrorName(allocErr) : ""}`);
      if (fst !== gl.FRAMEBUFFER_COMPLETE && this.fallback.exhausted) { gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo); assertFramebuffer(gl, "scene"); }
      if (fst !== gl.FRAMEBUFFER_COMPLETE) { this.w = 0; return; }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.lights.resize(w, h);
    this.bloom.resize(w, h);
    this.checkTargets();
    const e2 = gl.getError(); if (e2 === gl.OUT_OF_MEMORY) this.fault("fbo", `lightmap/bloom ${w}x${h} OUT_OF_MEMORY`);
  }

  /** checkFramebufferStatus on lightmap + bloom chain; createColorTarget already fell back to RGBA8, an incomplete one is rebuilt RGBA8 once. */
  private checkTargets(): void {
    const gl = this.glc; const d = this.diagState.fbo;
    const st = (f: WebGLFramebuffer | null): string => { if (!f) return "none"; gl.bindFramebuffer(gl.FRAMEBUFFER, f); const r = fboStatusName(gl.checkFramebufferStatus(gl.FRAMEBUFFER)); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return r; };
    d.lightmap = st(this.lights.fbo); this.bloom.fbos.forEach((f, i) => { d[`bloom${i}`] = st(f); });
    const bad = Object.entries(d).filter(([, v]) => v !== "COMPLETE" && v !== "none");
    if (bad.length) {
      const msg = `render targets incomplete (${bad.map(([k, v]) => `${k}=${v}`).join(", ")}): rebuilt as RGBA8`; this.diagState.messages.push(msg); this.emit({ kind: "fbo", message: msg }); this.fault("fbo", msg);
      const w = this.w, h = this.h; (this.lights as unknown as { w: number }).w = 0; (this.bloom as unknown as { w: number }).w = 0; this.lights.resize(w, h); this.bloom.resize(w, h);
    }
  }

  /** Read-only: draws the world at interpolation factor alpha in [0,1). */
  render(world: World, alpha: number): void {
    if (this.contextLost || this.glc.isContextLost()) return;
    const t0 = performance.now();
    // ADR-847: SettleHold only applies behind the loading/entry overlay (!this.livePlay).
    // Once gameplay is live, never freeze the main camera while the minimap/HUD keep moving.
    if (!this.livePlay && this.totalFrames > 0 && this.settleHold.hold(this.atlas.settling, t0)) { this.heldFrames++; return; }
    const dt = this.freezeClock || this.lastNow < 0 ? 0 : Math.min(0.1, (t0 - this.lastNow) / 1000);
    this.lastNow = t0; this.time += dt * (this.timeScale > 0 ? Math.min(1, this.timeScale) : 1);
    // ADR-860: bench blindness — the frame is "busy" while the atlas page-in queue holds work or
    // terrain chunk builds are still deferred from the last sync; such frames measure the
    // streaming backlog, not the device, so the quality bench discards them (see QualityController.feed).
    const pageBusy = this.atlas.pageInBacklog; const benchBusy = pageBusy.queue + pageBusy.inflight > 0 || (this.tilemap ? this.terrain.syncDeferred > 0 : false);
    if (!this.freezeClock && this.quality.feed(dt * 1000, benchBusy) && this.lastCss[0] > 0) this.applyQuality();
    this.vfx.maxActive = Math.round(2048 * this.quality.tier.particles);
    this.prevTiles = this.stats.tiles; const stats = (this.stats = newStats());
    const pt = this.phaseTimer; pt.start(t0); // ADR-381: per-phase CPU for ?diag=1 (see gl/util.ts PhaseTimer)
    this.frameCount++; this.totalFrames++; const diag = this.diagState; const probe = this.frameCount === 1 || (this.frameCount === 60 && diag.enabled);
    const pass = (name: string): void => { if (probe) { const e = gl.getError(); if (diag.enabled || e !== gl.NO_ERROR) diag.passErrors[name] = glErrorName(e); } };
    const gl = this.glc; const style = this.style;
    // re-layout after an atlas rebuild / fallback: keep the caller's CSS size + DPR (a hard-coded 1 here dropped phones to a DPR-1 backbuffer = blurry)
    if (this.w === 0) this.resize(this.lastCss[0] || this.canvas.clientWidth || 800, this.lastCss[1] || this.canvas.clientHeight || 600, this.lastCss[2]);
    if (this.w === 0 || this.h === 0) return; // ADR-847: incomplete FBO after resize — skip drawing instead of issuing 0x0 viewport draws
    this.gpuTimerBegin(); // ADR-915
    this.vfx.update(this.time); this.statusDt = dt;
    // ADR-465: smoke drifts with the wind — world-space wind vector, scaled by windSpeed/refSpeed
    // (same fallback as the sway wind below: Weather wind when set, else the style default). The 0.6
    // tiles/s factor lives in BurningFx/HearthFx; this is the direction * magnitude only.
    const wv465 = readWind(world);
    const wDir465 = wv465.speed > 0 ? wv465.dir : style.wind.defaultDir;
    const wSpd465 = wv465.speed > 0 ? wv465.speed : style.wind.defaultSpeed;
    const wMag465 = Math.min(1.5, wSpd465 / Math.max(0.1, style.wind.refSpeed));
    const smokeWind = this.smokeWindScratch; smokeWind.x = Math.cos(wDir465) * wMag465; smokeWind.y = Math.sin(wDir465) * wMag465;
    if (this.bindings.burning) {
      this.burning.update(world, this.bindings.burning, this.bindings.buildPiece, this.atlas, this.vfx, this.time, dt, smokeWind);
      this.wildfire.update(this.burning.burningVegTiles, this.time);
      this.tiles.wildfire = this.wildfire;
      // ADR-842: retain streamed wildfire VFX sheets (ff_flames, ff_atmosphere) while vegetation burns; 0 bytes VRAM otherwise.
      if (this.burning.burningVegTiles.length > 0) {
        if (!this.wildfireFxIds.length) {
          const ids = this.atlas.registry?.ids.sprites;
          for (const k of ["fx_ff_brush_flame", "fx_ff_smoke_dark"]) {
            const id = ids?.tryId(k);
            if (id !== undefined) { this.atlas.retainSprite(id); this.wildfireFxIds.push(id); }
          }
        }
      } else if (this.wildfireFxIds.length) {
        for (const id of this.wildfireFxIds) this.atlas.releaseSprite(id);
        this.wildfireFxIds.length = 0;
      }
    }
    if (this.bindings.litPieces || this.bindings.lit) this.hearth.update(world, this.bindings.litPieces?.(), this.bindings.lit, this.bindings.buildPiece, this.atlas, this.vfx, dt * (this.timeScale > 0 ? Math.min(1, this.timeScale) : 1), this.bindings.pieceScale, smokeWind);
    if (this.chimneySmoke.cfg.rateScale > 0) this.chimneySmoke.update(world, this.bindings.buildPiece, this.atlas, this.vfx, dt, this.iso, smokeWind);

    // --- 0. prep ---------------------------------------------------------------------------
    const dayFrac = readDayFraction(world);
    const kf = sampleKeyframes(this.gradingKeyframes, dayFrac * 24);
    const wr = readWeather(world);
    const target = weatherTargetsAt(wr.kind, wr.intensity, this.precipTempC); // ADR-867 W6: precip type follows the player's local temperature
    target.cloud = wr.cloud; // ADR-867 W4: cloud cover is a live replicated value, not a kind-table row
    if (this.firstFrame) { this.weatherState.snap(target); this.firstFrame = false; } else this.weatherState.update(target, dt);
    const ws = this.weatherState;
    // ADR-115: the shared light curve (sun elevation table + moon), then weather dimming; Art's grading keyframes keep
    // the LUTs/shadow tint and are folded into ambient at GRADING_AMBIENT_MIX so the curve still drives the transitions.
    const day = this.lighting; computeDayLighting(dayFrac, readDayNumber(world), day); dimWeatherInto(day, Math.max(ws.rain, fogLightingLevel(ws), ws.snow * 0.7), ws.storm, day); applySkyEvents(day, readDayNumber(world) + dayFrac); // ADR-721: aurora wash / meteor flash (in place: no per-frame allocation)
    if (kf) { const m = GRADING_AMBIENT_MIX; for (let k = 0; k < 3; k++) day.ambient[k] = day.ambient[k]! * (1 - m) + (kf.ambient[k]! + kf.sun[k]!) * m; }
    undergroundInto(day, this.underground); // ADR-263: dark underground until local lights (the light pass below) reach it
    this.sprites.shadowColor.set(kf ? kf.shadowTint : style.shadowTint);
    // wind: Weather.windDir/windSpeed when set, else the configured default (scaled by weather wind level)
    const wenv = readWind(world);
    const wDir = wenv.speed > 0 ? wenv.dir : style.wind.defaultDir;
    const wSpeed = wenv.speed > 0 ? wenv.speed : style.wind.defaultSpeed * (1 + 3 * ws.wind);
    const sw = projectWindToScreen(wDir, wSpeed, style.wind.refSpeed, this.iso.view ?? 0, this.iso.tileH / Math.max(1, this.iso.tileW), this.screenWind);
    this.windDirPair[0] = sw.sx; this.windDirPair[1] = sw.sy;
    this.cloudOff[0]! -= sw.rawX * wSpeed * 8 * dt; this.cloudOff[1]! -= sw.rawY * wSpeed * 8 * dt;
    // surface wetness / snow cover accumulate from weather (gameplay's per-chunk value overrides via setSurfaceProvider)
    const sf = this.surface, su = style.surface;
    sf.wet = Math.max(0, Math.min(1, sf.wet + (ws.rain > 0.05 ? ws.rain * su.wetRate : -su.dryRate * (0.5 + day.daylight)) * dt));
    sf.snow = Math.max(0, Math.min(1, sf.snow + (ws.snow > 0.05 ? ws.snow * su.snowRate : -su.meltRate * day.daylight) * dt));
    if (this.firstFrame2) { sf.wet = Math.min(1, ws.rain * 0.85); sf.snow = Math.min(1, ws.snow * 0.8); this.firstFrame2 = false; }
    this.terrain.surface = sf;
    // ADR-239 seasons: ground recolour + snowpack + ice (terrain uniforms), sprite foliage/snow caps (falling leaves: the client FX director)
    const sv = seasonVisual(world); const SU = this.seasonU;
    SU[0] = sv.fall; SU[1] = sv.winter; SU[2] = sv.snow; SU[3] = sv.ice;
    this.terrain.season = SU; this.tiles.season = SU; this.tiles.groundSeason = sv.art; // ADR-246: gt_ ground art season
    { const T = this.tiles; T.sxOn = !!sv.sx; T.sxYday = sv.yday ?? 0; T.sxL = sv.L ?? 0; T.sxEpoch = sv.epoch ?? -1; T.sxWinFrom = sv.winFrom ?? -1; T.sxWinTo = sv.winTo ?? -1; T.sxWater = sv.waterArt ?? sv.art; T.sxOvOn = !!sv.sx && sxChanging(sv.yday!, sv.L!); // ADR-747
      if (sv.sx && this.prevTiles > 0) sxParticleRates(sv.yday!, sv.L!, this.weatherFx.season); else sxParticleRates(0, 0, this.weatherFx.season); } // ADR-749: no transition particles before the first ground frame
    this.syncGrazedBinding(world); // ADR-256: single-world demos (client uses IsoView.setGrazed from the net world)
    // ADR-816: progressive snow accumulation depth (0..1), retained on demand for snow_weather_fx.
    this.snowDepth = updateSnowDepth(this.snowDepth, sv.snow, ws.snow, ws.wind, false, dt);
    this.tiles.snowDepth = this.snowDepth; this.sprites.snowDepth = this.snowDepth; this.weatherFx.snowDepth = this.snowDepth;
    { const wantSnowFx = ws.snow > 0.01 || this.snowDepth >= 0.25;
      if (wantSnowFx) {
        if (!this.snowFxIds.length) { const fid = this.atlas.registry?.ids.sprites.tryId("fx_snow_far"); if (fid !== undefined) { this.atlas.retainSprite(fid); this.snowFxIds = [fid]; } }
      } else if (this.snowFxIds.length) { for (const fid of this.snowFxIds) this.atlas.releaseSprite(fid); this.snowFxIds = []; } }
    // Pack C: retain the streamed directional wind VFX atlases on demand while outdoors (0 bytes VRAM indoors / idle).
    { const outdoors = this.underground < 0.5;
      const wantWindFx = outdoors && (ws.wind > 0.04 || ws.rain > 0.01 || ws.snow > 0.01 || sv.fall > 0.2 || sv.spring > 0.2 || sv.summer > 0.2 || sv.winter > 0.2);
      if (wantWindFx) {
        if (!this.windFxIds.length) { const fid = this.atlas.registry?.ids.sprites.tryId("fx_ww_leaf_maple"); if (fid !== undefined) { this.atlas.retainSprite(fid); this.windFxIds = [fid]; } }
      } else if (this.windFxIds.length) { for (const fid of this.windFxIds) this.atlas.releaseSprite(fid); this.windFxIds = []; }
      const wantRibbons = outdoors && (ws.wind >= 0.22 || ws.snow >= 0.4 || ws.rain >= 0.4);
      if (wantRibbons) {
        if (!this.windRibbonIds.length) { const fid = this.atlas.registry?.ids.sprites.tryId("fx_ww_gust_summer"); if (fid !== undefined) { this.atlas.retainSprite(fid); this.windRibbonIds = [fid]; } }
      } else if (this.windRibbonIds.length) { for (const fid of this.windRibbonIds) this.atlas.releaseSprite(fid); this.windRibbonIds = []; } }
    this.sprites.season = sv; this.sprites.seasonSnowCap = Math.max(sv.snow * 1.15, sf.snow * 0.9, this.snowDepth);
    const sWind = seasonWindProfile(sv, ws.storm);
    const gust = windGustFactor(this.time, ws.storm, Math.max(ws.wind, sw.strength));
    this.sprites.windVec[0] = sw.sx; this.sprites.windVec[1] = Math.min(1.8, sw.strength * sWind.ampMul * gust);
    this.sprites.windDir[0] = sw.sx; this.sprites.windDir[1] = sw.sy; this.sprites.windDir[2] = sWind.freqMul; this.sprites.windDir[3] = sWind.stiffBias;
    this.sprites.windSpeed = wSpeed; this.sprites.windDirName = sw.dirName;
    this.weatherFx.viewQuarter = this.iso.view ?? 0; this.weatherFx.seasonName = WIND_SEASON_NAMES[sv.art]; this.weatherFx.seasonWeights = sv; this.weatherFx.localTempC = this.precipTempC;
    this.terrain.surfaceStyle = { puddles: su.puddles, wetDarken: su.wetDarken, skyRefl: su.skyReflection };
    // lightning during storms — and during heat lightning (ADR-796: dryLightning carries the
    // bolts with no precipitation; rain/snow levels stay 0 for that kind)
    this.flash = Math.max(0, this.flash - dt * 4);
    const wantLightningFx = style.lightning.enabled && (ws.storm > 0.2 || ws.dryLightning > 0.2);
    // ADR-842: retain streamed nature_lightning while storm/dryLightning is active so 250ms bolts never miss their first fetch.
    if (wantLightningFx) {
      if (!this.lightningFxIds.length) { const lid = this.atlas.registry?.ids.sprites.tryId("fx_lightning"); if (lid !== undefined) { this.atlas.retainSprite(lid); this.lightningFxIds = [lid]; } }
    } else if (this.lightningFxIds.length) { for (const lid of this.lightningFxIds) this.atlas.releaseSprite(lid); this.lightningFxIds = []; }
    if (wantLightningFx) {
      // ADR-866: ambient lightning is sheet lightning only — a distant flash with no bolt and no
      // thunder, at a reduced rate. Real bolts (with distance-delayed thunder) arrive through
      // strikeLightning() from the server's LightningStruck event, at the strike's real position.
      this.nextBolt -= dt;
      if (this.nextBolt <= 0) {
        this.flash = Math.max(this.flash, SHEET_LIGHTNING_FLASH); this.nextBolt = sheetLightningInterval(style.lightning.meanIntervalSec, Math.random());
      }
    }
    // ADR-246: Art's weather sprites (snowflakes, blizzard gusts, heat haze) from the ADR-239 weather
    { const r = this.rect, hw0 = this.iso.tileW / 2, hh0 = this.iso.tileH / 2; const t = (sx: number, sy: number): [number, number] => { const w = screenToWorld(sx, sy, 0, this.iso); return [w.x, w.y]; };
      const a = t(r.x0, r.y0), b = t(r.x1, r.y0), c = t(r.x0, r.y1), d = t(r.x1, r.y1); const reg = this.atlas.registry;
      const wv = Math.min(2, wSpeed / Math.max(0.1, style.wind.refSpeed)); this.weatherFx.scale = this.quality.tier.particles; this.weatherFx.seasonScale = this.capabilities.mobile ? 0.5 : 1; // ADR-750
      // ADR-799: season-long ambient life (fireflies / leaves / petals / dust) — the habitat
      // sampler reads one ground tile per spawn attempt, never per frame.
      const tm = this.tilemap;
      this.weatherFx.update(this.vfx, (k) => reg?.ids.sprites.tryId(k), wr.kind, ws, day.daylight, { x: Math.cos(wDir) * wv, y: Math.sin(wDir) * wv },
        { x0: Math.min(a[0], b[0], c[0], d[0]), x1: Math.max(a[0], b[0], c[0], d[0]), y0: Math.min(a[1], b[1], c[1], d[1]), y1: Math.max(a[1], b[1], c[1], d[1]), tiles: ((r.x1 - r.x0) * (r.y1 - r.y0)) / (2 * hw0 * hh0) }, dt, undefined,
        { summer: sv.summer, fall: sv.fall, spring: sv.spring, windLevel: ws.wind, outdoors: 1 - this.underground,
          // ADR-807: insect habitat samplers ride the same one-tile-read-per-spawn-attempt
          // discipline; moth light spots are collected from the LightSource store only
          // when a moth spawn is attempted (the callback runs on spawn, not per frame).
          lightSpots: () => { const ls = world.store(LightSource); const tr = world.store(Transform); const out: { x: number; y: number }[] = [];
            for (let k = 0; k < ls.size && out.length < 24; k++) { if (!(ls.data.intensity[k]! > 0) || !(ls.data.radius[k]! > 0)) continue; const ts = tr.slot(entityIndex(ls.dense[k]!)); if (ts < 0) continue; out.push({ x: tr.data.x[ts]!, y: tr.data.y[ts]! }); } return out; },
          ...(tm ? { habitat: (x: number, y: number) => fireflyHabitat(tm.getTile(Math.floor(x), Math.floor(y))),
            butterflyHabitat: (x: number, y: number) => butterflyHabitat(tm.getTile(Math.floor(x), Math.floor(y))),
          ...(this.microBiomeAt ? { microBiomeAt: (x: number, y: number) => this.microBiomeAt!(Math.floor(x), Math.floor(y)) } : {}),
            dragonflyHabitat: (x: number, y: number) => dragonflyHabitat(tm.getTile(Math.floor(x), Math.floor(y))) } : {}) }); }

    { const up = this.fallback.recover(this.totalFrames); if (up !== null) this.recoverFallback(up); }
    // texel footprint from zoom x device DPR, not the governor's resScale: a quality tier change must never trigger an atlas re-tier
    this.atlas.setCharFootprint(atlasFootprint(this.camera.zoom, this.lastCss[2] || this.camera.dpr));
    if (this.totalFrames >= 30 && this.totalFrames % 30 === 0) void this.atlas.retier(this.totalFrames).then((r) => { if (r) { this.w = 0; console.info(`[render] re-tiered atlases: ${this.atlas.tiers.hot.length} hot x${this.atlas.tiers.hotScale}`); } }, (e: unknown) => reportRenderError("atlas retier", e));
    if (this.tilemap) {
      // ADR-577: the terrain build budget never defers the chunk the player is standing in.
      const fe = this.sprites.focusEntity;
      const trs = world.store(Transform);
      const ts = fe >= 0 && world.isAlive(fe) ? trs.slot(entityIndex(fe)) : -1;
      if (ts >= 0) this.terrain.setFocusChunk(tileToChunk(Math.floor(trs.data.x[ts]!)), tileToChunk(Math.floor(trs.data.y[ts]!)));
      else this.terrain.clearFocusChunk();
      this.terrain.sync(this.tilemap);
    }
    this.camera.viewUniform(this.viewU);
    const rect = this.camera.visibleRect(0, this.rect);
    // Camera-relative depth range: precision independent of world size / streaming.
    const hh = this.iso.tileH / 2;
    const minKey = rect.y0 / hh - 64, maxKey = (rect.y1 + 2048) / hh + 64;
    this.depthU[0] = minKey; this.depthU[1] = 1 / (maxKey - minKey);
    // Keep preparing while pages settle: a later atlas revision invalidates all destination meshes.
    if (this.prepareQuarter && this.tilemap) this.tiles.prepareView(this.tilemap, this.atlas, this.activeKeys);
    this.updateBuildingTiers(world, rect);
    pt.split("prep", performance.now()); // section 0 (day/weather/season/tiers) ends here
    this.sprites.prepare({
      world, alpha, rect, atlas: this.atlas, depthMin: minKey, depthRange: maxKey - minKey, tickHz: this.tickHz, style,
      bindings: this.bindings, spatial: this.spatial, activeKeys: this.activeKeys, grid: this.grid, groundZAt: this.tilemap ? (x: number, y: number) => tileHeight(this.tilemap!, x, y) : undefined, pieceAnchor: this.pieceAnchor,
      transformSource: this.transformSource, vfx: this.vfx, now: this.time, statusFx: this.statusHook, zoom: this.camera.zoom,
    });
    pt.split("sprites", performance.now());
    this.sprites.upload();
    pt.split("upload", performance.now());
    pass("prep");
    // ADR-650: band the lightmap to the focus entity's floor (lights on other floors spill
    // through openings or stay dark); terrain height is read raw — light floors and piece
    // levels share the unclamped convention (a canyon house's floor 0 sits at its terrain).
    let lightFocusLevel = 0;
    if (this.lights.occlusion) {
      this.lights.groundZAt = this.tilemap ? this.boundGroundZAt : undefined;
      const fe = this.sprites.focusEntity; const trs = world.store(Transform);
      const ts = fe >= 0 && world.isAlive(fe) ? trs.slot(entityIndex(fe)) : -1;
      if (ts >= 0) lightFocusLevel = terrainZToFloor(trs.data.z[ts]!, this.tilemap ? tileHeight(this.tilemap, Math.floor(trs.data.x[ts]!), Math.floor(trs.data.y[ts]!)) : 0);
    }
    this.emitterCtxScratch.emitter = this.bindings.emitter; this.emitterCtxScratch.lit = this.bindings.lit; this.emitterCtxScratch.kinds = this.emitterKinds;
    this.lights.prepare(world, alpha, rect, this.settings.lights, this.transformSource, this.emitterCtxScratch, lightFocusLevel);
    pt.split("lightsPrep", performance.now());

    // --- 1. scene pass ---------------------------------------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    this.drawBufs[0] = gl.COLOR_ATTACHMENT0; this.drawBufs[1] = gl.COLOR_ATTACHMENT1; gl.drawBuffers(this.drawBufs);
    gl.viewport(0, 0, this.w, this.h);
    gl.depthMask(true);
    { const bg = this.backdrop ?? day.sky; const c = this.clearScratch; if (this.transparent) { c[0] = c[1] = c[2] = c[3] = 0; } else { c[0] = bg[0]; c[1] = bg[1]; c[2] = bg[2]; c[3] = 1; } gl.clearBufferfv(gl.COLOR, 0, c); }
    gl.clearBufferfv(gl.COLOR, 1, this.zeroRgba);
    // depth-only attachment (DEPTH_COMPONENT24/16): clear DEPTH, not DEPTH_STENCIL. Clearing DEPTH_STENCIL with no stencil
    // left depth uncleared on some ANGLE/Mali drivers -> every terrain/sprite fragment failed LESS (only the sky clear showed)
    gl.clearBufferfv(gl.DEPTH, 0, this.oneDepth);
    this.sink?.sceneBegin(this.clearScratch, this.w, this.h);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);
    if (this.tilemap) {
      // ADR-249: the vertex-colour mesh is only the under-layer (cliff fill / unloaded-art fallback) when textured tiles draw:
      // push it back with a polygon offset so the tile art (gt_ land, water, ice) always wins the LEQUAL test instead of
      // z-fighting it (hid gt water/land on some depth buffers; the fall-grass mosaic / seam lines).
      const textured = this.texturedTerrain && TileTerrain.available(this.atlas);
      const reg = this.atlas.registry;
      this.terrain.waterfallArt = !!reg && waterfallArtResident((k) => reg.ids.sprites.tryId(k) !== undefined);
      // ADR-507: opaque tile art FIRST, then the offset-back vertex-colour mesh, then the blended impact overlays.
      // Every pixel still resolves to the nearest surface with the tile art winning ties (tiles LEQUAL among
      // themselves, mesh pushed back by the polygon offset and tested LESS), so the image is unchanged — but the
      // mesh's (noise / season / puddle) fragments under the tile art now fail the early depth test instead of
      // being shaded and then overdrawn: one full-screen ground pass less fill on phones.
      const first = textured && this.tilesFirst;
      if (textured && !first) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 8); this.tiles.deferOverlays = false; } // pre-ADR-507 order (A/B knob)
      if (first) {
        gl.depthFunc(gl.LEQUAL); this.tiles.deferOverlays = true;
        this.tiles.draw(this.tilemap, this.atlas, this.viewU, this.depthU, rect, this.time, stats, this.terrain.surface, this.terrain.perChunk, this.terrain.surfaceStyle, this.activeKeys);
        gl.depthFunc(gl.LESS);
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 8);
      }
      this.terrain.draw(this.viewU, this.depthU, rect, this.time, stats, this.activeKeys);
      if (textured) gl.disable(gl.POLYGON_OFFSET_FILL);
      if (first) { gl.depthFunc(gl.LEQUAL); this.tiles.drawOverlays(this.atlas, stats); gl.depthFunc(gl.LESS); }
      else if (textured) {
        gl.depthFunc(gl.LEQUAL);
        this.tiles.draw(this.tilemap, this.atlas, this.viewU, this.depthU, rect, this.time, stats, this.terrain.surface, this.terrain.perChunk, this.terrain.surfaceStyle, this.activeKeys);
        gl.depthFunc(gl.LESS);
      }
      if (this.onTerrainFrame || this.sink) { const ta: TerrainFrameArgs = { view: this.viewU, depth: this.depthU, rect, time: this.time, activeKeys: this.activeKeys, viewPx: [this.w, this.h], // ADR-656 parity hook (QA only) / ADR-657 sink
        textured, first, tiles: this.tiles, map: this.tilemap, atlas: this.atlas, surface: this.terrain.surface, perChunk: this.terrain.perChunk, sstyle: this.terrain.surfaceStyle };
        this.onTerrainFrame?.(this.terrain, ta); this.sink?.terrain(this.terrain, ta); }
    }
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.sprites.drawStatic(this.viewU, this.depthU, this.atlas, this.time, this.time, rect, this.activeKeys, style, stats);
    let shadowArgs: SpriteFrameArgs["shadow"] = null;
    if (this.settings.shadows && style.shadowMode !== "none") {
      gl.depthMask(false); gl.depthFunc(gl.LEQUAL);
      const base = style.shadowMode === "blob" ? style.blobShadow.alpha * (0.45 + 0.55 * day.daylight) : day.shadowAlpha;
      let sa = base * (1 - 0.6 * Math.max(fogLightingLevel(ws), ws.rain)); let dir: readonly [number, number] = day.shadowDir;
      // ADR-664: the sun (or a faint moon) casts each sprite's own silhouette, true-north / season / camera-rotation correct
      const q = this.sunShadows ? (this.sunQ ?? (this.quality.sunFallback && !this.sunForce ? 0 : this.quality.tier.sunShadows)) : 0; // ADR-664: blob when Auto misses budget at low
      if (q > 0 && style.shadowMode === "blob") {
        const sun = computeSun(day.hours, sv, this.iso, { overcast: Math.max(ws.rain, fogLightingLevel(ws), ws.snow * 0.7), storm: ws.storm, underground: this.underground, moon: day.moon.light, maxLen: this.sunMaxLen ?? this.quality.tier.sunMaxLen }, this.sun);
        this.sunInfoScratch.soft = sun.soft; this.sunInfoScratch.q = q; this.sunInfoScratch.interiorAlpha = sa; this.sprites.sun = this.sunInfoScratch; sa = sun.alpha; dir = sun.dir;
      } else this.sprites.sun = null;
      this.sprites.draw("shadow", this.viewU, this.depthU, this.atlas, this.time, ws.wind, dir, sa, style, stats);
      gl.depthMask(true); gl.depthFunc(gl.LESS);
      this.shadowArgsScratch.wind = ws.wind; this.shadowArgsScratch.dir = dir; this.shadowArgsScratch.alpha = sa; shadowArgs = this.shadowArgsScratch;
    } else this.sprites.sun = null;
    this.sprites.draw("sprite", this.viewU, this.depthU, this.atlas, this.time, ws.wind + 0.15, day.shadowDir, 1, style, stats);
    this.sprites.drawSilhouette(this.viewU, this.depthU, this.atlas, this.time, ws.wind + 0.15, style, stats);
    this.sprites.drawLate(this.viewU, this.depthU, this.atlas, this.time, ws.wind + 0.15, style, stats);
    if (this.onSpriteFrame || this.sink) { const sa: SpriteFrameArgs = { view: this.viewU, depth: this.depthU, atlas: this.atlas, time: this.time, rect, activeKeys: this.activeKeys, style,
      shadow: shadowArgs, spriteWind: ws.wind + 0.15, spriteDir: day.shadowDir, viewPx: [gl.drawingBufferWidth, gl.drawingBufferHeight] };
      this.onSpriteFrame?.(this.sprites, sa); this.sink?.sprites(this.sprites, sa); }
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    pass("scene");
    pt.split("scene", performance.now());
    const clearBg = this.backdrop ?? day.sky;

    // --- 2. light pass ---------------------------------------------------------------------
    const amb = this.ambScratch; amb[0] = day.ambient[0]; amb[1] = day.ambient[1]; amb[2] = day.ambient[2]; // weather already applied (dimForWeather)
    const lightStrength = style.daylightLightScale + (1 - style.daylightLightScale) * day.glow;
    this.lights.draw(this.viewU, amb, lightStrength, this.time, stats); // fires/lamps swell as it darkens
    if (this.onLightFrame || this.sink) { const la: LightPassArgs = { view: this.viewU, ambient: [amb[0]!, amb[1]!, amb[2]!], strength: lightStrength, time: this.time }; // ADR-656 parity hook (QA only) / ADR-657 sink
      this.onLightFrame?.(this.lights, la); this.sink?.lights(this.lights, la); }

    pass("light");
    pt.split("light", performance.now());
    // --- 3. composite ----------------------------------------------------------------------
    const bloomOn = style.bloom.strength > 0 && !diag.safe && this.quality.tier.bloom;
    if (bloomOn) { this.bloom.draw(this.sceneTex!, this.emisTex!, style.bloom.radiusPx, stats); this.sink?.bloom(style.bloom.radiusPx); }
    if (bloomOn) pt.split("bloom", performance.now()); else pt.zero("bloom"); // off: no time attributed (last stays at the split)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.w, this.h);
    let lutA = this.styleLut, lutB: LutBinding | null = null, lutMix = 0;
    if (kf) { const a = this.gradingKeyframes[kf.a]!.lut, b = this.gradingKeyframes[kf.b]!.lut; const la = a ? this.luts.get(a) : undefined, lb = b ? this.luts.get(b) : undefined;
      if (la && lb) { lutA = la; lutB = lb; lutMix = kf.t; } else if (la || lb) { lutA = (la ?? lb)!; } }
    const night = Math.max(0, Math.min(1, Math.max(day.glow, 1 - (amb[0] + amb[1] + amb[2]) / 1.6)));
    if (bloomOn) pass("bloom");
    const visNow = visibilityFromWeather(ws); // ADR-756: fog / storm / snow / rain shorten sight
    const cp: CompositeParams | null = diag.safe ? null : {
      ambient: amb, fog: this.settings.fog ? ws.fog : 0, haze: day.haze, storm: ws.storm, night, wind: ws.wind, time: this.time,
      vis: this.settings.fog ? visNow.strength : 0, visRadius: visNow.radius,
      fogDensity: this.settings.fog ? fogDensityLevel(ws) : 0, fogTier: this.settings.fog ? fogTierLevel(ws) : 0, // three fog densities (2 = Heavy Fog, the original look)
      origin: (this.compOriginScratch[0] = rect.x0, this.compOriginScratch[1] = rect.y1, this.compOriginScratch), size: (this.compSizeScratch[0] = rect.x1 - rect.x0, this.compSizeScratch[1] = rect.y0 - rect.y1, this.compSizeScratch), style,
      fogColor: kf ? this.mixFog(kf.fog, day.fog) : day.fog,
      bloom: bloomOn ? this.bloom.output : null, bloomStrength: style.bloom.strength * (1 + (style.bloom.nightBoost - 1) * night),
      lutA, lutB, lutMix, transparent: this.transparent, flash: this.flash * style.lightning.flash,
      cloudOffset: (this.compCloudScratch[0] = this.cloudOff[0]!, this.compCloudScratch[1] = this.cloudOff[1]!, this.compCloudScratch), cloudAlpha: cloudShadowAlpha(style.clouds.alpha, ws.cloud, day.daylight), // ADR-867: live cloud cover drives the (previously zeroed) cloud shadows
      heat: this.lights.heat, heatCount: this.lights.heatCount, shimmerTex: this.shimmerTex,
    };
    if (!cp) this.composite.drawSafe(this.sceneTex!, this.emisTex!, this.lights.tex!, this.transparent);
    else this.composite.draw(this.sceneTex!, this.emisTex!, this.lights.tex!, cp);
    if (this.onCompositeFrame || this.sink) { const cf: CompositeFrameArgs = { params: cp, scene: this.sceneTex!, emissive: this.emisTex!, light: this.lights.tex!, w: this.w, h: this.h, // ADR-657 parity hook (QA only) / sink
      lightSize: this.lights.size, bloomSize: this.bloom.size, shimmerSize: this.shimmerSize, transparent: this.transparent, bloomRadiusPx: style.bloom.radiusPx };
      this.onCompositeFrame?.(cf); this.sink?.composite(cf); }
    stats.drawCalls++;
    pass("composite");
    pt.split("composite", performance.now());
    if (this.sink) { /* ADR-657: no GL pixels to read back (null GL); the WebGPU frame reports its own submit */ }
    else if (probe) this.probe(stats, clearBg);
    else if (this._sync) this.watch(stats);

    // --- 4. weather particles --------------------------------------------------------------
    const weatherWindStr = Math.max(ws.wind, sw.strength) * gust;
    const pws = sleetBlendLevels(ws, this.precipTempC, wr.kind); // Pack C: sleet = 50/50 rain + snow blend near freezing
    if (this.settings.weather) this.weather.draw(this.w, this.h, this.camera.x * this.camera.scale, this.camera.y * this.camera.scale, this.camera.dpr, pws, this.time, amb, stats, this.quality.tier.weather, this.windDirPair, weatherWindStr);
    if (this.settings.weather && this.sink) this.sink.weather({ w: this.w, h: this.h, camX: this.camera.x * this.camera.scale, camY: this.camera.y * this.camera.scale, scale: this.camera.dpr, time: this.time, wind: weatherWindStr, windDir: this.windDirPair },
      weatherDraws(this.w, this.h, pws, amb, this.quality.tier.weather, this.weather));
    const submitted = this.sink ? this.sink.end() : true;
    if (this.settings.weather) pt.split("weather", performance.now()); else pt.zero("weather");

    stats.staticChunks = this.sprites.staticChunksDrawn; stats.staticInstances = this.sprites.staticInstances;
    // ADR-795: diag hitch counters — this frame's terrain builds (deltas of TileTerrain's cumulative
    // counters) and the atlas page-in backlog, so a ?diag=1 screenshot can attribute a hitch.
    stats.terrainBuilds = this.tiles.buildTotal - this.prevTerrainBuilds; this.prevTerrainBuilds = this.tiles.buildTotal;
    stats.terrainBuildMs = this.tiles.buildMsTotal - this.prevTerrainBuildMs; this.prevTerrainBuildMs = this.tiles.buildMsTotal;
    stats.terrainVisitBuilds = this.tiles.visitTotal - this.prevTerrainVisitBuilds; this.prevTerrainVisitBuilds = this.tiles.visitTotal; // ADR-797: visible-path builds this frame
    const pq = this.atlas.pageInBacklog; stats.pageQueue = pq.queue; stats.pageInflight = pq.inflight;
    this.gpuTimerEnd(); if (this.gpuTimer?.ms !== undefined) stats.gpuMs = this.gpuTimer.ms; // ADR-915: last completed frame's GPU ms
    stats.cpuMs = performance.now() - t0;
    this.atlas.noteFrameTime(stats.cpuMs); // ADR-545: page-in runs boosted while frames leave headroom (<= PAGE_IN_FRAME_BUDGET_MS), base 2 while busy
    stats.phases = pt.ms; // ADR-381: shared record — the diag overlay reads the last frame's splits
    if (this.tilemap && this.w > 0 && this.h > 0 && !this.atlas.settling && !gl.isContextLost() && submitted) { this.prepareQuarter = false; this.completeFrames++; }
  }


  /** ADR-915: start this frame's GPU timer query; collect the previous frame's if ready. */
  private gpuTimerBegin(): void {
    const gl = this.glc;
    if (this.gpuTimer === undefined) {
      const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
      this.gpuTimer = { ext: ext ?? { TIME_ELAPSED_EXT: 0, GPU_DISJOINT_EXT: 0 }, q: null, active: false, ms: undefined };
      if (!ext) return;
    }
    const gt = this.gpuTimer; if (!gt.ext.TIME_ELAPSED_EXT) return;
    if (gt.q) {
      if (gl.getQueryParameter(gt.q, gl.QUERY_RESULT_AVAILABLE) && !gl.getParameter(gt.ext.GPU_DISJOINT_EXT)) gt.ms = Number(gl.getQueryParameter(gt.q, gl.QUERY_RESULT)) / 1e6;
      else if (!gl.getQueryParameter(gt.q, gl.QUERY_RESULT_AVAILABLE)) return; // still in flight: keep it, skip this frame
      gl.deleteQuery(gt.q); gt.q = null;
    }
    gt.q = gl.createQuery(); if (gt.q) { gl.beginQuery(gt.ext.TIME_ELAPSED_EXT, gt.q); gt.active = true; }
  }
  private gpuTimerEnd(): void { const gt = this.gpuTimer; if (gt?.active && gt.ext.TIME_ELAPSED_EXT) { this.glc.endQuery(gt.ext.TIME_ELAPSED_EXT); gt.active = false; } }

  /** Blank-frame watchdog check (whole session): flat scene + output while instances were drawn -> fallback step. */
  private watch(stats: FrameStats): void {
    // ADR-148: async readback (PBO + fence) queued on the due frame and collected a few frames later without a CPU/GPU
    // stall (the old synchronous readPixels drained the pipeline once a second: a periodic hitch)
    const rb = this.watchRb ??= new AsyncReadback(this.glc);
    // ADR-848: quiet = camera still for QUIET_FRAMES frames (standing / paused / menu): the only moment the first check's getBufferSubData runs when frames are never calm
    const cam = this.camera; this.watchStill = Math.abs(cam.x - this.watchCamX) < 0.01 && Math.abs(cam.y - this.watchCamY) < 0.01 ? this.watchStill + 1 : 0; this.watchCamX = cam.x; this.watchCamY = cam.y;
    if (rb.pending || rb.collecting) {
      const px = rb.poll(); if (!px) return; const at = this.watchAt; this.watchAt = undefined; if (!at) return;
      const n = SAMPLE_POINTS.length; const scene = px.slice(0, n), output = px.slice(n, 2 * n);
      // ADR-159/832: getError is a synchronous GPU-process round trip; skip it during steady normal play on mobile unless an OOM/blank/fallback is already active.
      const err = this.atlas.syncChecks && (this.atlas.hasFault || this.watchdog.blanks > 0 || this.fallback.step > 0) ? this.glc.getError() : this.glc.NO_ERROR;
      if (err === this.glc.OUT_OF_MEMORY) this.fault("frame", "GL_OUT_OF_MEMORY during the frame");
      if (this.watchdog.sample(at.frame, scene, output, at.instances)) this.fault("watchdog", `flat frame ${this.watchdog.consecutive}x in a row (${at.instances} instances)`);
      else if (at.instances > 0 && this.watchdog.blanks === 0 && this.fallback.step === 0 && !this.atlas.hasFault) this.watchVerified = true;
      return;
    }
    // ADR-840: once 3 consecutive clean checks prove the pipeline is healthy (no blanks, no fallback,
    // no atlas fault), stop steady-state PBO readbacks during normal gameplay to eliminate periodic
    // gl.getBufferSubData() GPU-process IPC stalls. Re-armed on resize / fallback / context restore.
    if (this.watchVerified && !this.diagState.enabled && !this.atlas.hasFault && this.fallback.step === 0) return;
    // ADR-846: the first check waits for the entry to settle (calm frame, >= 20 s) — its readback stalled the main thread 168-349 ms at t+6..17 s. Diag runs keep the old cadence.
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const frameMs = this.watchPrevAt > 0 ? nowMs - this.watchPrevAt : 0; this.watchPrevAt = nowMs;
    if (this.watchdog.checks === 0 && !this.diagState.enabled) {
      if (this.totalFrames < this.watchdog.startFrame || this.watchdog.deferFirst(nowMs, frameMs, this.watchStill >= QUIET_FRAMES)) return;
    } else if (!this.watchdog.due(this.totalFrames)) return;
    if (this.watchdog.checks >= 3 && this.watchdog.blanks === 0 && this.fallback.step === 0 && (++this.watchSteadySkip % 5) !== 0) return;
    const pts = SAMPLE_POINTS.map(([x, y]) => [Math.min(this.w - 1, Math.floor(x * this.w)), Math.min(this.h - 1, Math.floor(y * this.h))] as [number, number]);
    if (rb.start([{ fbo: this.sceneFbo, pts }, { fbo: null, pts }])) this.watchAt = { frame: this.totalFrames, instances: this.solidInstances(stats) };
  }
  private watchStill = 0; private watchCamX = NaN; private watchCamY = NaN;
  private watchPrevAt = 0; private watchRb: AsyncReadback | undefined; private watchAt: { frame: number; instances: number } | undefined; private watchSteadySkip = 0; private watchVerified = false;

  /** ADR-749: instances the empty-scene diag / watchdog may expect to see: transient vfx (weather, season particles) can sit over an
   *  empty boot or menu frame without anything else drawn, so they never count (a phone was dropped to safe mode by 3-4 petals). */
  private solidInstances(stats: FrameStats): number { return Math.max(0, stats.sprites + stats.staticInstances + stats.tiles - this.vfx.active.length); }

  /** Frame-1/60 readback: a few pixels of the scene FBO, lightmap and final output; empty scene with draws -> onError + one safe retry. */
  private probe(stats: FrameStats, bg: readonly number[]): void {
    const gl = this.glc; const d = this.diagState;
    const read = (fbo: WebGLFramebuffer | null, w: number, h: number): Rgba[] => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); if (fbo) gl.readBuffer(gl.COLOR_ATTACHMENT0);
      const px = new Uint8Array(4);
      const out = SAMPLE_POINTS.map(([x, y]) => { gl.readPixels(Math.min(w - 1, Math.floor(x * w)), Math.min(h - 1, Math.floor(y * h)), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return [px[0]!, px[1]!, px[2]!, px[3]!] as Rgba; });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); return out;
    };
    const lw = (this.lights as unknown as { w: number; h: number });
    const instances = this.solidInstances(stats);
    const clear: Rgba = [Math.round(Math.min(1, bg[0]!) * 255), Math.round(Math.min(1, bg[1]!) * 255), Math.round(Math.min(1, bg[2]!) * 255), 255];
    const scene = read(this.sceneFbo, this.w, this.h);
    const r: DiagReadback = { frame: this.frameCount, scene, light: read(this.lights.fbo, lw.w, lw.h), output: read(null, this.w, this.h), clear, instances, drawCalls: stats.drawCalls, empty: isEmptyScene(scene, clear) };
    d.passErrors.readback = glErrorName(gl.getError());
    d.readbacks.push(r); if (d.readbacks.length > 4) d.readbacks.shift();
    const a = this.atlas.diagInfo;
    d.textures = { atlasLayers: a.layers, atlasLayerSize: a.layerSize, atlasLevels: a.levels, atlasDownscale: a.downscale, pool: a.pool, uploadErrors: a.errors };
    if (d.enabled) console.info("[render] diag\n" + this.diagReport());
    if (r.empty && instances > 0) {
      const retry = !d.safe && d.autoSafe === 0;
      const msg = `scene FBO empty on frame ${r.frame} (all samples = clear ${clear.slice(0, 3).join(",")}) although ${instances} instances / ${stats.drawCalls} draws were submitted` + (retry ? "; retrying in safe mode (?gl=safe)" : "");
      d.messages.push(msg); this.emit({ kind: "diag", message: msg, detail: this.diagReport() });
      if (retry) { this.fallback.atLeast(FallbackStep.Safe); this.applyFallback(FallbackStep.Safe); }
    }
  }

  /** Plain-text diagnostics for the client's ?diag=1 overlay (capabilities, atlas/FBO status, per-pass errors, readbacks). */
  /** Plain-text diagnostics; safe to call at any time, including before frame 1 (no readbacks yet). */
  /** Client-fed scene info (entities, player, camera target, local server, snapshots, last error) for diagReport(). */
  sceneDiag: SceneDiag | undefined;
  diagReport(): string {
    const c = this.capabilities;
    let vramMB: number | undefined; try { const t = this.vram?.totalMB; if (Number.isFinite(t)) vramMB = Math.round(t); } catch { /* atlas not ready */ }
    try {
      const r = formatDiagReport(this.diagState, { renderer: c.renderer, mobile: c.mobile, precision: c.precision.fragment, budgetMB: c.textureBudgetMB, ...(vramMB !== undefined ? { vramMB } : {}), fallbacks: c.fallbacks, problems: c.problems });
      const a = this.atlas; const sp = this.sprites;
      const t = a.tiers; const fi = a.fitInfo;
      const tierLine = `tiers: hot x${t.hotScale} (${t.hot.length}), cold x${t.coldScale} (${t.cold.length}), side arrays x1/${1 << a.sideShift}, page @${a.currentPageScale}x; pool reserve ${fi.reserveMB}/${fi.reserveWantedMB} MB, demoted ${fi.demoted}${fi.pinned?.length ? `, x1-pinned ${fi.pinned.length}` : ""}${a.needsRetier ? ", RETIER pending" : ""}; ladder step ${this.fallback.step} (${this.fallback.name}); backbuffer ${this.w}x${this.h} @dpr ${this.camera.dpr.toFixed(3)} scale ${this.camera.scale.toFixed(3)}`;
      const extra = [this.quality.describe(), tierLine, `wear pool: ${a.wearPoolInfo}`, ...this.fallback.report(), this.watchdog.report(),
        `wearables: ${a.wearablesEnabled ? "on" : "OFF"}, page faults ${a.pageFaults}, budget refusals ${a.pageBudgetRefusals}; dressed cap ${Number.isFinite(sp.maxDressed) ? sp.maxDressed : "none"} (${sp.dressCapped} body-only last frame)`,
        ...sp.nearInfo.slice(0, sp.nearN).map((n) => `char ${n.d === 0 ? "LOCAL" : "near"} e${n.e} d=${n.d.toFixed(1)}t: tier x${n.scale} (dress-cap/ladder exempt), layers ${n.resident}/${n.layers} resident${n.missing.length ? ` missing [${n.missing.join(",")}]` : ""}`)].join("\n");
      const sc = this.sceneDiag; const hint = sc && sc.entities === 0 ? "\n! no entities replicated: nothing to draw (GPU is fine; check localServer/snapshots/lastError)" : "";
      const out = r + "\n" + extra + "\n" + formatSceneDiag(sc) + hint;
      return this.frameCount === 0 ? out + "\n(no frame rendered yet: readbacks appear after frames 1 and 60)" : out;
    } catch (e) { return `render diag unavailable: ${String(e)}`; }
  }

  private disposed = false;
  /** ADR-848: idempotent - a second call (abort teardown + owner dispose, or a late async continuation) never touches the lost context again. */
  get isDisposed(): boolean { return this.disposed; }
  dispose(): void {
    if (this.disposed) return; this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.onLost); this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.atlas.dispose();
    const ext = this.glc.getExtension("WEBGL_lose_context"); ext?.loseContext();
  }
}
