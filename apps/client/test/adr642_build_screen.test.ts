// @vitest-environment jsdom
import { beforeEach, describe, expect, test } from "vitest";
import { BootUI } from "../src/menu.js";
import { LoadProgress, WORLD_BUILD_STAGES } from "../src/load-progress.js";

/**
 * ADR-642: the world build screen — its own BootUI mode shown after the generation screen while the
 * world is created, loaded and rendered, before character creation. These tests pin the screen's DOM
 * (title, seed/spawn line, three phase rows and their state marks) and the build progress stages
 * (weights sum to 1, the weighted bar is monotonic across phase boundaries, labels follow the stage).
 */
beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"><canvas id="game"></canvas></div>`; localStorage.clear(); });

describe("ADR-642 build screen", () => {
  test("showBuild renders the title, the seed + spawn line, and three waiting phase rows", () => {
    const ui = new BootUI("/");
    ui.showBuild({ seed: 12345, spawnIndex: 3, spawnName: "north" }); // ADR-672: the caller passes the point's position-derived name
    expect(ui.root.dataset["boot"]).toBe("loading");
    expect(ui.root.querySelector('[data-role="build-title"]')?.textContent).toBe("Creating your world");
    expect(ui.root.querySelector('[data-role="build-sub"]')?.textContent).toBe("Seed 12345 · Spawn point: north");
    const rows = Array.from(ui.root.querySelectorAll(".bphase"));
    expect(rows.map((r) => r.getAttribute("data-phase"))).toEqual(["creating", "loading", "rendering"]);
    expect(rows.map((r) => r.textContent)).toEqual(["·Creating world", "·Loading world", "·Rendering the world"]);
    expect(rows.every((r) => r.getAttribute("data-state") === "waiting")).toBe(true);
  });

  test("without a seed or spawn the sub line is omitted", () => {
    const ui = new BootUI("/");
    ui.showBuild();
    expect(ui.root.querySelector('[data-role="build-sub"]')).toBeNull();
    expect(ui.root.querySelectorAll(".bphase").length).toBe(3);
  });

  test("setBuildPhase flips row states and marks; unknown ids are ignored", () => {
    const ui = new BootUI("/");
    ui.showBuild({ seed: 1 });
    ui.setBuildPhase("creating", "active");
    ui.setBuildPhase("creating", "done");
    ui.setBuildPhase("loading", "active");
    ui.setBuildPhase("nope", "done");
    const byPhase = (id: string): Element | null => ui.root.querySelector(`.bphase[data-phase="${id}"]`);
    expect(byPhase("creating")?.getAttribute("data-state")).toBe("done");
    expect(byPhase("creating")?.textContent).toBe("✓Creating world");
    expect(byPhase("loading")?.getAttribute("data-state")).toBe("active");
    expect(byPhase("loading")?.textContent).toBe("▸Loading world");
    expect(byPhase("rendering")?.getAttribute("data-state")).toBe("waiting");
  });

  test("showLoading after a build drops the phase rows (the standard screen is unchanged)", () => {
    const ui = new BootUI("/");
    ui.showBuild({ seed: 1 });
    expect(ui.root.querySelector(".bphases")).not.toBeNull();
    ui.showLoading("Loading world…");
    expect(ui.root.querySelector(".bphases")).toBeNull();
  });
});

describe("ADR-642 build progress stages", () => {
  test("weights sum to 1 and the stage order is creating → loading → rendering", () => {
    expect(WORLD_BUILD_STAGES.reduce((s, x) => s + x.weight, 0)).toBeCloseTo(1);
    expect(WORLD_BUILD_STAGES.map((s) => s.id)).toEqual(["creating", "loading", "rendering"]);
  });

  test("the weighted bar is monotonic across phases and labels follow the active stage", () => {
    const bp = new LoadProgress(WORLD_BUILD_STAGES);
    let prev = 0;
    const step = (v: number): void => { expect(v).toBeGreaterThanOrEqual(prev); prev = v; };
    step(bp.begin("creating")); expect(bp.label).toBe("Creating world");
    step(bp.update("creating", 1)); expect(bp.value).toBeCloseTo(0.15);
    step(bp.update("loading", 0.5)); expect(bp.label).toBe("Loading world"); expect(bp.value).toBeCloseTo(0.15 + 0.55 * 0.5);
    step(bp.update("loading", 1)); expect(bp.value).toBeCloseTo(0.7);
    step(bp.update("rendering", 1)); expect(bp.label).toBe("Rendering the world"); expect(bp.value).toBeCloseTo(1);
  });
});
