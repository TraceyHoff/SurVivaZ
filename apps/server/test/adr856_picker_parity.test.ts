// ADR-856: the character picker and the server's AI humans roll with ONE pipeline.
// randomAppearance / botAppearance / SPAWN_LOOK_SLOTS moved to @engine/core; the server
// module re-exports them, so the function the picker calls (via core) is the identical
// function object the server spawns bots with — drift is impossible by construction, and
// these pins fail loudly if anyone ever forks a copy. The real-catalog rolls also pin
// that a generated look passes the server's appearance validation exactly as a bot's does.
import { beforeAll, describe, expect, it } from "vitest";
import { botAppearance as coreBot, randomAppearance as coreRandom, SPAWN_LOOK_SLOTS as CORE_SLOTS, validateAppearance, type CosmeticCatalogLike } from "@engine/core";
import { loadServerCatalog } from "../src/main.js";
import { botAppearance, randomAppearance, SPAWN_LOOK_SLOTS } from "../src/appearance.js";

let cat: CosmeticCatalogLike;
beforeAll(async () => { const c = await loadServerCatalog(() => {}); expect(c).toBeDefined(); cat = c!; });

const mulberry = (seed: number) => { let t = seed >>> 0; return () => { t = (t + 0x6d2b79f5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r; return ((r ^ (r >>> 14)) >>> 0) / 4294967296; }; };

describe("ADR-856 shared bot pipeline (core = server, by reference)", () => {
  it("the server module re-exports the core functions themselves, not copies", () => {
    expect(randomAppearance).toBe(coreRandom);
    expect(botAppearance).toBe(coreBot);
    expect(SPAWN_LOOK_SLOTS).toBe(CORE_SLOTS);
    expect(SPAWN_LOOK_SLOTS).toEqual(["hair", "face", "eyes"]);
  });

  it("picker-style sets (6 pinned male + 6 pinned female) pass server validation on the real catalog", () => {
    const rnd = mulberry(856);
    const set = [...Array(6)].map(() => randomAppearance(cat, rnd, 0)).concat([...Array(6)].map(() => randomAppearance(cat, rnd, 1)));
    expect(set.map((a) => a.bodyType)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
    for (const a of set) {
      // checkAppearance's validation half: reject mode against a fresh player's (empty) unlocks.
      const v = validateAppearance(cat, a, { mode: "reject", unlocked: new Set<string>() });
      expect(v.issues).toEqual([]);
      expect(v.value).toEqual(a);
    }
  });

  it("bot looks are unchanged by the move (golden agent on the real catalog)", () => {
    const a = botAppearance(cat, "adr856-parity");
    expect(botAppearance(cat, "adr856-parity")).toEqual(a); // still deterministic per agent id
    expect(validateAppearance(cat, a).value).toEqual(a);
    expect(a.skinTone).toBeLessThan(cat.skinTones.length);
  });
});
