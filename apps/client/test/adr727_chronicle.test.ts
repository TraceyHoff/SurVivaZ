// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { CHRONICLE } from "@engine/gameplay";
import { chronicleLine } from "../src/chronicle-text.js";
import { buildGuidePanel } from "../src/guide-panel.js";

/** ADR-727: chronicle lines + the Guide's "Your story" section. */
describe("ADR-727 chronicle", () => {
  it("lines carry the day and the event, deaths carry their cause", () => {
    expect(chronicleLine({ code: CHRONICLE.FIRST_TAME, day: 3, value: 0 })).toContain("Day 4");
    expect(chronicleLine({ code: CHRONICLE.FIRST_TAME, day: 3, value: 0 })).toContain("Tamed");
    expect(chronicleLine({ code: CHRONICLE.DEATH, day: 11, value: 3 })).toContain("froze to death");
    expect(chronicleLine({ code: CHRONICLE.WINTER_SURVIVED, day: 40, value: 0 })).toContain("Outlived the winter");
    expect(chronicleLine({ code: 999, day: 0, value: 0 })).toContain("Day 1");
  });

  it("the Guide gains a chronicle section only when entries are supplied", () => {
    const withStory = buildGuidePanel(undefined, undefined, [{ code: CHRONICLE.FIRST_CRAFT, day: 0, value: 0 }]);
    const btn = withStory.querySelector<HTMLButtonElement>('button[data-guide-section="chronicle"]');
    expect(btn).not.toBeNull();
    btn!.click();
    const detail = withStory.querySelector('[data-role="guide-detail"]')!;
    expect(detail.textContent).toContain("Your story so far");
    expect(detail.textContent).toContain("Crafted something for the first time");
    const bare = buildGuidePanel();
    expect(bare.querySelector('button[data-guide-section="chronicle"]')).toBeNull();
  });

  it("an empty chronicle invites rather than blanking", () => {
    const el = buildGuidePanel(undefined, undefined, []);
    el.querySelector<HTMLButtonElement>('button[data-guide-section="chronicle"]')!.click();
    expect(el.querySelector('[data-role="guide-detail"]')!.textContent).toContain("just beginning");
  });
});
