/** ADR-657 test kit: a CompositePass on the recording GL, with every optional input (bloom, two LUTs, shimmer, heat). */
import { CompositePass, type CompositeParams } from "../../src/composite.js";
import { DEFAULT_STYLE, mergeStyle } from "../../src/style.js";

const named = (n: string): WebGLTexture => ({ __n: n }) as unknown as WebGLTexture;
export const COMP_TEX = { scene: named("SceneTex"), emis: named("EmisTex"), light: named("LightTex") };
export function preparedComposite(gl: WebGL2RenderingContext): CompositePass {
  const c = new CompositePass(gl);
  (c as unknown as { prog: { u: unknown } }).prog.u = new Proxy({}, { get: (_x, k: string) => ({ __n: `u:${k}` }) });
  return c;
}
export function compositeParams(full: boolean): CompositeParams {
  const style = mergeStyle(DEFAULT_STYLE, { lightBands: 4, bandMix: 0.3, nightMinBrightness: 0.12 } as never);
  const heat = new Float32Array(16 * 4); for (let i = 0; i < heat.length; i++) heat[i] = (i * 7) % 13 + 0.5;
  return { ambient: [0.4, 0.45, 0.5], fog: 0.3, haze: 0.2, storm: 0.1, night: 0.6, wind: 0.4, time: 12.5, origin: [100, 900], size: [412, -914], style,
    ...(full ? { fogColor: [0.6, 0.65, 0.7] as const, bloom: named("BloomTex"), bloomStrength: 0.8, lutA: { tex: named("LutA"), size: 16 }, lutB: { tex: named("LutB"), size: 32 }, lutMix: 0.35,
      flash: 0.5, cloudOffset: [12, -7] as const, cloudAlpha: 0.25, heat, heatCount: 3, shimmerTex: named("Shimmer"), transparent: false } : {}) };
}
