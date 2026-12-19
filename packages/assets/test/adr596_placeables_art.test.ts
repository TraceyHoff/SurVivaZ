import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeRgba } from "../../../apps/client/test/png-rgba.js";

// docs/ART_PLACEABLES_DELIVERY.md (ADR-596 / ADR-597): 24 new placeables on their own streamed pages plc_<class> (+ @2x,
// + emissive mask), hearth convention (ADR-218) like the electricity tier; bedroll + cold_frame are static decor sprites.
const root = "packages/assets/pack/building/";
const man = JSON.parse(readFileSync(root + "manifest.building.json", "utf8"));
const items = JSON.parse(readFileSync("packages/assets/pack/items/manifest.items.json", "utf8")) as { sprites: { key: string; atlas: string; animations: { idle: { frames: number[] } } }[]; atlases: { key: string; residency?: string }[] };
type Anim = { frames: number[]; fps: number; loop?: boolean; rotations?: number[][] };
type Spr = { key: string; atlas: string; anchor: { x: number; y: number }; rotationArt?: string; animations: Record<string, Anim>;
  building?: { piece: string; footprint: { w: number; h: number }; layer: number; frames: number[][]; states?: Record<string, number[][]>; crackOverlay?: string } };
type Atlas = { key: string; image: string; frameW: number; frameH: number; columns: number; rows: number; ktx2?: string; residency?: string;
  pages?: { scale: number; image: string; ktx2?: string; masksKtx2?: Record<string, string> }[]; masks?: Record<string, string>; masksKtx2?: Record<string, string> };
const byKey = new Map<string, Spr>(man.sprites.map((s: Spr) => [s.key, s]));
const atlas = new Map<string, Atlas>(man.atlases.map((a: Atlas) => [a.key, a]));
const FB = JSON.parse(readFileSync("packages/gameplay/data/sprite_fallbacks.json", "utf8")) as { sprites: Record<string, unknown>; icons?: Record<string, unknown> };
const CLS: Record<string, [number, number, number]> = { s: [64, 88, 70], t: [72, 120, 102], w: [104, 120, 94], l: [136, 152, 116] };
// key: [class, painted rows, active frames (0 = static), fps, footprint w, h, height m, glow]
const P: Record<string, [string, number, number, number, number, number, number, boolean]> = {
  drying_rack: ["s", 2, 4, 3, 1, 1, 1.5, false], tanning_rack: ["s", 2, 4, 3, 1, 1, 1.6, false], tripwire_alarm: ["s", 2, 4, 6, 1, 1, 0.3, false],
  bedroll: ["w", 2, 0, 1, 1, 2, 0.12, false], rain_barrel: ["s", 1, 4, 2, 1, 1, 0.95, false], compost_bin: ["s", 1, 4, 2, 1, 1, 0.9, false],
  smokehouse: ["l", 2, 6, 8, 2, 2, 2.4, true], chicken_coop: ["w", 2, 4, 3, 2, 1, 1.4, false], cold_frame: ["s", 1, 0, 1, 1, 1, 0.4, false],
  cistern: ["l", 1, 4, 2, 2, 2, 1.8, false], charcoal_kiln: ["l", 1, 6, 6, 2, 2, 1.6, true], brick_kiln: ["l", 1, 6, 8, 2, 2, 1.8, true],
  sand_filter: ["s", 1, 4, 3, 1, 1, 1.2, false], mini_fridge: ["s", 2, 4, 4, 1, 1, 0.85, true], upright_freezer: ["t", 2, 4, 4, 1, 1, 1.8, true],
  food_dehydrator: ["s", 2, 4, 6, 1, 1, 0.5, true], water_purifier: ["s", 1, 4, 6, 1, 1, 1.1, true], electric_grain_mill: ["s", 2, 6, 10, 1, 1, 1.0, true],
  sprinkler: ["s", 1, 4, 8, 1, 1, 0.5, true], air_conditioner: ["s", 2, 4, 4, 1, 1, 0.6, true], bed_heated: ["w", 2, 4, 2, 1, 2, 0.55, true],
  electric_fence: ["s", 2, 4, 8, 1, 1, 1.5, true], security_camera: ["s", 2, 4, 4, 1, 1, 0.2, true], door_opener: ["s", 2, 4, 4, 1, 1, 0.15, true],
};
const POWERED = ["mini_fridge", "upright_freezer", "food_dehydrator", "water_purifier", "electric_grain_mill", "sprinkler", "air_conditioner", "bed_heated", "electric_fence", "security_camera", "door_opener"];
const png = (p: string) => { const d = decodeRgba(readFileSync(root + p)); return { width: d.w, height: d.h, data: d.rgba }; };
const PX_M = 53 / 1.75;

describe("ADR-596 / ADR-597 placeables art", () => {
  it("every key has its own sprite on a plc_<class> page (hearth lit/unlit convention, static pieces one frame per facing)", () => {
    expect(Object.keys(P).length).toBe(24);
    let frames = 0;
    for (const [k, [cls, rows, nf, fps, fw, fh]] of Object.entries(P)) {
      const s = byKey.get(k)!; expect(s, k).toBeDefined(); expect(s.atlas, k).toBe(`plc_${cls}`);
      expect(FB.sprites[k], `${k}: placeholder must go once the art ships`).toBeUndefined();
      const a = atlas.get(s.atlas)!; const [w, h, oy] = CLS[cls]!;
      expect([a.frameW, a.frameH], k).toEqual([w, h]); expect(s.anchor, k).toEqual({ x: 0.5, y: oy / h });
      expect(s.rotationArt, k).toBe(rows === 1 ? "mirror" : "unique4");
      expect(s.building!.piece, k).toBe(k); expect(s.building!.footprint, k).toEqual({ w: fw, h: fh }); expect(s.building!.crackOverlay).toBe("bld_crack");
      expect(s.building!.frames.length, k).toBe(rows === 1 ? 1 : 4);
      if (nf === 0) { expect(s.animations.unlit, k).toBeUndefined(); expect(s.animations.idle!.frames.length, k).toBe(1); frames += rows; continue; }
      expect(s.animations.idle!.loop, k).toBe(true); expect(s.animations.idle!.fps, k).toBe(fps); expect(s.animations.idle!.frames.length, k).toBe(nf);
      expect(s.animations.unlit!.frames.length, k).toBe(1); expect(s.building!.states!.unlit!.length, k).toBe(rows === 1 ? 1 : 4);
      if (rows > 1) { const r = s.animations.idle!.rotations!; for (let i = 0; i < 4; i++) expect(r[i], k).toEqual(r[i % rows]); expect(new Set(r.slice(0, 2).flat()).size, k).toBe(2 * nf); }
      frames += rows * (nf + 1);
    }
    expect(frames).toBe(195);   // brief section 4 total
  });

  it("pages: 1x + @2x + emissive (+@2x) PNG and KTX2, streamed, inside the 2048 px layer limit", () => {
    const plc = (man.atlases as Atlas[]).filter((a) => a.key.startsWith("plc_") && a.key !== "plc_placeholders"); expect(plc.map((a) => a.key).sort()).toEqual(["plc_l", "plc_s", "plc_t", "plc_w"]);
    for (const a of plc) {
      expect(a.residency, a.key).toBe("stream"); expect(a.ktx2 && a.masksKtx2?.emissive && a.pages?.[0]?.ktx2 && a.pages?.[0]?.masksKtx2?.emissive, a.key).toBeTruthy();
      for (const f of [a.image, a.ktx2!, a.masks!.emissive!, a.pages![0]!.image, a.pages![0]!.ktx2!]) expect(statSync(root + f).size, f).toBeGreaterThan(0);
      const im = png(a.image); expect([im.width, im.height], a.key).toEqual([a.columns * a.frameW, a.rows * a.frameH]);
      const i2 = png(a.pages![0]!.image); expect([i2.width, i2.height]).toEqual([2 * im.width, 2 * im.height]); expect(Math.max(i2.width, i2.height)).toBeLessThanOrEqual(2048);
    }
  });

  it("true scale (>= round(height m x 30.29) px tall), binary alpha on solid art, glow only in active frames of glowing pieces", () => {
    for (const [k, [cls, rows, nf, , , , hm, glows]] of Object.entries(P)) {
      const s = byKey.get(k)!; const a = atlas.get(s.atlas)!; const col = png(a.image); const em = png(a.masks!.emissive!); const oy = CLS[cls]![2];
      const scan = (img: { width: number; data: Uint8Array }, i: number) => { const x0 = (i % a.columns) * a.frameW, y0 = Math.floor(i / a.columns) * a.frameH; let minY = a.frameH, maxY = 0, n = 0;
        for (let y = 0; y < a.frameH; y++) for (let x = 0; x < a.frameW; x++) { const al = img.data[((y0 + y) * img.width + x0 + x) * 4 + 3]!; if (al >= 128) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); } if (al > 0) n++; }
        return { minY, maxY, n }; };
      const cold = nf === 0 ? s.building!.frames.map((f) => f[0]!) : (rows === 1 ? [s.animations.unlit!.frames[0]!] : s.animations.unlit!.rotations!.slice(0, rows).map((x) => x[0]!));
      for (const i of cold) { const c = scan(col, i); expect(c.maxY - c.minY + 1, `${k} height`).toBeGreaterThanOrEqual(Math.round(hm * PX_M)); expect(oy - c.minY, k).toBeLessThan(oy); expect(scan(em, i).n, `${k} unlit glow`).toBe(0); }
      if (nf && glows) { const lit = rows === 1 ? s.animations.idle!.frames : s.animations.idle!.rotations!.slice(0, rows).flat(); expect(lit.some((i) => scan(em, i).n > 0), `${k} active glow`).toBe(true); }
    }
  });

  it("icons: build_<key> for all 24 (items_build_plc), unit_<key> = the same cell for the 11 powered pieces, dried_fish / dried_fruit", () => {
    const ik = new Map(items.sprites.map((s) => [s.key, s]));
    for (const k of Object.keys(P)) expect(ik.get(`build_${k}`)?.atlas, k).toBe("items_build_plc");
    expect(new Set(Object.keys(P).map((k) => ik.get(`build_${k}`)!.animations.idle.frames[0])).size).toBe(24);
    for (const k of POWERED) { const u = ik.get(`unit_${k}`)!; expect(u.atlas, k).toBe("items_build_plc"); expect(u.animations.idle.frames, k).toEqual(ik.get(`build_${k}`)!.animations.idle.frames); }
    for (const k of ["dried_fish", "dried_fruit"]) { expect(ik.get(k)?.atlas, k).toBe("items_plc"); expect(FB.icons?.[k], k).toBeUndefined(); }
    expect(items.atlases.find((a) => a.key === "items_build_plc")?.residency).toBe("stream");
  });
});
