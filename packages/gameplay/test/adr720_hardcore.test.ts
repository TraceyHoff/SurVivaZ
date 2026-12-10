import { describe, it, expect } from "vitest";
import { installPermissions, PlayerId, type Entity, type World } from "@engine/core";
import * as G from "../src/index.js";
import { Dead } from "../src/index.js";
import { makeWorld, steps } from "./helpers.js";

/**
 * ADR-720: hardcore worlds — a human player's death is permanent at the respawn gate
 * (the server forgets the character shortly after; that part lives in game.ts). Normal
 * worlds are untouched, and AI humans keep respawning even in hardcore worlds.
 */
const mk = (w: World, id: number) => { const p = G.spawnPlayer(w, { x: 0, y: 0, clientId: id }); w.add(p, PlayerId, { id }); return p; };
const kill = (w: World, p: Entity) => { G.applyDamage(w, p, 1e6, p); steps(w, 1); };

describe("ADR-720 hardcore respawn gate", () => {
  it("hardcore: respawnPlayer is refused forever with 'hardcore'", () => {
    const w = makeWorld(); installPermissions(w); G.setWorldRules(w, { hardcore: true });
    const a = mk(w, 1); kill(w, a);
    expect(w.has(a, Dead)).toBe(true);
    steps(w, 20 * (G.PVP.respawnSeconds + 5));
    expect(G.canRespawn(w, a)).toBe("hardcore");
    expect(G.respawnPlayer(w, a)).toBe("hardcore");
    expect(w.has(a, Dead)).toBe(true);
  });

  it("normal world: the same wait respawns fine", () => {
    const w = makeWorld(); installPermissions(w);
    const a = mk(w, 1); kill(w, a);
    steps(w, 20 * (G.PVP.respawnSeconds + 5));
    expect(G.respawnPlayer(w, a)).toBeUndefined();
    expect(w.has(a, Dead)).toBe(false);
  });

  it("worldRules round-trips hardcore and defaults off", () => {
    const w = makeWorld(); installPermissions(w);
    expect(G.worldRules(w).hardcore).toBe(false);
    G.setWorldRules(w, { hardcore: true });
    expect(G.worldRules(w).hardcore).toBe(true);
    G.setWorldRules(w, {}); // unrelated writes preserve it
    expect(G.worldRules(w).hardcore).toBe(true);
  });
});
