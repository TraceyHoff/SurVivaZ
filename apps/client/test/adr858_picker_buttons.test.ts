// @vitest-environment jsdom
/**
 * ADR-858: the picker card's buttons live ON the card — Choose at the top centre,
 * Reroll at the bottom centre. The ADR-856/857 layout put both in a row under the
 * card that was wider than the card itself; on the user's phone each card's Reroll
 * ended up half-buried under the next card's Choose (device screenshot,
 * 2026-12-23). These pins are structural (jsdom has no layout): both buttons are
 * direct children of the card, Choose is its first element child and Reroll its
 * last, the portrait and sex label sit between them, and the grid's focus order
 * stays Choose → Reroll per card.
 */
import { describe, expect, it } from "vitest";
import type { CosmeticCatalogLike, WearableDef } from "@engine/core";
import { seededRandom } from "../src/character-creator.js";
import { showCharacterPicker } from "../src/character-picker.js";

(globalThis as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const W = (id: number, key: string, slot: WearableDef["slot"], tags: string[] = [], bodies: string[] = ["male", "female"]): WearableDef =>
  ({ id, key, slot, bodies: Object.fromEntries(bodies.map((b) => [b, { sprite: 1, anim: "idle" }])), hidesSlots: [], hatHair: false, unlockTags: tags, layer: 0, z: 0, tintChannels: 1 }) as unknown as WearableDef;
const parts = [W(1, "hair_short", "hair"), W(2, "hair_long", "hair", [], ["female"]), W(3, "face_beard", "face", [], ["male"]), W(4, "top_tee", "top"), W(5, "top_gold", "top", ["vip"]), W(6, "bottom_jeans", "bottom"), W(7, "shoes_boots", "shoes"), W(8, "eyes_round", "eyes")];
const C = (n: number) => Array.from({ length: n }, (_, i) => ({ index: i, key: `c${i}`, color: 0x102030 * (i + 1) }));
const cat: CosmeticCatalogLike = { wearable: (id) => parts.find((p) => p.id === id), bodySprite: () => ({ sprite: 1, anim: "idle" }), skinTones: C(6), hairColors: C(5), clothingColors: C(8), defaults: { top: 4, bottom: 6, shoes: 7, eyes: 8 } };

const btn = (action: string): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
const cards = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>("[data-role=picker-card]"));
const flush = async (n = 6): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5)); };

describe("ADR-858 picker card buttons (on the card: Choose top, Reroll bottom)", () => {
  it("every card carries Choose as its first child and Reroll as its last, with portrait + sex between", async () => {
    document.body.innerHTML = "";
    const p = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(11) });
    await flush();
    expect(cards()).toHaveLength(6);
    cards().forEach((card, i) => {
      const kids = Array.from(card.children) as HTMLElement[];
      expect(kids.length, `card ${i}`).toBe(4); // Choose, preview, sex, Reroll — no button row
      const first = kids[0] as HTMLButtonElement, last = kids[kids.length - 1] as HTMLButtonElement;
      expect(first.dataset["action"], `card ${i}`).toBe(`picker-choose-${i}`);
      expect(first.dataset["cardPos"], `card ${i}`).toBe("top");
      expect(first.textContent, `card ${i}`).toBe("Choose");
      expect(last.dataset["action"], `card ${i}`).toBe(`picker-reroll-${i}`);
      expect(last.dataset["cardPos"], `card ${i}`).toBe("bottom");
      expect(last.textContent, `card ${i}`).toBe("Reroll");
      // Both buttons are direct children of the card (nothing wraps or overflows them),
      // and the middle children are the portrait mount and the sex label, in that order.
      expect(first.parentElement).toBe(card);
      expect(last.parentElement).toBe(card);
      expect(card.querySelectorAll(":scope > button")).toHaveLength(2);
      expect(kids[1]!.querySelector("[data-role=picker-preview]"), `card ${i}`).not.toBeNull();
      expect(kids[2]!.dataset["role"], `card ${i}`).toBe("picker-sex");
    });
    btn("picker-back").click(); await p;
  });

  it("focus order through the grid stays Choose → Reroll per card", async () => {
    document.body.innerHTML = "";
    const p = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(11) });
    await flush();
    const order = Array.from(document.querySelectorAll<HTMLElement>("[data-role=picker-grid] button")).map((b) => b.dataset["action"]);
    expect(order).toEqual([0, 1, 2, 3, 4, 5].flatMap((i) => [`picker-choose-${i}`, `picker-reroll-${i}`]));
    btn("picker-back").click(); await p;
  });

  it("the selected card reads Chosen at the top; a reroll keeps the placement", async () => {
    document.body.innerHTML = "";
    const p = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(11) });
    await flush();
    btn("picker-choose-2").click(); await flush();
    const card = cards()[2]!;
    const first = card.children[0] as HTMLButtonElement;
    expect(first.dataset["action"]).toBe("picker-choose-2");
    expect(first.textContent).toBe("Chosen");
    expect(card.dataset["selected"]).toBe("1");
    btn("picker-reroll-2").click(); await flush();
    const after = cards()[2]!;
    expect((after.children[0] as HTMLButtonElement).dataset["cardPos"]).toBe("top");
    expect((after.children[after.children.length - 1] as HTMLButtonElement).dataset["cardPos"]).toBe("bottom");
    btn("picker-back").click(); await p;
  });

  it("compact phone sizing keeps the same on-card placement (and the 34px buttons)", async () => {
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("max-width"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      document.body.innerHTML = "";
      const p = showCharacterPicker({ root: document.body, catalog: cat, pads: () => [], rnd: seededRandom(11) });
      await flush();
      expect(document.querySelector<HTMLElement>("[data-boot=picker]")?.dataset["compact"]).toBe("1");
      const card = cards()[0]!;
      expect((card.children[0] as HTMLButtonElement).dataset["action"]).toBe("picker-choose-0");
      expect((card.children[0] as HTMLButtonElement).style.minHeight).toBe("34px");
      expect((card.children[card.children.length - 1] as HTMLButtonElement).dataset["action"]).toBe("picker-reroll-0");
      expect((card.children[card.children.length - 1] as HTMLButtonElement).style.minHeight).toBe("34px");
      btn("picker-back").click(); await p;
    } finally { window.matchMedia = real; }
  });
});
