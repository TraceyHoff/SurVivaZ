import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * ADR-910 (diag spike audit 2 + other naming): phone diag spikes stayed 82-186 ms
 * after ADR-909 queued the centre read async. afterRender's GL sync candidates are
 * the collect (sync getBufferSubData without the async extension), the readPixels
 * queue, and getError — readout build/DOM/diagReport run in the interval and are
 * already timer-named (≤6 ms). Collapsed play never sync-collects and never queues
 * a read nobody will collect; expanded may sync-collect so the pixel refreshes.
 * diagCost window maxima (poll/start/err/feed) ride the readout so the next phone
 * dump settles the remainder. HUD/farm-prompt/net-status interval updates join ovl.
 */
describe("ADR-910 diag gating + other naming", () => {
  it("collapsed diag never sync-collects or queues an uncollectable read; diagCost split printed", () => {
    const dg = readFileSync(new URL("../src/diag.ts", import.meta.url), "utf8");
    expect(dg).toContain("centreRb.poll(view.expanded)");
    expect(dg).toContain("view.expanded || rb.asyncCollect");
    expect(dg).toContain("diagCost poll");
    expect(dg).toContain("want = (++wantN % 4 === 0)"); // ADR-901 cadence intact
    expect(dg).not.toContain(".readPixels("); // ADR-909 pin intact
  });
  it("hud/farm-prompt/net-status interval updates are ovl-named", () => {
    for (const [file, name] of [["hud.ts", "hud"], ["farm-prompt.ts", "farm-prompt"], ["net-status.ts", "net-status"]] as const) {
      const s = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
      expect(s, file).toContain(`timedOverlay("${name}", update)`);
    }
  });
});
