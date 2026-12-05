/**
 * ADR-653 (engine route 1, slice 3): structural minimal WebGPU types.
 *
 * Deliberately NOT @webgpu/types (the ADR-611 probe set the rule): the backend only names the
 * members it actually calls, so (a) a half-present browser API cannot break the typecheck, and
 * (b) a fake device in the unit tests (CI has no WebGPU) satisfies the same interfaces the real
 * `navigator.gpu` objects do. Every name here is `Gpu*Like` so nothing collides with a DOM lib
 * that may ship the real GPU* globals.
 */
export interface GpuOrigin3dLike { x?: number; y?: number; z?: number }
export interface GpuExtent3dLike { width: number; height?: number; depthOrArrayLayers?: number }
export interface GpuTextureDescriptorLike {
  label?: string;
  size: GpuExtent3dLike;
  format: string;
  usage: number;
  dimension?: "1d" | "2d" | "3d";
  mipLevelCount?: number;
  sampleCount?: number;
}
export interface GpuTextureViewDescriptorLike {
  label?: string;
  format?: string;
  dimension?: "1d" | "2d" | "2d-array" | "cube" | "cube-array" | "3d";
  baseMipLevel?: number;
  mipLevelCount?: number;
  baseArrayLayer?: number;
  arrayLayerCount?: number;
}
export interface GpuTextureViewLike { readonly label?: string }
export interface GpuTextureLike {
  readonly width: number; readonly height: number; readonly depthOrArrayLayers: number;
  readonly mipLevelCount: number; readonly format: string; readonly usage?: number;
  createView(d?: GpuTextureViewDescriptorLike): GpuTextureViewLike;
  destroy(): void;
}
export interface GpuSamplerDescriptorLike {
  label?: string;
  addressModeU?: "clamp-to-edge" | "repeat" | "mirror-repeat";
  addressModeV?: "clamp-to-edge" | "repeat" | "mirror-repeat";
  magFilter?: "nearest" | "linear";
  minFilter?: "nearest" | "linear";
  mipmapFilter?: "nearest" | "linear";
  lodMinClamp?: number; lodMaxClamp?: number;
}
export interface GpuSamplerLike { readonly label?: string }
export interface GpuBufferLike { readonly size: number; destroy(): void; mapAsync?(mode: number): Promise<void>; getMappedRange?(): ArrayBuffer; unmap?(): void }
export interface GpuImageCopyTextureLike { texture: GpuTextureLike; mipLevel?: number; origin?: GpuOrigin3dLike; premultipliedAlpha?: boolean; colorSpace?: string }
export interface GpuImageDataLayoutLike { offset?: number; bytesPerRow?: number; rowsPerImage?: number }
export interface GpuQueueLike {
  submit(commandBuffers: readonly unknown[]): void;
  writeTexture(dest: GpuImageCopyTextureLike, data: ArrayBufferView | ArrayBuffer, layout: GpuImageDataLayoutLike, size: GpuExtent3dLike): void;
  copyExternalImageToTexture(src: { source: unknown; origin?: { x?: number; y?: number }; flipY?: boolean }, dest: GpuImageCopyTextureLike, size: GpuExtent3dLike): void;
  writeBuffer(buffer: GpuBufferLike, offset: number, data: ArrayBufferView | ArrayBuffer, dataOffset?: number, size?: number): void;
  onSubmittedWorkDone?(): Promise<void>;
}
export interface GpuColorLike { r: number; g: number; b: number; a: number }
export interface GpuRenderPassColorAttachmentLike { view: GpuTextureViewLike; clearValue?: GpuColorLike; loadOp: "load" | "clear"; storeOp: "store" | "discard" }
export interface GpuRenderPassDepthAttachmentLike { view: GpuTextureViewLike; depthClearValue?: number; depthLoadOp?: "load" | "clear"; depthStoreOp?: "store" | "discard" }
export interface GpuRenderPassDescriptorLike { label?: string; colorAttachments: readonly GpuRenderPassColorAttachmentLike[]; depthStencilAttachment?: GpuRenderPassDepthAttachmentLike }
export interface GpuRenderPassEncoderLike {
  setPipeline(p: unknown): void;
  setBindGroup(index: number, group: unknown, dynamicOffsets?: readonly number[]): void;
  setVertexBuffer?(slot: number, buffer: GpuBufferLike, offset?: number, size?: number): void;
  setViewport?(x: number, y: number, w: number, h: number, minDepth: number, maxDepth: number): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  /** ADR-656: indexed terrain meshes. */
  setIndexBuffer?(buffer: GpuBufferLike, format: "uint16" | "uint32", offset?: number, size?: number): void;
  drawIndexed?(indexCount: number, instanceCount?: number, firstIndex?: number, baseVertex?: number, firstInstance?: number): void;
  end(): void;
}
export interface GpuCommandEncoderLike {
  beginRenderPass(d: GpuRenderPassDescriptorLike): GpuRenderPassEncoderLike; finish(): unknown;
  copyTextureToBuffer?(src: { texture: GpuTextureLike; mipLevel?: number; origin?: GpuOrigin3dLike }, dst: { buffer: GpuBufferLike; bytesPerRow: number; rowsPerImage?: number }, size: GpuExtent3dLike): void;
}
export interface GpuShaderModuleLike { readonly label?: string; getCompilationInfo?(): Promise<{ messages: readonly { type: string; message: string; lineNum?: number }[] }> }
export interface GpuRenderPipelineLike { getBindGroupLayout(index: number): unknown }
export interface GpuErrorLike { readonly message: string }
export interface GpuDeviceLostInfoLike { readonly reason?: string; readonly message: string }
export interface GpuFeatureSetLike { has(name: string): boolean; readonly size?: number; forEach?(cb: (v: string) => void): void }
export interface GpuDeviceLike {
  readonly features: GpuFeatureSetLike;
  readonly limits: Record<string, number | undefined>;
  readonly queue: GpuQueueLike;
  readonly lost: Promise<GpuDeviceLostInfoLike>;
  createTexture(d: GpuTextureDescriptorLike): GpuTextureLike;
  createSampler(d?: GpuSamplerDescriptorLike): GpuSamplerLike;
  createBuffer(d: { label?: string; size: number; usage: number; mappedAtCreation?: boolean }): GpuBufferLike;
  createShaderModule(d: { label?: string; code: string }): GpuShaderModuleLike;
  createRenderPipeline(d: unknown): GpuRenderPipelineLike;
  createBindGroupLayout?(d: { label?: string; entries: readonly unknown[] }): unknown;
  createPipelineLayout?(d: { label?: string; bindGroupLayouts: readonly unknown[] }): unknown;
  createBindGroup(d: { label?: string; layout: unknown; entries: readonly { binding: number; resource: unknown }[] }): unknown;
  createCommandEncoder(d?: { label?: string }): GpuCommandEncoderLike;
  pushErrorScope(filter: "validation" | "out-of-memory" | "internal"): void;
  popErrorScope(): Promise<GpuErrorLike | null>;
  destroy(): void;
}
export interface GpuCanvasContextLike {
  configure(c: { device: GpuDeviceLike; format: string; alphaMode?: "opaque" | "premultiplied"; usage?: number }): void;
  unconfigure?(): void;
  getCurrentTexture(): GpuTextureLike;
}
export interface GpuAdapterInfoLike { vendor?: string; architecture?: string; device?: string; description?: string }
export interface GpuAdapterLike {
  readonly features: GpuFeatureSetLike;
  readonly limits: Record<string, number | undefined>;
  readonly info?: GpuAdapterInfoLike;
  requestDevice(d?: { label?: string; requiredFeatures?: string[]; requiredLimits?: Record<string, number> }): Promise<GpuDeviceLike>;
}
export interface GpuEntryLike {
  requestAdapter(o?: { powerPreference?: "low-power" | "high-performance" }): Promise<GpuAdapterLike | null>;
  getPreferredCanvasFormat?(): string;
}

/** GPUTextureUsage / GPUBufferUsage / GPUShaderStage bit values (spec constants; the globals may be absent). */
export const TEX_USAGE = { COPY_SRC: 0x01, COPY_DST: 0x02, TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08, RENDER_ATTACHMENT: 0x10 } as const;
export const BUF_USAGE = { MAP_READ: 0x0001, MAP_WRITE: 0x0002, COPY_SRC: 0x0004, COPY_DST: 0x0008, INDEX: 0x0010, VERTEX: 0x0020, UNIFORM: 0x0040, STORAGE: 0x0080, INDIRECT: 0x0100 } as const;
export const SHADER_STAGE = { VERTEX: 0x1, FRAGMENT: 0x2, COMPUTE: 0x4 } as const;
