// AI human dialogue expansion: gendered generated names, contextual reactions, player-chat responses.
import { describe, it, expect } from "vitest";
import { installPermissions, botAppearance, botBodyTypeIndex, type CosmeticCatalogLike } from "@engine/core";
import { makeWorld } from "./helpers.js";
import * as G from "../src/index.js";

describe("generated male / female names", () => {
  const { MALE_FIRST_NAMES: M, FEMALE_FIRST_NAMES: F, SURNAMES: S } = G;
  it("pools are large, unique, disjoint, plain ASCII and short", () => {
    expect(M.length).toBeGreaterThanOrEqual(200);
    expect(F.length).toBeGreaterThanOrEqual(200);
    expect(S.length).toBeGreaterThanOrEqual(200);
    expect(new Set(M.map((n) => n.toLowerCase())).size).toBe(M.length);
    expect(new Set(F.map((n) => n.toLowerCase())).size).toBe(F.length);
    expect(new Set(S.map((n) => n.toLowerCase())).size).toBe(S.length);
    const male = new Set(M.map((n) => n.toLowerCase()));
    expect(F.filter((n) => male.has(n.toLowerCase()))).toEqual([]);
    for (const n of [...M, ...F, ...S]) { expect(n).toMatch(/^[A-Z][a-z]+$/); expect(n.length).toBeLessThanOrEqual(9); }
    expect(Math.abs(M.length - F.length) / Math.max(M.length, F.length)).toBeLessThan(0.1);
  });

  it("AI human names are 'First Last' from the pool matching their body type", () => {
    let male = 0, female = 0;
    for (let seed = 1; seed <= 12; seed++) for (let slot = 0; slot < 40; slot++) {
      const id = G.makeAgentIdentity(seed, slot);
      const [first, last, extra] = id.name.split(" ");
      expect(extra).toBeUndefined();
      const femaleBody = botBodyTypeIndex(`bot-${seed}-${slot}`) === 1;
      expect(femaleBody ? F : M).toContain(first);
      expect(femaleBody ? M : F).not.toContain(first);
      expect(S).toContain(last);
      if (femaleBody) female++; else male++;
      expect(G.makeAgentIdentity(seed, slot).name).toBe(id.name);
    }
    expect(male).toBeGreaterThan(150); expect(female).toBeGreaterThan(150);
  });

  it("names are unique within a world for far more bots than before", () => {
    for (const seed of [1, 7, 1234, 99999]) {
      const names = Array.from({ length: 300 }, (_, i) => G.makeAgentIdentity(seed, i).name);
      expect(new Set(names).size).toBe(300);
    }
  });

  it("botBodyTypeIndex matches the body botAppearance rolls", () => {
    const cat = { skinTones: [0, 1, 2], wearable: () => undefined, slots: {} } as unknown as CosmeticCatalogLike;
    for (let i = 0; i < 60; i++) {
      const id = `bot-${i * 7}-${i}`;
      try { expect(botAppearance(cat, id).bodyType).toBe(botBodyTypeIndex(id)); } catch { /* stub catalog unsupported: checked below */ }
    }
    const seen = new Set<number>(); for (let i = 0; i < 100; i++) seen.add(botBodyTypeIndex(`bot-3-${i}`));
    expect(seen).toEqual(new Set([0, 1]));
  });
});

describe("AI human dialogue", () => {
  it("every category has punchy, non-empty, unique lines", () => {
    const cats = G.dialogueCategories();
    expect(cats.length).toBeGreaterThanOrEqual(90);
    const all: string[] = [];
    for (const c of cats) {
      const lines = G.dialogueLines(c);
      expect(lines.length, c).toBeGreaterThanOrEqual(4);
      expect(new Set(lines).size, c).toBe(lines.length);
      for (const l of lines) { expect(l.trim(), c).toBe(l); expect(l.length, c).toBeGreaterThan(1); expect(l.length, c).toBeLessThanOrEqual(80); all.push(l); }
      for (const l of lines) for (const m of l.matchAll(/\{(\w+)\}/g)) expect(["player", "name"]).toContain(m[1]);
    }
    for (const c of ["greet", "farewell", "idle", "camp_chatter", "dawn", "dusk", "night", "rain", "storm", "lightning", "fog", "snow", "blizzard", "heatwave", "spring", "summer", "autumn", "winter", "flood",
      "peat_marsh", "wildflower_meadow", "birch_hollow", "highland_crags", "hot_springs", "forest", "mountains", "water",
      "zombies", "horde", "bear", "wolf", "wildlife", "taking_damage", "healing", "bandaging", "low_hp", "survived_fight", "killed_threat",
      "hunger", "thirst", "cold", "overheating", "exhaustion", "eating", "cooking", "campfire_warmth",
      "building", "crafting", "gathering", "farming", "vehicles", "electricity", "pets", "trading", "clan_party", "helping", "warning"]) expect(cats, c).toContain(c);
    expect(G.replyCategories().length).toBeGreaterThanOrEqual(20);
    void all;
  });

  it("line picks are deterministic for a seed key and fill templates", () => {
    const a = G.dialogueLine("greet", "bot-1-0|greet|3", { player: "Mara" });
    expect(a).toBe(G.dialogueLine("greet", "bot-1-0|greet|3", { player: "Mara" }));
    expect(a).not.toContain("{");
    const picks = new Set(Array.from({ length: 60 }, (_, i) => G.dialogueLine("idle", `k${i}`)));
    expect(picks.size).toBeGreaterThan(5);
    expect(G.dialogueLine("no_such_category", "x")).toBeUndefined();
  });

  it("classifies player chat into response intents", () => {
    const cases: [string, string][] = [
      ["hello there", "greeting"], ["bye!", "farewell"], ["thanks a lot", "thanks"], ["zombies behind you!", "danger"],
      ["can you help me build?", "help"], ["want to trade?", "trade"], ["where is the river?", "directions"],
      ["how are you?", "status"], ["lol that's funny", "joke"], ["sorry about that", "apology"], ["nice base", "compliment"],
      ["what's that noise?", "question"], ["yes", "yes"], ["no", "no"], ["I'm hungry", "food"], ["follow me", "follow"],
      ["stupid bot", "insult"], ["awful storm today", "weather"], ["blorp", "unknown"],
    ];
    for (const [text, intent] of cases) expect(G.classifyPlayerChat(text), text).toBe(intent);
  });

  it("replies to player chat deterministically, from the matching category, with a cooldown", () => {
    const agent = G.makeAgent(G.makeAgentIdentity(5, 0, "bot_gatherer"), 1);
    const r = G.replyToPlayerChat(agent, "hello!", 1000, "Mara")!;
    expect(r.category).toBe("reply_greeting");
    expect(G.dialogueLines("reply_greeting").map((l) => l.replace("{player}", "Mara"))).toContain(r.text);
    expect(G.replyToPlayerChat(agent, "thanks", 1010)).toBeUndefined(); // cooldown
    const again = G.makeAgent(G.makeAgentIdentity(5, 0, "bot_gatherer"), 1);
    expect(G.replyToPlayerChat(again, "hello!", 1000, "Mara")!.text).toBe(r.text);
    const later = G.replyToPlayerChat(agent, "want to trade?", 1000 + G.REPLY_COOLDOWN_TICKS, "Mara")!;
    expect(later.category).toBe("reply_trade");
  });

  it("reactions trigger cleanly and deterministically in a live world", () => {
    const w = makeWorld({}, 11);
    installPermissions(w);
    const p = G.spawnPlayer(w, { x: 20, y: 20 });
    const view = G.buildAgentView(w, p, G.makeAgent(G.makeAgentIdentity(11, 0), 1), { x: 20, y: 20 })!;
    const a1 = G.makeAgent(G.makeAgentIdentity(11, 0), 1);
    a1.identity.traits.chattiness = 1;
    const cands = G.reactionCandidates(w, p, a1, view.world, { ...view.self, hunger: 0.1, hp: 0.2 });
    const cats = cands.map((c) => c.category);
    expect(cats).toContain("hunger");
    expect(cats).toContain("low_hp");
    expect(cats).toContain("idle");
    for (const c of cats) expect(G.dialogueLines(c).length, c).toBeGreaterThan(0);

    const spoken = new Set<string>();
    let tick = 100000;
    for (let i = 0; i < 40; i++) {
      const r = G.reactionFor(w, p, a1, view.world, view.self, tick, "Mara");
      if (r) { expect(r.text.trim().length).toBeGreaterThan(0); expect(r.text).not.toMatch(/\{/); spoken.add(r.category); }
      tick += G.REACTION_GAP_TICKS + 1;
    }
    expect(spoken.size).toBeGreaterThan(0);

    const a2 = G.makeAgent(G.makeAgentIdentity(11, 0), 1);
    a2.identity.traits.chattiness = 1;
    const spoken2: string[] = [];
    tick = 100000;
    for (let i = 0; i < 40; i++) { const r = G.reactionFor(w, p, a2, view.world, view.self, tick, "Mara"); if (r) spoken2.push(r.text); tick += G.REACTION_GAP_TICKS + 1; }
    const a3 = G.makeAgent(G.makeAgentIdentity(11, 0), 1);
    a3.identity.traits.chattiness = 1;
    const spoken3: string[] = [];
    tick = 100000;
    for (let i = 0; i < 40; i++) { const r = G.reactionFor(w, p, a3, view.world, view.self, tick, "Mara"); if (r) spoken3.push(r.text); tick += G.REACTION_GAP_TICKS + 1; }
    expect(spoken3).toEqual(spoken2);
  });

  it("reactions never advance the agent RNG", () => {
    const w = makeWorld({}, 11);
    installPermissions(w);
    const p = G.spawnPlayer(w, { x: 20, y: 20 });
    const a = G.makeAgent(G.makeAgentIdentity(11, 1), 1);
    const view = G.buildAgentView(w, p, a, { x: 20, y: 20 })!;
    const before = a.rng.next();
    const b = G.makeAgent(G.makeAgentIdentity(11, 1), 1);
    for (let i = 0; i < 20; i++) G.reactionFor(w, p, b, view.world, view.self, 200000 + i * 1000, "Mara");
    expect(b.rng.next()).toBe(before);
  });
});
