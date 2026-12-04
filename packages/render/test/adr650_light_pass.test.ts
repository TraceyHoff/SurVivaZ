/**
 * ADR-650: LightPass occlusion wiring against a mock GL. Pins: without a provider every
 * light is unoccluded (slot -1, classic 8 leading floats unchanged); with a provider the
 * light takes grid slot 0 and draw() uploads its flood (wall face lit, tiles behind the
 * wall dark); a light on another floor behind a solid floor emits NO splat (no bleed),
 * and where its flood pours through a stair column it emits exactly one spill splat at
 * that tile on the focus floor.
 */
import { describe, expect, it } from "vitest";
import { PrevTransform, Transform, World } from "@engine/core";
import { DEFAULT_ISO } from "@engine/world";
import { LightPass } from "../src/lighting.js";
import { LightSource } from "../src/components.js";
import type { LightOcclusionProvider } from "../src/lightOcclusion.js";

interface Capture { tex: Uint8Array[]; }
function mockGl(cap: Capture): WebGL2RenderingContext {
  const C = (n: number): number => n;
  const gl = {
    VERTEX_SHADER: C(1), FRAGMENT_SHADER: C(2), COMPILE_STATUS: C(3), LINK_STATUS: C(4), ACTIVE_UNIFORMS: C(5),
    ARRAY_BUFFER: C(6), FLOAT: C(9), UNSIGNED_BYTE: C(10), FRAMEBUFFER: C(20), COLOR_BUFFER_BIT: C(21),
    DEPTH_TEST: C(22), BLEND: C(23), ONE: C(24), DYNAMIC_DRAW: C(25), TRIANGLE_STRIP: C(26),
    TEXTURE_2D: C(27), TEXTURE0: C(28), R8: C(29), RED: C(30), TEXTURE_MIN_FILTER: C(31), TEXTURE_MAG_FILTER: C(32),
    TEXTURE_WRAP_S: C(33), TEXTURE_WRAP_T: C(34), LINEAR: C(35), CLAMP_TO_EDGE: C(36), UNPACK_ALIGNMENT: C(37),
    createProgram: () => ({}), createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
    getShaderParameter: () => true, getShaderInfoLog: () => "",
    attachShader: () => {}, linkProgram: () => {},
    getProgramParameter: (_p: unknown, name: number): unknown => (name === 4 ? true : 0),
    getProgramInfoLog: () => "", getActiveUniform: () => null, getUniformLocation: () => null,
    createVertexArray: () => ({}), createBuffer: () => ({}), createTexture: () => ({}), createFramebuffer: () => ({}),
    bindVertexArray: () => {}, bindBuffer: () => {}, bindFramebuffer: () => {}, bindTexture: () => {},
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
    viewport: () => {}, disable: () => {}, enable: () => {}, clearColor: () => {}, clear: () => {}, blendFunc: () => {},
    useProgram: () => {}, uniform1f: () => {}, uniform1i: () => {}, uniform4fv: () => {},
    bufferData: () => {}, drawArraysInstanced: () => {},
    activeTexture: () => {}, texParameteri: () => {}, texImage2D: () => {},
    texSubImage2D: (_t: number, _l: number, _x: number, _y: number, _w: number, _h: number, _f: number, _ty: number, data: Uint8Array) => { cap.tex.push(data.slice()); },
    pixelStorei: () => {}, deleteTexture: () => {}, deleteFramebuffer: () => {},
  } as unknown as WebGL2RenderingContext;
  return gl;
}

const RECT = { x0: -100000, y0: -100000, x1: 100000, y1: 100000 };
function worldWithLight(x: number, y: number, z: number, radius = 3): World {
  const w = new World(); w.register(Transform); w.register(PrevTransform); w.register(LightSource);
  const e = w.create();
  w.add(e, Transform, { x, y, z });
  w.add(e, LightSource, { radius, intensity: 1.2, r: 1, g: 0.6, b: 0.3, flicker: 0 });
  return w;
}
const wallEast: LightOcclusionProvider = {
  passageAt: (x, y, l) => (l === 0 && x === 12 ? -1 : 1), // wall column two tiles east of the light at (10, 10)
  verticalPassageAt: () => 0,
  epoch: () => 0,
};

describe("ADR-650 LightPass occlusion", () => {
  it("no provider: classic splat, slot -1, leading floats unchanged", () => {
    const cap: Capture = { tex: [] };
    const pass = new LightPass(mockGl(cap), { ...DEFAULT_ISO });
    pass.prepare(worldWithLight(10.5, 10.5, 0), 1, RECT, true);
    expect(pass.count).toBe(1);
    const d = (pass as unknown as { data: Float32Array }).data;
    expect(d[2]).toBeCloseTo(3 * 32 * 1.414, 4); // radius px
    expect(d[3]).toBeCloseTo(1.2, 5); // intensity
    expect(d[8]).toBe(-1); // unoccluded
    pass.draw(new Float32Array(4), [0, 0, 0], 1, 0, { lights: 0, drawCalls: 0 } as never);
    expect(cap.tex.length).toBe(0); // no grid upload without a provider
  });

  it("provider: the light takes slot 0 and its flood uploads (wall lit, behind dark)", () => {
    const cap: Capture = { tex: [] };
    const pass = new LightPass(mockGl(cap), { ...DEFAULT_ISO });
    pass.occlusion = wallEast;
    pass.prepare(worldWithLight(10.5, 10.5, 0), 1, RECT, true, undefined, undefined, 0);
    expect(pass.count).toBe(1);
    const d = (pass as unknown as { data: Float32Array }).data;
    expect(d[8]).toBe(0);
    pass.draw(new Float32Array(4), [0, 0, 0], 1, 0, { lights: 0, drawCalls: 0 } as never);
    expect(cap.tex.length).toBe(1);
    const stage = cap.tex[0]!;
    const at = (dx: number, dy: number): number => stage[(16 + dy) * 33 + (16 + dx)]!;
    expect(at(0, 0)).toBe(255); // the light's own tile
    expect(at(2, 0)).toBe(255); // the wall face
    expect(at(3, 0)).toBe(0); // behind the wall: dark
    expect(at(-3, 0)).toBe(255); // open side unaffected
  });

  it("a light on the floor above behind a solid floor emits nothing (no bleed, no spill)", () => {
    const cap: Capture = { tex: [] };
    const pass = new LightPass(mockGl(cap), { ...DEFAULT_ISO });
    pass.occlusion = { passageAt: () => 1, verticalPassageAt: () => 0, epoch: () => 0 };
    pass.prepare(worldWithLight(10.5, 10.5, 5), 1, RECT, true, undefined, undefined, 0); // z 5 = floor 1, focus floor 0
    expect(pass.count).toBe(0);
  });

  it("a light above spills through its stair column onto the focus floor", () => {
    const cap: Capture = { tex: [] };
    const pass = new LightPass(mockGl(cap), { ...DEFAULT_ISO });
    pass.occlusion = { passageAt: () => 1, verticalPassageAt: (x, y) => (x === 12 && y === 10 ? 1 : 0), epoch: () => 0 };
    pass.prepare(worldWithLight(10.5, 10.5, 5, 5), 1, RECT, true, undefined, undefined, 0); // radius 5: 3 tiles of path leave 2 of spill radius
    expect(pass.count).toBe(1); // exactly the spill splat; the main splat is suppressed
    const d = (pass as unknown as { data: Float32Array }).data;
    // spill tile (12, 10) centre (12.5, 10.5) at focus-floor height z 0: sx = (12.5-10.5)*32, sy = (12.5+10.5)*16
    expect(d[0]).toBeCloseTo(64, 4);
    expect(d[1]).toBeCloseTo(368, 4);
    expect(d[3]).toBeCloseTo(1.2, 4); // full intensity: the flood arrives at vis 1
    expect(d[8]).toBe(-1); // the spill itself is unoccluded
  });
});
