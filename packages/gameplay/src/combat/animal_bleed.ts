/**
 * ADR-861: animal bleeding — the mechanical half of the piercing rule for creatures.
 *
 * Animals hold no Diseases component (no Survival), and pulling them into diseaseSystem would drag
 * the whole exposure/transmission machinery along for a single drain — so a pierced animal instead
 * gets a lightweight bleed kept in this world resource: entity -> tick the bleed stops. The store is
 * sim-local (not networked, not persisted — animals are neither), holds ONLY animals currently
 * bleeding, and the per-tick system iterates just those entries: no world scan, no new component,
 * no schema change. Zombies never enter the store (their ichor is visual flavour only).
 *
 * The drain writes Health directly (the diseaseSystem pattern); vitals' deathSystem turns hp <= 0
 * into a death with the usual loot, so a tracked, bleeding-out deer dies like any other kill.
 * Re-piercing refreshes the window. Death, expiry or destruction prunes the entry.
 */
import { DEFAULT_TICK_HZ, defineResource, type Entity, type World } from "@engine/core";
import { Animal, Dead, Health, Zombie } from "../components.js";
import { gameplayDefs, isAuthority } from "../config.js";

export class AnimalBleedStore {
  /** Bleeding animal -> tick at which the bleed stops. Only live bleeds are ever present. */
  readonly untilTick = new Map<Entity, number>();
}
const AnimalBleedRes = defineResource<AnimalBleedStore>("gameplay.AnimalBleed");
/** The world's animal-bleed store (created on first use). */
export function animalBleed(world: World): AnimalBleedStore {
  let s = world.getResource(AnimalBleedRes);
  if (!s) world.setResource(AnimalBleedRes, (s = new AnimalBleedStore()));
  return s;
}
/** True while the animal carries a live bleed. */
export function isAnimalBleeding(world: World, e: Entity): boolean {
  const until = animalBleed(world).untilTick.get(e);
  return until !== undefined && world.tick < until;
}
/**
 * Start (or refresh) an animal's bleed after a piercing hit that dealt at least the tuned floor.
 * Called from applyDamage (outermost call, target survived). Zombies and non-animals are refused.
 */
export function startAnimalBleed(world: World, e: Entity, amount: number): void {
  if (!world.has(e, Animal) || world.has(e, Zombie) || world.has(e, Dead)) return;
  const tun = gameplayDefs(world).diseaseTuning.animalBleed;
  if (amount < tun.minDamage) return;
  animalBleed(world).untilTick.set(e, world.tick + Math.max(1, Math.round(tun.durationSeconds * DEFAULT_TICK_HZ)));
}
/** Per-tick drain over currently-bleeding animals only (authority). Registered after diseases,
 * before death, so a bleed-out is picked up by deathSystem on the same tick. */
export function animalBleedSystem(world: World, dt: number): void {
  if (!isAuthority(world) || world.isReplaying) return;
  const store = world.getResource(AnimalBleedRes); if (!store || store.untilTick.size === 0) return;
  const dps = gameplayDefs(world).diseaseTuning.animalBleed.dps;
  for (const [e, until] of store.untilTick) {
    if (!world.isAlive(e) || world.has(e, Dead) || !world.has(e, Health) || world.tick >= until) { store.untilTick.delete(e); continue; }
    const hp = world.getField(e, Health, "hp")!;
    world.setField(e, Health, "hp", Math.max(0, hp - dps * dt));
  }
}
