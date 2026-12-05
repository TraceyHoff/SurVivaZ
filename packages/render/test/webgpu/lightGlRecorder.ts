/** ADR-656 test kit: a LightPass on the recording GL with a deterministic frame (3 lights, one occluded by a wall). */
import { PrevTransform, Transform, World } from "@engine/core";
import { DEFAULT_ISO } from "@engine/world";
import { LightPass } from "../../src/lighting.js";
import { LightSource } from "../../src/components.js";
import type { LightOcclusionProvider } from "../../src/lightOcclusion.js";

export const LIGHT_RECT = { x0: -100000, y0: -100000, x1: 100000, y1: 100000 };
export const LIGHT_VIEW = new Float32Array([10, 20, 0.004, -0.002]);
const wallEast: LightOcclusionProvider = { passageAt: (x, _y, l) => (l === 0 && x === 12 ? -1 : 1), verticalPassageAt: () => 0, epoch: () => 0 };

export function lightWorld(): World {
  const w = new World(); w.register(Transform); w.register(PrevTransform); w.register(LightSource);
  const put = (x: number, y: number, radius: number, intensity: number, r: number, g: number, b: number, flicker: number): void => {
    const e = w.create(); w.add(e, Transform, { x, y, z: 0 }); w.add(e, LightSource, { radius, intensity, r, g, b, flicker });
  };
  put(10.5, 10.5, 3, 1.2, 1, 0.6, 0.3, 0); put(4.5, 6.5, 5, 0.8, 0.4, 0.6, 1, 0.45); put(-3.5, 2.5, 2, 1.5, 1, 1, 0.8, 0.2);
  return w;
}

/** A prepared LightPass (uniform locations named u:<name> so uniform calls are visible in the stream). */
export function preparedLights(gl: WebGL2RenderingContext, occluded = true): LightPass {
  const p = new LightPass(gl, { ...DEFAULT_ISO });
  (p as unknown as { prog: { u: unknown } }).prog.u = new Proxy({}, { get: (_t, k: string) => ({ __n: `u:${k}` }) });
  if (occluded) p.occlusion = wallEast;
  p.resize(400, 300);
  p.prepare(lightWorld(), 1, LIGHT_RECT, true, undefined, undefined, 0);
  return p;
}
