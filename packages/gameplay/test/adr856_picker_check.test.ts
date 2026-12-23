// ADR-856: a generated character (bot-pipeline roll, sex pinned per slot) passes the
// server's real appearance gate — gameplay's checkAppearance, first-join — exactly as a
// bot's look does. The picker can therefore never deal a character the server would refuse.
import { describe, it, expect } from "vitest";
import { randomAppearance, type CosmeticCatalogLike, type WearableDef } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

const wd = (id: number, slot: WearableDef["slot"], unlockTags: string[] = []): WearableDef => ({
  id, key: `w${id}`, slot, bodies: { male: { sprite: id, anim: "idle" }, female: { sprite: id, anim: "idle" } }, layer: 1, z: 0, tintChannels: 1, hidesSlots: [], hatHair: false, unlockTags,
});
const W = new Map([[1, wd(1, "hair")], [2, wd(2, "hair")], [3, wd(3, "face")], [4, wd(4, "eyes")], [5, wd(5, "top", ["vip"])]]);
const pal = [{ index: 0, key: "a", color: 0 }, { index: 1, key: "b", color: 1 }, { index: 2, key: "c", color: 2 }];
const cat: CosmeticCatalogLike = { wearable: (i) => W.get(i), bodySprite: () => ({ sprite: 0, anim: "idle" }), skinTones: pal, hairColors: pal, clothingColors: pal };
const mulberry = (seed: number) => { let t = seed >>> 0; return () => { t = (t + 0x6d2b79f5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r; return ((r ^ (r >>> 14)) >>> 0) / 4294967296; }; };

describe("ADR-856 generated looks pass checkAppearance", () => {
  it("all six picker slots (3 male + 3 female, ADR-857) are accepted on first join", () => {
    const w = makeWorld(); G.installCustomization(w, { catalog: cat });
    const p = G.spawnPlayer(w, { x: 0, y: 0, maxWeight: 0, clientId: 1 });
    const rnd = mulberry(856);
    const set: ReturnType<typeof randomAppearance>[] = [];
    for (let i = 0; i < 6; i++) {
      const look = randomAppearance(cat, rnd, i < 3 ? 0 : 1);
      set.push(look);
      expect(look.bodyType).toBe(i < 3 ? 0 : 1);
      // initial=true: each roster character meets this gate as its own first join
      const r = G.checkAppearance(w, p, look, true);
      expect(r.reason).toBeUndefined();
      expect(r.value).toEqual(look);
    }
    // and applying one (the entry flow's SetAppearance) goes through cleanly
    expect(G.applyAppearance(w, p, set[0]!)).toBeUndefined();
  });
});
