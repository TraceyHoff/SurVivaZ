// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { Weather, World } from "@engine/core";
import * as G from "@engine/gameplay";
import { mountHud } from "../src/hud.js";

let h: { destroy(): void } | undefined;
afterEach(() => { h?.destroy(); h = undefined; document.head.innerHTML = ""; document.body.innerHTML = ""; });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("HUD fog icons", () => {
  it("shows a distinct fog icon for each tier and removes it when the fog clears", async () => {
    const w = new World({ seed: 1, maxEntities: 1 << 12 }); G.installGameplay(w, {});
    h = mountHud(() => w, () => undefined);
    const weather = document.querySelector<HTMLElement>("#hud [data-hud=weather]")!;
    const cases = [[4, "0", "Light Fog"], [11, "1", "Medium Fog"], [12, "2", "Heavy Fog"], [0, undefined, "Clear"]] as const;
    for (const [kind, icon, label] of cases) {
      w.env(Weather).kind = kind;
      await sleep(300);
      expect(weather.textContent).toBe(label);
      expect(weather.dataset["fog"]).toBe(icon);
    }
    const css = Array.from(document.querySelectorAll("style")).map((x) => x.textContent).join("\n");
    for (const i of [0, 1, 2]) expect(css).toContain('[data-fog="' + i + '"]{--fog-icon:');
  });
});
