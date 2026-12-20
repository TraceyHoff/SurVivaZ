// ADR-835: fishing choreography (rod pose, bobber, bite, fight, lift, leap timing), the rod-tip table vs the delivered art, and the
// FishingFx driver (heldPose answers + fx_fishing VFX lifecycle) on a real VfxLayer.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { VfxLayer, ROD_TIP_REL_GRIP } from "@engine/render";
import { decodeRgba } from "./png-rgba.js";
import { BOBBER_BITE_END, BOBBER_IDLE_END, FISH_FX, RECAST_AT, THRASH_END, fishView, newFishState, newFishView, settle, startCatch, startRecast } from "../src/fishing-choreo.js";
import { FISHING_SPRITES, FishingFx, type FisherInput } from "../src/fishing-fx.js";

const pack = new URL("../../../packages/assets/pack/task493/", import.meta.url);
const frag = JSON.parse(readFileSync(new URL("manifest.task493.json", pack), "utf8")) as { sprites: { key: string; animations: Record<string, { fps: number; frames: number[] }> }[] };

describe("ADR-835 rod-tip table matches the art", () => {
  it("every one of the 144 cells has exactly one amber tip pixel (#f0a840) at grip + table offset", () => {
    const img = decodeRgba(readFileSync(new URL("atlases/held_fishing_rod.png", pack)));
    expect([img.w, img.h]).toEqual([864, 384]);
    for (let cell = 0; cell < 144; cell++) {
      const x0 = (cell % 18) * 48, y0 = Math.floor(cell / 18) * 48; const hits: number[][] = [];
      for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) { const q = ((y0 + y) * img.w + x0 + x) * 4; if (img.rgba[q] === 0xf0 && img.rgba[q + 1] === 0xa8 && img.rgba[q + 2] === 0x40 && img.rgba[q + 3] === 255) hits.push([x, y]); }
      expect(hits.length, "cell " + cell).toBe(1);
      expect(hits[0], "cell " + cell).toEqual([21 + ROD_TIP_REL_GRIP[cell * 2]!, 31 + ROD_TIP_REL_GRIP[cell * 2 + 1]!]);
    }
  });
  it("the grip pixel (21, 31) is opaque in every cell", () => {
    const img = decodeRgba(readFileSync(new URL("atlases/held_fishing_rod.png", pack)));
    for (let cell = 0; cell < 144; cell++) expect(img.rgba[(((Math.floor(cell / 18) * 48) + 31) * img.w + (cell % 18) * 48 + 21) * 4 + 3], "cell " + cell).toBe(255);
  });
});

describe("ADR-835 choreography timeline", () => {
  const frames = (name: string) => frag.sprites.find((s) => s.key === name)!.animations.idle!;
  it("the timing constants mirror the delivered animations", () => {
    expect([FISH_FX.bobberIdle.fps, FISH_FX.bobberIdle.frames]).toEqual([frames("fx_bobber_idle").fps, frames("fx_bobber_idle").frames.length]);
    expect([FISH_FX.bobberBite.fps, FISH_FX.bobberBite.frames]).toEqual([frames("fx_bobber_bite").fps, frames("fx_bobber_bite").frames.length]);
    expect([FISH_FX.thrash.fps, FISH_FX.thrash.frames]).toEqual([frames("fx_fish_thrash").fps, frames("fx_fish_thrash").frames.length]);
    expect([FISH_FX.spray.fps, FISH_FX.spray.frames]).toEqual([frames("fx_line_spray").fps, frames("fx_line_spray").frames.length]);
    expect([FISH_FX.splash.fps, FISH_FX.splash.frames]).toEqual([frames("fx_cast_splash").fps, frames("fx_cast_splash").frames.length]);
    expect([BOBBER_IDLE_END.length, BOBBER_BITE_END.length, THRASH_END.length]).toEqual([6, 6, 6]);
    const rod = frag.sprites.find((s) => s.key === "held_fishing_rod")!.animations;
    expect(FISH_FX.castDur).toBeCloseTo(rod.cast!.frames.length / rod.cast!.fps); // 6 frames @ 10 fps
    expect(FISH_FX.liftDur).toBeCloseTo(rod.lift!.frames.length / rod.lift!.fps); // 4 frames @ 8 fps
    expect(FISH_FX.leapAt).toBeCloseTo(FISH_FX.fightEnd + 1 / rod.lift!.fps); // the fish leaves on lift frame 1
    expect(FISH_FX.biteDur).toBeCloseTo(frames("fx_bobber_bite").frames.length / frames("fx_bobber_bite").fps);
  });
  it("cast: cast pose 0..0.6 s then the idle sway; the line flies 0..0.4 s, splash at 0.4, bobber from 0.65, slack line", () => {
    const st = newFishState(10, 100), v = newFishView();
    fishView(st, 10, v); expect([v.anim, v.animT, v.flight, v.splash, v.bobber]).toEqual(["cast", 0, 0, false, "none"]);
    fishView(st, 10.2, v); expect(v.anim).toBe("cast"); expect(v.animT).toBeCloseTo(0.2); expect(v.flight!).toBeGreaterThan(0.5); expect(v.flight!).toBeLessThan(1);
    fishView(st, 10.45, v); expect([v.flight, v.splash, v.bobber, v.anim]).toEqual([undefined, true, "none", "cast"]);
    fishView(st, 10.7, v); expect([v.anim, v.bobber, v.sag]).toEqual(["", "idle", FISH_FX.sagWait]); expect(v.bobberT).toBeCloseTo(0.05);
    fishView(st, 18, v); expect([v.anim, v.bobber, v.thrash, v.spray]).toEqual(["", "idle", false, false]); // long wait: idle, bobbing
  });
  it("catch: bite dip -> bend (from 0.2 s) -> thrash + spray on a taut line -> lift -> the sim's re-cast replays the cast", () => {
    const st = newFishState(0, 100), v = newFishView(); const T = 20;
    expect(startCatch(st, T)).toBe(true);
    fishView(st, T + 0.05, v); expect([v.anim, v.bobber, v.thrash, v.sag]).toEqual(["", "bite", false, FISH_FX.sagBite]);
    fishView(st, T + 0.3, v); expect([v.anim, v.bobber]).toEqual(["bend", "bite"]); expect(v.animT).toBeCloseTo(0.1);
    fishView(st, T + 0.7, v); expect([v.anim, v.bobber, v.thrash, v.spray, v.sag]).toEqual(["bend", "none", true, true, FISH_FX.sagFight]);
    fishView(st, T + 1.12, v); expect([v.anim, v.thrash, v.spray, v.sag]).toEqual(["lift", false, false, FISH_FX.sagLift]); expect(v.animT).toBeCloseTo(0.02);
    fishView(st, T + 1.55, v); expect(v.anim).toBe("lift"); expect(v.endDy).toBeLessThan(-FISH_FX.liftRise * 0.8); // the line end rises with the fish
    fishView(st, T + RECAST_AT + 0.05, v); expect([v.anim, v.bobber]).toEqual(["cast", "none"]); expect(v.animT).toBeCloseTo(0.05); expect(st.catchAt).toBe(-1);
    fishView(st, T + RECAST_AT + 0.7, v); expect([v.anim, v.bobber]).toEqual(["", "idle"]);
  });
  it("order of pose states on a catch is strictly bend -> lift, and every phase of the line end is finite", () => {
    const st = newFishState(0, 1), v = newFishView(); startCatch(st, 0); const order: string[] = [];
    for (let t = 0; t < RECAST_AT + 1; t += 1 / 60) { fishView(st, t, v); if (order[order.length - 1] !== v.anim) order.push(v.anim); expect(Number.isFinite(v.endDx + v.endDy + v.sag)).toBe(true); }
    expect(order).toEqual(["", "bend", "lift", "cast", ""]);
  });
  it("a duplicate catch inside the dedupe window is ignored; a later one restarts; a miss restarts the cast; recast is ignored mid-catch", () => {
    const st = newFishState(0, 1);
    expect(startCatch(st, 5)).toBe(true); expect(startCatch(st, 5.4)).toBe(false); expect(st.catchAt).toBe(5);
    startRecast(st, 5.5); expect(st.castAt).toBe(0); // mid-catch: untouched
    expect(startCatch(st, 5 + RECAST_AT + 0.1)).toBe(true); // finished one settles into the re-cast first
    const st2 = newFishState(0, 1); startRecast(st2, 9); expect(st2.castAt).toBe(9);
    settle(st2, 100); expect(st2.catchAt).toBe(-1);
  });
  it("the bobber bite line end follows the stem then sits at the waterline once the bobber is under", () => {
    const st = newFishState(0, 1), v = newFishView(); startCatch(st, 0);
    fishView(st, 0.01, v); expect([v.endDx, v.endDy]).toEqual([...BOBBER_BITE_END[0]!]);
    fishView(st, 0.35, v); expect([v.endDx, v.endDy]).toEqual([...BOBBER_BITE_END[3]!]); expect(BOBBER_BITE_END[3]).toEqual([0, 0]);
  });
});

describe("ADR-835 FishingFx driver", () => {
  const ids: Record<string, number> = { [FISHING_SPRITES.splash]: 1, [FISHING_SPRITES.bobberIdle]: 2, [FISHING_SPRITES.bobberBite]: 3, [FISHING_SPRITES.thrash]: 4, [FISHING_SPRITES.spray]: 5, [FISHING_SPRITES.dot]: 6 };
  const idOf = (k: string) => ids[k];
  const zAt = () => 2;
  const fisher = (over: Partial<FisherInput> = {}): FisherInput => ({ ne: 7, ve: 70, castX: 10.5, castY: 4.5, waitTick: 200, x: 9.5, y: 4.5, ...over });
  const live = (vfx: VfxLayer, id: number) => vfx.active.filter((v) => v.spriteId === id && v.lifetime > 0 && !v.dead).length;
  const frame = (fx: FishingFx, vfx: VfxLayer, t: number, f: FisherInput[] = [fisher()]) => { vfx.update(t); fx.update(t, f, vfx, idOf, zAt); vfx.update(t); };

  it("no fisher: heldPose answers undefined for everyone", () => { const fx = new FishingFx(); expect(fx.heldPose(70)).toBeUndefined(); expect(fx.active).toBe(0); });
  it("a cast gives the fisher's view entity the cast pose + a line to the water point, splash + bobber spawn on schedule", () => {
    const vfx = new VfxLayer(), calls: string[] = []; const fx = new FishingFx({ retain: () => calls.push("retain"), release: () => calls.push("release") });
    frame(fx, vfx, 1.0); const p = fx.heldPose(70)!;
    expect(p.anim).toBe("cast"); expect(p.t).toBeCloseTo(0); expect(p.line).toMatchObject({ dot: 6, x: 10.5, y: 4.5, flight: 0 }); expect(p.line!.z).toBeCloseTo(2.04);
    expect(fx.heldPose(71)).toBeUndefined(); expect(calls).toEqual(["retain"]);
    frame(fx, vfx, 1.45); expect(live(vfx, 1)).toBe(1); expect(live(vfx, 2)).toBe(0); // splash, no bobber yet
    frame(fx, vfx, 1.8); expect(live(vfx, 2)).toBe(1); expect(live(vfx, 1)).toBe(1); frame(fx, vfx, 1.9); expect(live(vfx, 2)).toBe(1); expect(live(vfx, 1)).toBe(0); // exactly one splash per cast (expired, not respawned), one bobber
    expect(fx.heldPose(70)!.anim).toBe(""); expect(fx.heldPose(70)!.line!.flight).toBeUndefined();
  });
  it("a catch plays bite -> thrash + spray -> lift, the leap is told to wait for the lift, a replayed event is a duplicate", () => {
    const vfx = new VfxLayer(); const fx = new FishingFx();
    frame(fx, vfx, 1.0); frame(fx, vfx, 3.0);
    expect(fx.onCaught(7)).toBeCloseTo(FISH_FX.leapAt); expect(fx.onCaught(7)).toBe(-1); expect(fx.onCaught(99)).toBe(0); // untracked fisher: leap at once
    frame(fx, vfx, 3.05, [fisher({ waitTick: 260 })]); expect(live(vfx, 2)).toBe(0); expect(live(vfx, 3)).toBe(1); expect(fx.heldPose(70)!.anim).toBe(""); // the catch's tick also re-rolls the wait: no extra recast
    frame(fx, vfx, 3.3, [fisher({ waitTick: 260 })]); expect(fx.heldPose(70)!.anim).toBe("bend");
    frame(fx, vfx, 3.7, [fisher({ waitTick: 260 })]); expect(live(vfx, 4)).toBe(1); expect(live(vfx, 5)).toBe(1);
    const spray = vfx.active.find((v) => v.spriteId === 5)!; expect(Math.hypot(spray.x - 10.5, spray.y - 4.5)).toBeCloseTo(0.3, 5); expect(spray.x).toBeLessThan(10.5); // toward the angler
    frame(fx, vfx, 4.2, [fisher({ waitTick: 260 })]); expect(fx.heldPose(70)!.anim).toBe("lift"); expect(live(vfx, 4)).toBe(0); expect(live(vfx, 5)).toBe(0);
    frame(fx, vfx, 4.7, [fisher({ waitTick: 260 })]); expect(fx.heldPose(70)!.anim).toBe("cast"); // re-cast
  });
  it("a missed bite (the wait moved, no catch) re-casts with a fresh splash", () => {
    const vfx = new VfxLayer(); const fx = new FishingFx();
    frame(fx, vfx, 1.0); frame(fx, vfx, 5.0); expect(fx.heldPose(70)!.anim).toBe("");
    frame(fx, vfx, 6.0, [fisher({ waitTick: 300 })]); expect(fx.heldPose(70)!.anim).toBe("cast"); expect(fx.heldPose(70)!.t).toBeCloseTo(0);
    frame(fx, vfx, 6.5, [fisher({ waitTick: 300 })]); expect(live(vfx, 1)).toBeGreaterThanOrEqual(1);
  });
  it("reeling in (the Fishing component removed) kills the VFX, drops the pose and releases the streamed page; a new cast point restarts", () => {
    const vfx = new VfxLayer(), calls: string[] = []; const fx = new FishingFx({ retain: () => calls.push("retain"), release: () => calls.push("release") });
    frame(fx, vfx, 1.0); frame(fx, vfx, 2.0); expect(live(vfx, 2)).toBe(1);
    frame(fx, vfx, 2.1, []); expect(fx.heldPose(70)).toBeUndefined(); expect(live(vfx, 2)).toBe(0); expect(fx.active).toBe(0); expect(calls).toEqual(["retain", "release"]);
    frame(fx, vfx, 3.0); frame(fx, vfx, 3.1, [fisher({ castX: 11.5 })]); expect(fx.heldPose(70)!.anim).toBe("cast"); expect(fx.heldPose(70)!.line!.x).toBe(11.5);
  });
  it("missing art degrades quietly: no line dot sprite = no line; unknown vfx ids spawn nothing; no VfxLayer still answers poses", () => {
    const fx = new FishingFx(); const vfx = new VfxLayer();
    fx.update(1, [fisher()], vfx, (k) => (k === FISHING_SPRITES.dot ? undefined : undefined), zAt);
    expect(fx.heldPose(70)!.line).toBeUndefined(); expect(vfx.active).toHaveLength(0);
    const fx2 = new FishingFx(); fx2.update(1, [fisher()], undefined, idOf, zAt); expect(fx2.heldPose(70)!.anim).toBe("cast");
  });
  it("two fishers are independent (host / singleplayer worlds with AI fishers)", () => {
    const vfx = new VfxLayer(); const fx = new FishingFx();
    const a = fisher(), b = fisher({ ne: 8, ve: 80, castX: 20.5, castY: 9.5 });
    frame(fx, vfx, 1.0, [a, b]); frame(fx, vfx, 2.0, [a, b]);
    fx.onCaught(8); frame(fx, vfx, 2.3, [a, b]);
    expect(fx.heldPose(70)!.anim).toBe(""); expect(fx.heldPose(80)!.anim).toBe("bend");
  });
});

describe("ADR-835 view wiring (source pins)", () => {
  const view = readFileSync(new URL("../src/view.ts", import.meta.url), "utf8");
  it("view.ts binds heldPose, feeds Fishing entities to the driver and holds the species leap until the lift", () => {
    expect(view).toMatch(/heldPose: \(e\) => this\.fishingFx\.heldPose\(e\)/);
    expect(view).toContain("this.fishingFx.update(r.vfx.now, fishers, r.vfx, idOf");
    expect(view).toMatch(/this\.fishingFx\.onCaught\(p\.entity\)/);
    expect(view).toContain("c.due > r.vfx.now"); // the catch leap waits for the lift (FISH_FX.leapAt after the catch)
    expect(view).toContain("fx_bobber_idle"); // streamed fx_fishing page retained while anyone fishes
  });
});
