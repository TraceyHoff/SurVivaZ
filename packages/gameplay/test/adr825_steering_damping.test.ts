import { describe, expect, it } from "vitest";
import { CREATURE_TURN_RATE, dampCreatureFacing, dampSteerStep } from "../src/systems/steering.js";

describe("ADR-825: NPC/creature steering and facing damping", () => {
  it("dampCreatureFacing turns along the shortest arc at bounded rate", () => {
    const dt = 0.05;
    const f1 = dampCreatureFacing(0, Math.PI / 2, dt);
    expect(f1).toBeCloseTo(CREATURE_TURN_RATE * dt, 5);
    expect(f1).toBeLessThan(Math.PI / 2);

    // Wraps cleanly across -pi / +pi seam
    const fWrap = dampCreatureFacing(Math.PI - 0.1, -Math.PI + 0.1, dt);
    expect(fWrap).toBeCloseTo(-Math.PI + 0.1, 5);
  });

  it("dampSteerStep smoothly curves moderate turns and preserves direct arrival when close", () => {
    const out = { dx: 0, dy: 0, facing: 0 };
    // Travelling far (d=5) with a moderate 45 deg turn: gently curves between 0 and pi/4
    dampSteerStep(0, Math.cos(Math.PI / 4) * 5, Math.sin(Math.PI / 4) * 5, 5, 0.2, 0.05, out);
    const angle = Math.atan2(out.dy, out.dx);
    expect(angle).toBeGreaterThan(0.1);
    expect(angle).toBeLessThan(Math.PI / 4 - 0.05);
    expect(Math.hypot(out.dx, out.dy)).toBeCloseTo(1, 6);

    // Close to target (d=0.6): exact direct vector so combat/arrival is never delayed
    dampSteerStep(0, Math.cos(Math.PI / 4) * 0.6, Math.sin(Math.PI / 4) * 0.6, 0.6, 0.2, 0.05, out);
    expect(Math.atan2(out.dy, out.dx)).toBeCloseTo(Math.PI / 4, 6);
  });
});
