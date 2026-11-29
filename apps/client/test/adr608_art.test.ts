// @vitest-environment jsdom
/**
 * ADR-608 art: the powered gates + tall / wide electric fences are painted at runtime
 * (adr608-art.ts) against the layout-only fragment (pack/adr608). Verified numerically like
 * ADR-420 / ADR-540 — every cell painted, swing steps and spark frames distinct, the motor
 * swing visibly different from the hand swing, damage stages distinct, and the fragment's
 * frame matrices exactly matching the painter's index math. The user's phone is the final
 * visual check.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ADR608_ATLAS_KEYS, ADR608_CELL_H, adr608FenceFrame, adr608GateFrame, adr608MenuIconsCss,
  adr608SwingFrame, installAdr608MenuIcons, paintAdr608Atlases, paintAdr608MenuIconPixels,
  type PaintedAtlas,
} from "../src/adr608-art.js";

const frag = JSON.parse(readFileSync("packages/assets/pack/adr608/manifest.adr608.json", "utf8")) as {
  atlases: { key: string; frameW: number; frameH: number; columns: number; rows: number }[];
  sprites: { key: string; atlas: string; building?: { piece: string; footprint: { w: number; h: number }; frames: number[][]; states?: Record<string, number[][]> }; animations: Record<string, { fps: number; loop?: boolean }> }[];
};
const atlases = paintAdr608Atlases();
const byKey = new Map(atlases.map((a) => [a.key, a]));

const cellSig = (a: PaintedAtlas, frame: number, cols: number, cellW: number): string => {
  const cx = (frame % cols) * cellW, cy = Math.floor(frame / cols) * ADR608_CELL_H;
  let opaque = 0; let sum = 0;
  for (let y = cy; y < cy + ADR608_CELL_H; y++) for (let x = cx; x < cx + cellW; x++) {
    const i = (y * a.width + x) * 4;
    // position-weighted: a translated copy of the same shape (a jumping spark arc) must differ
    if (a.pixels[i + 3]! > 0) { opaque++; sum += a.pixels[i]! * 3 + a.pixels[i + 1]! * 5 + a.pixels[i + 2]! * 7 + (x - cx) * 11 + (y - cy) * 13; }
  }
  return `${opaque}:${sum}`;
};
const fragAtlas = (key: string) => frag.atlases.find((a) => a.key === key)!;

describe("ADR-608 painted atlases", () => {
  it("paints exactly the fragment's atlases at the fragment's dimensions", () => {
    expect(atlases.map((a) => a.key)).toEqual([...ADR608_ATLAS_KEYS]);
    for (const fa of frag.atlases) {
      const a = byKey.get(fa.key)!;
      expect(a.width, fa.key).toBe(fa.frameW * fa.columns);
      expect(a.height, fa.key).toBe(fa.frameH * fa.rows);
      expect(a.width).toBeLessThanOrEqual(2048); expect(a.height).toBeLessThanOrEqual(2048);
    }
  });

  it("every frame cell is painted, and damage stages differ", () => {
    for (const fa of frag.atlases) {
      const a = byKey.get(fa.key)!;
      const sigs = new Set<string>();
      for (let f = 0; f < fa.columns * fa.rows; f++) {
        const s = cellSig(a, f, fa.columns, fa.frameW);
        expect(Number(s.split(":")[0]), `${fa.key} frame ${f} empty`).toBeGreaterThan(40);
        sigs.add(s);
      }
      // stages of the same view differ (baked damage), so cells are far from all-identical
      expect(sigs.size, fa.key).toBeGreaterThan(fa.columns * fa.rows * 0.5);
    }
  });

  it("gate swing steps sweep, the motor set differs from the hand set, and open != closed", () => {
    for (const [piece, swing, motor] of [["adr608_gate1", "adr608_gate1_swing", "adr608_gate1_swing_powered"], ["adr608_gate2", "adr608_gate2_swing", "adr608_gate2_swing_powered"]] as const) {
      const pa = byKey.get(piece)!, sa = byKey.get(swing)!, ma = byKey.get(motor)!;
      const w = fragAtlas(piece).frameW;
      const steps = [0, 1, 2, 3].map((s) => cellSig(sa, adr608SwingFrame(s, 0, 0), 4, w));
      expect(new Set(steps).size).toBe(4);
      expect(cellSig(ma, adr608SwingFrame(1, 0, 0), 4, w)).not.toBe(steps[1]);
      expect(cellSig(pa, adr608GateFrame(0, 0, 0), 4, w)).not.toBe(cellSig(pa, adr608GateFrame(1, 0, 0), 4, w));
    }
  });

  it("fence spark frames arc (distinct from unlit and from each other)", () => {
    for (const key of ["adr608_fence_tall", "adr608_fence_wide"] as const) {
      const a = byKey.get(key)!, w = fragAtlas(key).frameW;
      const frames = [-1, 0, 1, 2, 3].map((s) => cellSig(a, adr608FenceFrame(s, 0, 0), 4, w));
      expect(new Set(frames).size).toBe(5);
    }
  });
});

describe("ADR-608 fragment layout", () => {
  it("declares the eight sprites with the painter's frame math and the door swing contract", () => {
    const spr = (k: string) => frag.sprites.find((s) => s.key === k)!;
    for (const key of ["gate_powered_1", "gate_powered_2", "fence_powered_tall", "fence_powered_wide"]) {
      expect(spr(key), key).toBeDefined();
      expect(spr(key).building!.piece).toBe(key);
    }
    for (const base of ["gate_powered_1", "gate_powered_2"]) {
      const b = spr(base).building!;
      expect(b.states!.closed).toEqual(b.frames);
      expect(b.states!.closed![0]).toEqual([0, 1, 2, 3].map((s) => adr608GateFrame(0, 0, s)));
      expect(b.states!.open![0]).toEqual([0, 1, 2, 3].map((s) => adr608GateFrame(1, 0, s)));
      for (const [suffix, fps] of [["swing", 8], ["swing_powered", 20]] as const) {
        const sw = spr(`${base}_${suffix}`);
        expect(Object.keys(sw.building!.states!)).toEqual(["swing1", "swing2", "swing3", "swing4"]);
        expect(sw.building!.states!.swing3![1]).toEqual([0, 1, 2, 3].map((s) => adr608SwingFrame(2, 1, s)));
        expect(sw.animations.swing!.fps).toBe(fps);
        expect(sw.animations.swing!.loop).toBe(false);
      }
    }
    for (const key of ["fence_powered_tall", "fence_powered_wide"]) {
      const b = spr(key).building!;
      expect(b.states!.unlit![0]).toEqual([0, 1, 2, 3].map((s) => adr608FenceFrame(-1, 0, s)));
      expect(b.frames[0]).toEqual([0, 1, 2, 3].map((s) => adr608FenceFrame(0, 0, s)));
      expect(spr(key).animations.idle!.fps).toBe(8);
    }
  });

  it("menu icons paint from the world art and install build + kit rules", () => {
    for (const key of ["gate_powered_1", "gate_powered_2", "fence_powered_tall", "fence_powered_wide"] as const) {
      const icon = paintAdr608MenuIconPixels(key);
      let opaque = 0;
      for (let i = 3; i < icon.pixels.length; i += 4) if (icon.pixels[i]! > 0) opaque++;
      expect(opaque, key).toBeGreaterThan(200);
    }
    const css = adr608MenuIconsCss(new Map([["gate_powered_1", "data:x"]]));
    expect(css).toContain('[data-icon="build_gate_powered_1"]');
    expect(css).toContain('[data-icon="unit_gate_powered_1"]');
    expect(installAdr608MenuIcons(undefined, new Map([["fence_powered_wide", "data:y"]]))).toBe(true);
    const style = document.getElementById("adr608-menu-icons")!;
    expect(style.textContent).toContain('[data-icon="build_fence_powered_wide"]');
  });
});
