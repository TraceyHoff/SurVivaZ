// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BootUI } from "../src/menu.js";
import { TIPS, TIP_BG, TIP_COLOR } from "../src/tips.js";

beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"><canvas id="game"></canvas></div>`; localStorage.clear(); vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0); }); // ADR-753: pin the random start tip to TIPS[0]
afterEach(() => { vi.useRealTimers(); });

describe("Task 16: longer, darker loading-screen tips (ADR-675: no rotation timer anymore)", () => {
  test("the tip color is bright red on black (ADR-659)", () => {
    expect(TIP_COLOR).toBe("#ff2a2a");
    expect(TIP_BG).toBe("#000");
  });
  test("neither loading screen rotates on a timer (ADR-675), and the stylesheet carries the bright-red-on-black tip style (ADR-659)", () => {
    const ui = new BootUI("/");
    const tip = () => ui.root.querySelector<HTMLElement>("[data-role=tip]")!;
    expect(tip().textContent).toBe(TIPS[0]);
    expect(document.head.innerHTML).toContain("#ff2a2a");
    expect(document.head.innerHTML).toContain("background:#000");
    expect(document.head.innerHTML).not.toContain("#9C968C");
    expect(document.head.innerHTML).not.toContain("#C9C2B8");
    // First screen: no rotation however long the load takes (was a 4 s interval, ADR-625).
    vi.advanceTimersByTime(600_000); expect(tip().textContent).toBe(TIPS[0]);
    // Second screen (post-mode-select showLoading): same tip, still no rotation.
    ui.showLoading("Loading world…");
    expect(tip().textContent).toBe(TIPS[0]);
    vi.advanceTimersByTime(600_000); expect(tip().textContent).toBe(TIPS[0]);
    ui.hide();
  });
});
