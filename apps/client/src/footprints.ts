/**
 * ADR-455: footprints in snow and mud — CLIENT-SIDE ONLY transient decals.
 *
 * Why client-side: the net client never steps the gameplay sim (packages/net/src/client.ts is a
 * snapshot/interpolation client), so a sim-side footprint store would live only on the server and
 * never reach any screen; sharing footprints as world state would need per-step entity replication,
 * which the batch's cost rule forbids. So each client stamps its own footprints from the replicated
 * state it already has (mover Transforms, per-chunk wetness via the networked ChunkSurface, season
 * snow cover) and draws them as one-frame VFX overlays (the StallLayer pattern: replaced before each
 * render, sharing the lit, depth-sorted sprite batch). No sim state, no replication, no persistence —
 * a footprint is gone on reload, which is correct for something that fades in 60 s.
 *
 * Sampling: every sampleTicks (5 ticks = 0.25 s) the client samples movers (players + bots via
 * Survival, animals via Animal, zombies via Zombie) near the local player. A mover stamps its tile
 * only when it ENTERED a new tile since the last sample and the surface qualifies (ground snow cover
 * >= snowCover, or the chunk wetness >= wetness). Standing still stamps nothing; a footprint under a
 * stationary mover is never refreshed. Prints fade linearly over fadeSeconds and are pruned on the
 * next sample after expiry; the store is capped at maxFootprints (oldest evicted first).
 *
 * Facing: the print points along the mover's travel direction (derived from the position delta, not
 * Transform.facing — animals/zombies don't update facing every tick). The atlas has 8 directional
 * frames (frame f = heading f*45 deg in world atan2 terms, i.e. the renderer's facing integer:
 * quantizeDir8, 0 = world (1,0)). The painter rotates the boot by f*45 deg in canvas space, where
 * canvas +x = world +x and canvas +y = world +y (flat-sprite ground mapping). Variant alternates
 * left/right foot (a lateral offset perpendicular to the heading, +-0.18 tiles).
 */
import { Transform, type Entity, type World } from "@engine/core";
import { seasonVisual, type VfxSpawn } from "@engine/render";
import { Animal, animalDefs, chunkWetnessAt, Dead, Diseases, hasDisease, Health, isBleedingStaunched, Survival, Vehicle, Zombie, type EnvironmentTuning } from "@engine/gameplay";

export interface FootprintsTuning {
  fadeSeconds: number; snowCover: number; wetness: number; nearPlayerTiles: number; sampleTicks: number; maxFootprints: number;
  /** ADR-861: blood drips only below this fraction of max hp. */
  bloodBelowFrac: number;
}
export const DEFAULT_FOOTPRINTS_TUNING: FootprintsTuning = Object.freeze({
  fadeSeconds: 60, snowCover: 0.5, wetness: 0.5, nearPlayerTiles: 40, sampleTicks: 5, maxFootprints: 512, bloodBelowFrac: 0.25,
});
/** Tuning from the gameplay data (environment.json `footprints`); defaults when absent (old data). */
export function footprintTuning(env: EnvironmentTuning | undefined): FootprintsTuning {
  const f = env?.footprints; if (!f) return DEFAULT_FOOTPRINTS_TUNING;
  return {
    fadeSeconds: f.fadeSeconds ?? 60, snowCover: f.snowCover ?? 0.5, wetness: f.wetness ?? 0.5,
    nearPlayerTiles: f.nearPlayerTiles ?? 40, sampleTicks: f.sampleTicks ?? 5, maxFootprints: f.maxFootprints ?? 512,
    bloodBelowFrac: f.bloodBelowFrac ?? 0.25,
  };
}
/** Ground snow cover 0..1 for the world (the render formula: 0.82 * smooth(0.15, 0.85, winter weight)). */
export function snowCoverOf(world: World): number { return seasonVisual(world).snow; }

/** ADR-501: `track` = true stamps the animal track sprite, false the boot print (players, bots, zombies). */
export interface FootprintStamp { x: number; y: number; untilTick: number; facing: number; variant: number; track: boolean; blood?: boolean; snow?: boolean; wheel?: boolean; label: string; tick: number; maker: Entity;
  /** ADR-838: total life in ticks (stamp -> untilTick). Alpha is remaining / life, so blood (2x a print's life) fades from its first tick instead of holding full for the first half. Absent on legacy stamps: the caller's fadeTicks. */
  life?: number }
export interface FootprintLastPos { x: number; y: number; tx: number; ty: number; step: number; }
/** Transient per-client overlay store. `version` increments on every stamp (the render loop rebuilds the overlay when it changes). */
export class FootprintStore {
  stamps = new Map<string, FootprintStamp>();
  version = 0;
  lastSampleTick = -1;
  lastPos = new Map<Entity, FootprintLastPos>();
  /** ADR-724: stamp keys already reported to the player (track reading fires once per stamp). */
  noted = new Set<string>();
  /** ADR-724: last stationary-drip tick per wounded mover. */
  lastBlood = new Map<Entity, number>();
  /** ADR-838: movers last seen Dead; the sample that sees one alive again (respawned) wipes its blood. */
  deadSeen = new Set<Entity>();
}
/** ADR-838: drop every blood stamp `maker` left, plus its drip clock (death/respawn: a fresh body carries no trail). */
export function clearBloodOf(store: FootprintStore, maker: Entity): void {
  store.lastBlood.delete(maker);
  let n = 0;
  for (const [k, s] of store.stamps) if (s.blood && s.maker === maker) { store.stamps.delete(k); store.noted.delete(k); n++; }
  if (n) store.version++;
}
/** Renderer facing integer for a world heading (radians, atan2): 0 = world (1,0), +1 = +45 deg. */
export const quantizeDir8 = (h: number): number => {
  const TAU = Math.PI * 2; const a = ((h % TAU) + TAU) % TAU; return Math.round(a / (TAU / 8)) % 8;
};
const isMover = (world: World, e: Entity): boolean =>
  world.has(e, Survival) || world.has(e, Animal) || world.has(e, Zombie) || world.has(e, Vehicle);

/**
 * Sample mover positions and stamp footprints. `playerX/playerY` is the local player's position
 * (the near-player gate); `snowCover` is the caller's ground snow cover (the view world has the
 * season set — the net world's Season env may lag replication). `tick` is the net world's tick.
 * Runs at most once per sampleTicks; stamping is O(movers) and only writes on tile entry.
 */
export function sampleFootprints(
  store: FootprintStore, world: World, playerX: number, playerY: number, tick: number,
  tuning: FootprintsTuning, snowCover: number,
  onSnowStep?: (x: number, y: number) => void,
): void {
  if (tick - store.lastSampleTick < tuning.sampleTicks) return;
  store.lastSampleTick = tick;
  // Prune expired prints (lazy decay: a print is drawn only while tick < untilTick).
  for (const [k, s] of store.stamps) if (s.untilTick <= tick) store.stamps.delete(k);
  const fadeTicks = Math.max(1, Math.round(tuning.fadeSeconds * 20));
  const near = tuning.nearPlayerTiles;
  const deadReg = world.isRegistered(Dead); // bare test/preview worlds may not register the gameplay components
  const moverStores = [Survival, Animal, Zombie, Vehicle];
  const seenMovers = new Set<Entity>();
  for (let ms = 0; ms < moverStores.length; ms++) {
    const def = moverStores[ms]!;
    if (!world.isRegistered(def)) continue;
    const st = world.store(def);
    for (let mi = 0, mlen = st.size; mi < mlen; mi++) {
      const e = st.dense[mi]!;
      if (seenMovers.has(e)) continue;
      seenMovers.add(e);
      const t = world.get(e, Transform); if (!t) continue;
    const tx = Math.floor(t.x), ty = Math.floor(t.y);
    // ADR-838: a dead mover drips nothing; the sample that finds it alive again has respawned — wipe its old
    // trail and re-anchor its position so the teleport to the spawn point stamps no print or drip line.
    if (deadReg && world.has(e, Dead)) { store.deadSeen.add(e); store.lastBlood.delete(e); continue; }
    if (store.deadSeen.delete(e)) { clearBloodOf(store, e); store.lastPos.set(e, { x: t.x, y: t.y, tx, ty, step: 0 }); }
    const last = store.lastPos.get(e);
    const moved = !last || last.tx !== tx || last.ty !== ty;
    // Record the position even when nothing stamps (standing still must not stamp on the next sample).
    const step = last ? last.step : 0;
    if (last) { last.x = t.x; last.y = t.y; last.tx = tx; last.ty = ty; last.step = step; } else store.lastPos.set(e, { x: t.x, y: t.y, tx, ty, step });
    // ADR-724 blood, narrowed by ADR-861 to the piercing rule: a mover drips only while it is
    // actually bleeding AND under bloodBelowFrac (25%) of max hp. Survivors carry the bleeding
    // disease (networked, so the client can read it — a staunched bleed drips nothing); animals
    // and zombies hold no readable injury state, so for them the hp line alone decides. Blood
    // lasts twice as long as a print.
    const hp = world.has(e, Health) ? world.get(e, Health) : undefined;
    if (hp && hp.hp > 0 && hp.max > 0 && hp.hp < hp.max * tuning.bloodBelowFrac) {
      const bleeding = world.has(e, Survival)
        ? world.isRegistered(Diseases) && hasDisease(world, e, "bleeding") && !isBleedingStaunched(world, e)
        : world.has(e, Animal) || world.has(e, Zombie);
      const drip = bleeding && (moved || tick - (store.lastBlood.get(e) ?? -1e9) >= 40);
      if (drip && Math.abs(t.x - playerX) <= near && Math.abs(t.y - playerY) <= near) {
        store.lastBlood.set(e, tick);
        const bk = `b${tx},${ty},${Math.floor(tick / 40)}`;
        if (!store.stamps.has(bk)) {
          store.stamps.set(bk, { x: t.x, y: t.y, untilTick: tick + fadeTicks * 2, life: fadeTicks * 2, facing: last ? quantizeDir8(Math.atan2(t.y - last.y, t.x - last.x)) : 0, variant: 0, track: false, blood: true, label: trackLabel(world, e), tick, maker: e });
          store.version++;
        }
      }
    }
    if (!moved || !last) continue;
    if (Math.abs(t.x - playerX) > near || Math.abs(t.y - playerY) > near) continue;
    const onSnow = snowCover >= Math.min(tuning.snowCover, 0.30);
    const isVeh = world.has(e, Vehicle);
    if (isVeh && !onSnow) continue;
    if (!onSnow && chunkWetnessAt(world, tx, ty) < tuning.wetness) continue;
    // Travel direction from the sampled delta (animals/zombies don't update Transform.facing per tick).
    const heading = Math.atan2(t.y - last.y, t.x - last.x);
    const facing = quantizeDir8(heading);
    const variant = step % 2;
    // Lateral offset: left/right foot for bipeds/animals; centred parallel ruts for vehicles.
    const side = isVeh ? 0 : variant === 0 ? -0.18 : 0.18;
    const ox = -Math.sin(heading) * side, oy = Math.cos(heading) * side;
    const key = isVeh ? `w${tx},${ty}` : `${tx},${ty}`;
    store.stamps.delete(key); // re-stamping a tile refreshes it (moves it to the back of the eviction order)
    // ADR-501 / ADR-816: animals leave paw tracks, vehicles leave snow wheel ruts, players/bots/zombies leave boot prints.
    store.stamps.set(key, { x: t.x + ox, y: t.y + oy, untilTick: tick + fadeTicks, life: fadeTicks, facing, variant, track: world.has(e, Animal), blood: false, snow: onSnow, wheel: isVeh, label: trackLabel(world, e), tick, maker: e });
    if (onSnow && !isVeh && onSnowStep) onSnowStep(t.x + ox, t.y + oy);
    const lp = store.lastPos.get(e);
    if (lp) { lp.x = t.x; lp.y = t.y; lp.tx = tx; lp.ty = ty; lp.step = step + 1; }
    else store.lastPos.set(e, { x: t.x, y: t.y, tx, ty, step: step + 1 });
    store.version++;
    }
  }
  // Cap: evict the oldest prints first (Map insertion order = stamp order).
  while (store.stamps.size > tuning.maxFootprints) {
    const first = store.stamps.keys().next();
    if (first.done) break;
    store.stamps.delete(first.value);
  }
}

const MIN_ALPHA = 1 / 255;
/**
 * Build the one-frame VFX overlay for the current footprints (the StallLayer pattern: the caller
 * replaces renderer.vfx.overlay before each render). Alpha fades linearly with remaining life;
 * `flat: true` draws the sprite on the ground plane (SpriteFlag.Flat). Expired prints are skipped
 * (the sampler prunes them, but the overlay may be built between samples). `max` bounds the
 * per-frame overlay build (nearest-first is unnecessary — the gather culls off-screen spawns).
 * ADR-501: `sprites.track` is the animal-track sprite id; when it is undefined (fragment not
 * loaded, old build) animal prints fall back to the boot print — the status quo, not a
 * wrong-looking track.
 */
export function collectFootprintOverlays(
  store: FootprintStore, sprites: { boot: number; track?: number; blood?: number; snowBoot?: number; snowPaw?: number; snowWheel?: number }, tick: number, fadeTicks: number, out: VfxSpawn[], max = 128,
  groundZAt?: (x: number, y: number) => number,
): void {
  out.length = 0;
  for (const s of store.stamps.values()) {
    if (out.length >= max) break;
    const remaining = s.untilTick - tick;
    if (remaining <= 0) continue;
    // ADR-838: fade over the stamp's OWN life (blood lives 2x a print), so alpha falls linearly from 1 at the stamp tick
    // to 0 at expiry; a stamp that has faded below one 8-bit alpha step is skipped (expired cleanly, never drawn invisible).
    const alpha = Math.min(1, remaining / (s.life ?? fadeTicks));
    if (alpha < MIN_ALPHA) continue;
    out.push({
      // ADR-794: the sim moves on the z=0 plane and the view lifts every entity onto its
      // terrain step (groundZ); a decal stamped at z 0 sat a full step off the feet on any
      // raised or sunken tile. The caller passes its ground lift so the print lands under
      // the feet that made it; without one (tests, old callers) z stays 0 as before.
      spriteId: s.blood ? (sprites.blood ?? sprites.boot) : s.wheel ? (sprites.snowWheel ?? sprites.boot) : s.snow ? (s.track ? (sprites.snowPaw ?? sprites.track ?? sprites.boot) : (sprites.snowBoot ?? sprites.boot)) : s.track ? (sprites.track ?? sprites.boot) : sprites.boot, x: s.x, y: s.y, z: groundZAt ? groundZAt(s.x, s.y) : 0, anim: 0, lifetime: remaining / 20, scale: 1,
      facing: s.facing, emissive: false, alpha, flat: true,
    });
  }
}

/** ADR-724: display label for a mover's tracks ("Deer", "Zombie", "Someone"). */
export function trackLabel(world: World, e: Entity): string {
  if (world.has(e, Animal)) {
    const kind = world.getField(e, Animal, "kind");
    const key = kind !== undefined ? animalDefs()[kind]?.key : undefined;
    if (key) { const clean = key.replace(/^(pred_|animal_)/, "").replace(/_/g, " "); return clean.charAt(0).toUpperCase() + clean.slice(1); }
    return "Animal";
  }
  if (world.has(e, Zombie)) return "Zombie";
  return "Someone";
}

const HEADINGS = ["east", "south-east", "south", "south-west", "west", "north-west", "north", "north-east"] as const;
/** ADR-724: track-reading notes queued by the view; main.ts drains this into toasts. */
export const trackNoteQueue: string[] = [];
/**
 * ADR-724: track reading — when the local player steps onto a tile holding someone else's
 * fresh stamp, describe it once (species + heading for tracks; a wounded warning for blood).
 */
export function noteTrackAtPlayer(store: FootprintStore, player: Entity, x: number, y: number, tick: number): void {
  const tx = Math.floor(x), ty = Math.floor(y);
  for (const [key, s] of store.stamps) {
    if (s.maker === player) continue;
    if (Math.floor(s.x) !== tx || Math.floor(s.y) !== ty) continue;
    if (store.noted.has(key)) continue;
    store.noted.add(key);
    const fresh = tick - s.tick < 400 ? "fresh " : "";
    const heading = HEADINGS[s.facing & 7]!;
    const note = s.blood
      ? `${fresh}blood trail — something wounded went ${heading}.`
      : s.track
        ? `${fresh}${s.label.toLowerCase()} tracks, heading ${heading}.`
        : `${fresh}boot prints, heading ${heading}.`;
    trackNoteQueue.push(note.charAt(0).toUpperCase() + note.slice(1));
    return; // one note per step
  }
}
