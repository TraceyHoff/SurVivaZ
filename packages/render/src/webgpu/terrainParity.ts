/**
 * ADR-656: in-page terrain-mesh parity (dev only: `?parity=terrain`). Right after IsoRenderer's GL terrain-mesh draw,
 * the same TilemapRenderer frame (meshUniforms + meshDraws) is drawn again by GL into a parity FBO under the scene
 * pass's state (depth LESS + write, blend off, polygon offset as the frame had it) and by WebGpuTerrainMeshPass into
 * same-size WebGPU targets in GL row order; both colour targets are read back and compared per byte.
 */
import type { Rect } from "../camera.js";
import type { FrameStats } from "../gl/util.js";
import type { TilemapRenderer } from "../tilemap.js";
import { WebGpuTerrainMeshPass } from "./terrainMeshPass.js";
import { ParityTargets, diffTargets, type TargetDiff } from "./spriteParity.js";
import type { GpuDeviceLike } from "./gpuTypes.js";

/** What IsoRenderer hands onTerrainFrame: exactly the arguments of its terrain.draw call + the polygon-offset state. */
export interface TerrainFrameArgs { view: Float32Array; depth: Float32Array; rect: Rect; time: number; activeKeys: ReadonlySet<string> | undefined; offset: boolean; viewPx: readonly [number, number] }
export interface TerrainParityResult { frame: number; w: number; h: number; chunks: number; glDraws: number; gpuDraws: number; offset: boolean; color: TargetDiff; emissive: TargetDiff; ms: number; images?: { gl: Uint8Array; gpu: Uint8Array } }

export class TerrainParity {
  private pass: WebGpuTerrainMeshPass; private t: ParityTargets;
  constructor(private gl: WebGL2RenderingContext, private device: GpuDeviceLike) {
    this.pass = new WebGpuTerrainMeshPass(device, { color: "rgba8unorm", emissive: "rgba8unorm", depth: "depth24plus" });
    this.t = new ParityTargets(gl, device);
  }

  /** Call from IsoRenderer.onTerrainFrame (GL work stays in-frame; only the WebGPU readback is awaited). */
  async run(terrain: TilemapRenderer, f: TerrainFrameArgs, keepImages = false): Promise<TerrainParityResult> {
    const t0 = performance.now(); const gl = this.gl; const [w, h] = [f.viewPx[0], f.viewPx[1]];
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null; const prevVp = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const prevClear = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
    const restore = (): void => { gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo); gl.viewport(prevVp[0]!, prevVp[1]!, prevVp[2]!, prevVp[3]!); gl.clearColor(prevClear[0]!, prevClear[1]!, prevClear[2]!, prevClear[3]!); };
    try {
      this.t.ensure(w, h); this.t.bindGl(w, h);
      // the scene pass state at the hook (IsoRenderer.render, terrain.draw): set explicitly, it is what the frame has
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.disable(gl.BLEND);
      if (f.offset) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 8); } else gl.disable(gl.POLYGON_OFFSET_FILL);
      const stats = { drawCalls: 0, chunks: 0, tiles: 0 } as FrameStats;
      terrain.draw(f.view, f.depth, f.rect, f.time, stats, f.activeKeys);
      const glC = this.t.readGl(0, w, h), glE = this.t.readGl(1, w, h);
      const d = this.device; const enc = d.createCommandEncoder({ label: "terrain parity" });
      const draws = terrain.meshDraws(f.rect, f.activeKeys);
      const rp = this.t.beginGpu(enc, "terrain parity");
      this.pass.encode(rp, terrain.meshUniforms(f.view, f.depth, f.time), draws, { offset: f.offset, glRows: true }); rp.end();
      const resolve = this.t.readGpu(enc, w, h, true);
      d.queue.submit([enc.finish()]); const gpuDraws = this.pass.stats.draws;
      restore();
      const [gpC, gpE] = await resolve();
      const r: TerrainParityResult = { frame: 0, w, h, chunks: draws.length, glDraws: stats.drawCalls, gpuDraws, offset: f.offset, color: diffTargets(glC, gpC, w, h), emissive: diffTargets(glE, gpE, w, h), ms: Math.round(performance.now() - t0) };
      if (keepImages) r.images = { gl: glC, gpu: gpC };
      return r;
    } catch (e) { restore(); throw e; }
  }
}
