import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * ADR-909 (diag gating): phone long frames named diag 158.9/224.9/278.1 ms —
 * the measuring tool pausing the game. diag.ts centre pixel was a synchronous
 * readPixels (full pipeline drain on tile GPUs) every 2 s. It now queues an
 * AsyncReadback (PBO + fence, ADR-148) and collects on a later frame with a
 * zero-timeout poll; the readout pixel is a frame or two old, indistinguishable
 * at 2 s cadence. No synchronous readPixels remains in diag.ts.
 */
describe("ADR-909 diag readPixels gating", () => {
  it("centre pixel is async; no sync readPixels in diag.ts", () => {
    const dg = readFileSync(new URL("../src/diag.ts", import.meta.url), "utf8");
    expect(dg).toContain("new AsyncReadback(gl)");
    expect(dg).toContain("centreRb.poll(view.expanded)"); // ADR-910: sync collect only while expanded
    expect(dg).toContain("rb.start(");
    expect(dg).not.toContain(".readPixels(");
    // Cadence unchanged: still only every 4th readout (ADR-901 pin).
    expect(dg).toContain("want = (++wantN % 4 === 0)");
  });
});
