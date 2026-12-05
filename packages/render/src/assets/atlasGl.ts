/**
 * ADR-654: the atlas storage seam — "one residency brain, two storage backends".
 *
 * AtlasManager (the brain: pool classification incl. ADR-651's deferred pool, LRU/priority
 * page-in, ADR-584/605 scale pins, ADR-647 palette encoding, VRAM accounting) talks to GPU
 * storage ONLY through this narrow subset of WebGL2: texture allocation, sub-image uploads,
 * sampler parameters, mip generation, limits, errors. The WebGL2 backend is the real context
 * (unchanged behaviour, zero new code on the default path); the WebGPU backend is
 * webgpu/atlasStorage.ts (WebGpuAtlasStorage), which implements the same calls over GPUTextures.
 *
 * Typing the manager's `gl` as this Pick (instead of the whole WebGL2RenderingContext) is what
 * keeps the two backends from drifting: a new GL call in the manager that the WebGPU storage does
 * not implement fails the typecheck instead of failing silently on a phone (the ADR-652 lesson).
 */
export type AtlasGlMethod =
  | "bindTexture" | "texParameteri" | "getError" | "deleteTexture" | "pixelStorei" | "createTexture"
  | "getParameter" | "isContextLost" | "generateMipmap" | "texStorage3D" | "texSubImage3D"
  | "texImage2D" | "texSubImage2D" | "compressedTexSubImage3D";
export type AtlasGlConstant =
  | "TEXTURE_2D" | "TEXTURE_2D_ARRAY" | "RGBA" | "UNSIGNED_BYTE" | "FLOAT" | "NEAREST" | "LINEAR" | "LINEAR_MIPMAP_LINEAR"
  | "NO_ERROR" | "OUT_OF_MEMORY" | "RGBA8" | "RGBA32F" | "R8UI" | "RG8UI" | "RED_INTEGER" | "RG_INTEGER"
  | "CLAMP_TO_EDGE" | "TEXTURE_MIN_FILTER" | "TEXTURE_MAG_FILTER" | "TEXTURE_WRAP_S" | "TEXTURE_WRAP_T"
  | "TEXTURE_BASE_LEVEL" | "TEXTURE_MAX_LEVEL" | "UNPACK_PREMULTIPLY_ALPHA_WEBGL" | "UNPACK_FLIP_Y_WEBGL"
  | "MAX_TEXTURE_SIZE" | "MAX_ARRAY_TEXTURE_LAYERS";
/** The storage backend surface AtlasManager is allowed to use. */
export type AtlasGl = Pick<WebGL2RenderingContext, AtlasGlMethod | AtlasGlConstant>;
