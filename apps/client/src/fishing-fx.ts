/**
 * ADR-835: the fishing presentation driver. Per frame the view hands it every entity that has a Fishing line out (the local
 * predicted fisher on a client; every fisher in a host/singleplayer world); it runs the pure choreography (fishing-choreo.ts),
 * answers GameplayBindings.heldPose (rod cast / bend / lift + the fishing line to the water) and keeps the fx_fishing water
 * VFX (cast splash, bobber idle / bite, fish thrash, line spray) alive on the VfxLayer. Render-side only: no sim state, no rng.
 * The FishCaught presentation event starts the catch sequence and tells the view how long to hold the species leap so it
 * lines up with the rod lift (onCaught).
 */
import type { HeldPose } from "@engine/render";
import type { VfxInstance, VfxLayer } from "@engine/render";
import { FISH_FX, fishView, newFishState, newFishView, startCatch, startRecast, type FishState, type FishView } from "./fishing-choreo.js";

export const FISHING_SPRITES = {
  splash: "fx_cast_splash", bobberIdle: "fx_bobber_idle", bobberBite: "fx_bobber_bite", thrash: "fx_fish_thrash", spray: "fx_line_spray", dot: "fx_fishing_line_px",
} as const;
/** Lifetime of a "persistent" instance: killed by the driver when its state ends. */
const FOREVER = 1e9;
/** Draw scale of the 64x32 fx_fishing cells (the art is authored for 1x). */
export const FISHING_FX_SCALE = 1;
/** The line-spray sprite sits a few world px toward the angler along the line (art: 20 px ~ 0.3 tile). */
const SPRAY_TOWARD_ANGLER = 0.3;

export interface FisherInput { ne: number; ve: number; castX: number; castY: number; waitTick: number; x: number; y: number }
interface Fisher {
  st: FishState; fv: FishView; pose: HeldPose; ve: number; castX: number; castY: number;
  castSeen: number; splashed: boolean;
  bobber: VfxInstance | undefined; bobberKind: string; thrash: VfxInstance | undefined; spray: VfxInstance | undefined;
}

export class FishingFx {
  private fishers = new Map<number, Fisher>();
  private poses = new Map<number, HeldPose>();
  private now = 0;
  constructor(private readonly stream?: { retain(): void; release(): void }) {}

  /** GameplayBindings.heldPose: the pose of the view entity's main-hand item (undefined unless it is fishing). */
  readonly heldPose = (ve: number): HeldPose | undefined => (this.poses.size === 0 ? undefined : this.poses.get(ve));
  get active(): number { return this.fishers.size; }
  /** The renderer clock of the last update (the catch event handler reads it; the sim tick is not on that clock). */
  get time(): number { return this.now; }

  /** FishCaught on net entity `ne`: starts the catch choreography. Returns the seconds the species leap should wait (0 = untracked
   *  fisher, leap at once) or -1 when it is a duplicate of a catch already playing (a replayed event). */
  onCaught(ne: number): number {
    const f = this.fishers.get(ne); if (!f) return 0;
    return startCatch(f.st, this.now) ? FISH_FX.leapAt : -1;
  }

  /** Drive every fisher for this frame. `now` is the renderer clock (vfx.now). */
  update(now: number, fishers: Iterable<FisherInput>, vfx: VfxLayer | undefined, idOf: (key: string) => number | undefined, zAt: (x: number, y: number) => number): void {
    this.now = now;
    const seen = new Set<number>();
    const dot = idOf(FISHING_SPRITES.dot);
    for (const i of fishers) {
      seen.add(i.ne);
      let f = this.fishers.get(i.ne);
      if (f && (f.castX !== i.castX || f.castY !== i.castY || f.ve !== i.ve)) { this.drop(i.ne, vfx); f = undefined; } // a new cast point is a fresh cast
      if (!f) {
        const wasIdle = this.fishers.size === 0;
        f = { st: newFishState(now, i.waitTick), fv: newFishView(), pose: { anim: "", t: 0 }, ve: i.ve, castX: i.castX, castY: i.castY, castSeen: NaN, splashed: false, bobber: undefined, bobberKind: "none", thrash: undefined, spray: undefined };
        this.fishers.set(i.ne, f); this.poses.set(i.ve, f.pose);
        if (wasIdle) this.stream?.retain();
      } else if (i.waitTick !== f.st.waitTick) { if (f.st.catchAt < 0 || now - f.st.catchAt >= FISH_FX.dedupe) startRecast(f.st, now); f.st.waitTick = i.waitTick; }
      const was = f.st.catchAt; const fv = fishView(f.st, now, f.fv);
      if (was !== f.st.catchAt || f.castSeen !== f.st.castAt) { f.splashed = false; f.castSeen = f.st.castAt; }
      const z = zAt(i.castX, i.castY) + 0.04;
      const p = f.pose; p.anim = fv.anim; p.t = fv.animT;
      if (dot !== undefined) {
        const ln = (p.line ??= { dot, x: 0, y: 0, z: 0, dx: 0, dy: 0, sag: 0, arc: FISH_FX.castArc });
        ln.dot = dot; ln.x = i.castX; ln.y = i.castY; ln.z = z; ln.dx = fv.endDx; ln.dy = fv.endDy; ln.sag = fv.sag;
        if (fv.flight !== undefined) ln.flight = fv.flight; else delete ln.flight;
      } else delete p.line;
      if (vfx) this.vfx(f, fv, i, z, vfx, idOf);
    }
    for (const ne of [...this.fishers.keys()]) if (!seen.has(ne)) this.drop(ne, vfx);
  }

  private spawn(vfx: VfxLayer, idOf: (k: string) => number | undefined, key: string, x: number, y: number, z: number, lifetime: number): VfxInstance | undefined {
    const id = idOf(key); if (id === undefined) return undefined;
    return vfx.spawn({ spriteId: id, x, y, z, lifetime, scale: FISHING_FX_SCALE, emissive: false, alpha: 1 });
  }
  private vfx(f: Fisher, fv: FishView, i: FisherInput, z: number, vfx: VfxLayer, idOf: (k: string) => number | undefined): void {
    if (fv.splash && !f.splashed && f.st.catchAt < 0) { f.splashed = true; this.spawn(vfx, idOf, FISHING_SPRITES.splash, i.castX, i.castY, z, 0.4); }
    if (f.bobberKind !== fv.bobber || (f.bobber?.dead && fv.bobber === "idle")) {
      if (f.bobber) vfx.kill(f.bobber); f.bobber = undefined; f.bobberKind = fv.bobber;
      if (fv.bobber === "idle") f.bobber = this.spawn(vfx, idOf, FISHING_SPRITES.bobberIdle, i.castX, i.castY, z, FOREVER);
      else if (fv.bobber === "bite") f.bobber = this.spawn(vfx, idOf, FISHING_SPRITES.bobberBite, i.castX, i.castY, z, FISH_FX.biteDur);
    }
    if (fv.thrash && !f.thrash) f.thrash = this.spawn(vfx, idOf, FISHING_SPRITES.thrash, i.castX, i.castY, z, FOREVER);
    else if (!fv.thrash && f.thrash) { vfx.kill(f.thrash); f.thrash = undefined; }
    if (fv.spray && !f.spray) {
      const dx = i.x - i.castX, dy = i.y - i.castY, d = Math.hypot(dx, dy) || 1;
      f.spray = this.spawn(vfx, idOf, FISHING_SPRITES.spray, i.castX + (dx / d) * SPRAY_TOWARD_ANGLER, i.castY + (dy / d) * SPRAY_TOWARD_ANGLER, z, FOREVER);
    } else if (!fv.spray && f.spray) { vfx.kill(f.spray); f.spray = undefined; }
  }
  private drop(ne: number, vfx: VfxLayer | undefined): void {
    const f = this.fishers.get(ne); if (!f) return;
    if (vfx) for (const v of [f.bobber, f.thrash, f.spray]) if (v) vfx.kill(v);
    this.fishers.delete(ne); this.poses.delete(f.ve);
    if (this.fishers.size === 0) this.stream?.release();
  }
  /** Drop everything (world swap / teardown). */
  clear(vfx: VfxLayer | undefined): void { for (const ne of [...this.fishers.keys()]) this.drop(ne, vfx); }
}

