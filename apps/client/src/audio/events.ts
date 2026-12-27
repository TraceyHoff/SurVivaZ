/**
 * ADR-117 / ADR-824 gameplay -> sound event mapping. Runs on the client against replicated state only (snapshot diffs of
 * networked components), so every peer hears the same events with no new netcode traffic. Pure: the director takes
 * plain per-frame entity snapshots (see snapshot.ts) and returns one-shot events + the set of desired loops.
 */
import type { Vec2 } from "./spatial.js";
import { isAudibleAt, type SoundTier } from "./distance.js";

export type EntKind = "player" | "zombie" | "animal" | "vehicle" | "piece" | "node" | "crop" | "explosive" | "fire" | "lootbag";
export type PowerAudioKind = "generator" | "wind_turbine" | "waterwheel" | "machine" | "sprinkler" | "switch";

export interface EntSnap {
  id: number; kind: EntKind; x: number; y: number; z: number;
  /** player: weapon class of the held item; zombie: kind (walker/runner/brute/snuffer); animal: species; vehicle: class; piece: key; node: gather class. */
  sub: string;
  anim?: number; animStart?: number; hp?: number; dead?: boolean; indoors?: boolean;
  door?: number; lit?: number; material?: string; tier?: number; burning?: boolean; working?: boolean;
  crop?: { kind: number; stage: number; water: number; fertilized?: boolean };
  reload?: number; charge?: number; ready?: number; amount?: number;
  vehicle?: { speed: number; maxSpeed: number; engineOn: boolean; seats: number; lights: boolean; hitched?: boolean };
  riding?: { speed: number };
  power?: { on: boolean; active: boolean; kind: PowerAudioKind };
  crafting?: { recipe: number; start: number; total: number; cooking: boolean; pickling?: boolean };
  hunger?: number; thirst?: number; level?: number; combatTag?: boolean; local?: boolean; surface?: string; explosiveFire?: boolean; coughing?: boolean;
}
export interface SoundEvent { key: string; pos?: Vec2; indoors?: boolean; gain?: number; pitch?: number; delay?: number; /** ADR-214: EntSnap id of the emitter (VFX facing / attribution). */ src?: number;
  /** ADR-828: contextual loudness tier override (e.g. running / crouched footsteps). */ tier?: SoundTier }
export interface LoopSpec { id: string; key: string; pos?: Vec2; indoors?: boolean; gain: number; pitch?: number; tier?: SoundTier }
/**
 * ADR-828: how far (tiles) the director listens for each emitter kind. Quiet/normal sounds are only ever audible within the
 * 26-tile snapshot ring; kinds that can make LOUD sounds are snapshotted farther (see snapshot.ts FAR_RADIUS) and heard that far.
 * Whether a particular sound is actually audible is decided per key by distance.ts (tier table), not by this reach.
 */
export const REACH: Readonly<Partial<Record<EntKind, number>>> = { player: 64, explosive: 64, vehicle: 40, animal: 40, fire: 40 };

/** Anim ids (core AnimState, wire-stable). */
export const A = {
  Idle: 0, Walk: 1, Run: 2, Attack: 3, Hurt: 4, Die: 5, Gather: 6, Build: 7, Eat: 8,
  Swim: 14, Punch: 15, Harvest: 16, Chop: 17, Mine: 18, Drink: 19,
  Block: 20, Aim: 21, Crouch: 22, Carry: 23, Sleep: 24, BlockHit: 25,
} as const;
/** ADR-388: crouched footsteps are quieter (client SFX only; zombie hearing is NoiseLevel). */
export const CROUCH_STEP_GAIN = 0.45;
const RANGED = new Set(["bow", "crossbow", "sling", "pistol", "rifle", "autorifle", "shotgun", "musket"]);
const DRAWN_VEHICLES = new Set(["wagon", "cart", "carriage", "chariot"]);
const FAMILY_CLASS: Record<string, string> = { sword: "blade", knife: "blade", dagger: "blade", machete: "blade", bayonet: "blade", bat: "blunt", mace: "blunt", maul: "blunt",
  axe: "axe", throwing_axe: "axe", pickaxe: "pickaxe", spear: "spear", shovel: "shovel", bow: "bow", crossbow: "crossbow", sling: "sling", pistol: "pistol", rifle: "rifle", autorifle: "autorifle", shotgun: "shotgun", musket: "musket" };
/** Item family -> weapon sound class ("fists" when empty / non-weapon). */
export const weaponClass = (family: string | undefined): string => (family && FAMILY_CLASS[family]) || "fists";
export const isRanged = (cls: string): boolean => RANGED.has(cls);

export interface SurfaceOpts { snow?: number; ash?: boolean; ice?: boolean }
/** Terrain tile id + floor material + environmental overlays -> footstep surface (ADR-824: snow, ash, ice, mud, metal). */
export function surfaceOf(tile: number, floorMaterial?: string, opts?: SurfaceOpts): string {
  if (floorMaterial) {
    if (floorMaterial === "metal") return "metal";
    if (floorMaterial === "stone") return "stone";
    return "wood";
  }
  if (opts?.ice) return "ice";
  if (opts?.ash) return "ash";
  if (tile === 1 || tile === 8) return "water";
  if (tile === 9) return "mud";
  if ((opts?.snow ?? 0) > 0.15) return "snow";
  return tile === 2 ? "sand" : tile === 3 ? "grass" : tile === 4 || tile === 7 ? "dirt" : tile === 5 ? "stone" : "grass";
}
/** Tier index (twig wood stone metal reinforced) -> material (preserves tier 0/1 -> "wood" for build.place/break). */
export const tierMaterial = (tier: number): string => (tier <= 1 ? "wood" : tier === 2 ? "stone" : "metal");
/** Door material from tier index (includes "twig" for tier 0). */
export const doorTierMaterial = (tier: number | undefined): "twig" | "wood" | "stone" | "metal" | undefined =>
  tier === undefined ? undefined : tier === 0 ? "twig" : tier === 1 ? "wood" : tier === 2 ? "stone" : "metal";
/** ADR-314 / ADR-824: door SFX class for piece key + optional material. */
export const doorSfxClass = (pieceKey: string, material?: string): "hatch" | "gate" | "twig" | "stone" | "metal" | "swing" => {
  if (pieceKey.includes("hatch")) return "hatch";
  if (pieceKey === "gate_clan" || pieceKey === "fence_gate") return "gate";
  if (material === "twig" || material === "stone" || material === "metal") return material;
  return "swing";
};
/** Bank key for a door state change (supports hatch, gate, twig, stone, metal, and wood swing). */
export const doorSfxKey = (pieceKey: string, open: boolean, material?: string): string => {
  const cls = doorSfxClass(pieceKey, material);
  if (cls === "hatch") return "door.hatch";
  return `door.${open ? "open" : "close"}.${cls}`;
};
export const STEP_DIST = { walk: 0.95, run: 1.35, zombie: 1.1, animal: 0.8, mount: 1.25 };

interface Mem {
  stepAcc: number; lastX: number; lastY: number; nextVocal: number; lastChase: number; lastAttackAt: number;
  nextSnore: number; nextCreak: number; nextPaddle: number; nextCough: number;
}
export interface DirectorCtx { now: number; listener: Vec2; hearing?: number; rng?: () => number; raining?: boolean }

export class AudioDirector {
  private prev = new Map<number, EntSnap>();
  private mem = new Map<number, Mem>();
  private startedAt: number | undefined;
  private wasRaining = false;
  /** Seconds after the first frame during which spawns/despawns (initial interest load) are silent. */
  settleSec = 2;
  private m(e: EntSnap, now: number, rng: () => number): Mem {
    let r = this.mem.get(e.id);
    if (!r) {
      r = {
        stepAcc: 0, lastX: e.x, lastY: e.y, nextVocal: now + 3 + rng() * 10, lastChase: -99, lastAttackAt: -99,
        nextSnore: now + 12 + rng() * 16, nextCreak: now + 4 + rng() * 6, nextPaddle: now + 0.6, nextCough: now + 8 + rng() * 12,
      };
      this.mem.set(e.id, r);
    }
    return r;
  }

  step(cur: readonly EntSnap[], c: DirectorCtx): { events: SoundEvent[]; loops: LoopSpec[] } {
    const rng = c.rng ?? Math.random; const now = c.now; this.startedAt ??= now; const hear = c.hearing ?? 22;
    const settled = now - this.startedAt >= this.settleSec;
    const out: SoundEvent[] = []; const loops: LoopSpec[] = [];
    const curMap = new Map(cur.map((e) => [e.id, e]));
    const near = (e: { x: number; y: number }, r = hear): boolean => Math.hypot(e.x - c.listener.x, e.y - c.listener.y) <= r;
    const reach = (e: EntSnap): number => Math.max(hear, REACH[e.kind] ?? 0);
    /** ADR-828: events beyond their key's audible range are never emitted (saves the per-frame event budget and mixer work). */
    const at = (e: EntSnap, key: string, extra: Partial<SoundEvent> = {}): void => {
      if (!isAudibleAt(key, Math.hypot(e.x - c.listener.x, e.y - c.listener.y), undefined, extra.tier)) return;
      out.push({ key, pos: { x: e.x, y: e.y }, indoors: !!e.indoors, src: e.id, ...extra });
    };
    const vocalKey = (e: EntSnap, what: string): string | undefined => e.kind === "player" ? `player.${what}` : e.kind === "zombie" ? `zombie.${e.sub}.${what}` : e.kind === "animal" ? `animal.${e.sub}.${what}` : undefined;
    const attackers: EntSnap[] = [];
    let spawnCount = 0; for (const e of cur) if (!this.prev.has(e.id)) spawnCount++;
    const bulkSpawn = spawnCount > 6;

    // Count nearby active wildfire/burning tiles for wildfire roar bed
    let burningFires = 0;
    let firstWildfire: EntSnap | undefined;
    for (const e of cur) {
      if ((e.kind === "fire" && e.lit) || (e.kind === "piece" && e.burning)) {
        if (near(e, reach(e))) { burningFires++; firstWildfire ??= e; }
      }
    }
    if (burningFires >= 3 && firstWildfire) {
      loops.push({ id: "wildfire:roar", key: "wildfire.roar", pos: { x: firstWildfire.x, y: firstWildfire.y }, indoors: false, gain: Math.min(1, 0.55 + burningFires * 0.08) });
    }
    // Rain starting on active fire -> wildfire.sizzle_rain
    const rainStarted = !!c.raining && !this.wasRaining;
    this.wasRaining = !!c.raining;
    if (rainStarted && firstWildfire) at(firstWildfire, "wildfire.sizzle_rain", { gain: 0.85 });

    for (const e of cur) {
      const p = this.prev.get(e.id); const mem = this.m(e, now, rng); const audible = near(e, reach(e));
      const animStarted = p !== undefined && e.anim !== undefined && (e.anim !== p.anim || e.animStart !== p.animStart);
      const fresh = !p && settled && !bulkSpawn && near(e, 12);

      // ---- mounts: mount/dismount + hoofbeats / gallop ----
      if (e.kind === "player" && audible) {
        if (p && !p.riding && e.riding) at(e, "mount.mount");
        else if (p && p.riding && !e.riding) at(e, "mount.dismount");
        if (e.riding && e.riding.speed >= 4.5 && !e.dead) {
          loops.push({ id: `mount:${e.id}:gallop`, key: "mount.gallop", pos: { x: e.x, y: e.y }, indoors: !!e.indoors, gain: 0.85, pitch: Math.min(1.25, 0.85 + e.riding.speed * 0.05) });
        }
      }

      // ---- water splash entry ----
      if (e.kind === "player" && p && audible && !e.dead) {
        const wasWater = p.surface === "water" || p.anim === A.Swim;
        const nowWater = e.surface === "water" || e.anim === A.Swim;
        if (!wasWater && nowWater) at(e, "water.splash.enter");
      }

      // ---- footsteps (distance travelled; players by surface or mount hoof, zombies shuffle, animals light) ----
      if (e.kind === "player" || e.kind === "zombie" || e.kind === "animal") {
        const d = Math.hypot(e.x - mem.lastX, e.y - mem.lastY); mem.lastX = e.x; mem.lastY = e.y;
        if (d < 3 && !e.dead && audible) {
          mem.stepAcc += d;
          const swim = e.anim === A.Swim; const run = e.anim === A.Run;
          const mounted = e.kind === "player" && !!e.riding;
          const galloping = mounted && (e.riding!.speed >= 4.5);
          const stride = swim ? 1.6 : mounted ? STEP_DIST.mount : e.kind === "zombie" ? STEP_DIST.zombie : e.kind === "animal" ? STEP_DIST.animal : run ? STEP_DIST.run : STEP_DIST.walk;
          if (!galloping && mem.stepAcc >= stride) {
            mem.stepAcc = 0;
            const surf = e.surface ?? "grass";
            const key = swim ? "footstep.swim"
              : mounted ? `mount.hoof.${surf}`
              : e.kind === "zombie" ? "footstep.zombie"
              : e.kind === "animal" ? "footstep.animal"
              : surf === "water" ? "water.wade"
              : `footstep.${surf}`;
            const crouch = e.anim === A.Crouch;
            // ADR-828: crouched steps carry less (intimate), running steps carry farther (normal) than the default walking (quiet) tier.
            const tier: SoundTier | undefined = crouch ? "intimate" : run && !mounted && !swim && e.kind !== "animal" ? "normal" : undefined;
            if (e.kind !== "animal" || near(e, 8)) at(e, key, { gain: crouch ? CROUCH_STEP_GAIN : run ? 1.15 : 1, ...(tier ? { tier } : {}) });
          }
        } else if (d >= 3) mem.stepAcc = 0;
      }

      // ---- shield block & block hit ----
      if (animStarted && e.anim === A.Block && audible) at(e, "combat.block.raise");
      if (animStarted && e.anim === A.BlockHit && audible) at(e, "combat.block.hit");

      // ---- bed sleeping (ADR-818 / ADR-824) ----
      if (e.kind === "player" && audible && !e.dead) {
        const wasSleep = p?.anim === A.Sleep;
        const isSleep = e.anim === A.Sleep;
        if (p && !wasSleep && isSleep) {
          at(e, "sleep.tuck_in");
          if (e.local && rng() < 0.45) at(e, "sleep.yawn", { gain: 0.75 });
          mem.nextSnore = now + 12 + rng() * 16;
        } else if (p && wasSleep && !isSleep) {
          at(e, "sleep.wake");
        }
        if (isSleep) {
          loops.push({ id: `sleep:${e.id}`, key: "sleep.breathe", pos: { x: e.x, y: e.y }, indoors: !!e.indoors, gain: 0.5 });
          if (now >= mem.nextSnore) {
            mem.nextSnore = now + 12 + rng() * 16;
            at(e, "sleep.snore", { gain: 0.55 });
          }
        }
      }

      // ---- respiratory cough ----
      if (e.kind === "player" && e.coughing && audible && !e.dead && now >= mem.nextCough) {
        mem.nextCough = now + 10 + rng() * 14;
        at(e, "player.cough", { gain: 0.7 });
      }

      // ---- attacks ----
      if (animStarted && (e.anim === A.Attack || e.anim === A.Punch)) {
        mem.lastAttackAt = now; attackers.push(e);
        if (audible) {
          if (e.kind === "player") { const cls = e.anim === A.Punch ? "fists" : e.sub; at(e, isRanged(cls) ? `weapon.fire.${cls}` : `combat.swing.${cls}`); }
          else if (e.kind === "zombie") at(e, `zombie.${e.sub}.attack`);
          else if (e.kind === "animal") at(e, "animal.attack");
        }
      } else if (now - mem.lastAttackAt < 0.7) attackers.push(e);
      if (!audible) { continue; }

      // ---- gather / build / eat anims ----
      if (animStarted && (e.anim === A.Gather || e.anim === A.Harvest || e.anim === A.Chop || e.anim === A.Mine)) { const node = nearest(cur, e, "node", 2.5); at(e, node ? `gather.${node.sub}` : "gather.harvest"); }
      if (animStarted && e.anim === A.Eat && e.kind === "player" && !e.local) at(e, "consume.eat");
      if (animStarted && e.anim === A.Drink && e.kind === "player" && !e.local) at(e, "consume.drink");
      if (e.local && p) {
        if (e.hunger !== undefined && p.hunger !== undefined && e.hunger - p.hunger >= 2) at(e, "consume.eat");
        if (e.thirst !== undefined && p.thirst !== undefined && e.thirst - p.thirst >= 2) at(e, "consume.drink");
        if (e.level !== undefined && p.level !== undefined && e.level > p.level) out.push({ key: "ui.levelup" });
      }

      // ---- weapons: reload / bow draw ----
      if (e.kind === "player" && p) {
        if ((e.reload ?? 0) > (p.reload ?? 0)) at(e, `weapon.reload.${e.sub}`);
        if ((e.charge ?? 0) > (p.charge ?? 0) && (e.sub === "bow" || e.sub === "crossbow")) at(e, "weapon.draw.bow");
      }

      // ---- crafting / cooking / preserves ----
      if (e.crafting) {
        if (!p?.crafting || p.crafting.start !== e.crafting.start) at(e, e.crafting.cooking ? "fire.ignite" : "craft.start", e.crafting.cooking ? { gain: 0.3 } : {});
        loops.push({ id: `craft:${e.id}`, key: e.crafting.cooking ? "cook.sizzle" : "craft.loop", pos: { x: e.x, y: e.y }, indoors: !!e.indoors, gain: 1 });
      } else if (p?.crafting) {
        at(e, p.crafting.pickling ? "preserve.jar_seal" : p.crafting.cooking ? "cook.complete" : "craft.complete");
      }
      if (e.kind === "piece" && p && e.working && !p.working) {
        if (/drying_rack/.test(e.sub)) at(e, "preserve.dry_hang");
        else if (/salt_barrel|curing_box/.test(e.sub)) at(e, "preserve.salt_scoop");
      }

      // ---- damage / repair / upgrade / death ----
      if (p && e.hp !== undefined && p.hp !== undefined && e.hp < p.hp - 1e-3 && !e.dead) {
        if (e.kind === "piece") at(e, "combat.hit.structure");
        else { const atk = nearestOf(attackers.length ? attackers : cur.filter((o) => o.id !== e.id && (o.anim === A.Attack || o.anim === A.Punch)), e, 3, e.id);
          const cls = atk?.kind === "player" ? (atk.anim === A.Punch ? "fists" : atk.sub) : undefined;
          at(e, cls === "fists" ? "combat.punch.hit" : cls === undefined ? "combat.hit" : isRanged(cls) ? (cls === "bow" || cls === "crossbow" || cls === "sling" ? "combat.hit.arrow" : "combat.hit.bullet") : `combat.hit.${cls}`);
          const v = vocalKey(e, "hurt"); if (v) at(e, v); }
      }
      if (e.kind === "piece" && p) {
        if (e.tier !== undefined && p.tier !== undefined && e.tier > p.tier) at(e, "build.upgrade");
        else if (e.hp !== undefined && p.hp !== undefined && e.hp > p.hp + 1 && !e.burning) at(e, "build.repair");
      }
      if (e.dead && p && !p.dead) { const v = vocalKey(e, "death"); if (v) at(e, v); if (e.local) out.push({ key: "music.stinger.death" }); }

      // ---- vocals: zombie groans/growls, animal calls ----
      if ((e.kind === "zombie" || e.kind === "animal") && !e.dead) {
        if (e.kind === "zombie" && e.anim === A.Run && p?.anim !== A.Run && now - mem.lastChase > 4) { mem.lastChase = now; at(e, `zombie.${e.sub}.chase`); mem.nextVocal = now + 4 + rng() * 6; }
        else if (now >= mem.nextVocal) { mem.nextVocal = now + (e.kind === "zombie" ? 5 + rng() * 10 : 10 + rng() * 20); at(e, `${e.kind}.${e.sub}.idle`); } // ADR-828: range is the key's tier (rabbit quiet, deer normal, bear loud), not a flat 12
      }

      // ---- doors (tier-aware: twig/wood/stone/metal/gate/hatch) ----
      if (p && e.door !== undefined && p.door !== undefined && e.door !== p.door) {
        const dMat = e.tier !== undefined ? doorTierMaterial(e.tier) : e.material;
        at(e, doorSfxKey(e.sub, !!e.door, dMat));
      }

      // ---- fire, wildfire, and burning structures ----
      if (e.lit !== undefined) {
        if (p && p.lit !== undefined && e.lit && !p.lit) at(e, e.kind === "fire" && e.sub.includes("tree") ? "wildfire.ignite_tree" : "fire.ignite");
        if (fresh && e.kind === "fire" && e.lit && e.sub.includes("tree")) at(e, "wildfire.ignite_tree");
        if (p && p.lit && !e.lit) { const snuffer = cur.find((o) => o.kind === "zombie" && o.sub === "snuffer" && Math.hypot(o.x - e.x, o.y - e.y) < 3.5);
          if (snuffer) { at(snuffer, "zombie.snuffer.snuff"); at(e, "fire.snuffed"); } else at(e, "fire.extinguish"); }
        if (e.lit) {
          const fireKey = e.kind === "fire" ? (burningFires >= 3 ? "wildfire.ember" : "fire.burning") : "fire.crackle";
          loops.push({ id: `fire:${e.id}`, key: fireKey, pos: { x: e.x, y: e.y }, indoors: !!e.indoors, gain: 1 });
        }
      }
      if (e.kind === "piece" && e.burning && e.material !== "stone" && e.material !== "metal") {
        loops.push({ id: `burn:${e.id}`, key: "wildfire.ember", pos: { x: e.x, y: e.y }, indoors: !!e.indoors, gain: 0.7 });
        if (now >= mem.nextCreak) { mem.nextCreak = now + 4 + rng() * 6; at(e, "structure.burn.creak"); }
      }

      // ---- power & electricity loops + switches (ADR-590 / ADR-824) ----
      if (e.power) {
        if (p?.power && e.power.on !== p.power.on) at(e, "power.switch");
        if (e.power.active && e.power.kind !== "switch") {
          loops.push({ id: `pow:${e.id}`, key: `power.${e.power.kind}.loop`, pos: { x: e.x, y: e.y }, indoors: !!e.indoors, gain: 0.75 });
        }
      }

      // ---- defenses, crops, nodes, pieces, explosives, lootbags ----
      if (p && e.ready !== undefined && p.ready !== undefined && e.ready > p.ready) at(e, e.sub === "tripwire_alarm" ? "alarm.tripwire" : e.sub === "security_camera" ? "alarm.camera" : e.sub.includes("trap") ? (e.sub.includes("spike") ? "trap.spike" : "trap.snap") : e.sub.includes("gun") ? "turret.fire.gun" : "turret.fire");
      if (e.kind === "crop" && e.crop) {
        if (fresh) at(e, e.crop.kind === 0 ? "farm.till" : "farm.plant");
        else if (p?.crop) {
          if (p.crop.kind === 0 && e.crop.kind !== 0) at(e, "farm.plant");
          if (e.crop.water > p.crop.water + 5) at(e, "farm.water");
          if (e.crop.stage > p.crop.stage && near(e, 6)) at(e, "farm.grow");
          if (e.crop.fertilized && !p.crop.fertilized) at(e, "farm.fertilize");
        }
      }
      if (e.kind === "node" && p && (p.amount ?? 0) > 0 && e.amount === 0) at(e, e.sub === "chop" ? "gather.tree_fall" : e.sub === "mine" ? "gather.rock_break" : "gather.harvest");
      if (e.kind === "piece" && fresh && !e.sub.includes("crop")) at(e, `build.place.${e.material ?? "wood"}`);
      if (e.kind === "lootbag" && fresh && near(e, 3)) at(e, "item.drop");
      if (e.kind === "explosive") loops.push({ id: `fuse:${e.id}`, key: "explosive.fuse", pos: { x: e.x, y: e.y }, gain: 1 });

      // ---- vehicles: bicycles, wagons/carts, boats, and combustion vehicles ----
      if (e.kind === "vehicle" && e.vehicle) {
        const v = e.vehicle; const ratio = v.maxSpeed > 0 ? Math.min(1, Math.abs(v.speed) / v.maxSpeed) : 0; const pos = { x: e.x, y: e.y };
        if (p?.vehicle && v.hitched !== undefined && p.vehicle.hitched !== undefined && v.hitched !== p.vehicle.hitched) at(e, "vehicle.hitch");
        if (e.sub === "bicycle") {
          if (ratio > 0.05) loops.push({ id: `bike:${e.id}`, key: "vehicle.bicycle.ride", pos, gain: 0.4 + 0.6 * ratio, pitch: 0.8 + 0.6 * ratio });
        } else if (DRAWN_VEHICLES.has(e.sub)) {
          // ADR-824: wagons/carts/carriages/chariots roll & creak, never combustion engine!
          if (ratio > 0.05) {
            loops.push({ id: `wagon:${e.id}:roll`, key: "vehicle.wagon.roll", pos, gain: 0.35 + 0.65 * ratio, pitch: 0.85 + 0.35 * ratio });
            if (now >= mem.nextCreak) { mem.nextCreak = now + 3 + rng() * 5; at(e, "vehicle.wagon.creak", { gain: 0.55 }); }
          }
        } else if (e.sub === "boat") {
          // ADR-824: motorized boat vs paddled boat + water wake
          if (v.engineOn) {
            const rpm = 0.8 + 0.8 * ratio;
            loops.push({ id: `boat:${e.id}:motor`, key: "vehicle.boat.motor", pos, gain: Math.max(0.25, 0.4 + 0.6 * ratio), pitch: rpm });
          } else if (ratio > 0.05 && now >= mem.nextPaddle) {
            mem.nextPaddle = now + Math.max(0.55, 1.3 - 0.55 * ratio);
            at(e, "vehicle.boat.paddle", { gain: 0.6 + 0.3 * ratio });
          }
          if (ratio > 0.05) loops.push({ id: `boat:${e.id}:wake`, key: "vehicle.boat.wake", pos, gain: 0.3 + 0.7 * ratio });
        } else if (e.sub !== "trailer") {
          if (p?.vehicle && v.engineOn !== p.vehicle.engineOn) at(e, v.engineOn ? "vehicle.engine.start" : "vehicle.engine.stop");
          if (v.engineOn) { const rpm = 0.8 + 0.8 * ratio;
            loops.push({ id: `veh:${e.id}:idle`, key: `vehicle.${e.sub}.idle`, pos, gain: Math.max(0.15, 1 - ratio), pitch: rpm });
            if (ratio > 0.05) loops.push({ id: `veh:${e.id}:rev`, key: `vehicle.${e.sub}.rev`, pos, gain: ratio, pitch: rpm }); }
          if (p?.vehicle && v.lights !== p.vehicle.lights && near(e, 6)) at(e, "vehicle.headlights");
        }
        if (p?.vehicle && v.seats !== p.vehicle.seats) at(e, e.sub === "bicycle" ? "vehicle.bicycle.mount" : DRAWN_VEHICLES.has(e.sub) || e.sub === "boat" ? "vehicle.wagon.creak" : v.seats > p.vehicle.seats ? "vehicle.door.close" : "vehicle.door.open");
      }
    }

    // ---- despawns: explosions (+ debris), burning structure collapse, broken pieces, picked-up loot ----
    let gone = 0; for (const id of this.prev.keys()) if (!curMap.has(id)) gone++;
    if (settled && gone <= 6) for (const [id, p] of this.prev) {
      if (curMap.has(id) || !near(p, reach(p))) continue;
      if (p.kind === "explosive") {
        at(p, p.explosiveFire ? "explosion.fire" : "explosion", { gain: 1 });
        at(p, "explosion.debris", { gain: 0.75, delay: 0.22 });
      } else if (p.kind === "piece" && !p.sub.includes("crop")) {
        if (p.burning && p.material !== "stone" && p.material !== "metal") at(p, "structure.burn.collapse", { gain: 0.95 });
        else at(p, `build.break.${p.material ?? "wood"}`);
      } else if (p.kind === "lootbag" && near(p, 2.5)) at(p, "item.pickup");
    }
    for (const id of this.mem.keys()) if (!curMap.has(id)) this.mem.delete(id);
    this.prev = curMap;
    // ADR-828: positional loops beyond their key's audible range are dropped here (LoopSet fades a live one out and restarts it on return).
    let kept = 0; for (const l of loops) if (!l.pos || isAudibleAt(l.key, Math.hypot(l.pos.x - c.listener.x, l.pos.y - c.listener.y), undefined, l.tier)) loops[kept++] = l;
    loops.length = kept;
    return { events: out, loops };
  }
}
function nearest(all: readonly EntSnap[], e: EntSnap, kind: EntKind, r: number): EntSnap | undefined { return nearestOf(all.filter((o) => o.kind === kind), e, r, e.id); }
function nearestOf(all: readonly EntSnap[], e: { x: number; y: number }, r: number, not: number): EntSnap | undefined {
  let best: EntSnap | undefined; let bd = r; for (const o of all) { if (o.id === not) continue; const d = Math.hypot(o.x - e.x, o.y - e.y); if (d <= bd) { bd = d; best = o; } } return best;
}

/** ADR-824: map client-initiated gameplay command names (+ optional target piece/item hint) to immediate feedback SFX/UI keys. */
export function commandAudioKey(cmdName: string, targetHint?: string): string | undefined {
  switch (cmdName) {
    case "gameplay.openContainer": return targetHint && /cold_store|icebox|freezer/i.test(targetHint) ? "placeable.cold_store.open" : "container.open";
    case "gameplay.closeContainer": return targetHint && /cold_store|icebox|freezer/i.test(targetHint) ? "placeable.cold_store.close" : "container.close";
    case "gameplay.queueCraft": return "ui.craft_queue";
    case "gameplay.demolish":
    case "gameplay.reclaim": return "build.demolish";
    case "gameplay.upgrade": return "build.upgrade";
    case "gameplay.repair": return "build.repair";
    case "gameplay.itemRepair": return "item.repair";
    case "gameplay.dropItem": return "item.drop";
    case "gameplay.placeMapMarker": return "ui.map_pin";
    case "gameplay.fish": return "fishing.cast";
    case "gameplay.ropeLead": return "rope.tie";
    case "gameplay.petCommand":
    case "gameplay.petGuard": return "pet.whistle";
    case "gameplay.petOffer": return "pet.tame";
    case "gameplay.powerToggle":
    case "gameplay.setThermostat": return "power.switch";
    case "gameplay.vehicleHitch":
    case "gameplay.vehicleUnhitch": return "vehicle.hitch";
    case "gameplay.buyFromStall": return "trade.coin";
    case "gameplay.openStall": return "trade.stall_bell";
    case "gameplay.lockDoor": return "door.locked";
    case "gameplay.boil": return "well.draw";
    case "gameplay.use":
      if (targetHint && /bandage|medkit|poultice/i.test(targetHint)) return "medical.bandage";
      if (targetHint && /fertiliz|compost|manure/i.test(targetHint)) return "farm.fertilize";
      if (targetHint && /grenade|molotov|throw|rock|spear|flask/i.test(targetHint)) return "weapon.throw";
      if (targetHint && /rope|lasso/i.test(targetHint)) return "rope.throw";
      return undefined;
    default: return undefined;
  }
}
