// @vitest-environment jsdom
/**
 * ADR-821: Dedicated PC & Xbox wide-screen UI layouts while keeping mobile 100% untouched.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  WIDESCREEN_MIN_WIDTH,
  WIDESCREEN_MIN_HEIGHT,
  isXboxUserAgent,
  isWideScreenViewport,
  computeMapCanvasSize,
  syncWideScreenAttr,
} from "../src/widescreen.js";
import { createWorldMap } from "../src/world-map.js";
import { BootUI } from "../src/menu.js";
import { GameMenus } from "../src/game-menus.js";
import { buildGuidePanel } from "../src/guide-panel.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

let bootUi: BootUI | undefined;
afterEach(() => {
  bootUi?.hide();
  bootUi = undefined;
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  delete document.documentElement.dataset["widescreen"];
});

describe("ADR-821 wide-screen viewport & platform gating", () => {
  it("detects Xbox console user agents", () => {
    expect(isXboxUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox Series X) AppleWebKit/537.36 Edge/120.0")).toBe(true);
    expect(isXboxUserAgent("Mozilla/5.0 (Linux; Android 14; SM-A166U) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36")).toBe(false);
    expect(isXboxUserAgent(undefined)).toBe(false);
  });

  it("enables wide-screen for PC desktop and Xbox TV viewports, and strictly excludes phones", () => {
    expect(WIDESCREEN_MIN_WIDTH).toBe(960);
    expect(WIDESCREEN_MIN_HEIGHT).toBe(600);
    expect(isWideScreenViewport({ innerWidth: 1280, innerHeight: 800 })).toBe(true);
    expect(isWideScreenViewport({ innerWidth: 1920, innerHeight: 1080 })).toBe(true);
    expect(isWideScreenViewport({ innerWidth: 1280, innerHeight: 720, navigator: { userAgent: "Xbox Series X" } })).toBe(true);
    expect(isWideScreenViewport({ innerWidth: 1920, innerHeight: 1080, navigator: { userAgent: "Xbox One" } })).toBe(true);
    expect(isWideScreenViewport({ innerWidth: 412, innerHeight: 915 })).toBe(false);
    expect(isWideScreenViewport({ innerWidth: 915, innerHeight: 412 })).toBe(false);
    expect(isWideScreenViewport({ innerWidth: 980, innerHeight: 450 })).toBe(false);
  });

  it("syncs data-widescreen attribute on documentElement", () => {
    expect(syncWideScreenAttr(document, { innerWidth: 1280, innerHeight: 720 })).toBe(true);
    expect(document.documentElement.dataset["widescreen"]).toBe("1");
    expect(syncWideScreenAttr(document, { innerWidth: 412, innerHeight: 915 })).toBe(false);
    expect(document.documentElement.dataset["widescreen"]).toBeUndefined();
  });

  it("computes expanded world-map canvas backing size on wide-screen and preserves 480x360 on mobile", () => {
    expect(computeMapCanvasSize(false, 900, 700)).toEqual({ width: 480, height: 360 });
    expect(computeMapCanvasSize(false, 0, 0)).toEqual({ width: 480, height: 360 });
    expect(computeMapCanvasSize(true, 0, 0)).toEqual({ width: 920, height: 640 });
    expect(computeMapCanvasSize(true, 1024, 680)).toEqual({ width: 1024, height: 680 });
    expect(computeMapCanvasSize(true, 2200, 1400)).toEqual({ width: 1280, height: 840 });
    expect(computeMapCanvasSize(true, 500, 300)).toEqual({ width: 640, height: 440 });
  });
});

describe("ADR-821 DOM hooks & stylesheets", () => {
  it("world-map uses mobile 480x360 by default on phone viewport and mounts stage + sidebar hooks", () => {
    const prevW = window.innerWidth;
    const prevH = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 412, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 915, configurable: true });
    try {
      const m = createWorldMap({ world: () => undefined, player: () => undefined, tiles: () => undefined, send: () => true });
      const canvas = m.el.querySelector<HTMLCanvasElement>("[data-role=map-canvas]")!;
      expect(canvas.width).toBe(480);
      expect(canvas.height).toBe(360);
      expect(m.el.querySelector("[data-role=map-stage]")).toBeTruthy();
      expect(m.el.querySelector("[data-role=map-sidebar]")).toBeTruthy();
      const style = document.getElementById("world-map-style")?.textContent ?? "";
      expect(style).toContain("@media (min-width:960px) and (min-height:600px)");
      expect(style).toContain("grid-template-columns:minmax(0,1fr) 272px");
      m.destroy();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: prevW, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: prevH, configurable: true });
    }
  });

  it("world-map expands canvas backing resolution on PC/Xbox wide-screen", () => {
    const prevW = window.innerWidth;
    const prevH = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 720, configurable: true });
    try {
      const m = createWorldMap({ world: () => undefined, player: () => undefined, tiles: () => undefined, send: () => true });
      const stage = m.el.querySelector<HTMLElement>("[data-role=map-stage]")!;
      stage.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, toJSON() {} });
      m.el.querySelector<HTMLButtonElement>('[data-key="pan-up"]')!.click();
      const canvas = m.el.querySelector<HTMLCanvasElement>("[data-role=map-canvas]")!;
      expect(canvas.width).toBe(800);
      expect(canvas.height).toBe(600);
      m.destroy();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: prevW, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: prevH, configurable: true });
    }
  });

  it("boot menu stylesheet carries the 2-column wide-screen world-seed layout while preserving mobile", () => {
    bootUi = new BootUI("/");
    const css = Array.from(document.querySelectorAll("style")).map((s) => s.textContent ?? "").join("\n");
    expect(css).toContain("@media (min-width:960px) and (min-height:600px)");
    expect(css).toContain(".boot[data-page=world-seed] .panel{width:min(1360px,95vw)");
    expect(css).toContain("grid-template-columns:minmax(0,1fr) 340px");
  });

  it("GameMenus tracks data-hub-tab on the Hub panel and injects wide-screen modal rules", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const menus = new GameMenus({ root, onQuit: () => {} });
    menus.open("inventory");
    const hub = root.querySelector<HTMLElement>(".gm-panel.gm-hub")!;
    expect(hub.dataset["activeTab"]).toBe("inventory");
    menus.open("map");
    expect(hub.dataset["activeTab"]).toBe("map");
    const css = document.getElementById("gm-style")?.textContent ?? "";
    expect(css).toContain(".gm-panel.gm-hub[data-active-tab=\"map\"]");
    expect(css).toContain("@media (min-width:960px) and (min-height:600px)");
    menus.destroy();
  });

  it("Guide panel & gameplay-panels.css carry gated wide-screen multi-column rules", () => {
    const el = buildGuidePanel();
    expect(el.classList.contains("guide")).toBe(true);
    const gCss = document.getElementById("guide-style")?.textContent ?? "";
    expect(gCss).toContain("@media (min-width:960px) and (min-height:600px)");
    expect(gCss).toContain("grid-template-columns:240px minmax(0,1fr)");

    const gpCss = readFileSync(resolve(__dirname, "../src/gameplay-panels.css"), "utf8");
    expect(gpCss).toContain("ADR-821");
    expect(gpCss).toContain("@media (min-width:960px) and (min-height:600px)");
    expect(gpCss).toContain("[data-role=body]:has(> [data-role=recipe-grid]):has(> [data-role=craft-details])");
    expect(gpCss).toContain("[data-role=body]:has(> [data-role=piece-grid]):has(> [data-role=build-details])");
    expect(gpCss).toContain("[data-role=body]:has(> [data-role=inv-layout]:not([data-mode=container]))");
  });
});
