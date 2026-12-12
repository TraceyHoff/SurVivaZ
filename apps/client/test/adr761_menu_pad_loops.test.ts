// @vitest-environment jsdom
/**
 * ADR-761: the boot menu's pad poll never stacks loops across page changes.
 *
 * Part of the Xbox menu-crash investigation (user report 2026-12-12: first controller press on
 * the main menu -> "out of memory" on Xbox Edge; mouse-first worked). The menu's own machinery
 * was a suspect — a poll loop surviving its page would multiply getGamepads() traffic frame
 * over frame — so this pins the invariant the investigation verified: exactly one live rAF
 * loop while pad-navigating main -> Settings -> back, repeatedly. (The shipped fix defers the
 * renderer build until first interaction; see main.ts ADR-761.)
 */
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { BootUI } from "../src/menu.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("ADR-761 boot-menu pad poll", () => {
  let pressed = new Set<number>();
  const live = new Set<number>();
  let origRaf: typeof requestAnimationFrame, origCancel: typeof cancelAnimationFrame;
  beforeEach(() => {
    document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"><canvas id="game"></canvas></div>`; localStorage.clear();
    vi.spyOn(Math, "random").mockReturnValue(0); // ADR-753: pin the random start tip
    pressed = new Set();
    const pad = { index: 0, id: "adr761-test-pad", connected: true, mapping: "standard", axes: [0, 0, 0, 0] };
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [{ ...pad, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.has(i), touched: false, value: pressed.has(i) ? 1 : 0 })) }] });
    origRaf = requestAnimationFrame; origCancel = cancelAnimationFrame;
    (globalThis as { requestAnimationFrame: unknown }).requestAnimationFrame = (cb: FrameRequestCallback): number => { const id = origRaf((t) => { live.delete(id); cb(t); }); live.add(id); return id; };
    (globalThis as { cancelAnimationFrame: unknown }).cancelAnimationFrame = (id: number): void => { live.delete(id); origCancel(id); };
  });
  afterEach(() => { delete (navigator as { getGamepads?: unknown }).getGamepads; (globalThis as { requestAnimationFrame: unknown }).requestAnimationFrame = origRaf; (globalThis as { cancelAnimationFrame: unknown }).cancelAnimationFrame = origCancel; vi.restoreAllMocks(); });

  const tap = async (btn: number): Promise<void> => { pressed = new Set([btn]); await sleep(90); pressed = new Set(); await sleep(90); };
  const focusedText = (): string => (document.activeElement?.textContent ?? "").trim();

  test("pad-navigating main -> Settings -> back repeatedly keeps exactly one live rAF loop", async () => {
    const ui = new BootUI("/");
    void ui.menu({ hostedStatic: true, defaultUrl: "" });
    await sleep(250);
    const base = live.size;
    expect(base).toBeGreaterThan(0);
    const counts: number[] = [];
    for (let cycle = 0; cycle < 4; cycle++) {
      for (let i = 0; i < 6 && focusedText() !== "Settings"; i++) await tap(13); // DOWN
      expect(focusedText()).toBe("Settings");
      await tap(0); // A -> Settings page
      await sleep(60); counts.push(live.size);
      await tap(1); // B -> back to main
      await sleep(60); counts.push(live.size);
    }
    expect(Math.max(...counts)).toBeLessThanOrEqual(base);
    ui.hide();
  }, 30000);
});
