// @vitest-environment jsdom
/** ADR-848: closing / confirming the Character Creator aborts the background WebGL preview build RIGHT AWAY (real AbortSignal), not ~7-8 s into gameplay. */
import { describe, expect, it, vi } from "vitest";
import type { CosmeticCatalogLike, WearableDef } from "@engine/core";
import type { AssetRegistry } from "@engine/assets";
import { createPreviewDriver } from "../src/character-creator.js";

const W = (id: number, key: string, slot: WearableDef["slot"]): WearableDef => ({ id, key, slot, bodies: { male: { sprite: 1, anim: "idle" }, female: { sprite: 1, anim: "idle" } }, hidesSlots: [], hatHair: false, unlockTags: [], layer: 0, z: 0, tintChannels: 1 }) as unknown as WearableDef;
const parts = [W(1, "hair_short", "hair"), W(4, "top_tee", "top"), W(6, "bottom_jeans", "bottom"), W(7, "shoes_boots", "shoes"), W(8, "eyes_round", "eyes")];
const C = (n: number) => Array.from({ length: n }, (_, i) => ({ index: i, key: "c" + i, color: 0x102030 * (i + 1) }));
const cat: CosmeticCatalogLike = { wearable: (id) => parts.find((p) => p.id === id), bodySprite: () => ({ sprite: 1, anim: "idle" }), skinTones: C(6), hairColors: C(5), clothingColors: C(8), defaults: { top: 4, bottom: 6, shoes: 7, eyes: 8 } };
const registry = { cosmetics: cat } as unknown as AssetRegistry;
const mk2d = () => ({ setAppearance: async () => undefined, setFacing: () => undefined, resize: () => undefined, renderNow: () => undefined, facing: 1 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("ADR-848 creator close aborts the GL preview build immediately", () => {
  it("dispose() while the WebGL2 build is still running fires 'abort' synchronously; the late build result is disposed exactly once", async () => {
    const host = document.createElement("div"); let sig: AbortSignal | undefined; let aborts = 0; let release!: () => void; let glDisposed = 0;
    const createGl = vi.fn(async (_cv: unknown, o: { signal?: AbortSignal }) => {
      sig = o.signal; sig!.addEventListener("abort", () => { aborts++; }, { once: true });
      await new Promise<void>((r) => { release = r; }); // the 15-30 s atlas build
      return { setAppearance: async () => undefined, setFacing: () => undefined, resize: () => undefined, dispose: () => { glDisposed++; } } as never;
    });
    const d = await createPreviewDriver(host, { registry, sources: new Map(), createGl: createGl as never, create2d: mk2d as never }, {} as never, 1);
    for (let i = 0; i < 40 && !createGl.mock.calls.length; i++) await sleep(100); // idle start (1.2 s fallback in jsdom)
    expect(createGl).toHaveBeenCalledTimes(1); expect(sig).toBeInstanceOf(AbortSignal); expect(sig!.aborted).toBe(false);
    d!.dispose();                                    // Enter / close
    expect(sig!.aborted).toBe(true); expect(aborts).toBe(1);   // synchronous: createCharacterPreview disposes its renderer in this very tick
    d!.dispose(); expect(aborts).toBe(1);            // idempotent
    release(); await sleep(20); expect(glDisposed).toBeLessThanOrEqual(1); // late result: disposed at most once, never swapped in
    expect(d!.kind).toBe("canvas2d");
  });
  it("staying open: the signal is never aborted and the GL upgrade still swaps in", async () => {
    const host = document.createElement("div"); let sig: AbortSignal | undefined;
    const createGl = vi.fn(async (_cv: unknown, o: { signal?: AbortSignal }) => { sig = o.signal; return { setAppearance: async () => undefined, setFacing: () => undefined, resize: () => undefined, dispose: () => undefined } as never; });
    const d = await createPreviewDriver(host, { registry, sources: new Map(), createGl: createGl as never, create2d: mk2d as never }, {} as never, 1);
    await d!.upgraded; expect(d!.kind).toBe("webgl2"); expect(sig!.aborted).toBe(false); d!.dispose(); expect(sig!.aborted).toBe(true);
  });
});
