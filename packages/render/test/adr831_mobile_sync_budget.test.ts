import { describe, expect, test } from "vitest";
import { AtlasManager } from "../src/assets/atlasManager.js";

function mockGl() {
  return {
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_ARRAY_TEXTURE_LAYERS: 0x88ff,
    NO_ERROR: 0,
    OUT_OF_MEMORY: 0x0505,
    getParameter: (p: number) => (p === 0x0d33 ? 2048 : 256),
    getError: () => 0,
  } as unknown as ConstructorParameters<typeof AtlasManager>[0];
}

describe("ADR-831 mobile sync-check & background-warm gating", () => {
  test("shouldSyncCheckUpload skips gl.getError while VRAM has >15% headroom and enables near ceiling or after fault", () => {
    const am = new AtlasManager(mockGl(), { registerLoader: () => {} } as never, { textureBudgetMB: 160 });
    expect(am.syncChecks).toBe(true);
    const check = (bytes: number): boolean => (am as unknown as { shouldSyncCheckUpload(b: number): boolean }).shouldSyncCheckUpload(bytes);
    const mb = 1048576;
    am.vram.setResident(80 * mb, 0);
    // 80 + 4 = 84 MB < 136 MB (85% of 160 MB) -> skip synchronous GPU stall
    expect(check(4 * mb)).toBe(false);
    // 80 + 60 = 140 MB >= 136 MB -> enable OOM check near ceiling
    expect(check(60 * mb)).toBe(true);
    // Once a page fault has occurred, always check
    (am as unknown as { pageFaults: number }).pageFaults = 1;
    expect(check(1 * mb)).toBe(true);
    // When syncChecks is disabled (desktop/console or profiler), never check
    am.syncChecks = false;
    expect(check(200 * mb)).toBe(false);
  });
});
