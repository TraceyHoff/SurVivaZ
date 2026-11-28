// ADR-600: art URLs are not content-hashed, and fetch(..., {cache:"force-cache"}) returns any HTTP-cached entry however old,
// so a phone could pair an older deploy's atlas page with a fresh manifest. Network reads now carry ?v=<build hash>
// (GitHub Pages ignores the query string); the Cache Storage key stays the bare URL.
import { afterEach, describe, expect, it, vi } from "vitest";
import { assetBytes, resetAssetFetchForTests, setAssetCacheVersion, versionedAssetUrl } from "../src/assets/asset-fetch.js";

const U = "https://x/art/pack/building/atlases/building_t1.png";

describe("ADR-600 versioned asset URLs", () => {
  afterEach(() => { vi.unstubAllGlobals(); resetAssetFetchForTests(); });

  it("dev / empty version leaves the URL alone", () => {
    expect(versionedAssetUrl(U, "dev")).toBe(U);
    expect(versionedAssetUrl(U, "")).toBe(U);
  });
  it("a build hash appends ?v= or &v=, and is idempotent", () => {
    expect(versionedAssetUrl(U, "abc123")).toBe(`${U}?v=abc123`);
    expect(versionedAssetUrl(`${U}?a=1`, "abc123")).toBe(`${U}?a=1&v=abc123`);
    expect(versionedAssetUrl(`${U}?v=zzz`, "abc123")).toBe(`${U}?v=zzz`);
    expect(versionedAssetUrl(versionedAssetUrl(U, "abc123"), "def")).toBe(`${U}?v=abc123`);
  });
  it("blob: and data: URLs are untouched", () => {
    expect(versionedAssetUrl("blob:https://x/1", "abc")).toBe("blob:https://x/1");
    expect(versionedAssetUrl("data:image/png;base64,AA==", "abc")).toBe("data:image/png;base64,AA==");
  });
  it("the network fetch carries ?v= while the Cache Storage key stays bare", async () => {
    const store = new Map<string, Response>();
    vi.stubGlobal("caches", {
      open: async () => ({ match: async (u: string) => store.get(String(u))?.clone(), put: async (u: string, r: Response) => { store.set(String(u), r); }, delete: async (u: string) => store.delete(String(u)) }),
      keys: async () => [], delete: async () => true,
    });
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => { seen.push(u); return new Response(new Uint8Array([1, 2, 3])); });
    await setAssetCacheVersion("abc123");
    expect((await assetBytes(U)).byteLength).toBe(3);
    expect(seen).toEqual([`${U}?v=abc123`]);
    await new Promise((r) => setTimeout(r, 0));
    expect([...store.keys()]).toEqual([U]);
  });
});
