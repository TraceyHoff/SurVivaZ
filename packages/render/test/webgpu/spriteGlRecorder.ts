/**
 * ADR-655 test kit: a recording WebGL2 stand-in and a SpriteBatch built around it without a world, so the GL submission
 * half of the sprite pass (upload / drawStatic / draw / drawSilhouette / drawLate) can be replayed call-for-call.
 */
import { DEFAULT_ISO } from "@engine/world";
import { SpriteBatch, INSTANCE_FLOATS } from "../../src/sprites.js";
import { SUMMER_VISUAL } from "../../src/season.js";
import { DEFAULT_STYLE } from "../../src/style.js";
import type { FrameStats } from "../../src/gl/util.js";

export type Call = [string, ...unknown[]];
export const enc = (v: unknown): unknown => {
  if (v instanceof Float32Array || v instanceof Uint8Array || v instanceof Int32Array) { let h = 2166136261; const u = new Uint8Array(v.buffer, v.byteOffset, v.byteLength); for (const b of u) h = Math.imul(h ^ b, 16777619) >>> 0; return `${v.constructor.name}[${v.length}]#${h.toString(16)}`; }
  if (v instanceof Uint16Array || v instanceof Uint32Array || v instanceof ArrayBuffer) { const u = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength); let h = 2166136261; for (const b of u) h = Math.imul(h ^ b, 16777619) >>> 0; return `${v.constructor.name}[${v instanceof ArrayBuffer ? v.byteLength : v.length}]#${h.toString(16)}`; } // ADR-656: mesh buffers
  if (Array.isArray(v)) return v.map(enc);
  if (v && typeof v === "object") return (v as { __n?: string }).__n ?? "obj";
  return v;
};

export function recordingGl(o: { raw?: boolean } = {}): { gl: WebGL2RenderingContext; calls: Call[] } {
  const calls: Call[] = []; let id = 0;
  const consts: Record<string, number> = { LINK_STATUS: 35714, ACTIVE_UNIFORMS: 35718, FRAMEBUFFER_COMPLETE: 36053, BLEND: 3042, ONE: 1, COLOR_BUFFER_BIT: 16384, R8: 33321, RED: 6403, UNSIGNED_BYTE: 5121, LINEAR: 9729, CLAMP_TO_EDGE: 33071, TEXTURE_WRAP_S: 10242, TEXTURE_WRAP_T: 10243, UNPACK_ALIGNMENT: 3317, FRAMEBUFFER: 36160, TRIANGLES: 4, UNSIGNED_SHORT: 5123, UNSIGNED_INT: 5125, ELEMENT_ARRAY_BUFFER: 34963, ARRAY_BUFFER: 34962, DYNAMIC_DRAW: 35048, STATIC_DRAW: 35044, TRIANGLE_STRIP: 5, DEPTH_TEST: 2929, GREATER: 516, LESS: 513, FLOAT: 5126,
    TEXTURE0: 33984, TEXTURE1: 33985, TEXTURE2: 33986, TEXTURE3: 33987, TEXTURE4: 33988, TEXTURE5: 33989, TEXTURE6: 33990, TEXTURE7: 33991, TEXTURE8: 33992, TEXTURE9: 33993, TEXTURE10: 33994, TEXTURE11: 33995, TEXTURE12: 33996, TEXTURE13: 33997, TEXTURE14: 33998,
    TEXTURE_2D: 3553, TEXTURE_2D_ARRAY: 35866, RGBA32F: 34836, RGBA: 6408, RG8UI: 33336, RGBA8: 32856, TEXTURE_MIN_FILTER: 10241, TEXTURE_MAG_FILTER: 10240, NEAREST: 9728 };
  const gl = new Proxy({ drawingBufferWidth: 412, drawingBufferHeight: 916 } as Record<string, unknown>, {
    get(t, k: string) {
      if (k in t) return t[k];
      if (k in consts) return consts[k];
      if (k === "then") return undefined;
      return (...args: unknown[]) => {
        calls.push([k, ...args.map((a) => (o.raw && (a instanceof Float32Array || a instanceof Uint8Array || Array.isArray(a)) ? Array.from(a as ArrayLike<number>) : enc(a)))]);
        if (k.startsWith("create")) return { __n: `${k.slice(6)}#${++id}` };
        if (k === "isEnabled") return true;
        if (k === "checkFramebufferStatus") return 36053;
        if (k === "getShaderParameter") return true; // ADR-656: programs built through createProgram() link
        if (k === "getProgramParameter") return args[1] === 35714 ? true : 0; // LINK_STATUS ok, 0 active uniforms
        return undefined;
      };
    },
  }) as unknown as WebGL2RenderingContext;
  return { gl, calls };
}

const named = (n: string): { __n: string } => ({ __n: n });
export const fill = (n: number, seed: number): Float32Array => { const a = new Float32Array(n * INSTANCE_FLOATS); for (let i = 0; i < a.length; i++) a[i] = ((i * 7 + seed * 13) % 97) / 7 - 3; return a; };

/** A SpriteBatch with prepared-frame state set directly (2 main, 1 interior, 2 late, silhouette, 3 static chunks). */
export function preparedBatch(gl: WebGL2RenderingContext): SpriteBatch {
  const u = new Proxy({}, { get: (_t, k: string) => named(`u:${k}`) });
  const chunk = (cx: number, cy: number, count: number, born: number) => ({ vao: named(`SVAO${cx},${cy}`), vbo: named(`SVBO${cx},${cy}`), count, checksum: 1, cx, cy, maxZ: 0, seen: 0, born, data: fill(count, cx * 3 + cy) });
  const statics = new Map<string, unknown>([["0,0", chunk(0, 0, 3, 0.1)], ["0,-1", chunk(0, -1, 2, 0)], ["1,0", chunk(1, 0, 1, 0.3)]]);
  const sil = fill(1, 9);
  const b = Object.assign(Object.create(SpriteBatch.prototype) as object, {
    gl, iso: { ...DEFAULT_ISO, view: 0 }, zFactor: 0.5, prog: { prog: named("PROG"), u },
    vbo: named("VBO"), vao: named("VAO"), capacity: 4096, gpuBytes: 0, inst: (() => { const a = new Float32Array(4096 * INSTANCE_FLOATS); a.set(fill(2, 1)); return a; })(), visible: 2,
    intBuf: fill(1, 2), intCount: 1, intVbo: null, intVao: null,
    lateVao: named("LVAO"), lateVbo: named("LVBO"), lateCount: 2, lateBuf: fill(2, 3),
    silVbo: null, silVao: null, silInst: sil, silOn: true,
    statics, staticOrder: [], chunkFadeIn: 0.35, staticChunksDrawn: 0, staticInstances: 6,
    frameNo: 5, setupFrame: -1, setupTex: null,
    season: { ...SUMMER_VISUAL, fall: 0.25, winter: 0.5 }, seasonSnowCap: 0.3, windVec: new Float32Array([0.7, 1.2]), windDir: new Float32Array([0.7, 0.7, 1.0, 0.0]), shadowColor: new Float32Array([0.1, 0.2, 0.3]),
    characterOpts: { outline: "union", minorLayerMinZoom: 0.75, outlineWidthPx: 1, outlineColor: [0.08, 0.05, 0.09, 0.72], faceMipBias: -0.75, faceContrast: 1.12, faceUnlit: 0.3 },
    focusScr: [12.5, -40], nightGate: 0.6, palInfoDummyTex: null, palDummyInt: null, palDummyRgba: null,
  }) as unknown as SpriteBatch;
  return b;
}

export function stubAtlas(withPalette: boolean): Parameters<SpriteBatch["draw"]>[3] {
  const pal = (k: string) => ({ indexTex: named(`${k}.index`), paletteTex: named(`${k}.palette`), midTex: named(`${k}.mid`), bpi: 1, slots: 2, pw: 256, ph: 1 });
  return {
    tex: named("ATLAS"), frameTex: named("FRAMES"), emisTex: named("EMIS"), sheenTex: named("SHEEN"), swayTex: named("SWAY"), tintMaskTex: named("TINTM"), tintTex: named("TINTS"),
    poolTex: named("POOL"), poolFirst: 7, layerSize: 1024, palFrameTex: withPalette ? named("PALINFO") : null,
    palTex: new Map(withPalette ? [["wear", pal("wear")], ["body", pal("body")]] : []),
    sideWindows: { emis: { split: 3, off0: 0, off1: 2 }, sheen: { split: 1, off0: 0, off1: 0 }, sway: { split: 4, off0: 1, off1: 1 }, tint: { split: 2, off0: 0, off1: 1 } },
  } as unknown as Parameters<SpriteBatch["draw"]>[3];
}

export const STATS = (): FrameStats => ({ drawCalls: 0, sprites: 0, lights: 0, tiles: 0, chunks: 0, particles: 0, staticChunks: 0, staticInstances: 0, cpuMs: 0 });
export const VIEW = new Float32Array([10, 20, 0.004, -0.002]);
export const DEPTH = new Float32Array([-50, 0.001]);
export const RECT = { x0: -20000, y0: -20000, x1: 20000, y1: 20000 };
export const STYLE = DEFAULT_STYLE;

/** The full sprite submission of one frame, in IsoRenderer's order. */
export function replayFrame(b: SpriteBatch, atlas: Parameters<SpriteBatch["draw"]>[3]): FrameStats {
  const st = STATS();
  b.upload();
  b.drawStatic(VIEW, DEPTH, atlas, 1.5, 1.5, RECT, undefined, STYLE, st);
  b.draw("shadow", VIEW, DEPTH, atlas, 1.5, 0.3, [0.4, 0.6], 0.5, STYLE, st);
  b.draw("sprite", VIEW, DEPTH, atlas, 1.5, 0.45, [0.4, 0.6], 1, STYLE, st);
  b.drawSilhouette(VIEW, DEPTH, atlas, 1.5, 0.45, STYLE, st);
  b.drawLate(VIEW, DEPTH, atlas, 1.5, 0.45, STYLE, st);
  return st;
}
