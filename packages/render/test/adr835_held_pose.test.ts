// ADR-835: the held-item pose hook (rod cast / bend / lift on its own clock) and the fishing line in SpriteBatch.emitHeld,
// the rod-tip math against the sprite vertex shader's rotation, and the delivered held_fishing_rod registry layout.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { AssetRegistry, loadManifest, mergeManifests } from "@engine/assets";
import { PACK_DIR, readManifestJson } from "@engine/assets/node";
import { AtlasManager, newResolved, type ResolvedFrame } from "../src/assets/atlasManager.js";
import { SpriteBatch } from "../src/sprites.js";
import { lineDots, rodTipOffset, LINE_MAX_DOTS, type HeldPose } from "../src/heldLine.js";
import { ROD_TIP_REL_GRIP, ROD_CELL_COLUMNS } from "../src/fishingRodTips.js";

const manifest = mergeManifests(["manifest.json", "items/manifest.items.json", "task493/manifest.task493.json"].map((p) => ({ name: p, manifest: readManifestJson(PACK_DIR + p) })) as never).manifest;
const reg = loadManifest(manifest).registry;
const ROD = reg.id("held_fishing_rod"), DOT = reg.id("fx_fishing_line_px");
const ANIMS = { idle: { n: 4, fps: 5, loop: true }, cast: { n: 6, fps: 10, loop: false }, bend: { n: 4, fps: 12, loop: true }, lift: { n: 4, fps: 8, loop: false } } as const;

describe("ADR-835 held_fishing_rod registry layout", () => {
  it("idle is the default anim; idle / cast / bend / lift have 4 / 6 / 4 / 4 frames at 5 / 10 / 12 / 8 fps, 8 facings, dirStride 18", () => {
    const s = reg.sprite(ROD);
    expect(s.animList[0]!.name).toBe("idle");
    for (const [name, a] of Object.entries(ANIMS)) {
      const an = s.animList.find((x) => x.name === name)!;
      expect(an, name).toBeDefined();
      expect(an.frames.length).toBe(a.n); expect(an.fps).toBe(a.fps); expect(an.directions).toBe(8); expect(an.dirStride).toBe(ROD_CELL_COLUMNS);
      expect(an.loop === true, name).toBe(a.loop);
    }
  });
  it("every facing x state x frame resolves to its own cell (facing * 18 + column) with the grip anchor and a rod tip", () => {
    const seen = new Set<number>();
    for (const [name, a] of Object.entries(ANIMS)) for (let f = 0; f < 8; f++) for (let i = 0; i < a.n; i++) {
      const ref = reg.dirFrame(ROD, name, f * Math.PI / 4, (i + 0.01) / a.fps);
      expect(ref.anchors?.grip, name + "/" + f + "/" + i).toEqual({ x: -3, y: -5 });
      expect(ref.frame).toBeGreaterThanOrEqual(f * ROD_CELL_COLUMNS); expect(ref.frame).toBeLessThan((f + 1) * ROD_CELL_COLUMNS);
      expect(ROD_TIP_REL_GRIP[ref.frame * 2]).toBeDefined(); seen.add(ref.frame);
    }
    expect(seen.size).toBe(144);
  });
  it("the line dot is a solid 4x4 cell on a resident atlas", () => {
    const a = (manifest.atlases as { key: string; frameW: number; frameH: number; residency?: string }[]).find((x) => x.key === "fx_fishing_line")!;
    expect(a.frameW).toBe(4); expect(a.frameH).toBe(4); expect(a.residency).toBe("resident"); expect(reg.sprite(DOT).key).toBe("fx_fishing_line_px");
  });
});

describe("ADR-835 rod tip + line math", () => {
  it("rotation matches the sprite vertex shader: positive angle is clockwise on the y-down screen (right -> down)", () => {
    const src = readFileSync(new URL("../src/sprites.ts", import.meta.url), "utf8");
    expect(src).toContain("off = vec2(cr * off.x - sr * off.y, sr * off.x + cr * off.y);"); // the shader's o[32] rotation
    const out = { x: 0, y: 0 };
    // cell 0 tip is (-9, -12) from the grip; use a synthetic table with a tip straight right of the grip
    const tips = [1, 0];
    expect(rodTipOffset(0, false, 0, 1, out, tips)).toBe(true); expect(out.x).toBeCloseTo(1.5); expect(out.y).toBeCloseTo(0.5);
    rodTipOffset(0, false, Math.PI / 2, 1, out, tips); expect(out.x).toBeCloseTo(-0.5); expect(out.y).toBeCloseTo(1.5); // (1.5, 0.5) turned 90 deg clockwise
    rodTipOffset(0, true, 0, 1, out, tips); expect(out.x).toBeCloseTo(-1.5); expect(out.y).toBeCloseTo(0.5); // mirrored body: x flips
    rodTipOffset(0, false, 0, 2, out, tips); expect(out.x).toBeCloseTo(3); expect(out.y).toBeCloseTo(1); // scaled
    expect(rodTipOffset(999, false, 0, 1, out)).toBe(false);
  });
  it("the table decodes to tip + 0.5 - grip pixel (21, 31)", () => {
    const out = { x: 0, y: 0 }; rodTipOffset(0, false, 0, 1, out); expect(out.x).toBeCloseTo(ROD_TIP_REL_GRIP[0]! + 0.5); expect(out.y).toBeCloseTo(ROD_TIP_REL_GRIP[1]! + 0.5);
  });
  it("lineDots runs tip -> end, sags below the chord, drops duplicates and never exceeds the cap", () => {
    const xy = new Float32Array(LINE_MAX_DOTS * 2), t = new Float32Array(LINE_MAX_DOTS);
    const n = lineDots(0, 0, 40, 0, 6, xy, t);
    expect(n).toBeGreaterThan(30); expect([xy[0], xy[1]]).toEqual([0, 0]); expect([xy[(n - 1) * 2], xy[(n - 1) * 2 + 1]]).toEqual([40, 0]);
    let maxY = 0; for (let i = 0; i < n; i++) maxY = Math.max(maxY, xy[i * 2 + 1]!); expect(maxY).toBe(6); // sag 6 at mid-span, below (y down)
    for (let i = 1; i < n; i++) expect(xy[i * 2] === xy[(i - 1) * 2] && xy[i * 2 + 1] === xy[(i - 1) * 2 + 1]).toBe(false);
    expect(t[0]).toBe(0); expect(t[n - 1]).toBe(1);
    expect(lineDots(0, 0, 5000, 5000, 0, xy, t)).toBeLessThanOrEqual(LINE_MAX_DOTS);
    expect(lineDots(3, 3, 3, 3, 0, xy, t)).toBe(1);
  });
});

describe("ADR-835 SpriteBatch.emitHeld with a held pose", () => {
  function rig() {
    const am = Object.create(AtlasManager.prototype) as AtlasManager;
    Object.assign(am, { registry: reg, handByEntry: new Map(), isCrisp: () => false });
    const calls: { anim: number; t: number; facing: number }[] = [];
    const rodCell = 3 * ROD_CELL_COLUMNS + 5; // cast frame 1, facing 3
    am.namedAnim = ((id: number, name: string) => (id === ROD ? ["idle", "cast", "bend", "lift"].indexOf(name) : -1)) as typeof am.namedAnim;
    am.fireAnim = (() => 0) as typeof am.fireAnim; // the rod's looping idle
    am.resolve = ((id: number, anim: number, facing: number, t: number, _fr: number, out: ResolvedFrame) => {
      if (id === DOT) { Object.assign(out, newResolved(), { entry: 7, w: 4, h: 4, ax: 2, ay: 2 }); return true; }
      calls.push({ anim, t, facing }); Object.assign(out, newResolved(), { sprite: id, frame: rodCell, w: 48, h: 48, ax: 24, ay: 36, anim: "x", atlas: 0 }); return true;
    }) as typeof am.resolve;
    am.handOf = ((r: ResolvedFrame, name?: string) => (name === "grip" ? { x: 24, y: 36, angle: 0, behind: false } : { x: 10, y: -5, angle: 20, behind: false })) as typeof am.handOf;
    const sb = Object.create(SpriteBatch.prototype) as any;
    const pushed: { x: number; y: number; key: number; scale: number }[] = [];
    let pushOcc = 0;
    Object.assign(sb, { heldRes: newResolved(), lineRes: newResolved(), lineXY: new Float32Array(LINE_MAX_DOTS * 2), lineT: new Float32Array(LINE_MAX_DOTS), lineTip: { x: 0, y: 0 }, heldStats: [0, 0, 0], offHandStats: [0, 0, 0, 0],
      iso: { tileW: 64, tileH: 32, zStep: 8, view: 0 }, zFactor: 0.01, pushOcc: () => { pushOcc++; }, push: (o: Float32Array) => { pushed.push({ x: o[0]!, y: o[1]!, key: o[2]!, scale: o[3]! }); } });
    sb.writeOne = (x: number, y: number, k: number, s: number, r: ResolvedFrame) => { const d = new Float32Array(40); d[0] = x; d[1] = y; d[2] = k; d[3] = s; d[4] = r.entry; return d; };
    const body = { ...newResolved(), ax: 20, ay: 40 };
    return { am, sb, calls, pushed, rodCell, body, pushOccCount: () => pushOcc };
  }
  it("no pose: the looping idle plays on the render clock; no line dots", () => {
    const { am, sb, calls, pushed, body } = rig();
    sb.emitHeld(am, () => ROD, 1, body, 100, 200, 1, 1, 0, false, 1, 0, "fade", 0, false, 0.37);
    expect(calls).toEqual([{ anim: 0, t: 0.37, facing: 0 }]); expect(pushed).toHaveLength(0);
  });
  it("a named pose resolves that animation on the pose clock (cast / bend / lift), unknown names fall back to the idle", () => {
    const { am, sb, calls } = rig();
    for (const [anim, t] of [["cast", 0.25], ["bend", 0.4], ["lift", 0.1]] as const) sb.emitHeld(am, () => ROD, 1, rig().body, 100, 200, 1, 1, 1, false, 1, 0, "fade", 0, false, 9, undefined, 0, { anim, t } satisfies HeldPose);
    expect(calls.map((c) => [c.anim, c.t])).toEqual([[1, 0.25], [2, 0.4], [3, 0.1]]);
    sb.emitHeld(am, () => ROD, 1, rig().body, 100, 200, 1, 1, 1, false, 1, 0, "fade", 0, false, 9, undefined, 0, { anim: "nope", t: 3 });
    expect(calls[3]).toEqual({ anim: 0, t: 9, facing: 1 });
  });
  it("the line leaves the rod tip (rotated about the grip by the hand angle) and ends at the projected water point + the end offset", () => {
    const { am, sb, pushed, rodCell, body, pushOccCount } = rig();
    const line = { dot: DOT, x: 6, y: 2, z: 0, dx: -1, dy: -8, sag: 5 };
    sb.emitHeld(am, () => ROD, 1, body, 100, 200, 1, 1, 3, false, 1, 0, "fade", 0, false, 0, undefined, 0, { anim: "cast", t: 0.2, line } satisfies HeldPose);
    expect(pushOccCount()).toBe(1); expect(pushed.length).toBeGreaterThan(10);
    const hx = 100 + (10 - 20), hy = 200 + (-5 - 40), a = 20 * Math.PI / 180; // hand = the grip pin
    const tx = ROD_TIP_REL_GRIP[rodCell * 2]! + 0.5, ty = ROD_TIP_REL_GRIP[rodCell * 2 + 1]! + 0.5;
    const first = pushed[0]!;
    expect(first.x).toBe(Math.round(hx + tx * Math.cos(a) - ty * Math.sin(a))); expect(first.y).toBe(Math.round(hy + tx * Math.sin(a) + ty * Math.cos(a)));
    const last = pushed[pushed.length - 1]!; expect(last.x).toBe(Math.round((6 - 2) * 32 - 1)); expect(last.y).toBe(Math.round((6 + 2) * 16 - 8));
    for (const p of pushed) expect(p.scale).toBe(0.25); // one art pixel (4x4 solid cell at 0.25)
    expect(first.key).toBeCloseTo(1 + 0.05 + 0.025, 6); expect(last.key).toBeCloseTo(8 + 0.05 + 0.05, 6); // rod key -> end-point key (xu + xv + z * zFactor + 0.05 + HELD_BIAS)
    for (let i = 1; i < pushed.length; i++) expect(pushed[i]!.key).toBeGreaterThan(pushed[i - 1]!.key); // blended monotonically along the line
  });
  it("a mirrored body mirrors the tip and negates the angle (flipX)", () => {
    const a = rig(), b = rig();
    const line = { dot: DOT, x: 3, y: 3, z: 0, dx: 0, dy: 0, sag: 0, flight: 0 }; // flight 0: the free end sits on the tip -> one dot at the tip
    a.sb.emitHeld(a.am, () => ROD, 1, a.body, 100, 200, 1, 1, 3, false, 1, 0, "fade", 0, false, 0, undefined, 0, { anim: "", t: 0, line });
    b.sb.emitHeld(b.am, () => ROD, 1, b.body, 100, 200, 1, 1, 3, true, 1, 0, "fade", 0, false, 0, undefined, 0, { anim: "", t: 0, line });
    const hxa = 100 - 10, hxb = 100 + 10, tx = ROD_TIP_REL_GRIP[a.rodCell * 2]! + 0.5, ty = ROD_TIP_REL_GRIP[a.rodCell * 2 + 1]! + 0.5, ang = 20 * Math.PI / 180;
    expect(a.pushed[0]!.x).toBe(Math.round(hxa + tx * Math.cos(ang) - ty * Math.sin(ang)));
    expect(b.pushed[0]!.x).toBe(Math.round(hxb + -tx * Math.cos(-ang) - ty * Math.sin(-ang)));
    expect(b.pushed[0]!.y).toBe(Math.round(200 - 45 + -tx * Math.sin(-ang) + ty * Math.cos(-ang)));
  });
  it("cast flight moves the free end from the tip to the water along an arc", () => {
    const base = { dot: DOT, x: 6, y: 2, z: 0, dx: 0, dy: 0, sag: 0, arc: 12 };
    const end = (u: number | undefined) => { const r = rig(); r.sb.emitHeld(r.am, () => ROD, 1, r.body, 100, 200, 1, 1, 3, false, 1, 0, "fade", 0, false, 0, undefined, 0, { anim: "cast", t: 0, line: { ...base, ...(u === undefined ? {} : { flight: u }) } }); const p = r.pushed[r.pushed.length - 1]!; return [p.x, p.y]; };
    expect(end(undefined)).toEqual([128, 128]); expect(end(1)).toEqual([128, 128]);
    const half = end(0.5); expect(half[0]).not.toBe(128);
  });
  it("without a pose binding nothing is called (no allocation on the common path): heldPose is optional", () => {
    const src = readFileSync(new URL("../src/sprites.ts", import.meta.url), "utf8");
    expect(src).toContain("cx.bindings.heldPose?.(e)");
  });
});
