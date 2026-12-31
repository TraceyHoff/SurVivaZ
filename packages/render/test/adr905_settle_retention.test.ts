import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { assetFetchBlob, clearRetainedBlobs, resetAssetFetchForTests, retainedBlobStats } from "../src/assets/asset-fetch.js";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); resetAssetFetchForTests(); });

describe("ADR-905 settle retention", () => {
  it("retained blob serves repeat fetches without network or cache", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async () => { n++; return new Response(new Uint8Array([7]), { status: 200 }); });
    const a = await assetFetchBlob("https://x/a.png");
    expect(new Uint8Array(await a.arrayBuffer())[0]).toBe(7);
    const b = await assetFetchBlob("https://x/a.png");
    expect(new Uint8Array(await b.arrayBuffer())[0]).toBe(7);
    expect(n).toBe(1);
    expect(retainedBlobStats.hits).toBe(1);
    expect(retainedBlobStats.bytes).toBeGreaterThan(0);
    clearRetainedBlobs();
    expect(retainedBlobStats.bytes).toBe(0);
    await assetFetchBlob("https://x/a.png");
    expect(n).toBe(2); // cleared retention refetches
  });
  it("source pins: exact-match reuse, sideDone, entry-window release", () => {
    const am = readFileSync(new URL("../src/assets/atlasManager.ts", import.meta.url), "utf8");
    expect(am).toContain("ADR-905/907: exact-match retained reuse");
    expect(am).toContain("rt.sideDone = true");
    expect(am).toContain("if (a.sideDone) return");
    expect(am).toContain("releaseRetained()");
    expect(am).toContain("40 * 1048576"); // ADR-906: combined retention budget cut
    const main = readFileSync(new URL("../../../apps/client/src/main.ts", import.meta.url), "utf8");
    expect(main).toContain("reuse ${rt.reuseHits");
  });
});
