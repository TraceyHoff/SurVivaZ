// @vitest-environment jsdom
/**
 * ADR-895: ?diag=1 / ?perf= boot crash (TDZ).
 * startDiag runs at module scope in main.ts and builds the long-frame dump
 * synchronously (installLongFrameDump), which reads src.serverTelemetry().
 * That getter closes over `spTelemetry`, so the declaration must precede the
 * startDiag call in source order — when it sat ~260 lines later (ADR-893/894),
 * both ?diag=1 and ?perf= black-screened with "Cannot access ... before
 * initialization" while normal play (no diag) never touched the path.
 * Pins: declaration order in main.ts, and a live startDiag boot under ?perf=
 * whose dump builds with telemetry still undefined.
 */
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startDiag } from "../src/diag.js";
import { LONG_FRAMES_NODE_ID } from "../src/perf-scenarios.js";

const main = readFileSync(join(__dirname, "../src/main.ts"), "utf8");

afterEach(() => {
  document.querySelector(`#${LONG_FRAMES_NODE_ID}`)?.remove();
  document.querySelector("#diag-panel")?.remove();
  delete (globalThis as { __survivazLongFrames?: unknown }).__survivazLongFrames;
  history.replaceState(null, "", "/");
});

describe("ADR-895 diag/perf boot order", () => {
  it("declares spTelemetry/spTelemetryStop before the startDiag call in main.ts", () => {
    const diagAt = main.indexOf("const diag = startDiag(");
    expect(diagAt).toBeGreaterThan(-1);
    for (const decl of ["let spTelemetry:", "let spTelemetryStop:"]) {
      const at = main.indexOf(decl);
      expect(at, decl).toBeGreaterThan(-1);
      expect(at, `${decl} must precede startDiag (TDZ)`).toBeLessThan(diagAt);
      // exactly one declaration each — a moved copy must not leave a duplicate
      expect(main.indexOf(decl, at + 1), decl).toBe(-1);
    }
  });

  it("boots startDiag under ?perf=idle and builds the dump before telemetry exists", () => {
    history.replaceState(null, "", "/?perf=idle");
    let telemetry: unknown;
    const handle = startDiag({
      renderer: () => undefined,
      entities: () => 0,
      tick: () => 0,
      player: () => undefined,
      snapshot: () => undefined,
      serverTelemetry: () => telemetry as never,
    });
    expect(handle).toBeDefined();
    const dump = handle!.dump();
    expect(dump.version).toBe(1);
    expect(dump.server).toBeNull();
    expect(dump.persist).toBeNull();
    const node = document.querySelector(`#${LONG_FRAMES_NODE_ID}`);
    expect(node).not.toBeNull();
    expect(JSON.parse(node!.textContent!).version).toBe(1);
  });
});
