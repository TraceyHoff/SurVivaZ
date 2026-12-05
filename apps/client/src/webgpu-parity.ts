/**
 * ADR-655: `?parity=sprites` — the in-page sprite-pass parity check (dev/QA only; never on by default).
 *
 * Runs on a normal WebGL2 session: the atlas manager is built on a GL + WebGPU tee storage (both backends hold the same
 * textures from the same residency decisions), and after the frame's sprite draws the same prepared batch is drawn
 * through the GL sprite program and through the WGSL port into offscreen targets, read back and compared per byte.
 * Two modes alternate: "palette" (ADR-647 palette-routed rows only — the bit-exact gate) and "all" (every row).
 * Results: window.__parity, and one ?diag=1 line ("parity sprites: …").
 */
import { SpriteParity, TeeAtlasGl, WebGpuAtlasStorage, WEBGPU_RAISED_LIMITS, WEBGPU_WANTED_FEATURES, type AtlasGl, type GpuDeviceLike, type GpuEntryLike, type IsoRenderer, type SpriteParityResult } from "@engine/render";

/** palette/all x GL row order (same rasterization orientation as ANGLE's FBO: the shader comparison) or native WebGPU rows. */
export type ParityKey = "palette" | "all" | "palette-native" | "all-native";
const KEYS: readonly ParityKey[] = ["palette", "all", "palette-native", "all-native"];

export function wantsSpriteParity(search: string): boolean { return new URLSearchParams(search).get("parity") === "sprites"; }

export const parityStatus: { requested: boolean; reason: string; noMips: boolean; runs: SpriteParityResult[]; last: Partial<Record<ParityKey, SpriteParityResult>> } = { requested: false, reason: "", noMips: false, runs: [], last: {} };

const fmt = (r: SpriteParityResult | undefined): string => !r ? "pending" :
  `${r.color.diff}/${r.color.covered} px differ (max d${r.color.maxDelta}), emissive ${r.emissive.diff}/${r.emissive.covered} (max d${r.emissive.maxDelta}); ${r.instances} rows, ${r.glDraws}/${r.gpuDraws} draws`;
export function parityLine(): string {
  if (!parityStatus.requested) return "";
  if (parityStatus.reason) return `parity sprites: unavailable (${parityStatus.reason})`;
  return `parity sprites${parityStatus.noMips ? " (mips off)" : ""}: palette ${fmt(parityStatus.last.palette)} | all ${fmt(parityStatus.last.all)} | native rows: palette ${parityStatus.last["palette-native"]?.color.diff ?? "-"} px, all ${parityStatus.last["all-native"]?.color.diff ?? "-"} px`;
}

/** Acquire a GPUDevice (no canvas) and return the tee factory for IsoRenderer's `atlasGl` option + an attach() for the hook. */
export async function setupSpriteParity(gpu: GpuEntryLike | undefined): Promise<{ atlasGl: (gl: WebGL2RenderingContext) => AtlasGl; attach: (r: IsoRenderer) => void } | null> {
  parityStatus.requested = true;
  try {
    const adapter = gpu ? await gpu.requestAdapter({ powerPreference: "high-performance" }) : null;
    if (!adapter) { parityStatus.reason = "no WebGPU adapter"; return null; }
    const limits: Record<string, number> = {}; for (const k of WEBGPU_RAISED_LIMITS) { const v = adapter.limits[k]; if (typeof v === "number" && v > 0) limits[k] = v; }
    const device: GpuDeviceLike = await adapter.requestDevice({ label: "parity", requiredFeatures: WEBGPU_WANTED_FEATURES.filter((f) => adapter.features.has(f)), requiredLimits: limits });
    void device.lost.then((i) => { parityStatus.reason = `device lost: ${i.message}`; });
    const storage = new WebGpuAtlasStorage(device);
    let tee: TeeAtlasGl | null = null;
    return {
      // ?parityMips=off (diagnosis): mipmapped filters -> LINEAR on both backends, isolating the shader from mip generation
      atlasGl: (gl) => (tee = new TeeAtlasGl(gl, storage, { noMips: parityStatus.noMips = new URLSearchParams(location.search).get("parityMips") === "off" })).asAtlasGl(),
      attach: (r) => {
        if (!tee || !r.gl) { parityStatus.reason = "renderer is not WebGL2"; return; }
        const P = new SpriteParity(r.gl, device, tee); let n = 0; let busy = false; let k = 0;
        const q = new URLSearchParams(location.search); const keep = q.get("parityShots") === "1";
        r.onSpriteFrame = (b, f) => {
          if (b.drawList().main.count === 0) { n = 0; return; } // loading / empty world: start counting once sprites are drawn
          n++; if (busy || n < 90 || n % 45 !== 0 || parityStatus.reason) return; // after the world settles, every 45 frames
          const key = KEYS[k++ % KEYS.length]!; const mode = key.startsWith("palette") ? "palette" : "all"; busy = true;
          P.run(b, f, mode, keep, !key.endsWith("native")).then((res) => {
            res.frame = n; parityStatus.last[key] = res; { const { images: _i, ...lean } = res; void _i; parityStatus.runs.push(lean); } if (parityStatus.runs.length > 40) parityStatus.runs.shift();
            (globalThis as { __parity?: unknown }).__parity = parityStatus;
            if (keep) (globalThis as { __parityImages?: unknown }).__parityImages = { ...((globalThis as { __parityImages?: Record<string, unknown> }).__parityImages ?? {}), [key]: res };
            console.info(`[parity] sprites ${key} frame ${n}: ${fmt(res)} (${res.ms} ms)`);
          }, (e: unknown) => { parityStatus.reason = `run failed: ${String(e).slice(0, 160)}`; console.warn("[parity]", e); }).finally(() => { busy = false; });
        };
      },
    };
  } catch (e) { parityStatus.reason = `setup failed: ${String(e).slice(0, 120)}`; return null; }
}
