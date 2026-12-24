/**
 * ADR-838: bloody tracks fade smoothly over their whole life and expire cleanly; a player who dies and respawns
 * leaves (and keeps) no bloody tracks. ADR-861: drips now need < 25% hp (plus the bleeding disease for survivors).
 */
import { describe, expect, it } from "vitest";
import { Transform, type Entity, type World } from "@engine/core";
import * as G from "@engine/gameplay";
import { installPermissions, PlayerId } from "@engine/core";
import { makeWorld, steps } from "../../../packages/gameplay/test/helpers.js";
import { FootprintStore, sampleFootprints, collectFootprintOverlays, clearBloodOf, footprintTuning, type FootprintStamp } from "../src/footprints.js";

const tuning = footprintTuning(G.defaultDefs().environment);
const FADE = Math.round(tuning.fadeSeconds * 20); // a print's life in ticks; blood lives 2x
const SPR = { boot: 10, track: 11, blood: 12 };
const move = (w: World, e: Entity, x: number, y: number) => { w.set(e, Transform, { x, y, z: 0, facing: 0 }); };
const sample = (store: FootprintStore, w: World, px = 5.5, py = 5.5) => { w.tick += 5; sampleFootprints(store, w, px, py, w.tick, tuning, 0); };
const bloodOf = (store: FootprintStore, maker?: Entity) => [...store.stamps.values()].filter((s) => s.blood && (maker === undefined || s.maker === maker));
const alphaAt = (store: FootprintStore, tick: number, spriteId = SPR.blood): number | undefined => {
  const out: Parameters<typeof collectFootprintOverlays>[4] = []; collectFootprintOverlays(store, SPR, tick, FADE, out);
  return out.find((o) => o.spriteId === spriteId)?.alpha;
};
const mkPlayer = (w: World, id: number, x: number, y: number) => { const p = G.spawnPlayer(w, { x, y, clientId: id }); w.add(p, PlayerId, { id }); return p; };
/** A wounded walker leaves one blood drip per tile. */
function bleedAcross(store: FootprintStore, w: World, p: Entity, from: number, tiles: number) {
  for (let i = 0; i < tiles; i++) { move(w, p, from + i + 0.5, 8.5); sample(store, w); }
}

describe("ADR-838 bloody tracks fade over their whole life", () => {
  it("alpha falls linearly from 1 at the stamp tick (no full-strength plateau) and the first drip is stamped at full alpha", () => {
    const w = makeWorld(); const deer = G.spawnAnimal(w, "animal_deer", 5.5, 7.5); const store = new FootprintStore();
    w.setField(deer, G.Health, "hp", Math.floor(w.getField(deer, G.Health, "max")! * 0.2));
    sample(store, w); move(w, deer, 6.5, 7.5); sample(store, w);
    const b = bloodOf(store)[0]!; expect(b).toBeDefined();
    expect(b.life).toBe(FADE * 2); expect(b.untilTick - b.tick).toBe(FADE * 2);
    expect(alphaAt(store, b.tick)).toBeCloseTo(1, 6);
    let prev = 1;
    for (const frac of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      const a = alphaAt(store, b.tick + Math.round(b.life! * frac))!; expect(a).toBeLessThan(prev); expect(a).toBeCloseTo(1 - frac, 2); prev = a;
    }
    // the regression: after ONE print-life (half of blood's life) the old curve was still 1.0; now it is ~0.5
    expect(alphaAt(store, b.tick + FADE)!).toBeCloseTo(0.5, 2);
  });
  it("a boot print still fades over its own (shorter) life; legacy stamps without life fall back to fadeTicks", () => {
    const store = new FootprintStore();
    const base = { x: 1, y: 1, facing: 0, variant: 0, track: false, label: "Someone", tick: 100, maker: 1 as Entity };
    store.stamps.set("a", { ...base, untilTick: 100 + FADE, life: FADE } satisfies FootprintStamp);
    store.stamps.set("b", { ...base, blood: true, untilTick: 100 + FADE } satisfies FootprintStamp); // legacy: no life
    expect(alphaAt(store, 100 + FADE / 2, SPR.boot)).toBeCloseTo(0.5, 6);
    expect(alphaAt(store, 100 + FADE / 2, SPR.blood)).toBeCloseTo(0.5, 6);
  });
  it("expires cleanly: skipped once under one 8-bit alpha step and at untilTick, pruned from the store on the next sample, never negative", () => {
    const w = makeWorld(); const deer = G.spawnAnimal(w, "animal_deer", 5.5, 7.5); const store = new FootprintStore();
    sample(store, w); w.setField(deer, G.Health, "hp", 10); move(w, deer, 6.5, 7.5); sample(store, w);
    expect(bloodOf(store)).toHaveLength(1); const b = bloodOf(store)[0]!; const out: Parameters<typeof collectFootprintOverlays>[4] = [];
    collectFootprintOverlays(store, SPR, b.untilTick - 1, FADE, out); expect(out).toHaveLength(0); // 1/(2*FADE) < 1/255 -> invisible, not drawn
    collectFootprintOverlays(store, SPR, b.untilTick - Math.ceil(b.life! / 100), FADE, out); expect(out).toHaveLength(1); // still ~1% alive
    expect(out[0]!.alpha!).toBeGreaterThan(0.005);
    collectFootprintOverlays(store, SPR, b.untilTick, FADE, out); expect(out).toHaveLength(0);
    collectFootprintOverlays(store, SPR, b.untilTick + 500, FADE, out); expect(out).toHaveLength(0);
    // the sampler prunes it (the deer is healthy now, so nothing re-stamps)
    w.setField(deer, G.Health, "hp", w.getField(deer, G.Health, "max")!);
    w.tick = b.untilTick; sampleFootprints(store, w, 5.5, 5.5, w.tick, tuning, 0);
    expect(store.stamps.has([...store.stamps.keys()].find((k) => k.startsWith("b")) ?? "")).toBe(false);
    expect(bloodOf(store)).toHaveLength(0);
  });
  it("an empty store resets the reused overlay array (no stale spawns)", () => {
    const store = new FootprintStore(); const out: Parameters<typeof collectFootprintOverlays>[4] = [{ spriteId: 1, x: 0, y: 0 }];
    collectFootprintOverlays(store, SPR, 0, FADE, out); expect(out).toHaveLength(0);
  });
});

describe("ADR-838 death + respawn leaves no bloody tracks", () => {
  it("a wounded player drips; after dying and respawning (full hp) the old trail is wiped and no new blood appears", () => {
    const w = makeWorld(); installPermissions(w); const store = new FootprintStore();
    const p = mkPlayer(w, 1, 5.5, 8.5); const deer = G.spawnAnimal(w, "animal_deer", 5.5, 7.5);
    w.setField(deer, G.Health, "hp", 10);
    expect(G.contractDisease(w, p, "bleeding")).toBe(true); // ADR-861: a survivor drips only while bleeding
    w.setField(p, G.Health, "hp", Math.floor(w.getField(p, G.Health, "max")! * 0.2));
    sample(store, w); bleedAcross(store, w, p, 6, 4); move(w, deer, 6.5, 7.5); sample(store, w);
    expect(bloodOf(store, p).length).toBeGreaterThanOrEqual(3); const deerKeys = [...store.stamps].filter(([, s]) => s.blood && s.maker === deer).map(([k]) => k); expect(deerKeys.length).toBeGreaterThan(0);
    // die: the corpse drips nothing more, the trail to the body stays until the respawn
    G.applyDamage(w, p, 1e6, p); steps(w, 1); expect(w.has(p, G.Dead)).toBe(true);
    const atDeath = bloodOf(store, p).length; sample(store, w); sample(store, w);
    expect(bloodOf(store, p).length).toBe(atDeath); expect(store.deadSeen.has(p)).toBe(true);
    // respawn at the spawn point
    steps(w, 20 * G.PVP.respawnSeconds); expect(G.respawnPlayer(w, p)).toBeUndefined(); steps(w, 1);
    const hp = w.get(p, G.Health)!; expect(hp.hp).toBe(hp.max);
    sample(store, w);
    expect(bloodOf(store, p)).toHaveLength(0); expect(store.lastBlood.has(p)).toBe(false); expect(store.deadSeen.has(p)).toBe(false);
    for (const k of deerKeys) expect(store.stamps.has(k)).toBe(true); // someone else's trail is untouched
    // walk on at full health: no blood
    bleedAcross(store, w, p, 20, 6); expect(bloodOf(store, p)).toHaveLength(0);
    const out: Parameters<typeof collectFootprintOverlays>[4] = []; collectFootprintOverlays(store, SPR, w.tick, FADE, out);
    expect(out.some((o) => o.spriteId === SPR.blood)).toBe(true); // the deer's blood still draws; none is the player's
  });
  it("respawning stamps no print/drip at the teleport (position re-anchored), and a bleeding player is cured on respawn", () => {
    const w = makeWorld(); installPermissions(w); const store = new FootprintStore();
    const p = mkPlayer(w, 1, 40.5, 40.5); sample(store, w, 40.5, 40.5);
    expect(G.contractDisease(w, p, "bleeding")).toBe(true);
    G.applyDamage(w, p, 1e6, p); steps(w, 1); sample(store, w, 40.5, 40.5);
    steps(w, 20 * G.PVP.respawnSeconds); G.respawnPlayer(w, p); steps(w, 1);
    expect(G.hasDisease(w, p, "bleeding")).toBe(false);
    const n = store.stamps.size; const t = w.get(p, Transform)!; sample(store, w, t.x, t.y);
    expect(store.stamps.size).toBe(n); expect(bloodOf(store)).toHaveLength(0);
    expect(store.lastPos.get(p)).toMatchObject({ tx: Math.floor(t.x), ty: Math.floor(t.y), step: 0 });
  });
  it("clearBloodOf removes only that maker's blood (and its noted flags), bumps version, leaves boot prints", () => {
    const store = new FootprintStore(); const base = { x: 1, y: 1, facing: 0, variant: 0, track: false, label: "Someone", tick: 0, untilTick: 999 };
    store.stamps.set("b1", { ...base, blood: true, maker: 7 as Entity }); store.stamps.set("b2", { ...base, blood: true, maker: 8 as Entity }); store.stamps.set("1,1", { ...base, maker: 7 as Entity });
    store.noted.add("b1"); store.lastBlood.set(7 as Entity, 3); const v = store.version;
    clearBloodOf(store, 7 as Entity);
    expect([...store.stamps.keys()].sort()).toEqual(["1,1", "b2"]); expect(store.noted.has("b1")).toBe(false); expect(store.lastBlood.has(7 as Entity)).toBe(false); expect(store.version).toBe(v + 1);
    clearBloodOf(store, 7 as Entity); expect(store.version).toBe(v + 1); // nothing to clear: no rebuild
  });
});
