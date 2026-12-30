// ADR-721: the sky-glow pool sprite, painted at runtime (no PNG on disk — the snapshot push
// route carries text only). A soft radial gradient disc, pale aurora green-white, pre-squashed
// for the iso ground plane; the VFX overlay scales it into a wide, faint pool of light that
// drifts over the ground during auroras and streaks during meteors. Dedicated art for this
// purpose — it is a light pool, not a reused decal.
import { Px } from "./task34-art.js";
import { stablePaintedSpec, type PaintedCacheEnv } from "./painted-cache.js";
import { defaultAssemble, paintPaintedGroup, type PaintWorkerPool } from "./painted-core.js";
import type { AtlasSource } from "@engine/render";

export const SKY_GLOW_ATLAS_KEY = "sky_glow";
export const SKY_GLOW_SPRITE_KEY = "sky_glow";
const FRAME = 64;

/** Paint the glow disc: alpha falls off quadratically, squashed vertically for the iso plane. */
export function paintSkyGlowPixels(): { width: number; height: number; pixels: Uint8ClampedArray } {
  const px = new Px(FRAME, FRAME);
  const d = px.data;
  const cx = FRAME / 2, cy = FRAME / 2;
  for (let y = 0; y < FRAME; y++) {
    for (let x = 0; x < FRAME; x++) {
      const nx = (x - cx) / (FRAME / 2);
      const ny = (y - cy) / (FRAME / 4); // iso squash: ground circles are 2:1 ellipses
      const r2 = nx * nx + ny * ny;
      if (r2 >= 1) continue;
      const a = Math.pow(1 - Math.sqrt(r2), 2) * 170;
      const i = (y * FRAME + x) * 4;
      d[i] = 190; d[i + 1] = 255; d[i + 2] = 226; d[i + 3] = a;
    }
  }
  return { width: FRAME, height: FRAME, pixels: d };
}

const SKY_GLOW_SPEC = stablePaintedSpec("sky", () => `${paintSkyGlowPixels.toString()}`);
export const skyGlowSpecs = (): Map<string, string> => new Map([[SKY_GLOW_ATLAS_KEY, SKY_GLOW_SPEC]]);

/** Atlas sources for the sky-glow atlas (same contract as the footprint atlases). */
export async function skyGlowAtlasSources(env: PaintedCacheEnv = {}, pool?: PaintWorkerPool): Promise<Map<string, AtlasSource>> {
  return paintPaintedGroup({ name: "sky", specs: skyGlowSpecs, paint: () => [{ key: SKY_GLOW_ATLAS_KEY, ...paintSkyGlowPixels() }], assemble: defaultAssemble }, env, pool);
}
