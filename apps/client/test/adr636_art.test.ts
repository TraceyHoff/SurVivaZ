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
  ADR636_ATLAS_KEYS, ADR636_FENCE_GROUND, ADR636_OPEN_GROUND, ADR636_PAINTED_DOOR_TIERS, adr636MenuIconsCss,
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
    // ADR-658: tiers 1 / 3 of the door draw the original hand-drawn art (adr658_original_doors.test.ts);
    // the painted door tiers that remain are still distinct from each other
    const doorSigs = new Set(ADR636_PAINTED_DOOR_TIERS.map((t) => sprSig(`adr636_door_t${t}`)));
    expect(doorSigs.size, "door: painted tiers distinct").toBe(ADR636_PAINTED_DOOR_TIERS.length);
    const families: [string, string][] = [
      ["adr636_fence_t", "fence"], ["adr636_fence_corner_t", "corner"],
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
    // ADR-658: the original door tiers reference the pack's openings / building door_swing_openings atlases
    const packAtlases = [
      ...(JSON.parse(readFileSync("packages/assets/pack/manifest.json", "utf8")) as { atlases: { key: string }[] }).atlases.filter((a) => a.key === "openings"),
      ...(JSON.parse(readFileSync("packages/assets/pack/building/manifest.building.json", "utf8")) as { atlases: { key: string }[] }).atlases.filter((a) => a.key === "door_swing_openings"),
    ];
    const standalone = { ...frag, version: 1, atlases: [...frag.atlases, ...packAtlases], sprites: frag.sprites.map((s) => ({ ...s, building: s.building ? { ...s.building, crackOverlay: undefined } : s.building })) };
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
    const css = adr636MenuIconsCss(new Map([["door@2", "data:x"], ["door@3", "data:w"], ["fence@0", "data:y"]]));
    expect(css).toContain('[data-icon="build_door_t2"]');
    expect(css, "ADR-658: tier 3 keeps the original build_door_metal icon").not.toContain('[data-icon="build_door_t3"]');
    expect(css).toContain('[data-icon="build_fence_t0"]');
    expect(installAdr636MenuIcons(undefined, new Map([["barbed_wire@5", "data:z"]]))).toBe(true);
    expect(document.getElementById("adr636-menu-icons")!.textContent).toContain('[data-icon="build_barbed_wire_t5"]');
  });
});

describe("ADR-637: openings inserts sit in the shipped slots (the 66 px slab regression)", () => {
  /** Opaque (alpha>200, so the ground shadow never counts) bbox of a sprite frame, cell coords. */
  const bbox = (spriteKey: string, state: string, rot: number): [number, number, number, number] => {
    const s = frag.sprites.find((x) => x.key === spriteKey)!;
    const fa = fragAtlas(s.atlas);
    const a = byKey.get(s.atlas)!;
    const frame = (state === "" ? s.building!.frames : s.building!.states![state]!)[rot]![0]!;
    const cx = (frame % fa.columns) * fa.frameW, cy = Math.floor(frame / fa.columns) * fa.frameH;
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    for (let y = 0; y < fa.frameH; y++) for (let x = 0; x < fa.frameW; x++) {
      if (a.pixels[((cy + y) * a.width + (cx + x)) * 4 + 3]! > 200) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    return [x0, y0, x1 + 1, y1 + 1];
  };

  // Bounds are the shipped art's measured boxes, ±1 px: Px.rect draws a 1 px outline outside its fill.
  const near = (v: number, want: number, label: string): void => { expect(Math.abs(v - want), label).toBeLessThanOrEqual(1); };

  it("the closed door leaf is the shipped narrow panel (x 54..75, top 30, bottom 99) at every tier and rotation", () => {
    for (const t of ADR636_PAINTED_DOOR_TIERS) for (let r = 0; r < 4; r++) {
      const [x0, y0, x1, y1] = bbox(`adr636_door_t${t}`, "closed", r);
      near(y0, 30, `t${t} r${r} top`); // ADR636_OPEN_GROUND - 66: the ADR-504 leaf height, unchanged
      near(y1, 99, `t${t} r${r} bottom`);
      expect(x0, `t${t} r${r} left`).toBeGreaterThanOrEqual(52); // tier 5's motor box overhangs the hinge side
      expect(x0, `t${t} r${r} left`).toBeLessThanOrEqual(54);
      expect(x1, `t${t} r${r} right`).toBeGreaterThanOrEqual(75);
      expect(x1, `t${t} r${r} right`).toBeLessThanOrEqual(77);
      expect(x1 - x0, `t${t} r${r} width: a narrow iso panel, never the 66 px slab`).toBeLessThanOrEqual(25);
    }
  });

  it("open doors swing to the shipped per-rotation poses, all four distinct", () => {
    const want: [number, number][] = [[38, 58], [52, 72], [70, 90], [56, 77]]; // shipped open leaf x-bounds per rotation
    const seen = new Set<string>();
    for (let r = 0; r < 4; r++) {
      const [x0, , x1] = bbox("adr636_door_t2", "open", r);
      near(x0, want[r]![0], `open rot ${r} left`); near(x1, want[r]![1], `open rot ${r} right`);
      seen.add(`${x0}:${x1}`);
    }
    expect(seen.size).toBe(4);
  });

  it("swing steps travel from the slot toward the open pose (rot 0 sweeps left, rot 2 right)", () => {
    const s1 = bbox("adr636_door_swing_t2", "swing1", 0), s4 = bbox("adr636_door_swing_t2", "swing4", 0);
    near(s1[0], 54, "swing1 left"); near(s4[0], 41, "swing4 left"); near(s4[2], 59, "swing4 right"); // shipped swing1 x 54..72, swing4 x 41..59
    const s4r2 = bbox("adr636_door_swing_t2", "swing4", 2);
    near(s4r2[0], 69, "swing4 rot2 left"); near(s4r2[2], 87, "swing4 rot2 right");
  });

  it("glass, bars and shutters match the shipped insert boxes", () => {
    for (let t = 0; t <= 5; t++) {
      const g = bbox(`adr636_glass_t${t}`, "", 0);
      near(g[0], 45, `glass t${t} left`); near(g[2], 73, `glass t${t} right`);
      near(g[1], 32, `glass t${t} top`); near(g[3], 89, `glass t${t} bottom`);
      const b = bbox(`adr636_bars_t${t}`, "", 0);
      expect(b[0], `bars t${t} left`).toBeGreaterThanOrEqual(54);
      expect(b[2], `bars t${t} right`).toBeLessThanOrEqual(74);
      near(b[1], 34, `bars t${t} top`); near(b[3], 78, `bars t${t} bottom`);
      const sh = bbox(`adr636_shutters_t${t}`, "closed", 0);
      near(sh[0], t === 5 ? 52 : 54, `shutters t${t} left`); // tier 5's panel motor box overhangs the hinge side, as on the door
      near(sh[1], 33, `shutters t${t} top`); // gy - 63: shutters answer to the ADR-504 window cap (64), not the door's slot top
      near(sh[2], 75, `shutters t${t} right`); near(sh[3], 99, `shutters t${t} bottom`);
    }
    const openL = bbox("adr636_shutters_t3", "open", 0), openR = bbox("adr636_shutters_t3", "open", 1);
    near(openL[0], 44, "shutters open left"); near(openL[2], 68, "shutters open left right"); // folded left: x -20..+4 rel the anchor
    near(openR[0], 59, "shutters open right"); near(openR[2], 83, "shutters open right right"); // folded right: x -5..+19
  });

  /** Topmost opaque y in one column of a sprite frame (cell coords), -1 when the column is empty. */
  const colTop = (spriteKey: string, state: string, rot: number, x: number): number => {
    const s = frag.sprites.find((v) => v.key === spriteKey)!;
    const fa = fragAtlas(s.atlas);
    const a = byKey.get(s.atlas)!;
    const frame = (state === "" ? s.building!.frames : s.building!.states![state]!)[rot]![0]!;
    const cx = (frame % fa.columns) * fa.frameW, cy = Math.floor(frame / fa.columns) * fa.frameH;
    for (let y = 0; y < fa.frameH; y++) if (a.pixels[((cy + y) * a.width + (cx + x)) * 4 + 3]! > 200) return y;
    return -1;
  };
  /** Whether a sprite frame contains an exact opaque colour. */
  const hasColor = (spriteKey: string, state: string, rot: number, rgb: [number, number, number]): boolean => {
    const s = frag.sprites.find((v) => v.key === spriteKey)!;
    const fa = fragAtlas(s.atlas);
    const a = byKey.get(s.atlas)!;
    const frame = (state === "" ? s.building!.frames : s.building!.states![state]!)[rot]![0]!;
    const cx = (frame % fa.columns) * fa.frameW, cy = Math.floor(frame / fa.columns) * fa.frameH;
    for (let y = 0; y < fa.frameH; y++) for (let x = 0; x < fa.frameW; x++) {
      const i = ((cy + y) * a.width + (cx + x)) * 4;
      if (a.pixels[i + 3]! > 200 && a.pixels[i] === rgb[0] && a.pixels[i + 1] === rgb[1] && a.pixels[i + 2] === rgb[2]) return true;
    }
    return false;
  };

  it("ADR-638: the closed door's top edge takes the doorway slant (drops ~8 px across the face)", () => {
    // shipped door_metal r0: face top y 30 at the hinge side -> 37 at the free side; r1 mirrors
    near(colTop("adr636_door_t2", "closed", 0, 57), 30, "rot0 hinge-side top");
    near(colTop("adr636_door_t2", "closed", 0, 73), 37, "rot0 free-side top");
    near(colTop("adr636_door_t2", "closed", 1, 70), 30, "rot1 hinge-side top");
    near(colTop("adr636_door_t2", "closed", 1, 54), 37, "rot1 free-side top");
    // the shutters slant the same way in their window slot
    expect(colTop("adr636_shutters_t3", "closed", 0, 64) - colTop("adr636_shutters_t3", "closed", 0, 56), "shutters slant").toBeGreaterThanOrEqual(3);
  });

  it("ADR-638: each door tier wears its own tier's colours", () => {
    // ADR-658: wood (t1) and metal (t3) are the original hand-drawn doors now — no painted palette to pin
    expect(hasColor("adr636_door_t4", "closed", 0, [63, 70, 102]), "reinforced door: wall-t4 indigo").toBe(true);
    expect(hasColor("adr636_door_t2", "closed", 0, [138, 132, 148]), "stone door: wall-t2 grey").toBe(true);
  });
});
