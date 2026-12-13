// @vitest-environment jsdom
/**
 * ADR-762: the unified game window. One window (the "hub"), opened from the bag button, hosts
 * Inventory / Crafting / Build / Skills / Party / Clan / Pets / World Map as tabs; the pause menu
 * and the menu bar no longer carry those buttons (or AI Humans, which moved to the Crew Station).
 */
import { describe, expect, test, beforeEach } from "vitest";
import { GameMenus, HUB_MENUS } from "../src/game-menus.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const make = (): { menus: GameMenus; root: HTMLElement } => {
  document.head.innerHTML = ""; document.body.innerHTML = "";
  const root = document.createElement("div"); document.body.append(root);
  return { menus: new GameMenus({ root, onQuit: () => {} }), root };
};
const barIds = (root: HTMLElement): string[] => Array.from(root.querySelectorAll("#game-menubar button")).map((b) => (b as HTMLElement).dataset["open"] ?? "");

describe("ADR-762 unified game window", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  test("the menu bar keeps only the bag, Chat, and Menu buttons", () => {
    const { root } = make();
    expect(barIds(root)).toEqual(["inventory", "chat", "pause"]);
  });

  test("the pause menu no longer lists the hub menus or AI Humans, but keeps the rest", () => {
    const { menus, root } = make();
    menus.open("pause");
    const text = root.querySelector('[data-menu="pause"]')?.textContent ?? "";
    for (const t of ["Inventory", "Crafting", "Build", "Skills", "Party", "Clan", "Pets", "World Map", "AI Humans"]) expect(text).not.toContain(t);
    for (const t of ["Resume", "Chat", "Settings", "Guide", "Quit to main menu"]) expect(text).toContain(t);
  });

  test("the hub opens on the asked tab with all eight sections in the rail", () => {
    const { menus, root } = make();
    menus.openHub("skills");
    const hub = root.querySelector('[data-menu="hub"]');
    expect(hub).toBeTruthy();
    const tabs = Array.from(root.querySelectorAll<HTMLElement>("[data-hub-tab]")).map((b) => b.dataset["hubTab"]);
    expect(tabs).toEqual([...HUB_MENUS]);
    expect(root.querySelector('[data-hub-tab="skills"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector('[data-hub-tab="inventory"]')?.getAttribute("aria-pressed")).toBe("false");
    expect(hub?.querySelector("header h2")?.textContent).toBe("Skills");
  });

  test("clicking a rail tab switches the section and title; toggling the open tab closes the hub", () => {
    const { menus, root } = make();
    menus.toggle("inventory");
    expect(root.querySelector('[data-menu="hub"]')).toBeTruthy();
    root.querySelector<HTMLElement>('[data-hub-tab="map"]')!.click();
    expect(menus.hubTab).toBe("map");
    expect(root.querySelector('[data-hub-tab="map"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector('[data-menu="hub"] header h2')?.textContent).toBe("World Map");
    menus.toggle("crafting");
    expect(menus.hubTab).toBe("crafting");
    menus.toggle("crafting");
    expect(root.querySelector('[data-menu="hub"]')).toBeFalsy();
  });

  test("the hub body carries the standard panel body role, so the panel stylesheet's icons apply", () => {
    const { menus, root } = make();
    menus.openHub("crafting");
    const body = root.querySelector('[data-menu="hub"] .gm-hub-body');
    expect(body).toBeTruthy();
    // ADR-768: gameplay-panels.css keys the item-icon and layout rules (icons inside the
    // slot / recipe / build buttons) on [data-role=body]; the hub body must carry that role —
    // its .gm-hub-body class (asserted by the selector above) keeps the hub layout.
    expect(body?.getAttribute("data-role")).toBe("body");
  });

  test("a hub tab badge shows on the rail and as a dot on the bag button", () => {
    const { menus, root } = make();
    menus.setBadge("party", 2);
    expect(root.querySelector('#game-menubar [data-open="inventory"]')?.getAttribute("data-badge")).toBe("•");
    menus.openHub("inventory");
    expect(root.querySelector('[data-hub-tab="party"]')?.getAttribute("data-badge")).toBe("2");
    menus.setBadge("party", 0);
    expect(root.querySelector('[data-hub-tab="party"]')?.hasAttribute("data-badge")).toBe(false);
    expect(root.querySelector('#game-menubar [data-open="inventory"]')?.hasAttribute("data-badge")).toBe(false);
  });
});
