// @vitest-environment jsdom
/**
 * ADR-853: three slices.
 *  1. Window responsiveness — the Guide's icon scan is cached per document (it used to
 *     re-read every stylesheet rule's cssText on every Guide open), and roster row
 *     previews persist across re-renders instead of being rebuilt per interaction.
 *  2. (Investigation only — see docs/DECISIONS.md ADR-853: the face/body distortion did
 *     not reproduce in the local creator-shot harness; no code change ships for it.)
 *  3. Roster world + stats — entry stamping (mode + seed + level), play-time
 *     accumulation, corruption safety, old-record compatibility, and the row stats line.
 */
import { describe, expect, it } from "vitest";
import type { AppearanceValue, CosmeticCatalogLike, WearableDef } from "@engine/core";
import { randomLook, type StoredCharacter } from "../src/character-creator.js";
import { ROSTER_KEY, addRosterPlayTime, addToRoster, formatPlayTime, loadRoster, recordRosterEntry, updateRosterCharacter } from "../src/character-roster.js";
import { showCharacterRoster } from "../src/character-roster-screen.js";
import { guideIconKeysFromDom, resetGuideIconCacheForTests } from "../src/guide-panel.js";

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
const btn = (action: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;

describe("ADR-853 roster stats (slice 3)", () => {
  it("stamps mode + seed + level at entry for singleplayer and multiplayer, preserving play time", () => {
    const st = new FakeStore();
    const a = addToRoster(char("Ann", 11), st)!;
    expect(recordRosterEntry(a.id, { lastMode: "singleplayer", lastSeed: 424242, level: 3 }, st)).toBe(true);
    expect(loadRoster(st)[0]!.stats).toEqual({ lastMode: "singleplayer", lastSeed: 424242, level: 3, totalPlayMs: 0 });
    expect(addRosterPlayTime(a.id, 90_000, 3, st)).toBe(true);
    // a later multiplayer entry re-stamps mode/seed/level but keeps the accumulated time
    expect(recordRosterEntry(a.id, { lastMode: "multiplayer", lastSeed: 777, level: 4 }, st)).toBe(true);
    expect(loadRoster(st)[0]!.stats).toEqual({ lastMode: "multiplayer", lastSeed: 777, level: 4, totalPlayMs: 90_000 });
    expect(recordRosterEntry("missing", { lastMode: "singleplayer", lastSeed: 1 }, st)).toBe(false);
  });

  it("accumulates play time across flushes and refreshes the level snapshot", () => {
    const st = new FakeStore();
    const a = addToRoster(char("Bo", 22), st)!;
    recordRosterEntry(a.id, { lastMode: "singleplayer", lastSeed: 5 }, st);
    addRosterPlayTime(a.id, 30_000, undefined, st);
    addRosterPlayTime(a.id, 30_500, 7, st);
    const s = loadRoster(st)[0]!.stats!;
    expect(s.totalPlayMs).toBe(60_500);
    expect(s.level).toBe(7); // refreshed by the later flush
    expect(addRosterPlayTime(a.id, 0, undefined, st)).toBe(false); // non-positive deltas are ignored
    expect(addRosterPlayTime(a.id, -5, undefined, st)).toBe(false);
    const b = addToRoster(char("Cy", 33), st)!;
    expect(addRosterPlayTime(b.id, 10_000, undefined, st)).toBe(false); // never entered: no stats record to accumulate onto
    expect(loadRoster(st).find((c) => c.id === b.id)!.stats).toBeUndefined();
  });

  it("old records load unchanged; corrupt stats are dropped, never the character", () => {
    const st = new FakeStore();
    const legacy = { v: 1, id: "old", name: "Old", appearance: look(7), skinScheme: 1 };
    const corrupt = { v: 1, id: "bad", name: "Bad", appearance: look(8), skinScheme: 1, stats: { lastMode: "coop", lastSeed: "x", totalPlayMs: -1 } };
    st.setItem(ROSTER_KEY, JSON.stringify({ v: 1, migrated: true, characters: [legacy, corrupt] }));
    const chars = loadRoster(st);
    expect(chars.map((c) => c.id)).toEqual(["old", "bad"]);
    expect(chars[0]!.stats).toBeUndefined();
    expect(chars[1]!.stats).toBeUndefined();
  });

  it("editing a character keeps its accumulated stats", () => {
    const st = new FakeStore();
    const a = addToRoster(char("Ann", 11), st)!;
    recordRosterEntry(a.id, { lastMode: "multiplayer", lastSeed: 9, level: 2 }, st);
    addRosterPlayTime(a.id, 61_000, 2, st);
    expect(updateRosterCharacter(a.id, char("Ana", 44), st)).toBe(true);
    const after = loadRoster(st)[0]!;
    expect(after.name).toBe("Ana");
    expect(after.stats).toEqual({ lastMode: "multiplayer", lastSeed: 9, level: 2, totalPlayMs: 61_000 });
  });

  it("formats play time compactly", () => {
    expect(formatPlayTime(0)).toBe("0 m");
    expect(formatPlayTime(45 * 60000)).toBe("45 m");
    expect(formatPlayTime(3 * 3600000 + 20 * 60000)).toBe("3 h 20 m");
    expect(formatPlayTime(26 * 3600000 + 5 * 60000)).toBe("26 h 5 m");
  });

  it("rows render the stats line under the name; stat-less characters show the name only", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const played = addToRoster(char("Played", 11), st)!;
    addToRoster(char("Fresh", 22), st);
    recordRosterEntry(played.id, { lastMode: "singleplayer", lastSeed: 424242, level: 3 }, st);
    addRosterPlayTime(played.id, 2 * 3600000 + 15 * 60000, 3, st);
    const p = showCharacterRoster({ root: document.body, catalog: cat, pads: () => [], store: st });
    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-role=roster-row]"));
    expect(rows).toHaveLength(2);
    const statsOf = (row: HTMLElement): string | null => row.querySelector("[data-role=roster-stats]")?.textContent ?? null;
    expect(statsOf(rows.find((r) => r.dataset["id"] === played.id)!)).toBe("Seed 424242 · Singleplayer · Level 3 · 2 h 15 m played");
    expect(statsOf(rows.find((r) => r.dataset["id"] !== played.id)!)).toBeNull();
    btn("roster-back").click(); await p;
  });
});

describe("ADR-853 window responsiveness (slice 1)", () => {
  it("the guide icon scan runs once per document, not on every Guide open", () => {
    const style = document.createElement("style");
    style.textContent = `[data-icon="sword"]{background:red}`;
    document.head.append(style);
    try {
      resetGuideIconCacheForTests(document);
      expect([...guideIconKeysFromDom(document)]).toEqual(["sword"]);
      // a rule landing later is NOT picked up by a second call — the set is the cached one
      const style2 = document.createElement("style");
      style2.textContent = `[data-icon="shield"]{background:blue}`;
      document.head.append(style2);
      expect([...guideIconKeysFromDom(document)]).toEqual(["sword"]);
      resetGuideIconCacheForTests(document);
      expect(new Set(guideIconKeysFromDom(document))).toEqual(new Set(["sword", "shield"]));
      style2.remove();
    } finally { style.remove(); resetGuideIconCacheForTests(document); }
  });

  it("roster row previews persist across re-renders (no rebuild per interaction)", async () => {
    document.body.innerHTML = "";
    const st = new FakeStore();
    const a = addToRoster(char("Ann", 11), st)!;
    const b = addToRoster(char("Bo", 22), st)!;
    const p = showCharacterRoster({ root: document.body, catalog: cat, pads: () => [], store: st });
    const previewOf = (id: string): Element | null =>
      document.querySelector(`[data-role=roster-row][data-id="${id}"] [data-role=roster-preview]`);
    const beforeA = previewOf(a.id), beforeB = previewOf(b.id);
    expect(beforeA).not.toBeNull(); expect(beforeB).not.toBeNull();
    btn(`roster-select-${b.id}`).click(); // a re-render that changes no appearance / art state
    expect(previewOf(a.id)).toBe(beforeA); // identical canvas nodes: nothing was rebuilt
    expect(previewOf(b.id)).toBe(beforeB);
    btn("roster-back").click(); await p;
    expect(document.querySelector("[data-boot=roster]")).toBeNull();
  });
});
