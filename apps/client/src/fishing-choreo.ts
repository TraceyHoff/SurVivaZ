/**
 * ADR-835: fishing choreography, pure (no world, no GL): turns "this fisher cast at time T / caught a fish at time C" into the
 * rod pose, the water VFX that should be alive, and the fishing line's end point, as a function of the render clock.
 *
 * Timeline (seconds; frame counts / fps are the delivered held_fishing_rod + fx_fishing art):
 *   cast  (castAt):  rod cast pose 0..0.6 (6f @ 10 fps); the line flies tip -> water 0..0.4; fx_cast_splash at 0.4;
 *                    fx_bobber_idle from 0.65 on, slack line (sag 5), rod on its looping idle.
 *   catch (catchAt): the sim resolved a bite at this tick (FishCaught): fx_bobber_bite 0..0.6 (the line follows the stem, then the
 *                    waterline once the bobber is under); rod bend from 0.2; fx_fish_thrash + fx_line_spray 0.5..1.1 on a taut line;
 *                    rod lift 1.1..1.6 (the line end rises with the fish) and the species leap (fx_fish_<species>) at 1.225; then
 *                    the sim's own re-cast replays the cast.
 * A silent re-roll (the bite missed: waitUntilTick moved without a catch) restarts the cast.
 */
export const FISH_FX = {
  castDur: 0.6, castLand: 0.4, bobberAt: 0.65,
  biteDur: 0.6, bendAt: 0.2, thrashAt: 0.5, fightEnd: 1.1, liftDur: 0.5,
  /** Lift frame 1 (4f @ 8 fps) = 0.125 s into the lift: the caught fish leaves the water. */
  leapAt: 1.1 + 0.125,
  /** Same-fisher catch events closer than this are one catch (a reconciliation replay re-emits the event). */
  dedupe: 1.0,
  sagWait: 5, sagBite: 2.5, sagFight: 0.6, sagLift: 1.2, castArc: 14, liftRise: 22,
  /** Frame rates / counts of the fx_fishing sprites (idle anims) and the rod states, mirrored from the manifest (a test pins them). */
  bobberIdle: { fps: 6, frames: 6 }, bobberBite: { fps: 10, frames: 6 }, thrash: { fps: 12, frames: 6 }, spray: { fps: 10, frames: 4 }, splash: { fps: 10, frames: 4 },
} as const;
export const RECAST_AT = FISH_FX.fightEnd + FISH_FX.liftDur;

/** Line end offsets (art px from the waterline anchor) per frame, from fishing_vfx_points.json relAnchor ([0,0] where the stem is submerged). */
export const BOBBER_IDLE_END: readonly (readonly [number, number])[] = [[-1, -8], [-1, -8], [-1, -7], [-1, -7], [-1, -8], [-1, -9]];
export const BOBBER_BITE_END: readonly (readonly [number, number])[] = [[0, -7], [-2, -6], [-1, -3], [0, 0], [0, 0], [0, 0]];
export const THRASH_END: readonly (readonly [number, number])[] = [[-13, -3], [-13, -5], [-13, -6], [-13, -4], [-13, -6], [-13, -5]];

/** One fisher's choreography state; times are on the render clock. catchAt < 0 = no catch in progress. */
export interface FishState { castAt: number; catchAt: number; waitTick: number }
export const newFishState = (now: number, waitTick: number): FishState => ({ castAt: now, catchAt: -1, waitTick });

export type BobberKind = "none" | "idle" | "bite";
export interface FishView {
  /** Rod animation to play ("" = the rod's looping idle) and its clock. */
  anim: "" | "cast" | "bend" | "lift"; animT: number;
  bobber: BobberKind; bobberT: number;
  splash: boolean; thrash: boolean; spray: boolean;
  /** Line: end offset from the waterline point (art px), sag, cast flight (undefined once landed). */
  endDx: number; endDy: number; sag: number; flight: number | undefined;
  /** Seconds since the catch began (-1: none), for the leap + spawn edges. */
  catchT: number;
}
export const newFishView = (): FishView => ({ anim: "", animT: 0, bobber: "none", bobberT: 0, splash: false, thrash: false, spray: false, endDx: 0, endDy: 0, sag: 0, flight: undefined, catchT: -1 });

const frameAt = (t: number, fps: number, n: number, loop: boolean): number => { const i = Math.floor(Math.max(0, t) * fps); return loop ? i % n : Math.min(n - 1, i); };
const ease = (u: number): number => 1 - (1 - u) * (1 - u);

/** A catch resolved (FishCaught): returns false (and changes nothing) for a duplicate inside the dedupe window. */
export function startCatch(st: FishState, now: number): boolean {
  if (st.catchAt >= 0 && now - st.catchAt < FISH_FX.dedupe) return false;
  settle(st, now); st.catchAt = now; return true;
}
/** The bite missed (the wait moved without a catch): the line is re-cast. */
export function startRecast(st: FishState, now: number): void { if (st.catchAt < 0) st.castAt = now; }
/** Roll a finished catch over into the re-cast the sim performs on its own. */
export function settle(st: FishState, now: number): void {
  if (st.catchAt >= 0 && now - st.catchAt >= RECAST_AT) { st.castAt = st.catchAt + RECAST_AT; st.catchAt = -1; }
}

/** Evaluate the choreography at `now` into `out` (allocation-free). */
export function fishView(st: FishState, now: number, out: FishView): FishView {
  settle(st, now);
  out.splash = false; out.thrash = false; out.spray = false; out.bobber = "none"; out.bobberT = 0; out.flight = undefined; out.endDx = 0; out.endDy = 0; out.catchT = -1;
  if (st.catchAt >= 0) {
    const tc = now - st.catchAt; out.catchT = tc;
    if (tc < FISH_FX.biteDur) {
      out.bobber = "bite"; out.bobberT = tc; out.sag = FISH_FX.sagBite;
      const e = BOBBER_BITE_END[frameAt(tc, FISH_FX.bobberBite.fps, FISH_FX.bobberBite.frames, false)]!; out.endDx = e[0]; out.endDy = e[1];
    }
    if (tc >= FISH_FX.thrashAt && tc < FISH_FX.fightEnd) {
      out.thrash = true; out.spray = true; out.sag = FISH_FX.sagFight;
      const e = THRASH_END[frameAt(tc - FISH_FX.thrashAt, FISH_FX.thrash.fps, FISH_FX.thrash.frames, true)]!; out.endDx = e[0]; out.endDy = e[1];
      out.endDy += (frameAt(tc, 12, 2, true) - 0.5) * 0.6; // taut line: 0.3 px jitter in step with the bend
    }
    if (tc < FISH_FX.bendAt) { out.anim = ""; out.animT = 0; }
    else if (tc < FISH_FX.fightEnd) { out.anim = "bend"; out.animT = tc - FISH_FX.bendAt; }
    else { out.anim = "lift"; out.animT = tc - FISH_FX.fightEnd; out.sag = FISH_FX.sagLift; out.endDy = -FISH_FX.liftRise * Math.min(1, out.animT / FISH_FX.liftDur); out.endDx = 0; }
    return out;
  }
  const tc = now - st.castAt;
  if (tc < FISH_FX.castDur) { out.anim = "cast"; out.animT = tc; } else { out.anim = ""; out.animT = 0; }
  out.sag = FISH_FX.sagWait;
  if (tc < FISH_FX.castLand) out.flight = ease(tc / FISH_FX.castLand);
  out.splash = tc >= FISH_FX.castLand;
  if (tc >= FISH_FX.bobberAt) {
    out.bobber = "idle"; out.bobberT = tc - FISH_FX.bobberAt;
    const e = BOBBER_IDLE_END[frameAt(out.bobberT, FISH_FX.bobberIdle.fps, FISH_FX.bobberIdle.frames, true)]!; out.endDx = e[0]; out.endDy = e[1];
  } else if (tc >= FISH_FX.castLand) { const e = BOBBER_IDLE_END[0]!; out.endDx = e[0]; out.endDy = e[1]; }
  return out;
}
