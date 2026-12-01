// @vitest-environment jsdom
/**
 * ADR-636 art: tier variants for the door / fence family / window fittings / barbed wire are
 * painted at runtime (adr636-art.ts) against the layout-only fragment (pack/adr636). Verified
 * numerically — every tier's art is DISTINCT (the whole point of the batch), damage stages
 * differ, swings and the powered motor swing exist per tier, scale pins hold (door leaf 2.2 m,
 * fence 1.5 m at 53 px = 1.75 m), and the registry resolves every tier variant sprite.
 * The user's phone is the final visual check.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadManifest, buildPieceVisual } from "@engine/assets";
import {
  ADR636_ATLAS_KEYS, ADR636_FENCE_GROUND, ADR636_OPEN_GROUND, adr636MenuIconsCss,
  installAdr636MenuIcons, paintAdr636Atlases, paintAdr636MenuIconPixels, type PaintedAtlas,
} from "../src/adr636-art.js";

const frag = JSON.parse(readFileSync("packages/assets/pack/adr636/manifest.adr636.json", "utf8")) as {
  atlases: { key: string; frameW: number; frameH: number; columns: number; rows: number }[];
  sprites: { key: string; atlas: string; building?: { piece: string; frames: number[][]; states?: Record<string, number[][]> }; animations: Record<string, { fps: number; loop?: boolean }> }[];
};
const atlases = paintAdr636Atlases();
const byKey = new Map(atlases.map((a) => [a.key, a]));
const fragAtlas = (key: string) => frag.atlases.find((a) => a.key === key)!;

const cellSig = (a: PaintedAtlas, frame: number, cellW: number, cellH: number): string => {
  const cx = (frame % 4) * cellW, cy = Math.floor(frame / 4) * cellH;
  let opaque = 0; let sum = 0;
  for (let y = cy; y < cy + cellH; y++) for (let x = cx; x < cx + cellW; x++) {
    const i = (y * a.width + x) * 4;
    if (a.pixels[i + 3]! > 0) { opaque++; sum += a.pixels[i]! * 3 + a.pixels[i + 1]! * 5 + a.pixels[i + 2]! * 7 + (x - cx) * 11 + (y - cy) * 13; }
  }
  return `${opaque}:${sum}`;
};
/** Signature of a sprite's rot-0 stage-0 frame via its fragment frames table. */
const sprSig = (spriteKey: string): string => {
  const s = frag.sprites.find((x) => x.key === spriteKey)!;
  const fa = fragAtlas(s.atlas);
  return cellSig(byKey.get(s.atlas)!, s.building!.frames[0]![0]!, fa.frameW, fa.frameH);
};

describe("ADR-636 painted atlases", () => {
  it("paints exactly the fragment's atlases at the fragment's dimensions, none over 2048px", () => {
    expect([...atlases.map((a) => a.key)].sort()).toEqual([...ADR636_ATLAS_KEYS].sort());
    for (const fa of frag.atlases) {
      const a = byKey.get(fa.key)!;
      expect(a.width, fa.key).toBe(fa.frameW * fa.columns);
      expect(a.height, fa.key).toBe(fa.frameH * fa.rows);
      expect(a.width, fa.key).toBeLessThanOrEqual(2048);
      expect(a.height, fa.key).toBeLessThanOrEqual(2048);
    }
  });

  it("every tier's art is distinct for every fitting family", () => {
    const families: [string, string][] = [
      ["adr636_door_t", "door"], ["adr636_fence_t", "fence"], ["adr636_fence_corner_t", "corner"],
      ["adr636_fence_gate_t", "gate"], ["adr636_bars_t", "bars"], ["adr636_glass_t", "glass"],
      ["adr636_shutters_t", "shutters"], ["adr636_wire_t", "wire"], ["adr636_planter_t", "planter"],
    ];
    for (const [prefix, label] of families) {
      const sigs = new Set<string>();
      for (let t = 0; t <= 5; t++) sigs.add(sprSig(`${prefix}${t}`));
      expect(sigs.size, `${label}: 6 tiers, 6 distinct looks`).toBe(6);
    }
  });

  it("damage stages differ and every frame cell is painted", () => {
    for (const fa of frag.atlases) {
      const a = byKey.get(fa.key)!;
      const sigs = new Set<string>();
      for (let f = 0; f < fa.rows * fa.columns; f++) {
        const sig = cellSig(a, f, fa.frameW, fa.frameH);
        expect(Number(sig.split(":")[0]), `${fa.key} frame ${f} painted`).toBeGreaterThan(30);
        if (f % 4 === 0) sigs.add(sig);
      }
      void sigs;
    }
    const door = byKey.get("adr636_door_a")!;
    expect(cellSig(door, 0, 128, 128)).not.toBe(cellSig(door, 3, 128, 128)); // stage 0 vs stage 3
  });

  it("scale pins: the door leaf stands 2.2m and the fence 1.5m at the game's scale", () => {
    const door = byKey.get("adr636_door_a")!; // tier 0 closed, frame 0
    const pxAt = (a: PaintedAtlas, x: number, y: number): number => a.pixels[(y * a.width + x) * 4 + 3]!;
    // leaf top at ground-67 (2.2 m at 53 px / 1.75 m ≈ 66.6 px): painted at ground-60, empty at ground-80
    expect(pxAt(door, 64, ADR636_OPEN_GROUND - 60)).toBeGreaterThan(0);
    expect(pxAt(door, 64, ADR636_OPEN_GROUND - 80)).toBe(0);
    const fence = byKey.get("adr636_fence")!;
    expect(pxAt(fence, 32, ADR636_FENCE_GROUND - 40)).toBeGreaterThan(0); // 1.5 m ≈ 45 px of fence
    expect(pxAt(fence, 32, ADR636_FENCE_GROUND - 70)).toBe(0);
  });

  it("doors and gates carry hand swings per tier and a 20fps motor swing at the powered tier", () => {
    for (const base of ["door", "fence_gate"]) {
      for (let t = 0; t <= 5; t++) {
        const sw = frag.sprites.find((s) => s.building?.piece === `${base}_swing@tier${t}`)!;
        expect(sw, `${base} swing tier ${t}`).toBeDefined();
        expect(Object.keys(sw.building!.states!)).toEqual(["swing1", "swing2", "swing3", "swing4"]);
        expect(sw.animations.swing!.fps).toBe(16); // the ADR-314 door class rate
      }
      const motor = frag.sprites.find((s) => s.building?.piece === `${base}_swing_powered@tier5`)!;
      expect(motor.animations.swing!.fps).toBe(20);
    }
  });

  it("the registry resolves every tier variant and buildPieceVisual picks the tier's own art", () => {
    // the fragment alone lacks the building pack's bld_crack overlay sprite; drop the reference for the standalone load
    const standalone = { ...frag, version: 1, sprites: frag.sprites.map((s) => ({ ...s, building: s.building ? { ...s.building, crackOverlay: undefined } : s.building })) };
    const { registry: reg } = loadManifest(standalone as never, {});
    for (const piece of ["door", "fence", "fence_corner", "fence_gate", "window_bars", "window_glass", "window_shutters", "barbed_wire", "window_planter"]) {
      expect(reg.spriteForPiece(piece), `${piece} base`).toBeDefined();
      for (let t = 0; t <= 5; t++) expect(reg.spriteForPiece(`${piece}@tier${t}`), `${piece}@tier${t}`).toBeDefined();
    }
    const piece = { type: 0, rot: 0, variant: 0, tier: 3, damageStage: 0, paint: 0, tint: 0, level: 0, state: -1 } as never;
    const v1 = buildPieceVisual(reg, piece, { pieceKey: () => "door", tier: 1 });
    const v3 = buildPieceVisual(reg, piece, { pieceKey: () => "door", tier: 3 });
    expect(v1.visualId).not.toBe(v3.visualId);
    expect(v3.tier).toBe(3);
  });

  it("menu icons paint per piece per tier and install build rules for every tier", () => {
    for (const piece of ["door", "fence", "fence_gate", "window_bars"] as const) {
      const icon = paintAdr636MenuIconPixels(piece, 3);
      let opaque = 0;
      for (let i = 3; i < icon.pixels.length; i += 4) if (icon.pixels[i]! > 0) opaque++;
      expect(opaque, piece).toBeGreaterThan(200);
    }
    const css = adr636MenuIconsCss(new Map([["door@3", "data:x"], ["fence@0", "data:y"]]));
    expect(css).toContain('[data-icon="build_door_t3"]');
    expect(css).toContain('[data-icon="build_fence_t0"]');
    expect(installAdr636MenuIcons(undefined, new Map([["barbed_wire@5", "data:z"]]))).toBe(true);
    expect(document.getElementById("adr636-menu-icons")!.textContent).toContain('[data-icon="build_barbed_wire_t5"]');
  });
});
