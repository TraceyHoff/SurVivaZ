/** A phone-class RenderCapabilities from the real detectCapabilities over a mock WebGL2 (same mock as full_resolution_preset). */
import { detectCapabilities, type RenderCapabilities } from "../../src/gl/capabilities.js";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; SM-A165F) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36";
const E = { MAX_TEXTURE_SIZE: 1, MAX_ARRAY_TEXTURE_LAYERS: 2, MAX_RENDERBUFFER_SIZE: 3, MAX_VIEWPORT_DIMS: 4, MAX_TEXTURE_IMAGE_UNITS: 5, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 6,
  MAX_COMBINED_TEXTURE_IMAGE_UNITS: 7, MAX_VERTEX_ATTRIBS: 8, MAX_FRAGMENT_UNIFORM_VECTORS: 9, MAX_VERTEX_UNIFORM_VECTORS: 10, MAX_DRAW_BUFFERS: 11, MAX_COLOR_ATTACHMENTS: 12,
  RENDERER: 13, VENDOR: 14, FRAGMENT_SHADER: 20, VERTEX_SHADER: 21, HIGH_FLOAT: 22 } as const;
export function mockGl(renderer = "ANGLE (ARM, Mali-G57, OpenGL ES 3.2)", ext: string[] = ["EXT_color_buffer_float", "EXT_color_buffer_half_float", "OES_texture_float_linear", "WEBGL_compressed_texture_etc", "WEBGL_compressed_texture_astc"]): WebGL2RenderingContext {
  const P: Record<number, unknown> = { [E.MAX_TEXTURE_SIZE]: 16384, [E.MAX_ARRAY_TEXTURE_LAYERS]: 2048, [E.MAX_RENDERBUFFER_SIZE]: 16384, [E.MAX_VIEWPORT_DIMS]: new Int32Array([16384, 16384]),
    [E.MAX_TEXTURE_IMAGE_UNITS]: 16, [E.MAX_VERTEX_TEXTURE_IMAGE_UNITS]: 16, [E.MAX_COMBINED_TEXTURE_IMAGE_UNITS]: 32, [E.MAX_VERTEX_ATTRIBS]: 16,
    [E.MAX_FRAGMENT_UNIFORM_VECTORS]: 1024, [E.MAX_VERTEX_UNIFORM_VECTORS]: 1024, [E.MAX_DRAW_BUFFERS]: 8, [E.MAX_COLOR_ATTACHMENTS]: 8, [E.RENDERER]: renderer, [E.VENDOR]: "ARM" };
  const ex = new Set(ext);
  return { ...E, getParameter: (n: number) => P[n] ?? (n === 100 ? renderer : undefined), getExtension: (n: string) => (n === "WEBGL_debug_renderer_info" ? { UNMASKED_RENDERER_WEBGL: 100, UNMASKED_VENDOR_WEBGL: 14 } : ex.has(n) ? {} : null),
    getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }) } as unknown as WebGL2RenderingContext;
}
export function phoneCaps(): RenderCapabilities { return detectCapabilities(mockGl(), { userAgent: ANDROID_UA, cores: 8, memoryGB: 4 }); }
