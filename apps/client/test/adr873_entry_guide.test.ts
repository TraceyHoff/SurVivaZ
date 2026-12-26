// @vitest-environment jsdom
// ADR-873: the tutorial is removed; the in-game Guide opens once, the first time the player enters a world.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENTRY_GUIDE_KEY, entryGuideSeen, markEntryGuideSeen, shouldAutoOpenEntryGuide } from "../src/entry-guide.js";
import { GameMenus } from "../src/game-menus.js";

const mem = () => { const data: Record<string, string> = {}; return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; } }; };

describe("ADR-873 entry Guide", () => {
  it("opens on the first entry and never again once marked seen (old tutorial saves are ignored)", () => {
    const st = mem();
    st.setItem("survivaz-tutorial-1", JSON.stringify({ status: "active", step: "move", v: 2 }));
    expect(shouldAutoOpenEntryGuide(st, null)).toBe(true);
    markEntryGuideSeen(st);
    expect(entryGuideSeen(st)).toBe(true);
    expect(st.data[ENTRY_GUIDE_KEY]).toBe("1");
    expect(shouldAutoOpenEntryGuide(st, null)).toBe(false);
  });
  it("?guide=0 lets QA harnesses skip the automatic Guide", () => {
    expect(shouldAutoOpenEntryGuide(mem(), "0")).toBe(false);
  });
  it("private mode (no storage) still decides without throwing", () => {
    expect(shouldAutoOpenEntryGuide(undefined, null)).toBe(true);
    expect(() => markEntryGuideSeen(undefined)).not.toThrow();
  });
  it("main.ts no longer mounts the tutorial and opens the Guide after world entry", () => {
    const main = readFileSync(join(__dirname, "../src/main.ts"), "utf8");
    expect(main).not.toMatch(/mountTutorial|tutorial\/overlay|tutorial\/steps/);
    expect(main).toContain("maybeOpenEntryGuide()");
    expect(main).toContain('menus.open("guide")');
  });
});

describe("ADR-873 Guide reports the full shield level", () => {
  it("reports 2 while the Guide is open, 1 for pause alone, 0 when closed", () => {
    document.body.innerHTML = `<div id="game-root"></div>`;
    const seen: (boolean | number)[] = [];
    const m = new GameMenus({ root: document.getElementById("game-root")!, onQuit: () => {}, pollGamepads: false, onUiShield: (o) => seen.push(o) });
    m.pause();
    expect(seen.at(-1)).toBe(1);
    m.open("guide");
    expect(seen.at(-1)).toBe(2);
    m.nav.close(); // guide closes back to pause
    expect(seen.at(-1)).toBe(1);
    m.nav.closeAll();
    expect(seen.at(-1)).toBe(0);
    m.open("guide"); // entry Guide opens straight over gameplay
    expect(seen.at(-1)).toBe(2);
    m.nav.closeAll();
    expect(seen.at(-1)).toBe(0);
    m.destroy();
  });
});
