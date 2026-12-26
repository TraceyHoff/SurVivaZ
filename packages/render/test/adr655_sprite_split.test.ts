/**
 * ADR-655 step 1: the sprite pass is split into a CPU half (prepare + staticDraws + spriteUniforms + drawList) and a
 * submission half. The GL submission must be unchanged: the full GL call stream of one frame (upload, statics, shadow,
 * sprite, silhouette, late — incl. every uniform value and texture binding) is pinned to a golden recorded from the
 * pre-split code, and the CPU uniform/draw-list views must equal what the GL path actually binds and draws.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { recordingGl, preparedBatch, stubAtlas, replayFrame, VIEW, DEPTH, RECT, STYLE, type Call } from "./webgpu/spriteGlRecorder.js";
import { INSTANCE_FLOATS } from "../src/sprites.js";

const golden = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/adr655_gl_sprite_calls.json", import.meta.url)), "utf8")) as Record<string, { calls: Call[]; stats: unknown }>;
const norm = (c: unknown): unknown => JSON.parse(JSON.stringify(c));

describe("ADR-655 sprite pass split: GL submission unchanged", () => {
  for (const pal of [true, false]) {
    it(`GL call stream of one frame equals the pre-split golden (${pal ? "palette pools" : "no palette"})`, () => {
      const { gl, calls } = recordingGl(); const st = replayFrame(preparedBatch(gl), stubAtlas(pal));
      const g = golden[pal ? "palette" : "noPalette"]!;
      expect(norm(calls)).toEqual(g.calls); expect(norm(st)).toEqual(g.stats);
    });
  }

  it("spriteUniforms() equals every uniform the GL setup() binds, for both passes", () => {
    for (const pass of ["shadow", "sprite"] as const) {
      const { gl, calls } = recordingGl({ raw: true }); const b = preparedBatch(gl); const atlas = stubAtlas(true);
      b.draw(pass, VIEW, DEPTH, atlas, 1.5, 0.3, [0.4, 0.6], 0.5, STYLE, { drawCalls: 0, sprites: 0, lights: 0, tiles: 0, chunks: 0, particles: 0, staticChunks: 0, staticInstances: 0, cpuMs: 0 });
      const set = new Map<string, number[]>();
      for (const [fn, loc, ...v] of calls) {
        if (typeof fn !== "string" || !fn.startsWith("uniform") || typeof loc !== "string") continue;
        const name = loc.replace(/^u:u/, ""); const vals = (Array.isArray(v[0]) ? v[0] : v) as number[];
        set.set(name, vals.map(Number));
      }
      const U = b.spriteUniforms(pass, VIEW, DEPTH, atlas, 1.5, 0.3, [0.4, 0.6], 0.5, STYLE, [412, 916]);
      const f32 = (x: number[]): number[] => [...new Float32Array(x)];
      const want: Record<string, number[]> = {
        View: U.view, Depth: U.depth, ViewPx: U.viewPx, Season: U.season, ZPerPx: [U.zPerPx], HH: [U.hh], HW: [U.hw], Time: [U.time], Wind: [U.wind],
        WindVec: U.windVec, WindDir: U.windDir, ShadowColor: U.shadowColor, FrostColor: U.frostColor, FlushTint: U.flushTint, WetDarken: [U.wetDarken], WetSheen: [U.wetSheen],
        ShadowPass: [U.shadowPass], ShadowMode: [U.shadowMode], BlobAspect: [U.blobAspect], ShadowDir: U.shadowDir, ShadowAlpha: [U.shadowAlpha],
        Outline: [U.outline], OutlineColor: U.outlineColor, CharOutline: [U.charOutline], CharOutlineColor: U.charOutlineColor,
        OccMode: [U.occMode], OccAlpha: [U.occAlpha], OccRadius: [U.occRadius], FocusScr: U.focusScr, Silhouette: [U.silhouette], SilColor: U.silColor,
        AlphaMul: [U.alphaMul], Texel: [U.texel], EmisStrength: [U.emisStrength], NightGate: [U.nightGate], FaceBias: [U.faceBias], FaceContrast: [U.faceContrast], FaceUnlit: [U.faceUnlit],
        PoolFirst: [U.poolFirst], WinE: U.winE, WinS: U.winS, WinW: U.winW, WinT: U.winT,
      };
      for (const [k, v] of Object.entries(want)) { expect(set.has(k), `GL binds u${k}`).toBe(true); expect(f32(set.get(k)!), `u${k} (${pass})`).toEqual(f32(v)); }
      // every value-uniform the GL path binds is covered (samplers are texture units, not values)
      const samplers = new Set(["Atlas", "Frames", "Emis", "SheenM", "SwayM", "TintM", "Tints", "PoolTex", "PalInfo", "PalIndexW", "PalPaletteW", "PalMidW", "PalIndexB", "PalPaletteB", "PalMidB"]);
      for (const k of set.keys()) if (!samplers.has(k)) expect(Object.keys(want), `u${k} has a CPU value`).toContain(k);
    }
  });

  it("staticDraws() is the GL static draw sequence (painter order, counts, fade-in alpha) and carries the uploaded rows", () => {
    const { gl, calls } = recordingGl(); const b = preparedBatch(gl);
    const list = b.staticDraws(1.5, RECT, undefined).map((d) => ({ ...d }));
    b.drawStatic(VIEW, DEPTH, stubAtlas(true), 1.5, 1.5, RECT, undefined, STYLE, { drawCalls: 0, sprites: 0, lights: 0, tiles: 0, chunks: 0, particles: 0, staticChunks: 0, staticInstances: 0, cpuMs: 0 });
    const glDraws: { vao: unknown; count: unknown; alpha: unknown }[] = []; let alpha: unknown; let vao: unknown;
    for (const c of calls) { if (c[0] === "uniform1f" && c[1] === "u:uAlphaMul") alpha = c[2]; if (c[0] === "bindVertexArray") vao = c[1]; if (c[0] === "drawArraysInstanced") glDraws.push({ vao, count: c[4], alpha }); }
    expect(glDraws).toEqual(list.map((d) => ({ vao: (d.vao as unknown as { __n: string }).__n, count: d.count, alpha: d.alphaMul })));
    expect(list.map((d) => d.key)).toEqual(["0,-1", "0,0", "1,0"]);
    for (const d of list) expect(d.data!.length).toBe(d.count * INSTANCE_FLOATS);
  });

  it("drawList() exposes exactly the rows upload()/draw*() hand to GL", () => {
    const { gl, calls } = recordingGl(); const b = preparedBatch(gl); replayFrame(b, stubAtlas(true));
    const dl = b.drawList();
    expect(dl.main.count).toBe(2); expect(dl.interior.count).toBe(1); expect(dl.late.count).toBe(2); expect(dl.silhouette).not.toBeNull();
    const draws = calls.filter((c) => c[0] === "drawArraysInstanced").map((c) => c[4]);
    expect(draws).toEqual([2, 3, 1, 2, 1, 2, 1, 1, 2]); // statics 2,3,1 | shadow main 2 + interior 1 | sprite main 2 + interior 1 | silhouette 1 | late 2
  });
});
