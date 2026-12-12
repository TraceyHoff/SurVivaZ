// @vitest-environment jsdom
// ADR-659: rotating loading / build-screen tips are bright red text on a solid black padded box.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BootUI } from "../src/menu.js";
import { TIPS, TIP_BG, TIP_COLOR, TIP_PAD_X, TIP_PAD_Y, TIP_RADIUS } from "../src/tips.js";

beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"><canvas id="game"></canvas></div>`; localStorage.clear(); vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0); }); // ADR-753: pin the random start tip to TIPS[0]
afterEach(() => { vi.useRealTimers(); });

describe("ADR-659: bright red tips on a black panel", () => {
  test("the style tokens are bright red on solid black, with a padded rounded box", () => {
    expect(TIP_COLOR).toBe("#ff2a2a");
    expect(TIP_BG).toBe("#000");
    expect(TIP_PAD_Y).toBe(6);
    expect(TIP_PAD_X).toBe(10);
    expect(TIP_RADIUS).toBe(6);
  });

  test("the boot stylesheet paints the tip as red text on a black, padded, rounded, shrink-wrapped box", () => {
    const ui = new BootUI("/");
    const css = document.head.innerHTML;
    expect(css).toContain(".boot .tip{");
    expect(css).toContain(`color:${TIP_COLOR}`);
    expect(css).toContain(`background:${TIP_BG}`);
    expect(css).toContain(`padding:${TIP_PAD_Y}px ${TIP_PAD_X}px`);
    expect(css).toContain(`border-radius:${TIP_RADIUS}px`);
    expect(css).toContain("width:fit-content");
    expect(css).toContain("overflow-wrap:anywhere");
    expect(css).toContain("box-shadow:0 0 0 1px #222");
    expect(css).toContain("text-shadow:0 0 2px #000");
    expect(css).not.toContain("#9C968C");
    const tip = ui.root.querySelector<HTMLElement>("[data-role=tip]")!;
    expect(tip.className).toBe("tip");
    expect(tip.textContent).toBe(TIPS[0]);
    ui.hide();
  });

  test("the same styled tip is on the first loading screen, the build screen, and the second loading screen", () => {
    const ui = new BootUI("/");
    const tip = () => ui.root.querySelector<HTMLElement>("[data-role=tip]")!;
    expect(ui.root.dataset["boot"]).toBe("loading");
    expect(tip().className).toBe("tip");
    expect(tip().style.display).toBe("");
    expect(tip().textContent).toBe(TIPS[0]);

    ui.showBuild({ seed: 424242, spawnIndex: 0 });
    expect(ui.root.querySelector("[data-role=build-title]")?.textContent).toBe("Creating your world");
    expect(tip().className).toBe("tip");
    expect(tip().style.display).toBe("");
    expect(ui.root.querySelectorAll("[data-role=tip]").length).toBe(1);

    ui.showLoading("Loading world…");
    expect(ui.root.querySelector(".lbl")?.textContent).toBe("Loading world…");
    expect(tip().className).toBe("tip");
    expect(tip().style.display).toBe("");
    ui.hide();
  });
});
