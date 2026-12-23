// @vitest-environment jsdom
/**
 * ADR-852: the Characters screen must never dead-click on the deferred renderer build.
 * ADR-851's open path awaited isoReady + the wear shards before showing anything, so on a
 * slow or stalled build the main-menu Characters button — and, through the menu's
 * selected-character gate, Singleplayer and Join — silently did nothing. These tests pin
 * the fix at the screen seam (main.ts's openRosterScreen hands the screen two readiness
 * promises): the list opens at once with no art, previews upgrade when the catalog lands,
 * the child flow waits with a VISIBLE loading note and says so when the art never lands, and
 * the menu gate returns to a live menu screen when the screen closes.
 * ADR-856: the child flow is the character PICKER (the creator when ADR-852 shipped). The
 * picker owns the wait now — it opens at once and shows the loading / failure state on its
 * own screen — so the stall tests below pin the picker at the same seam.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AppearanceValue, CosmeticCatalogLike, WearableDef } from "@engine/core";
import { randomLook, type StoredCharacter } from "../src/character-creator.js";
import { addToRoster, selectRosterCharacter, selectedRosterCharacter } from "../src/character-roster.js";
import { showCharacterRoster } from "../src/character-roster-screen.js";
import { BootUI } from "../src/menu.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const W = (id: number, key: string, slot: WearableDef["slot"], tags: string[] = [], bodies: string[] = ["male", "female"]): WearableDef =>
  ({ id, key, slot, bodies: Object.fromEntries(bodies.map((b) => [b, { sprite: 1, anim: "idle" }])), hidesSlots: [], hatHair: false, unlockTags: tags, layer: 0, z: 0, tintChannels: 1 }) as unknown as WearableDef;
const parts = [W(1, "hair_short", "hair"), W(2, "hair_long", "hair", [], ["female"]), W(3, "face_beard", "face", [], ["male"]), W(4, "top_tee", "top"), W(5, "top_gold", "top", ["vip"]), W(6, "bottom_jeans", "bottom"), W(7, "shoes_boots", "shoes"), W(8, "eyes_round", "eyes")];
const C = (n: number) => Array.from({ length: n }, (_, i) => ({ index: i, key: `c${i}`, color: 0x102030 * (i + 1) }));
const cat: CosmeticCatalogLike = { wearable: (id) => parts.find((p) => p.id === id), bodySprite: () => ({ sprite: 1, anim: "idle" }), skinTones: C(6), hairColors: C(5), clothingColors: C(8), defaults: { top: 4, bottom: 6, shoes: 7, eyes: 8 } };
const look = (seed: number): AppearanceValue => randomLook(cat, () => seed / 100);
const char = (name: string, seed: number): StoredCharacter => ({ v: 1, name, appearance: look(seed) });

class FakeStore {
  private m = new Map<string, string>();
  getItem = (k: string): string | null => this.m.get(k) ?? null;
  setItem = (k: string, v: string): void => void this.m.set(k, String(v));
  removeItem = (k: string): void => void this.m.delete(k);
  key = (i: number): string | null => [...this.m.keys()][i] ?? null;
  get length(): number { return this.m.size; }
}
const flush = async (n = 6): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5)); };
const deferred = <T>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const btn = (action: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;

describe("ADR-852 roster open with the art still building", () => {
  it("opens immediately with no art; the catalog landing upgrades row previews in place", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    addToRoster(char("Ann", 11), st);
    const catD = deferred<CosmeticCatalogLike | undefined>();
    const p = showCharacterRoster({ root: document.body, catalog: undefined, catalogReady: catD.promise, previewReady: deferred<undefined>().promise, pads: () => [], store: st });
    // The screen is up NOW — names and actions render with no catalog and no preview source.
    expect(document.querySelector("[data-boot=roster]")).not.toBeNull();
    expect(document.querySelector("[data-role=roster-name]")?.textContent).toBe("Ann");
    expect(document.querySelector("[data-role=roster-preview]")).toBeNull();
    catD.resolve(cat); await flush();
    const pv = document.querySelector<HTMLElement>("[data-role=roster-preview]");
    expect(pv?.dataset["renderer"]).toBe("sketch"); // upgraded in place once the catalog landed
    btn("roster-back").click(); await p;
    expect(document.querySelector("[data-boot=roster]")).toBeNull();
  });

  it("the picker opens at once with a visible loading note, then rolls when the catalog lands", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const catD = deferred<CosmeticCatalogLike | undefined>();
    const p = showCharacterRoster({ root: document.body, catalog: undefined, catalogReady: catD.promise, pads: () => [], store: st });
    btn("roster-new").click(); await flush();
    expect(document.querySelector("[data-boot=picker]")).not.toBeNull(); // open NOW — the wait is on the picker's own screen
    expect(document.querySelector("[data-role=picker-loading]")?.textContent).toMatch(/Loading character art/);
    expect(document.querySelectorAll("[data-role=picker-card]")).toHaveLength(0);
    catD.resolve(cat); await flush();
    expect(document.querySelectorAll("[data-role=picker-card]")).toHaveLength(6); // ADR-857: the picker deals six
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await flush();
    expect(document.querySelector("[data-boot=picker]")).toBeNull();
    btn("roster-back").click(); await p;
  });

  it("art that never lands: the picker says why, and both screens still close cleanly", async () => {
    document.body.innerHTML = "";
    const p = showCharacterRoster({ root: document.body, catalog: undefined, catalogReady: Promise.resolve(undefined), pads: () => [], store: new FakeStore() });
    await flush();
    btn("roster-new").click(); await flush();
    expect(document.querySelector("[data-boot=picker]")).not.toBeNull();
    expect(document.querySelector("[data-role=picker-loading]")?.textContent).toMatch(/couldn't load/);
    btn("picker-back").click(); await flush();
    expect(document.querySelector("[data-boot=roster]")).not.toBeNull(); // back on the list, not wedged
    btn("roster-back").click(); await p; // done() path: the screen's promise resolves, the menu is not wedged
    expect(document.querySelector("[data-boot=roster]")).toBeNull();
  });

  it("a rejecting catalog promise still opens the screen and surfaces on the picker attempt", async () => {
    document.body.innerHTML = "";
    const catD = deferred<CosmeticCatalogLike | undefined>();
    const p = showCharacterRoster({ root: document.body, catalog: undefined, catalogReady: catD.promise, pads: () => [], store: new FakeStore() });
    expect(document.querySelector("[data-boot=roster]")).not.toBeNull();
    catD.reject(new Error("net down")); await flush();
    btn("roster-new").click(); await flush();
    expect(document.querySelector("[data-boot=picker]")).not.toBeNull();
    expect(document.querySelector("[data-role=picker-loading]")?.textContent).toMatch(/couldn't load/);
    btn("picker-back").click(); await flush();
    btn("roster-back").click(); await p;
  });

  it("editId (in-game Edit character) opens change-look in the picker, which waits for the same art", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const a = addToRoster(char("Ann", 11), st)!;
    const catD = deferred<CosmeticCatalogLike | undefined>();
    const p = showCharacterRoster({ root: document.body, catalog: undefined, catalogReady: catD.promise, editId: a.id, pads: () => [], store: st });
    await flush();
    expect(document.querySelector("[data-boot=roster]")).not.toBeNull();
    expect(document.querySelector("[data-boot=picker]")).not.toBeNull(); // open at once, waiting on art visibly
    expect(document.querySelector("[data-role=picker-loading]")?.textContent).toMatch(/Loading character art/);
    catD.resolve(cat); await flush();
    expect(document.querySelectorAll("[data-role=picker-card]")).toHaveLength(6); // ADR-857: the picker deals six
    expect(document.querySelector("[data-boot=picker] h2")!.textContent).toBe("Change look");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await flush();
    btn("roster-back").click(); await p;
  });

  it("a preview promise settling without a source leaves a working screen", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    addToRoster(char("Ann", 11), st);
    const p = showCharacterRoster({ root: document.body, catalog: cat, previewReady: Promise.resolve(undefined), pads: () => [], store: st });
    await flush();
    expect(document.querySelector("[data-role=roster-name]")?.textContent).toBe("Ann");
    btn("roster-back").click(); await p;
  });
});

describe("ADR-852 menu gate inherits the live open", () => {
  it("Play routes to Characters with no selection; done() returns to a live menu; with a selection Play enters", async () => {
    document.body.innerHTML = ""; localStorage.clear();
    let capturedDone: (() => void) | undefined;
    const open = vi.fn((done: () => void, _editId?: string) => { capturedDone = done; });
    const ui = new BootUI("/");
    let resolved: unknown;
    const choice = ui.menu({ hostedStatic: false, defaultUrl: "ws://127.0.0.1:7777", characters: { open } });
    void choice.then((c) => { resolved = c; });
    const byText = (t: string): HTMLButtonElement => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === t)!;
    byText("Singleplayer").click(); await flush();
    expect(open).toHaveBeenCalledTimes(1);
    expect(resolved).toBeUndefined();
    capturedDone!(); await flush(); // the roster closed: the originating menu screen is back and live
    expect(byText("Singleplayer")).toBeDefined();
    expect(byText("Characters")).toBeDefined();
    const a = addToRoster(char("Ann", 11))!; selectRosterCharacter(a.id);
    expect(selectedRosterCharacter()?.id).toBe(a.id);
    byText("Singleplayer").click(); await flush();
    expect(resolved).toMatchObject({ kind: "singleplayer" });
    ui.hide();
  });
});

describe("ADR-852 main.ts open path (source pins)", () => {
  const src = readFileSync(resolve(process.cwd(), "apps/client/src/main.ts"), "utf8");
  const open = src.slice(src.indexOf("function openRosterScreen"), src.indexOf("const playerName"));

  it("openRosterScreen shows the screen without awaiting the renderer build first", () => {
    expect(open.startsWith("function openRosterScreen")).toBe(true); // not async: no build-then-show chain
    expect(open).not.toContain("await isoReady");
    expect(open).not.toContain("ensureWearShards");
    expect(open.indexOf("showCharacterRoster({")).toBeLessThan(open.indexOf(".then(finish"));
  });

  it("readiness rides promises into the screen, and failure surfaces + always finishes", () => {
    expect(open).toContain("catalogReady: rosterCatalogReady()");
    expect(open).toContain("previewReady: rosterPreviewReady()");
    expect(open).toContain("showRenderError");
    expect(open).toContain("const finish = ");
    expect(src).toContain("function rosterCatalogReady()");
    expect(src).toContain("function rosterPreviewReady()");
  });
});
