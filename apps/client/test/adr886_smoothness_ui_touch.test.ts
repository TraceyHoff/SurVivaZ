// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mountTouchOverlay } from "../src/touch-overlay.js";
import { UINav, PAD, PAD_REPEAT_INITIAL_MS, PAD_REPEAT_RATE_MS, type GamepadLikeNav } from "../src/ui-nav.js";

describe("ADR-886: Touch overlay dirty-check & GPU transforms, UINav crisp repeat & zero idle DOM storm", () => {
  it("positions touch controls with translate3d and performs zero redundant style writes on idle frames", () => {
    const root = document.createElement("div"); document.body.append(root);
    const geo = [
      { id: "move", kind: "joystick" as const, x: 80, y: 200, r: 44, pressed: true, knob: { x: 92, y: 194 }, visible: true },
      { id: "attack", kind: "button" as const, x: 300, y: 200, r: 28, pressed: false, visible: true },
    ];
    let hidden = false;
    const o = mountTouchOverlay(root, () => geo, () => hidden);
    o.draw();
    const btn = root.querySelector<HTMLDivElement>("[data-touch=attack]")!;
    expect(btn.style.transform).toBe("translate3d(272px,172px,0)");

    // Spy on style.transform setter on an idle frame — must not be written again!
    let transformWrites = 0;
    const origDesc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, "transform")!;
    Object.defineProperty(btn.style, "transform", {
      configurable: true,
      get() { return origDesc.get!.call(this); },
      set(v: string) { transformWrites++; origDesc.set!.call(this, v); },
    });
    o.draw();
    o.draw();
    expect(transformWrites).toBe(0);

    // Pressing button applies GPU scale(0.93) in one transform write
    geo[1]!.pressed = true;
    o.draw();
    expect(transformWrites).toBe(1);
    expect(btn.style.transform).toBe("translate3d(272px,172px,0) scale(0.93)");

    // Hidden state early-exits cleanly
    hidden = true;
    o.draw();
    expect(root.querySelector<HTMLDivElement>("#touch-overlay")!.style.display).toBe("none");
    o.destroy();
  });

  it("uses crisp gamepad repeat timings (280ms / 85ms) and avoids per-frame hints() DOM queries on idle frames", () => {
    expect(PAD_REPEAT_INITIAL_MS).toBe(280);
    expect(PAD_REPEAT_RATE_MS).toBe(85);

    const root = document.createElement("div"); document.body.append(root);
    let now = 1000;
    const buttons = Array.from({ length: 16 }, () => ({ pressed: false }));
    const gp: GamepadLikeNav = { buttons, axes: [0, 0], connected: true, index: 0, mapping: "standard" };
    const nav = new UINav({ root, pollGamepads: false, history: false, getGamepads: () => [gp], now: () => now });
    const modal = document.createElement("div");
    modal.innerHTML = '<div class="gm-panel"><button id="b1">One</button><button id="b2">Two</button><button id="b3">Three</button></div>';
    nav.open("test", modal);

    const hintsSpy = vi.spyOn(nav, "hints");
    // 10 idle frames with modal open and gamepad connected: hints() must NOT run
    for (let i = 0; i < 10; i++) { now += 16; nav.pollGamepad(); }
    expect(hintsSpy).toHaveBeenCalledTimes(0);

    // Hold D-pad down: fires immediately, then repeats after PAD_REPEAT_INITIAL_MS (280ms), then PAD_REPEAT_RATE_MS (85ms)
    buttons[PAD.DOWN]!.pressed = true;
    now += 16; nav.pollGamepad();
    expect(hintsSpy).toHaveBeenCalledTimes(1);
    const afterFirst = document.activeElement?.id;

    // Advance 200ms (< 280ms): should not repeat yet
    for (let i = 0; i < 10; i++) { now += 20; nav.pollGamepad(); }
    expect(document.activeElement?.id).toBe(afterFirst);

    // Advance another 100ms (total 300ms >= 280ms): repeats!
    for (let i = 0; i < 5; i++) { now += 20; nav.pollGamepad(); }
    expect(document.activeElement?.id).not.toBe(afterFirst);
    expect(hintsSpy.mock.calls.length).toBeGreaterThanOrEqual(2);

    nav.destroy();
  });

  it("gameplay-panels.css has zero layout-thrashing width transitions and game-menus uses GPU modal entrance", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../src/gameplay-panels.css"), "utf8");
    expect(css).not.toMatch(/transitions*:s*width/);
    expect(css).toContain("transition:transform .25s linear");
    expect(css).toContain("scroll-behavior:smooth");

    const gm = readFileSync(resolve(import.meta.dirname, "../src/game-menus.ts"), "utf8");
    expect(gm).toContain("@keyframes gm-panel-in");
    expect(gm).toContain("prefers-reduced-motion:reduce");
  });
});
