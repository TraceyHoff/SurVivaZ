// @vitest-environment jsdom
/**
 * ADR-851: the main-menu character roster. Store round-trip / cap / corruption, the one-time
 * migration of ADR-114 per-slot characters (deduped), selection wiring (entry applies the
 * selected character through the per-slot store; the menu gates Play on a selection), and
 * the Characters screen itself (list, select, create, edit, delete-with-confirm).
 * ADR-856: create/edit ride the character PICKER (bot-pipeline sets) — the flow tests below
 * were converted from the creator to the picker; the creator component survives only as
 * the ?creator=shot harness, and its one remaining component test is labelled as such.
 */
import { describe, expect, it, vi } from "vitest";
import { SLOT_COUNT, SKIN_TONE_SCHEME, mapLegacySkinTone, type AppearanceValue, type CosmeticCatalogLike, type WearableDef } from "@engine/core";
import { loadCharacter, randomLook, saveCharacter, showCharacterCreator, type StoredCharacter } from "../src/character-creator.js";
import { LAST_ENTRY_KEY, ROSTER_CAP, ROSTER_KEY, ROSTER_SELECTED_KEY, addToRoster, applyRosterCharacterToSlot, loadRoster, removeFromRoster, selectRosterCharacter, selectedRosterCharacter, updateRosterCharacter } from "../src/character-roster.js";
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

/** In-memory Storage with enumeration (the roster migration scans keys). */
class FakeStore {
  private m = new Map<string, string>();
  getItem = (k: string): string | null => this.m.get(k) ?? null;
  setItem = (k: string, v: string): void => void this.m.set(k, String(v));
  removeItem = (k: string): void => void this.m.delete(k);
  key = (i: number): string | null => [...this.m.keys()][i] ?? null;
  get length(): number { return this.m.size; }
}
const flush = async (n = 6): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5)); };

describe("ADR-851 roster store", () => {
  it("round-trips add / load / update / remove with stable ids", () => {
    const st = new FakeStore();
    const a = addToRoster(char("Ann", 11), st)!; const b = addToRoster(char("Bo", 22), st)!;
    expect(a.id).toBeTruthy(); expect(a.id).not.toBe(b.id);
    expect(loadRoster(st).map((c) => c.name)).toEqual(["Ann", "Bo"]);
    expect(updateRosterCharacter(a.id, char("Ana", 33), st)).toBe(true);
    expect(loadRoster(st)[0]).toMatchObject({ id: a.id, name: "Ana" });
    expect(updateRosterCharacter("missing", char("X", 1), st)).toBe(false);
    expect(removeFromRoster(b.id, st)).toBe(true);
    expect(loadRoster(st).map((c) => c.name)).toEqual(["Ana"]);
    expect(removeFromRoster(b.id, st)).toBe(false);
  });

  it("caps the roster at ROSTER_CAP", () => {
    const st = new FakeStore();
    for (let i = 0; i < ROSTER_CAP; i++) expect(addToRoster(char(`C${i}`, i + 1), st)).toBeDefined();
    expect(addToRoster(char("OneTooMany", 99), st)).toBeUndefined();
    expect(loadRoster(st)).toHaveLength(ROSTER_CAP);
  });

  it("corrupt data reads as an empty / partial roster, never a crash", () => {
    const st = new FakeStore();
    st.setItem(ROSTER_KEY, "{not json");
    expect(loadRoster(st)).toEqual([]);
    const good = { v: 1, id: "ok", name: "Ok", appearance: look(7), skinScheme: SKIN_TONE_SCHEME };
    st.setItem(ROSTER_KEY, JSON.stringify({ v: 1, migrated: true, characters: [good, { v: 1, id: "bad", name: "Bad", appearance: { parts: [1, 2] } }, null, "junk"] }));
    expect(loadRoster(st).map((c) => c.id)).toEqual(["ok"]);
    st.setItem(ROSTER_KEY, JSON.stringify({ v: 2, characters: [good] }));
    expect(loadRoster(st)).toEqual([]); // unknown payload version: no characters invented
  });

  it("selection: must exist, survives load, and clears when its entry is deleted", () => {
    const st = new FakeStore();
    expect(selectRosterCharacter("nope", st)).toBe(false);
    const a = addToRoster(char("Ann", 11), st)!;
    expect(selectRosterCharacter(a.id, st)).toBe(true);
    expect(selectedRosterCharacter(st)?.name).toBe("Ann");
    expect(st.getItem(ROSTER_SELECTED_KEY)).toBe(a.id);
    removeFromRoster(a.id, st);
    expect(selectedRosterCharacter(st)).toBeUndefined();
    expect(st.getItem(ROSTER_SELECTED_KEY)).toBeNull();
  });

  it("legacy skin tones in a stored roster are migrated on load (ADR-245 rule)", () => {
    const st = new FakeStore();
    const legacy = { ...look(5), skinTone: 5 };
    st.setItem(ROSTER_KEY, JSON.stringify({ v: 1, migrated: true, characters: [{ v: 1, id: "old", name: "Old", appearance: legacy }] }));
    const [c] = loadRoster(st);
    expect(c?.appearance.skinTone).toBe(mapLegacySkinTone(5));
    expect(c?.skinScheme).toBe(SKIN_TONE_SCHEME);
  });

  it("migration imports per-slot characters once, deduped by name + appearance", () => {
    const st = new FakeStore();
    const a = char("Ann", 11), b = char("Bo", 22);
    saveCharacter("singleplayer", "1", a, st); saveCharacter("hosted", "1", a, st); // same character in two slots
    saveCharacter("remote", "1", b, st);
    st.setItem(ROSTER_SELECTED_KEY, "not-a-character"); // selection key must not be imported as a character
    const roster = loadRoster(st);
    expect(roster.map((c) => c.name).sort()).toEqual(["Ann", "Bo"]);
    expect(roster.every((c) => c.id && c.id !== "not-a-character")).toBe(true);
    saveCharacter("singleplayer", "2", char("Late", 44), st); // a per-slot character appearing after migration
    expect(loadRoster(st)).toHaveLength(2); // is NOT imported: the migration ran once
  });

  it("entry application writes the selected character through the per-slot store", () => {
    const st = new FakeStore();
    const a = addToRoster(char("Ann", 11), st)!;
    selectRosterCharacter(a.id, st);
    const applied = applyRosterCharacterToSlot("singleplayer", "1", selectedRosterCharacter(st)!, st);
    expect(applied.name).toBe("Ann");
    expect("id" in applied).toBe(false); // the slot store never carried a roster id
    expect(loadCharacter("singleplayer", "1", st)?.name).toBe("Ann");
    expect(loadCharacter("singleplayer", "1", st)?.appearance).toEqual(a.appearance);
    expect(loadCharacter("hosted", "1", st)).toBeUndefined();
    expect(st.getItem(LAST_ENTRY_KEY)).toBe(a.id);
  });
});

describe("creator component (ADR-851 roster mode; harness-only since ADR-856)", () => {
  it("the confirm button names the roster save; the default stays 'Enter world'", async () => {
    document.body.innerHTML = "";
    const p = showCharacterCreator({ root: document.body, catalog: cat, confirmLabel: "Save character", pads: () => [] });
    const done = document.querySelector<HTMLButtonElement>('[data-action="creator-done"]')!;
    expect(done.textContent).toBe("Save character");
    const inp = document.querySelector<HTMLInputElement>("[data-role=creator-name]")!; inp.value = "Zed"; inp.dispatchEvent(new Event("input"));
    done.click(); expect((await p)?.name).toBe("Zed");
    const p2 = showCharacterCreator({ root: document.body, catalog: cat, pads: () => [] });
    expect(document.querySelector('[data-action="creator-done"]')!.textContent).toBe("Enter world");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await p2;
  });
});

describe("ADR-851 Characters screen", () => {
  const openScreen = (st: FakeStore, editId?: string) => showCharacterRoster({ root: document.body, catalog: cat, pads: () => [], store: st, ...(editId ? { editId } : {}) });
  const rows = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>("[data-role=roster-row]"));
  const btn = (action: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;

  it("lists, selects, creates (selected at once), edits and deletes with a confirm", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const a = addToRoster(char("Ann", 11), st)!; const b = addToRoster(char("Bo", 22), st)!;
    selectRosterCharacter(a.id, st);
    const p = openScreen(st);
    expect(rows()).toHaveLength(2);
    expect(document.querySelector<HTMLElement>("[data-role=roster-selected]")?.closest<HTMLElement>("[data-role=roster-row]")?.dataset["id"]).toBe(a.id);
    btn(`roster-select-${b.id}`).click();
    expect(selectedRosterCharacter(st)?.id).toBe(b.id);
    // create (ADR-856): the picker opens; choosing a card + a name + Save returns to the
    // list with the new character selected. The creator never appears in player flows.
    btn("roster-new").click(); await flush();
    expect(document.querySelector("[data-boot=picker]")).not.toBeNull();
    expect(document.querySelector("[data-boot=creator]")).toBeNull();
    expect(document.querySelectorAll("[data-role=picker-card]")).toHaveLength(6); // ADR-857: the picker deals six
    btn("picker-choose-1").click();
    const inp = document.querySelector<HTMLInputElement>("[data-role=picker-name]")!; inp.value = "Cid";
    btn("picker-save").click(); await flush();
    expect(document.querySelector("[data-boot=picker]")).toBeNull();
    expect(rows()).toHaveLength(3);
    expect(selectedRosterCharacter(st)?.name).toBe("Cid");
    // edit (ADR-856 change-look): rename Ann via the prefilled name field; the id is kept
    btn(`roster-edit-${a.id}`).click(); await flush();
    expect(document.querySelector("[data-boot=picker] h2")!.textContent).toBe("Change look");
    const inp2 = document.querySelector<HTMLInputElement>("[data-role=picker-name]")!; expect(inp2.value).toBe("Ann"); inp2.value = "Ana";
    btn("picker-choose-0").click();
    btn("picker-save").click(); await flush();
    expect(loadRoster(st).find((c) => c.id === a.id)?.name).toBe("Ana");
    // delete: two-step — first click asks, confirm removes
    btn(`roster-delete-${b.id}`).click();
    expect(rows()).toHaveLength(3);
    btn(`roster-confirm-delete-${b.id}`).click();
    expect(loadRoster(st).map((c) => c.name)).toEqual(["Ana", "Cid"]);
    btn("roster-back").click(); await p;
    expect(document.querySelector("[data-boot=roster]")).toBeNull();
  });

  it("editId opens change-look in the picker for that character (in-game Edit character)", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const a = addToRoster(char("Ann", 11), st)!;
    const p = openScreen(st, a.id);
    await flush();
    expect(document.querySelector("[data-boot=picker]")).not.toBeNull();
    expect(document.querySelector("[data-boot=creator]")).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await flush();
    expect(document.querySelector("[data-boot=picker]")).toBeNull();
    expect(document.querySelector("[data-boot=roster]")).not.toBeNull(); // back on the list, not closed
    btn("roster-back").click(); await p;
  });

  it("an empty roster says so and still offers New character", async () => {
    document.body.innerHTML = "";
    const p = openScreen(new FakeStore());
    expect(document.querySelector("[data-role=roster-empty]")?.textContent).toMatch(/No characters yet/);
    expect(btn("roster-new").disabled).toBe(false);
    btn("roster-back").click(); await p;
  });
});

describe("ADR-851 menu gating", () => {
  it("Play routes to Characters with no selection; with a selection it enters; the Characters button opens the screen", async () => {
    document.body.innerHTML = ""; localStorage.clear();
    const open = vi.fn((_done: () => void, _editId?: string) => undefined);
    const ui = new BootUI("/");
    let resolved: unknown;
    const choice = ui.menu({ hostedStatic: false, defaultUrl: "ws://127.0.0.1:7777", characters: { open } });
    void choice.then((c) => { resolved = c; });
    const byText = (t: string): HTMLButtonElement => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === t)!;
    expect(byText("Characters")).toBeDefined();
    byText("Singleplayer").click(); await flush();
    expect(open).toHaveBeenCalledTimes(1); // routed to Characters first…
    expect(resolved).toBeUndefined(); // …and no game was entered
    byText("Characters").click(); await flush();
    expect(open).toHaveBeenCalledTimes(2);
    const a = addToRoster(char("Ann", 11))!; selectRosterCharacter(a.id);
    byText("Singleplayer").click(); await flush();
    expect(resolved).toMatchObject({ kind: "singleplayer" });
    ui.hide();
  });

  it("without the characters wiring the menu is the legacy one (no Characters button, no gate)", async () => {
    document.body.innerHTML = ""; localStorage.clear();
    const ui = new BootUI("/");
    let resolved: unknown;
    const choice = ui.menu({ hostedStatic: false, defaultUrl: "ws://127.0.0.1:7777" });
    void choice.then((c) => { resolved = c; });
    const byText = (t: string): HTMLButtonElement | undefined => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === t);
    expect(byText("Characters")).toBeUndefined();
    byText("Singleplayer")!.click(); await flush();
    expect(resolved).toMatchObject({ kind: "singleplayer" });
    ui.hide();
  });
});
