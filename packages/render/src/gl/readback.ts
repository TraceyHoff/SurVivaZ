/**
 * ADR-148: non-blocking pixel readback (WebGL2 PIXEL_PACK_BUFFER + fence). readPixels into a pack buffer only queues a
 * GPU copy; the data is fetched with getBufferSubData once the fence has signalled (polled each frame with a 0 timeout),
 * so the CPU never waits for the GPU to drain the frame. A synchronous readPixels to client memory stalls the whole
 * pipeline (a full frame on tile-based mobile GPUs) - the once-a-second blank-frame watchdog was a periodic hitch.
 *
 * ADR-848: getBufferSubData is itself a synchronous GPU-process round trip (it waits behind every frame already queued: 169-369 ms on a
 * throttled A16 / software GL). Where WEBGL_get_buffer_sub_data_async exists the fetch is issued through it instead and collected on a later
 * poll(): no main-thread stall at all. Without the extension the synchronous fetch remains (the watchdog defers that to a quiet moment).
 */
interface BufferSubDataAsyncExt { getBufferSubDataAsync(target: number, srcByteOffset: number, dstBuffer: ArrayBufferView, dstOffset?: number, length?: number): Promise<ArrayBufferView>; }
export type Rgba = [number, number, number, number];

export class AsyncReadback {
  private buf: WebGLBuffer | null = null; private fence: WebGLSync | null = null; private n = 0; private cap = 0;
  private collectP: Promise<void> | null = null; private collected: Uint8Array | null = null; private asyncBroken = false; private gen = 0;
  constructor(private gl: WebGL2RenderingContext) {}
  /** True while a read is queued and not yet collected. */
  get pending(): boolean { return this.fence !== null; }
  /** ADR-848: true while an async getBufferSubData is in flight or its pixels wait to be returned by poll(). */
  get collecting(): boolean { return this.collectP !== null || this.collected !== null; }
  /** Set after one async fetch failed (the sync path is used from then on); exposed for tests. */
  get asyncFailed(): boolean { return this.asyncBroken; }
  /** ADR-910: true when poll() can collect without the synchronous getBufferSubData
   *  round trip (the async extension is present and has not failed). */
  get asyncCollect(): boolean { return this.asyncExt() !== null; }
  private asyncExt(): BufferSubDataAsyncExt | null { if (this.asyncBroken) return null; try { return this.gl.getExtension("WEBGL_get_buffer_sub_data_async") as BufferSubDataAsyncExt | null; } catch { return null; } }
  private unpack(px: Uint8Array): Rgba[] { const out: Rgba[] = []; for (let i = 0; i < this.n; i++) out.push([px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!, px[i * 4 + 3]!]); return out; }
  /** Queue reads of 1x1 pixels at `pts` (device px) from the bound read framebuffer(s); `reads` = one entry per FBO. */
  start(reads: { fbo: WebGLFramebuffer | null; pts: readonly [number, number][] }[]): boolean {
    const gl = this.gl; if (this.fence || this.collecting) return false;
    const total = reads.reduce((t, r) => t + r.pts.length, 0);
    if (!this.buf || total > this.cap) { if (this.buf) gl.deleteBuffer(this.buf); this.buf = gl.createBuffer(); this.cap = total; }
    // re-specify (orphan) every read: ANGLE drops its readback shadow copy when a fenced buffer is written again
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buf); gl.bufferData(gl.PIXEL_PACK_BUFFER, this.cap * 4, gl.STREAM_READ);
    let off = 0;
    for (const r of reads) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, r.fbo); if (r.fbo) gl.readBuffer(gl.COLOR_ATTACHMENT0);
      for (const [x, y] of r.pts) { gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, off); off += 4; }
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.n = total; this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
    if (!this.fence) return false;
    return true;
  }
  /** The pixels of the queued read once the GPU has finished it (never blocks), else null.
   *  ADR-910: syncFetch=false drops the read instead of falling back to the synchronous
   *  getBufferSubData when the async extension is absent — that fetch waits behind every
   *  queued frame (ADR-848: 169-369 ms), and diag's centre pixel still spiked 82-186 ms
   *  on the phone after ADR-909 queued the read itself async. Callers that would rather
   *  have no pixel than a stall (diag) pass false; the watchdog keeps the sync default. */
  poll(syncFetch = true): Rgba[] | null {
    const gl = this.gl;
    if (this.collected) { const px = this.collected; this.collected = null; return this.unpack(px); }
    if (this.collectP) return null;
    const f = this.fence; if (!f || !this.buf) return null;
    const s = gl.clientWaitSync(f, 0, 0);
    if (s !== gl.ALREADY_SIGNALED && s !== gl.CONDITION_SATISFIED) { if (s === gl.WAIT_FAILED) { gl.deleteSync(f); this.fence = null; } return null; }
    gl.deleteSync(f); this.fence = null;
    const px = new Uint8Array(this.n * 4); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buf);
    const ext = this.asyncExt();
    if (ext) {
      const g = this.gen; let p: Promise<ArrayBufferView>;
      try { p = ext.getBufferSubDataAsync(gl.PIXEL_PACK_BUFFER, 0, px); } catch { p = Promise.reject(new Error("getBufferSubDataAsync threw")); }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.collectP = p.then(() => { if (g === this.gen) this.collected = px; }, () => { this.asyncBroken = true; }).then(() => { this.collectP = null; });
      return null;
    }
    if (!syncFetch) { gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); return null; } // ADR-910: drop, never stall
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return this.unpack(px);
  }
  /** Drop a queued read (context loss / resize) and free the GL objects. */
  dispose(): void { const gl = this.gl; this.gen++; this.collected = null; if (this.fence) gl.deleteSync(this.fence); this.fence = null; if (this.buf) gl.deleteBuffer(this.buf); this.buf = null; this.cap = 0; }
}
