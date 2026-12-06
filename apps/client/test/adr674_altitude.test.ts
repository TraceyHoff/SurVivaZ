// @vitest-environment jsdom
// ADR-674: the top-left stats panel shows how far above/below sea level the player stands —
// the replica terrain height under the player, 1 level = 1 m, sea level = 0.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Transform, World } from "@engine/core";
import * as G from "@engine/gameplay";
import { altitudeLabel, mountHud } from "../src/hud.js";

let h: { destroy(): void } | undefined;
beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = `<div id="game-root"></div>`; localStorage.clear(); });
afterEach(() => { h?.destroy(); h = undefined; });

describe("ADR-674: altitude above/below sea level in the stats panel", () => {
  test("the label is signed metres against sea level 0", () => {
    expect(altitudeLabel(24)).toBe("24 m above sea level");
    expect(altitudeLabel(-8)).toBe("8 m below sea level");
    expect(altitudeLabel(0)).toBe("At sea level");
    expect(altitudeLabel(12.4)).toBe("12 m above sea level"); // fractional heights round
    expect(altitudeLabel(-0.4)).toBe("At sea level"); // never "-0 m"
  });

  test("the HUD row reads the height under the player's tile and hides without a player", () => {
    const w = new World({ seed: 1, maxEntities: 1 << 12 }); G.installGameplay(w, {});
    const p = w.create(); w.add(p, Transform, { x: 10.4, y: 20.6, z: 0 });
    let seen: [number, number] | undefined;
    h = mountHud(() => w, () => p, { hours: 14, season: 0, weather: 0, heightAt: (x, y) => { seen = [x, y]; return 17; } });
    const row = document.querySelector<HTMLElement>("#hud [data-hud=altitude]")!;
    expect(row.textContent).toBe("17 m above sea level");
    expect(row.style.display).toBe("");
    expect(seen).toEqual([10, 20]); // the player's tile, floored
    h.destroy(); h = undefined;
    h = mountHud(() => w, () => undefined, { hours: 14, season: 0, weather: 0, heightAt: () => 17 });
    expect(document.querySelector<HTMLElement>("#hud [data-hud=altitude]")!.style.display).toBe("none");
  });
});
