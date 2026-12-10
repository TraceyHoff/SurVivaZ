/**
 * ADR-719: animal breeding genetics. Every animal carries five inherited trait multipliers
 * (health / speed / damage / fertility / produce) in the Genetics component. Wild spawns roll
 * theirs (health/speed/damage 0.92–1.08, fertility/produce 0.9–1.1, rngFor "animal.genetics");
 * a bred baby's traits are the midparent value with ±3% mutation, clamped to [0.82, 1.18]
 * ([0.8, 1.25] for fertility/produce), so bloodlines drift gradually and selection works over
 * generations. Traits fold into animalSkillMods (animal_skills.ts), so they surface in pet
 * stats, produce and breeding cooldowns with no extra plumbing; health also sets the
 * newborn's Health.max at spawn/birth. Coat/size visuals stay species-level in v1.
 */
import type { Entity, World } from "@engine/core";
import { Genetics } from "./components.js";

export interface GeneticsTraits { health: number; speed: number; damage: number; fertility: number; produce: number }
export const NEUTRAL_GENETICS: Readonly<GeneticsTraits> = Object.freeze({ health: 1, speed: 1, damage: 1, fertility: 1, produce: 1 });

export function geneticsOf(world: World, e: Entity): GeneticsTraits {
  if (!world.isRegistered(Genetics) || !world.has(e, Genetics)) return { ...NEUTRAL_GENETICS };
  const g = world.get(e, Genetics)!;
  return { health: g.health, speed: g.speed, damage: g.damage, fertility: g.fertility, produce: g.produce };
}

export function applyGenetics(world: World, e: Entity, t: GeneticsTraits): void {
  if (world.has(e, Genetics)) world.set(e, Genetics, { ...t });
  else world.add(e, Genetics, { ...t });
}

/** Fresh roll for a wild spawn. */
export function rollGenetics(world: World, e: Entity): GeneticsTraits {
  const r = world.rngFor("animal.genetics", e);
  return {
    health: 0.92 + 0.16 * r.next(),
    speed: 0.92 + 0.16 * r.next(),
    damage: 0.92 + 0.16 * r.next(),
    fertility: 0.9 + 0.2 * r.next(),
    produce: 0.9 + 0.2 * r.next(),
  };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Midparent inheritance with a small mutation, per trait. */
export function inheritGenetics(world: World, baby: Entity, m: Entity, f: Entity): GeneticsTraits {
  const gm = geneticsOf(world, m);
  const gf = geneticsOf(world, f);
  const r = world.rngFor("animal.genetics", baby);
  const inh = (a: number, b: number, lo: number, hi: number): number => clamp(((a + b) / 2) * (0.97 + 0.06 * r.next()), lo, hi);
  return {
    health: inh(gm.health, gf.health, 0.82, 1.18),
    speed: inh(gm.speed, gf.speed, 0.82, 1.18),
    damage: inh(gm.damage, gf.damage, 0.82, 1.18),
    fertility: inh(gm.fertility, gf.fertility, 0.8, 1.25),
    produce: inh(gm.produce, gf.produce, 0.8, 1.25),
  };
}
