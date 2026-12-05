import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ASSET_CONTENT_CACHE, artRelPath, assetCacheName, assetFetch, contentHashOf, loadAssetContentHashes,
  pruneAssetContentCache, resetAssetFetchForTests, setAssetCacheVersion, setAssetContentHashes, versionedAssetUrl,
} from "../src/assets/asset-fetch.js";

/**
 * ADR-661: every deploy used to send every player back to a fully cold art cache (build-stamped URLs, a per-build
 * Cache Storage bucket dropped on deploy) — the phone fetched 261 art files from the network on boot after a
 * deploy that changed no art. Art listed in the build's hashes.json is now addressed by content: `?h=<hash>`,
 * kept in one persistent bucket. Pinned: the URL/key choice, survival across a deploy, and the change rule.
 */
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); resetAssetFetchForTests(); });

function stubCaches(): Map<string, Map<string, Response>> {
  const buckets = new Map<string, Map<string, Response>>();
  const bucket = (name: string) => { const s = buckets.get(name) ?? new Map<string, Response>(); buckets.set(name, s); return s; };
  vi.stubGlobal("caches", {
    open: async (name: string) => {
      const store = bucket(name);
      return {
        match: async (u: string) => store.get(String(u))?.clone(),
        put: async (u: string, r: Response) => { store.set(String(u), r); },
        delete: async (u: string | { url: string }) => store.delete(typeof u === "string" ? u : u.url),
        keys: async () => [...store.keys()].map((url) => ({ url })),
      };
    },
    keys: async () => [...buckets.keys()],
    delete: async (name: string) => buckets.delete(name),
  });
  return buckets;
}
const png = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "image/png" } });

describe("ADR-661 content-hashed art", () => {
  it("a listed art URL is fetched by content hash; unlisted keeps the ADR-600 build stamp", async () => {
    await setAssetCacheVersion("b1");
    setAssetContentHashes({ "pack/atlases/a.png": "aaaa11112222" });
    expect(artRelPath("https://g.io/SurVivaZ/art/pack/atlases/a.png?x=1")).toBe("pack/atlases/a.png");
    expect(contentHashOf("https://g.io/SurVivaZ/art/pack/atlases/a.png")).toBe("aaaa11112222");
    expect(versionedAssetUrl("https://g.io/SurVivaZ/art/pack/atlases/a.png")).toBe("https://g.io/SurVivaZ/art/pack/atlases/a.png?h=aaaa11112222");
    expect(versionedAssetUrl("https://g.io/SurVivaZ/art/pack/atlases/b.png")).toBe("https://g.io/SurVivaZ/art/pack/atlases/b.png?v=b1");
    expect(versionedAssetUrl("https://g.io/SurVivaZ/art/pack/atlases/a.png?h=zz")).toBe("https://g.io/SurVivaZ/art/pack/atlases/a.png?h=zz");
    expect(versionedAssetUrl("blob:https://g.io/1")).toBe("blob:https://g.io/1");
  });

  it("unchanged art survives a deploy: the next build's boot is served from the persistent bucket", async () => {
    const buckets = stubCaches(); const nets: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => { nets.push(u); return png(); });
    const url = "https://g.io/SurVivaZ/art/pack/atlases/a.png";
    await setAssetCacheVersion("b1"); setAssetContentHashes({ "pack/atlases/a.png": "aaaa11112222" });
    await assetFetch(url);
    expect(nets).toEqual([`${url}?h=aaaa11112222`]);
    expect(buckets.get(ASSET_CONTENT_CACHE)?.has(`${url}?h=aaaa11112222`)).toBe(true);
    expect(buckets.get(assetCacheName())?.size ?? 0).toBe(0);
    // deploy b2 (same bytes): a fresh page load, the per-build bucket is dropped, the content bucket is not
    resetAssetFetchForTests(); await setAssetCacheVersion("b2"); setAssetContentHashes({ "pack/atlases/a.png": "aaaa11112222" });
    expect(buckets.has(ASSET_CONTENT_CACHE)).toBe(true);
    await assetFetch(url);
    expect(nets.length).toBe(1); // no network
  });

  it("changed art gets a new key (never stale), and prune drops the superseded entry", async () => {
    const buckets = stubCaches(); const nets: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => { nets.push(u); return png(); });
    const url = "https://g.io/SurVivaZ/art/pack/atlases/a.png";
    setAssetContentHashes({ "pack/atlases/a.png": "old000000000" });
    await assetFetch(url);
    resetAssetFetchForTests(); setAssetContentHashes({ "pack/atlases/a.png": "new111111111" });
    await assetFetch(url);
    expect(nets).toEqual([`${url}?h=old000000000`, `${url}?h=new111111111`]);
    expect(await pruneAssetContentCache()).toBe(1);
    expect([...(buckets.get(ASSET_CONTENT_CACHE)?.keys() ?? [])]).toEqual([`${url}?h=new111111111`]);
  });

  it("loads hashes.json once, build-stamped; a missing table leaves the ADR-600 path", async () => {
    await setAssetCacheVersion("b9"); const seen: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => { seen.push(u); return new Response(JSON.stringify({ v: 1, files: { "x.png": "123456789abc" } }), { status: 200 }); });
    await Promise.all([loadAssetContentHashes("https://g.io/art/"), loadAssetContentHashes("https://g.io/art/")]);
    expect(seen).toEqual(["https://g.io/art/hashes.json?v=b9"]);
    expect(contentHashOf("https://g.io/art/x.png")).toBe("123456789abc");
    resetAssetFetchForTests(); await setAssetCacheVersion("b9");
    vi.stubGlobal("fetch", async () => new Response("nope", { status: 404 }));
    await loadAssetContentHashes("https://g.io/art/");
    expect(contentHashOf("https://g.io/art/x.png")).toBeUndefined();
    expect(versionedAssetUrl("https://g.io/art/x.png")).toBe("https://g.io/art/x.png?v=b9");
  });
});
