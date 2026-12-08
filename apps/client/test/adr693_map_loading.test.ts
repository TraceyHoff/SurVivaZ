// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { BootUI } from "../src/menu.js";
import { TIPS } from "../src/tips.js";
(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
let ui: BootUI | undefined;
afterEach(() => { ui?.hide(); document.body.innerHTML = ""; vi.useRealTimers(); });
const click = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent === name)!.click();
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

it("ADR-693: the Map Loading animation covers the survey until the map is complete", async () => {
  vi.useFakeTimers(); ui = new BootUI("/"); void ui.menu({ hostedStatic: true, defaultUrl: "", initialSeed: "1234", savedSeed: async () => undefined, mp: { probe: async () => 1 } });
  click("Singleplayer"); await flush();
  const img = document.querySelector<HTMLImageElement>("[data-role=world-preview]")!;
  const overlay = document.querySelector<HTMLElement>("[data-role=map-loading]")!;
  expect(overlay).not.toBeNull();
  expect(overlay.textContent).toContain("Loading map");
  // A fresh survey starts covered: relief for a new seed has not even been drawn yet.
  expect(overlay.hidden).toBe(false);
  expect(img.getAttribute("aria-busy")).toBe("true");
  // Typing a new seed restarts the covered state at the keystroke, before the debounce fires.
  const input = document.querySelector<HTMLInputElement>("[data-role=world-seed]")!;
  input.value = "424242"; input.dispatchEvent(new Event("input"));
  expect(overlay.hidden).toBe(false);
  vi.advanceTimersByTime(100); // relief draws behind the overlay; enumeration still running at the widest stride
  expect(img.dataset["seed"]).toBe("424242");
  expect(overlay.hidden).toBe(false);
  // Hiding structures completes the map (relief only) — the overlay lifts.
  click("Structures: shown");
  expect(overlay.hidden).toBe(true);
  expect(img.getAttribute("aria-busy")).toBe("false");
});

it("ADR-695: the tip list grows past a hundred, all unique and readable", () => {
  expect(TIPS.length).toBeGreaterThanOrEqual(100);
  expect(new Set(TIPS).size).toBe(TIPS.length);
  for (const t of TIPS) { expect(t.length).toBeGreaterThan(0); expect(t.length).toBeLessThanOrEqual(200); }
});
