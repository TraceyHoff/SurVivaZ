import { describe, expect, it } from "vitest";
import { IsoCamera } from "../src/camera.js";
import { FacingHysteresis, FACING_HYSTERESIS_RAD } from "../src/facingHysteresis.js";

describe("ADR-825: smooth camera panning/zoom & sprite facing hysteresis", () => {
  it("IsoCamera uses sub-pixel center while panMoving and snaps when settled", () => {
    const c = new IsoCamera();
    c.setViewport(1280, 800, 1);
    c.zoom = 1.5;
    c.x = 10.33; c.y = -4.27;
    const uSettled = c.viewUniform(new Float32Array(4));
    expect(Math.abs(uSettled[0]! * c.scale - Math.round(uSettled[0]! * c.scale))).toBeLessThan(1e-3);

    c.panMoving = true;
    const uMoving = c.viewUniform(new Float32Array(4));
    expect(uMoving[0]).toBeCloseTo(10.33, 5);
    expect(uMoving[1]).toBeCloseTo(-4.27, 5);

    c.panMoving = false;
    const uResettled = c.viewUniform(new Float32Array(4));
    expect(uResettled[0]).toBeCloseTo(uSettled[0]!, 5);
  });

  it("IsoCamera uses continuous scale while zoomMoving and snaps to quarter-steps when settled", () => {
    const c = new IsoCamera();
    c.setViewport(1082, 2402, 2.625);
    c.zoom = 1.4;
    expect(c.scale).toBe(3.75); // snapped quarter-step

    c.zoomMoving = true;
    expect(c.scale).toBeCloseTo(1.4 * 2.625, 6); // continuous during zoom transition

    c.zoomMoving = false;
    expect(c.scale).toBe(3.75);
  });

  it("FacingHysteresis prevents boundary flicker within ~12 deg and snaps on >90 deg turns", () => {
    const h = new FacingHysteresis(FACING_HYSTERESIS_RAD);
    const boundary = Math.PI / 8; // 22.5 deg (between E=0 and SE=45 deg)
    // Start facing East (0 rad)
    expect(h.filter(1, 0.05, 1)).toBeCloseTo(0.05, 5);
    // Cross slightly past the 22.5 deg boundary by +8 deg (0.14 rad < 0.21 rad deadzone) -> holds East (0)
    expect(h.filter(1, boundary + 0.14, 2)).toBeCloseTo(0, 5);
    // Oscillate back and forth across the boundary -> stays locked to East (0)
    expect(h.filter(1, boundary - 0.05, 3)).toBeCloseTo(0, 5);
    expect(h.filter(1, boundary + 0.18, 4)).toBeCloseTo(0, 5);
    // Push decisively past boundary + deadzone (+0.25 rad) -> flips to SE
    const flipped = h.filter(1, boundary + 0.25, 5);
    expect(flipped).toBeCloseTo(boundary + 0.25, 5);
    // Large turn (> 90 deg) snaps immediately
    const snapped = h.filter(1, Math.PI, 6);
    expect(snapped).toBeCloseTo(Math.PI, 5);
  });
});
