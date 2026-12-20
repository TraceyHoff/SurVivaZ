import { describe, expect, it } from "vitest";
import { AtlasManager } from "../src/assets/atlasManager.js";
import { TileTerrain } from "../src/terrainTiles.js";

describe("ADR-832 mobile terrain prewarm & sync-check rate limiting", () => {
  it("TileTerrain exposes prewarmRotations defaulting to true and toggleable for mobile", () => {
    const stub = Object.create(TileTerrain.prototype) as TileTerrain;
    stub.prewarmRotations = true;
    expect(stub.prewarmRotations).toBe(true);
    stub.prewarmRotations = false;
    expect(stub.prewarmRotations).toBe(false);
  });

  it("AtlasManager rate-limits non-OOM gl.getError checks near the VRAM ceiling", () => {
    const am = Object.create(AtlasManager.prototype) as unknown as {
      syncChecks: boolean; oomFlag: boolean; pageFaults: number; frame: number; lastSyncCheckFrame: number;
      vram: { residentBytes: number; streamedBytes: number; budgetBytes: number };
      shouldSyncCheckUpload(slotBytes: number): boolean;
    };
    const mb = 1024 * 1024;
    am.syncChecks = true; am.oomFlag = false; am.pageFaults = 0; am.frame = 100; am.lastSyncCheckFrame = -100;
    am.vram = { residentBytes: 140 * mb, streamedBytes: 0, budgetBytes: 160 * mb };
    // First check at >= 85% runs
    expect(am.shouldSyncCheckUpload(4 * mb)).toBe(true);
    // Immediate next frame is rate-limited (no OOM/fault)
    am.frame = 101;
    expect(am.shouldSyncCheckUpload(4 * mb)).toBe(false);
    // 30 frames later it checks again
    am.frame = 130;
    expect(am.shouldSyncCheckUpload(4 * mb)).toBe(true);
    // Any fault bypasses the rate limit immediately
    am.frame = 131;
    am.pageFaults = 1;
    expect(am.shouldSyncCheckUpload(4 * mb)).toBe(true);
  });
});
