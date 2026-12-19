/**
 * ADR-822: Opportunistic Multitasking en route.
 *
 * While traveling toward a non-emergency goal, bots inspect ONLY their already-populated
 * view.seen list (zero extra world queries for nodes/animals; O(1) short-circuit for LootBags
 * when LootBag store is empty) within a tight radius for quick high-value wins:
 *  - Hungry + adjacent food node (berries/crops) -> quick forage
 *  - Needed crafting/building material within 3.5 tiles -> quick harvest
 *  - Nearby dropped LootBag (especially opportunist/nomad/merchant) -> quick grab
 *  - Nearby prey animal (hunter or hungry armed bot) -> quick hunt
 *
 * Strictly time-capped (<= 60 ticks) with a 120-tick cooldown so the bot grabs the quick win
 * and seamlessly resumes its overarching project or trip without getting sidetracked forever.
 */
import { Transform, entityIndex, type Agent, type AgentContext, type Entity, type World } from "@engine/core";
import { Animal, Dead, Health, LootBag, ResourceNode, Survival, Worker } from "../components.js";
import { gameplayDefs } from "../config.js";
import { ItemCategory } from "../defs.js";
import type { AgentWorldView, GameBehavior } from "../agents.js";
import { goTo } from "./base_behaviors.js";
import { stuckOn } from "./autonomy.js";
import { personalityProfileOf } from "./personalities.js";

export interface OpportunisticTarget {
  kind: "forage" | "material" | "loot" | "prey";
  id: number;
  x: number;
  y: number;
}

export interface OpportunisticSensors {
  opportunistic?: OpportunisticTarget;
}

export const OPPORTUNISTIC_TUNING = {
  scanRadius: 4.2,
  maxRunTicks: 60,
  cooldownTicks: 120,
  minHp: 0.55,
} as const;

type Ctx = AgentContext<AgentWorldView>;

/** Fill opportunistic en-route sensor (think cadence, zero extra node/animal scans). */
export function fillOpportunisticSensors(world: World, self: Entity, view: AgentWorldView, agent: Agent): void {
  if (view.fireHazard || view.rally) return;
  if (world.tick - agent.bb.num("oppDoneAt", -1e9) < OPPORTUNISTIC_TUNING.cooldownTicks) return;
  // Don't sidetrack hired bots on active employer follow/work duty
  if (world.isRegistered(Worker) && (world.getField(self, Worker, "owner") ?? 0) > 0 && view.hire?.idle !== true) return;

  const t = world.get(self, Transform);
  if (!t) return;
  const hp = world.get(self, Health);
  if (hp && hp.hp / Math.max(1, hp.max) < OPPORTUNISTIC_TUNING.minHp) return;
  if (agent.memory.nearest("zombie", t.x, t.y, 0.3)) return;

  const sv = world.get(self, Survival);
  const hunger = (sv?.hunger ?? 100) / 100;
  const profile = personalityProfileOf(agent);
  const r2 = OPPORTUNISTIC_TUNING.scanRadius * OPPORTUNISTIC_TUNING.scanRadius;
  const defs = gameplayDefs(world);
  const needs = new Set(view.needs ?? []);

  // 1. Check nearby LootBag if any exist in the world (O(1) skip when none exist)
  const lootStore = world.store(LootBag);
  if (lootStore.size > 0 && (profile.id === "opportunist" || profile.id === "nomad" || profile.id === "merchant" || agent.identity.traits.greed >= 0.45)) {
    const tfStore = world.store(Transform);
    for (const e of world.query([LootBag, Transform])) {
      const idx = entityIndex(e);
      const s = tfStore.slot(idx);
      const lx = tfStore.data.x[s]!, ly = tfStore.data.y[s]!;
      const dx = lx - t.x, dy = ly - t.y;
      if (dx * dx + dy * dy <= r2) {
        view.opportunistic = { kind: "loot", id: e, x: lx, y: ly };
        return;
      }
    }
  }

  // 2. Scan already-seen entities within 4.2 tiles (zero world queries!)
  const rnStore = world.store(ResourceNode);
  const anStore = world.store(Animal);
  let best: OpportunisticTarget | undefined;
  let bestPriority = -1;

  for (const s of view.seen) {
    const dx = s.x - t.x, dy = s.y - t.y;
    if (dx * dx + dy * dy > r2) continue;
    const idx = entityIndex(s.id);
    if (s.kind === "node" && rnStore.has(idx)) {
      const amt = rnStore.read(idx, "amount");
      if (!amt) continue;
      const nodeKind = rnStore.read(idx, "kind");
      const nodeDef = nodeKind !== undefined ? defs.resources.get(nodeKind) : undefined;
      if (!nodeDef) continue;
      const dropItem = nodeDef.yields[0]?.item;
      const itemDef = dropItem !== undefined ? defs.items.get(dropItem) : undefined;
      if (hunger < 0.78 && itemDef?.category === ItemCategory.Food) {
        if (3 > bestPriority) { bestPriority = 3; best = { kind: "forage", id: s.id, x: s.x, y: s.y }; }
      } else if (dropItem !== undefined && needs.has(dropItem)) {
        if (2 > bestPriority) { bestPriority = 2; best = { kind: "material", id: s.id, x: s.x, y: s.y }; }
      }
    } else if (s.kind === "animal" && anStore.has(idx) && !world.has(s.id, Dead)) {
      if (profile.id === "hunter" || hunger < 0.6) {
        if (1 > bestPriority) { bestPriority = 1; best = { kind: "prey", id: s.id, x: s.x, y: s.y }; }
      }
    }
  }

  if (best) view.opportunistic = best;
}

export function opportunisticBehaviors(): GameBehavior[] {
  return [
    {
      name: "opportunistic_grab",
      inertia: 0.15,
      considerations: [
        {
          name: "hasQuickWin",
          weight: 0.52,
          curve: { type: "step", at: 0.5 },
          input: (c: Ctx) => {
            if (!c.world.opportunistic || c.world.fireHazard) return 0;
            const cur = c.agent.current;
            const enRoute = cur === "explore" || cur === "return_home" || cur === "trip" || cur === "travel" || !!c.world.travel?.route || !!c.bb.get("trip");
            if (!enRoute) return 0;
            if (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3)) return 0;
            return c.self.tick - c.bb.num("oppDoneAt", -1e9) >= OPPORTUNISTIC_TUNING.cooldownTicks ? 1 : 0;
          },
        },
      ],
      run: (c: Ctx, o) => {
        const target = c.world.opportunistic;
        if (!target || c.world.fireHazard) { c.bb.delete("oppStartAt"); return false; }
        let started = c.bb.num("oppStartAt", -1);
        if (started < 0) { started = c.self.tick; c.bb.set("oppStartAt", started); }
        if (c.self.tick - started > OPPORTUNISTIC_TUNING.maxRunTicks) {
          c.bb.delete("oppStartAt");
          c.bb.set("oppDoneAt", c.self.tick);
          return false;
        }
        const d = goTo(c, o, target.x, target.y, 0.9);
        if (d > 1.45) {
          if (stuckOn(c, target.x, target.y)) {
            c.bb.delete("oppStartAt");
            c.bb.set("oppDoneAt", c.self.tick);
            return false;
          }
          return;
        }
        o.moveX = 0; o.moveY = 0;
        if (target.kind === "prey") {
          o.actions.push(`attack:${target.id}`);
        } else if (target.kind === "loot") {
          o.actions.push(`use:${target.id}`);
          c.bb.delete("oppStartAt");
          c.bb.set("oppDoneAt", c.self.tick);
          return false;
        } else {
          o.actions.push("gather");
        }
      },
    },
  ];
}
