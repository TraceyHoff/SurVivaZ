// @vitest-environment jsdom
// ADR-669: loading-screen tips can be cycled by hand — tap/click on the tip, ArrowRight, or
// gamepad A. ADR-675: input is the ONLY way a tip changes — the auto-rotation timer is gone,
// so time passing never moves the tip, before or after a manual advance. The tip element's
// own text stays exactly the tip (ADR-659 pins that), so the hint is a sibling element.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BootUI } from "../src/menu.js";
import { TIPS } from "../src/tips.js";

const tip = (ui: BootUI): HTMLElement => ui.root.querySelector<HTMLElement>("[data-role=tip]")!;

describe("ADR-669/675: manual tip cycling, no auto-rotation (fake timers)", () => {
  beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"><canvas id="game"></canvas></div>`; localStorage.clear(); vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0); }); // ADR-753: start tip is random; pin it to TIPS[0] here
  afterEach(() => { vi.useRealTimers(); });

  test("time passing never changes the tip when nobody touches anything", () => {
    const ui = new BootUI("/");
    expect(tip(ui).textContent).toBe(TIPS[0]);
    vi.advanceTimersByTime(600_000); // ten minutes of loading: still the first tip
    expect(tip(ui).textContent).toBe(TIPS[0]);
    ui.hide();
  });

  test("tapping the tip advances at once, and time afterwards still does not move it", () => {
    const ui = new BootUI("/");
    tip(ui).dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(tip(ui).textContent).toBe(TIPS[1]);
    vi.advanceTimersByTime(600_000); // no timer restarts behind a manual advance either
    expect(tip(ui).textContent).toBe(TIPS[1]);
    tip(ui).dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(tip(ui).textContent).toBe(TIPS[2]);
    ui.hide();
  });

  test("ArrowRight advances; typing in an input does not", () => {
    const ui = new BootUI("/");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(tip(ui).textContent).toBe(TIPS[1]);
    const input = document.createElement("input"); document.body.append(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(tip(ui).textContent).toBe(TIPS[1]); // unchanged: the keypress belonged to the field
    ui.hide();
  });

  test("the hint sits under the tip while tips are on and hides with them", () => {
    const ui = new BootUI("/");
    const hint = ui.root.querySelector<HTMLElement>("[data-role=tip-hint]")!;
    expect(hint).not.toBeNull();
    expect(hint.textContent).toContain("another tip");
    expect(hint.style.display).toBe("");
    expect(tip(ui).textContent).toBe(TIPS[0]); // the hint never pollutes the tip text (ADR-659)
    ui.hide();
    expect(tip(ui).style.display).toBe("none");
    expect(hint.style.display).toBe("none");
  });
});

describe("ADR-669: gamepad A advances the tip (real timers)", () => {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  let pressed = false;
  beforeEach(() => {
    document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"><canvas id="game"></canvas></div>`; localStorage.clear();
    vi.spyOn(Math, "random").mockReturnValue(0); // ADR-753: pin the random start tip to TIPS[0]
    pressed = false;
    const pad = { index: 0, id: "adr669-test-pad", connected: true, mapping: "standard", axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 0 ? pressed : false, touched: false, value: 0 })) };
    // buttons[0] must read the live `pressed` flag, so rebuild the array per call.
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [{ ...pad, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 0 ? pressed : false, touched: false, value: i === 0 && pressed ? 1 : 0 })) }] });
  });
  afterEach(() => { delete (navigator as { getGamepads?: unknown }).getGamepads; });

  test("one A press = one advance, however long it is held", async () => {
    const ui = new BootUI("/");
    await sleep(120); // a few poll frames with the pad idle (hold() baseline)
    expect(tip(ui).textContent).toBe(TIPS[0]);
    pressed = true;
    await sleep(200); // held across many frames: still a single edge
    expect(tip(ui).textContent).toBe(TIPS[1]);
    pressed = false;
    await sleep(120);
    pressed = true;
    await sleep(120);
    expect(tip(ui).textContent).toBe(TIPS[2]);
    pressed = false;
    ui.hide();
  }, 15000);
});
