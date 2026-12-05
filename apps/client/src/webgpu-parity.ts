/**
 * ADR-655: `?parity=sprites` — the in-page sprite-pass parity check (dev/QA only; never on by default).
 *
 * Runs on a normal WebGL2 session: the atlas manager is built on a GL + WebGPU tee storage (both backends hold the same
 * textures from the same residency decisions), and after the frame's sprite draws the same prepared batch is drawn
 * through the GL sprite program and through the WGSL port into offscreen targets, read back and compared per byte.
 * Two modes alternate: "palette" (ADR-647 palette-routed rows only — the bit-exact gate) and "all" (every row).
 * Results: window.__parity, and one ?diag=1 line ("parity sprites: …").
 *
 * ADR-656: `?parity=lights` (or `sprites,lights`) — after the GL light pass, the lightmap it drew is compared with the
 * same prepared light frame drawn by WebGpuLightPass (GL row order). Line: "parity lights: …".
 *
 * ADR-656: `?parity=terrain` — after the GL ground sequence, the same frame (textured tiles, vertex-colour mesh, impact
 * overlays, in IsoRenderer's order and state) is drawn by GL and by the WebGPU tile + mesh passes into offscreen
 * targets (GL row order) and compared. Line: "parity terrain: …".
 *
 * ADR-657: `?parity=composite` — after the GL composite, the canvas pixels are compared with WebGpuCompositePass fed
 * the same inputs (read back from GL) and the same compositeUniforms(). Line: "parity composite: …".
 */
import { CompositeParity, type CompositeParityResult, LightParity, SpriteParity, TerrainParity, type TerrainParityResult, TeeAtlasGl, type LightParityResult, WebGpuAtlasStorage, WEBGPU_RAISED_LIMITS, WEBGPU_WANTED_FEATURES, type AtlasGl, type GpuDeviceLike, type GpuEntryLike, type IsoRenderer, type SpriteParityResult } from "@engine/render";

/** palette/all x GL row order (same rasterization orientation as ANGLE's FBO: the shader comparison) or native WebGPU rows. */
export type ParityKey = "palette" | "all" | "palette-native" | "all-native" | "sun" | "sun-native"; // ADR-664: the sun-shadow pass alone
const KEYS: readonly ParityKey[] = ["palette", "all", "palette-native", "all-native", "sun", "sun-native"];

const passes = (search: string): string[] => (new URLSearchParams(search).get("parity") ?? "").split(",").map((x) => x.trim());
export function wantsSpriteParity(search: string): boolean { return passes(search).includes("sprites"); }
export function wantsLightParity(search: string): boolean { return passes(search).includes("lights"); }
export function wantsTerrainParity(search: string): boolean { return passes(search).includes("terrain"); }
export function wantsCompositeParity(search: string): boolean { return passes(search).includes("composite"); }
export function wantsParity(search: string): boolean { return wantsSpriteParity(search) || wantsLightParity(search) || wantsTerrainParity(search) || wantsCompositeParity(search); }

export const parityStatus: { requested: boolean; sprites: boolean; lights: boolean; reason: string; noMips: boolean; runs: SpriteParityResult[]; last: Partial<Record<ParityKey, SpriteParityResult>>; lightRuns: LightParityResult[]; lastLights?: LightParityResult; terrain: boolean; terrainRuns: TerrainParityResult[]; lastTerrain?: TerrainParityResult; composite: boolean; compositeRuns: CompositeParityResult[]; lastComposite?: CompositeParityResult } = { requested: false, sprites: false, lights: false, reason: "", noMips: false, runs: [], last: {}, lightRuns: [], terrain: false, terrainRuns: [], composite: false, compositeRuns: [] };

const fmt = (r: SpriteParityResult | undefined): string => !r ? "pending" :
  `${r.color.diff}/${r.color.covered} px differ (max d${r.color.maxDelta}), emissive ${r.emissive.diff}/${r.emissive.covered} (max d${r.emissive.maxDelta}); ${r.instances} rows, ${r.glDraws}/${r.gpuDraws} draws`;
export function parityLine(): string {
  if (!parityStatus.requested) return "";
  if (parityStatus.reason) return `parity: unavailable (${parityStatus.reason})`;
  const L = parityStatus.lastLights; const ll = !parityStatus.lights ? "" : `parity lights: ${!L ? "pending" : `${L.color.diff}/${L.w * L.h} px differ (max d${L.color.maxDelta}); ${L.lights} lights (${L.occluded} occluded)`}`;
  const T = parityStatus.lastTerrain; const tl = !parityStatus.terrain ? "" : `parity terrain: ${!T ? "pending" : `${T.color.diff}/${T.color.covered} px differ (max d${T.color.maxDelta}), emissive ${T.emissive.diff}; ${T.tileChunks} tile + ${T.meshChunks} mesh chunks, ${T.overlays} overlay, ${T.glDraws}/${T.gpuDraws} draws${T.textured ? (T.first ? ", tiles first" : ", mesh first") : ", mesh only"}`}`;
  const C = parityStatus.lastComposite; const cl = !parityStatus.composite ? "" : `parity composite: ${!C ? "pending" : `${C.color.diff}/${C.w * C.h} px differ (max d${C.color.maxDelta})${C.safe ? ", safe" : ""}; ${C.inputs.length} inputs${C.bloom ? `; bloom ${C.bloom.diff}/${C.bloom.w * C.bloom.h} px (max d${C.bloom.maxDelta})` : ""}`}`;
  const head = [tl, ll, cl].filter(Boolean).join("\n");
  if (!parityStatus.sprites) return head;
  return (head ? head + "\n" : "") + `parity sprites${parityStatus.noMips ? " (mips off)" : ""}: palette ${fmt(parityStatus.last.palette)} | all ${fmt(parityStatus.last.all)} | native rows: palette ${parityStatus.last["palette-native"]?.color.diff ?? "-"} px, all ${parityStatus.last["all-native"]?.color.diff ?? "-"} px`;
}

/** Acquire a GPUDevice (no canvas) and return the tee factory for IsoRenderer's `atlasGl` option + an attach() for the hook. */
export async function setupSpriteParity(gpu: GpuEntryLike | undefined, search = location.search): Promise<{ atlasGl: (gl: WebGL2RenderingContext) => AtlasGl; attach: (r: IsoRenderer) => void } | null> {
  parityStatus.requested = true; parityStatus.sprites = wantsSpriteParity(search); parityStatus.lights = wantsLightParity(search); parityStatus.terrain = wantsTerrainParity(search); parityStatus.composite = wantsCompositeParity(search);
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
        if (parityStatus.lights) {
          const LP = new LightParity(r.gl, device); let ln = 0; let lbusy = false; const keepL = new URLSearchParams(search).get("parityShots") === "1";
          r.onLightFrame = (lights, a) => {
            ln++; if (lbusy || ln < 90 || ln % 45 !== 22 || parityStatus.reason) return; // offset from the sprite runs
            lbusy = true;
            LP.run(lights, a, keepL).then((res) => {
              res.frame = ln; parityStatus.lastLights = res; { const { images: _i, ...lean } = res; void _i; parityStatus.lightRuns.push(lean); } if (parityStatus.lightRuns.length > 40) parityStatus.lightRuns.shift();
              (globalThis as { __parity?: unknown }).__parity = parityStatus;
              if (keepL) (globalThis as { __parityImages?: unknown }).__parityImages = { ...((globalThis as { __parityImages?: Record<string, unknown> }).__parityImages ?? {}), lights: res };
              console.info(`[parity] lights frame ${ln}: ${res.color.diff}/${res.w * res.h} px differ (max d${res.color.maxDelta}); ${res.lights} lights, ${res.occluded} occluded (${res.ms} ms)`);
            }, (e: unknown) => { parityStatus.reason = `light run failed: ${String(e).slice(0, 160)}`; console.warn("[parity]", e); }).finally(() => { lbusy = false; });
          };
        }
        if (parityStatus.terrain) {
          const TP = new TerrainParity(r.gl, device, tee.resolver()); let tn = 0; let tbusy = false; const keepT = new URLSearchParams(search).get("parityShots") === "1";
          r.onTerrainFrame = (terrain, a) => {
            tn++; if (tbusy || tn < 90 || tn % 45 !== 11 || parityStatus.reason) return; // offset from the sprite / light runs
            tbusy = true;
            TP.run(terrain, a, keepT).then((res) => {
              res.frame = tn; parityStatus.lastTerrain = res; { const { images: _i, ...lean } = res; void _i; parityStatus.terrainRuns.push(lean); } if (parityStatus.terrainRuns.length > 40) parityStatus.terrainRuns.shift();
              (globalThis as { __parity?: unknown }).__parity = parityStatus;
              if (keepT) (globalThis as { __parityImages?: unknown }).__parityImages = { ...((globalThis as { __parityImages?: Record<string, unknown> }).__parityImages ?? {}), terrain: res };
              console.info(`[parity] terrain frame ${tn}: ${res.color.diff}/${res.color.covered} px differ (max d${res.color.maxDelta}); ${res.tileChunks} tile + ${res.meshChunks} mesh chunks, ${res.glDraws}/${res.gpuDraws} draws (${res.ms} ms)`);
            }, (e: unknown) => { parityStatus.reason = `terrain run failed: ${String(e).slice(0, 160)}`; console.warn("[parity]", e); }).finally(() => { tbusy = false; });
          };
        }
        if (parityStatus.composite) {
          const CP = new CompositeParity(r.gl, device); let cn = 0; let cbusy = false; const keepC = new URLSearchParams(search).get("parityShots") === "1";
          r.onCompositeFrame = (f) => {
            cn++; if (cbusy || cn < 90 || cn % 45 !== 33 || parityStatus.reason) return; // offset from the other runs
            cbusy = true;
            CP.run(f, keepC).then((res) => {
              res.frame = cn; parityStatus.lastComposite = res; { const { images: _i, ...lean } = res; void _i; parityStatus.compositeRuns.push(lean); } if (parityStatus.compositeRuns.length > 40) parityStatus.compositeRuns.shift();
              (globalThis as { __parity?: unknown }).__parity = parityStatus;
              if (keepC) (globalThis as { __parityImages?: unknown }).__parityImages = { ...((globalThis as { __parityImages?: Record<string, unknown> }).__parityImages ?? {}), composite: res };
              console.info(`[parity] composite frame ${cn}: ${res.color.diff}/${res.w * res.h} px differ (max d${res.color.maxDelta}); inputs ${res.inputs.join(", ")}${res.bloom ? `; bloom ${res.bloom.diff}/${res.bloom.w * res.bloom.h} px (max d${res.bloom.maxDelta}, ${res.bloom.lit} lit)` : ""} (${res.ms} ms)`);
            }, (e: unknown) => { parityStatus.reason = `composite run failed: ${String(e).slice(0, 160)}`; console.warn("[parity]", e); }).finally(() => { cbusy = false; });
          };
        }
        if (!parityStatus.sprites) return;
        const P = new SpriteParity(r.gl, device, tee); let n = 0; let busy = false; let k = 0;
        const q = new URLSearchParams(location.search); const keep = q.get("parityShots") === "1";
        r.onSpriteFrame = (b, f) => {
          if (b.drawList().main.count === 0) { n = 0; return; } // loading / empty world: start counting once sprites are drawn
          n++; if (busy || n < 90 || n % 45 !== 0 || parityStatus.reason) return; // after the world settles, every 45 frames
          const key = KEYS[k++ % KEYS.length]!; const mode = key.startsWith("palette") ? "palette" : key.startsWith("sun") ? "sun" : "all"; busy = true;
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
