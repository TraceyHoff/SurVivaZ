// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import { InputSystem, DEFAULT_ACTIONS, DEFAULT_CONTEXTS, DEFAULT_PROFILES } from "@engine/input";
import { TUTORIAL_STEPS, TutorialProgress } from "../src/tutorial/steps.js";
import { mountTutorial } from "../src/tutorial/overlay.js";
import type { BindingSource } from "../src/tutorial/labels.js";

const input = (): InputSystem => new InputSystem({ now: () => 0 } as never, { actions: DEFAULT_ACTIONS, contexts: DEFAULT_CONTEXTS, profiles: DEFAULT_PROFILES });
const mem = (): { data: Record<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } => ({ data: {}, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } });

/**
 * ADR-622: on a phone in portrait the tutorial PROMPT card showed no buttons at all — the portrait
 * stylesheet hid every .tut-btns row (a lesson-card compaction: lessons carry their Got it/Skip in
 * the card head, the prompt does not), and touch has no Jump key, so the card sat there forever with
 * no way to accept or decline. The hide is now scoped to non-prompt cards and the prompt's buttons
 * are explicitly shown (and its height cap lifted) in portrait.
 */
describe("ADR-622 tutorial prompt on touch / portrait", () => {
  const mount = () => {
    document.body.innerHTML = `<div id="game-root" style="width:390px;height:844px"></div>`;
    const root = document.getElementById("game-root")!;
    const p = new TutorialProgress(TUTORIAL_STEPS, mem(), "k");
    const answers: boolean[] = [];
    const ui = mountTutorial({ root, progress: p, bindings: input() as unknown as BindingSource, device: () => "touch",
      probe: () => ({}), hidden: () => false, prompt: () => p.shouldPrompt(true),
      onPrompt: (accept: boolean) => { answers.push(accept); if (accept) p.start(); else p.skip(); } });
    return { p, ui, answers };
  };

  test("the portrait stylesheet hides lesson buttons only — never the prompt's", () => {
    const m = mount(); m.ui.update();
    const css = document.getElementById("tut-style")!.textContent!;
    // the portrait compaction survives for lesson cards (their head carries Got it / Skip)…
    expect(css).toContain(`#tutorial:not([data-kind="prompt"]) .tut-btns{display:none}`);
    // …but the prompt's answer row is explicitly displayed in portrait, and the prompt is not
    // squeezed into the tiny scroll cap that applies to lesson cards
    expect(css).toContain(`#tutorial[data-kind="prompt"] .tut-btns{display:flex}`);
    expect(css).toContain(`#tutorial[data-kind="prompt"]{max-height:calc(100dvh - 32px)}`);
    expect(css).not.toContain(`#tutorial .tut-btns{display:none}`);
    m.ui.destroy();
  });

  test("on touch the prompt card carries both tappable answers and they work", () => {
    const m = mount(); m.ui.update();
    expect(m.ui.el.dataset["step"]).toBe("prompt"); expect(m.ui.el.dataset["device"]).toBe("touch");
    const accept = m.ui.el.querySelector("[data-tut=accept]") as HTMLElement;
    const decline = m.ui.el.querySelector("[data-tut=decline]") as HTMLElement;
    expect(accept?.textContent).toContain("Show me the basics"); expect(decline?.textContent).toContain("No thanks");
    decline.click();
    expect(m.answers).toEqual([false]); expect(m.p.status).toBe("skipped"); expect(m.ui.el.hidden).toBe(true);
    m.ui.destroy();
    const n = mount(); n.ui.update();
    (n.ui.el.querySelector("[data-tut=accept]") as HTMLElement).click();
    expect(n.answers).toEqual([true]); expect(n.p.active).toBe(true);
    n.ui.destroy();
  });
});
