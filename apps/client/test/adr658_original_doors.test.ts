/**
 * ADR-658: the door's tiers draw the ORIGINAL hand-drawn door art wherever it exists — tier 1 the
 * shipped door_wood, tier 3 the shipped door_metal (pack `openings` atlas: closed / open poses with
 * the four damage stages baked per column; building `door_swing_openings`: swing1..4 per rotation).
 * The ADR-636/637/638 code-drawn door is no longer painted for those tiers. Tiers with no original
 * art (0 twig, 2 stone, 4 reinforced, 5 powered + its motor swing) keep the painted door until Art
 * delivers theirs (/workspace/share/doors/ART_BRIEF.md); that list is pinned here, so delivering a
 * tier's art means moving it from PENDING_ART into ORIGINAL below.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildPieceVisual } from "@engine/assets";
import { loadMergedPackManifest } from "@engine/assets/node";
import { ADR636_ATLAS_KEYS, ADR636_PAINTED_DOOR_TIERS, ORIGINAL_DOOR_TIERS, adr636MenuIconsCss, paintAdr636Atlases } from "../src/adr636-art.js";
import { decodeRgba } from "./png-rgba.js";

type SpriteJson = { key: string; atlas: string; building?: { piece: string; frames: number[][]; states?: Record<string, number[][]>; crackOverlay?: string }; animations: Record<string, { frames: number[]; fps: number; rotations?: number[][] }> };
type AtlasJson = { key: string; image: string; frameW: number; frameH: number; columns: number; rows: number };
type Manifest = { atlases: AtlasJson[]; sprites: SpriteJson[] };
const read = (p: string): Manifest => JSON.parse(readFileSync(p, "utf8")) as Manifest;
const PACK = read("packages/assets/pack/manifest.json");
const BUILDING = read("packages/assets/pack/building/manifest.building.json");
const FRAG = read("packages/assets/pack/adr636/manifest.adr636.json");

/** The real (shipped PNG) atlases door art may live in, with their files on disk. */
const REAL_ATLASES = new Map<string, { atlas: AtlasJson; file: string }>([
  ["openings", { atlas: PACK.atlases.find((a) => a.key === "openings")!, file: "packages/assets/pack/atlases/openings.png" }],
  ["door_swing_openings", { atlas: BUILDING.atlases.find((a) => a.key === "door_swing_openings")!, file: "packages/assets/pack/building/atlases/door_swing_openings.png" }],
]);
const ORIGINAL: Record<number, { door: string; swing: string }> = { 1: { door: "door_wood", swing: "door_wood_swing" }, 3: { door: "door_metal", swing: "door_metal_swing" } };
const PENDING_ART = [0, 2, 4, 5];

const fragSprite = (piece: string): SpriteJson => FRAG.sprites.find((s) => s.building?.piece === piece)!;
const pixels = new Map<string, ReturnType<typeof decodeRgba>>();
const png = (atlas: string) => { let p = pixels.get(atlas); if (!p) { p = decodeRgba(readFileSync(REAL_ATLASES.get(atlas)!.file)); pixels.set(atlas, p); } return p; };
/** Opaque pixel count + colour hash of one atlas frame (cell coords). */
const frameSig = (atlas: string, frame: number): { opaque: number; hash: number } => {
  const a = REAL_ATLASES.get(atlas)!.atlas; const p = png(atlas);
  const cx = (frame % a.columns) * a.frameW, cy = Math.floor(frame / a.columns) * a.frameH;
  let opaque = 0, hash = 0;
  for (let y = 0; y < a.frameH; y++) for (let x = 0; x < a.frameW; x++) {
    const i = ((cy + y) * p.w + cx + x) * 4;
    if (p.rgba[i + 3]! > 200) { opaque++; hash = (hash * 31 + p.rgba[i]! * 7 + p.rgba[i + 1]! * 5 + p.rgba[i + 2]! * 3 + x * 11 + y * 13) >>> 0; }
  }
  return { opaque, hash };
};

describe("ADR-658: every door tier with original art draws it, not the code-drawn door", () => {
  it("the original / pending split covers all six tiers and matches the painter", () => {
    expect([...ORIGINAL_DOOR_TIERS.keys()].sort()).toEqual(Object.keys(ORIGINAL).map(Number));
    for (const [t, o] of ORIGINAL_DOOR_TIERS) expect(o, `tier ${t}`).toEqual(ORIGINAL[t]);
    expect([...ADR636_PAINTED_DOOR_TIERS]).toEqual(PENDING_ART);
    expect([...Object.keys(ORIGINAL).map(Number), ...PENDING_ART].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("tiers 1 and 3: door + swing sprites point at the shipped PNG atlases with the original frames (closed, open, 4 swing steps, 4 rotations, 4 damage stages)", () => {
    for (const [ts, o] of Object.entries(ORIGINAL)) {
      const t = Number(ts);
      const door = fragSprite(`door@tier${t}`), src = PACK.sprites.find((s) => s.key === o.door)!;
      expect(REAL_ATLASES.has(door.atlas), `door@tier${t} atlas ${door.atlas}`).toBe(true);
      expect(existsSync(REAL_ATLASES.get(door.atlas)!.file)).toBe(true);
      expect(door.atlas).toBe(src.atlas);
      expect(door.building!.states).toEqual(src.building!.states);
      expect(door.building!.frames).toEqual(src.building!.frames);
      expect(door.building!.crackOverlay, "damage is baked in the original columns").toBeUndefined();
      const sw = fragSprite(`door_swing@tier${t}`), swSrc = BUILDING.sprites.find((s) => s.key === o.swing)!;
      expect(sw.atlas).toBe("door_swing_openings");
      expect(sw.building!.states).toEqual(swSrc.building!.states);
      expect(sw.animations.swing).toEqual(swSrc.animations.swing);
      expect(Object.keys(sw.building!.states!)).toEqual(["swing1", "swing2", "swing3", "swing4"]);
      // every referenced frame is real, non-empty pixels; closed differs from open, swing steps differ
      for (const [state, rows] of Object.entries({ ...door.building!.states!, ...Object.fromEntries(Object.entries(sw.building!.states!).map(([k, v]) => [`sw:${k}`, v])) })) {
        const atlas = state.startsWith("sw:") ? sw.atlas : door.atlas;
        for (const row of rows) for (const f of row) expect(frameSig(atlas, f).opaque, `t${t} ${state} frame ${f}`).toBeGreaterThan(300);
      }
      for (let r = 0; r < 4; r++) {
        expect(frameSig(door.atlas, door.building!.states!.closed![r]![0]!).hash).not.toBe(frameSig(door.atlas, door.building!.states!.open![r]![0]!).hash);
        const steps = ["swing1", "swing2", "swing3", "swing4"].map((k) => frameSig(sw.atlas, sw.building!.states![k]![r]![0]!).hash);
        expect(new Set(steps).size, `t${t} rot ${r} swing steps distinct`).toBe(4);
      }
    }
    // the untiered base door keeps the original wood door
    expect(fragSprite("door").atlas).toBe("openings");
    expect(fragSprite("door_swing").atlas).toBe("door_swing_openings");
  });

  it("the painter no longer paints a door or swing for tiers 1 / 3", () => {
    for (const k of ["adr636_door_b", "adr636_door_swing_t1", "adr636_door_swing_t3"]) expect(ADR636_ATLAS_KEYS as readonly string[]).not.toContain(k);
    const painted = new Set(paintAdr636Atlases().map((a) => a.key));
    for (const s of FRAG.sprites) {
      const piece = s.building?.piece ?? "";
      const m = /^door(?:_swing)?@tier(\d)$/.exec(piece);
      if (!m) continue;
      const t = Number(m[1]);
      if (t in ORIGINAL) expect(painted.has(s.atlas), `${piece} must not be code-drawn`).toBe(false);
      else expect(painted.has(s.atlas), `${piece} keeps a working painted door until its art lands`).toBe(true);
    }
    const css = adr636MenuIconsCss(new Map([0, 1, 2, 3, 4, 5].map((t) => [`door@${t}`, "data:x"])));
    for (const t of [1, 3]) expect(css).not.toContain(`build_door_t${t}"`);
    const panel = readFileSync("apps/client/src/gameplay-panels.css", "utf8");
    expect(panel).toContain('[data-icon="build_door_t1"]{--cz-ipos:46.67% 16.67%}'); // = build_door_wood's tile
    expect(panel).toContain('[data-icon="build_door_t3"]{--cz-ipos:53.33% 16.67%}'); // = build_door_metal's tile
  });

  it("the merged registry (client + server) resolves every tier's door and swing; tiers 1 / 3 land on the shipped atlases", async () => {
    const { result } = await loadMergedPackManifest();
    const reg = result.registry;
    for (let t = 0; t <= 5; t++) {
      const base = { type: 0, rot: 0, variant: 0, damageStage: 0, paint: 0, tint: 0, level: 0 } as const;
      const v = buildPieceVisual(reg, { ...base, state: "closed" } as never, { pieceKey: () => "door", tier: t });
      const o = buildPieceVisual(reg, { ...base, state: "open" } as never, { pieceKey: () => "door", tier: t });
      const sw = buildPieceVisual(reg, { ...base, state: "swing1" } as never, { pieceKey: () => "door_swing", tier: t });
      expect(v.visualId, `door t${t}`).toBeGreaterThan(0); expect(v.stateIndex).toBeGreaterThanOrEqual(0); expect(o.stateIndex).toBeGreaterThan(v.stateIndex);
      expect(sw.visualId, `door swing t${t}`).toBeGreaterThan(0);
      const atlas = reg.sprite(v.visualId).atlas.key, swAtlas = reg.sprite(sw.visualId).atlas.key;
      if (t in ORIGINAL) { expect(atlas, `door t${t}`).toBe("openings"); expect(swAtlas, `swing t${t}`).toBe("door_swing_openings"); }
      else { expect(atlas.startsWith("adr636_door_"), `door t${t} pending art`).toBe(true); expect(swAtlas.startsWith("adr636_door_swing_"), `swing t${t}`).toBe(true); }
    }
  }, 120_000);
});
