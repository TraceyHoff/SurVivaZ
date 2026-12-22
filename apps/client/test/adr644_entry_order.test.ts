import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * ADR-644 pinned the entry order while the creator lived in the entry flow: the build screen
 * had to stay up until ensureCharacter confirmed a character, or the player sat in a live but
 * frozen, UI-less world for the wear-shard wait.
 *
 * ADR-851 supersedes that wait: the creator moved to the main menu (the roster), the menu
 * gates entry on a selection, and main.ts applies the selected roster character BEFORE the
 * build — so the character is known from the start (the ADR-642 property, strengthened: it
 * now holds for every character, not just returning ones), nothing after the build waits on
 * a creator, and the build screen comes down right after the name/look send. These pins hold
 * that order in main.ts.
 */
const src = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

describe("ADR-644 entry order, as amended by ADR-851", () => {
  test("the roster character is applied before the build; no entry-flow creator remains", () => {
    const applied = src.indexOf("activeChar = applyRosterCharacterToSlot(kind, SLOT, selected)");
    const build = src.indexOf("await buildWorld(choice");
    expect(applied).toBeGreaterThan(0);
    expect(build).toBeGreaterThan(applied); // known before the build: its connect carries name + look
    expect(src).not.toContain("ensureCharacter");
    expect(src).not.toContain("Preparing your character…"); // no post-build creator wait to name
  });

  test("the built world's build screen is hidden after the name/look send, before the menus", () => {
    const send = src.indexOf("session.setName(activeChar.name)");
    const lateHide = src.indexOf('if (built) boot.hide(); // ADR-851');
    const menus = src.indexOf("startMenus();", send);
    const earlyHide = src.indexOf('if (!built) boot.hide();');
    expect(send).toBeGreaterThan(0);
    expect(earlyHide).toBeGreaterThan(0);
    expect(lateHide).toBeGreaterThan(send); // built flow: screen covers the build, comes down after the send
    expect(lateHide).toBeLessThan(menus); // and before the menus/entry take over
  });
});
