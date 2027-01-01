/**
 * ADR-912 slice 2: mirror 304/frame. Phone ADR-911 long frames read `new 304/0` on EVERY
 * frame: syCreated counted map misses, and the 304 entities classify() returns undefined for
 * (vehicles, non-light piece attachments, hidden regrow, sprite-less kinds) were re-classified
 * every frame inside syMirror (11-60 ms). The negative is now cached against the classify-probe
 * component signature; a component gain/loss re-classifies the same frame, value-only changes
 * (regrow stage, light sibling) by a staggered 1/64-per-frame recheck.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { NoVisualCache, noVisualSig } from "../src/view.js";

describe("ADR-912: NoVisualCache", () => {
  it("304 steady negatives classify once, then ~1/64 recheck per frame (not 304/frame)", () => {
    const c = new NoVisualCache();
    let classified = 0;
    for (let frame = 0; frame < 128; frame++) {
      c.beginFrame();
      for (let e = 0; e < 304; e++) if (!c.skip(e, 7)) { classified++; c.note(e, 7); }
    }
    // first frame 304 + staggered rechecks (~304/64 per frame thereafter)
    expect(classified).toBeLessThan(304 + 128 * 8);
    expect(classified).toBeGreaterThan(304);
    expect(c.size).toBe(304);
  });
  it("a signature change (component gain/loss, defs, own) re-classifies the same frame", () => {
    const c = new NoVisualCache();
    c.beginFrame(); c.note(42, 7);
    for (let f = 0; f < 10; f++) { c.beginFrame(); expect(c.skip(42, 9)).toBe(false); }
  });
  it("forget + prune: a classified entity leaves the cache; unseen entries expire", () => {
    const c = new NoVisualCache();
    c.beginFrame(); c.note(1, 7); c.note(2, 7);
    c.forget(1); expect(c.size).toBe(1); expect(c.skip(1, 7)).toBe(false);
    for (let f = 0; f < 600; f++) c.beginFrame();
    expect(c.size).toBe(0);
  });
  it("noVisualSig: bit per present store, seed bits preserved, absent stores read 0", () => {
    const yes = { has: () => true }, no = { has: () => false };
    expect(noVisualSig([yes, no, undefined, yes], 5, 3)).toBe(3 | (1 << 2) | (1 << 5));
    expect(noVisualSig([no, no], 5, 0)).toBe(0);
  });
  it("production wiring: skip gates classify, syCreated counts only real creates", () => {
    const src = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");
    expect(src).toContain("if (this.noVisual.skip(e, sig)) continue;");
    expect(src).toContain("if (!spec) { this.noVisual.note(e, sig); continue; }");
    expect(src).toContain("this.noVisual.forget(e); syCreated++;");
    expect(src).not.toContain("if (created) syCreated++");
    // the probe list covers every component classify() branches on
    for (const name of ["GVehicle", "Animal", "Mount", "Survival", "Zombie", "PlayerId", "Appearance", "Health", "GAnim", "LootBag", "LiveExplosive", "NodeRegrow", "ResourceNode", "Road", "Sign", "Crop", "PieceLink", "Emitter", "Fuel", "CraftingStation", "GPiece"])
      expect(src).toContain(name);
  });
});
