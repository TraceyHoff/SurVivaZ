/**
 * ADR-914: mirror spike + other/scene. Phone ADR-913: checkerboard gone, new 0/0, but
 * syMirror spiked 85-112 ms while moving (normal 4-15) and scene/terr built 3 chunks/99 ms
 * in one frame. Root causes: a chunk insert/delete bumps structureGen, so tilesStable went
 * false and every stationary entity paid gr() twice + two writeXform checks that frame;
 * syncRaid allocated per piece per frame; terrain visit() rebuilt every stale chunk inline.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { LongFrameRecorder } from "../src/long-frames.js";
import { RaidFx } from "../src/raid-fx.js";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("ADR-914: mirror spike + other/scene", () => {
  it("stationary skip no longer depends on the global tile gen; one gr() settles prev==cur", () => {
    const v = src("../src/view.ts");
    expect(v).toContain("else if (stationary && vTf.data.z[vtfSlot] === Math.fround(gr(cur.x, cur.y, cur.z))");
    expect(v).not.toContain("const canSkipXform");
    expect(v).toContain("const gz2 = gr(cur.x, cur.y, cur.z);");
    // node-hit / hit-seen / animated entities still rewrite (wiggle/flinch paths intact)
    expect(v).toContain("(!hasNodeHit || !this.nodeHit.has(e)) && (!hasHitSeen || !this.hitSeen.has(e))");
  });
  it("syncRaid pools pieces and reads hoisted stores; RaidFx reuses its seen set", () => {
    const v = src("../src/view.ts");
    expect(v).toContain("let rp = this.raidPieces[this.raidN];");
    expect(v).not.toContain("this.raidPieces.push({ e,");
    expect(src("../src/raid-fx.ts")).toContain("seenScratch");
  });
  it("terrain visit builds at most one stale-but-drawable chunk inline; no-rows chunks still build", () => {
    const t = src("../../../packages/render/src/terrainTiles.ts");
    expect(t).toContain("else if (inlineBuilds >= 1 && (t as TileChunk | undefined) && (t!.deferrals ?? 0) < STAMP_DEFER_MAX)");
    expect(t).toContain("inlineBuilds++; this.visitBuilds++;");
  });
  it("mirror interior counts ride the long-frame line (mir xf/skip/anim/piece)", () => {
    let now = 0; const cbs: Array<() => void> = [];
    const r = new LongFrameRecorder({ now: () => now, raf: (cb) => cbs.push(cb), heapMB: () => undefined });
    r.start(); cbs.shift()!();
    r.frameStats({ syXf: 12, sySkip: 2000, syAnim: 40, syPieceN: 300 });
    now = 200; cbs.shift()!();
    expect(r.lines().join("\n")).toContain("mir 12/2000/40/300");
    expect(r.records()[0]!.sySkip).toBe(2000);
  });
  it("RaidFx step behaviour unchanged across pooled reuse (hit, repair, collapse)", () => {
    const fx = new RaidFx(); const spawned: unknown[] = [];
    const art = { ids: { vfx: { tryId: () => 1 } }, effect: () => ({ sprite: 1, anim: "a", lifetime: 1, blend: "normal" }), sprite: () => ({ animList: [{ name: "a" }] }) };
    const sink = { spawn: (s: unknown) => spawned.push(s) };
    const pieces = [{ e: 1, x: 0, y: 0, z: 0, hp: 100, tier: 0 }];
    fx.step(art as never, sink, pieces, 0);
    pieces[0]!.hp = 50; fx.step(art as never, sink, pieces, 1); // hit
    pieces[0]!.hp = 80; fx.step(art as never, sink, pieces, 2); // repair
    fx.step(art as never, sink, [], 3); // collapse within window
    expect(fx.counts.get("raid_hit_wood")).toBe(1);
    expect(fx.counts.get("raid_repair")).toBe(1);
    expect(fx.counts.get("raid_collapse")).toBe(1);
  });
});
