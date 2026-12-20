/** ADR-117 / ADR-823 / ADR-824 extracts audio-relevant entity snapshots from the replicated (net) world. Read-only; no netcode. */
import { Transform, PlayerId, Weather, seasonAt, type World, type Entity } from "@engine/core";
import {
  gameplayDefs, animalDefs, vehicleDef, Animal, Health, Survival, Zombie, ResourceNode, CraftingStation, Crafter,
  Fuel, Burning, AnimState, BuildPiece, Dead, Equipment, DoorState, AttachKind, resolveAttachment, Defense,
  Vehicle, VehicleSeats, VehicleState, WeaponState, LiveExplosive, Crop, Progression, CombatTag, LootBag,
  Riding, Hitch, Power, Working, HordeStatus, Diseases, Fishing,
} from "@engine/gameplay";
import { weaponClass, surfaceOf, tierMaterial, A, type EntSnap, type PowerAudioKind } from "./events.js";
import type { MusicActivity } from "./music.js";
import type { Vec2 } from "./spatial.js";

export interface WorldAudioState {
  ents: EntSnap[];
  listener: Vec2;
  indoors: boolean;
  threat: number;
  biome: { water: number; sand: number; forest: number; stone: number };
  driving: boolean;
  season: number;
  wildfireActive: boolean;
  hordeOrRaidActive: boolean;
  activity: MusicActivity;
  river: number;
  waterfall: number;
  localSleeping: boolean;
}
type Tiles = { getTile(x: number, y: number): number } | undefined;
const TOOL_GATHER = ["harvest", "chop", "mine", "dig", "pick"];
const ZKIND = (k: string): string => k.replace(/^zombie_/, "");

function powerKindOf(pieceKey: string): PowerAudioKind {
  if (/generator/.test(pieceKey)) return "generator";
  if (/wind_turbine|windmill/.test(pieceKey)) return "wind_turbine";
  if (/waterwheel|hydro/.test(pieceKey)) return "waterwheel";
  if (/sprinkler/.test(pieceKey)) return "sprinkler";
  if (/switch|breaker|lever/.test(pieceKey)) return "switch";
  return "machine";
}

/** `now` (ADR-172): server tick for server-stamped expiries (a replica's world.tick counts from its join). */
/**
 * ADR-828: emitters that can make LOUD sounds are snapshotted beyond the base ring (26 tiles) up to this many tiles, found
 * with small per-component queries (never a scan of every entity). Matches events.ts REACH; veryLoud 64 = server loadRadius (2 chunks).
 */
export const FAR_RADIUS = { player: 64, explosive: 64, vehicle: 40, animal: 40, fire: 40 } as const;
const farScratch: Entity[] = [];
export function snapshotWorld(w: World, local: Entity | undefined, tiles: Tiles, radius = 26, now = w.tick): WorldAudioState {
  let defs: ReturnType<typeof gameplayDefs> | undefined; try { defs = gameplayDefs(w); } catch { defs = undefined; }
  const lt = local !== undefined ? w.get(local, Transform) : undefined;
  const listener = { x: lt?.x ?? 0, y: lt?.y ?? 0 }; const lz = lt?.z ?? 0; const r2 = radius * radius;
  const ents: EntSnap[] = []; const roofs: { x: number; y: number; z: number }[] = []; const floors: { x: number; y: number; m: string }[] = [];
  let threat = 0; let driving = false; let burningCount = 0; let localSleeping = false;
  let nearStation = false; let nearCrop = false; let localFishing = false; let localBuilding = false; let localCrafting = false;
  const season = seasonAt(w, now).index; // 0=Summer, 1=Fall, 2=Winter, 3=Spring
  let wxKind = 0; let wxIntensity = 0;
  try { const wx = w.env(Weather) as unknown as { kind?: number; intensity?: number }; wxKind = wx?.kind ?? 0; wxIntensity = wx?.intensity ?? 0; } catch { /* */ }
  const snowDepth = season === 2 ? 0.65 : (wxKind === 3 || wxKind === 7 || wxKind === 9) ? Math.max(0.3, wxIntensity) : 0;
  const frozenWater = season === 2 && (wxKind === 9 || wxKind === 7);

  let hordeOrRaidActive = false;
  try {
    if (w.isRegistered(HordeStatus) && w.has(w.environment, HordeStatus)) {
      const ph = w.getField(w.environment, HordeStatus, "phase") ?? 0;
      if (ph === 1 || ph === 2) hordeOrRaidActive = true;
    }
  } catch { /* */ }

  const hasRiding = w.isRegistered(Riding);
  const hasHitch = w.isRegistered(Hitch);
  const hasPower = w.isRegistered(Power);
  const hasWorking = w.isRegistered(Working);
  const hasDiseases = w.isRegistered(Diseases);
  const hasFishing = w.isRegistered(Fishing);
  const zDefaultKey = defs?.zombies.values().next().value?.key ?? "walker"; const aDefs = animalDefs();

  // ADR-828: far ring candidates (loud emitters only), collected with component-specific queries, then walked after the base ring.
  farScratch.length = 0;
  const addFar = (q: readonly unknown[], rad: number, skipPieces = false): void => {
    const rr = rad * rad;
    for (const e of w.query(q as never) as Iterable<Entity>) {
      const t = w.get(e, Transform); if (!t) continue; const dx = t.x - listener.x, dy = t.y - listener.y, d2 = dx * dx + dy * dy;
      if (d2 > r2 && d2 <= rr && !(skipPieces && w.has(e, BuildPiece)) && !farScratch.includes(e)) farScratch.push(e);
    }
  };
  addFar([Transform, PlayerId], FAR_RADIUS.player); addFar([Transform, LiveExplosive], FAR_RADIUS.explosive);
  addFar([Transform, Vehicle], FAR_RADIUS.vehicle); addFar([Transform, Animal], FAR_RADIUS.animal);
  addFar([Transform, Burning], FAR_RADIUS.fire, true);
  if (w.isRegistered(Transform)) {
    const tr = w.store(Transform); const trDense = tr.dense; const trX = tr.data.x; const trY = tr.data.y;
    const lx = listener.x, ly = listener.y;
    for (let i = 0, len = tr.size; i < len; i++) {
      const dx = trX[i]! - lx, dy = trY[i]! - ly;
      if (dx * dx + dy * dy <= r2) farScratch.push(trDense[i]!);
    }
  }
  for (let ci = 0; ci < farScratch.length; ci++) {
    const e = farScratch[ci]!;
    const t = w.get(e, Transform)!; const dx = t.x - listener.x, dy = t.y - listener.y;
    const dist = Math.hypot(dx, dy);
    const s: EntSnap = { id: e as unknown as number, kind: "piece", x: t.x, y: t.y, z: t.z ?? 0, sub: "" };
    const anim = w.get(e, AnimState); if (anim) { s.anim = anim.anim; s.animStart = anim.startTick; }
    const hp = w.getField(e, Health, "hp"); if (hp !== undefined) s.hp = hp;
    if (w.has(e, Dead)) s.dead = true;
    if (w.has(e, PlayerId)) {
      s.kind = "player"; const it = w.getField(e, Equipment, "mainHandItem") ?? 0; s.sub = weaponClass(defs?.items.get(it)?.family);
      const ws = w.get(e, WeaponState); if (ws) { s.reload = ws.reloadUntilTick; s.charge = ws.chargeStartTick; }
      if (hasRiding && w.has(e, Riding)) {
        const rd = w.get(e, Riding)!;
        s.riding = { speed: rd.speed ?? 0 };
      }
      if (hasDiseases && w.has(e, Diseases)) {
        const d = w.get(e, Diseases) as unknown as { respiratory?: number; flu?: number; cold?: number };
        if ((d?.respiratory ?? 0) > 0 || (d?.flu ?? 0) > 0) s.coughing = true;
      }
      if (e === local) {
        s.local = true;
        if (s.anim === A.Sleep) localSleeping = true;
        if (s.anim === A.Build) localBuilding = true;
        if (hasFishing && w.has(e, Fishing)) localFishing = true;
        const sv = w.get(e, Survival); if (sv) { s.hunger = sv.hunger; s.thirst = sv.thirst; }
        const lv = w.getField(e, Progression, "level"); if (lv !== undefined) s.level = lv;
        const ct = w.getField(e, CombatTag, "untilTick"); if (ct !== undefined && ct > now) { s.combatTag = true; threat = Math.max(threat, 0.4); }
      }
      const tl = tiles?.getTile(Math.floor(t.x), Math.floor(t.y)) ?? 3;
      s.surface = surfaceOf(tl, undefined, { snow: snowDepth, ice: frozenWater && (tl === 1 || tl === 8) });
    } else if (w.has(e, Zombie)) {
      s.kind = "zombie"; const k = w.getField(e, Zombie, "kind") ?? 0; s.sub = ZKIND(defs?.zombies.get(k)?.key ?? zDefaultKey);
      if (!s.dead) { if (dist < 14) threat = Math.max(threat, Math.min(1, (14 - dist) / 10) * (s.anim === 2 ? 1 : 0.5)); }
    } else if (w.has(e, Animal)) {
      s.kind = "animal"; const k = w.getField(e, Animal, "kind") ?? 0; s.sub = (aDefs[k]?.key ?? "animal_deer").replace(/^animal_/, "");
      if (w.getField(e, Animal, "state") === 3 && dist < 10) threat = Math.max(threat, 0.4);
    } else if (w.has(e, Vehicle)) {
      const v = w.get(e, Vehicle)!; const def = vehicleDef(v.defId); const flags = w.getField(e, VehicleState, "flags") ?? 0;
      const seats = w.get(e, VehicleSeats) as unknown as { occupant?: ArrayLike<number> } | undefined; let n = 0; if (seats?.occupant) for (let i = 0; i < seats.occupant.length; i++) if (seats.occupant[i]) n++;
      const hitched = hasHitch && w.has(e, Hitch) ? ((w.getField(e, Hitch, "towNetId") ?? 0) !== 0 || (w.getField(e, Hitch, "parentNetId") ?? 0) !== 0) : undefined;
      s.kind = "vehicle"; s.sub = def?.class ?? "car";
      s.vehicle = { speed: v.speed, maxSpeed: def?.maxSpeed ?? 10, engineOn: (flags & 1) !== 0, lights: (flags & 2) !== 0, seats: n, ...(hitched !== undefined ? { hitched } : {}) };
      if (dist < 1.2 && n > 0) driving = true;
    } else if (w.has(e, ResourceNode)) {
      s.kind = "node"; const rn = w.get(e, ResourceNode)!; s.amount = rn.amount; s.sub = TOOL_GATHER[defs?.resources.get(rn.kind)?.requiredTool ?? 0] ?? "harvest";
      if (s.sub === "harvest" && /bush|berr|flower|mushroom|herb/.test(defs?.resources.get(rn.kind)?.key ?? "")) s.sub = "pick";
    } else if (w.has(e, Crop)) {
      s.kind = "crop"; const c = w.get(e, Crop) as unknown as { kind: number; stage: number; waterUntilTick: number; fertilized?: number };
      s.crop = { kind: c.kind, stage: c.stage, water: c.waterUntilTick, ...(c.fertilized !== undefined ? { fertilized: c.fertilized > 0 } : {}) };
      if (dist < 6) nearCrop = true;
    } else if (w.has(e, LiveExplosive)) { s.kind = "explosive"; const it = w.getField(e, LiveExplosive, "item") ?? 0; s.explosiveFire = /fire/.test(defs?.items.get(it)?.family ?? ""); }
    else if (w.has(e, LootBag)) s.kind = "lootbag";
    else if (w.has(e, BuildPiece)) {
      const bp = w.get(e, BuildPiece)!; const pd = defs?.pieces.get(bp.type); s.sub = pd?.key ?? "piece"; s.material = tierMaterial(bp.tier); s.tier = bp.tier;
      if (pd?.roof) roofs.push({ x: t.x, y: t.y, z: t.z ?? 0 });
      if (pd && /floor|foundation/.test(pd.key)) floors.push({ x: t.x, y: t.y, m: s.material });
      if (pd?.door) { const a = resolveAttachment(w, e, AttachKind.Door); s.door = a !== undefined ? w.getField(a, DoorState, "open") ?? 0 : 0; } // ADR-314: DoorState is on the Door attachment
      if (w.has(e, Defense)) s.ready = w.getField(e, Defense, "readyTick") ?? 0;
      if (hasWorking && w.has(e, Working)) s.working = (w.getField(e, Working, "on") ?? 0) !== 0;
      if (hasPower && w.has(e, Power)) {
        const po = w.get(e, Power)!;
        s.power = { on: (po.on ?? 0) !== 0, active: (po.active ?? 0) !== 0, kind: powerKindOf(s.sub) };
      }
      if (dist < 6 && (w.has(e, CraftingStation) || w.has(e, Fuel))) nearStation = true;
    } else if (!w.has(e, Burning)) continue;

    if (w.has(e, Fuel)) s.lit = w.getField(e, Fuel, "lit") ?? 0;
    if (w.has(e, Burning)) {
      const b = w.getField(e, Burning, "lit") ?? 0;
      if (b) burningCount++;
      if (s.kind === "piece" && !w.has(e, Fuel)) {
        if (s.sub) s.burning = !!b; // burning structure (BuildPiece)
        else { s.kind = "fire"; s.lit = b; }
      }
    }
    const cr = w.get(e, Crafter);
    if (cr && cr.totalTicks > 0) {
      const rec = defs?.recipes.get(cr.recipe);
      const cooking = (w.getField(e, CraftingStation, "kind") ?? 0) === 1 || rec?.station === 1;
      const pickling = /pickle|jar|brine|preserve/i.test(rec?.key ?? "");
      s.crafting = { recipe: cr.recipe, start: cr.startTick, total: cr.totalTicks, cooking, ...(pickling ? { pickling: true } : {}) };
      if (dist < 5) localCrafting = true;
    }
    ents.push(s);
  }
  const under = (x: number, y: number, z: number): boolean => roofs.some((r) => r.z > z && Math.abs(r.x - x) < 0.9 && Math.abs(r.y - y) < 0.9);
  for (const s of ents) {
    if (s.kind === "player" || s.kind === "zombie" || s.kind === "fire" || s.crafting || s.lit !== undefined) s.indoors = under(s.x, s.y, s.z);
    if (s.kind === "player") {
      const f = floors.find((p) => Math.abs(p.x - s.x) < 0.7 && Math.abs(p.y - s.y) < 0.7);
      if (f) s.surface = surfaceOf(0, f.m);
    }
  }
  // biome mix + river/waterfall proximity: sample sparse 11x11 grid (step 2) around the listener
  const biome = { water: 0, sand: 0, forest: 0, stone: 0 }; let n = 0; let riverTiles = 0; let cliffWater = 0;
  if (tiles) for (let oy = -10; oy <= 10; oy += 2) for (let ox = -10; ox <= 10; ox += 2) {
    const tl = tiles.getTile(Math.floor(listener.x) + ox, Math.floor(listener.y) + oy); n++;
    if (tl === 1) biome.water++;
    else if (tl === 8) { biome.water++; riverTiles++; } // tile 8 = shallow/flowing river water
    else if (tl === 2) biome.sand++;
    else if (tl === 4) biome.forest++;
    else if (tl === 5) { biome.stone++; if (riverTiles > 0) cliffWater++; }
  }
  if (n) { biome.water /= n; biome.sand /= n; biome.forest /= n; biome.stone /= n; }
  const river = n ? Math.min(1, (riverTiles / n) * 4) : 0;
  const waterfall = n && riverTiles > 0 && biome.stone > 0.2 ? Math.min(1, (cliffWater / n) * 5) : 0;

  const indoors = lt ? under(listener.x, listener.y, lz) : false;
  const activity: MusicActivity = localFishing ? "fishing" : localBuilding ? "building" : localCrafting ? "crafting" : nearCrop ? "farming" : (nearStation || indoors) ? "homestead" : "none";
  return {
    ents, listener, indoors, threat, biome, driving, season,
    wildfireActive: burningCount >= 3,
    hordeOrRaidActive,
    activity,
    river,
    waterfall,
    localSleeping,
  };
}
