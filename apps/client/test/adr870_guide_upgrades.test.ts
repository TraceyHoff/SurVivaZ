// @vitest-environment jsdom
// ADR-870: in-game guide upgrades — UI side.
// - Search filters chapters live, shows hit counts, highlights matches, and shows a friendly empty state.
// - Start here strip and See also links jump to chapters.
// - Chapter banner, At a glance card, tip callout and fact cards render for every chapter.
// - Temperatures follow the player's °F / °C setting (ADR-282).
import { describe, expect, test } from "vitest";
import { getGuideSections } from "@engine/gameplay";
import { GameMenus, cycleTabs } from "../src/game-menus.js";
import { buildGuidePanel, highlightGuideMatches, localizeGuideTemp } from "../src/guide-panel.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const visible = (el: HTMLElement): string[] =>
  Array.from(el.querySelectorAll<HTMLButtonElement>("[data-guide-section]")).filter((b) => !b.hidden).map((b) => b.dataset["guideSection"]!);
const search = (el: HTMLElement, q: string): void => {
  const input = el.querySelector<HTMLInputElement>("[data-role=guide-search-input]")!;
  input.value = q; input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("ADR-870 guide search", () => {
  test("typing filters chapters, marks hit counts and highlights matches", () => {
    document.body.innerHTML = "";
    const el = buildGuidePanel(); document.body.append(el);
    search(el, "sandbag");
    const vis = visible(el);
    expect(vis).toContain("floods");
    expect(vis.length).toBeLessThan(getGuideSections().length);
    const floods = el.querySelector<HTMLButtonElement>('[data-guide-section="floods"]')!;
    expect(floods.classList.contains("guide-hit")).toBe(true);
    expect(Number(floods.dataset["hits"])).toBeGreaterThan(0);
    expect(el.querySelector("[data-role=guide-detail]")!.textContent).toContain("Floods and sandbags");
    const marks = Array.from(el.querySelectorAll("mark.guide-mark"));
    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks) expect(m.textContent!.toLowerCase()).toBe("sandbag");
    expect(el.querySelector("[data-role=guide-search-status]")!.textContent).toMatch(/match/);
  });

  test("hidden chapters are disabled so gamepad LB/RB skips them; clearing restores every chapter", () => {
    document.body.innerHTML = '<div id="game-root"></div>';
    const menus = new GameMenus({ root: document.getElementById("game-root")!, onQuit: () => {}, pollGamepads: false });
    menus.open("guide");
    const el = document.querySelector<HTMLElement>("[data-role=guide]")!;
    search(el, "sandbag");
    const hidden = Array.from(el.querySelectorAll<HTMLButtonElement>("[data-guide-section]")).filter((b) => b.hidden);
    expect(hidden.length).toBeGreaterThan(0);
    for (const b of hidden) expect(b.disabled).toBe(true);
    const vis = visible(el);
    for (let i = 0; i < vis.length + 1; i++) {
      cycleTabs(menus.nav, 1, "tab");
      const pressed = el.querySelector<HTMLButtonElement>('[data-guide-section][aria-pressed="true"]')!;
      expect(pressed.hidden).toBe(false);
    }
    el.querySelector<HTMLButtonElement>("[data-role=guide-search-clear]")!.click();
    expect(visible(el)).toHaveLength(getGuideSections().length);
    expect(el.querySelectorAll("mark.guide-mark")).toHaveLength(0);
    menus.destroy();
  });

  test("a search with no matches shows a friendly empty state", () => {
    document.body.innerHTML = "";
    const el = buildGuidePanel(); document.body.append(el);
    search(el, "zzqqxx");
    expect(visible(el)).toHaveLength(0);
    expect(el.querySelector("[data-role=guide-empty]")).not.toBeNull();
    expect(el.querySelector("[data-role=guide-search-status]")!.textContent).toBe("No matches");
  });

  test("highlighting is case-insensitive and keeps the text intact", () => {
    const d = document.createElement("div"); d.innerHTML = "<p>Flood water and flood silt</p>";
    expect(highlightGuideMatches(d, "FLOOD")).toBe(2);
    expect(d.textContent).toBe("Flood water and flood silt");
  });
});

describe("ADR-870 guide layout: Start here, chapter banner, glance, tip, cards, See also", () => {
  test("every chapter renders its banner, At a glance card, tip and See also links", () => {
    document.body.innerHTML = "";
    const el = buildGuidePanel(); document.body.append(el);
    const sections = getGuideSections();
    sections.forEach((s, i) => {
      el.querySelector<HTMLButtonElement>('[data-guide-section="' + s.id + '"]')!.click();
      const detail = el.querySelector("[data-role=guide-detail]")!;
      expect(detail.querySelector("[data-role=guide-kicker]")?.textContent).toBe("Chapter " + (i + 1) + " of " + sections.length);
      expect(detail.querySelectorAll("[data-role=guide-glance-line]")).toHaveLength(s.glance!.length);
      expect(detail.querySelector("[data-role=guide-tip]")?.textContent).toContain(s.tip!);
      const links = Array.from(detail.querySelectorAll<HTMLButtonElement>("[data-guide-related]")).map((b) => b.dataset["guideRelated"]);
      expect(links).toEqual([...(s.related ?? [])]);
      if (s.items.some((it) => "fact" in it)) expect(detail.querySelector("[data-role=guide-facts] [data-role=guide-fact]")).not.toBeNull();
    });
  });

  test("See also links and Start here buttons jump to their chapter", () => {
    document.body.innerHTML = "";
    const el = buildGuidePanel(); document.body.append(el);
    const quick = Array.from(el.querySelectorAll<HTMLButtonElement>("[data-guide-quick]"));
    expect(quick.length).toBeGreaterThanOrEqual(4);
    quick[quick.length - 1]!.click();
    expect(el.querySelector('[data-guide-section="' + quick[quick.length - 1]!.dataset["guideQuick"] + '"]')!.getAttribute("aria-pressed")).toBe("true");
    const link = el.querySelector<HTMLButtonElement>("[data-guide-related]")!;
    const target = link.dataset["guideRelated"]!;
    link.click();
    expect(el.querySelector('[data-guide-section="' + target + '"]')!.getAttribute("aria-pressed")).toBe("true");
  });

  test("a See also jump clears an active search so the target chapter is visible", () => {
    document.body.innerHTML = "";
    const el = buildGuidePanel(); document.body.append(el);
    search(el, "sandbag");
    const link = el.querySelector<HTMLButtonElement>("[data-guide-related]");
    if (link) {
      link.click();
      expect(el.querySelector<HTMLInputElement>("[data-role=guide-search-input]")!.value).toBe("");
      expect(visible(el)).toHaveLength(getGuideSections().length);
    }
  });
});

describe("ADR-870 / ADR-282 guide temperatures follow the player's unit", () => {
  test("Fahrenheit keeps the resolved strings; Celsius converts through hud-temp", () => {
    expect(localizeGuideTemp("32 °F", "F")).toBe("32 °F");
    expect(localizeGuideTemp("32 °F", "C")).toBe("0°C");
    expect(localizeGuideTemp("0–35 °F", "C")).toBe("−18°C–2°C");
    expect(localizeGuideTemp("+15 °C (+27 °F)", "C")).toBe("+15°C");
    expect(localizeGuideTemp("+15 °C (+27 °F)", "F")).toBe("+15 °C (+27 °F)");
    expect(localizeGuideTemp("15 min", "C")).toBe("15 min");
  });
});
