/**
 * ADR-657: the on-screen WebGPU frame. IsoRenderer.render() (running over the null GL, see nullGl.ts) hands this sink the
 * same CPU halves its GL passes consume, in frame order, and it encodes the whole frame on the device:
 *
 *   scene pass (colour rgba8 + emissive rgba8 + depth24plus, cleared like the GL scene FBO)
 *     ground: textured tiles / vertex-colour mesh (polygon offset) / impact overlays in IsoRenderer's order (ADR-507)
 *     sprites: statics, shadow, sprites, silhouette, late (WebGpuSpritePass, one pass like GL)
 *   light pass (rgba8 lightmap at the GL lightmap size)  ->  bloom (half-res, when GL runs it)
 *   composite (or the ?gl=safe composite) into the swap-chain texture  ->  weather particles over it
 *
 * Every pass draws in native WebGPU row order; the composite and bloom sample their screen-space inputs accordingly.
 * One command encoder, one submit per frame. end() answers whether the frame reached the canvas: IsoRenderer counts
 * completeFrames (the entry gate's signal) only for frames that did.
 */
import type { CompositeFrameArgs } from "../composite.js";
import { compositeUniforms } from "../composite.js";
import type { FrameSink } from "../IsoRenderer.js";
import type { LightPass } from "../lighting.js";
import type { SpriteBatch } from "../sprites.js";
import type { TilemapRenderer } from "../tilemap.js";
import type { WeatherDraw } from "../weather.js";
import type { WebGpuAtlasStorage } from "./atlasStorage.js";
import { WebGpuCompositePass } from "./compositePass.js";
import { WebGpuLightPass, type LightPassArgs } from "./lightPass.js";
import { WebGpuBloomPass, WebGpuWeatherPass, type WeatherFrame } from "./postPass.js";
import { WebGpuSpritePass, type SpriteFrameArgs } from "./spritePass.js";
import { WebGpuTerrainMeshPass } from "./terrainMeshPass.js";
import type { TerrainFrameArgs } from "./terrainParity.js";
import { WebGpuTerrainTilesPass } from "./terrainTilesPass.js";
import { TEX_USAGE, type GpuCanvasContextLike, type GpuCommandEncoderLike, type GpuDeviceLike, type GpuRenderPassEncoderLike, type GpuTextureLike, type GpuTextureViewLike } from "./gpuTypes.js";

const FORMATS = { color: "rgba8unorm", emissive: "rgba8unorm", depth: "depth24plus" } as const;

export interface WebGpuFrameStats { frames: number; submitted: number; failed: number; draws: number; lastError: string; passes: string[] }

export class WebGpuFrame implements FrameSink {
  private spritePass: WebGpuSpritePass; private tiles: WebGpuTerrainTilesPass; private mesh: WebGpuTerrainMeshPass;
  private light: WebGpuLightPass; private bloomPass: WebGpuBloomPass; private comp: WebGpuCompositePass; private weatherPass: WebGpuWeatherPass;
  private scene: GpuTextureLike | null = null; private emis: GpuTextureLike | null = null; private depth: GpuTextureLike | null = null;
  private sceneV: GpuTextureViewLike | null = null; private emisV: GpuTextureViewLike | null = null; private depthV: GpuTextureViewLike | null = null;
  private lightTex: GpuTextureLike | null = null; private lightV: GpuTextureViewLike | null = null;
  private size = [0, 0];
  private enc: GpuCommandEncoderLike | null = null; private pass: GpuRenderPassEncoderLike | null = null; private canvasV: GpuTextureViewLike | null = null;
  private bloomed = false; private failed = false; private draws = 0; private names: string[] = [];
  readonly stats: WebGpuFrameStats = { frames: 0, submitted: 0, failed: 0, draws: 0, lastError: "", passes: [] };
  /** Set by the renderer when the device is lost: nothing is encoded any more. */
  lost = false;

  constructor(private device: GpuDeviceLike, private context: GpuCanvasContextLike, canvasFormat: string, private storage: WebGpuAtlasStorage) {
    const resolve = (t: WebGLTexture | null | undefined) => storage.storageOf(t);
    this.spritePass = new WebGpuSpritePass(device, resolve, FORMATS);
    this.tiles = new WebGpuTerrainTilesPass(device, resolve, FORMATS);
    this.mesh = new WebGpuTerrainMeshPass(device, FORMATS);
    this.light = new WebGpuLightPass(device, "rgba8unorm");
    this.bloomPass = new WebGpuBloomPass(device, "rgba8unorm");
    this.comp = new WebGpuCompositePass(device, canvasFormat);
    this.weatherPass = new WebGpuWeatherPass(device, canvasFormat);
  }

  private guard(name: string, fn: () => void): void {
    if (this.failed || this.lost) return;
    try { fn(); this.names.push(name); } catch (e) { this.failed = true; this.stats.lastError = `${name}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 240); }
  }
  private ensureScene(w: number, h: number): void {
    if (this.size[0] === w && this.size[1] === h && this.scene) return;
    for (const t of [this.scene, this.emis, this.depth]) t?.destroy();
    const u = TEX_USAGE.RENDER_ATTACHMENT | TEX_USAGE.TEXTURE_BINDING;
    this.scene = this.device.createTexture({ label: "scene colour", size: { width: w, height: h }, format: FORMATS.color, usage: u });
    this.emis = this.device.createTexture({ label: "scene emissive", size: { width: w, height: h }, format: FORMATS.emissive, usage: u });
    this.depth = this.device.createTexture({ label: "scene depth", size: { width: w, height: h }, format: FORMATS.depth, usage: TEX_USAGE.RENDER_ATTACHMENT });
    this.sceneV = this.scene.createView(); this.emisV = this.emis.createView(); this.depthV = this.depth.createView(); this.size = [w, h];
    this.bloomPass.resize(w, h);
  }
  private endScene(): void { if (this.pass) { this.pass.end(); this.pass = null; } }

  sceneBegin(clear: ArrayLike<number>, w: number, h: number): void {
    this.failed = false; this.bloomed = false; this.draws = 0; this.names = []; this.stats.frames++; this.canvasV = null;
    this.guard("scene", () => {
      this.ensureScene(w, h);
      this.enc = this.device.createCommandEncoder({ label: "frame" });
      this.pass = this.enc.beginRenderPass({ label: "scene", colorAttachments: [
        { view: this.sceneV!, loadOp: "clear", storeOp: "store", clearValue: { r: clear[0]!, g: clear[1]!, b: clear[2]!, a: clear[3]! } },
        { view: this.emisV!, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
        depthStencilAttachment: { view: this.depthV!, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } });
    });
  }
  terrain(terrain: TilemapRenderer, f: TerrainFrameArgs): void {
    this.guard("ground", () => {
      const rp = this.pass!; const T = f.tiles;
      const tiles = f.textured ? T.tileDraws(f.map, f.atlas, f.rect, f.surface, f.perChunk, f.activeKeys) : [];
      const TU = T.tileUniforms(f.view, f.depth, f.time, f.sstyle);
      const tilesGpu = (): void => { this.tiles.encode(rp, f.atlas, TU, tiles); this.draws += this.tiles.stats.draws; };
      if (f.first) tilesGpu();
      this.mesh.encode(rp, terrain.meshUniforms(f.view, f.depth, f.time), terrain.meshDraws(f.rect, f.activeKeys), { offset: f.textured }); this.draws += this.mesh.stats.draws;
      if (f.first) { const before = this.tiles.stats.draws; this.tiles.encodeOverlays(rp, f.atlas); this.draws += this.tiles.stats.draws - before; }
      else if (f.textured) tilesGpu();
    });
  }
  sprites(b: SpriteBatch, f: SpriteFrameArgs): void { this.guard("sprites", () => { this.spritePass.encode(this.pass!, b, f); this.draws += this.spritePass.stats.draws; }); }
  lights(lights: LightPass, a: LightPassArgs): void {
    this.guard("lights", () => {
      this.endScene();
      const f = lights.lightFrame();
      if (!this.lightTex || this.lightTex.width !== f.w || this.lightTex.height !== f.h) {
        this.lightTex?.destroy(); this.lightTex = this.device.createTexture({ label: "lightmap", size: { width: f.w, height: f.h }, format: "rgba8unorm", usage: TEX_USAGE.RENDER_ATTACHMENT | TEX_USAGE.TEXTURE_BINDING }); this.lightV = this.lightTex.createView();
      }
      this.light.encode(this.enc!, this.lightV!, f, lights.gridRows(), a); this.draws += this.light.stats.draws;
    });
  }
  bloom(radiusPx: number): void { this.guard("bloom", () => { this.endScene(); this.bloomPass.encode(this.enc!, this.sceneV!, this.emisV!, radiusPx); this.bloomed = true; this.draws += 3; }); }
  composite(cf: CompositeFrameArgs): void {
    this.guard("composite", () => {
      this.endScene();
      this.canvasV = this.context.getCurrentTexture().createView();
      const inp = { scene: this.sceneV!, emissive: this.emisV!, light: this.lightV! };
      const p = cf.params; const v = (t: WebGLTexture | null | undefined): GpuTextureViewLike | null => (t ? this.storage.viewOf(t) : null);
      if (!p) this.comp.encodeSafe(this.enc!, this.canvasV, inp, cf.transparent);
      else this.comp.encode(this.enc!, this.canvasV, { ...inp, bloom: this.bloomed && p.bloom ? this.bloomPass.output : null, lutA: v(p.lutA?.tex), lutB: v(p.lutB?.tex), shimmer: v(p.shimmerTex) }, compositeUniforms(p));
      this.draws++;
    });
  }
  weather(f: WeatherFrame, draws: readonly WeatherDraw[]): void { if (draws.length && this.canvasV) this.guard("weather", () => { this.weatherPass.encode(this.enc!, this.canvasV!, f, draws); this.draws += this.weatherPass.stats.draws; }); }
  end(): boolean {
    const enc = this.enc; this.enc = null;
    if (!enc || this.lost) { this.pass = null; return false; }
    if (!this.failed) { try { this.endScene(); if (!this.canvasV) throw new Error("no composite this frame"); this.device.queue.submit([enc.finish()]); } catch (e) { this.failed = true; this.stats.lastError = `submit: ${e instanceof Error ? e.message : String(e)}`.slice(0, 240); } }
    this.pass = null;
    if (this.failed) { this.stats.failed++; return false; }
    this.stats.submitted++; this.stats.draws = this.draws; this.stats.passes = this.names; return true;
  }
  /** One ?diag=1 line. */
  line(): string {
    const s = this.stats;
    return `webgpu frame: ${s.submitted}/${s.frames} submitted, ${s.failed} failed; last ${s.draws} draws [${s.passes.join(" ")}]${s.lastError ? `; error ${s.lastError}` : ""}`;
  }
  dispose(): void { for (const t of [this.scene, this.emis, this.depth, this.lightTex]) t?.destroy(); this.light.dispose(); this.bloomPass.dispose(); this.comp.dispose(); this.weatherPass.dispose(); }
}
