/**
 * Pack A (3-tier barometer / weather station set): pure helpers shared by the WebGL2/WebGPU piece path (sprites.ts)
 * and the Canvas2D fallback (canvas2d.ts).
 *  - Tier 1 Wind Sock (`windsock`): pole `windsock_pole_<season>` + animated sock `windsock_sock` anim `s<stage>_d<dir>`
 *    mounted at (0, -63) 1x px from the ground pivot; the sock draws BEHIND the pole for dirs 4, 5, 6 (UL, U, UR).
 *  - Tier 2 Copper Barometer (`barometer_copper`): dial/needle loop by pressure tendency (rising / steady / falling / falling_fast).
 *  - Tier 3 Powered Weather Station (`barometer_powered`): `unlit` / `idle` from the powered piece state + 8-dir vane
 *    `barometer_powered_vane` anim `d<dir>` mounted at (0, -68).
 * Art direction index: 0=DR, 1=D, 2=DL, 3=L, 4=UL, 5=U, 6=UR, 7=R (screen directions of the default view).
 */
import { VIEW_COS, VIEW_SIN } from "@engine/world";

export interface WeatherStationDraw {
  /** 1 = wind sock, 2 = copper barometer, 3 = powered weather station */
  tier: 1 | 2 | 3;
  /** world wind direction in radians (direction the wind blows toward, +x east, +y south) */
  dir: number;
  /** windsock inflation stage 0 limp .. 3 full gale */
  stage: number;
  /** copper barometer loop: rising | steady | falling | falling_fast */
  anim?: string;
}

export const WINDSOCK_SOCK_SPRITE = "windsock_sock";
export const BAROMETER_VANE_SPRITE = "barometer_powered_vane";
export const WINDSOCK_SOCK_LIFT_PX = 63;
export const BAROMETER_VANE_LIFT_PX = 68;
const BEHIND_POLE_DIRS: ReadonlySet<number> = new Set([4, 5, 6]);

/** Art 8-direction index (0=DR .. 7=R) of a world wind direction as seen from view quarter q. */
export function windArtDir(dir: number, view = 0): number {
  const dx = Math.cos(dir), dy = Math.sin(dir);
  const k = ((Math.round(view) % 4) + 4) % 4, c = VIEW_COS[k]!, s = VIEW_SIN[k]!;
  const u = c * dx - s * dy, v = s * dx + c * dy;
  const sx = u - v, sy = (u + v) * 0.5; // iso screen offset (tileH = tileW / 2), y down
  const a = Math.atan2(sy, sx); // 0 = screen right, increases clockwise on screen
  return ((Math.round(a / (Math.PI / 4)) - 1) % 8 + 8) % 8;
}

export const windsockSockAnim = (stage: number, d: number): string => `s${Math.max(0, Math.min(3, stage | 0))}_d${d & 7}`;
export const windsockSockBehindPole = (d: number): boolean => BEHIND_POLE_DIRS.has(d & 7);
export const vaneAnim = (d: number): string => `d${d & 7}`;

/** Copper barometer loop name for a Tendency value (0 steady, 1 rising, 2 falling, 3 falling fast). */
export function copperBarometerAnim(tendency: number): string {
  return tendency === 1 ? "rising" : tendency === 2 ? "falling" : tendency === 3 ? "falling_fast" : "steady";
}

/** Station tier of a piece key, else 0. */
export function weatherStationTier(key: string | undefined): 0 | 1 | 2 | 3 {
  return key === "windsock" ? 1 : key === "barometer_copper" ? 2 : key === "barometer_powered" ? 3 : 0;
}
