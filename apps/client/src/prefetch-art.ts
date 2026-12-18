/** ADR-307: start warming resident atlas images as soon as the page opens, in parallel with the main bundle. */
import { assetFetch, assetJsonGz, collectPrefetchUrls, collectShardManifestUrls, collectWarmupPrefetchUrls, loadAssetContentHashes, pruneAssetContentCache, setAssetCacheVersion, warmAssetCache, warmManifestGz } from "../../../packages/render/src/assets/asset-fetch.js";

declare const __BUILD_HASH__: string | undefined;
setAssetCacheVersion((typeof __BUILD_HASH__ !== "undefined" && __BUILD_HASH__) || "dev");

const art = new URL(`${import.meta.env.BASE_URL}art/`, location.href).href;
// ADR-661: content-hashed art URLs — every art fetch waits for this one small table, then an unchanged file is
// a persistent-cache hit across deploys. Stale entries (art that changed) are pruned once the boot has settled.
void loadAssetContentHashes(art).then(() => { setTimeout(() => { void pruneAssetContentCache(); }, 120000); });
const get = async (u: string): Promise<unknown> => {
  try { const r = await assetFetch(u); return r.ok ? await r.json() : undefined; } catch { return undefined; }
};

/**
 * ADR-810: the bulk warm below (customization shard gz + the resident/first-view image
 * downloads and their Cache Storage writes — measured on the current build at ~37 MB of
 * downloads plus ~40 MB of manifest text) used to start the moment this script ran, racing
 * the main bundle's download + parse on the way to the main menu. On Xbox-class network/CPU
 * that race is the long, variable loading-screen pause the user reported; on a warm cache
 * every warm hit is cheap, which is why the same page was "sometimes quick". The manifest
 * fetches above stay immediate (small JSON, and view.ts joins them), but the bulk warm now
 * waits until the page itself has loaded (bundle in) — or a grace deadline, so a hung
 * subresource can never starve the warm — and still lands ahead of the renderer build,
 * which only starts on first interaction / idle (ADR-761/767). Nothing is skipped or
 * shrunk; the same bytes warm, just after the menu's critical path instead of across it.
 */
export const PREFETCH_WARM_GRACE_MS = 4000;
const pageSettled = (ms: number = PREFETCH_WARM_GRACE_MS): Promise<void> => new Promise((res) => {
  if (typeof document !== "undefined" && document.readyState === "complete") { res(); return; }
  const t = setTimeout(res, ms);
  addEventListener("load", () => { clearTimeout(t); res(); }, { once: true });
});

void (async () => {
  try {
    const idx = await get(`${art}manifests.index.json`) as { fragments?: { url: string; stream?: boolean }[]; gz?: boolean } | undefined;
    // ADR-394: same cached `.json.gz` read view.ts makes, so its manifest load joins this one / hits the cache
    const getManifest = idx?.gz ? (u: string): Promise<unknown> => assetJsonGz(u).catch(() => undefined) : get;
    const frags = idx?.fragments?.length ? idx.fragments : [{ url: "pack/manifest.json" }];
    const urls: string[] = []; const warmUrls: string[] = []; const shardUrls: string[] = [];
    await Promise.all(frags.map(async (f) => {
      if (f.stream) return;
      const url = new URL(f.url, art).href;
      const m = await getManifest(url);
      if (m) { urls.push(...collectPrefetchUrls(m, url)); warmUrls.push(...collectWarmupPrefetchUrls(m, url)); shardUrls.push(...collectShardManifestUrls(m, url)); }
    }));
    // ADR-810: the bulk warm waits for the page to settle (see pageSettled) — the bundle's
    // download + parse gets the network and CPU first; the warm still precedes the deferred
    // renderer build in practice.
    await pageSettled();
    // ADR-549: warm the customization shards + ids.lock (fetch + gunzip only, no JSON.parse) so view.ts's
    // manifest load starts from Cache Storage hits. Gz builds only: the dev server serves plain JSON,
    // where the shards are local and fast. Runs before the image warm — the manifest phase precedes
    // registry.fetch in view.ts.
    if (idx?.gz) await warmManifestGz([...shardUrls, `${art}pack/ids.lock.json`]);
    await warmAssetCache(urls);
    // ADR-370: after the resident set, warm the first-view stream sheets (visible-pin pages the boot
    // warm-up will page in) so their first page-in is a cache hit, not a network fetch + decode.
    await warmAssetCache(warmUrls);
  } catch { /* boot continues without a warm cache */ }
})();
