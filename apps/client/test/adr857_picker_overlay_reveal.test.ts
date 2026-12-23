// @vitest-environment jsdom
/**
 * ADR-857 client pins:
 *  - the picker's Map Loading-style overlay holds the grid until every portrait has
 *    RENDERED (sprite paint, or the sketch when the sketch is the final state), lifts on
 *    art failure so the failure text shows, and never re-covers after a reroll;
 *  - compact phone sizing (pickerCompactViewport + the screen's shrunken cards/buttons);
 *  - the world map's explored memory is fed through the 5x5 reveal gate (noteAround).
 *    The gate is pinned at the store level, like ADR-689's own tests: jsdom has no 2D
 *    canvas, so world-map draw() returns before its noting call in this harness.
 */
import { describe, expect, it } from "vitest";
import type { CosmeticCatalogLike, WearableDef } from "@engine/core";
import { seededRandom } from "../src/character-creator.js";
import { pickerCompactViewport, showCharacterPicker } from "../src/character-picker.js";
import { EXPLORED_REVEAL_RADIUS, ExploredStore, type ChunkLike } from "../src/explored-map.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const W = (id: number, key: string, slot: WearableDef["slot"], tags: string[] = [], bodies: string[] = ["male", "female"]): WearableDef =>
  ({ id, key, slot, bodies: Object.fromEntries(bodies.map((b) => [b, { sprite: 1, anim: "idle" }])), hidesSlots: [], hatHair: false, unlockTags: tags, layer: 0, z: 0, tintChannels: 1 }) as unknown as WearableDef;
const parts = [W(1, "hair_short", "hair"), W(2, "hair_long", "hair", [], ["female"]), W(3, "face_beard", "face", [], ["male"]), W(4, "top_tee", "top"), W(5, "top_gold", "top", ["vip"]), W(6, "bottom_jeans", "bottom"), W(7, "shoes_boots", "shoes"), W(8, "eyes_round", "eyes")];
const C = (n: number) => Array.from({ length: n }, (_, i) => ({ index: i, key: `c${i}`, color: 0x102030 * (i + 1) }));
const cat: CosmeticCatalogLike = { wearable: (id) => parts.find((p) => p.id === id), bodySprite: () => ({ sprite: 1, anim: "idle" }), skinTones: C(6), hairColors: C(5), clothingColors: C(8), defaults: { top: 4, bottom: 6, shoes: 7, eyes: 8 } };

const flush = async (n = 6): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5)); };
const btn = (action: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
const cards = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>("[data-role=picker-card]"));
const overlay = (): HTMLElement | null => document.querySelector<HTMLElement>("[data-role=picker-loading-overlay]");

describe("ADR-857 picker loading overlay", () => {
  it("mirrors the world-gen Map Loading structure and covers the grid while the catalog is in flight", async () => {
    document.body.innerHTML = "";
    let land!: (c: CosmeticCatalogLike | undefined) => void;
    const ready = new Promise<CosmeticCatalogLike | undefined>((r) => { land = r; });
    const p = showCharacterPicker({ root: document.body, catalog: undefined, catalogReady: ready, pads: () => [], rnd: seededRandom(11) });
    const ov = overlay()!;
    expect(ov).not.toBeNull();
    expect(ov.className).toContain("map-loading"); // the world-generation screen's overlay class (menu.ts .map-loading)
    expect(ov.querySelector(".ml-label")?.textContent).toBe("Loading portraits…");
    expect(ov.querySelectorAll(".ml-dots span")).toHaveLength(3);
    expect(ov.hidden).toBe(false);
    expect(document.querySelector("[data-role=picker-grid]")?.getAttribute("aria-busy")).toBe("true");
    land(cat); await flush();
    expect(cards()).toHaveLength(6);
    expect(overlay()!.hidden).toBe(true); // sketches painted: the set is revealed
    expect(document.querySelector("[data-role=picker-grid]")?.getAttribute("aria-busy")).toBe("false");
    btn("picker-back").click(); await p;
  });

  it("holds while a preview upgrade is in flight (sketches are not final), lifts when it settles empty", async () => {
    document.body.innerHTML = "";
    let settle!: (v: undefined) => void;
    const previewReady = new Promise<undefined>((r) => { settle = r; });
    const p = showCharacterPicker({ root: document.body, catalog: cat, previewReady: previewReady as never, pads: () => [], rnd: seededRandom(11) });
    await flush();
    expect(cards()).toHaveLength(6); // sketches are up underneath…
    expect(overlay()!.hidden).toBe(false); // …but the sprite form is still coming, so the overlay holds
    settle(undefined); await flush();
    expect(overlay()!.hidden).toBe(true); // settled empty: the sketches ARE the final state
    btn("picker-back").click(); await p;
  });

  it("lifts when the preview promise rejects, and when the catalog fails (the failure text must show)", async () => {
    document.body.innerHTML = "";
    const p = showCharacterPicker({ root: document.body, catalog: cat, previewReady: Promise.reject(new Error("renderer down")) as never, pads: () => [], rnd: seededRandom(11) });
    await flush();
    expect(overlay()!.hidden).toBe(true);
    btn("picker-back").click(); await p;
    document.body.innerHTML = "";
    const p2 = showCharacterPicker({ root: document.body, catalog: undefined, catalogReady: Promise.resolve(undefined), pads: () => [], rnd: seededRandom(11) });
    await flush();
    expect(overlay()!.hidden).toBe(true);
    expect(document.querySelector("[data-role=picker-loading]")?.textContent).toMatch(/couldn't load/);
    btn("picker-back").click(); await p2;
  });

  it("never re-covers after the reveal: a reroll repaints in place, and Back works under the overlay", async () => {
    document.body.innerHTML = "";
    let land!: (c: CosmeticCatalogLike | undefined) => void;
    const ready = new Promise<CosmeticCatalogLike | undefined>((r) => { land = r; });
    const p = showCharacterPicker({ root: document.body, catalog: undefined, catalogReady: ready, pads: () => [], rnd: seededRandom(11) });
    expect(overlay()!.hidden).toBe(false);
    btn("picker-back").click(); // the footer is NOT under the overlay: Back closes mid-load
    expect(await p).toBeUndefined();
    document.body.innerHTML = "";
    const p2 = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(11) });
    await flush();
    expect(overlay()!.hidden).toBe(true);
    btn("picker-reroll-all").click(); await flush();
    expect(cards()).toHaveLength(6);
    expect(overlay()!.hidden).toBe(true); // no second cover for the rerolled set
    btn("picker-back").click(); await p2;
  });
});

describe("ADR-857 compact phone sizing", () => {
  it("pickerCompactViewport: the media query, the small-dimension test, and desktop/Xbox negatives", () => {
    const win = (w: number, h: number, mq: boolean) => ({ innerWidth: w, innerHeight: h, matchMedia: () => ({ matches: mq }) }) as unknown as Window;
    expect(pickerCompactViewport(win(390, 844, true))).toBe(true); // portrait phone, media query hits
    expect(pickerCompactViewport(win(844, 390, false))).toBe(true); // landscape phone: the small dimension rules
    expect(pickerCompactViewport(win(1920, 1080, false))).toBe(false); // Xbox on a TV
    expect(pickerCompactViewport(win(1440, 900, false))).toBe(false); // desktop
    expect(pickerCompactViewport(undefined)).toBe(false);
    expect(pickerCompactViewport(null)).toBe(false);
  });

  it("the screen shrinks cards and buttons on a phone-width viewport, and not otherwise", async () => {
    document.body.innerHTML = "";
    const p = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(11) });
    await flush();
    expect(document.querySelector<HTMLElement>("[data-boot=picker]")?.dataset["compact"]).toBeUndefined(); // jsdom is 1024x768
    expect(btn("picker-save").style.minHeight).toBe("44px");
    expect(cards()[0]!.style.width).toBe("104px");
    btn("picker-back").click(); await p;
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("max-width"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      document.body.innerHTML = "";
      const p2 = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(11) });
      await flush();
      expect(document.querySelector<HTMLElement>("[data-boot=picker]")?.dataset["compact"]).toBe("1");
      expect(btn("picker-save").style.minHeight).toBe("34px");
      expect(btn("picker-reroll-0").style.minHeight).toBe("34px");
      expect(cards()[0]!.style.width).toBe("88px");
      btn("picker-back").click(); await p2;
    } finally { window.matchMedia = real; }
  });
});

describe("ADR-857 explored reveal gate (5x5)", () => {
  const chunkAt = (cx: number, cy: number, version = 1): ChunkLike => ({ key: `${cx},${cy}`, version, get: () => 3 });
  it("chunks within Chebyshev 2 of the player are noted; distance 3+ is not", () => {
    localStorage.clear();
    const store = ExploredStore.load(857);
    expect(EXPLORED_REVEAL_RADIUS).toBe(2);
    // player chunk (10, -5): the whole 5x5 around it is in range, diagonals included
    for (const [cx, cy] of [[10, -5], [8, -7], [12, -3], [10, -3], [8, -5], [12, -7]] as const)
      expect(store.noteAround(chunkAt(cx, cy), 10, -5), `${cx},${cy}`).toBe(true);
    expect(store.chunks.size).toBe(6);
    expect(store.coversTile(10 * 32 + 1, -5 * 32 + 1)).toBe(true);
    // distance 3 on any axis (or both) is outside the reveal area: not noted, not remembered
    for (const [cx, cy] of [[13, -5], [7, -5], [10, -2], [10, -8], [13, -2], [7, -8]] as const)
      expect(store.noteAround(chunkAt(cx, cy), 10, -5), `${cx},${cy}`).toBe(false);
    expect(store.chunks.size).toBe(6);
    expect(store.get(13, -5)).toBeUndefined();
    // a version bump inside the radius still re-notes (ADR-689 honesty), outside it does not
    expect(store.noteAround(chunkAt(10, -5, 2), 10, -5)).toBe(true);
    expect(store.noteAround(chunkAt(13, -5, 2), 10, -5)).toBe(false);
  });

  it("memory saved before the gate exists is kept whole — the gate never un-reveals", () => {
    localStorage.clear();
    const store = ExploredStore.load(857);
    expect(store.note(chunkAt(40, 40))).toBe(true); // an old, wide-reveal memory (pre-857 save)
    expect(store.noteAround(chunkAt(41, 40), 0, 0)).toBe(false); // far chunks no longer feed in…
    expect(store.get(40, 40)).toBeDefined(); // …but what was already remembered stays
    store.save();
    expect(ExploredStore.load(857).get(40, 40)).toBeDefined();
  });
});
