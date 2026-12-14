// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import { World, Transform } from "@engine/core";
import { InputSystem, DEFAULT_ACTIONS, DEFAULT_CONTEXTS, DEFAULT_PROFILES } from "@engine/input";
import { createIdleTracker, idleCompass } from "../src/compass-hud.js";
import { canvasToWorld, pinchStep, createWorldMap } from "../src/world-map.js";
import { TUTORIAL_STEPS, TutorialProgress } from "../src/tutorial/steps.js";
import { TutorialProber } from "../src/tutorial/probe.js";
import { mountTutorial } from "../src/tutorial/overlay.js";
import type { BindingSource } from "../src/tutorial/labels.js";

const input = (): InputSystem => new InputSystem({ now: () => 0 } as never, { actions: DEFAULT_ACTIONS, contexts: DEFAULT_CONTEXTS, profiles: DEFAULT_PROFILES });
const mem = (): { data: Record<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } => ({ data: {}, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } });
const stepIdx = (id: string): number => TUTORIAL_STEPS.findIndex((s) => s.id === id);

describe("compass settles north when idle", () => {
  test("moving shows facing; standing still settles north; moving again restores facing", () => {
    const t = createIdleTracker();
    expect(t.isIdle({ x: 0, y: 0 }, 0)).toBe(false); // first sample: moving
    expect(t.isIdle({ x: 0, y: 0 }, 100)).toBe(false); // still, but inside the window
    expect(t.isIdle({ x: 0, y: 0 }, 300)).toBe(true); // stood still past 250 ms
    expect(t.isIdle({ x: 1, y: 0 }, 400)).toBe(false); // moved again
    expect(t.isIdle({ x: 1, y: 0 }, 700)).toBe(true);
  });
  test("slow drift still counts as moving once it leaves the epsilon radius", () => {
    const t = createIdleTracker();
    t.isIdle({ x: 0, y: 0 }, 0);
    expect(t.isIdle({ x: 0.04, y: 0 }, 100)).toBe(false);
    expect(t.isIdle({ x: 0.08, y: 0 }, 200)).toBe(false); // escaped the 0.05 anchor: moving
  });
  test("idle reading is north 0°", () => {
    expect(idleCompass()).toEqual({ heading: 0, dir: "N" });
  });
});

describe("map pinch zoom", () => {
  const W = 480, H = 360, c = { x: 100, y: 50 };
  test("spreading fingers zooms in on the midpoint", () => {
    const s = pinchStep({ centre: c, scale: 8, midPrevPx: 280, midPrevPy: 200, midPx: 280, midPy: 200, canvasW: W, canvasH: H, prevDist: 100, curDist: 200 });
    expect(s.scale).toBe(16);
    // The world point under the midpoint does not move.
    const before = canvasToWorld(280, 200, W, H, c, 8), after = canvasToWorld(280, 200, W, H, s.centre, s.scale);
    expect(after.x).toBeCloseTo(before.x, 9); expect(after.y).toBeCloseTo(before.y, 9);
    expect(s.centre.x).toBeCloseTo(102.5); expect(s.centre.y).toBeCloseTo(51.25); // ADR-780: straight axes — no SQRT1_2 rotation terms
  });
  test("pinching together zooms out; scale clamps to [0.125, 32] (ADR-688 far zoom)", () => {
    expect(pinchStep({ centre: c, scale: 8, midPrevPx: 240, midPrevPy: 180, midPx: 240, midPy: 180, canvasW: W, canvasH: H, prevDist: 100, curDist: 50 }).scale).toBe(4);
    expect(pinchStep({ centre: c, scale: 24, midPrevPx: 240, midPrevPy: 180, midPx: 240, midPy: 180, canvasW: W, canvasH: H, prevDist: 100, curDist: 200 }).scale).toBe(32);
    // The old floor was 2; ADR-688 lowers it to MAP_MIN_SCALE so players can zoom much further out.
    expect(pinchStep({ centre: c, scale: 3, midPrevPx: 240, midPrevPy: 180, midPx: 240, midPy: 180, canvasW: W, canvasH: H, prevDist: 100, curDist: 50 }).scale).toBe(1.5);
    expect(pinchStep({ centre: c, scale: 0.2, midPrevPx: 240, midPrevPy: 180, midPx: 240, midPy: 180, canvasW: W, canvasH: H, prevDist: 100, curDist: 50 }).scale).toBe(0.125);
  });
  test("dragging both fingers together pans with them", () => {
    const s = pinchStep({ centre: c, scale: 8, midPrevPx: 240, midPrevPy: 180, midPx: 280, midPy: 180, canvasW: W, canvasH: H, prevDist: 100, curDist: 100 });
    expect(s.scale).toBe(8); expect(s.centre.x).toBeCloseTo(95); expect(s.centre.y).toBeCloseTo(50); // ADR-780: a 40px drag at scale 8 is exactly 5 tiles west
  });
  test("a pinch gesture never opens the marker form; a tap still does", () => {
    const world = new World(); const player = world.create(); world.add(player, Transform, { x: 10, y: 20, z: 0, facing: 0 });
    const m = createWorldMap({ world: () => world, player: () => player, tiles: () => undefined, send: () => true } as never);
    document.body.append(m.el);
    const canvas = m.el.querySelector('[data-role="map-canvas"]') as HTMLElement;
    const form = m.el.querySelector('[data-role="marker-form"]') as HTMLElement;
    const ev = (type: string, id: number, x: number, y: number): Event => { const e = new Event(type) as Event & { pointerId: number; clientX: number; clientY: number }; e.pointerId = id; e.clientX = x; e.clientY = y; return e; };
    canvas.dispatchEvent(ev("pointerdown", 1, 100, 100)); canvas.dispatchEvent(ev("pointerdown", 2, 200, 100));
    canvas.dispatchEvent(ev("pointermove", 1, 80, 100)); canvas.dispatchEvent(ev("pointermove", 2, 220, 100));
    canvas.dispatchEvent(ev("pointerup", 1, 80, 100)); canvas.dispatchEvent(ev("pointerup", 2, 220, 100));
    expect(form.hidden).toBe(true); // pinched: no accidental marker
    canvas.dispatchEvent(ev("pointerdown", 3, 150, 150)); canvas.dispatchEvent(ev("pointerup", 3, 151, 151));
    expect(form.hidden).toBe(false); // plain tap still places
    m.destroy();
  });
});

describe("tutorial checkpoints (ADR-275 triggers)", () => {
  test("real lessons carry the requested triggers", () => {
    const build = TUTORIAL_STEPS[stepIdx("build")]!;
    expect(build.when?.({})).toBe(false); expect(build.when?.({ gainLog: 1 })).toBe(true);
    const map = TUTORIAL_STEPS[stepIdx("map")]!; // ADR-620: the world-map lesson is one of the basics
    expect(map.when?.({})).toBe(false); expect(map.when?.({ gain: 4 })).toBe(true);
    expect(map.done?.({ "menu:map": 1 }, {})).toBe(true);
    expect(TUTORIAL_STEPS[stepIdx("move")]!.when).toBeUndefined(); // only the first Walk tip is untriggered
  });
  test("a triggered do-lesson measures from when it appeared", () => {
    const p = new TutorialProgress(TUTORIAL_STEPS, mem(), "k", { gapMs: 0 }); p.start(); p.seen.add("move"); p.seen.add("build");
    expect(p.gated({ build: 1 })).toBe(false); expect(p.step.id).toBe("place");
    expect(p.observe({ build: 1, place: 3 })).toBe(false); // baseline captured when it appeared
    expect(p.observe({ build: 1, place: 4 })).toBe(true); expect(p.seen.has("place")).toBe(true);
  });
  test("prober fires campfire / stationBuilt once when the first nearby one appears", () => {
    const b = new TutorialProber(); const base = { sprinting: false, aiming: false, menuOpen: false, toolKind: 0, buildActive: false, buildRot: 0 };
    b.sample({ ...base, campfires: 0, stations: 0 });
    expect(b.probe()["campfire"]).toBeUndefined(); expect(b.probe()["stationBuilt"]).toBeUndefined();
    b.sample({ ...base, campfires: 1, stations: 1 });
    expect(b.probe()["campfire"]).toBe(1); expect(b.probe()["stationBuilt"]).toBe(1);
    b.sample({ ...base, campfires: 2, stations: 1 });
    expect(b.probe()["campfire"]).toBe(1);
  });
  test("overlay shows nothing until a trigger fires (no paused chip), then the real card", () => {
    document.body.innerHTML = `<div id="game-root" style="width:390px;height:844px"></div>`;
    const root = document.getElementById("game-root")!;
    const p = new TutorialProgress(TUTORIAL_STEPS, mem(), "k", { gapMs: 0 }); p.start(); p.seen.add("move");
    let probe: Record<string, number> = {};
    const ui = mountTutorial({ root, progress: p, bindings: input() as unknown as BindingSource, device: () => "keyboardMouse", probe: () => probe, hidden: () => false });
    ui.update(); expect(ui.el.hidden).toBe(true);
    probe = { gainLog: 1 }; ui.update();
    expect(ui.el.hidden).toBe(false); expect(ui.el.dataset["step"]).toBe("build"); expect(ui.el.textContent).toContain("Pick the campfire");
    ui.destroy();
  });
});
