/**
 * ADR-653/654: a fake WebGPU device for CI (no WebGPU there). It satisfies the structural Gpu*Like
 * interfaces the backend is written against and records every call, so the tests can assert the
 * exact allocations, byte uploads, image copies, passes and error-scope handling.
 */
import type { GpuAdapterLike, GpuCanvasContextLike, GpuDeviceLike, GpuDeviceLostInfoLike, GpuEntryLike, GpuTextureDescriptorLike, GpuTextureLike, GpuTextureViewDescriptorLike } from "../../src/webgpu/gpuTypes.js";

export interface FakeTexture extends GpuTextureLike { id: number; desc: GpuTextureDescriptorLike; destroyed: boolean; views: GpuTextureViewDescriptorLike[] }
export interface FakeLog {
  textures: FakeTexture[];
  writes: { texture: FakeTexture; mipLevel: number; origin: { x: number; y: number; z: number }; bytes: Uint8Array; layout: { bytesPerRow?: number; rowsPerImage?: number }; size: { width: number; height?: number; depthOrArrayLayers?: number } }[];
  copies: { source: unknown; flipY: boolean | undefined; texture: FakeTexture; mipLevel: number; origin: { x: number; y: number; z: number }; premultipliedAlpha: boolean | undefined; size: { width: number; height?: number } }[];
  passes: { colorAttachments: { loadOp: string; clearValue?: { r: number; g: number; b: number; a: number } }[]; draws: number }[];
  submits: number;
  scopes: string[];
  pipelines: number; samplers: unknown[]; shaders: string[];
}

export function fakeDevice(o: { features?: string[]; limits?: Record<string, number>; failNextScope?: { kind: string; message: string }[]; loseOnWorkDone?: boolean } = {}): { device: GpuDeviceLike & { loseNow(info?: Partial<GpuDeviceLostInfoLike>): void; destroyed: boolean }; log: FakeLog } {
  const log: FakeLog = { textures: [], writes: [], copies: [], passes: [], submits: 0, scopes: [], pipelines: 0, samplers: [], shaders: [] };
  const stack: string[] = [];
  const fails = o.failNextScope ?? [];
  let loseNow: (i: GpuDeviceLostInfoLike) => void = () => {};
  const lost = new Promise<GpuDeviceLostInfoLike>((res) => { loseNow = res; });
  const feats = new Set(o.features ?? []);
  const device = {
    destroyed: false,
    features: { has: (f: string) => feats.has(f), size: feats.size },
    limits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 2048, ...(o.limits ?? {}) },
    lost,
    loseNow: (info: Partial<GpuDeviceLostInfoLike> = {}) => loseNow({ message: info.message ?? "test loss", reason: info.reason ?? "unknown" }),
    queue: {
      submit: () => { log.submits++; },
      writeTexture: (dest: { texture: unknown; mipLevel?: number; origin?: { x?: number; y?: number; z?: number } }, data: ArrayBufferView | ArrayBuffer, layout: { bytesPerRow?: number; rowsPerImage?: number }, size: { width: number; height?: number; depthOrArrayLayers?: number }) => {
        const v = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        log.writes.push({ texture: dest.texture as FakeTexture, mipLevel: dest.mipLevel ?? 0, origin: { x: dest.origin?.x ?? 0, y: dest.origin?.y ?? 0, z: dest.origin?.z ?? 0 }, bytes: new Uint8Array(v), layout, size });
      },
      copyExternalImageToTexture: (src: { source: unknown; flipY?: boolean }, dest: { texture: unknown; mipLevel?: number; origin?: { x?: number; y?: number; z?: number }; premultipliedAlpha?: boolean }, size: { width: number; height?: number }) => {
        log.copies.push({ source: src.source, flipY: src.flipY, texture: dest.texture as FakeTexture, mipLevel: dest.mipLevel ?? 0, origin: { x: dest.origin?.x ?? 0, y: dest.origin?.y ?? 0, z: dest.origin?.z ?? 0 }, premultipliedAlpha: dest.premultipliedAlpha, size });
      },
      writeBuffer: () => {},
      onSubmittedWorkDone: () => (o.loseOnWorkDone ? (loseNow({ message: "Device was destroyed.", reason: "destroyed" }), Promise.reject(new Error("A valid external Instance reference no longer exists."))) : Promise.resolve()),
    },
    createTexture: (d: GpuTextureDescriptorLike): GpuTextureLike => {
      const t: FakeTexture = {
        id: log.textures.length + 1, desc: d, destroyed: false, views: [],
        width: d.size.width, height: d.size.height ?? 1, depthOrArrayLayers: d.size.depthOrArrayLayers ?? 1, mipLevelCount: d.mipLevelCount ?? 1, format: d.format, usage: d.usage,
        createView: (v?: GpuTextureViewDescriptorLike) => { t.views.push(v ?? {}); return { label: `view of #${t.id}` }; },
        destroy: () => { t.destroyed = true; },
      };
      log.textures.push(t); return t;
    },
    createSampler: (d?: unknown) => { log.samplers.push(d); return {}; },
    createBuffer: (d: { size: number }) => ({ size: d.size, destroy: () => {} }),
    createShaderModule: (d: { code: string }) => { log.shaders.push(d.code); return {}; },
    createRenderPipeline: () => { log.pipelines++; return { getBindGroupLayout: () => ({}) }; },
    createBindGroup: () => ({}),
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass: (d: { colorAttachments: readonly { loadOp: string; clearValue?: { r: number; g: number; b: number; a: number } }[] }) => {
        const p = { colorAttachments: d.colorAttachments.map((c) => ({ loadOp: c.loadOp, ...(c.clearValue ? { clearValue: c.clearValue } : {}) })), draws: 0 }; log.passes.push(p);
        return { setPipeline: () => {}, setBindGroup: () => {}, draw: () => { p.draws++; }, drawIndexed: () => { p.draws++; }, setVertexBuffer: () => {}, setIndexBuffer: () => {}, setViewport: () => {}, end: () => {} };
      },
      finish: () => ({}),
      copyTextureToBuffer: () => {},
    }),
    pushErrorScope: (f: string) => { stack.push(f); log.scopes.push(f); },
    popErrorScope: async () => { const kind = stack.pop(); const i = fails.findIndex((f) => f.kind === kind); if (i < 0) return null; const f = fails.splice(i, 1)[0]!; return { message: f.message }; },
    destroy: () => { device.destroyed = true; },
  };
  return { device: device as never, log };
}

export function fakeCanvasContext(): GpuCanvasContextLike & { configured: unknown[]; current: GpuTextureLike } {
  const current = { width: 1, height: 1, depthOrArrayLayers: 1, mipLevelCount: 1, format: "bgra8unorm", createView: () => ({}), destroy: () => {} };
  const c = { configured: [] as unknown[], current, configure: (x: unknown) => { c.configured.push(x); }, unconfigure: () => {}, getCurrentTexture: () => current };
  return c;
}

export function fakeGpu(o: { adapter?: "null" | "throw" | "hang"; deviceThrows?: boolean; loseOnWorkDone?: boolean; adapterFeatures?: string[]; adapterLimits?: Record<string, number> } = {}): { gpu: GpuEntryLike; requested: { features?: string[]; limits?: Record<string, number> }[]; device: ReturnType<typeof fakeDevice> } {
  const requested: { features?: string[]; limits?: Record<string, number> }[] = [];
  const dev = fakeDevice({ features: o.adapterFeatures ?? [], ...(o.loseOnWorkDone ? { loseOnWorkDone: true } : {}) });
  const feats = new Set(o.adapterFeatures ?? []);
  const adapter: GpuAdapterLike = {
    features: { has: (f) => feats.has(f), size: feats.size },
    limits: { maxTextureDimension2D: 16384, maxTextureArrayLayers: 2048, maxSampledTexturesPerShaderStage: 48, maxBufferSize: 2147483648, ...(o.adapterLimits ?? {}) },
    info: { vendor: "arm", architecture: "valhall" },
    requestDevice: async (d) => { requested.push({ ...(d?.requiredFeatures ? { features: d.requiredFeatures } : {}), ...(d?.requiredLimits ? { limits: d.requiredLimits } : {}) }); if (o.deviceThrows) throw new Error("device refused"); return dev.device; },
  };
  const gpu: GpuEntryLike = {
    requestAdapter: () => (o.adapter === "null" ? Promise.resolve(null) : o.adapter === "throw" ? Promise.reject(new Error("blocked")) : o.adapter === "hang" ? new Promise(() => {}) : Promise.resolve(adapter)),
    getPreferredCanvasFormat: () => "bgra8unorm",
  };
  return { gpu, requested, device: dev };
}
