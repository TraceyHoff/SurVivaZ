import { describe, it, expect } from "vitest";
import { AnimState as CoreAnimState } from "@engine/core";
import { AnimPhaseTracker, ANIM_SPEED_MIN_FACTOR, ANIM_SPEED_MAX_FACTOR, nominalSpeedForState } from "../src/animPhase.js";
import { VfxLayer } from "../src/vfx.js";

describe("ADR-886: AnimPhaseTracker & VfxLayer overlay pooling", () => {
  it("scales walk/run animation cadence smoothly with ground speed without backwards phase jumps", () => {
    const tracker = new AnimPhaseTracker();
    const tickHz = 20;
    // Start walking at nominal speed (4.0 tiles/s)
    let prev = tracker.sample(7, CoreAnimState.Walk, 0, 0, tickHz, 1, 4.0, 1);
    expect(prev).toBeCloseTo(0, 6);
    // Advance 10 frames (0.5 s) at half speed (2.0 tiles/s -> factor 0.5)
    for (let f = 2; f <= 11; f++) {
      const t = tracker.sample(7, CoreAnimState.Walk, 0, (f - 1) * 1.0, tickHz, 1, 2.0, f);
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
    // After 0.5 s slowing from 4.0 toward 2.0, phase should be strictly less than 0.5 s (no foot-skating!)
    expect(prev).toBeLessThan(0.45);
    expect(prev).toBeGreaterThan(0.5 * ANIM_SPEED_MIN_FACTOR);

    // Accelerate to fast sprint (10 tiles/s -> clamped at ANIM_SPEED_MAX_FACTOR): phase stays monotonic
    const beforeFast = prev;
    for (let f = 12; f <= 21; f++) {
      const t = tracker.sample(7, CoreAnimState.Walk, 0, (f - 1) * 1.0, tickHz, 1, 10.0, f);
      expect(t).toBeGreaterThan(prev);
      prev = t;
    }
    expect(prev - beforeFast).toBeGreaterThan(0.5);
    expect(prev - beforeFast).toBeLessThanOrEqual(0.5 * ANIM_SPEED_MAX_FACTOR + 1e-4);
  });

  it("preserves stride phase seamlessly across Walk <-> Run transitions instead of snapping to 0", () => {
    const tracker = new AnimPhaseTracker();
    const tickHz = 20;
    let phase = 0;
    for (let f = 1; f <= 10; f++) {
      phase = tracker.sample(3, CoreAnimState.Walk, 0, f, tickHz, 1, nominalSpeedForState(CoreAnimState.Walk), f);
    }
    expect(phase).toBeGreaterThan(0.4);
    // Switch to Run with a brand new startTick (11) on frame 11: phase continues smoothly!
    const runPhase = tracker.sample(3, CoreAnimState.Run, 11, 11, tickHz, 1, nominalSpeedForState(CoreAnimState.Run), 11);
    expect(runPhase).toBeGreaterThan(phase);
    // Switch back to Walk with startTick (12) on frame 12: phase still continues smoothly!
    const walkBack = tracker.sample(3, CoreAnimState.Walk, 12, 12, tickHz, 1, nominalSpeedForState(CoreAnimState.Walk), 12);
    expect(walkBack).toBeGreaterThan(runPhase);
  });

  it("keeps stationary locomotion previews at baseRate and non-locomotion states tick-exact", () => {
    const tracker = new AnimPhaseTracker();
    const tickHz = 20;
    const t0 = tracker.sample(1, CoreAnimState.Walk, 0, 0, tickHz, 1.25, 0, 1);
    const t1 = tracker.sample(1, CoreAnimState.Walk, 0, 10, tickHz, 1.25, 0, 2);
    // dtSec is capped at 0.1s per sample step for stability; 10 small steps at 0 speed == 0.5 * 1.25
    expect(t0).toBe(0);
    expect(t1).toBeCloseTo(0.1 * 1.25, 5);

    // Attack state must be exact (tickTime - startTick) / tickHz * baseRate
    const atk = tracker.sample(1, CoreAnimState.Attack, 100, 105, tickHz, 1, 5.0, 3);
    expect(atk).toBeCloseTo(0.25, 6);
  });

  it("recycles internal overlay VfxInstance objects across frames without affecting caller .dead flags", () => {
    const vfx = new VfxLayer();
    const flame = vfx.spawn({ spriteId: 10, x: 1, y: 2, lifetime: 0.2 });
    vfx.overlay = [
      { spriteId: 20, x: 3, y: 4, flat: true },
      { spriteId: 21, x: 5, y: 6, flat: true },
    ];
    vfx.update(0.1);
    const firstOverlays = vfx.active.filter((v) => v.overlay);
    expect(firstOverlays.length).toBe(2);
    expect(flame.dead).toBeUndefined();

    // Next frame: overlays should reuse the exact same object instances from the internal pool
    vfx.overlay = [
      { spriteId: 22, x: 7, y: 8, flat: false },
      { spriteId: 23, x: 9, y: 10, flat: true },
    ];
    vfx.update(0.15);
    const secondOverlays = vfx.active.filter((v) => v.overlay);
    expect(secondOverlays.length).toBe(2);
    expect(new Set(secondOverlays)).toEqual(new Set(firstOverlays));
    expect(secondOverlays.map((v) => v.spriteId).sort()).toEqual([22, 23]);

    // Non-overlay flame still gets dead = true when expired
    vfx.update(0.5);
    expect(flame.dead).toBe(true);
  });
});
