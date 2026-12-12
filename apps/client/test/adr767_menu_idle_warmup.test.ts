/**
 * ADR-767: the ADR-761 deferred renderer build also starts on an idle slot once the menu is up,
 * so on Xbox the atlas build is settled before the first controller press (the press that flips
 * Edge's controller mode) instead of starting on that press and starving pad input for ~a minute.
 * main.ts is not importable in a test (boot side effects), so this pins the wiring in source:
 * the interaction kicks stay, the idle warm-up is armed only on the menu path, and startIso
 * remains idempotent so whichever fires first wins.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

describe("ADR-767 menu idle warm-up", () => {
  it("the menu path arms an idle warm-up alongside the interaction kicks", () => {
    const arm = src.slice(src.indexOf("if (!useMenu) startIso();"), src.indexOf("function fallback()"));
    expect(arm).toContain('addEventListener("pointerdown", kick, { once: true })');
    expect(arm).toContain('addEventListener("gamepadconnected", kick, { once: true })');
    expect(arm).toContain("requestIdleCallback");
    expect(arm).toContain("ric(() => startIso(), { timeout: 5000 })");
    expect(arm).toContain("setTimeout(startIso, 2500)"); // no-rIC fallback (Safari)
  });
  it("startIso stays idempotent and the non-menu path still starts immediately", () => {
    expect(src).toContain("if (isoStarted) return; isoStarted = true;");
    expect(src).toContain("if (!useMenu) startIso();");
  });
});
