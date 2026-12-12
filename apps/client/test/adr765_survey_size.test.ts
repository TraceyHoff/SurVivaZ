// @vitest-environment jsdom
/**
 * ADR-765: the world-generation survey map grows on large screens (PC / Xbox on a TV) via a
 * min-width media query, while the base (mobile) rule stays exactly as it was. jsdom cannot
 * evaluate media queries against a layout, so this pins the shipped stylesheet text the
 * browser will apply; ADR-754's tap mapping reads the element's live rect, so it stays
 * correct at the larger size.
 */
import { afterEach, expect, it } from "vitest";
import { BootUI } from "../src/menu.js";
(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
let ui: BootUI | undefined;
afterEach(() => { ui?.hide(); document.body.innerHTML = ""; });

it("the boot stylesheet carries the large-screen survey rule and the untouched mobile rule", () => {
  ui = new BootUI("/");
  const css = Array.from(document.querySelectorAll("style")).map((s) => s.textContent ?? "").join("\n");
  expect(css).toContain(".boot .world-preview{display:block;width:100%;height:clamp(80px,23vh,180px)");
  expect(css).toContain("@media (min-width:1024px) and (min-height:700px)");
  expect(css).toContain(".boot[data-page=world-seed] .panel{width:min(880px,94vw)}");
  expect(css).toContain(".boot .world-preview{height:min(52vh,560px)}");
});
