/**
 * ADR-656: in-page ground parity (dev only: `?parity=terrain`). After IsoRenderer's GL ground sequence, the same frame
 * is drawn again — textured tiles (TileTerrain), the vertex-colour mesh (TilemapRenderer) and the blended impact
 * overlays, in the order and state IsoRenderer used (ADR-507 tiles-first or the older mesh-first order, polygon offset
 * on the mesh when tiles draw) — by GL into a parity FBO and by WebGpuTerrainTilesPass + WebGpuTerrainMeshPass into
 * same-size WebGPU targets in GL row order; both colour targets are read back and compared per byte.
 */
import type { Rect } from "../camera.js";
import type { FrameStats } from "../gl/util.js";
import type { SurfaceProvider, SurfaceState, TilemapRenderer } from "../tilemap.js";
import type { TileTerrain } from "../terrainTiles.js";
import type { TileMap } from "@engine/world";
import type { AtlasManager } from "../assets/atlasManager.js";
import { WebGpuTerrainMeshPass } from "./terrainMeshPass.js";
import { WebGpuTerrainTilesPass } from "./terrainTilesPass.js";
import { ParityTargets, diffTargets, type TargetDiff } from "./spriteParity.js";
import type { StorageTexture } from "./atlasStorage.js";
import type { GpuDeviceLike } from "./gpuTypes.js";

/** What IsoRenderer hands onTerrainFrame: the arguments of its ground draws + the order/state flags it used. */
export interface TerrainFrameArgs {
  view: Float32Array; depth: Float32Array; rect: Rect; time: number; activeKeys: ReadonlySet<string> | undefined; viewPx: readonly [number, number];
  /** textured tiles drew this frame (TileTerrain.available); first = ADR-507 tiles-first order. */
  textured: boolean; first: boolean;
  tiles: TileTerrain; map: TileMap; atlas: AtlasManager; surface: SurfaceState; perChunk: SurfaceProvider | undefined; sstyle: { puddles: number; wetDarken: number; skyRefl: readonly number[] };
}
export interface TerrainParityResult { frame: number; w: number; h: number; textured: boolean; first: boolean; meshChunks: number; tileChunks: number; overlays: number; glDraws: number; gpuDraws: number; color: TargetDiff; emissive: TargetDiff; ms: number; images?: { gl: Uint8Array; gpu: Uint8Array } }

export class TerrainParity {
  private mesh: WebGpuTerrainMeshPass; private tilesPass: WebGpuTerrainTilesPass; private t: ParityTargets;
  constructor(private gl: WebGL2RenderingContext, private device: GpuDeviceLike, resolve: (t: WebGLTexture | null | undefined) => StorageTexture | null) {
    const formats = { color: "rgba8unorm", emissive: "rgba8unorm", depth: "depth24plus" };
    this.mesh = new WebGpuTerrainMeshPass(device, formats); this.tilesPass = new WebGpuTerrainTilesPass(device, resolve, formats);
    this.t = new ParityTargets(gl, device);
  }

  /** Call from IsoRenderer.onTerrainFrame (GL work stays in-frame; only the WebGPU readback is awaited). */
  async run(terrain: TilemapRenderer, f: TerrainFrameArgs, keepImages = false): Promise<TerrainParityResult> {
    const t0 = performance.now(); const gl = this.gl; const [w, h] = [f.viewPx[0], f.viewPx[1]]; const T = f.tiles;
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null; const prevVp = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const prevClear = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
    const saved = { defer: T.deferOverlays, prewarm: T.prewarm, builds: T.builds };
    const restore = (): void => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo); gl.viewport(prevVp[0]!, prevVp[1]!, prevVp[2]!, prevVp[3]!); gl.clearColor(prevClear[0]!, prevClear[1]!, prevClear[2]!, prevClear[3]!);
      gl.disable(gl.POLYGON_OFFSET_FILL); gl.depthFunc(gl.LESS); gl.disable(gl.BLEND); // the scene pass state after its ground sequence
      T.deferOverlays = saved.defer; T.prewarm = saved.prewarm; T.builds = saved.builds;
    };
    try {
      this.t.ensure(w, h); this.t.bindGl(w, h); T.prewarm = false;
      const stats = { drawCalls: 0, chunks: 0, tiles: 0 } as FrameStats;
      const tilesGl = (): void => T.draw(f.map, f.atlas, f.view, f.depth, f.rect, f.time, stats, f.surface, f.perChunk, f.sstyle, f.activeKeys);
      // ---- GL: IsoRenderer.render's ground sequence
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.disable(gl.BLEND); gl.disable(gl.POLYGON_OFFSET_FILL);
      if (f.textured && !f.first) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 8); T.deferOverlays = false; }
      if (f.first) { gl.depthFunc(gl.LEQUAL); T.deferOverlays = true; tilesGl(); gl.depthFunc(gl.LESS); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 8); }
      const tileDraws = f.textured ? (f.first ? T.tileDraws(f.map, f.atlas, f.rect, f.surface, f.perChunk, f.activeKeys) : null) : [];
      terrain.draw(f.view, f.depth, f.rect, f.time, stats, f.activeKeys);
      if (f.textured) gl.disable(gl.POLYGON_OFFSET_FILL);
      if (f.first) { gl.depthFunc(gl.LEQUAL); T.drawOverlays(f.atlas, stats); gl.depthFunc(gl.LESS); }
      else if (f.textured) { gl.depthFunc(gl.LEQUAL); tilesGl(); gl.depthFunc(gl.LESS); }
      const tiles = tileDraws ?? T.tileDraws(f.map, f.atlas, f.rect, f.surface, f.perChunk, f.activeKeys);
      const glC = this.t.readGl(0, w, h), glE = this.t.readGl(1, w, h);
      // ---- WebGPU: the same sequence
      const d = this.device; const enc = d.createCommandEncoder({ label: "terrain parity" });
      const meshDraws = terrain.meshDraws(f.rect, f.activeKeys); const MU = terrain.meshUniforms(f.view, f.depth, f.time);
      const TU = T.tileUniforms(f.view, f.depth, f.time, f.sstyle);
      const rp = this.t.beginGpu(enc, "terrain parity"); let gpuDraws = 0;
      const tilesGpu = (): void => { this.tilesPass.encode(rp, f.atlas, TU, tiles, { glRows: true }); gpuDraws += this.tilesPass.stats.draws; };
      if (f.first) tilesGpu();
      this.mesh.encode(rp, MU, meshDraws, { offset: f.textured, glRows: true }); gpuDraws += this.mesh.stats.draws;
      if (f.first) { const before = this.tilesPass.stats.draws; this.tilesPass.encodeOverlays(rp, f.atlas); gpuDraws += this.tilesPass.stats.draws - before; }
      else if (f.textured) tilesGpu();
      rp.end();
      const resolve = this.t.readGpu(enc, w, h, true);
      d.queue.submit([enc.finish()]);
      restore();
      const [gpC, gpE] = await resolve();
      const r: TerrainParityResult = { frame: 0, w, h, textured: f.textured, first: f.first, meshChunks: meshDraws.length, tileChunks: tiles.length, overlays: tiles.filter((x) => x.overlays !== "none").length,
        glDraws: stats.drawCalls, gpuDraws, color: diffTargets(glC, gpC, w, h), emissive: diffTargets(glE, gpE, w, h), ms: Math.round(performance.now() - t0) };
      if (keepImages) r.images = { gl: glC, gpu: gpC };
      return r;
    } catch (e) { restore(); throw e; }
  }
}
