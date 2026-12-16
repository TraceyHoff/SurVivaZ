/**
 * ADR-800 (item 8): the daily rhythm layer for AI humans.
 *
 * What already existed (and is NOT reimplemented here): bots.json routines already prefer
 * work by day and sleep in the 0.85–0.2 slot; the `sleep` behaviour (survivor_behaviors)
 * plus baseSleepRun put a bot in its bed / by its hearth at night and bots run the same
 * Survival sim as players, so sleeping restores them; ADR-446's shared meal gathers
 * clan/party bots at the hearth at dusk (cook pre-goal does the cooking; solo bots eat
 * from their own bags by design); the planner's EVENING() pre-goal stocks the fire before
 * dark; and the planner ladder already obtains and wears a torch (ADR-217/252).
 *
 * The gaps this layer closes, at the planner's existing think cadence (fill*Sensors run
 * on think ticks, never per tick):
 * - Evening head-home: `return_home`'s evening consideration also fires all night and is
 *   not hire-aware, so a tasked hire or a far-out gatherer had no clean dusk pull home.
 *   `head_home` is dusk-only, distance-scaled, safe-gated, and scores 0 for any bot on a
 *   hire job — player orders outrank the rhythm; the rhythm fills idle time and covers
 *   unhired bots fully. It adds NO settling behaviour (the Dec 6 hiring ruling stands).
 * - Light after dark: a bot that owns a light it never wore (a picked-up torch, a hired
 *   worker whose own ladder is suppressed) now wears it at dusk/night via the same
 *   `wear:<slot>` action the planner's wear step uses. Equip choice only — the point-light
 *   system itself is untouched.
 */
import { type AgentContext, type Entity, type World } from "@engine/core";
import { currentPhaseKey } from "../combat/zombies.js";
import { gameplayDefs } from "../config.js";
import { readSlots } from "../inventory.js";
import { WorkerJob, Worn } from "../components.js";
import { WearSlot } from "../defs.js";
import type { AgentWorldView, GameBehavior } from "../agents.js";
import { instantChores, stuckOn } from "./autonomy.js";
import { baseReturnRun, goTo } from "./base_behaviors.js";

type Ctx = AgentContext<AgentWorldView>;
const cooled = (c: Ctx, k: string, n: number): boolean => c.self.tick - c.bb.num(k, -1e9) >= n;
const dark = (p: string): number => (p === "night" ? 1 : p === "dusk" ? 0.6 : 0);

export interface RhythmSensors {
  /** ADR-800: the rhythm layer's read of the clock + the bot's unworn light (think ticks only). */
  rhythm?: { phase: "day" | "evening" | "night"; lightSlot?: number };
}

/** The rhythm's three bands over the world clock: dawn/day are "day", dusk is "evening". */
export function rhythmPhaseOf(world: World): "day" | "evening" | "night" {
  const p = currentPhaseKey(world);
  return p === "dusk" ? "evening" : p === "night" ? "night" : "day";
}

export function fillRhythmSensors(world: World, self: Entity, view: AgentWorldView): void {
  const phase = rhythmPhaseOf(world);
  let lightSlot: number | undefined;
  if (phase !== "day") {
    // A carried light the bot owns but is not wearing: an item with a heldLight radius that
    // wears in the off hand (torch / lantern). Already-worn lights need nothing.
    const defs = gameplayDefs(world);
    const worn = new Set<number>(); const wi = world.getArray(self, Worn, "item"); if (wi) for (const x of wi) if (x) worn.add(x);
    const sl = readSlots(world, self);
    for (let i = 0; i < sl.items.length; i++) {
      const id = sl.items[i]!; if (!id || !sl.counts[i]) continue;
      if (worn.has(id)) continue;
      const def = defs.items.get(id);
      if (def?.heldLight && def.wear?.slot === WearSlot.OffHand) { lightSlot = i; break; }
    }
  }
  view.rhythm = { phase, ...(lightSlot !== undefined ? { lightSlot } : {}) };
}

export function rhythmBehaviors(): GameBehavior[] {
  return [
    { name: "head_home", chatOnStart: "return_home", scheduleBonus: 0.35,
      considerations: [
        { name: "evening", curve: { type: "step", at: 0.5 }, input: (c) => (c.world.rhythm?.phase === "evening" ? 1 : 0) },
        { name: "farFromHome", curve: { type: "linear", m: 1, b: 0 }, input: (c) => Math.min(1, Math.hypot(c.world.home.x - c.self.x, c.world.home.y - c.self.y) / 24) },
        // Player orders outrank the rhythm: any assigned hire job zeroes this behaviour.
        { name: "notOnDuty", curve: { type: "step", at: 0.5 }, input: (c) => (c.world.hire && c.world.hire.job !== WorkerJob.None ? 0 : 1) },
        { name: "safe", curve: { type: "step", at: 0.5 }, input: (c) => (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3) ? 0 : 1) },
      ],
      run: (c, o) => { instantChores(c, o); if (c.world.base) return baseReturnRun(c, o); if (goTo(c, o, c.world.home.x, c.world.home.y) < 2 || stuckOn(c, c.world.home.x, c.world.home.y, 100)) return false; } },
    { name: "carry_light", scheduleBonus: 0.3,
      considerations: [
        { name: "dark", curve: { type: "step", at: 0.5 }, input: (c) => dark(c.self.phase) },
        { name: "hasLight", curve: { type: "step", at: 0.5 }, input: (c) => (c.world.rhythm?.lightSlot !== undefined ? 1 : 0) },
      ],
      run: (c, o) => { const s = c.world.rhythm?.lightSlot; if (s === undefined) return false; if (cooled(c, "rhythmLightAt", 60)) { o.actions.push(`wear:${s}`); c.bb.set("rhythmLightAt", c.self.tick); } return false; } },
  ];
}
