import { describe, expect, it } from "vitest";
import { IsoCamera } from "../src/camera.js";

describe("IsoCamera NaN / Infinity / zero-viewport stability guards", () => {
  it("ignores non-positive and non-finite viewport dimensions", () => {
    const cam = new IsoCamera();
    cam.setViewport(1280, 720, 2);
    cam.setViewport(0, 0, 0);
    cam.setViewport(-100, Number.NaN, Number.POSITIVE_INFINITY);
    expect(cam.viewW).toBe(1280);
    expect(cam.viewH).toBe(720);
    expect(cam.dpr).toBe(2);

    const out = new Float32Array(4);
    cam.viewUniform(out);
    for (let i = 0; i < 4; i++) expect(Number.isFinite(out[i]!)).toBe(true);
  });

  it("ignores NaN/Infinity in lookAt, panScreen, and zoomAt", () => {
    const cam = new IsoCamera();
    cam.setViewport(800, 600, 1);
    cam.lookAt(10, 20, 0);
    const x0 = cam.x, y0 = cam.y, z0 = cam.zoom;

    cam.lookAt(Number.NaN, 5, 0);
    cam.lookAt(5, Number.POSITIVE_INFINITY, 0);
    cam.panScreen(Number.NaN, 10);
    cam.panScreen(10, Number.NEGATIVE_INFINITY);
    cam.zoomAt(Number.NaN, 400, 300);
    cam.zoomAt(0, 400, 300);
    cam.zoomAt(-2, 400, 300);
    cam.zoomAt(1.5, Number.NaN, 300);

    expect(cam.x).toBe(x0);
    expect(cam.y).toBe(y0);
    expect(cam.zoom).toBe(z0);
  });

  it("recovers safely in viewUniform even if fields were corrupted externally", () => {
    const cam = new IsoCamera();
    cam.x = Number.NaN;
    cam.y = Number.POSITIVE_INFINITY;
    cam.viewW = 0;
    cam.viewH = -5;
    const out = new Float32Array(4);
    cam.viewUniform(out);
    for (let i = 0; i < 4; i++) expect(Number.isFinite(out[i]!)).toBe(true);
    expect(Math.abs(out[0]!)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(out[1]!)).toBeLessThanOrEqual(0.5);
    expect(out[2]!).toBeGreaterThan(0);
    expect(out[3]!).toBeLessThan(0);
  });
});
