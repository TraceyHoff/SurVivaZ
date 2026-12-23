/**
 * ADR-859 (part 3): Auto starts at the device's tier. The audit found the probe
 * itself (ADR-116 classifyDevice) was NOT pessimistic — the defect was timing:
 * IsoRenderer fed the controller from the first rendered frame, so the
 * first-seconds bench and the governor's EMA judged the frames rendered behind
 * the loading/entry overlay (worldgen, streaming, atlas build — the session's
 * slowest), demoting the probed tier step by step before play began; the
 * step-up hysteresis then often never recovered it in-session. Fix: the
 * controller holds all samples from construction until entry settle
 * (IsoRenderer.stampRetierClock), and the probe record gains the display
 * (DPR + screen size) with one conservative rule: an integrated GPU driving a
 * 4K-class native pixel load starts medium, ceiling unchanged.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { classifyDevice } from "../src/deviceTier.js";
import { QualityController } from "../src/quality.js";

const run = (q: QualityController, ms: number, dt: number) => { let c = 0; for (let t = 0; t < ms; t += dt) if (q.feed(dt)) c++; return c; };
const STRONG = { cores: 8, memoryGB: 8, maxTextureSize: 16384, fboOk: true };

describe("ADR-859 probe classification (ADR-116 matrix, extended)", () => {
  it("a capable phone starts high (start 2, ceiling 2)", () => {
    const v = classifyDevice({ ...STRONG, renderer: "Apple GPU", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" });
    expect(v.klass).toBe("mobile-high"); expect(v.start).toBe(2); expect(v.ceiling).toBe(2);
  });
  it("a weak phone starts medium; a software renderer starts low", () => {
    const weak = classifyDevice({ renderer: "Adreno (TM) 610", userAgent: "Mozilla/5.0 (Linux; Android 12)", cores: 4, memoryGB: 3, maxTextureSize: 8192, fboOk: true });
    expect(weak.start).toBe(1);
    const soft = classifyDevice({ ...STRONG, renderer: "Google SwiftShader", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" });
    expect(soft.klass).toBe("software"); expect(soft.start).toBe(0); expect(soft.ceiling).toBe(1);
  });
  it("an Xbox-class UA is the console verdict: high start, high ceiling", () => {
    const v = classifyDevice({ ...STRONG, renderer: "", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox Series X) AppleWebKit/537.36 Edge/120.0" });
    expect(v.klass).toBe("console"); expect(v.start).toBe(2); expect(v.ceiling).toBe(2);
  });
  it("an integrated GPU driving a 4K-class display load starts medium (ceiling still high)", () => {
    const base = { ...STRONG, renderer: "Intel(R) Iris(R) Xe Graphics", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
    const uhd = classifyDevice({ ...base, dpr: 1, screenW: 3840, screenH: 2160 }); // 8.3M native px
    expect(uhd.klass).toBe("desktop-igpu"); expect(uhd.start).toBe(1); expect(uhd.ceiling).toBe(2);
    expect(uhd.reasons.join(" ")).toMatch(/4K-class display load/);
    const hidpi = classifyDevice({ ...base, dpr: 2, screenW: 2560, screenH: 1440 }); // 5120x2880 native
    expect(hidpi.start).toBe(1);
    const fhd = classifyDevice({ ...base, dpr: 1, screenW: 1920, screenH: 1080 }); // the panel class the high start was tuned on
    expect(fhd.start).toBe(2); expect(fhd.ceiling).toBe(2);
    const unknown = classifyDevice(base); // no display info: classification unchanged
    expect(unknown.start).toBe(2);
  });
  it("a discrete GPU at 4K is untouched by the display rule (still ultra)", () => {
    const v = classifyDevice({ ...STRONG, renderer: "NVIDIA GeForce RTX 4070", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", dpr: 1, screenW: 3840, screenH: 2160 });
    expect(v.start).toBe(3); expect(v.ceiling).toBe(3);
  });
});

describe("ADR-859 governor blindness until entry settles", () => {
  it("held: entry-length jank changes nothing — no bench verdict, no EMA, no demotion; the probed start survives", () => {
    const q = new QualityController("auto");
    q.configure({ klass: "mobile-high", name: "high", start: 2, ceiling: 3, remembered: false, reasons: [] }, () => 3);
    q.holdSamples(); expect(q.isHoldingSamples).toBe(true);
    expect(run(q, 20_000, 50)).toBe(0); // 20 s of 50 ms frames behind the loading overlay
    expect(q.tier.name).toBe("high"); // Auto opens at the probed tier
    expect(run(q, 3_000, 6)).toBe(0); // fast frames are not banked either: the bench has not run
    expect(q.tier.name).toBe("high");
    q.releaseSamples(); expect(q.isHoldingSamples).toBe(false);
    expect(run(q, 3_000, 6)).toBe(1); // after settle the bench runs on real play frames and promotes
    expect(q.tier.name).toBe("ultra");
  });
  it("after release the governor behaves exactly as before (sustained slow frames step down)", () => {
    const q = new QualityController("auto");
    q.configure({ klass: "mobile-high", name: "high", start: 2, ceiling: 2, remembered: false, reasons: [] });
    q.holdSamples(); run(q, 20_000, 50); q.releaseSamples();
    run(q, 20_000, 50); expect(q.tier.name).toBe("low");
  });
  it("fixed presets are unaffected by the hold (and still ignore the governor after release)", () => {
    const q = new QualityController("high");
    q.holdSamples(); expect(run(q, 5_000, 50)).toBe(0); expect(q.tier.name).toBe("high");
    q.releaseSamples(); expect(run(q, 20_000, 50)).toBe(0); expect(q.tier.name).toBe("high");
  });
  it("the renderer holds from construction and releases at entry settle (stampRetierClock)", () => {
    const src = readFileSync(new URL("../src/IsoRenderer.ts", import.meta.url), "utf8");
    expect(src).toContain("this.quality.holdSamples();");
    expect(src).toContain("this.quality.releaseSamples();");
    // the hold is applied in the constructor, right after the probe configure + onStable wiring
    expect(src.indexOf("this.quality.holdSamples();")).toBeGreaterThan(src.indexOf("this.quality.onStable"));
  });
});
