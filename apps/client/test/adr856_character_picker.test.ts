// @vitest-environment jsdom
/**
 * ADR-856: the character picker replaces the creator in player flows. Sets of twelve are
 * rolled by the BOT pipeline (core randomAppearance — the function the server rolls AI
 * humans with), six male + six female with the sex fixed per slot; a card rerolls alone
 * (sex preserved) or the whole set rerolls at once; picking a card + a name saves through
 * the roster (selected at once, cap enforced by the store); roster Edit is change-look
 * via the same picker (name kept, stats kept). Parity with the server pipeline is pinned
 * by goldens (the same function object — see the server adr856 suite — and fixed outputs
 * for fixed roll streams).
 */
import { describe, expect, it } from "vitest";
import { BODY_TYPES, botAppearance, randomAppearance, validateAppearance, type AppearanceValue, type CosmeticCatalogLike, type WearableDef } from "@engine/core";
import { seededRandom } from "../src/character-creator.js";
import { PICKER_SET_SIZE, PICKER_SLOT_BODIES, rerollPickerSlot, rollPickerSet, showCharacterPicker } from "../src/character-picker.js";
import { addToRoster, loadRoster, recordRosterEntry, selectRosterCharacter, selectedRosterCharacter } from "../src/character-roster.js";
import { showCharacterRoster } from "../src/character-roster-screen.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const W = (id: number, key: string, slot: WearableDef["slot"], tags: string[] = [], bodies: string[] = ["male", "female"]): WearableDef =>
  ({ id, key, slot, bodies: Object.fromEntries(bodies.map((b) => [b, { sprite: 1, anim: "idle" }])), hidesSlots: [], hatHair: false, unlockTags: tags, layer: 0, z: 0, tintChannels: 1 }) as unknown as WearableDef;
const parts = [W(1, "hair_short", "hair"), W(2, "hair_long", "hair", [], ["female"]), W(3, "face_beard", "face", [], ["male"]), W(4, "top_tee", "top"), W(5, "top_gold", "top", ["vip"]), W(6, "bottom_jeans", "bottom"), W(7, "shoes_boots", "shoes"), W(8, "eyes_round", "eyes")];
const C = (n: number) => Array.from({ length: n }, (_, i) => ({ index: i, key: `c${i}`, color: 0x102030 * (i + 1) }));
const cat: CosmeticCatalogLike = { wearable: (id) => parts.find((p) => p.id === id), bodySprite: () => ({ sprite: 1, anim: "idle" }), skinTones: C(6), hairColors: C(5), clothingColors: C(8), defaults: { top: 4, bottom: 6, shoes: 7, eyes: 8 } };

class FakeStore {
  private m = new Map<string, string>();
  getItem = (k: string): string | null => this.m.get(k) ?? null;
  setItem = (k: string, v: string): void => void this.m.set(k, String(v));
  removeItem = (k: string): void => void this.m.delete(k);
  key = (i: number): string | null => [...this.m.keys()][i] ?? null;
  get length(): number { return this.m.size; }
}
const flush = async (n = 6): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5)); };
const btn = (action: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
const cards = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>("[data-role=picker-card]"));
const nameIn = (): HTMLInputElement => document.querySelector<HTMLInputElement>("[data-role=picker-name]")!;
const setName = (v: string): void => { nameIn().value = v; nameIn().dispatchEvent(new Event("input")); };
const NO_UNLOCKS: ReadonlySet<string> = new Set();

describe("ADR-856 picker generation (bot pipeline)", () => {
  it("rolls twelve: six male then six female, every look valid with no unlocks", () => {
    const set = rollPickerSet(cat, seededRandom(11));
    expect(set).toHaveLength(PICKER_SET_SIZE);
    expect(PICKER_SLOT_BODIES).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
    expect(set.map((a) => a.bodyType)).toEqual([...PICKER_SLOT_BODIES]);
    expect(set.filter((a) => BODY_TYPES[a.bodyType] === "male")).toHaveLength(6);
    expect(set.filter((a) => BODY_TYPES[a.bodyType] === "female")).toHaveLength(6);
    // The server's appearance validation (reject mode, a fresh player's empty unlock set —
    // the core of gameplay's checkAppearance) accepts every generated look as-is.
    for (const a of set) expect(validateAppearance(cat, a, { mode: "reject", unlocked: NO_UNLOCKS }).value).toEqual(a);
    // Clothing slots stay empty (ADR-269: a generated survivor starts undressed, like a bot spawn).
    for (const a of set) expect([a.parts[1], a.parts[2], a.parts[3], a.parts[4], a.parts[5], a.parts[8]]).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("is deterministic for a pinned stream (the set IS rollPickerSet over core randomAppearance)", () => {
    expect(rollPickerSet(cat, seededRandom(11))).toEqual(rollPickerSet(cat, seededRandom(11)));
    expect(rollPickerSet(cat, seededRandom(11))[0]).toEqual({ bodyType: 0, skinTone: 3, parts: [1, 0, 0, 0, 0, 0, 0, 8, 0], primary: [2, 6, 0, 3, 3, 1, 1, 4, 4], secondary: [2, 4, 4, 3, 5, 1, 1, 1, 4] });
  });

  it("golden: the shared pipeline's outputs are pinned (bot + pinned-body rolls)", () => {
    // If these move, the bot pipeline changed — the picker and the server's AI humans
    // would BOTH change with it (one implementation in core), which is the point of the pin.
    expect(botAppearance(cat, "picker-parity")).toEqual({ bodyType: 0, skinTone: 3, parts: [1, 0, 0, 0, 0, 0, 3, 8, 0], primary: [4, 1, 0, 4, 2, 4, 4, 6, 2], secondary: [4, 0, 7, 4, 6, 6, 4, 7, 1] });
    expect(randomAppearance(cat, seededRandom(7))).toEqual({ bodyType: 0, skinTone: 0, parts: [1, 0, 0, 0, 0, 0, 3, 8, 0], primary: [3, 4, 3, 5, 6, 2, 4, 7, 1], secondary: [3, 3, 1, 2, 4, 2, 4, 1, 1] });
    // A pinned body consumes the same stream: pinning male on a stream whose body draw
    // lands male reproduces the unpinned roll exactly; pinning female keeps every
    // non-body roll in place (same skin tone / colour stream, female-compatible parts).
    expect(randomAppearance(cat, seededRandom(7), 0)).toEqual(randomAppearance(cat, seededRandom(7)));
    const f = randomAppearance(cat, seededRandom(7), 1);
    expect(f.bodyType).toBe(1);
    expect(f.skinTone).toBe(0);
    expect(f.primary).toEqual([3, 4, 3, 5, 6, 2, 2, 7, 7]);
  });

  it("per-slot reroll replaces only that slot and keeps its sex", () => {
    const set = rollPickerSet(cat, seededRandom(11));
    const next = rerollPickerSlot(cat, set, 8, seededRandom(99));
    expect(next).toHaveLength(12);
    expect(next[8]).not.toEqual(set[8]);
    expect(next[8]!.bodyType).toBe(1); // slot 8 is a female slot and stays one
    for (let i = 0; i < 12; i++) if (i !== 8) expect(next[i]).toEqual(set[i]);
    expect(set[8]).not.toBe(next[8]); // the input set is not mutated
    const m = rerollPickerSlot(cat, set, 0, seededRandom(3));
    expect(m[0]!.bodyType).toBe(0);
  });
});

describe("ADR-856 picker screen", () => {
  it("shows twelve cards (6 Male / 6 Female); whole-set reroll deals a fresh set", async () => {
    document.body.innerHTML = "";
    const replay = seededRandom(11);
    const first = rollPickerSet(cat, replay); const second = rollPickerSet(cat, replay);
    const p = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(11) });
    expect(cards()).toHaveLength(12);
    expect(cards().map((c) => c.dataset["body"])).toEqual(["male", "male", "male", "male", "male", "male", "female", "female", "female", "female", "female", "female"]);
    expect(Array.from(document.querySelectorAll("[data-role=picker-sex]")).map((s) => s.textContent)).toEqual(["Male", "Male", "Male", "Male", "Male", "Male", "Female", "Female", "Female", "Female", "Female", "Female"]);
    btn("picker-reroll-all").click();
    expect(cards()).toHaveLength(12);
    // Save slot 0 of the new set: it must be the replayed second set's first look.
    btn("picker-choose-0").click(); setName("Rerolled");
    btn("picker-save").click();
    expect((await p)?.appearance).toEqual(second[0]);
    expect(first[0]).not.toEqual(second[0]);
  });

  it("a card's own Reroll re-rolls only that card (stream replay proves the other eleven)", async () => {
    document.body.innerHTML = "";
    const replay = seededRandom(11);
    const first = rollPickerSet(cat, replay); const after = rerollPickerSlot(cat, first, 8, replay);
    const p = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(11) });
    btn("picker-reroll-8").click();
    btn("picker-choose-8").click(); setName("Slot Eight");
    btn("picker-save").click();
    const saved = await p;
    expect(saved?.appearance).toEqual(after[8]);
    expect(saved?.appearance.bodyType).toBe(1);
    expect(after[8]).not.toEqual(first[8]);
  });

  it("Save demands a chosen card and a name, in that order; Back saves nothing", async () => {
    document.body.innerHTML = "";
    let resolved: unknown = "pending";
    const p = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(4) });
    void p.then((v) => { resolved = v; });
    btn("picker-save").click(); await flush();
    expect(document.querySelector("[data-role=picker-msg]")?.textContent).toMatch(/Pick a character first/);
    expect(resolved).toBe("pending");
    btn("picker-choose-3").click(); btn("picker-save").click(); await flush();
    expect(document.querySelector("[data-role=picker-msg]")?.textContent).toMatch(/Pick a name/);
    expect(resolved).toBe("pending");
    setName("  Dee  "); btn("picker-save").click();
    expect((await p)?.name).toBe("Dee"); // cleanName trims, as the creator's rule did
    const p2 = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(4) });
    btn("picker-back").click();
    expect(await p2).toBeUndefined();
  });

  it("opens at once with no catalog and rolls the set when the catalog lands (ADR-852 stall rule)", async () => {
    document.body.innerHTML = "";
    let land!: (c: CosmeticCatalogLike | undefined) => void;
    const ready = new Promise<CosmeticCatalogLike | undefined>((r) => { land = r; });
    const p = showCharacterPicker({ root: document.body, catalog: undefined, catalogReady: ready, pads: () => [], rnd: seededRandom(11) });
    expect(document.querySelector("[data-boot=picker]")).not.toBeNull(); // the screen is up NOW
    expect(document.querySelector("[data-role=picker-loading]")?.textContent).toMatch(/Loading character art/);
    expect(cards()).toHaveLength(0);
    land(cat); await flush();
    expect(cards()).toHaveLength(12);
    btn("picker-back").click(); await p;
  });

  it("art resolving empty or rejecting: the picker says so, and Back still closes it", async () => {
    document.body.innerHTML = "";
    const p = showCharacterPicker({ root: document.body, catalog: undefined, catalogReady: Promise.resolve(undefined), pads: () => [], rnd: seededRandom(11) });
    await flush();
    expect(document.querySelector("[data-role=picker-loading]")?.textContent).toMatch(/couldn't load/);
    btn("picker-back").click(); expect(await p).toBeUndefined();
    document.body.innerHTML = "";
    const p2 = showCharacterPicker({ root: document.body, catalog: undefined, catalogReady: Promise.reject(new Error("net down")), pads: () => [], rnd: seededRandom(11) });
    await flush();
    expect(document.querySelector("[data-role=picker-loading]")?.textContent).toMatch(/couldn't load/);
    btn("picker-back").click(); expect(await p2).toBeUndefined();
  });
});

describe("ADR-856 roster flows ride the picker", () => {
  const openScreen = (st: FakeStore, extra: object = {}) => showCharacterRoster({ root: document.body, catalog: cat, pads: () => [], store: st, rnd: seededRandom(11), ...extra });
  const rows = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>("[data-role=roster-row]"));

  it("New: pick + name + save adds the character and selects it at once", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const p = openScreen(st);
    btn("roster-new").click(); await flush();
    expect(document.querySelector("[data-boot=picker]")).not.toBeNull();
    expect(document.querySelector("[data-boot=creator]")).toBeNull(); // the creator is gone from player flows
    expect(cards()).toHaveLength(12);
    btn("picker-choose-2").click(); setName("Pip"); btn("picker-save").click(); await flush();
    expect(document.querySelector("[data-boot=picker]")).toBeNull();
    expect(rows()).toHaveLength(1);
    const saved = selectedRosterCharacter(st);
    expect(saved?.name).toBe("Pip");
    expect(saved?.appearance).toEqual(rollPickerSet(cat, seededRandom(11))[2]);
    btn("roster-back").click(); await p;
  });

  it("an unsaved set is ephemeral: backing out of the picker adds nobody", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const p = openScreen(st);
    btn("roster-new").click(); await flush();
    btn("picker-reroll-all").click(); btn("picker-choose-0").click(); setName("Ghost");
    btn("picker-back").click(); await flush();
    expect(loadRoster(st)).toEqual([]);
    btn("roster-back").click(); await p;
  });

  it("Edit is change-look: the name is kept (prefilled), the picked look replaces the old, stats survive", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const before = rollPickerSet(cat, seededRandom(23))[4]!;
    const a = addToRoster({ v: 1, name: "Ann", appearance: before }, st)!;
    recordRosterEntry(a.id, { lastMode: "singleplayer", lastSeed: 42, level: 3 }, st);
    const p = openScreen(st);
    btn(`roster-edit-${a.id}`).click(); await flush();
    expect(document.querySelector("[data-boot=picker] h2")!.textContent).toBe("Change look");
    expect(nameIn().value).toBe("Ann"); // name kept: prefilled, untouched by the flow
    btn("picker-choose-2").click(); btn("picker-save").click(); await flush();
    const after = loadRoster(st).find((c) => c.id === a.id)!;
    expect(after.name).toBe("Ann");
    expect(after.appearance).toEqual(rollPickerSet(cat, seededRandom(11))[2]);
    expect(after.appearance).not.toEqual(before);
    expect(after.stats).toMatchObject({ lastSeed: 42, level: 3 }); // ADR-853 stats survive a look change
    btn("roster-back").click(); await p;
  });

  it("editId (in-game Edit character) opens change-look in the picker, and Esc returns to the list", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const a = addToRoster({ v: 1, name: "Ann", appearance: rollPickerSet(cat, seededRandom(23))[0]! }, st)!;
    const p = openScreen(st, { editId: a.id });
    await flush();
    expect(document.querySelector("[data-boot=picker]")).not.toBeNull();
    expect(document.querySelector("[data-boot=creator]")).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await flush();
    expect(document.querySelector("[data-boot=picker]")).toBeNull();
    expect(document.querySelector("[data-boot=roster]")).not.toBeNull();
    btn("roster-back").click(); await p;
  });
});
