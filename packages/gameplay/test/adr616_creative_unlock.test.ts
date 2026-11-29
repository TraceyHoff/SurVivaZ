// ADR-616: Creative players start with EVERYTHING unlocked. ADR-582 granted max level and
// points but never learned the nodes, so every build/craft gate (which checks owned nodes)
// stayed shut — "unable to build anything". And its fresh-only eligibility locked out any
// character who had gained a scrap of XP first. Now: the grant learns every live node, and it
// reaches any Creative player who lacks the full unlock and has never respecced.
import { describe, expect, it } from "vitest";
import { PlayerId, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld } from "./helpers.js";

function player(w: World, pid = 1): Entity {
  const p = G.spawnPlayer(w, { x: 0, y: 0, maxWeight: 0 });
  if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  w.add(p, PlayerId, { id: pid });
  return p;
}
const learnable = G.SKILLS.nodes.filter((n) => !n.retired).length;

describe("ADR-616 creative full unlock", () => {
  it("a fresh Creative player owns every learnable node immediately — no clicking through the tree", () => {
    const w = makeWorld({ worldRules: { creative: true } });
    const p = player(w);
    G.creativeStartSystem(w);
    expect(G.ownedNodes(w, p)).toHaveLength(learnable);
    expect(G.isFullyUnlocked(w, p)).toBe(true);
    // A gated node deep in the crafting tree is owned, so its recipes/builds open.
    const deep = G.SKILLS.nodes.findIndex((n, i) => !n.retired && (G.SKILL_REQS[i]?.length ?? 0) > 0);
    expect(deep).toBeGreaterThanOrEqual(0);
    expect(G.hasNode(w, p, deep)).toBe(true);
  });

  it("a Creative character with earlier progress is topped up to the full unlock", () => {
    const w = makeWorld({ worldRules: { creative: true } });
    const vet = player(w, 3);
    G.awardXpRaw(w, vet, "gather", 5000, false); // the ADR-582 lockout: any XP made it ineligible
    expect(G.isFullyUnlocked(w, vet)).toBe(false);
    G.creativeStartSystem(w);
    expect(G.isFullyUnlocked(w, vet)).toBe(true);
    expect(w.get(vet, G.Progression)!.level).toBe(G.SKILLS.levels.maxLevel);
    expect(G.ownedNodes(w, vet)).toHaveLength(learnable);
  });

  it("a respecced Creative character keeps its choices (no re-grant)", () => {
    const w = makeWorld({ worldRules: { creative: true } });
    const p = player(w);
    G.creativeStartSystem(w);
    expect(G.isFullyUnlocked(w, p)).toBe(true);
    // Simulate a deliberate respec: respecs 1, nodes cleared, a tree dropped.
    w.setField(p, G.Progression, "respecs", 1);
    w.setElement(p, G.Progression, "nodes", 0, 0);
    const ownedBefore = G.ownedNodes(w, p).length;
    G.creativeStartSystem(w);
    expect(G.ownedNodes(w, p)).toHaveLength(ownedBefore); // untouched
  });

  it("the grant is a no-op once unlocked, and AI humans / survival worlds are untouched", () => {
    const w = makeWorld({ worldRules: { creative: true } });
    const p = player(w);
    G.creativeStartSystem(w);
    const pts = G.treesOf(w, p)!.map((t) => t.points);
    G.creativeStartSystem(w);
    expect(G.treesOf(w, p)!.map((t) => t.points)).toEqual(pts);

    const bot = player(w, 2);
    G.setAiHumanPredicate(w, (e) => e === bot);
    G.creativeStartSystem(w);
    expect(G.ownedNodes(w, bot)).toHaveLength(0);
    expect(w.get(bot, G.Progression)!.level).toBe(1);

    const sw = makeWorld();
    const sp = player(sw);
    G.creativeStartSystem(sw);
    expect(G.ownedNodes(sw, sp)).toHaveLength(0);
    expect(sw.get(sp, G.Progression)!.level).toBe(1);
  });
});
