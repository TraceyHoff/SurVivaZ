/**
 * ADR-653 / ADR-654: the WebGPU renderer (engine route 1, slice 3) — skeleton + texture residency.
 *
 * Selected only by `?renderer=webgpu` (apps/client view.ts makeWebGpu); WebGL2 (IsoRenderer) stays the
 * default and Canvas2D is untouched. The client reaches this class through the same IsoRenderer cast it
 * uses for Canvas2DRenderer, so its PUBLIC SURFACE is pinned to IsoRenderer's at compile time
 * (test/adr653_webgpu_surface.test.ts: `WebGpuSurface` below must stay assignable) and at runtime — the
 * ADR-652 lesson: a second renderer surface drifts from the client's calls and fails silently on a device
 * CI cannot run.
 *
 * Stage status (each later stage replaces a stub here, never the client contract):
 *  - ADR-653 skeleton: device + canvas context, resize with the same clampDrawingBuffer budget as GL, a
 *    clear-colour present per frame (the time-of-day sky), device-loss -> sticky WebGL2 fallback.
 *  - ADR-654 residency: a real AtlasManager (the one residency brain) over WebGpuAtlasStorage — the same
 *    pools, LRU, deferred pool, scale pins, palette encoding and VRAM accounting as WebGL2, storing into
 *    GPUTextures. Entry warmups and page-ins therefore run for real on the device; vramStats feeds the
 *    same ?diag=1 lines.
 *  - ADR-655..657 (sprite pass, terrain + light, parity gates) draw from these textures.
 */
import { AssetManager, type World } from "@engine/core";
import { DEFAULT_ISO, type BuildingGrid, type ChunkedSpatialIndex, type IsoConfig, type TileMap } from "@engine/world";
import { IsoCamera } from "../camera.js";
import { AtlasManager } from "../assets/atlasManager.js";
import { basisTranscoder, setKtx2Transcoder } from "../assets/ktx2.js";
import { clampDrawingBuffer, type RenderCapabilities, type RenderError } from "../gl/capabilities.js";
import { newDiag, parseDiagFlag, type RenderDiag } from "../gl/diag.js";
import { BlankWatchdog, FallbackLadder, FallbackStep, FALLBACK_STEP_NAMES } from "../gl/fallback.js";
import { newStats, PhaseTimer, type FrameStats } from "../gl/util.js";
import type { SceneDepth } from "../gl/sceneTarget.js";
import { RENDER_COMPONENTS } from "../components.js";
import { DEFAULT_STYLE, mergeStyle, loadRenderTuning, type StyleConfig, type StylePatch } from "../style.js";
import { parseGradingKeyframes, lutSizeFromImage, type GradingKeyframe } from "../grading.js";
import { DEFAULT_EMITTER_KINDS, type EmitterVisual } from "../lighting.js";
import type { LutBinding } from "../composite.js";
import type { SurfaceProvider } from "../tilemap.js";
import type { GameplayBindings } from "../sprites.js";
import type { GrazedTiles } from "../grazedTiles.js";
import type { TransformSource } from "../transformSource.js";
import type { SceneDiag } from "../sceneDiag.js";
import type { LightOcclusionProvider } from "../lightOcclusion.js";
import type { PaletteEncoder } from "../assets/atlasManager.js";
import { WeatherState } from "../weather.js";
import { VfxLayer } from "../vfx.js";
import { WeatherFx } from "../weatherFx.js";
import { BurningFx, HearthFx } from "../burning.js";
import { ChimneySmoke } from "../building/chimney.js";
import { computeDayLighting, newDayLighting, type DayLighting } from "../timeOfDay.js";
import { readDayFraction, readDayNumber } from "../env.js";
import { isoZDepthFactor } from "../depth.js";
import { atlasPageScaleForPreset, loadPreset, parsePreset, QualityController, QUALITY_TIERS, type QualityPreset } from "../quality.js";
import { benchAdjust, deviceSignature, rememberLevel, startLevel } from "../deviceTier.js";
import type { RenderSettings, IsoRenderer } from "../IsoRenderer.js";
import { markWebGpuLost, type WebGpuAcquired } from "./acquire.js";
import { WebGpuAtlasStorage } from "./atlasStorage.js";

export interface WebGpuRendererOptions {
  iso?: IsoConfig;
  tilemap?: TileMap;
  assets?: AssetManager;
  paletteEncoder?: PaletteEncoder;
  lightOcclusion?: LightOcclusionProvider;
  tickHz?: number;
  transparent?: boolean;
  style?: StylePatch;
  pieceAnchor?: "center" | "front";
  onError?: (e: RenderError) => void;
  diag?: boolean;
  /** Called once when the device is lost after init (the client marks the tab and reloads onto WebGL2). */
  onDeviceLost?: (reason: string) => void;
}

/** WebGPU feature names -> the compressed families the KTX2 transcoder may target. */
export function webGpuCompressed(features: readonly string[], gl: RenderCapabilities["compressed"]): RenderCapabilities["compressed"] {
  const has = (f: string): boolean => features.includes(f);
  // a family is usable only when BOTH the device feature is enabled and the GL probe agreed the GPU decodes it
  // (the GL probe also carries the ?gl=safe / lowend vetoes the KTX2 path already honours)
  return { etc2: gl.etc2 && has("texture-compression-etc2"), astc: gl.astc && has("texture-compression-astc"), s3tc: gl.s3tc && has("texture-compression-bc"), bptc: gl.bptc && has("texture-compression-bc") };
}

/**
 * Capabilities for the WebGPU session: the GL probe's device class, budgets and DPR caps (so texture
 * budgets stay exactly what WebGL2 would pick on this device — 256 MB on the phone class), with the
 * renderer string, compressed families and texture limits taken from the WebGPU device.
 */
export function webGpuCapabilities(glCaps: RenderCapabilities, gpu: Pick<WebGpuAcquired, "features" | "limits" | "line">): RenderCapabilities {
  const maxTex = Math.min(glCaps.limits.maxTextureSize, gpu.limits.maxTextureDimension2D ?? 8192);
  const maxLayers = Math.min(glCaps.limits.maxArrayLayers, gpu.limits.maxTextureArrayLayers ?? 256);
  return {
    ...glCaps,
    renderer: `WebGPU (${gpu.line.replace(/^webgpu /, "")}) | GL probe: ${glCaps.renderer}`,
    compressed: webGpuCompressed(gpu.features, glCaps.compressed),
    limits: { ...glCaps.limits, maxTextureSize: maxTex, maxArrayLayers: maxLayers },
    atlasLayerSize: Math.min(glCaps.atlasLayerSize, maxTex),
    fallbacks: [...glCaps.fallbacks, "renderer: WebGPU (?renderer=webgpu)"],
    problems: [...glCaps.problems],
    flags: [...glCaps.flags],
  };
}

export class WebGpuRenderer {
  /** Backend tag (client: diag backend line, error log). */
  readonly kind = "webgpu" as const;
  /** ADR-655: same hook as IsoRenderer.onSpriteFrame (the WebGPU renderer has no GL sprite batch yet: never called). */
  /** ADR-656: same hook as IsoRenderer.onLightFrame (never called here yet). */
  /** ADR-656: same hook as IsoRenderer.onTerrainFrame (never called here yet). */
  onTerrainFrame: ((terrain: import("../tilemap.js").TilemapRenderer, a: import("./terrainParity.js").TerrainFrameArgs) => void) | undefined = undefined;
  onLightFrame: ((lights: import("../lighting.js").LightPass, a: import("./lightPass.js").LightPassArgs) => void) | undefined = undefined;
  /** ADR-657: same hook as IsoRenderer.onCompositeFrame. */
  onCompositeFrame: ((f: import("../composite.js").CompositeFrameArgs) => void) | undefined = undefined;
  onSpriteFrame: ((sprites: import("../sprites.js").SpriteBatch, f: import("./spritePass.js").SpriteFrameArgs) => void) | undefined = undefined;
  /** No WebGL context on this backend: every client GL readback path is already guarded on `gl` (ADR-652). */
  readonly gl = undefined;
  readonly camera: IsoCamera;
  readonly iso: IsoConfig;
  readonly zFactor: number;
  readonly atlas: AtlasManager;
  /** ADR-654: the GPUTexture storage behind `atlas` (the passes of ADR-655+ bind from it). */
  readonly storage: WebGpuAtlasStorage;
  readonly device: WebGpuAcquired["device"];
  readonly context: WebGpuAcquired["context"];
  readonly format: string;
  readonly gpuLine: string;
  get vram(): AtlasManager["vramStats"] { return this.atlas.vramStats; }
  readonly capabilities: RenderCapabilities;
  onError: ((e: RenderError) => void) | null = null;
  contextLost = false;
  backdrop: [number, number, number] | null = null;
  readonly transparent: boolean;
  readonly settings: RenderSettings = { lights: true, shadows: true, weather: true, fog: true };
  readonly quality = new QualityController(parsePreset(typeof location !== "undefined" ? new URLSearchParams(location.search).get("quality") : null) ?? loadPreset());
  heldFrames = 0;
  completeFrames = 0;
  readonly weatherState = new WeatherState();
  readonly vfx = new VfxLayer();
  readonly weatherFx = new WeatherFx();
  readonly burning = new BurningFx();
  readonly hearth = new HearthFx();
  readonly chimneySmoke = new ChimneySmoke();
  style: StyleConfig;
  stats: FrameStats = newStats();
  readonly phaseTimer = new PhaseTimer();
  lighting: DayLighting = computeDayLighting(0.5, undefined, newDayLighting());
  underground = 0;
  tilemap: TileMap | undefined;
  tickHz: number;
  pieceAnchor: "center" | "front";
  bindings: GameplayBindings = {};
  grid: BuildingGrid | undefined;
  spatial: { index: ChunkedSpatialIndex; activeKeys?: ReadonlySet<string> } | undefined;
  activeKeys: ReadonlySet<string> | undefined;
  transformSource: TransformSource | undefined;
  emitterKinds: Record<number, EmitterVisual> = { ...DEFAULT_EMITTER_KINDS };
  readonly surface = { wet: 0, snow: 0 };
  gradingKeyframes: GradingKeyframe[] = [];
  texturedTerrain = true;
  tilesFirst = true;
  onLightning: ((x: number, y: number) => void) | null = null;
  statusFx = { wet: { sprite: "fx_drip", rate: 1.2, lifetime: 0.6 }, cold: { sprite: "fx_breath_puff", rate: 0.8, lifetime: 1.0 }, heat: { sprite: "fx_sweat_drop", rate: 0.6, lifetime: 0.7 } };
  frameCount = 0;
  time = 0;
  freezeClock = false;
  timeScale = 1;
  readonly fallback = new FallbackLadder();
  readonly watchdog = new BlankWatchdog();
  static DRESS_CAP = 6;
  sceneDepth: SceneDepth = "none";
  sceneDiag: SceneDiag | undefined;
  /** ADR-650: light-travel provider, held for the ADR-656 light pass. */
  readonly lightOcclusion: LightOcclusionProvider | null;

  // ---- state the later passes consume (recorded now so the client contract is complete) ----
  private focusEntity = -1;
  private characterOpts: Partial<{ outline: "union" | "body"; minorLayerMinZoom: number; outlineWidthPx: number; outlineColor: [number, number, number, number] }> = {};
  private interior: { regions: readonly unknown[]; floorIds: ReadonlySet<number>; wallSprite: number; cut: boolean } | null = null;
  private grazed: { at?: ((tx: number, ty: number) => boolean) | undefined; rev: number; tiles?: GrazedTiles } = { rev: 0 };
  private surfaceProvider: SurfaceProvider | undefined;
  private shimmer: WebGLTexture | null = null;
  private luts = new Map<string, LutBinding>();
  private diagState: RenderDiag;
  private totalFrames = 0;
  private lastNow = -1;
  private lastCss: [number, number, number] = [0, 0, 1];
  private w = 0; private h = 0;
  private _sync = true;
  private onDeviceLost: ((reason: string) => void) | undefined;
  private lostReason = "";

  constructor(readonly canvas: HTMLCanvasElement, gpu: WebGpuAcquired, glCaps: RenderCapabilities, opts: WebGpuRendererOptions = {}) {
    this.device = gpu.device; this.context = gpu.context; this.format = gpu.format; this.gpuLine = gpu.line;
    this.transparent = opts.transparent ?? false;
    if (opts.onError) this.onError = opts.onError;
    this.onDeviceLost = opts.onDeviceLost;
    const caps = (this.capabilities = webGpuCapabilities(glCaps, gpu));
    this.diagState = caps.diag = newDiag(opts.diag ?? parseDiagFlag(typeof location !== "undefined" ? location.search : undefined), caps.safe);
    { // ADR-116 Auto start, identical to IsoRenderer (same device class / ceiling / remembered level)
      const dv = caps.device; const sig = deviceSignature({ renderer: glCaps.renderer, userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "" });
      const st = startLevel(dv, sig, caps.flags.includes("high") || caps.lowEnd ? 2 : 3);
      this.quality.configure({ klass: dv.klass, name: QUALITY_TIERS[st.level]!.name, start: st.level, ceiling: dv.ceiling, remembered: st.remembered, reasons: dv.reasons }, (m) => benchAdjust({ ...dv, start: st.level }, m));
      this.quality.onStable = (lvl) => rememberLevel(sig, lvl);
    }
    this.iso = { ...(opts.iso ?? DEFAULT_ISO) };
    this.zFactor = isoZDepthFactor(this.iso);
    this.camera = new IsoCamera(this.iso);
    this.tilemap = opts.tilemap;
    this.tickHz = opts.tickHz ?? 20;
    this.pieceAnchor = opts.pieceAnchor ?? "center";
    this.style = mergeStyle(DEFAULT_STYLE, opts.style ?? {});
    this.lightOcclusion = opts.lightOcclusion ?? null;
    // ADR-654: the one residency brain, on WebGPU storage
    this.storage = new WebGpuAtlasStorage(gpu.device);
    this.atlas = new AtlasManager(this.storage, opts.assets ?? new AssetManager(), { layerSize: caps.atlasLayerSize, textureBudgetMB: caps.textureBudgetMB, ...(opts.paletteEncoder ? { paletteEncoder: opts.paletteEncoder } : {}) });
    void this.atlas.setPageScale(atlasPageScaleForPreset(this.quality.preset));
    { const off = caps.safe || (typeof location !== "undefined" && /[?&]ktx2=0\b/.test(location.search));
      setKtx2Transcoder(off ? null : basisTranscoder); this.atlas.setCompressed(off ? null : caps.compressed); }
    this.atlas.onError = (e) => this.emit(e);
    this.atlas.onFault = (src, detail) => this.fault(src, detail);
    this.atlas.setStatusTints(this.style.statusTints);
    void gpu.device.lost.then((info) => {
      if (this.contextLost) return; this.contextLost = true; this.lostReason = info.message || info.reason || "lost";
      console.warn(`[render:webgpu] device lost (reason ${info.reason ?? "?"}) state:\n${this.diagReport()}`);
      markWebGpuLost(this.lostReason);
      this.emit({ kind: "context-lost", message: `WebGPU device lost (${this.lostReason}); the next load uses WebGL2` });
      this.onDeviceLost?.(this.lostReason);
    }, () => {});
  }

  private emit(e: RenderError): void { console.warn(`[render:webgpu] ${e.kind}: ${e.message}`); this.onError?.(e); }

  // ---- IsoRenderer contract ------------------------------------------------------------------
  setInterior(regions: readonly import("../vehicles/interiorPass.js").InteriorRegion[], floorIds: ReadonlySet<number>, wallSprite = -1, cut = false): void { this.interior = { regions, floorIds, wallSprite, cut }; }
  setQualityPreset(p: QualityPreset): void { this.quality.setPreset(p); this.applyQuality(); }
  private applyQuality(): void {
    if (this.quality.fullResolution) this.atlas.textureBudgetMB = Math.max(this.atlas.textureBudgetMB, 256);
    void this.atlas.setPageScale(atlasPageScaleForPreset(this.quality.preset)).catch((e: unknown) => this.emit({ kind: "oom", message: `atlas page scale: ${String(e)}` }));
    this.resize(this.lastCss[0], this.lastCss[1], this.lastCss[2]);
  }
  /** ADR-643 contract. Stage 653/654: no terrain pass yet (0 builds owed); the atlas settle is real. */
  viewRenderPending(): { terrain: number; settling: boolean } { return { terrain: 0, settling: this.atlas.settling }; }
  get heldStats(): readonly number[] { return [0, 0, 0]; }
  get offHandStats(): readonly number[] { return [0, 0, 0, 0]; }
  get characterStats(): { characters: number; layerInstances: number; resolves: number; cached: number } { return { characters: 0, layerInstances: 0, resolves: 0, cached: 0 }; }
  setCharacterOptions(o: Partial<{ outline: "union" | "body"; minorLayerMinZoom: number; outlineWidthPx: number; outlineColor: [number, number, number, number] }>): void { Object.assign(this.characterOpts, o); }
  get safeMode(): boolean { return this.diagState.safe; }
  get diag(): RenderDiag { return this.diagState; }
  get syncPoints(): boolean { return this._sync; }
  set syncPoints(v: boolean) { this._sync = v; this.atlas.syncChecks = v; }
  get buildingTiersHeld(): string[] { return []; }
  get indoor(): boolean { return false; }
  get buildingStats(): { tierFallbacks: number; crackOverlays: number; cutaway: boolean; chimneys: number; smoke: number } { return { tierFallbacks: 0, crackOverlays: 0, cutaway: false, chimneys: this.chimneySmoke.chimneys, smoke: this.chimneySmoke.spawned }; }
  /** Same ladder as IsoRenderer: wearables off -> (dressed cap: no sprite pass yet) -> low atlas tier -> safe. */
  fault(source: string, detail: string): void {
    const step = this.fallback.fault(source, detail, this.totalFrames);
    this.diagState.messages.push(`${source}: ${detail}`); if (this.diagState.messages.length > 16) this.diagState.messages.shift();
    if (step === null) return;
    this.capabilities.fallbacks.push(`runtime fallback: ${FALLBACK_STEP_NAMES[step]}`);
    if (step >= FallbackStep.EvictWearables) this.atlas.setWearables(false);
    if (step === FallbackStep.LowTier) void this.atlas.forceLowTier().catch((e: unknown) => this.diagState.messages.push(`low-tier rebuild failed: ${String(e)}`));
    if (step >= FallbackStep.Safe) { this.diagState.safe = true; this.capabilities.safe = true; }
    this.emit({ kind: "oom", message: `GPU fallback step ${step} (${FALLBACK_STEP_NAMES[step]}) after ${source}: ${detail}`, detail: this.diagReport() });
  }
  static registerComponents(world: World): void { for (const c of RENDER_COMPONENTS) world.register(c); }
  setFocusEntity(e: number): void { this.focusEntity = e; }
  get viewRotation(): number { return this.camera.view; }
  setViewRotation(q: number, pivot?: { x: number; y: number; z?: number }): void { this.camera.setView(q, pivot); }
  bindGameplay(b: GameplayBindings): void { this.bindings = { ...this.bindings, ...b }; }
  setGrazed(at: ((tx: number, ty: number) => boolean) | undefined, rev = 0): void { this.grazed = { at, rev: rev | 0 }; }
  setGrazedTiles(g: GrazedTiles): void { this.grazed = { at: g.at, rev: 0, tiles: g }; }
  setBuildingGrid(g: BuildingGrid | undefined): void { this.grid = g; }
  setSpatialIndex(index: ChunkedSpatialIndex | undefined, activeKeys?: ReadonlySet<string>): void { this.spatial = index ? { index, ...(activeKeys ? { activeKeys } : {}) } : undefined; }
  setActiveChunks(keys: ReadonlySet<string> | undefined): void { this.activeKeys = keys; }
  setTransformSource(s: TransformSource | undefined): void { this.transformSource = s; }
  setStyle(patch: StylePatch): void { this.style = mergeStyle(this.style, patch); this.atlas.setStatusTints(this.style.statusTints); }
  setSurfaceProvider(p: SurfaceProvider | undefined): void { this.surfaceProvider = p; }
  /** Heat-shimmer noise: stored as a GPUTexture through the same storage (bound by the ADR-656 composite). */
  setShimmerNoise(img: TexImageSource): void {
    const s = this.storage; if (!this.shimmer) this.shimmer = s.createTexture();
    s.bindTexture(s.TEXTURE_2D, this.shimmer); s.pixelStorei(s.UNPACK_FLIP_Y_WEBGL, false); s.pixelStorei(s.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    s.texImage2D(s.TEXTURE_2D, 0, s.RGBA8, s.RGBA, s.UNSIGNED_BYTE, img);
    s.texParameteri(s.TEXTURE_2D, s.TEXTURE_MIN_FILTER, s.LINEAR); s.texParameteri(s.TEXTURE_2D, s.TEXTURE_MAG_FILTER, s.LINEAR);
  }
  addLut(key: string, img: TexImageSource & { width: number; height: number }): LutBinding {
    const size = lutSizeFromImage(img.width, img.height);
    if (!size) throw new Error(`LUT ${key}: ${img.width}x${img.height} is not an N²xN strip`);
    const s = this.storage; const tex = s.createTexture();
    s.bindTexture(s.TEXTURE_2D, tex); s.pixelStorei(s.UNPACK_FLIP_Y_WEBGL, false);
    s.texImage2D(s.TEXTURE_2D, 0, s.RGBA8, s.RGBA, s.UNSIGNED_BYTE, img);
    s.texParameteri(s.TEXTURE_2D, s.TEXTURE_MIN_FILTER, s.LINEAR); s.texParameteri(s.TEXTURE_2D, s.TEXTURE_MAG_FILTER, s.LINEAR);
    s.texParameteri(s.TEXTURE_2D, s.TEXTURE_WRAP_S, s.CLAMP_TO_EDGE); s.texParameteri(s.TEXTURE_2D, s.TEXTURE_WRAP_T, s.CLAMP_TO_EDGE);
    const b = { tex, size }; const old = this.luts.get(key); if (old) s.deleteTexture(old.tex); this.luts.set(key, b); return b;
  }
  /** Same look layer as IsoRenderer.loadLook (style + grading keyframes + LUTs), uploaded to WebGPU storage. */
  async loadLook(tuningUrl: string, fetcher: typeof fetch = fetch): Promise<{ warnings: string[]; loaded: string[] }> {
    const warnings: string[] = []; const loaded: string[] = [];
    const base = tuningUrl.replace(/[^/]*$/, ""); const abs = (u: string): string => /^(\/|[a-z]+:)/i.test(u) ? u : base + u;
    const res = await fetcher(tuningUrl).catch(() => null);
    if (!res || !res.ok) return { warnings: [`render tuning not found: ${tuningUrl} (using defaults)`], loaded };
    const t = loadRenderTuning(await res.json(), this.style); warnings.push(...t.warnings); this.style = t.style; this.atlas.setStatusTints(this.style.statusTints); loaded.push(tuningUrl);
    const img = async (u: string): Promise<ImageBitmap | null> => { try { const r = await fetcher(u); if (!r.ok) return null; return await createImageBitmap(await r.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" }); } catch { return null; } };
    const g = this.style.gradingLut;
    if (g.url) { const b = await img(abs(g.url)); if (b) { try { this.addLut(g.url, b); loaded.push(abs(g.url)); } catch (e) { warnings.push(String(e)); } } else warnings.push(`LUT not found: ${abs(g.url)}`); }
    if (g.keyframes) {
      const r = await fetcher(abs(g.keyframes)).catch(() => null);
      if (r && r.ok) {
        const k = parseGradingKeyframes(await r.json()); warnings.push(...k.issues.map((i) => `keyframes ${i}`)); this.gradingKeyframes = k.keyframes; loaded.push(abs(g.keyframes));
        for (const kf of k.keyframes) if (kf.lut && !this.luts.has(kf.lut)) { const b = await img(abs(kf.lut)); if (b) { try { this.addLut(kf.lut, b); } catch (e) { warnings.push(String(e)); } } else warnings.push(`keyframe LUT not found: ${abs(kf.lut)}`); }
      } else warnings.push(`keyframes not found: ${abs(g.keyframes)}`);
    }
    return { warnings, loaded };
  }
  /** Same drawing-buffer budget as IsoRenderer (clampDrawingBuffer: DPR caps, pixel budget, MAX_TEXTURE clamp). */
  resize(cssW: number, cssH: number, dprIn: number): void {
    if (this.contextLost || !(cssW > 0) || !(cssH > 0)) return;
    this.lastCss = [cssW, cssH, dprIn];
    const full = this.quality.fullResolution;
    const { w, h, dpr } = clampDrawingBuffer(cssW, cssH, full ? dprIn : dprIn * this.quality.tier.resScale, this.capabilities, { bypassSoftCaps: full });
    this.canvas.width = w; this.canvas.height = h;
    this.camera.setViewport(w, h, dpr);
    this.w = w; this.h = h;
  }
  /** ADR-653: clear-colour present (time-of-day sky). Frame prep and passes arrive with ADR-655/656. */
  render(world: World, _alpha: number): void {
    if (this.contextLost) return;
    const t0 = performance.now();
    const dt = this.freezeClock || this.lastNow < 0 ? 0 : Math.min(0.1, (t0 - this.lastNow) / 1000);
    this.lastNow = t0; this.time += dt * (this.timeScale > 0 ? Math.min(1, this.timeScale) : 1);
    if (!this.freezeClock) this.quality.feed(dt * 1000);
    const stats = (this.stats = newStats());
    this.frameCount++; this.totalFrames++;
    if (this.w === 0) this.resize(this.lastCss[0] || this.canvas.clientWidth || 800, this.lastCss[1] || this.canvas.clientHeight || 600, this.lastCss[2]);
    computeDayLighting(readDayFraction(world), readDayNumber(world), this.lighting);
    const sky = this.backdrop ?? this.lighting.sky;
    try {
      const enc = this.device.createCommandEncoder({ label: "frame" });
      const pass = enc.beginRenderPass({ label: "clear", colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: sky[0], g: sky[1], b: sky[2], a: 1 } }] });
      pass.end();
      this.device.queue.submit([enc.finish()]);
      stats.drawCalls = 0;
    } catch (e) { this.diagState.messages.push(`frame: ${String(e)}`); return; }
    stats.cpuMs = performance.now() - t0;
    this.atlas.noteFrameTime(stats.cpuMs);
    if (this.w > 0 && this.h > 0 && !this.atlas.settling) this.completeFrames++;
  }
  diagReport(): string {
    try {
      const a = this.atlas, v = a.vramStats as unknown as Record<string, unknown>; const s = this.storage.stats, e = this.storage.errors;
      return [
        `renderer: WebGPU (ADR-653/654 skeleton: clear-colour present + atlas residency; sprite/terrain/light passes pending)`,
        this.gpuLine,
        `canvas ${this.w}x${this.h} format ${this.format}; frames ${this.frameCount}, complete ${this.completeFrames}, held ${this.heldFrames}${this.contextLost ? `; DEVICE LOST (${this.lostReason})` : ""}`,
        `atlas ${a.diagInfo.layers}L x ${a.diagInfo.layerSize}px lvl ${a.diagInfo.levels} downscale ${a.diagInfo.downscale}; budget ${a.textureBudgetMB} MB; vram ${JSON.stringify(v).slice(0, 220)}`,
        `storage: ${s.allocations} allocs, ${s.writes} writes, ${s.imageCopies} image copies, ${s.compressedWrites} compressed, ${s.mipBlits} mip blits, ${s.deletes} deletes; errors oom ${e.oom} validation ${e.validation}${e.messages.length ? ` [${e.messages.slice(-3).join(" | ")}]` : ""}`,
        `wear pool: ${a.wearPoolInfo}`,
      ].join("\n");
    } catch (err) { return `render diag unavailable: ${String(err)}`; }
  }
  dispose(): void { this.atlas.dispose(); try { this.context.unconfigure?.(); } catch { /* already gone */ } }
}

/**
 * Compile-time surface pin (ADR-652 lesson): every public IsoRenderer member except the GL context must
 * exist on WebGpuRenderer with a compatible type. A member added to IsoRenderer and called by the client
 * fails `pnpm typecheck` here until the WebGPU backend grows it.
 */
export type WebGpuSurface = Omit<IsoRenderer, "gl">;
const _surfacePin = (r: WebGpuRenderer): WebGpuSurface => r;
void _surfacePin;
