// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { PlayerId, Transform, World } from "@engine/core";
import { Dead } from "@engine/gameplay";
import { installDemoWorld } from "@engine/server/protocol";
import { mountDeathScreen, RESPAWN_UNLOCK_S } from "../src/death-screen.js";
import { describe, expect, it } from "vitest";
import { LongFrameRecorder } from "../src/long-frames.js";
import { runWarmQueue, setWarmPhaseSink } from "../src/panel-warm.js";

describe("ADR-905 loading gate + pause other", () => {
  it("warm phase is named out of other", () => {
    let t = 0; const cbs: (() => void)[] = [];
    const r = new LongFrameRecorder({ now: () => t, raf: (cb) => cbs.push(cb), heapMB: () => undefined });
    r.start(); cbs.shift()!();
    r.phase("advance", 20); r.phase("warm", 90);
    t = 150; cbs.shift()!();
    const rec = r.records()[0]!;
    expect(rec.warmMs).toBe(90); expect(rec.otherMs).toBe(40);
    expect(r.lines()[1]).toContain("warm 90.0");
  });
  it("one-shot warm unit never starts on a timeout slot without a frame probe", () => {
    const log: string[] = [];
    const slots: ((ms: number, timedOut?: boolean) => void)[] = [];
    runWarmQueue([{ name: "panel", oneShot: true, run: () => { log.push("panel"); return true; } }],
      { schedule: (fn) => slots.push(fn) });
    slots.shift()!(0, true); // timeout slot, no probe
    expect(log).toEqual([]);
    slots.shift()!(50, false); // genuine idle
    expect(log).toEqual(["panel"]);
  });
  it("warm sink receives unit timings", () => {
    const seen: string[] = [];
    setWarmPhaseSink((name) => seen.push(name));
    const slots: ((ms: number, timedOut?: boolean) => void)[] = [];
    runWarmQueue([{ name: "icons", run: () => true }], { schedule: (fn) => slots.push(fn) });
    slots.shift()!(50, false);
    setWarmPhaseSink(null);
    expect(seen).toEqual(["icons"]);
  });
  it("respawn screen suppressed while loading, revealed in play with countdown from death", () => {
    const w = new World({ seed: 1 }); installDemoWorld(w, "client");
    const p = w.create(); w.add(p, Transform, { x: 10, y: 10, z: 0 }).add(p, PlayerId, { id: 7 });
    let t = 0; let visible = false; const sent: number[] = [];
    document.body.innerHTML = ""; const root = document.createElement("div"); document.body.append(root);
    const ui = mountDeathScreen(root, { world: () => w, player: () => p, respawn: () => { sent.push(t); return true; }, now: () => t, visible: () => visible });
    w.add(p, Dead, { cause: 1, tick: 1 }); ui.frame();
    expect(ui.dead).toBe(true); expect(ui.el.hidden).toBe(true); expect(ui.compass.hidden).toBe(true);
    t += RESPAWN_UNLOCK_S * 1000; ui.frame();
    expect(ui.el.hidden).toBe(true); expect(ui.press()).toBe(false); expect(sent).toHaveLength(0);
    visible = true; ui.frame();
    expect(ui.el.hidden).toBe(false); expect(ui.el.dataset["ready"]).toBe("1"); // countdown ran from real death
    expect(ui.press()).toBe(true); expect(sent).toHaveLength(1);
  });
  it("source pins: respawn + compass gated on enteredWorld and no .boot", () => {
    const main = readFileSync("apps/client/src/main.ts", "utf8");
    expect(main).toContain('visible: () => enteredWorld && !document.querySelector(".boot")');
    expect(main).toContain('compassHud.update(hotbarVisible() && enteredWorld && !document.querySelector(".boot"))');
    const death = readFileSync("apps/client/src/death-screen.ts", "utf8");
    expect(death).toContain("setHidden(el, !dead || suppressed())");
    expect(death).toContain("if (suppressed()) return false");
  });
});
