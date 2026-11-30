// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { InputSystem, DEFAULT_ACTIONS, DEFAULT_CONTEXTS, DEFAULT_PROFILES } from "@engine/input";
import { TUTORIAL_STEPS, TutorialProgress, tutorialKey } from "../src/tutorial/steps.js";
import { mountTutorial } from "../src/tutorial/overlay.js";
import type { BindingSource } from "../src/tutorial/labels.js";

const input = (): InputSystem => new InputSystem({ now: () => 0 } as never, { actions: DEFAULT_ACTIONS, contexts: DEFAULT_CONTEXTS, profiles: DEFAULT_PROFILES });
const mem = (): { data: Record<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } => ({ data: {}, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } });

describe("ADR-620 tutorial opt-in", () => {
  test("the offer is made once per character: undecided + new game only", () => {
    const st = mem();
    const p = new TutorialProgress(TUTORIAL_STEPS, st, tutorialKey("1"));
    expect(p.status).toBeUndefined(); expect(p.active).toBe(false); // nothing runs by itself
    expect(p.shouldPrompt(true)).toBe(true); expect(p.shouldPrompt(false)).toBe(false);
    p.skip(); // declined
    expect(new TutorialProgress(TUTORIAL_STEPS, st, tutorialKey("1")).shouldPrompt(true)).toBe(false);
    const st2 = mem(); const q = new TutorialProgress(TUTORIAL_STEPS, st2, tutorialKey("1"));
    q.start(); // accepted
    const r = new TutorialProgress(TUTORIAL_STEPS, st2, tutorialKey("1"));
    expect(r.active).toBe(true); expect(r.shouldPrompt(true)).toBe(false); // resumes, never re-offered
  });

  const mount = (opts: { promptOn: boolean; hidden?: boolean; device?: "keyboardMouse" | "gamepad" | "touch" }) => {
    document.body.innerHTML = `<div id="game-root" style="width:390px;height:844px"></div>`;
    const root = document.getElementById("game-root")!;
    const p = new TutorialProgress(TUTORIAL_STEPS, mem(), "k");
    const answers: boolean[] = [];
    const ui = mountTutorial({ root, progress: p, bindings: input() as unknown as BindingSource, device: () => opts.device ?? "keyboardMouse",
      probe: () => ({}), hidden: () => !!opts.hidden, prompt: () => opts.promptOn && p.shouldPrompt(true),
      onPrompt: (accept: boolean) => { answers.push(accept); if (accept) p.start(); else p.skip(); } });
    return { p, ui, answers };
  };

  test("the prompt card offers both answers and never shows while hidden (loading)", () => {
    const loading = mount({ promptOn: true, hidden: true });
    loading.ui.update(); expect(loading.ui.el.hidden).toBe(true); // the loading gate: no card over a loading screen
    loading.ui.destroy();
    const m = mount({ promptOn: true });
    m.ui.update(); expect(m.ui.el.hidden).toBe(false); expect(m.ui.el.dataset["step"]).toBe("prompt");
    expect(m.ui.el.textContent).toContain("New to SurVivaZ?"); expect(m.ui.el.textContent).toContain("Show me the basics"); expect(m.ui.el.textContent).toContain("No thanks");
    expect(document.getElementById("tutorial-spot")!.hidden).toBe(true); // no spotlight for the choice card
    (m.ui.el.querySelector("[data-tut=decline]") as HTMLElement).click();
    expect(m.answers).toEqual([false]); expect(m.p.status).toBe("skipped"); expect(m.ui.el.hidden).toBe(true); // answered once, never again
    m.ui.destroy();
  });

  test("accepting starts the basics at Walk; declining by click never starts", () => {
    const m = mount({ promptOn: true });
    m.ui.update();
    (m.ui.el.querySelector("[data-tut=accept]") as HTMLElement).click();
    expect(m.answers).toEqual([true]); expect(m.p.active).toBe(true); expect(m.p.step.id).toBe("move");
    expect(m.ui.el.hidden).toBe(false); expect(m.ui.el.dataset["step"]).toBe("move"); // the first lesson replaces the prompt
    m.ui.destroy();
  });

  test("gamepad: Jump accepts the prompt; holding Y (Reload) declines it", () => {
    const a = mount({ promptOn: true, device: "gamepad" });
    a.ui.update(); expect(a.ui.el.dataset["step"]).toBe("prompt");
    a.ui.frame({ pressed: (x: string) => x === "Jump", down: () => false }, false);
    expect(a.answers).toEqual([true]); expect(a.p.active).toBe(true);
    a.ui.destroy();
    const b = mount({ promptOn: true, device: "gamepad" });
    b.ui.update();
    let t = 1000; const spy = vi.spyOn(performance, "now").mockImplementation(() => t);
    const held = { pressed: () => false, down: (x: string) => x === "Reload" };
    b.ui.frame(held, false); t += 600; b.ui.frame(held, false); expect(b.answers).toEqual([]);
    t += 500; b.ui.frame(held, false); spy.mockRestore();
    expect(b.answers).toEqual([false]); expect(b.p.status).toBe("skipped");
    b.ui.destroy();
  });

  test("no prompt is offered to a returning world (not a new game)", () => {
    document.body.innerHTML = `<div id="game-root"></div>`;
    const root = document.getElementById("game-root")!;
    const p = new TutorialProgress(TUTORIAL_STEPS, mem(), "k");
    const ui = mountTutorial({ root, progress: p, bindings: input() as unknown as BindingSource, device: () => "keyboardMouse",
      probe: () => ({}), hidden: () => false, prompt: () => p.shouldPrompt(false), onPrompt: () => {} });
    ui.update(); expect(ui.el.hidden).toBe(true);
    ui.destroy();
  });
});
