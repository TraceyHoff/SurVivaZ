/**
 * ADR-822: Hazard & Weather Autonomy for AI humans.
 *  - Forest fire / burning structure evacuation (evacuate_fire): O(1) short-circuit when no
 *    Burning entities exist; wind-aware escape vector away from flames and burning timber.
 *  - Severe weather & blizzard sheltering (weatherShelterUrgency + shelter_storm): respects
 *    each personality archetype's stormTolerance (caretaker/homesteader shelter early,
 *    nomad/hunter brave mild weather longer, everyone shelters in blizzards/severe storms).
 *  - Automatic campfire refueling (refuel_dying_fire): refuels dying lit home fires before
 *    they go out when wood is on hand and the bot is safe.
 */
import { Transform, Weather, entityIndex, type Agent, type AgentContext, type Entity, type World } from "@engine/core";
import { BuildPiece, Burning, Exposure } from "../components.js";
import { WeatherKind, isSnowing } from "../defs.js";
import { weatherAt } from "../weather_field.js"; // ADR-868
const isRaining = (k: number): boolean => k === WeatherKind.Rain || k === WeatherKind.Storm;
import type { AgentWorldView, GameBehavior } from "../agents.js";
import { goTo } from "./base_behaviors.js";
import { stuckOn } from "./autonomy.js";
import { personalityProfileOf } from "./personalities.js";

export interface FireHazard {
  x: number;
  y: number;
  dist: number;
  escapeX: number;
  escapeY: number;
  count: number;
  isStructure: boolean;
}

export interface DyingFire {
  id: number;
  x: number;
  y: number;
  fuelTicks: number;
}

export interface HazardSensors {
  fireHazard?: FireHazard;
  dyingFire?: DyingFire;
  weatherSeverity?: number; // 0..1 computed from current weather + intensity
  isBlizzard?: boolean;
}

export const HAZARD_TUNING = {
  fireDetectRadius: 9,
  fireSafeDistance: 13,
  dyingFireTicks: 600, // ~30s of burn left
  refuelCooldownTicks: 160,
} as const;

type Ctx = AgentContext<AgentWorldView>;

/** Compute 0..1 weather severity from WeatherKind and intensity. Pure & O(1). */
export function weatherSeverityOf(kind: number, intensity: number): number {
  const inten = Math.max(0, Math.min(1, intensity || 0.5));
  switch (kind) {
    case WeatherKind.Blizzard: return 0.92 + 0.08 * inten;
    case WeatherKind.Storm: return 0.72 + 0.23 * inten;
    case WeatherKind.ColdSnap: return 0.68 + 0.20 * inten;
    case WeatherKind.Snow: return 0.35 + 0.30 * inten;
    case WeatherKind.Rain: return 0.25 + 0.25 * inten;
    case WeatherKind.Heat: return 0.40 + 0.25 * inten;
    default: return 0;
  }
}

/**
 * Urgency (0..1) for a bot to seek shelter in current weather, accounting for its
 * personality archetype's stormTolerance and current shelter/wetness state.
 */
export function weatherShelterUrgency(view: AgentWorldView, agent: Agent): number {
  const sev = view.weatherSeverity ?? 0;
  if (sev <= 0.05) return 0;
  const sheltered = view.weather?.sheltered ?? 0;
  if (sheltered >= 0.65) return 0;
  const profile = personalityProfileOf(agent);
  // High stormTolerance raises the threshold before seeking shelter; blizzards (sev >= 0.9) always exceed it.
  const threshold = 0.30 + profile.stormTolerance * 0.48;
  const wetnessBoost = (view.weather?.wetness ?? 0) * 0.25;
  const effective = sev + wetnessBoost;
  if (effective < threshold) return 0;
  return Math.min(1, (effective - threshold) / Math.max(0.15, 1 - threshold));
}

/** Fill hazard sensors (think cadence, from buildAgentView). O(1) when nothing is burning. */
export function fillHazardSensors(world: World, self: Entity, view: AgentWorldView, _agent: Agent): void {
  const t = world.get(self, Transform);
  if (!t) return;

  // 1. Weather severity + blizzard flag (ADR-868: the weather at the bot, not the home cell)
  const wv = weatherAt(world, t.x, t.y);
  view.weatherSeverity = weatherSeverityOf(wv.kind, wv.intensity);
  view.isBlizzard = wv.kind === WeatherKind.Blizzard;
  if (view.weather) {
    // Ensure ColdSnap / Blizzard / Storm are also captured cleanly
    if (wv.kind === WeatherKind.Blizzard || wv.kind === WeatherKind.Storm || isRaining(wv.kind) || isSnowing(wv.kind)) {
      view.weather.raining = true;
    }
  } else {
    const sheltered = (world.getField(self, Exposure, "sheltered") ?? 0) / 100;
    const wetness = world.getField(self, Exposure, "wetness") ?? 0;
    view.weather = { raining: isRaining(wv.kind) || isSnowing(wv.kind), wetness, sheltered };
  }

  // 2. Forest fire & burning structure detection (O(1) short-circuit when Burning store is empty)
  const burnStore = world.store(Burning);
  if (burnStore.size > 0) {
    const tfStore = world.store(Transform);
    const bpStore = world.store(BuildPiece);
    const r2 = HAZARD_TUNING.fireDetectRadius * HAZARD_TUNING.fireDetectRadius;
    let count = 0;
    let nearestDist2 = Infinity;
    let nearX = 0, nearY = 0;
    let repulseX = 0, repulseY = 0;
    let isStructure = false;

    for (const e of world.query([Burning, Transform])) {
      if (e === self) continue;
      const idx = entityIndex(e);
      if (!burnStore.read(idx, "lit")) continue;
      const s = tfStore.slot(idx);
      const bx = tfStore.data.x[s]!, by = tfStore.data.y[s]!;
      const dx = t.x - bx, dy = t.y - by;
      const d2 = dx * dx + dy * dy;
      if (d2 > r2) continue;
      count++;
      if (bpStore.has(idx)) isStructure = true;
      if (d2 < nearestDist2) { nearestDist2 = d2; nearX = bx; nearY = by; }
      const d = Math.sqrt(d2) || 0.25;
      const w = 1 / Math.max(0.5, d);
      repulseX += (dx / d) * w;
      repulseY += (dy / d) * w;
    }

    if (count > 0) {
      // Bias escape slightly upwind/crosswind so bots don't run downwind into spreading wildfire
      const windDir = wv.windDir ?? 0;
      const windSpeed = wv.windSpeed ?? 0;
      if (windSpeed > 0.2) {
        repulseX -= Math.cos(windDir) * 0.35;
        repulseY -= Math.sin(windDir) * 0.35;
      }
      const mag = Math.hypot(repulseX, repulseY) || 1;
      const ux = repulseX / mag, uy = repulseY / mag;
      view.fireHazard = {
        x: nearX,
        y: nearY,
        dist: Math.sqrt(nearestDist2),
        escapeX: t.x + ux * HAZARD_TUNING.fireSafeDistance,
        escapeY: t.y + uy * HAZARD_TUNING.fireSafeDistance,
        count,
        isStructure,
      };
    }
  }

  // 3. Dying home campfire check (reads already-scanned view.bs.fires — zero extra queries)
  if (view.woodSlot && !view.fireHazard) {
    const fires = view.bs?.fires;
    if (fires?.length) {
      for (const f of fires) {
        if (f.lit && f.fuelTicks > 0 && f.fuelTicks < HAZARD_TUNING.dyingFireTicks) {
          view.dyingFire = { id: f.id, x: f.x, y: f.y, fuelTicks: f.fuelTicks };
          break;
        }
      }
    }
  }
}

/** Check if a target point is dangerously close to an active fire hazard. */
export function isNearFireHazard(view: AgentWorldView, x: number, y: number): boolean {
  const fh = view.fireHazard;
  if (!fh) return false;
  const dx = x - fh.x, dy = y - fh.y;
  return dx * dx + dy * dy < 16; // within 4 tiles of nearest flame
}

export function hazardBehaviors(): GameBehavior[] {
  return [
    // Forest fire / burning structure evacuation — outranks work, gathering, and resting.
    {
      name: "evacuate_fire",
      chatOnStart: "fire_evac",
      inertia: 0.45,
      considerations: [
        {
          name: "fireClose",
          weight: 2.2,
          curve: { type: "step", at: 0.5 },
          input: (c: Ctx) => (c.world.fireHazard ? 1 : 0),
        },
      ],
      run: (c: Ctx, o) => {
        const fh = c.world.fireHazard;
        if (!fh) return false;
        const d = Math.hypot(c.self.x - fh.x, c.self.y - fh.y);
        if (d >= HAZARD_TUNING.fireSafeDistance) return false;
        goTo(c, o, fh.escapeX, fh.escapeY, 1.0);
        o.sprint = c.self.stamina > 0.12;
      },
    },

    // Severe storm / blizzard sheltering — respects archetype stormTolerance and works even without a finished base
    // (shelters at home roof, ruin shelter, or near a lit campfire).
    {
      name: "shelter_storm",
      chatOnStart: "shelter",
      inertia: 0.45,
      considerations: [
        {
          name: "stormUrgency",
          weight: 1.5,
          curve: { type: "linear", m: 1, b: 0 },
          input: (c: Ctx) => {
            if (c.world.fireHazard) return 0;
            if (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3)) return 0;
            return weatherShelterUrgency(c.world, c.agent);
          },
        },
        {
          name: "hasShelterTarget",
          curve: { type: "step", at: 0.5 },
          input: (c: Ctx) => (c.world.base || c.world.ruinBase ? 1 : 0),
        },
      ],
      run: (c: Ctx, o) => {
        if (c.world.fireHazard) return false;
        if ((c.world.weather?.sheltered ?? 0) >= 0.65 && (c.world.weatherSeverity ?? 0) > 0) {
          o.moveX = 0; o.moveY = 0;
          return;
        }
        if (weatherShelterUrgency(c.world, c.agent) <= 0.05) return false;
        const baseAnchor = c.world.base ?? c.world.ruinBase;
        const target = baseAnchor ? { x: baseAnchor.x + 1, y: baseAnchor.y + 1 } : c.world.fire;
        if (!target) return false;
        const d = goTo(c, o, target.x, target.y, 0.9);
        if (d < 1.2) { o.moveX = 0; o.moveY = 0; }
        else if (stuckOn(c, target.x, target.y)) return false;
      },
    },

    // Automatic campfire maintenance: refuel a dying lit campfire before it goes out.
    {
      name: "refuel_dying_fire",
      inertia: 0.3,
      considerations: [
        {
          name: "dyingFire",
          weight: 0.78,
          curve: { type: "step", at: 0.5 },
          input: (c: Ctx) => {
            if (!c.world.dyingFire || !c.world.woodSlot || c.world.fireHazard) return 0;
            if (c.world.plan?.step && c.world.plan.goal !== "idle") return 0;
            if (c.memory.nearest("zombie", c.self.x, c.self.y, 0.3)) return 0;
            return c.self.tick - c.bb.num("refuelDyingAt", -1e9) >= HAZARD_TUNING.refuelCooldownTicks ? 1 : 0;
          },
        },
      ],
      run: (c: Ctx, o) => {
        const f = c.world.dyingFire;
        const wood = c.world.woodSlot;
        if (!f || !wood || c.world.fireHazard) { c.bb.set("refuelStep", 0); return false; }
        if (goTo(c, o, f.x, f.y, 0.8) > 1.6) {
          if (stuckOn(c, f.x, f.y)) { c.bb.set("refuelDyingAt", c.self.tick); c.bb.set("refuelStep", 0); return false; }
          return;
        }
        o.moveX = 0; o.moveY = 0;
        const at = c.bb.num("refuelStepAt", -1e9);
        if (c.self.tick - at < 8) return;
        const step = c.self.tick - at > 60 ? 0 : c.bb.num("refuelStep");
        if (o.actions.some((a) => /^c(open|close|deposit|withdraw)(:|$)/.test(a))) return;
        c.bb.set("refuelStepAt", c.self.tick);
        c.bb.set("refuelStep", step + 1);
        if (step === 0) o.actions.push(`copen:${f.id}`);
        else if (step === 1) o.actions.push(`cdeposit:${f.id}:${wood.item}:${Math.min(6, wood.count)}`);
        else { o.actions.push(`cclose:${f.id}`); c.bb.set("refuelDyingAt", c.self.tick); c.bb.set("refuelStep", 0); return false; }
      },
    },
  ];
}
