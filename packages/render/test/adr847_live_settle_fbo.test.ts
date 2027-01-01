// ADR-847: IsoRenderer never freezes live gameplay frames in SettleHold during mid-play retier,
// and guards against 0x0 viewport draws when resize() leaves w=0 after an incomplete FBO.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { IsoRenderer } from "../src/IsoRenderer.js";

describe("ADR-847 IsoRenderer mid-play SettleHold & incomplete FBO guard", () => {
  it("holds frames only before stampRetierClock (behind entry overlay) and never holds once livePlay is active", () => {
    const src = readFileSync(resolve(__dirname, "../src/IsoRenderer.ts"), "utf8");
    expect(src).toContain("stampRetierClock(): void { this.livePlay = true; this.quality.releaseSamples(); this.atlas.stampRetierClock(this.totalFrames); }"); // ADR-859: entry settle also releases the quality sample hold
    expect(src).toContain("if (!this.livePlay && this.totalFrames > 0 && this.settleHold.hold(this.atlas.settling, t0)) { this.heldFrames++; return; }");

    // Exercise the real method logic on a lightweight IsoRenderer prototype instance
    let heldCount = 0;
    const proto = IsoRenderer.prototype as unknown as {
      stampRetierClock: (this: any) => void;
      render: (this: any, world: any, alpha: number) => void;
    };
    const fake: any = {
      livePlay: false,
      totalFrames: 10,
      heldFrames: 0,
      contextLost: false,
      glc: { isContextLost: () => false },
      atlas: { settling: true, stampRetierClock: () => {}, pageInBacklog: { queue: 0, inflight: 0 } }, // ADR-860: render() reads the page-in backlog for the bench busy flag
      settleHold: { hold: (s: boolean) => s },
      freezeClock: true,
      lastNow: 0,
      time: 0,
      timeScale: 1,
      quality: { feed: () => false, releaseSamples: () => {}, tier: { particles: 1 } },
      vfx: { maxActive: 0, update: () => { throw new Error("reached-draw"); } },
      stats: { tiles: 0 },
      prevTiles: 0,
      phaseTimer: { start: () => {} },
      frameCount: 1,
      diagState: { enabled: false, passErrors: {} },
      style: {},
      w: 0,
      h: 0,
      lastCss: [800, 600, 1],
      canvas: { clientWidth: 800, clientHeight: 600 },
      resize: () => { fake.w = 800; fake.h = 600; },
      gpuTimerBegin: () => {}, gpuTimerEnd: () => {}, // ADR-915: render() brackets the frame with the GPU timer query
    };

    // Before stampRetierClock (behind loading overlay): SettleHold holds the frame
    proto.render.call(fake, {}, 0);
    heldCount = fake.heldFrames;
    expect(heldCount).toBe(1);

    // After stampRetierClock (live gameplay): SettleHold MUST NOT hold — render proceeds into draw
    proto.stampRetierClock.call(fake);
    expect(fake.livePlay).toBe(true);
    expect(() => proto.render.call(fake, {}, 0)).toThrow("reached-draw");
    expect(fake.heldFrames).toBe(1); // unchanged — never held mid-play
  });

  it("returns cleanly without drawing when resize() fails FRAMEBUFFER_COMPLETE and leaves w=0", () => {
    const proto = IsoRenderer.prototype as unknown as {
      render: (this: any, world: any, alpha: number) => void;
    };
    let resizeCalls = 0;
    let vfxUpdated = false;
    const fake: any = {
      livePlay: true,
      totalFrames: 10,
      heldFrames: 0,
      contextLost: false,
      glc: { isContextLost: () => false },
      atlas: { settling: false, pageInBacklog: { queue: 0, inflight: 0 } }, // ADR-860: see above
      settleHold: { hold: () => false },
      freezeClock: true,
      lastNow: 0,
      time: 0,
      timeScale: 1,
      quality: { feed: () => false, releaseSamples: () => {}, tier: { particles: 1 } },
      vfx: { maxActive: 0, update: () => { vfxUpdated = true; } },
      stats: { tiles: 0 },
      prevTiles: 0,
      phaseTimer: { start: () => {} },
      frameCount: 1,
      diagState: { enabled: false, passErrors: {} },
      style: {},
      w: 0,
      h: 0,
      lastCss: [800, 600, 1],
      canvas: { clientWidth: 800, clientHeight: 600 },
      // Simulate resize() failing FRAMEBUFFER_COMPLETE and setting this.w = 0
      resize: () => { resizeCalls++; fake.w = 0; },
    };

    expect(() => proto.render.call(fake, {}, 0)).not.toThrow();
    expect(resizeCalls).toBe(1);
    expect(vfxUpdated).toBe(false); // returned cleanly before issuing any 0x0 draw
  });
});
