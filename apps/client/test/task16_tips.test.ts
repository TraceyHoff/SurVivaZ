// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BootUI } from "../src/menu.js";
import { TIPS, TIP_BG, TIP_COLOR, TIP_ROTATION_MS } from "../src/tips.js";

beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"><canvas id="game"></canvas></div>`; localStorage.clear(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("Task 16: longer, darker loading-screen tips", () => {
  test("rotation interval is 4 s (ADR-625; 3 s in ADR-621, 2.5 s in ADR-618, Task 16's 10 s before that) and the tip color is bright red on black (ADR-659)", () => {
    expect(TIP_ROTATION_MS).toBe(4000); // ADR-625: 4 s per tip (was 3 s in ADR-621, 2.5 s in ADR-618)
    expect(TIP_COLOR).toBe("#ff2a2a");
    expect(TIP_BG).toBe("#000");
  });
  test("both loading screens rotate on the 4 s interval (ADR-625), and the stylesheet carries the bright-red-on-black tip style (ADR-659)", () => {
    const ui = new BootUI("/");
    const tip = () => ui.root.querySelector<HTMLElement>("[data-role=tip]")!;
    expect(tip().textContent).toBe(TIPS[0]);
    expect(document.head.innerHTML).toContain("#ff2a2a");
    expect(document.head.innerHTML).toContain("background:#000");
    expect(document.head.innerHTML).not.toContain("#9C968C");
    expect(document.head.innerHTML).not.toContain("#C9C2B8");
    // First screen: no rotation before the interval, one step at it.
    vi.advanceTimersByTime(3999); expect(tip().textContent).toBe(TIPS[0]);
    vi.advanceTimersByTime(1); expect(tip().textContent).toBe(TIPS[1]);
    // Second screen (post-mode-select showLoading): same rotation, same interval.
    ui.showLoading("Loading world…");
    expect(tip().textContent).toBe(TIPS[1]);
    vi.advanceTimersByTime(3999); expect(tip().textContent).toBe(TIPS[1]);
    vi.advanceTimersByTime(1); expect(tip().textContent).toBe(TIPS[2]);
    ui.hide();
  });
});
