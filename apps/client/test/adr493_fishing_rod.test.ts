/**
 * ADR-493 / ADR-835: the held fishing rod. ADR-835 replaced the runtime painter (fishing-rod-art.ts, one static 8-facing pose) with
 * binary art: atlas held_fishing_rod = 18 columns x 8 facing rows of 48x48 cells (idle 4, cast 6, bend 4, lift 4 frames), PNG + KTX2 + exact
 * @2x page, pack/task493. The fragment also carries fx_fishing (stream, 64x32 water VFX) and the one-pixel line dot atlas.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const dir = resolve(__dirname, "../../../packages/assets/pack/task493/");
type Anim = { frameMeta: Record<string, { anchors: { grip: { x: number; y: number } } }>; dirStride: number; directions: number; fps: number; frames: number[]; loop?: boolean };
type Atlas = { key: string; image: string; ktx2: string; frameW: number; frameH: number; columns: number; rows: number; residency?: string; pages?: { scale: number; image: string; ktx2: string }[] };
type Sprite = { key: string; atlas: string; category: string; anchor: { x: number; y: number }; animations: Record<string, Anim> };
const frag = JSON.parse(readFileSync(resolve(dir, "manifest.task493.json"), "utf8")) as { name: string; atlases: Atlas[]; sprites: Sprite[] };

describe("ADR-835 fishing rod art (pack/task493 fragment)", () => {
  it("held_fishing_rod is an 18x8 atlas of 48x48 cells with real PNG + KTX2 + exact 2x pages, resident", () => {
    const a = frag.atlases.find((x) => x.key === "held_fishing_rod")!;
    expect([a.columns, a.rows, a.frameW, a.frameH]).toEqual([18, 8, 48, 48]);
    expect(a.residency).toBe("resident");
    for (const f of [a.image, a.ktx2, a.pages![0]!.image, a.pages![0]!.ktx2]) expect(existsSync(resolve(dir, f)), f).toBe(true);
    expect(a.pages![0]!.scale).toBe(2);
  });
  it("the rod sprite keeps the hand anchor, idle first (the default / looping sway), and the four named states", () => {
    const s = frag.sprites.find((x) => x.key === "held_fishing_rod")!;
    expect(s.anchor).toEqual({ x: 0.5, y: 0.75 }); expect(s.category).toBe("equipment");
    expect(Object.keys(s.animations)).toEqual(["idle", "cast", "bend", "lift"]);
    const want = { idle: [4, 5, true], cast: [6, 10, false], bend: [4, 12, true], lift: [4, 8, false] } as const;
    for (const [n, [frames, fps, loop]] of Object.entries(want)) { const an = s.animations[n]!; expect([an.frames.length, an.fps, an.loop === true, an.directions, an.dirStride]).toEqual([frames, fps, loop, 8, 18]); }
    const used = new Set<number>();
    for (const an of Object.values(s.animations)) for (let f = 0; f < 8; f++) for (const c of an.frames) {
      const cell = c + f * 18; used.add(cell);
      expect(an.frameMeta[String(cell)]!.anchors.grip, "cell " + cell).toEqual({ x: -3, y: -5 }); // the grip pin, like the axe
    }
    expect(used.size).toBe(144);
  });
  it("fx_fishing is a streamed 8x4 atlas of 64x32 cells with the five water VFX, waterline anchor (0.5, 0.75)", () => {
    const a = frag.atlases.find((x) => x.key === "fx_fishing")!;
    expect([a.columns, a.rows, a.frameW, a.frameH, a.residency]).toEqual([8, 4, 64, 32, "stream"]);
    for (const f of [a.image, a.ktx2, a.pages![0]!.image, a.pages![0]!.ktx2]) expect(existsSync(resolve(dir, f)), f).toBe(true);
    const want: Record<string, [number, number, boolean]> = { fx_bobber_idle: [6, 6, true], fx_bobber_bite: [6, 10, false], fx_cast_splash: [4, 10, false], fx_fish_thrash: [6, 12, true], fx_line_spray: [4, 10, true] };
    for (const [k, [frames, fps, loop]] of Object.entries(want)) {
      const s = frag.sprites.find((x) => x.key === k)!; expect(s.atlas).toBe("fx_fishing"); expect(s.category).toBe("vfx"); expect(s.anchor).toEqual({ x: 0.5, y: 0.75 });
      const an = s.animations.idle!; expect([an.frames.length, an.fps, an.loop === true], k).toEqual([frames, fps, loop]);
    }
  });
  it("the line dot is a resident solid 4x4 cell", () => {
    const a = frag.atlases.find((x) => x.key === "fx_fishing_line")!; expect([a.frameW, a.frameH, a.columns, a.rows, a.residency]).toEqual([4, 4, 1, 1, "resident"]);
    expect(frag.sprites.find((x) => x.key === "fx_fishing_line_px")!.atlas).toBe("fx_fishing_line");
  });
});

describe("ADR-835 the runtime rod painter is gone", () => {
  const src = (f: string) => readFileSync(resolve(__dirname, "../src/" + f), "utf8");
  it("fishing-rod-art.ts no longer exists and nothing imports it or paints a rod group", () => {
    expect(existsSync(resolve(__dirname, "../src/fishing-rod-art.ts"))).toBe(false);
    for (const f of ["view.ts", "painted-groups.ts", "painted-parallel.ts"]) { expect(src(f), f).not.toMatch(/fishing-rod-art|rodAtlasSources|paintRodPixels|rodSpecs/); expect(src(f), f).not.toMatch(/paintGroup\("rod"|case "rod"|def\("rod"/); }
  });
  it("the retired painter's blob-URL source override is not wired (the binary atlas serves the rod)", () => {
    expect(src("view.ts")).not.toContain("ROD_ATLAS_KEY");
  });
});
