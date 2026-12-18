// @vitest-environment jsdom
/**
 * ADR-809: the sound attached to tracking wounded animals is removed. The track reading
 * (ADR-724) reaches the screen through the farm toast, and main.ts's toast-sound observer
 * plays ui.notify for a toast unless its dataset kind is one it keeps silent. Track notes
 * are now toasted with kind "track" (main.ts's drain passes it), which the observer skips —
 * the reading still shows; it just no longer blips. Other toasts keep their notify.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { World } from "@engine/core";
import * as G from "@engine/gameplay";
import { mountFarmPrompt } from "../src/farm-prompt.js";

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

describe("ADR-809 track toasts are silent", () => {
  it("toast(text, kind) rides the kind on #farm-toast's dataset; a plain toast clears it", () => {
    vi.useFakeTimers(); const w = new World(); G.installGameplay(w);
    const ui = mountFarmPrompt(document.body, { world: () => w, player: () => undefined, device: () => "keyboardMouse", key: () => "X", hidden: () => false, use: () => {} });
    try {
      const el = document.querySelector<HTMLElement>("#farm-toast")!;
      ui.toast("Fresh blood trail — something wounded went north.", "track");
      expect(el.textContent).toContain("blood trail");
      expect(el.dataset["kind"]).toBe("track"); // main.ts's observer keeps "track" (and "levelup") silent
      ui.toast("Your pet is hungry.");
      expect(el.dataset["kind"]).toBeUndefined(); // kindless toast: the observer plays ui.notify again
      ui.toast("Survival level 2! 1 Survival point — open Skills", "levelup");
      expect(el.dataset["kind"]).toBe("levelup");
    } finally { ui.destroy(); }
  });
});
