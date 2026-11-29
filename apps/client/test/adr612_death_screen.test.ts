// @vitest-environment jsdom
// ADR-612: the death card names exactly what killed the player — the creature kind for animal /
// zombie killers, the survivor codes, and a plain-language line for every DamageCause.
import { describe, expect, test } from "vitest";
import { PlayerId, Transform, World } from "@engine/core";
import { Dead, KILLER, animalKindOf } from "@engine/gameplay";
import { installDemoWorld } from "@engine/server/protocol";
import { deathCauseText, killerLabel, mountDeathScreen } from "../src/death-screen.js";

const CAUSE = { Starvation: 1, Hypothermia: 3, Combat: 5, Fire: 7, Contact: 8, Turret: 10, Disease: 12, Fall: 13, Drowning: 14 } as const;

describe("ADR-612 death cause text", () => {
  test("creature killers are named from their kind", () => {
    const w = new World({ seed: 1 }); installDemoWorld(w, "client");
    const wolf = KILLER.ANIMAL + animalKindOf("animal_wolf");
    expect(killerLabel(w, wolf)).toBe("a wolf");
    expect(deathCauseText(CAUSE.Combat, wolf, killerLabel(w, wolf))).toBe("Killed by a wolf.");
    const deer = KILLER.ANIMAL + animalKindOf("animal_red_deer");
    expect(killerLabel(w, deer)).toBe("a red deer");
    const brute = KILLER.ZOMBIE + 1; // ids.lock: zombie_brute = 1
    expect(killerLabel(w, brute)).toBe("a brute zombie");
    expect(deathCauseText(CAUSE.Combat, brute, killerLabel(w, brute))).toBe("Killed by a brute zombie.");
    const walker = KILLER.ZOMBIE + 3; // zombie_walker = 3
    expect(killerLabel(w, walker)).toBe("a zombie");
  });

  test("survivor killers and built pieces", () => {
    expect(deathCauseText(CAUSE.Combat, KILLER.PLAYER)).toBe("Killed by another survivor.");
    expect(deathCauseText(CAUSE.Combat, KILLER.AI_HUMAN)).toBe("Killed by an AI survivor.");
    expect(deathCauseText(CAUSE.Contact, KILLER.PIECE)).toBe("A live fence or barbed wire got you.");
    expect(deathCauseText(CAUSE.Turret, KILLER.PIECE)).toBe("Shot by a turret.");
  });

  test("environmental causes read plainly", () => {
    expect(deathCauseText(CAUSE.Starvation, 0)).toBe("You starved to death.");
    expect(deathCauseText(CAUSE.Hypothermia, 0)).toBe("You froze to death.");
    expect(deathCauseText(CAUSE.Fire, 0)).toBe("You burned to death.");
    expect(deathCauseText(CAUSE.Disease, 0)).toBe("Disease took you.");
    expect(deathCauseText(CAUSE.Fall, 0)).toBe("You fell to your death.");
    expect(deathCauseText(CAUSE.Drowning, 0)).toBe("You drowned.");
    expect(deathCauseText(CAUSE.Combat, 0)).toBe("Killed in combat.");
  });

  test("the mounted card shows the cause line on death", () => {
    const w = new World({ seed: 1 }); installDemoWorld(w, "client");
    const p = w.create(); w.add(p, Transform, { x: 10, y: 10, z: 0 }).add(p, PlayerId, { id: 7 });
    document.body.innerHTML = ""; const root = document.createElement("div"); document.body.append(root);
    const ui = mountDeathScreen(root, { world: () => w, player: () => p, respawn: () => true, now: () => 0, getGamepads: () => [] });
    ui.frame(); expect(ui.el.hidden).toBe(true);
    w.add(p, Dead, { cause: CAUSE.Combat, tick: 1, killer: KILLER.ANIMAL + animalKindOf("animal_bear") });
    ui.frame();
    expect(ui.el.hidden).toBe(false);
    expect(ui.el.querySelector(".cause")!.textContent).toBe("Killed by a bear.");
  });
});
