import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * ADR-644: the ADR-642 build screen must stay up until the character is confirmed. Hiding it
 * before ensureCharacter exposed a live but frozen, UI-less world for the whole wear-shard wait
 * (the creator cannot open until the customization catalog loads): no menu bar, no creator in
 * sight, no movement. These pins hold the menu-choice callback's ordering in main.ts: the
 * build-screen hide for a built world sits AFTER ensureCharacter (and after the name/look send),
 * while non-built flows still hide before it.
 */
const src = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

describe("ADR-644 entry order", () => {
  test("the built world's build screen is hidden only after the character is confirmed", () => {
    const ensure = src.indexOf("activeChar = await ensureCharacter(kind)");
    const earlyHide = src.indexOf('if (!built) boot.hide();');
    const lateHide = src.indexOf('if (built) boot.hide(); // ADR-644');
    const menus = src.indexOf("startMenus();", ensure);
    expect(ensure).toBeGreaterThan(0);
    expect(earlyHide).toBeGreaterThan(0);
    expect(earlyHide).toBeLessThan(ensure); // non-built flows dismiss as before
    expect(lateHide).toBeGreaterThan(ensure); // built flow: screen covers the creator's wait
    expect(lateHide).toBeLessThan(menus); // and comes down before the menus/entry take over
  });

  test("the build screen names the wait while the character is prepared", () => {
    expect(src).toContain('boot.progress(1, "Preparing your character…")');
  });
});
