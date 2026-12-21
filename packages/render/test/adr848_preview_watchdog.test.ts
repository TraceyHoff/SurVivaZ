/**
 * ADR-848: (1) the Character Creator preview is torn down THE MOMENT its abort signal fires (renderer disposed, atlas build cancelled) instead
 * of noticing ~7-8 s into gameplay and calling loseContext() behind busy GPU frames; (2) the first BlankWatchdog readback no longer fires on
 * walking frames of slow devices (quiet-moment deferral, later hard deadline) and AsyncReadback avoids the synchronous getBufferSubData
 * round trip where WEBGL_get_buffer_sub_data_async exists.
 */
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IsoCamera } from "../src/camera.js";
import { AsyncReadback } from "../src/gl/readback.js";
import { BlankWatchdog } from "../src/gl/fallback.js";

const h = vi.hoisted(() => ({ renderers: [] as unknown[], setRegistry: undefined as undefined | (() => Promise<void>) }));

vi.mock("../src/IsoRenderer.js", async () => {
  const { AtlasAbortError } = await import("../src/assets/atlasManager.js");
  const { Sprite, Shadow, LightSource } = await import("../src/components.js");
  class FakeRenderer {
    static registerComponents(w: { register(c: unknown): void }): void { for (const c of [Sprite, Shadow, LightSource]) w.register(c); }
    camera = new IsoCamera(); settings: Record<string, unknown> = {}; quality: Record<string, unknown> = {}; freezeClock = false; time = 0; backdrop: unknown;
    disposeCalls = 0; loseContextCalls = 0; isDisposed = false; renders = 0; bound = false;
    atlas: Record<string, unknown> & { abortSignal?: { aborted: boolean }; aborted?: boolean };
    constructor() {
      const self = this;
      this.atlas = {
        poolPolicy: undefined, characterOnly: false, magNearest: false, atlasTier: undefined,
        setRegistry: async () => { await h.setRegistry!(); if (self.isDisposed || self.atlas.abortSignal?.aborted) throw new AtlasAbortError(); },
        prefetch: async () => undefined,
      };
      h.renderers.push(this);
    }
    bindGameplay(): void { this.bound = true; } setCharacterOptions(): void {} resize(): void {} render(): void { this.renders++; }
    dispose(): void { this.disposeCalls++; if (this.isDisposed) return; this.isDisposed = true; this.loseContextCalls++; }
  }
  return { IsoRenderer: FakeRenderer };
});
const { createCharacterPreview } = await import("../src/character/preview.js");

const cat = { wearable: () => undefined, bodySprite: () => ({ sprite: 1, anim: "idle" }), skinTones: [], hairColors: [], clothingColors: [], defaults: {} };
const registry = { cosmetics: cat } as never;
const binding = { resolve: () => [] } as never;
const look = { bodyType: "male", skinTone: 0, parts: [], primary: [], secondary: [] } as never;
type Fake = { atlas: { abortSignal?: unknown }; disposeCalls: number; loseContextCalls: number; isDisposed: boolean; renders: number; bound: boolean };
const last = (): Fake => h.renderers.at(-1) as Fake;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("ADR-848 #1 Character Creator preview teardown on abort", () => {
  beforeEach(() => { h.renderers.length = 0; });

  it("abort while the atlas build is pending disposes the renderer IMMEDIATELY, and the late continuation is a clean no-op", async () => {
    let release!: () => void; h.setRegistry = () => new Promise<void>((r) => { release = r; });
    const ac = new AbortController(); const cv = document.createElement("div"); document.body.append(cv);
    const p = createCharacterPreview(cv, { registry, appearance: look, binding, signal: ac.signal }); const caught = p.catch((e: Error) => e);
    await flush(); expect(last().disposeCalls).toBe(0); expect(cv.querySelector("canvas")).not.toBeNull();
    ac.abort();                                           // creator closed / Enter tapped
    expect(last().disposeCalls).toBe(1); expect(last().loseContextCalls).toBe(1); expect(last().isDisposed).toBe(true); // synchronous: not ~7-8 s into gameplay
    expect(cv.querySelector("canvas")).toBeNull();        // own canvas removed too
    release();                                            // the 15-30 s build finally unwinds
    const err = await caught; expect(err).toBeInstanceOf(Error); expect((err as Error).message).toMatch(/aborted/);
    expect(last().disposeCalls).toBe(1); expect(last().loseContextCalls).toBe(1); // never disposed twice, never touched again
  });

  it("the atlas build is handed the abort signal, so it stops decoding / uploading (AtlasManager checks it at every await region)", async () => {
    let seen: { aborted: boolean } | undefined; h.setRegistry = async () => { seen = last().atlas.abortSignal as never; };
    const ac = new AbortController(); const pv = await createCharacterPreview(document.createElement("canvas"), { registry, appearance: look, binding, signal: ac.signal });
    expect(seen).toBe(ac.signal); pv.dispose();
  });

  it("an already-aborted signal never creates a renderer; a bare { aborted } object (no events) is honoured at the checkpoints", async () => {
    h.setRegistry = async () => undefined; const ac = new AbortController(); ac.abort();
    await expect(createCharacterPreview(document.createElement("canvas"), { registry, appearance: look, binding, signal: ac.signal })).rejects.toThrow(/aborted/);
    expect(h.renderers.length).toBe(0);
    const flag = { aborted: false }; h.setRegistry = async () => { flag.aborted = true; };
    await expect(createCharacterPreview(document.createElement("canvas"), { registry, appearance: look, binding, signal: flag })).rejects.toThrow(/aborted/);
    expect(last().disposeCalls).toBe(1);
  });

  it("an abort after the preview is up disposes it once; dispose() afterwards (and a second abort) are no-ops", async () => {
    h.setRegistry = async () => undefined; const ac = new AbortController();
    const pv = await createCharacterPreview(document.createElement("canvas"), { registry, appearance: look, binding, signal: ac.signal });
    await flush(); expect(last().disposeCalls).toBe(0); pv.renderNow(); expect(last().renders).toBe(1);
    ac.abort(); expect(last().disposeCalls).toBe(1);
    pv.dispose(); pv.dispose(); expect(last().disposeCalls).toBe(1);
    await expect(pv.setAppearance(look)).resolves.toBeUndefined(); // late setAppearance after teardown: clean no-op, no throw
  });

  it("staying on the creator keeps the full preview alive: rotate / zoom / re-appearance work, nothing is disposed, the signal listener is released on dispose()", async () => {
    h.setRegistry = async () => undefined; const ac = new AbortController(); const rm = vi.spyOn(ac.signal, "removeEventListener");
    const pv = await createCharacterPreview(document.createElement("canvas"), { registry, appearance: look, binding, signal: ac.signal, pollGamepad: false });
    await flush(); const f0 = pv.facing; pv.rotate(1); expect(pv.facing).toBe((f0 + 1) % 8); pv.setZoom(2); expect(pv.zoom).toBe(2);
    await pv.setAppearance(look); pv.renderNow(); expect(last().renders).toBe(1); expect(last().disposeCalls).toBe(0);
    pv.dispose(); expect(last().disposeCalls).toBe(1); expect(rm).toHaveBeenCalledWith("abort", expect.any(Function));
    ac.abort(); expect(last().disposeCalls).toBe(1);
  });

  it("a setRegistry failure that is NOT an abort still disposes the renderer once and rethrows the original error", async () => {
    h.setRegistry = async () => { throw new Error("no image source"); };
    await expect(createCharacterPreview(document.createElement("canvas"), { registry, appearance: look, binding })).rejects.toThrow(/no image source/);
    expect(last().disposeCalls).toBe(1);
  });
});

function fakeGl(opts: { asyncExt?: { fail?: boolean } } = {}): { gl: WebGL2RenderingContext; calls: { sync: number; async: number } } {
  const calls = { sync: 0, async: 0 };
  const ext = opts.asyncExt ? { getBufferSubDataAsync: (_t: number, _o: number, dst: Uint8Array) => { calls.async++; if (opts.asyncExt!.fail) return Promise.reject(new Error("x")); dst.set([10, 20, 30, 255, 40, 50, 60, 255]); return Promise.resolve(dst); } } : null;
  const gl = { PIXEL_PACK_BUFFER: 1, STREAM_READ: 2, FRAMEBUFFER: 3, COLOR_ATTACHMENT0: 4, RGBA: 5, UNSIGNED_BYTE: 6, SYNC_GPU_COMMANDS_COMPLETE: 7, ALREADY_SIGNALED: 8, CONDITION_SATISFIED: 9, WAIT_FAILED: 10,
    createBuffer: () => ({}), deleteBuffer: () => {}, bindBuffer: () => {}, bufferData: () => {}, bindFramebuffer: () => {}, readBuffer: () => {}, readPixels: () => {},
    fenceSync: () => ({}), flush: () => {}, clientWaitSync: () => 8, deleteSync: () => {},
    getBufferSubData: (_t: number, _o: number, dst: Uint8Array) => { calls.sync++; dst.set([1, 2, 3, 255, 4, 5, 6, 255]); },
    getExtension: (n: string) => (n === "WEBGL_get_buffer_sub_data_async" ? ext : null) } as unknown as WebGL2RenderingContext;
  return { gl, calls };
}
const startRb = (rb: AsyncReadback): boolean => rb.start([{ fbo: null, pts: [[0, 0], [1, 1]] }]);

describe("ADR-848 #2 AsyncReadback avoids the synchronous getBufferSubData where it can", () => {
  it("without the extension: unchanged synchronous fetch", () => {
    const { gl, calls } = fakeGl(); const rb = new AsyncReadback(gl); expect(startRb(rb)).toBe(true);
    expect(rb.poll()).toEqual([[1, 2, 3, 255], [4, 5, 6, 255]]); expect(calls.sync).toBe(1); expect(calls.async).toBe(0); expect(rb.pending).toBe(false);
  });
  it("with WEBGL_get_buffer_sub_data_async: poll() never calls getBufferSubData; pixels arrive on a later poll", async () => {
    const { gl, calls } = fakeGl({ asyncExt: {} }); const rb = new AsyncReadback(gl); startRb(rb);
    expect(rb.poll()).toBeNull(); expect(calls.async).toBe(1); expect(calls.sync).toBe(0); expect(rb.collecting).toBe(true);
    expect(startRb(rb)).toBe(false);                      // one read at a time
    await flush(); expect(rb.poll()).toEqual([[10, 20, 30, 255], [40, 50, 60, 255]]); expect(rb.collecting).toBe(false); expect(calls.sync).toBe(0);
  });
  it("a failed async fetch drops that read and falls back to the synchronous path from then on", async () => {
    const { gl, calls } = fakeGl({ asyncExt: { fail: true } }); const rb = new AsyncReadback(gl); startRb(rb); expect(rb.poll()).toBeNull();
    await flush(); expect(rb.collecting).toBe(false); expect(rb.asyncFailed).toBe(true); expect(rb.poll()).toBeNull();
    startRb(rb); expect(rb.poll()).toEqual([[1, 2, 3, 255], [4, 5, 6, 255]]); expect(calls.sync).toBe(1);
  });
  it("dispose() while the async fetch is in flight discards its result", async () => {
    const { gl } = fakeGl({ asyncExt: {} }); const rb = new AsyncReadback(gl); startRb(rb); rb.poll(); rb.dispose(); await flush();
    expect(rb.collecting).toBe(false);
  });
});

describe("ADR-848 #2 BlankWatchdog first-check deferral runs at a quiet moment, not mid-walk", () => {
  it("settled + walking + never-calm frames keeps deferring past the old 45 s deadline (the t+35..45 s mid-walk stall)", () => {
    const w = new BlankWatchdog(60, 2, 90); w.deferFirst(0, 100, false);
    for (const t of [21_000, 35_000, 44_900, 46_000, 100_000, 149_000]) expect(w.deferFirst(t, 100, false)).toBe(true);
  });
  it("the first quiet moment after the settle window runs the check, however slow the frames are", () => {
    const w = new BlankWatchdog(60, 2, 90); w.deferFirst(0, 100, false);
    expect(w.deferFirst(10_000, 100, true)).toBe(true);    // quiet but still entering the world: wait for the settle window
    expect(w.deferFirst(21_000, 100, true)).toBe(false);   // settled + camera still (paused / menu / standing): go
  });
  it("calm frames still qualify, a permanently moving + slow device still gets its check at maxDeferMs, and blanks / prior checks end all deferral", () => {
    const w = new BlankWatchdog(); w.deferFirst(0, 16, false); expect(w.deferFirst(21_000, 16, false)).toBe(false);
    const s = new BlankWatchdog(); s.deferFirst(0, 200, false); expect(s.maxDeferMs).toBe(150_000); expect(s.deferFirst(149_999, 200, false)).toBe(true); expect(s.deferFirst(150_000, 200, false)).toBe(false);
    const b = new BlankWatchdog(); b.blanks = 1; expect(b.deferFirst(0, 500, false)).toBe(false);
    const c = new BlankWatchdog(60, 2, 0); c.sample(1, [[1, 2, 3, 255], [9, 9, 9, 255]], [[1, 2, 3, 255], [9, 9, 9, 255]], 5); expect(c.deferFirst(0, 500, false)).toBe(false);
  });
  it("real blank detection is untouched: flat scene + flat output while instances drew trips after 'consecutive' samples", () => {
    const w = new BlankWatchdog(60, 2, 0); const flat: [number, number, number, number][] = [[0, 0, 0, 255], [0, 0, 0, 255]];
    expect(w.sample(90, flat, flat, 12)).toBe(false); expect(w.sample(150, flat, flat, 12)).toBe(true); expect(w.trips).toBe(1);
    expect(w.sample(210, flat, flat, 0)).toBe(false); // nothing drawn: not blank
  });
  it("source guards: IsoRenderer feeds deferFirst a camera-still quiet flag, and the creator aborts a real AbortController on close", async () => {
    const { readFileSync } = await import("node:fs"); const { resolve } = await import("node:path");
    const iso = readFileSync(resolve(__dirname, "../src/IsoRenderer.ts"), "utf8");
    expect(iso).toContain("this.watchStill >= QUIET_FRAMES"); expect(iso).toContain("if (this.disposed) return; this.disposed = true;");
    const cc = readFileSync(resolve(__dirname, "../../../apps/client/src/character-creator.ts"), "utf8");
    expect(cc).toContain("glAbort?.abort()"); expect(cc).toContain("new AbortController()");
  });
});

describe("ADR-848 AtlasManager cooperative cancel", () => {
  const am = async (): Promise<any> => {
    const { AtlasManager } = await import("../src/assets/atlasManager.js");
    const gl = { canvas: undefined, getParameter: () => 4096, isContextLost: () => false, getError: () => 0, deleteTexture: () => {} } as never;
    const a = new AtlasManager(gl, { registerLoader: () => {}, release: () => {}, load: async () => ({}) } as never, { textureBudgetMB: 128 }) as any;
    a.atlases = []; a.coldDownscale = 1; a.downscale = 1; return a;
  };
  const prep = (a: any, spies: { upload: number; fit: number }): void => {
    a.registry = {}; a.streamWearables = true; a.streamSheets = true;
    a.pack = () => {}; a.planPool = () => {}; a.upload = () => { spies.upload++; return { alloc: 0, copies: 0, mips: 0 }; }; a.uploadTints = () => {}; a.frameTintRows = () => new Map();
    a.limitProblem = () => null; a.resolveSway = a.resolveVariants = a.resolveRoofs = a.resolveHands = () => {};
  };
  const reg = { atlases: new Map(), allSprites: () => [] };

  it("a build cancelled mid-flight throws AtlasAbortError at the next checkpoint: no resize / upload, layout untouched, assets released", async () => {
    const { AtlasAbortError } = await import("../src/assets/atlasManager.js");
    const a = await am(); const spies = { upload: 0, fit: 0 }; prep(a, spies); const sig = { aborted: false }; a.abortSignal = sig; const gen0 = a.gen, lv0 = a.layoutVersion;
    a.fitBudget = async () => { spies.fit++; sig.aborted = true; return { search: 0, resizes: 0 }; }; // the creator closes during the (long) fit/resize phase
    await expect(a.rebuild(reg, new Map())).rejects.toBeInstanceOf(AtlasAbortError);
    expect(spies.fit).toBe(1); expect(spies.upload).toBe(0); expect(a.gen).toBe(gen0); expect(a.layoutVersion).toBe(lv0); expect(a.settling).toBe(false);
  });
  it("an already-aborted signal stops before any fetch; an uncancelled build still completes and uploads", async () => {
    const { AtlasAbortError } = await import("../src/assets/atlasManager.js");
    const a = await am(); const spies = { upload: 0, fit: 0 }; prep(a, spies); a.fitBudget = async () => { spies.fit++; return { search: 0, resizes: 0 }; };
    a.abortSignal = { aborted: true }; await expect(a.rebuild(reg, new Map())).rejects.toBeInstanceOf(AtlasAbortError); expect(spies.fit).toBe(0);
    a.abortSignal = { aborted: false }; await a.rebuild(reg, new Map()); expect(spies.fit).toBe(1); expect(spies.upload).toBe(1);
  });
  it("dispose() cancels a build with no signal, is idempotent, and prefetch() stops waiting once aborted", async () => {
    const { AtlasAbortError } = await import("../src/assets/atlasManager.js");
    const a = await am(); const spies = { upload: 0, fit: 0 }; prep(a, spies); a.fitBudget = async () => { spies.fit++; a.dispose(); return { search: 0, resizes: 0 }; };
    await expect(a.rebuild(reg, new Map())).rejects.toBeInstanceOf(AtlasAbortError); expect(spies.upload).toBe(0);
    expect(a.aborted).toBe(true); expect(() => { a.dispose(); a.dispose(); }).not.toThrow();
    const t0 = Date.now(); await a.prefetch([]); expect(Date.now() - t0).toBeLessThan(200);
    const b = await am(); b.abortSignal = { aborted: true }; await b.prefetch([1, 2]); // returns immediately (no 9.6 s poll)
  });
});

