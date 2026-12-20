// Pack 1A: SwimFx drives the pixel-art water VFX (entry splash, ripple, tread foam, 8-way wake) on the VfxLayer.
import { describe, expect, it } from "vitest";
import { SwimFx, SWIM_FX, SWIM_FOAM_KEY, SWIM_RIPPLE_KEY, SWIM_SPLASH_KEY, SWIM_WAKE_KEY, type SwimSample } from "../src/swimFx.js";
import { VfxLayer } from "../src/vfx.js";

const IDS: Record<string, number> = { [SWIM_RIPPLE_KEY]: 1, [SWIM_FOAM_KEY]: 2, [SWIM_SPLASH_KEY]: 3, [SWIM_WAKE_KEY]: 4 };
const idOf = (k: string): number | undefined => IDS[k];
const live = (v: VfxLayer, id: number) => v.active.filter((i) => i.spriteId === id && !i.dead);
const DT = 1 / 60;
function run(fx: SwimFx, v: VfxLayer, frames: number, at: (f: number) => SwimSample[]): void {
  for (let f = 0; f < frames; f++) { v.update(v.now + DT); const s = at(f); fx.update(v, idOf, s, s.length, DT); }
}

describe("SwimFx", () => {
  it("a swimmer first seen after the effect was already running gets the entry splash + ripple; one seen on the very first frame does not", () => {
    const v = new VfxLayer(), fx = new SwimFx();
    run(fx, v, 3, () => []); // warm (view is running, nobody swimming)
    run(fx, v, 1, () => [{ id: 7, x: 10, y: 10, z: 0, facing: 0 }]);
    expect(live(v, IDS[SWIM_SPLASH_KEY]!)).toHaveLength(1); expect(live(v, IDS[SWIM_RIPPLE_KEY]!)).toHaveLength(1);
    const cold = new VfxLayer(), fx2 = new SwimFx();
    run(fx2, cold, 1, () => [{ id: 7, x: 10, y: 10, z: 0, facing: 0 }]); // first frame ever (world load): already in the water, no splash
    expect(live(cold, IDS[SWIM_SPLASH_KEY]!)).toHaveLength(0);
  });
  it("a stationary swimmer treads water (looping foam, no wake); a moving one trails a wake instead, facing follows the heading", () => {
    const v = new VfxLayer(), fx = new SwimFx();
    run(fx, v, 2, () => []);
    run(fx, v, 30, () => [{ id: 1, x: 5, y: 5, z: 0, facing: 1 }]);
    expect(live(v, IDS[SWIM_FOAM_KEY]!)).toHaveLength(1); expect(live(v, IDS[SWIM_WAKE_KEY]!)).toHaveLength(0);
    const foam = live(v, IDS[SWIM_FOAM_KEY]!)[0]!; expect(foam.lifetime).toBe(Infinity); expect(foam.sortBias).toBe(SWIM_FX.under);
    const speed = 2; // tiles/s, well over moveSpeed
    run(fx, v, 40, (f) => [{ id: 1, x: 5 + speed * DT * f, y: 5, z: 0, facing: 2.5 }]);
    expect(live(v, IDS[SWIM_WAKE_KEY]!)).toHaveLength(1);
    const wake = live(v, IDS[SWIM_WAKE_KEY]!)[0]!; expect(wake.facing).toBe(2.5); expect(wake.sortBias).toBe(SWIM_FX.under);
    expect(wake.x).toBeGreaterThan(5); // follows the swimmer
    // the foam fades out (finite lifetime now) and is dropped soon after
    run(fx, v, 30, (f) => [{ id: 1, x: 6.4 + speed * DT * f, y: 5, z: 0, facing: 0.5 }]);
    expect(live(v, IDS[SWIM_FOAM_KEY]!).length).toBe(0); expect(live(v, IDS[SWIM_WAKE_KEY]!)[0]!.facing).toBe(0.5); // heading update
    // stops again -> wake fades, foam returns
    run(fx, v, 60, () => [{ id: 1, x: 9, y: 5, z: 0, facing: 0.5 }]);
    expect(live(v, IDS[SWIM_WAKE_KEY]!)).toHaveLength(0); expect(live(v, IDS[SWIM_FOAM_KEY]!)).toHaveLength(1);
  });
  it("a swimmer that leaves the water drops all of its loops", () => {
    const v = new VfxLayer(), fx = new SwimFx();
    run(fx, v, 2, () => []); run(fx, v, 20, () => [{ id: 3, x: 0, y: 0, z: 0, facing: 0 }]);
    expect(fx.count()).toBe(1);
    run(fx, v, 30, () => []);
    expect(fx.count()).toBe(0); expect(live(v, IDS[SWIM_FOAM_KEY]!)).toHaveLength(0);
  });
  it("is capped by SWIM_FX.cap x scale, merges a rider and its mount, and never spawns an unregistered sprite", () => {
    const v = new VfxLayer(), fx = new SwimFx(); const many: SwimSample[] = []; for (let i = 0; i < 80; i++) many.push({ id: i, x: i * 3, y: 0, z: 0, facing: 0 });
    run(fx, v, 2, () => []); run(fx, v, 5, () => many);
    expect(fx.count()).toBe(SWIM_FX.cap);
    fx.scale = 0.25; run(fx, v, 2, () => many); expect(fx.count()).toBe(Math.round(SWIM_FX.cap * 0.25));
    const v2 = new VfxLayer(), f2 = new SwimFx(); run(f2, v2, 2, () => []);
    run(f2, v2, 5, () => [{ id: 1, x: 4, y: 4, z: 0, facing: 0 }, { id: 2, x: 4.05, y: 4, z: 0, facing: 0 }]);
    expect(f2.count()).toBe(1);
    const v3 = new VfxLayer(), f3 = new SwimFx(); f3.update(v3, () => undefined, [{ id: 1, x: 0, y: 0, z: 0, facing: 0 }], 1, DT); f3.update(v3, () => undefined, [{ id: 1, x: 0, y: 0, z: 0, facing: 0 }], 1, DT);
    expect(v3.active).toHaveLength(0);
  });
  it("wading steps: walk = ripple, run = entry splash (one-shot, under the actor)", () => {
    const v = new VfxLayer(), fx = new SwimFx();
    expect(fx.step(v, idOf, 1, 1, 0, false)).toBe(true); expect(fx.step(v, idOf, 1, 1, 0, true)).toBe(true);
    expect(live(v, IDS[SWIM_RIPPLE_KEY]!)).toHaveLength(1); expect(live(v, IDS[SWIM_SPLASH_KEY]!)).toHaveLength(1);
    expect(v.active.every((i) => i.sortBias === SWIM_FX.under && Number.isFinite(i.lifetime))).toBe(true);
  });
});
