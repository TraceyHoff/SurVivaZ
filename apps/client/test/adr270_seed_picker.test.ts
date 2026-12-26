// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BootUI } from "../src/menu.js";
import { parseWorldSeed } from "../src/world-seed.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === text)!;
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
let ui: BootUI | undefined;
afterEach(() => { ui?.hide(); document.body.innerHTML = ""; });
function open(savedSeed = vi.fn(async (_mode: "singleplayer" | "host"): Promise<number | undefined> => undefined)) {
  ui = new BootUI("/");
  const choice = ui.menu({ hostedStatic: true, defaultUrl: "", savedSeed, mp: { probe: async () => 1 } });
  return { choice, savedSeed };
}

describe("ADR-270: world seed before character creation", () => {
  for (const mode of ["singleplayer", "host"] as const) it(`${mode}: new-world seed is editable, shown and chosen before the menu resolves`, async () => {
    const { choice, savedSeed } = open(); let resolved = false; void choice.then(() => { resolved = true; });
    if (mode === "host") { button("Multiplayer").click(); button("Host game").click(); }
    else button("Singleplayer").click();
    await flush();
    expect(savedSeed).toHaveBeenCalledWith(mode); expect(resolved).toBe(false);
    const input = document.querySelector<HTMLInputElement>("[data-role=world-seed]")!;
    // Seed keyboard fix: opening the New world screen must not focus the seed <input>
    // (that pops the phone / Xbox virtual keyboard). Focus starts on "Create world".
    expect(input).not.toBeNull(); expect(document.activeElement).not.toBe(input);
    expect(document.activeElement).toBe(button("Create world"));
    expect(document.querySelector("[data-role=world-seed][data-autofocus]")).toBeNull();
    // Tapping / clicking the seed field still focuses it and typing updates the seed.
    input.focus(); expect(document.activeElement).toBe(input);
    input.value = " 424242 "; input.dispatchEvent(new Event("input"));
    expect(document.querySelector("[data-role=chosen-seed]")?.textContent).toContain("424242");
    button("Create world").click();
    // ADR-672/676: the choice also carries the spawn label; these flows click Create before
    // the first survey draw has computed the seed's points, and the label is the point's
    // number in the cycle order — index 0 is "1".
    await expect(choice).resolves.toEqual({ kind: mode, seed: 424242, spawnIndex: 0, spawnName: "1" }); // ADR-589: default spawn choice
  });
  it("blank uses the displayed generated seed; Random chooses a valid reusable seed", async () => {
    const { choice } = open(); button("Singleplayer").click(); await flush();
    button("Random").click(); const input = document.querySelector<HTMLInputElement>("[data-role=world-seed]")!;
    const generated = Number(input.value); expect(generated).toBeGreaterThan(0); expect(generated).toBeLessThanOrEqual(0xffffffff);
    input.value = ""; input.dispatchEvent(new Event("input"));
    expect(document.querySelector("[data-role=chosen-seed]")?.textContent).toContain(String(generated));
    input.focus(); input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await expect(choice).resolves.toEqual({ kind: "singleplayer", seed: generated, spawnIndex: 0, spawnName: "1" }); // ADR-676: fast-click number label, as above
  });
  it("invalid seeds do not proceed; unsigned zero is valid", () => {
    for (const text of ["abc", "-1", "1.5", "4294967296", "Infinity"]) expect(parseWorldSeed(text, 1)).toBeUndefined();
    expect(parseWorldSeed("0", 1)).toBe(0); expect(parseWorldSeed("4294967295", 1)).toBe(0xffffffff); expect(parseWorldSeed(" ", 7)).toBe(7);
  });
  for (const mode of ["singleplayer", "host"] as const) it(`${mode}: continuing skips the picker and supplies no replacement seed`, async () => {
    const { choice } = open(vi.fn(async () => 12345));
    if (mode === "host") { button("Multiplayer").click(); button("Host game").click(); } else button("Singleplayer").click();
    await expect(choice).resolves.toEqual({ kind: mode }); expect(document.querySelector("[data-role=world-seed]")).toBeNull();
  });
  it("joining never reads a local save or chooses a seed", async () => {
    const { choice, savedSeed } = open(); button("Multiplayer").click();
    document.querySelector<HTMLInputElement>("[data-role=room-code]")!.value = "ABC234"; button("Join").click();
    await expect(choice).resolves.toEqual({ kind: "join", code: "ABC234" }); expect(savedSeed).not.toHaveBeenCalled();
  });
  it("gamepad navigation reaches field, Random, zoom buttons, Create, Back; B returns without creating a world", async () => {
    open(); button("Singleplayer").click(); await flush();
    const press = (key: string) => { for (const type of ["keydown", "keyup"]) document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true })); };
    // Seed keyboard fix: focus starts on Create world, so walk Back -> (wrap) seed -> Random.
    expect(document.activeElement).toBe(button("Create world"));
    press("GamepadDPadDown"); expect(document.activeElement).toBe(button("Back"));
    press("GamepadDPadDown"); expect(document.activeElement).toBe(document.querySelector("[data-role=world-seed]"));
    press("GamepadDPadUp"); expect(document.activeElement).toBe(button("Back"));
    press("GamepadDPadDown"); expect(document.activeElement).toBe(document.querySelector("[data-role=world-seed]"));
    press("GamepadDPadDown"); expect(document.activeElement).toBe(button("Random"));
    // ADR-585: the survey zoom buttons are gamepad-reachable stops between Random and Create.
    // ADR-677: the survey opens at the widest stride, so Zoom out starts disabled and the
    // focus walk skips it — Zoom in is the only zoom stop until the player zooms in.
    press("GamepadDPadDown"); expect(document.activeElement).toBe(button("Zoom in +"));
    // ADR-588/589: the Spawn point and Structures buttons are stops too, in DOM order.
    // ADR-676: the Spawn button's label is the point's number.
    press("GamepadDPadDown"); expect(document.activeElement).toBe(button("Spawn point: 1"));
    // ADR-739: the seed page's Structures toggle is gone; Spawn point leads straight to Create.
    press("GamepadDPadDown"); expect(document.activeElement).toBe(button("Create world"));
    press("GamepadDPadDown"); expect(document.activeElement).toBe(button("Back"));
    press("GamepadB"); expect(document.querySelector("[data-role=world-seed]")).toBeNull(); expect(button("Singleplayer")).toBeDefined();
  });
  it("production waits for the picker before the character, forwards the same seed to worker/fallback and host, and displays it in Session", () => {
    const main = readFileSync(resolve(__dirname, "../src/main.ts"), "utf8");
    // ADR-851: the picker still precedes the character — which now comes from the menu roster
    // (applied from the selection), never from an entry-flow creator (ensureCharacter is gone).
    expect(main.indexOf("const choice = await boot.menu")).toBeLessThan(main.indexOf("activeChar = applyRosterCharacterToSlot(kind, SLOT, selected)"));
    expect(main).not.toContain("ensureCharacter");
    expect(main).toContain("await startSingleplayer(choice.seed, choice.spawnIndex)"); expect(main).toContain("await startHost(choice.seed, choice.spawnIndex)");
    expect(main).toContain("...seedOpt"); expect(main).toContain("World seed:");
  });
});
