/**
 * ADR-588: one remembered choice for abandoned-structure markers on the maps — the
 * world-generation survey (menu.ts) and the in-game world map (world-map.ts) share it, so
 * turning structures off in one place turns them off in both. Default on (the ADR-586
 * behaviour). Stored in localStorage; any storage failure falls back to the default.
 */
const KEY = "survivaz.showStructures";
export function loadShowStructures(): boolean {
  try { return localStorage.getItem(KEY) !== "0"; } catch { return true; }
}
export function saveShowStructures(on: boolean): void {
  try { localStorage.setItem(KEY, on ? "1" : "0"); } catch { /* private mode / no storage */ }
}
/** ADR-668: party/clan member dots on the world map — same remembered-choice shape as
 * the structures toggle, its own key. Default on. */
const MEMBERS_KEY = "survivaz.showMembers";
export function loadShowMembers(): boolean {
  try { return localStorage.getItem(MEMBERS_KEY) !== "0"; } catch { return true; }
}
export function saveShowMembers(on: boolean): void {
  try { localStorage.setItem(MEMBERS_KEY, on ? "1" : "0"); } catch { /* private mode / no storage */ }
}
/** ADR-688: the in-game world map reopens where the player left it — centre, zoom and the
 * follow flag — remembered per world seed (the map is per-world; a view from another world
 * would open on empty black). The seedless bucket covers clients that never learn the seed.
 * Values are validated on load: a corrupt or out-of-range entry falls back to the defaults
 * (centre 0,0, scale 16, following). The scale clamp mirrors the map's own [MIN, MAX]. */
export interface MapView { x: number; y: number; scale: number; following: boolean }
export const MAP_VIEW_DEFAULT: MapView = { x: 0, y: 0, scale: 16, following: true };
const viewKey = (seed: number | undefined): string => `survivaz.mapView.${seed === undefined ? "session" : seed}`;
export function loadMapView(seed: number | undefined, minScale: number, maxScale: number): MapView {
  try {
    const raw = localStorage.getItem(viewKey(seed)); if (!raw) return { ...MAP_VIEW_DEFAULT };
    const v = JSON.parse(raw) as Partial<MapView>;
    if (typeof v.x !== "number" || typeof v.y !== "number" || typeof v.scale !== "number" || !Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.scale)) return { ...MAP_VIEW_DEFAULT };
    return { x: v.x, y: v.y, scale: Math.min(maxScale, Math.max(minScale, v.scale)), following: v.following !== false };
  } catch { return { ...MAP_VIEW_DEFAULT }; }
}
export function saveMapView(seed: number | undefined, view: MapView): void {
  try { localStorage.setItem(viewKey(seed), JSON.stringify(view)); } catch { /* private mode / no storage */ }
}
