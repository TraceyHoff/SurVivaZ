// @vitest-environment jsdom
// ADR-844: loading-screen polish — monotonic bar, honest build progress, compositor-driven fill + walker, stable tip slot,
// input-aware tip hint, centred status text at every size, and the ADR-837 fast finish kept intact.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BootUI } from "../src/menu.js";
import { LoadProgress, WORLD_BUILD_STAGES, WORLD_BUILD_STAGES_COLD, slice, worldBuildStages, worldEnterStages } from "../src/load-progress.js";
import { TIPS, detectTipInput, tipHintFor } from "../src/tips.js";

type Paintable = { paint(dt: number): boolean };
const paint = (ui: BootUI, dt = 0.05): boolean => (ui as unknown as Paintable).paint(dt);
const lane = (ui: BootUI): HTMLElement => ui.root.querySelector<HTMLElement>(".lane")!;
const p = (ui: BootUI): number => Number(lane(ui).style.getPropertyValue("--p"));
const pctText = (ui: BootUI): string => ui.root.querySelector("[data-role=load-pct]")!.textContent!;
const lbl = (ui: BootUI): string => ui.root.querySelector(".lbl")!.textContent!;
const tip = (ui: BootUI): HTMLElement => ui.root.querySelector<HTMLElement>("[data-role=tip]")!;
const hint = (ui: BootUI): HTMLElement => ui.root.querySelector<HTMLElement>("[data-role=tip-hint]")!;

beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = '<div id="game-root"><canvas id="game"></canvas></div>'; localStorage.clear(); vi.spyOn(Math, "random").mockReturnValue(0); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("ADR-844: monotonic, honest progress", () => {
  test("the displayed value never moves backwards, whatever order stage reports arrive in", () => {
    const ui = new BootUI("/");
    const seen: number[] = [];
    for (const f of [0.2, 0.6, 0.4, 0.9, 0.1, 0.5]) { ui.progress(f, "stage"); for (let i = 0; i < 40; i++) { paint(ui); seen.push(p(ui)); } }
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!);
    expect(seen.at(-1)!).toBeLessThanOrEqual(0.9 + 1e-9);
    expect(seen.at(-1)!).toBeGreaterThan(0.85); // and it does get there (velocity-capped, not frozen)
    ui.hide();
  });

  test("the percentage text and aria value track the fill, and are only rewritten when the rounded number changes", () => {
    const ui = new BootUI("/");
    ui.progress(0.5, "half");
    const pct = ui.root.querySelector("[data-role=load-pct]")!;
    const writes: string[] = []; const mo = new MutationObserver(() => {}); mo.observe(pct, { childList: true, characterData: true, subtree: true });
    let last = pctText(ui);
    for (let i = 0; i < 80; i++) { paint(ui); const t = pctText(ui); if (t !== last) writes.push(t); last = t; }
    expect(last).toBe("50%");
    expect(new Set(writes).size).toBe(writes.length); // each value written once — no per-frame churn
    expect(ui.root.querySelector(".track")!.getAttribute("aria-valuenow")).toBe("50");
    mo.disconnect(); ui.hide();
  });

  test("a late sub-stage report after finish() cannot rewrite the label or pull the bar back", async () => {
    vi.useFakeTimers();
    const ui = new BootUI("/");
    const done = ui.finish("Ready");
    vi.advanceTimersByTime(200); await done;
    expect(lbl(ui)).toBe("Ready"); expect(pctText(ui)).toBe("100%");
    ui.progress(0.3, "Loading art manifest");
    expect(lbl(ui)).toBe("Ready");
    paint(ui); expect(p(ui)).toBe(1);
    ui.showLoading("Loading world…"); // a fresh screen takes reports again, from 0
    ui.progress(0.3, "Loading sprites");
    expect(lbl(ui)).toBe("Loading sprites");
    paint(ui, 0.05); expect(p(ui)).toBeLessThan(0.3 + 1e-9);
    ui.hide();
  });

  test("ADR-837 kept: finish() resolves within the 150 ms cap even though the bar is far from full", async () => {
    vi.useFakeTimers();
    const ui = new BootUI("/");
    ui.progress(0.1, "early"); paint(ui);
    let resolved = false; void ui.finish("Ready").then(() => { resolved = true; });
    vi.advanceTimersByTime(149); await Promise.resolve(); expect(resolved).toBe(false);
    vi.advanceTimersByTime(5); await Promise.resolve(); await Promise.resolve(); expect(resolved).toBe(true);
    ui.hide();
  });

  test("reusing the BootUI for the next screen resets the bar and cancels the old state", () => {
    const ui = new BootUI("/");
    ui.progress(0.8, "boot"); for (let i = 0; i < 80; i++) paint(ui);
    expect(p(ui)).toBeGreaterThan(0.7);
    ui.showBuild({ seed: 7 });
    paint(ui); expect(p(ui)).toBe(0); expect(pctText(ui)).toBe("0%");
    ui.hide();
    expect(ui.root.classList.contains("hide")).toBe(true);
    ui.showLoading(); // the pending hide-removal must not take a re-shown screen down
    expect(ui.root.classList.contains("hide")).toBe(false); expect(ui.root.dataset["boot"]).toBe("loading");
    ui.hide();
  });
});

describe("ADR-844: a completed LoadProgress ignores late stage reports", () => {
  test("renderer stages finishing after complete() keep the label 'Ready' and the value at 1", () => {
    const lp = new LoadProgress();
    lp.complete(); expect(lp.label).toBe("Ready");
    expect(lp.update("manifest", 0, "Loading art manifest")).toBe(1);
    expect(lp.label).toBe("Ready"); expect(lp.value).toBe(1);
  });
});

describe("ADR-844: build-screen stages follow the real work", () => {
  test("cold and warm tables keep the same phase ids and each sums to 1", () => {
    for (const t of [WORLD_BUILD_STAGES, WORLD_BUILD_STAGES_COLD]) { expect(t.map((s) => s.id)).toEqual(["creating", "loading", "rendering"]); expect(t.reduce((s, x) => s + x.weight, 0)).toBeCloseTo(1); }
    expect(worldBuildStages(true)).toBe(WORLD_BUILD_STAGES_COLD); expect(worldBuildStages(false)).toBe(WORLD_BUILD_STAGES);
    expect(WORLD_BUILD_STAGES_COLD[0]!.weight).toBeGreaterThan(WORLD_BUILD_STAGES[0]!.weight); // the renderer prep lives in "creating"
    const e = worldEnterStages(true); expect(e.map((s) => s.id)).toEqual(["preparing", "loading", "rendering"]); // ADR-897 rendering stage
    expect(worldEnterStages(false)[0]!.weight).toBeLessThan(0.01); // warm renderer: the prep stage is a no-op, no fake head-start
  });

  test("renderer prep reports are routed into a bounded slice of 'creating' — the build bar cannot jump ahead of its own phase", () => {
    const bp = new LoadProgress(worldBuildStages(true));
    let prev = bp.begin("creating");
    for (const stage of [0, 0.2, 0.5, 0.97, 1]) { const v = bp.update("creating", slice(stage), "Loading sprite atlases (" + stage + ")"); expect(v).toBeGreaterThanOrEqual(prev); prev = v; }
    expect(prev).toBeLessThanOrEqual(WORLD_BUILD_STAGES_COLD[0]!.weight * 0.9 + 1e-9); // still inside "creating"
    expect(bp.label).toContain("Loading sprite atlases");
    expect(bp.update("creating", 1)).toBeCloseTo(WORLD_BUILD_STAGES_COLD[0]!.weight);
    expect(slice(2)).toBeCloseTo(0.9); expect(slice(Number.NaN)).toBe(0); expect(slice(-1)).toBe(0);
  });
});

describe("ADR-844: compositor-driven fill and walker", () => {
  test("the fill slides under a mask by transform from --p; the walker rides --p and is never positioned with left/width", () => {
    const ui = new BootUI("/");
    const css = document.head.innerHTML;
    expect(css).toContain("transform:translate3d(calc((var(--p,0) - 1)*100%),0,0)");
    expect(css).toContain("transform:translate3d(calc(var(--p,0)*var(--bw,420px)),0,0)");
    expect(css).not.toMatch(/\.boot \.fill\{[^}]*width:0/);
    expect(ui.root.querySelector(".track > .mask > .fill")).toBeTruthy();
    expect(ui.root.querySelector("[data-role=loading-zombie] > .zb > .zs")).toBeTruthy();
    ui.progress(0.7, "x"); for (let i = 0; i < 30; i++) paint(ui);
    const fill = ui.root.querySelector<HTMLElement>(".fill")!, zw = ui.root.querySelector<HTMLElement>("[data-role=loading-zombie]")!;
    expect(fill.style.width).toBe(""); expect(zw.style.left).toBe(""); expect(zw.style.transform).toBe(""); // no per-frame layout properties
    expect(p(ui)).toBeGreaterThan(0.3);
    ui.hide();
  });

  test("the walker keeps walking while loading (even if the bar waits), and stops when full, on error, on the menu and when hidden", async () => {
    vi.useFakeTimers();
    const ui = new BootUI("/");
    const walk = (): string | undefined => lane(ui).dataset["walk"];
    expect(walk()).toBe("1");
    ui.progress(0.2, "x"); for (let i = 0; i < 60; i++) paint(ui);
    expect(walk()).toBe("1"); // bar reached its target but loading is not over: still walking, never a frozen figure
    const d = ui.finish("Ready"); vi.advanceTimersByTime(200); await d; paint(ui);
    expect(walk()).toBe("0");
    ui.showLoading(); expect(walk()).toBe("1");
    ui.fail("boom"); expect(walk()).toBe("0");
    ui.showLoading(); expect(walk()).toBe("1");
    ui.hide(); expect(walk()).toBe("0");
  });
});

describe("ADR-844: tips — stable slot, input-aware hint, instant swap", () => {
  test("tip and hint share one fixed-height slot, and the layouts keep status text right under the bar", () => {
    const ui = new BootUI("/");
    const slot = tip(ui).parentElement!; expect(slot.className).toBe("tipslot"); expect(hint(ui).parentElement).toBe(slot);
    const order = (): string[] => Array.from(ui.root.querySelector(".lane")!.parentElement!.children).map((e) => e.className);
    expect(order()).toEqual(["lane", "lbl", "pct", "tipslot"]);
    ui.showBuild({ seed: 1, spawnIndex: 0, spawnName: "Meadow" });
    expect(order()).toEqual(["lane", "lbl", "pct", "bbox", "tipslot"]);
    ui.showLoading("Loading world…"); expect(order()).toEqual(["lane", "lbl", "pct", "tipslot"]);
    expect(document.head.innerHTML).toMatch(/\.tipslot\{[^}]*min-height:calc\(/);
    ui.hide(); expect(slot.style.display).toBe("none");
  });

  test("hint wording names the control the player has, and follows a switch of input", () => {
    expect(tipHintFor("touch")).toBe("Tap the tip for another tip");
    expect(tipHintFor("pad")).toBe("Press A for another tip");
    expect(tipHintFor("mouse")).toContain("Click the tip");
    for (const m of ["touch", "pad", "mouse"] as const) expect(tipHintFor(m)).toContain("another tip");
    expect(detectTipInput({ coarse: true, pad: false, xbox: false })).toBe("touch");
    expect(detectTipInput({ coarse: true, pad: true, xbox: false })).toBe("pad");
    expect(detectTipInput({ coarse: false, pad: false, xbox: true })).toBe("pad");
    expect(detectTipInput({ coarse: false, pad: false, xbox: false })).toBe("mouse");
    const ui = new BootUI("/");
    expect(hint(ui).textContent).toBe(tipHintFor("mouse")); // jsdom: no touch, no pad
    const touch = new Event("pointerdown") as Event & { pointerType?: string }; touch.pointerType = "touch"; window.dispatchEvent(touch);
    expect(hint(ui).textContent).toBe(tipHintFor("touch"));
    window.dispatchEvent(new Event("gamepadconnected"));
    expect(hint(ui).textContent).toBe(tipHintFor("pad"));
    const mouse = new Event("pointerdown") as Event & { pointerType?: string }; mouse.pointerType = "mouse"; window.dispatchEvent(mouse);
    expect(hint(ui).textContent).toBe(tipHintFor("mouse"));
    ui.hide();
  });

  test("advancing is instant (text swaps in the same tick), wraps around, and a fade never delays it", () => {
    const ui = new BootUI("/");
    const animate = vi.fn(); (tip(ui) as unknown as { animate: unknown }).animate = animate;
    expect(tip(ui).textContent).toBe(TIPS[0]);
    tip(ui).dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(tip(ui).textContent).toBe(TIPS[1]); expect(animate).toHaveBeenCalledTimes(1);
    for (let i = 0; i < TIPS.length - 1; i++) window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(tip(ui).textContent).toBe(TIPS[0]); // full lap
    ui.hide();
  });

  test("tips are present on the boot, build and world-load screens, and are unchanged by hiding/re-showing", () => {
    const ui = new BootUI("/");
    for (const show of [() => undefined, () => ui.showBuild({ seed: 5 }), () => ui.showLoading("Loading world…")]) {
      show(); expect(tip(ui).style.display).toBe(""); expect(tip(ui).textContent!.length).toBeGreaterThan(20); expect(hint(ui).style.display).toBe("");
    }
    ui.hide();
  });
});

describe("ADR-844: layout stylesheet", () => {
  test("status text is centred under the bar at every size (not just portrait), scaled from one --bw / --fs pair", () => {
    new BootUI("/");
    const css = document.head.innerHTML;
    expect(css).toContain("--bw:min(76vw,clamp(420px,34vw,720px))");
    expect(css).toMatch(/\.boot:not\(\[data-boot=menu\]\) \.lbl\{[^}]*width:var\(--bw\);[^}]*text-align:center/);
    expect(css).toMatch(/\.boot:not\(\[data-boot=menu\]\) \.lane\{width:var\(--bw\)/);
    expect(css).toContain("font-size:var(--fs)");
    expect(css).toMatch(/@media \(max-height:520px\)\{/); // compact landscape-phone layout
    expect(css).toMatch(/@media \(pointer:coarse\)\{[^}]*\.tip\{min-height:44px\}/); // finger-sized tip target
  });

  test("the tip keeps ADR-659's bright-red-on-black styling", () => {
    new BootUI("/");
    const css = document.head.innerHTML;
    expect(css).toContain("color:#ff2a2a"); expect(css).toContain("background:#000");
  });
});
