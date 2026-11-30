// ADR-624: the Creative start grant (ADR-582/616) existed and its unit tests passed, but
// "gameplay.creativeStart" was missing from GAMEPLAY_SYSTEM_ORDER — the system sat in the install
// map unscheduled, so it never ran in a live game and Creative players started at level 1 with
// 0 points and no nodes. Those tests called creativeStartSystem directly, which is exactly why
// the gap survived two batches. This test never calls the system: it installs a world and STEPS
// it, the way the real server does, and the grant must arrive on its own.
import { describe, expect, it } from "vitest";
import { PlayerId, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

function player(w: World, pid = 1): Entity {
  const p = G.spawnPlayer(w, { x: 0, y: 0, maxWeight: 0 });
  if (!w.isRegistered(PlayerId)) w.register(PlayerId);
  w.add(p, PlayerId, { id: pid });
  return p;
}

describe("ADR-624 creative start is scheduled", () => {
  it("stepping a Creative world grants a human player the full start on its own", () => {
    const w = makeWorld({ worldRules: { creative: true } });
    const p = player(w);
    expect(w.get(p, G.Progression)!.level).toBe(1); // starts fresh
    steps(w, 3);
    expect(w.get(p, G.Progression)!.level).toBe(G.SKILLS.levels.maxLevel);
    const trees = G.treesOf(w, p)!;
    for (let i = 0; i < trees.length; i++) {
      expect(trees[i]!.level, `tree ${G.TREE_KEYS[i]} level`).toBe(G.SKILLS.treeLevels.maxLevel);
      expect(trees[i]!.points, `tree ${G.TREE_KEYS[i]} points`).toBe(G.CREATIVE_TREE_POINTS[i]);
    }
    expect(G.isFullyUnlocked(w, p)).toBe(true);
  });

  it("stepping a survival world grants nothing, and an AI human in a Creative world gets nothing", () => {
    const sw = makeWorld();
    const sp = player(sw);
    steps(sw, 3);
    expect(sw.get(sp, G.Progression)!.level).toBe(1);
    expect(G.ownedNodes(sw, sp)).toHaveLength(0);

    const w = makeWorld({ worldRules: { creative: true } });
    const bot = player(w, 2);
    G.setAiHumanPredicate(w, (e) => e === bot);
    steps(w, 3);
    expect(w.get(bot, G.Progression)!.level).toBe(1);
    expect(G.ownedNodes(w, bot)).toHaveLength(0);
  });
});
