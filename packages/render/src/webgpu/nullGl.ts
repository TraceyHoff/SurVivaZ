/**
 * ADR-657: a WebGL2RenderingContext that draws nothing. WebGpuRenderer runs IsoRenderer's whole frame (the one frame
 * brain: day/weather/season, terrain sync + tile builds, sprite gather, light gather, composite params) over it; the GL
 * submit halves become no-ops and the WebGPU passes encode the same CPU halves (IsoRenderer frameSink). Nothing here
 * ever reaches a GPU: object creation returns plain tokens, status queries answer "complete / compiled / linked",
 * getError answers NO_ERROR, readPixels leaves the buffer untouched (IsoRenderer skips its readback probes under a sink).
 */
type Ctor = Record<string, unknown> | undefined;

export function createNullGl(canvas: { width: number; height: number }): WebGL2RenderingContext {
  const real = (globalThis as unknown as { WebGL2RenderingContext?: Ctor }).WebGL2RenderingContext;
  const consts = new Map<string, number>(); const names = new Map<number, string>();
  const constant = (name: string): number => {
    let v = consts.get(name);
    if (v === undefined) {
      const r = real?.[name]; v = typeof r === "number" ? r : name === "NO_ERROR" || name === "NONE" || name === "ZERO" ? 0 : name === "ONE" ? 1 : 0x7f000 + consts.size;
      consts.set(name, v); if (!names.has(v)) names.set(v, name);
    }
    return v;
  };
  const nameOf = (v: number): string => {
    if (!names.size && real) for (const k of Object.keys(real)) if (/^[A-Z0-9_]+$/.test(k)) constant(k);
    return names.get(v) ?? (real ? Object.keys(real).find((k) => real[k] === v && /^[A-Z0-9_]+$/.test(k)) ?? "" : "");
  };
  const MAX: Record<string, number> = { MAX_ARRAY_TEXTURE_LAYERS: 2048, MAX_DRAW_BUFFERS: 8, MAX_COLOR_ATTACHMENTS: 8, MAX_TEXTURE_IMAGE_UNITS: 16, MAX_COMBINED_TEXTURE_IMAGE_UNITS: 32, MAX_VERTEX_ATTRIBS: 16, MAX_SAMPLES: 4 };
  let fb: unknown = null; let vp = [0, 0, canvas.width, canvas.height];
  const token = (kind: string): object => ({ __null: kind });
  const methods: Record<string, (...a: unknown[]) => unknown> = {
    isContextLost: () => false, getError: () => 0,
    getExtension: () => null, getSupportedExtensions: () => [],
    getContextAttributes: () => ({ alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false }),
    getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
    getShaderParameter: () => true, getShaderInfoLog: () => "", getProgramInfoLog: () => "",
    getProgramParameter: (_p, pname) => { const n = nameOf(pname as number); return n === "LINK_STATUS" || n === "VALIDATE_STATUS" ? true : n === "DELETE_STATUS" ? false : 0; },
    getActiveUniform: () => null, getActiveAttrib: () => null, getUniformLocation: () => token("uniform"), getAttribLocation: () => 0, getUniformBlockIndex: () => 0,
    checkFramebufferStatus: () => constant("FRAMEBUFFER_COMPLETE"),
    clientWaitSync: () => constant("ALREADY_SIGNALED"), getSyncParameter: () => constant("SIGNALED"), getQueryParameter: () => 0,
    bindFramebuffer: (_t, f) => { fb = f; }, viewport: (x, y, w, h) => { vp = [x as number, y as number, w as number, h as number]; },
    getParameter: (p) => {
      const n = nameOf(p as number);
      if (n === "VIEWPORT") return new Int32Array(vp); if (n === "FRAMEBUFFER_BINDING" || n === "DRAW_FRAMEBUFFER_BINDING") return fb;
      if (n === "COLOR_CLEAR_VALUE") return new Float32Array(4);
      if (n.startsWith("MAX_")) return MAX[n] ?? 16384;
      if (n === "VERSION" || n === "SHADING_LANGUAGE_VERSION" || n === "VENDOR" || n === "RENDERER") return "WebGPU (null GL)";
      return 0;
    },
  };
  const handler: ProxyHandler<object> = {
    get: (_t, k) => {
      if (typeof k !== "string") return undefined;
      if (k === "drawingBufferWidth") return canvas.width; if (k === "drawingBufferHeight") return canvas.height; if (k === "canvas") return canvas;
      if (/^[A-Z0-9_]+$/.test(k)) return constant(k);
      const m = methods[k]; if (m) return m;
      if (k.startsWith("create") || k === "fenceSync") return () => token(k.slice(6) || k);
      return () => undefined;
    },
  };
  return new Proxy({}, handler) as WebGL2RenderingContext;
}
