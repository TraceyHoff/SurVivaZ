// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { InputSystem, DEFAULT_ACTIONS, DEFAULT_CONTEXTS, DEFAULT_PROFILES } from "@engine/input";
import { actionCombos, combosText, controlChip, type BindingSource } from "../src/tutorial/labels.js";
import { GameMenus } from "../src/game-menus.js";

const input = (): InputSystem => new InputSystem({ now: () => 0 } as never, { actions: DEFAULT_ACTIONS, contexts: DEFAULT_CONTEXTS, profiles: DEFAULT_PROFILES });
const mem = (): { data: Record<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } => ({ data: {}, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } });

describe("ADR-144 binding labels (from the real profiles)", () => {
  const src = input() as unknown as BindingSource;
  test("keyboard", () => {
    expect(combosText(actionCombos(src, "keyboardMouse", "Sprint"))).toContain("Shift");
    expect(combosText(actionCombos(src, "keyboardMouse", "Move"))).toMatch(/W A S D/);
    expect(combosText(actionCombos(src, "keyboardMouse", "Interact"))).toContain("E");
  });
  test("gamepad (xbox) + PlayStation layout", () => {
    expect(combosText(actionCombos(src, "gamepad", "Primary"))).toContain("RT");
    expect(controlChip("pad.rt", "playstation").text).toBe("R2");
    expect(combosText(actionCombos(src, "gamepad", "ToggleCrafting"))).toMatch(/LB ?\+ ?View/);
  });
  test("touch", () => {
    expect(actionCombos(src, "touch", "Interact").length).toBeGreaterThan(0);
  });
  test("rebinding changes the text (labels are not hardcoded)", () => {
    const i = input(); i.rebind("Sprint", "keyboardMouse", { control: "key.KeyZ" } as never);
    expect(combosText(actionCombos(i as unknown as BindingSource, "keyboardMouse", "Sprint"))).toContain("Z");
  });
});

// ADR-873: the tutorial is gone — Pause and Settings no longer offer "Play the guide again" / tip controls.
describe("ADR-873 tutorial removed from the menus", () => {
  test("Pause + Settings have no tutorial replay or tip buttons, and the Guide entry stays", () => {
    document.body.innerHTML = `<div id="game-root"></div>`;
    const m = new GameMenus({ root: document.getElementById("game-root")!, onQuit: () => {}, pollGamepads: false });
    m.open("pause");
    const labels = () => Array.from(document.querySelectorAll("button")).map((x) => x.textContent ?? "");
    expect(labels().some((t) => /Play the guide again|Dismiss this tip|Turn off tips/.test(t))).toBe(false);
    expect(labels().some((t) => /^Guide$/.test(t.trim()))).toBe(true);
    m.open("settings");
    expect(labels().some((t) => /Play the guide again|Dismiss this tip|Turn off tips/.test(t))).toBe(false);
    m.destroy();
  });
});
