/**
 * ADR-658 / ADR-663: every door tier draws hand-drawn atlas art — never the ADR-636 code painter.
 *  - tiers 1 / 3: the original door_wood / door_metal (pack `openings`; swings in building `door_swing_openings`)
 *  - tiers 0 / 2 / 4 / 5: Art & Assets' delivery (building `door_tiers`, `door_swing_tiers_a|b`), 16 columns =
 *    rot*4 + damage stage (damage baked, no crack overlay); tier 5 adds unlit / open_unlit poses, an emissive
 *    mask on the lit rows only, and the 20 fps motor swing (door_swing_powered@tier5).
 * Geometry is pinned on the decoded PNGs against the original slot (closed leaf x 54..75, y 30..99 in the 128 cell,
 * ground y 96), so a sheet that would overhang the jambs or float off the threshold fails here. Every door sprite
 * (closed / open / swing / motor swing) is layer 2 so it draws in front of its doorway's inner reveal.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildPieceVisual } from "@engine/assets";
import { loadMergedPackManifest } from "@engine/assets/node";
import { ADR636_ATLAS_KEYS, DOOR_ART_TIERS, adr636MenuIconsCss, paintAdr636Atlases } from "../src/adr636-art.js";
import { DoorView, doorArt, doorStateIndex } from "../src/door-view.js";
import { decodeRgba } from "./png-rgba.js";

type SpriteJson = { key: string; atlas: string; building?: { piece: string; frames: number[][]; states?: Record<string, number[][]>; crackOverlay?: string }; animations: Record<string, { frames: number[]; fps: number; rotations?: number[][] }> };
type AtlasJson = { key: string; image: string; frameW: number; frameH: number; columns: number; rows: number; masks?: { emissive?: string } };
type Manifest = { atlases: AtlasJson[]; sprites: SpriteJson[] };
const read = (p: string): Manifest => JSON.parse(readFileSync(p, "utf8")) as Manifest;
const PACK = read("packages/assets/pack/manifest.json");
const BUILDING = read("packages/assets/pack/building/manifest.building.json");
const FRAG = read("packages/assets/pack/adr636/manifest.adr636.json");
const DIR: Record<string, string> = { openings: "packages/assets/pack/", door_swing_openings: "packages/assets/pack/building/", door_tiers: "packages/assets/pack/building/", door_swing_tiers_a: "packages/assets/pack/building/", door_swing_tiers_b: "packages/assets/pack/building/" };
const atlasJson = (key: string): AtlasJson => [...PACK.atlases, ...BUILDING.atlases].find((a) => a.key === key)!;
const pngs = new Map<string, ReturnType<typeof decodeRgba>>();
const png = (file: string) => { let p = pngs.get(file); if (!p) { p = decodeRgba(readFileSync(file)); pngs.set(file, p); } return p; };
const cellOf = (atlas: string, frame: number, mask = false) => {
  const a = atlasJson(atlas); const p = png(DIR[atlas]! + (mask ? a.masks!.emissive! : a.image));
  return { a, p, cx: (frame % a.columns) * a.frameW, cy: Math.floor(frame / a.columns) * a.frameH };
};
/** Opaque (alpha > 200, so the ground shadow never counts) bbox [x0, y0, x1, y1) + hash of one frame. */
const frameInfo = (atlas: string, frame: number): { box: [number, number, number, number]; opaque: number; hash: number } => {
  const { a, p, cx, cy } = cellOf(atlas, frame); let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, opaque = 0, hash = 0;
  for (let y = 0; y < a.frameH; y++) for (let x = 0; x < a.frameW; x++) {
    const i = ((cy + y) * p.w + cx + x) * 4;
    if (p.rgba[i + 3]! > 200) { opaque++; hash = (hash * 31 + p.rgba[i]! * 7 + p.rgba[i + 1]! * 5 + p.rgba[i + 2]! * 3 + x * 11 + y * 13) >>> 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return { box: [x0, y0, x1 + 1, y1 + 1], opaque, hash };
};
const maskLit = (atlas: string, frame: number): number => {
  const { a, p, cx, cy } = cellOf(atlas, frame, true); let n = 0;
  for (let y = 0; y < a.frameH; y++) for (let x = 0; x < a.frameW; x++) { const i = ((cy + y) * p.w + cx + x) * 4; if (p.rgba[i + 3]! > 0 && p.rgba[i]! + p.rgba[i + 1]! + p.rgba[i + 2]! > 0) n++; }
  return n;
};
const fragSprite = (piece: string): SpriteJson => FRAG.sprites.find((s) => s.building?.piece === piece)!;
/** The original door_metal's measured poses (alpha > 200): open x-bounds per rotation. */
const OPEN_X: [number, number][] = [[38, 59], [52, 72], [69, 90], [56, 77]];

describe("ADR-663: every door tier draws hand-drawn atlas art (no code-drawn door anywhere)", () => {
  it("door@tierN / door_swing@tierN point at the atlas each tier owns; damage is baked (no crack overlay)", () => {
    for (let t = 0; t <= 5; t++) {
      const want = DOOR_ART_TIERS.get(t)!; const d = fragSprite(`door@tier${t}`), sw = fragSprite(`door_swing@tier${t}`);
      expect(d.atlas, `door t${t}`).toBe(want.door); expect(sw.atlas, `swing t${t}`).toBe(want.swing);
      expect(d.building!.crackOverlay, `t${t}`).toBeUndefined();
      expect(Object.keys(sw.building!.states!)).toEqual(["swing1", "swing2", "swing3", "swing4"]);
      expect(sw.animations.swing!.fps, `t${t} hand swing`).toBe(16);
      expect(sw.animations.swing!.rotations!.length).toBe(4);
    }
    // tiers 1 / 3 keep the original frame tables verbatim
    for (const [t, key, swKey] of [[1, "door_wood", "door_wood_swing"], [3, "door_metal", "door_metal_swing"]] as const) {
      expect(fragSprite(`door@tier${t}`).building!.states).toEqual(PACK.sprites.find((s) => s.key === key)!.building!.states);
      expect(fragSprite(`door_swing@tier${t}`).building!.states).toEqual(BUILDING.sprites.find((s) => s.key === swKey)!.building!.states);
    }
    const motor = fragSprite("door_swing_powered@tier5");
    expect(motor.atlas).toBe("door_swing_tiers_b"); expect(motor.animations.swing!.fps).toBe(20);
    expect(Object.keys(fragSprite("door@tier5").building!.states!).sort()).toEqual(["closed", "open", "open_unlit", "unlit"]);
    expect(fragSprite("door").atlas).toBe("openings"); expect(fragSprite("door_swing").atlas).toBe("door_swing_openings");
  });

  it("every referenced frame is real art that fits the doorway slot: no overhang across the jambs, no gap at the threshold", () => {
    for (let t = 0; t <= 5; t++) {
      const d = fragSprite(`door@tier${t}`), sw = fragSprite(`door_swing@tier${t}`);
      const sets: [string, SpriteJson][] = [[`door t${t}`, d], [`swing t${t}`, sw], ...(t === 5 ? [["motor t5", fragSprite("door_swing_powered@tier5")] as [string, SpriteJson]] : [])];
      for (const [label, s] of sets) for (const [st, rows] of Object.entries(s.building!.states!)) for (const row of rows) for (const f of row) expect(frameInfo(s.atlas, f).opaque, `${label} ${st} frame ${f}`).toBeGreaterThan(300);
      for (let r = 0; r < 4; r++) {
        const closedStates = ["closed", ...(t === 5 ? ["unlit"] : [])], openStates = ["open", ...(t === 5 ? ["open_unlit"] : [])];
        for (const st of closedStates) for (let dmg = 0; dmg < 4; dmg++) {
          const [x0, y0, x1, y1] = frameInfo(d.atlas, d.building!.states![st]![r]![dmg]!).box;
          if (dmg === 0) { expect(y0, `t${t} ${st} r${r} top (66 px leaf)`).toBeGreaterThanOrEqual(29); expect(y0).toBeLessThanOrEqual(31); expect(y1, `t${t} ${st} r${r} reaches the threshold`).toBeGreaterThanOrEqual(99); }
          expect(x0, `t${t} ${st} r${r} d${dmg} left jamb`).toBeGreaterThanOrEqual(53); expect(x1, `t${t} ${st} r${r} d${dmg} right jamb`).toBeLessThanOrEqual(76);
          expect(y1, `t${t} ${st} r${r} d${dmg} bottom`).toBeLessThanOrEqual(101);
        }
        for (const st of openStates) {
          const [x0, , x1] = frameInfo(d.atlas, d.building!.states![st]![r]![0]!).box;
          expect(Math.abs(x0 - OPEN_X[r]![0]), `t${t} ${st} r${r} left`).toBeLessThanOrEqual(1); expect(Math.abs(x1 - OPEN_X[r]![1]), `t${t} ${st} r${r} right`).toBeLessThanOrEqual(1);
        }
        expect(frameInfo(d.atlas, d.building!.states!.closed![r]![0]!).hash, `t${t} r${r} closed != open`).not.toBe(frameInfo(d.atlas, d.building!.states!.open![r]![0]!).hash);
        const steps = [1, 2, 3, 4].map((k) => frameInfo(sw.atlas, sw.building!.states![`swing${k}`]![r]![0]!).hash);
        expect(new Set(steps).size, `t${t} r${r} swing steps distinct`).toBe(4);
        const stages = [0, 1, 2, 3].map((k) => frameInfo(d.atlas, d.building!.states!.closed![r]![k]!).hash);
        expect(new Set(stages).size, `t${t} r${r} damage stages distinct`).toBe(4);
      }
    }
  });

  it("tier 5 glows only while lit: the emissive mask covers the lit / motor rows and nothing else", () => {
    const d = fragSprite("door@tier5"), hand = fragSprite("door_swing@tier5"), motor = fragSprite("door_swing_powered@tier5");
    for (let r = 0; r < 4; r++) {
      expect(maskLit("door_tiers", d.building!.states!.closed![r]![0]!), `lit closed r${r}`).toBeGreaterThan(5);
      expect(maskLit("door_tiers", d.building!.states!.open![r]![0]!), `lit open r${r}`).toBeGreaterThan(5);
      expect(maskLit("door_tiers", d.building!.states!.unlit![r]![0]!), `unlit r${r}`).toBe(0);
      expect(maskLit("door_tiers", d.building!.states!.open_unlit![r]![0]!), `open_unlit r${r}`).toBe(0);
      for (let k = 1; k <= 4; k++) {
        expect(maskLit("door_swing_tiers_b", motor.building!.states![`swing${k}`]![r]![0]!), `motor swing${k} r${r}`).toBeGreaterThan(0);
        expect(maskLit("door_swing_tiers_b", hand.building!.states![`swing${k}`]![r]![0]!), `hand swing${k} r${r}`).toBe(0);
      }
    }
    for (let t = 0; t < 5; t++) if (t !== 1 && t !== 3) for (const st of ["closed", "open"]) expect(maskLit("door_tiers", fragSprite(`door@tier${t}`).building!.states![st]![0]![0]!), `t${t} ${st} never glows`).toBe(0);
  });

  it("the ADR-636 painter paints no door, door swing or door icon", () => {
    for (const k of ADR636_ATLAS_KEYS) expect(k.startsWith("adr636_door"), k).toBe(false);
    expect(paintAdr636Atlases().some((a) => a.key.startsWith("adr636_door"))).toBe(false);
    expect(FRAG.atlases.some((a) => a.key.startsWith("adr636_door"))).toBe(false);
    const doorSprites = FRAG.sprites.filter((sp) => /^door(_swing(_powered)?)?(@tier\d)?$/.test(sp.building?.piece ?? ""));
    expect(doorSprites.length).toBe(15); for (const sp of doorSprites) expect((sp.building as { layer?: number }).layer, sp.key).toBe(2);
    expect(adr636MenuIconsCss(new Map([0, 1, 2, 3, 4, 5].map((t) => [`door@${t}`, "data:x"])))).not.toContain("build_door_");
    const panel = readFileSync("apps/client/src/gameplay-panels.css", "utf8");
    for (let t = 0; t <= 5; t++) expect(panel, `build_door_t${t} icon`).toMatch(new RegExp(`\\[data-icon="build_door_t${t}"\\]\\{--cz-ipos:`));
  });

  it("the merged registry resolves every tier's door, its states and swings; tier 5 picks unlit poses and the motor swing", async () => {
    const reg = (await loadMergedPackManifest()).result.registry;
    const base = { type: 0, rot: 0, variant: 0, damageStage: 0, paint: 0, tint: 0, level: 0 } as const;
    for (let t = 0; t <= 5; t++) {
      const art = doorArt(reg, "door", base as never, { pieceKey: () => "door", tier: t });
      expect(art.visualId, `t${t}`).toBeGreaterThan(0); expect(reg.sprite(art.visualId).atlas.key).toBe(DOOR_ART_TIERS.get(t)!.door);
      // ADR-663: a door shares its doorway's exact edge pivot (same depth key), and the twig / fallback doorway paints an
      // opaque inner reveal across the opening. Layer 2 (+0.01 depth) keeps the leaf in front of it at every tier.
      const wd = buildPieceVisual(reg, base as never, { pieceKey: () => "wall_doorway", tier: t } as never);
      expect(buildPieceVisual(reg, base as never, { pieceKey: () => "door", tier: t } as never).layer, `t${t} door layer`).toBe(2);
      expect(wd.layer, `t${t} doorway layer`).toBe(1);
      expect(art.closed).toBeGreaterThanOrEqual(0); expect(art.open).toBeGreaterThan(art.closed);
      expect(art.swingVis, `t${t} swing`).toBeDefined(); expect(art.swing.every((i) => i >= 0)).toBe(true);
      expect(reg.sprite(art.swingVis!).atlas.key).toBe(DOOR_ART_TIERS.get(t)!.swing);
      if (t === 5) {
        expect(art.closedUnlit).toBeGreaterThanOrEqual(0); expect(art.openUnlit).toBeGreaterThanOrEqual(0);
        expect(doorStateIndex(art, 0, true)).toBe(art.closedUnlit); expect(doorStateIndex(art, 1, true)).toBe(art.openUnlit);
        expect(doorStateIndex(art, 0, false)).toBe(art.closed);
        expect(art.swingVisPowered).toBeDefined(); expect(art.fpsPowered).toBe(20);
        const v = new DoorView(); v.sync(1, 0, () => art, art.visualId, true); v.sync(1, 1, () => art, art.visualId, true);
        expect(v.swingSprite(1), "powered: motor swing").toBe(art.swingVisPowered);
        const u = new DoorView(); u.sync(2, 0, () => art, art.visualId, false, true); expect(u.sync(2, 1, () => art, art.visualId, false, true)).toBe(art.openUnlit);
        expect(u.swingSprite(2), "no power: hand swing").toBe(art.swingVis);
      } else { expect(art.closedUnlit).toBe(-1); expect(doorStateIndex(art, 0, true), "no unlit art: lit pose").toBe(art.closed); }
    }
  }, 120_000);
});
