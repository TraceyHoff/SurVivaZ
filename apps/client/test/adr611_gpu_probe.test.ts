/**
 * ADR-611 (engine route 1, slice 0): the ?diag=1 WebGPU capability probe. The probe's whole job is
 * to report, from the device itself, whether a WebGPU adapter is actually granted — navigator.gpu
 * existing is not proof (blocklisted GPUs get null). These tests pin every answer shape the
 * overlay can print, plus the backend/compressed-format line, so a phone/Xbox screenshot line can
 * be trusted when it lands.
 */
import { describe, expect, it } from "vitest";
import { backendLine, formatGrantedAdapter, startGpuProbe, type GpuAdapterLike, type GpuLike } from "../src/gpu-probe.js";

const flush = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
const gpuOf = (adapter: GpuAdapterLike | null): GpuLike => ({ requestAdapter: () => Promise.resolve(adapter) });

describe("ADR-611 WebGPU probe", () => {
  it("absent: no navigator.gpu at all", () => {
    expect(startGpuProbe(undefined).line()).toBe("webgpu ABSENT (no navigator.gpu)");
    expect(startGpuProbe({} as GpuLike).line()).toBe("webgpu ABSENT (no navigator.gpu)");
  });

  it("present but no adapter granted (blocklisted GPU/driver)", async () => {
    const probe = startGpuProbe(gpuOf(null));
    expect(probe.line()).toBe("webgpu probing…");
    await flush();
    expect(probe.line()).toBe("webgpu present, NO adapter granted (requestAdapter -> null)");
  });

  it("granted: adapter identity, limits and feature count on one line", async () => {
    const probe = startGpuProbe(gpuOf({
      info: { vendor: "arm", architecture: "valhall", device: "mali-g68" },
      limits: { maxTextureDimension2D: 16384, maxBufferSize: 268435456 },
      features: { size: 7 },
    }));
    await flush();
    const line = probe.line();
    expect(line).toContain("webgpu adapter GRANTED");
    expect(line).toContain("arm/valhall/mali-g68");
    expect(line).toContain("maxTex2D 16384");
    expect(line).toContain("maxBuffer 256MB");
    expect(line).toContain("features 7");
  });

  it("granted on an older build: info via requestAdapterInfo()", async () => {
    const probe = startGpuProbe(gpuOf({
      requestAdapterInfo: () => Promise.resolve({ vendor: "microsoft", architecture: "d3d12", description: "Xbox" }),
      limits: {}, features: { size: 0 },
    }));
    await flush();
    expect(probe.line()).toContain("microsoft/d3d12");
    expect(probe.line()).toContain("Xbox");
  });

  it("requestAdapter rejection is reported, not swallowed", async () => {
    const probe = startGpuProbe({ requestAdapter: () => Promise.reject(new Error("gpu process gone")) });
    await flush();
    expect(probe.line()).toContain("webgpu requestAdapter FAILED");
    expect(probe.line()).toContain("gpu process gone");
  });

  it("formatGrantedAdapter tolerates a bare adapter (no info/limits/features)", () => {
    expect(formatGrantedAdapter(undefined, undefined, undefined)).toBe("webgpu adapter GRANTED");
  });

  it("backend line: webgl2 with compressed families, canvas2d without", () => {
    expect(backendLine({}, { etc2: true, astc: true, s3tc: false, bptc: false }))
      .toBe("backend webgl2 compressed etc2=y astc=y s3tc=n bptc=n");
    expect(backendLine(undefined, undefined)).toBe("backend canvas2d compressed n/a");
    expect(backendLine(null, { etc2: false, astc: false, s3tc: true, bptc: true }))
      .toBe("backend canvas2d compressed etc2=n astc=n s3tc=y bptc=y");
  });
});
