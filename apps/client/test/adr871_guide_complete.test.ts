// @vitest-environment jsdom
/**
 * ADR-871: Complete SurVivaZ guide overhaul & all 5 flair upgrades — UI tests.
 */
import { describe, expect, test } from "vitest";
import { CHRONICLE, CHRONICLE_ONCE, DiscoveryKind } from "@engine/gameplay";
import { buildGuidePanel, searchGuideCompendium } from "../src/guide-panel.js";
import { saveTempUnit, TEMP_UNIT_EVENT } from "../src/hud-temp.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

describe("ADR-871 guide flair upgrades", () => {
  test("Flair 1: Controls chapter renders device-aware bindings with Keyboard / Gamepad / Touch toggle", () => {
    document.body.innerHTML = "";
    const el = buildGuidePanel("controls", undefined, undefined, undefined, { device: "gamepad" });
    document.body.append(el);
    const bar = el.querySelector("[data-role=guide-device-bar]")!;
    expect(bar).not.toBeNull();
    expect(bar.querySelector('[data-guide-device="gamepad"]')?.getAttribute("aria-pressed")).toBe("true");
    const padChips = Array.from(el.querySelectorAll("[data-role=guide-keys] kbd")).map((k) => k.textContent ?? "");
    expect(padChips.some((c) => c.includes("RT") || c.includes("Left stick") || c.includes("LT"))).toBe(true);

    // Switch to Touch
    el.querySelector<HTMLButtonElement>('[data-guide-device="touch"]')!.click();
    expect(el.querySelector('[data-guide-device="touch"]')?.getAttribute("aria-pressed")).toBe("true");
    const touchChips = Array.from(el.querySelectorAll("[data-role=guide-keys] kbd")).map((k) => k.textContent ?? "");
    expect(touchChips.some((c) => c.includes("joystick") || c.includes("button"))).toBe(true);

    // Switch back to Keyboard
    el.querySelector<HTMLButtonElement>('[data-guide-device="keyboardMouse"]')!.click();
    const kbmChips = Array.from(el.querySelectorAll("[data-role=guide-keys] kbd")).map((k) => k.textContent ?? "");
    expect(kbmChips).toContain("W");
  });

  test("Flair 2: Item & Recipe Compendium returns live recipes/pieces and jumps to matching chapter", () => {
    const hits = searchGuideCompendium("iron_pickaxe");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.station).toBeTruthy();

    document.body.innerHTML = "";
    const el = buildGuidePanel();
    document.body.append(el);
    const input = el.querySelector<HTMLInputElement>("[data-role=guide-search-input]")!;
    input.value = "iron pickaxe";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const comp = el.querySelector("[data-role=guide-compendium]");
    expect(comp).not.toBeNull();
    const jumpBtn = comp!.querySelector<HTMLButtonElement>("[data-guide-comp-jump]");
    expect(jumpBtn).not.toBeNull();
    const target = jumpBtn!.dataset["guideCompJump"]!;
    jumpBtn!.click();
    expect(el.querySelector(`[data-guide-section="${target}"]`)?.getAttribute("aria-pressed")).toBe("true");
  });

  test("Flair 3: Bestiary renders creature cards with live stats and threat categories", () => {
    document.body.innerHTML = "";
    const el = buildGuidePanel("bestiary");
    document.body.append(el);
    const cards = Array.from(el.querySelectorAll("[data-role=guide-creature-card]"));
    expect(cards.length).toBeGreaterThanOrEqual(10);
    const snuffer = el.querySelector('[data-creature="zombie_snuffer"]');
    expect(snuffer?.textContent).toContain("Snuffer");
    expect(snuffer?.textContent).toContain("Lv 10+");
  });

  test("Flair 4: Live Field-Manual Header & World Rules Banner render in-game and respect temp unit changes", () => {
    saveTempUnit("F");
    document.body.innerHTML = "";
    const el = buildGuidePanel("getting-started", [], [], 42, {
      season: 2, weather: 3, airTempC: 0, hours: 14.5,
      worldRules: { hordes: false, hordeGraceDays: 3, aiHumans: true, zombies: false, creative: true, hardcore: false },
    });
    document.body.append(el);
    const hdr = el.querySelector("[data-role=guide-live-header]")!;
    expect(hdr.textContent).toContain("Winter");
    expect(hdr.textContent).toContain("Snow");
    expect(hdr.textContent).toContain("2:30 PM");
    const rules = el.querySelector("[data-role=guide-world-rules]")!;
    expect(rules.textContent).toContain("Creative mode");
    expect(rules.textContent).toContain("Zombies off");
    expect(rules.textContent).toContain("Hordes off");

    // Switching unit updates the live header temperature automatically
    const before = el.querySelector("[data-role=guide-live-temp]")!.textContent;
    saveTempUnit("C");
    window.dispatchEvent(new Event(TEMP_UNIT_EVENT));
    const after = el.querySelector("[data-role=guide-live-temp]")!.textContent;
    expect(after).not.toBe(before);
    saveTempUnit("F");

    // Main menu (no live context) omits the header cleanly
    const boot = buildGuidePanel();
    expect(boot.querySelector("[data-role=guide-live-header]")).toBeNull();
  });

  test("Flair 5: Survival Milestones checklist tracks CHRONICLE_ONCE and Discoveries rows have See also links", () => {
    document.body.innerHTML = "";
    const journal = [
      { kind: DiscoveryKind.Lake, cx: 1, cy: 2 },
      { kind: DiscoveryKind.RuinBase, cx: 3, cy: 4 },
    ];
    const chronicle = [
      { code: CHRONICLE.FIRST_CRAFT, day: 0, value: 0 },
      { code: CHRONICLE.FIRST_BED, day: 1, value: 0 },
    ];
    const el = buildGuidePanel("chronicle", journal, chronicle, 7);
    document.body.append(el);

    const ms = Array.from(el.querySelectorAll("[data-role=guide-milestone]"));
    expect(ms.length).toBe(CHRONICLE_ONCE.size);
    expect(el.querySelector("[data-role=guide-milestones-count]")?.textContent).toBe(`2 / ${CHRONICLE_ONCE.size}`);
    expect(el.querySelector(`[data-role=guide-milestone][data-code="${CHRONICLE.FIRST_CRAFT}"]`)?.getAttribute("data-done")).toBe("true");
    expect(el.querySelector(`[data-role=guide-milestone][data-code="${CHRONICLE.FIRST_WINTER}"]`)?.getAttribute("data-done")).toBe("false");

    // Discoveries tab See also jump links
    el.querySelector<HTMLButtonElement>('[data-guide-section="discoveries"]')!.click();
    const lakeLink = el.querySelector<HTMLButtonElement>('[data-guide-discovery-link="fishing-hunting"]');
    expect(lakeLink).not.toBeNull();
    lakeLink!.click();
    expect(el.querySelector('[data-guide-section="fishing-hunting"]')?.getAttribute("aria-pressed")).toBe("true");
  });
});
