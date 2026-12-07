import { BUILD_HASH } from "./error-log.js";

/**
 * ADR-681: deploy skew — a page left open across a deploy can no longer load its lazy chunks.
 * GitHub Pages swaps the whole site per deploy, so the hashed chunk files the running bundle
 * knows (local-*.js, host-*.js, p2p-*.js …) stop existing the moment a newer build deploys.
 * The first lazy import after that fails with "Failed to fetch dynamically imported module"
 * and the player is stranded on an error screen — the report that opened this ADR hit it on
 * the new-world path (the menu's saved-seed check imports ./local.js) minutes after a deploy,
 * on a page still showing the previous build's marker. The bundle is stale, not broken: the
 * fix is to reload once, landing the player on the current build (their saves live in
 * IndexedDB and are untouched; at the menu nothing else is in flight). The reload is armed
 * once per build hash — if the NEW build's own import fails the same way, the stored hash
 * matches and the real error surfaces instead of a reload loop.
 */
const STALE_PHRASES = [
  "dynamically imported module", // Chrome/Edge: "Failed to fetch dynamically imported module: …"
  "Importing a module script failed", // Firefox
  "error loading dynamically imported module", // Safari
  "Failed to load module script", // older Chrome wording
] as const;

export function isStaleChunkError(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  return STALE_PHRASES.some((p) => m.includes(p));
}

export const STALE_RELOAD_KEY = "svz-stale-reload";

/** True (and records the hash) the first time a build asks to reload; false once that same
 *  build has already reloaded, so a genuinely broken deploy stops after one retry. */
export function staleReloadArmed(storage: Pick<Storage, "getItem" | "setItem">, hash: string): boolean {
  try {
    if (storage.getItem(STALE_RELOAD_KEY) === hash) return false;
    storage.setItem(STALE_RELOAD_KEY, hash);
    return true;
  } catch {
    return false; // storage unavailable (private mode): never reload blind
  }
}

/** A dynamic import that heals deploy skew: on a chunk-fetch failure it reloads the page onto
 *  the current build (once per build) and never settles; any other failure rethrows as-is. */
export async function dynImport<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (e) {
    if (isStaleChunkError(e) && staleReloadArmed(sessionStorage, BUILD_HASH)) {
      location.reload();
      return new Promise<T>(() => { /* the page is reloading */ });
    }
    throw e;
  }
}
