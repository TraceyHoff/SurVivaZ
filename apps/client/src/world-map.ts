/**
 * World map (Task 9): a north-up top-down canvas of the client's known terrain, the player's position + facing, and
 * map markers. North is up (world -x-y), east is right (world +x-y). Tiles are coloured with the renderer's TILE_COLORS
 * by TileId; only chunks the client has received are drawn (unknown tiles stay dark), so the map never invents terrain.
 * ADR-688: the view (centre/zoom/follow) is remembered per world and zoom runs out to 0.125 px/tile.
 * ADR-689: explored chunks are remembered (explored-map.ts) after they leave the streamed set.
 * ADR-690: the memory is per-tile, so at normal zooms explored ground paints at full detail;
 * only the far-zoom painter samples it at quadrant grain.
 * Input: touch/mouse drag to pan, wheel to zoom, two-finger pinch to zoom on mobile (the world point under the
 * pinch midpoint stays under it, so spreading fingers zooms in on that spot and dragging both fingers pans),
 * tap/click to place a marker (opens a creation form: label + visibility
 * Private/Party/Clan, set at creation and enforced server-side). Gamepad/keyboard: the panel is a normal UINav modal —
 * pan buttons move the centre crosshair, "Mark here" (pad X) places a marker at the crosshair, "Mark my location"
 * places one at the player, "Centre on me" (pad Y) recentres; D-pad/Tab/Enter navigate the controls (UINav owns the
 * D-pad for focus, so there is no free gamepad cursor — the crosshair is the gamepad placement point).
 * Compass: a rose on the canvas (fixed N/E/S/W, needle = facing) plus the HUD compass strip (compass-hud.ts).
 */
import { Transform, type Entity, type World } from "@engine/core";
import { Discoveries, DiscoveryKind, compassOf, discoveriesOf, discoveryLabel, discoveryName, discoveryAnchor, isGeologicalKind, visibleDiscoveries, mapAbandonedSites, placeMapMarkerIntent, removeMapMarkerIntent, visibleMarkers, type MapAbandonedSite, type MenuIntent } from "@engine/gameplay";
import { TILE_COLORS } from "@engine/render";
import { createIdleTracker, idleCompass } from "./compass-hud.js";
import { CHUNK_SIZE, ProceduralGenerator, northUpToWorld, worldToNorthUp, type TileMap } from "@engine/world";
import { chunkHasFlood, chunkLocalFlood, floodPulseBucket, floodPulsePhase, floodTintCssAt, floodTintRgbAt, isFloodTile } from "./flood-tint.js";
import { iconImg } from "./game-icons.js";
import { ExploredStore, type ChunkLike } from "./explored-map.js";
import { loadMapView, loadShowMembers, loadShowStructures, saveMapView, saveShowMembers, saveShowStructures } from "./map-prefs.js";
import { discoveredRuinsFor, siteKey } from "./discovery.js"; // ADR-731
import { computeMapCanvasSize, isWideScreenViewport } from "./widescreen.js";
import { timedOverlay } from "./overlay-phase.js"; // ADR-907

const WORLD_MAP_STYLE_ID = "world-map-style";
const WORLD_MAP_CSS = `[data-role=world-map]{display:flex;flex-direction:column;gap:8px}
[data-role=world-map] [data-role=map-stage],[data-role=world-map] [data-role=map-sidebar]{display:contents}
[data-role=world-map] canvas[data-role=map-canvas]{display:block;width:100%;height:auto;aspect-ratio:4/3;box-sizing:border-box;touch-action:none;background:#1b1f1a;border:2px solid #74432C;border-radius:8px;cursor:crosshair}
[data-role=world-map] [data-role=marker-form][hidden]{display:none !important}
/* ADR-821: PC / Xbox wide-screen world map — huge map stage on the left, controls + markers + legend in a sleek sidebar on the right. */
@media (min-width:960px) and (min-height:600px){
  [data-role=world-map]{display:grid;grid-template-columns:minmax(0,1fr) 272px;gap:12px;flex:1 1 auto;min-height:0;height:100%;align-items:stretch}
  [data-role=world-map] [data-role=map-stage]{display:flex;min-width:0;min-height:0;height:100%;align-items:stretch;justify-content:stretch}
  [data-role=world-map] canvas[data-role=map-canvas]{width:100%;height:100% !important;aspect-ratio:auto !important;min-height:420px}
  [data-role=world-map] [data-role=map-sidebar]{display:flex;flex-direction:column;gap:10px;min-height:0;overflow-y:auto;padding:12px 14px;border-radius:12px;background:linear-gradient(180deg,#FFFAF0 0%,#F9EFD9 100%);border:2px solid #D8B26E;box-shadow:inset 0 1px 0 rgba(255,255,255,.8),0 2px 8px rgba(59,36,51,.10);overscroll-behavior:contain;box-sizing:border-box}
  [data-role=world-map] [data-role=map-note]{font-size:12px;line-height:1.35;opacity:.92;order:4}
}`;
function installWorldMapCss(doc: Document): void {
  if (doc.getElementById(WORLD_MAP_STYLE_ID)) return;
  const st = doc.createElement("style"); st.id = WORLD_MAP_STYLE_ID; st.textContent = WORLD_MAP_CSS; doc.head.append(st);
}


export interface WorldMapSource {
  world(): World | undefined;
  player(): Entity | undefined;
  tiles(): TileMap | undefined;
  send(i: MenuIntent): boolean;
  status?(t: string): void;
  /** ADR-586: the world seed, when the client knows it (singleplayer / hosting). Without it
   * the abandoned-structure overlay cannot be enumerated and simply does not draw. */
  seed?(): number | undefined;
  /** ADR-668: live party/clan member dots (positions already replicated by the net layer's
   * GroupReplicator; this is only the drawing feed). Absent = no dots. */
  members?(): MemberDot[];
  /** ADR-813: the viewer's own hired AI humans, on the same GroupReplicator marker channel
   * (flagged as hires server-side, so they never mix with real players). Absent = no dots. */
  hires?(): HireDot[];
  /** ADR-813: claimed abandoned sites by site key (ADR-731's `${originX},${originY}`), from
   * the same marker channel. Only discovered ruins are ever drawn, so a claim entry for an
   * undiscovered ruin simply never matches a drawn site. Absent = everything unclaimed. */
  claims?: () => ReadonlyMap<string, ClaimMarkLike>;
}
/** ADR-668: one group member to draw on the map. `kind` uses the net GroupKind numbering
 * (1 party, 2 clan), which matches MarkerVisibility, so dots reuse the pin colours.
 * `hp` is 0..100, or 255 when the server did not know it. */
export interface MemberDot { player: number; name: string; x: number; y: number; hp: number; kind: number }
/** ADR-813: one of the viewer's hired AI humans to draw. Same record shape as a member
 * marker; the drawing is deliberately different (violet triangle, below). */
export interface HireDot { player: number; name: string; x: number; y: number; hp: number }
/** ADR-813: a claimed site's claimant as the map needs it: `by` PlayerId, `bot` = AI human. */
export interface ClaimMarkLike { by: number; bot: boolean }
/** ADR-813: the AI-human colour across the map — hired-bot triangles and bot-claimed ruins.
 * No player marker uses it (party green, clan orange, private blue), so violet reads as
 * "AI human" at a glance. */
export const HIRED_BOT_COLOR = "#c792ff";
/** ADR-813: a claimed ruin's diamond colour: party green for a player claimant (the map's
 * "one of ours" colour), violet for an AI-human claimant. Unclaimed ruins stay amber. */
export const ruinClaimColor = (bot: boolean): string => bot ? HIRED_BOT_COLOR : "#7dff9b";
/** ADR-813: join the replicated hire markers to dots (the replicator only ever sends the
 * viewer's own hires, so no roster join is needed — unlike memberDotsFrom). Sorted by
 * player id so the draw signature is stable. */
export function hireDotsFrom(markers: ReadonlyMap<number, MemberMarkerLike>, nameOf: (player: number) => string): HireDot[] {
  const out: HireDot[] = [];
  for (const [player, m] of markers) out.push({ player, name: nameOf(player), x: m.x, y: m.y, hp: m.hp });
  out.sort((a, b) => a.player - b.player);
  return out;
}
/** Structural minimum of the net layer's MemberMarker (kept local so the map module does
 * not grow a net dependency; main.ts passes GroupClient's live maps straight in). */
export interface MemberMarkerLike { x: number; y: number; hp: number }
export interface GroupRosterLike { kind: number; members: ReadonlyMap<number, number> }
/** ADR-668: join the replicated member markers to the viewer's own rosters. A marker whose
 * player is in none of the viewer's groups is dropped (the map never invents people). A
 * player in both the viewer's party and clan reads as party — the same party-first order
 * the replicator budgets by. Output is sorted by player id so the draw signature is stable. */
export function memberDotsFrom(markers: ReadonlyMap<number, MemberMarkerLike>, groups: Iterable<GroupRosterLike>, nameOf: (player: number) => string): MemberDot[] {
  const kindOf = new Map<number, number>();
  for (const g of groups) for (const p of g.members.keys()) { const cur = kindOf.get(p); if (cur === undefined || (cur !== 1 && g.kind === 1)) kindOf.set(p, g.kind); }
  const out: MemberDot[] = [];
  for (const [player, m] of markers) { const kind = kindOf.get(player); if (kind === undefined) continue; out.push({ player, name: nameOf(player), x: m.x, y: m.y, hp: m.hp, kind }); }
  out.sort((a, b) => a.player - b.player);
  return out;
}
/** ADR-588: the abandoned-structure sites the map may show — only those whose centre tile
 * the client has actually received (discovered). The map never invents terrain, and the
 * structure markers now follow the same rule: a ruin in a dark, unexplored area stays
 * hidden until the player has been there. No tile source = nothing discovered.
 * ADR-689: `explored` (the remembered-terrain predicate) also counts — a ruin the player
 * discovered earlier stays marked after its chunk leaves the streamed set.
 * ADR-731: superseded when the caller passes the discovery set — markers then follow
 * proximity discovery only (see discovery.ts). */
/** ADR-705: RGBA pixels of one chunk at FULL 32x32 per-tile detail (the far-zoom map image).
 *  Every tile contributes its own pixel — nothing is quadrant-sampled away.
 *  ADR-865: `floodAt`/`floodRgb` paint live flood water in the flood tint instead of the
 *  plain water blue (live chunks only — explored copies pass no floodAt and stay blue). */
export function chunkDetailPixels(tileAt: (lx: number, ly: number) => number, floodAt?: (lx: number, ly: number) => boolean, floodRgb?: readonly [number, number, number]): Uint8ClampedArray<ArrayBuffer> {
  const px: Uint8ClampedArray<ArrayBuffer> = new Uint8ClampedArray(CHUNK_SIZE * CHUNK_SIZE * 4);
  for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) {
    const id = tileAt(lx, ly); if (!id) continue;
    const i = (ly * CHUNK_SIZE + lx) * 4;
    if (floodAt && floodRgb && floodAt(lx, ly)) { px[i] = floodRgb[0]; px[i + 1] = floodRgb[1]; px[i + 2] = floodRgb[2]; px[i + 3] = 255; continue; }
    const hex = TILE_COLORS[id % TILE_COLORS.length]!;
    px[i] = parseInt(hex.slice(1, 3), 16); px[i + 1] = parseInt(hex.slice(3, 5), 16); px[i + 2] = parseInt(hex.slice(5, 7), 16); px[i + 3] = 255;
  }
  return px;
}

export function discoveredRuins<T extends { originX: number; originY: number; width: number; height: number }>(sites: readonly T[], tiles: TileMap | undefined, explored?: (x: number, y: number) => boolean, discovered?: ReadonlySet<string>): T[] {
  if (!tiles) return [];
  // ADR-731: with a discovery set, only ruins the player has actually discovered by
  // approaching them are marked — exploration of the centre tile alone no longer reveals one.
  if (discovered) return sites.filter((s) => discovered.has(siteKey(s)));
  return sites.filter((s) => { const cx = Math.floor(s.originX + s.width / 2), cy = Math.floor(s.originY + s.height / 2); return !!tiles.getTile(cx, cy) || (explored ? explored(cx, cy) : false); });
}
/** Pin colour by MarkerVisibility (0 private, 1 party, 2 clan). */
export const markerPinColor = (visibility: number): string => visibility === 1 ? "#7dff9b" : visibility === 2 ? "#ffb347" : "#7fb3ff";
/** ADR-813: shared empty claims map for sources without a claims feed. */
const NO_CLAIMS: ReadonlyMap<string, ClaimMarkLike> = new Map();
export const MARKER_VISIBILITY_LABELS = ["Private", "Party", "Clan"] as const;
/** World tile coords of a canvas pixel. Centre = world point at canvas centre; scale = px per tile. */
export function canvasToWorld(px: number, py: number, w: number, h: number, centre: { x: number; y: number }, scale: number): { x: number; y: number } {
  const d = northUpToWorld((px - w / 2) / scale, (py - h / 2) / scale);
  return { x: centre.x + d.x, y: centre.y + d.y };
}
/** Canvas pixel of a world point (inverse of canvasToWorld). */
export function worldToCanvas(x: number, y: number, w: number, h: number, centre: { x: number; y: number }, scale: number): { px: number; py: number } {
  const d = worldToNorthUp(x - centre.x, y - centre.y);
  return { px: d.x * scale + w / 2, py: d.y * scale + h / 2 };
}
/** Conservative world bounds of the north-up viewport (including edge tiles). ADR-780: the north-up
 * frame is the world frame (north = -y), so the bounds are the plain axis-aligned viewport rect. */
export function mapWorldBounds(w: number, h: number, centre: { x: number; y: number }, scale: number): { x0: number; x1: number; y0: number; y1: number } {
  const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => canvasToWorld(x!, y!, w, h, centre, scale));
  return { x0: Math.floor(Math.min(...corners.map(p => p.x))) - 1, x1: Math.ceil(Math.max(...corners.map(p => p.x))) + 1,
    y0: Math.floor(Math.min(...corners.map(p => p.y))) - 1, y1: Math.ceil(Math.max(...corners.map(p => p.y))) + 1 };
}
/** ADR-688: the map's zoom range in px per tile. The old floor was 2 (a 240-tile-wide view);
 * players asked to zoom out much, much further — 0.125 shows ~3,840 tiles across the canvas,
 * sixteen times wider, with terrain drawn at quadrant grain down there (ADR-689). */
export const MAP_MIN_SCALE = 0.125;
export const MAP_MAX_SCALE = 32;
/** One pinch step (pure, for tests): zoom by the finger-distance ratio, clamped to the map's [MAP_MIN_SCALE, MAP_MAX_SCALE] px/tile range,
 * and re-centre so the world point that was under the previous midpoint stays under the current midpoint — so a
 * pure spread zooms in on that spot and dragging both fingers together pans. Midpoints are canvas pixels. */
export function pinchStep(o: { centre: { x: number; y: number }; scale: number; midPrevPx: number; midPrevPy: number; midPx: number; midPy: number; canvasW: number; canvasH: number; prevDist: number; curDist: number }): { centre: { x: number; y: number }; scale: number } {
  const scale = Math.min(MAP_MAX_SCALE, Math.max(MAP_MIN_SCALE, o.scale * (o.prevDist > 0 ? o.curDist / o.prevDist : 1)));
  const under = canvasToWorld(o.midPrevPx, o.midPrevPy, o.canvasW, o.canvasH, o.centre, o.scale);
  const offset = canvasToWorld(o.midPx, o.midPy, o.canvasW, o.canvasH, { x: 0, y: 0 }, scale);
  return { centre: { x: under.x - offset.x, y: under.y - offset.y }, scale };
}

export function createWorldMap(src: WorldMapSource, doc: Document = document): { el: HTMLElement; destroy(): void } {
  installWorldMapCss(doc);
  const el = doc.createElement("div"); el.dataset["role"] = "world-map";
  const stage = doc.createElement("div"); stage.dataset["role"] = "map-stage";
  const sidebar = doc.createElement("div"); sidebar.dataset["role"] = "map-sidebar";
  const canvas = doc.createElement("canvas"); canvas.dataset["role"] = "map-canvas"; canvas.width = 480; canvas.height = 360;
  canvas.style.cssText = "display:block;width:100%;height:auto;aspect-ratio:4/3;box-sizing:border-box;touch-action:none;background:#1b1f1a;border:2px solid #74432C;border-radius:8px;cursor:crosshair";
  canvas.setAttribute("aria-label", "World map — drag to pan, pinch to zoom, tap a spot to place a marker");
  // ADR-688: reopen where the player left the map (centre, zoom, follow), per world seed.
  const seed0 = src.seed?.();
  const savedView = loadMapView(seed0, MAP_MIN_SCALE, MAP_MAX_SCALE);
  const state = { centre: { x: savedView.x, y: savedView.y }, scale: savedView.scale, following: savedView.following, drag: null as null | { px: number; py: number; cx: number; cy: number }, placed: null as null | { x: number; y: number },
    pointers: new Map<number, { x: number; y: number }>(), pinch: null as null | { d: number; mx: number; my: number }, pinched: false };
  // ADR-689: remembered explored terrain for this world (loaded once; live chunks feed it in draw()).
  const explored = ExploredStore.load(seed0);
  // ADR-705: cached full-detail chunk images for far-zoom painting (rebuilt when a chunk's
  // version moves; FIFO-capped — the widest view spans ~1,000 chunks).
  // ADR-865: a live chunk holding flood water also keys its image on the pulse salt, so the
  // baked flood tint follows the pulse; flood-free chunks keep the version-only key and are
  // never rebuilt by the pulse.
  const chunkImgs = new Map<string, { v: number; salt: string; cv: HTMLCanvasElement }>();
  const chunkImage = (key: string, version: number, tileAt: (lx: number, ly: number) => number, floodAt?: (lx: number, ly: number) => boolean, floodRgb?: readonly [number, number, number], salt = ""): HTMLCanvasElement => {
    const hit = chunkImgs.get(key); if (hit && hit.v === version && hit.salt === salt) return hit.cv;
    const cv = doc.createElement("canvas"); cv.width = CHUNK_SIZE; cv.height = CHUNK_SIZE;
    const c2 = cv.getContext("2d"); if (c2) c2.putImageData(new ImageData(chunkDetailPixels(tileAt, floodAt, floodRgb), CHUNK_SIZE, CHUNK_SIZE), 0, 0);
    if (chunkImgs.size > 1024) { const first = chunkImgs.keys().next().value; if (first !== undefined) chunkImgs.delete(first); }
    chunkImgs.set(key, { v: version, salt, cv });
    return cv;
  };
  // ADR-865: per-chunk "holds flood water" verdicts, cached by chunk version (a FLOW_FLOOD
  // mark edit bumps the version, as does any tile/height edit, so a cached verdict can
  // never outlive the state it describes). The scan itself is early-exit (chunkHasFlood).
  const floodChunkCache = new Map<string, { v: number; has: boolean }>();
  const chunkFloodCached = (key: string, version: number, chunk: unknown): boolean => {
    const hit = floodChunkCache.get(key); if (hit && hit.v === version) return hit.has;
    const has = chunkHasFlood(chunk as Parameters<typeof chunkHasFlood>[0]);
    if (floodChunkCache.size > 2048) floodChunkCache.clear();
    floodChunkCache.set(key, { v: version, has });
    return has;
  };
  let lastSavedView = "";
  // ADR-893: the first explored save is due 5 s after the map is BUILT, not on its first
  // draw — the entry warm-queue builds this map detached at entry+~6 s, and its first draw
  // used to synchronously re-encode + persist the whole explored memory inside that build.
  let lastExploredSave = performance.now();
  const mapIdle = createIdleTracker();
  const controls = doc.createElement("div"); controls.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:center";
  const btn = (t: string, fn: () => void, extra?: Record<string, string>): HTMLButtonElement => { const b = doc.createElement("button"); b.type = "button"; b.textContent = t; if (extra) for (const [k, v] of Object.entries(extra)) b.dataset[k] = v; b.addEventListener("click", fn); controls.append(b); return b; };
  const pan = (dx: number, dy: number): void => { state.following = false; const d = northUpToWorld(dx, dy); state.centre.x += d.x; state.centre.y += d.y; draw(); };
  btn("↑", () => pan(0, -4), { key: "pan-up" }); btn("↓", () => pan(0, 4), { key: "pan-down" }); btn("←", () => pan(-4, 0), { key: "pan-left" }); btn("→", () => pan(4, 0), { key: "pan-right" });
  btn("Centre on me", () => { state.following = true; draw(); }, { pad: "Y", padLabel: "Centre on me" });
  btn("Mark here", () => { state.placed = { ...state.centre }; showForm(); }, { pad: "X", padLabel: "Mark here" });
  btn("Mark my location", () => { const w = src.world(), p = src.player(); if (!w || p === undefined) return; const t = w.get(p, Transform); if (!t) return; state.placed = { x: t.x, y: t.y }; showForm(); });
  btn("Zoom +", () => { state.scale = Math.min(MAP_MAX_SCALE, state.scale * 1.5); draw(); }); btn("Zoom −", () => { state.scale = Math.max(MAP_MIN_SCALE, state.scale / 1.5); draw(); });
  // ADR-588: structure markers toggle (shared with the world-generation survey).
  let showStructures = loadShowStructures();
  const structuresBtn = btn("", () => { showStructures = !showStructures; saveShowStructures(showStructures); structuresBtn.textContent = showStructures ? "Structures: shown" : "Structures: hidden"; draw(); }, { key: "structures" });
  structuresBtn.textContent = showStructures ? "Structures: shown" : "Structures: hidden";
  // ADR-668: party/clan member dots toggle (own remembered choice, like Structures).
  let showMembers = loadShowMembers();
  const membersBtn = btn("", () => { showMembers = !showMembers; saveShowMembers(showMembers); membersBtn.textContent = showMembers ? "Members: shown" : "Members: hidden"; draw(); }, { key: "members" });
  membersBtn.textContent = showMembers ? "Members: shown" : "Members: hidden";
  const note = doc.createElement("p"); note.dataset["role"] = "map-note"; note.style.cssText = "margin:0;font-size:13px"; note.textContent = "North is up ↑. Dark areas are ones you have never explored — explored areas stay on your map for good, and the map reopens where you left it. Amber diamonds mark abandoned structures in areas you have discovered (the Structures button shows or hides them). A discovered structure that has been claimed shows a white dot in its diamond: green when a player claimed it, violet when an AI human claimed it. Tap a spot on the map (or use Mark here / Mark my location) to place a marker. Markers are small pins; tap one in the list to remove it. Coloured dots with names are your party (green) and clan (orange) members, shown live as they move (the Members button shows or hides them). Violet triangles with names are your own hired AI humans, shown live the same way.";
  // Marker creation form (hidden until a spot is picked).
  const form = doc.createElement("div"); form.dataset["role"] = "marker-form"; form.hidden = true; form.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;align-items:center";
  const labelInput = doc.createElement("input"); labelInput.type = "text"; labelInput.maxLength = 24; labelInput.placeholder = "Marker name"; labelInput.setAttribute("aria-label", "Marker name");
  const visSelect = doc.createElement("select"); visSelect.setAttribute("aria-label", "Marker visibility");
  for (let i = 0; i < 3; i++) { const o = doc.createElement("option"); o.value = String(i); o.textContent = MARKER_VISIBILITY_LABELS[i]!; visSelect.append(o); }
  const placeBtn = doc.createElement("button"); placeBtn.type = "button"; placeBtn.textContent = "Place marker"; placeBtn.dataset["role"] = "submit";
  const cancelBtn = doc.createElement("button"); cancelBtn.type = "button"; cancelBtn.className = "alt"; cancelBtn.textContent = "Cancel";
  form.append(labelInput, visSelect, placeBtn, cancelBtn);
  const showForm = (): void => { form.hidden = false; labelInput.value = ""; labelInput.focus(); };
  placeBtn.addEventListener("click", () => { if (!state.placed) return; const ok = src.send(placeMapMarkerIntent(state.placed.x, state.placed.y, Number(visSelect.value), labelInput.value || "Marker")); note.textContent = ok ? "Marker placed." : "Could not place marker — are you connected?"; src.status?.(note.textContent); form.hidden = true; state.placed = null; draw(); });
  cancelBtn.addEventListener("click", () => { form.hidden = true; state.placed = null; draw(); });
  // Own markers list (removal is owner-only server-side, so only own markers get a Remove button).
  const list = doc.createElement("div"); list.dataset["role"] = "marker-list"; list.style.cssText = "display:flex;flex-direction:column;gap:4px";
  let listKey = "";
  // Task 26: takes the markers draw() already computed (one visibleMarkers query per frame, not two).
  const rebuildList = (all: ReturnType<typeof visibleMarkers>): void => { const w = src.world(), p = src.player(); if (!w || p === undefined) { if (listKey !== "") { listKey = ""; list.replaceChildren(); } return; }
    // Every visible marker is listed; removal of a marker the viewer does not own is rejected server-side (not_owner).
    const key = all.map((m) => `${m.entity}:${m.label}:${m.visibility}`).join("|"); if (key === listKey) return; listKey = key; list.replaceChildren();
    for (const m of all) { const row = doc.createElement("div"); row.style.cssText = "display:flex;gap:6px;align-items:center;font-size:13px";
      // Task 25: custom pin icon (was 📍 emoji); the visibility is also spelled out in the label text.
      const dot = doc.createElement("span"); dot.append(iconImg("ic_pin.png", 14, "Marker")); row.append(dot);
      const t = doc.createElement("span"); t.textContent = `${m.label || "Marker"} (${MARKER_VISIBILITY_LABELS[m.visibility] ?? "Private"})`; row.append(t);
      const rm = doc.createElement("button"); rm.type = "button"; rm.className = "alt"; rm.textContent = "Remove"; rm.dataset["marker"] = String(m.entity);
      rm.addEventListener("click", () => { const ok = src.send(removeMapMarkerIntent(m.entity)); note.textContent = ok ? "Marker removed." : "Could not remove marker (only the owner can remove it)."; src.status?.(note.textContent); });
      row.append(rm); list.append(row); } };
  stage.append(canvas);
  sidebar.append(controls, note, form, list);
  el.append(stage, sidebar);
  // Pointer: one finger/mouse drag pans; two fingers pinch-zoom (and pan together); a tap without drag opens the form.
  // (touch-action:none on the canvas keeps the browser from hijacking the pinch for page zoom.)
  const toCanvasPx = (clientX: number, clientY: number): { px: number; py: number } => { const r = canvas.getBoundingClientRect(); return { px: (clientX - r.left) * canvas.width / Math.max(1, r.width), py: (clientY - r.top) * canvas.height / Math.max(1, r.height) }; };
  const endPointer = (e: { pointerId: number; clientX: number; clientY: number }): void => {
    state.pointers.delete(e.pointerId);
    if (state.pointers.size < 2) state.pinch = null;
    if (state.pointers.size === 0) {
      const d = state.drag; state.drag = null;
      if (d && !state.pinched && Math.hypot(e.clientX - d.px, e.clientY - d.py) < 6) { const p = toCanvasPx(e.clientX, e.clientY); state.placed = canvasToWorld(p.px, p.py, canvas.width, canvas.height, state.centre, state.scale); showForm(); }
      state.pinched = false;
    } else if (state.pointers.size === 1) {
      // One finger left after a pinch: keep panning from where it is.
      const [rem] = [...state.pointers.values()] as [{ x: number; y: number }]; state.drag = { px: rem.x, py: rem.y, cx: state.centre.x, cy: state.centre.y };
    }
  };
  canvas.addEventListener("pointerdown", (e) => { try { canvas.setPointerCapture(e.pointerId); } catch { /* no capture (jsdom) */ } state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (state.pointers.size === 2) { const [a, b] = [...state.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]; state.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; state.pinched = true; state.drag = null; }
    else if (state.pointers.size === 1) state.drag = { px: e.clientX, py: e.clientY, cx: state.centre.x, cy: state.centre.y }; });
  canvas.addEventListener("pointermove", (e) => { if (!state.pointers.has(e.pointerId)) return; state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (state.pinch && state.pointers.size === 2) { const [a, b] = [...state.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]; const d = Math.hypot(a.x - b.x, a.y - b.y); const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const prev = toCanvasPx(state.pinch.mx, state.pinch.my), cur = toCanvasPx(mx, my);
      const step = pinchStep({ centre: state.centre, scale: state.scale, midPrevPx: prev.px, midPrevPy: prev.py, midPx: cur.px, midPy: cur.py, canvasW: canvas.width, canvasH: canvas.height, prevDist: state.pinch.d, curDist: d });
      state.centre = step.centre; state.scale = step.scale; state.pinch = { d, mx, my }; state.following = false; draw(); return; }
    if (!state.drag) return; const r = canvas.getBoundingClientRect(); const sx = canvas.width / Math.max(1, r.width), sy = canvas.height / Math.max(1, r.height);
    const d = northUpToWorld((e.clientX - state.drag.px) * sx / state.scale, (e.clientY - state.drag.py) * sy / state.scale);
    state.centre.x = state.drag.cx - d.x; state.centre.y = state.drag.cy - d.y; state.following = false; draw(); });
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); state.scale = Math.min(MAP_MAX_SCALE, Math.max(MAP_MIN_SCALE, state.scale * (e.deltaY < 0 ? 1.25 : 0.8))); draw(); }, { passive: false });
  // ADR-586: abandoned-structure sites for the visible chunk range, enumerated from the world
  // seed with the same plans and gates the server stamper applies (mapAbandonedSites), so the
  // diamonds name the ruins that actually stand in the world. ADR-588: the Structures toggle
  // hides them entirely. ADR-731: the draw filters them to ruins the player has discovered
  // by approaching them (discoveredRuins + discovery.ts).
  // Memoised per (seed, chunk range): panning inside a range is free, and the generator is
  // built once per seed.
  let ruinCache: { seed: number; key: string; gen: ProceduralGenerator; sites: MapAbandonedSite[] } | undefined;
  const ruinSites = (): MapAbandonedSite[] => {
    if (!showStructures) return [];
    const seed = src.seed?.(); if (seed === undefined) return [];
    const b = mapWorldBounds(canvas.width, canvas.height, state.centre, state.scale);
    const cx0 = Math.floor(b.x0 / CHUNK_SIZE), cx1 = Math.floor(b.x1 / CHUNK_SIZE), cy0 = Math.floor(b.y0 / CHUNK_SIZE), cy1 = Math.floor(b.y1 / CHUNK_SIZE);
    // ADR-688: at the new far zooms the visible range spans thousands of chunks and a full
    // enumeration would take seconds-to-minutes (and the diamonds would be sub-pixel anyway).
    // Past a 96-chunk span the overlay simply waits for a closer zoom; the memo below is left
    // untouched so zooming back in reuses it.
    if (cx1 - cx0 > 96 || cy1 - cy0 > 96) return [];
    const key = `${cx0},${cy0},${cx1},${cy1}`;
    if (!ruinCache || ruinCache.seed !== seed) ruinCache = { seed, key: "", gen: new ProceduralGenerator({ seed }), sites: [] };
    if (ruinCache.key !== key) { const gen = ruinCache.gen; ruinCache = { seed, key, gen, sites: mapAbandonedSites(seed, (x, y) => gen.sampleAt(x, y), cx0, cy0, cx1, cy1) }; }
    return ruinCache.sites;
  };
  // Task 26 smoothness: the map used to redraw every tile (~2700 fillRects) on every rAF while open, even
  // when the player stood still. Skip the canvas work when nothing it depends on changed (centre/scale,
  // player pos/facing/idle, visible markers, visible chunks' versions); the rAF loop stays so a moving
  // player, a new chunk, or a marker change still repaints promptly. lastSig starts empty: first draw runs.
  let lastSig = "";
  const syncCanvasSize = (): void => {
    const wide = isWideScreenViewport(doc.defaultView ?? undefined);
    const sr = wide ? stage.getBoundingClientRect?.() : undefined;
    const cr = wide ? canvas.getBoundingClientRect?.() : undefined;
    const rw = (sr && sr.width > 120) ? sr.width : (cr && cr.width > 120 ? cr.width : 0);
    const rh = (sr && sr.height > 120) ? sr.height : (cr && cr.height > 120 ? cr.height : 0);
    const expand = wide && rw > 480 && rh > 360;
    const next = computeMapCanvasSize(expand, rw, rh);
    if (canvas.width !== next.width || canvas.height !== next.height) {
      canvas.width = next.width; canvas.height = next.height; lastSig = "";
    }
  };
  const draw = (): void => { syncCanvasSize(); const ctx = canvas.getContext("2d"); if (!ctx) return; const w = src.world(), p = src.player();
    const t = w && p !== undefined ? w.get(p, Transform) : undefined;
    if (t && state.following) state.centre = { x: t.x, y: t.y };
    const markers = w && p !== undefined ? visibleMarkers(w, p) : [];
    const idle = t ? mapIdle.isIdle(t, performance.now()) : true;
    const facing = t ? compassOf(t.facing) : undefined;
    const rose = t ? (idle ? idleCompass() : facing!) : undefined;
    const tiles = src.tiles();
    // ADR-689: feed the explored memory the chunks the client currently holds (a chunk is
    // re-summarised only when its version moves), and persist the memory at most every 5 s.
    // Structural like the chunkCount/getChunk reads below: a tile source without
    // loadedChunks simply never feeds the memory.
    // ADR-857: only the 5x5 chunk area around the player is remembered (noteAround) — the
    // streamed set is wider than what the player can see, and remembering all of it revealed
    // the map far faster than the player travelled. Without a player position there is no
    // centre to reveal around, so nothing is noted.
    const loadedChunks = tiles ? (tiles as { loadedChunks?: () => Iterable<ChunkLike> }).loadedChunks : undefined;
    if (tiles && loadedChunks && t) {
      const pcx = Math.floor(t.x / CHUNK_SIZE), pcy = Math.floor(t.y / CHUNK_SIZE);
      for (const c of loadedChunks.call(tiles)) explored.noteAround(c, pcx, pcy);
    }
    if (explored.dirty && performance.now() - lastExploredSave > 5000) { explored.saveDebounced(); lastExploredSave = performance.now(); } // ADR-893: debounced + incremental (destroy still flushes via save())
    // ADR-688: persist the view whenever it actually changed (pan, zoom, follow toggle).
    const viewNow = JSON.stringify({ x: state.centre.x, y: state.centre.y, scale: state.scale, following: state.following });
    if (viewNow !== lastSavedView) { lastSavedView = viewNow; saveMapView(seed0, { x: state.centre.x, y: state.centre.y, scale: state.scale, following: state.following }); }
    let tv = 0;
    // ADR-865: is any flood water visible in the live chunks? (Explored copies hold no flow
    // data and never count.) While one is, the pulse bucket joins the signature below —
    // the map's only timed redraw driver; with no flood in view the bucket stays -1 and
    // task26's no-redraw-when-unchanged behaviour is untouched.
    let floodVisible = false;
    if (tiles) {
      const s0 = state.scale, c0 = state.centre;
      const { x0: tx0, x1: tx1, y0: ty0, y1: ty1 } = mapWorldBounds(canvas.width, canvas.height, c0, s0);
      tv = (tiles as { chunkCount?: number }).chunkCount ?? 0;
      const getChunk = (tiles as { getChunk?: (cx: number, cy: number) => { version?: number } | undefined }).getChunk;
      if (getChunk) for (let cy = Math.floor(ty0 / CHUNK_SIZE); cy <= Math.floor(ty1 / CHUNK_SIZE); cy++) for (let cx = Math.floor(tx0 / CHUNK_SIZE); cx <= Math.floor(tx1 / CHUNK_SIZE); cx++) {
        const ch = getChunk.call(tiles, cx, cy); tv += ch?.version ?? 0;
        if (ch && chunkFloodCached(`${cx},${cy}`, ch.version ?? 0, ch)) floodVisible = true;
      }
    }
    const pulseBucket = floodVisible ? floodPulseBucket(performance.now()) : -1;
    const mapSeed = src.seed?.();
    const ruins = discoveredRuins(ruinSites(), tiles, (x, y) => explored.coversTile(x, y), mapSeed !== undefined ? discoveredRuinsFor(mapSeed) : undefined);
    // ADR-806: the player's named discoveries (the ADR-498 journal, replicated) — drawn as
    // name labels at their chunk centres at reading zoom (scale >= 1), in the same
    // stroke+fill label style as the marker pins. The name is a pure hash of the seed.
    // ADR-892: geological discoveries show only when major, once per feature (legacy per-chunk
    // entries of one lake / river collapse into one), and only once the player has visited them
    // (the authority records them on visit).
    const discs = w && p !== undefined && w.isRegistered(Discoveries)
      ? (mapSeed !== undefined ? visibleDiscoveries(mapSeed, discoveriesOf(w, p)) : discoveriesOf(w, p))
      : [];
    // ADR-668: member dots join the signature (position to 0.1 tile, hp, resolved name), so a
    // 2 Hz marker update — or a name arriving — repaints, and a steady group does not.
    const members = showMembers ? (src.members?.() ?? []) : [];
    // ADR-813: hired-bot dots ride the same toggle and signature rules as member dots;
    // claimed sites join the signature by key + claimant, so a claim or a lapse repaints.
    const hires = showMembers ? (src.hires?.() ?? []) : [];
    const claims = src.claims?.() ?? NO_CLAIMS;
    const sig = [state.centre.x.toFixed(2), state.centre.y.toFixed(2), state.scale, t ? t.x.toFixed(2) : "", t ? t.y.toFixed(2) : "", facing ? Math.round(facing.heading / 2) : "", idle, markers.map((m) => `${m.entity}:${m.label}:${m.visibility}`).join("|"), tv, pulseBucket, explored.revision, showStructures, showMembers, members.map((d) => `${d.player}:${d.x.toFixed(1)}:${d.y.toFixed(1)}:${d.hp}:${d.name}`).join("|"), hires.map((d) => `${d.player}:${d.x.toFixed(1)}:${d.y.toFixed(1)}:${d.hp}:${d.name}`).join("|"), [...claims].map(([k, v]) => `${k}:${v.by}:${v.bot ? 1 : 0}`).join("|"), ruinCache ? `${ruinCache.seed}:${ruinCache.key}:${ruins.length}` : "", discs.map((d) => `${d.kind}:${d.cx},${d.cy}`).join("|")].join("|");
    rebuildList(markers);
    if (sig === lastSig) return;
    lastSig = sig;
    // ADR-865: this frame's flood tint (pulsed while flood water is in view; the static
    // mid-pulse colour when it is not, so a flood's first frame is never off-tint).
    const floodPhase = floodPulsePhase(pulseBucket >= 0 ? pulseBucket : 2);
    const floodCss = floodTintCssAt(floodPhase);
    const floodRgb = floodTintRgbAt(floodPhase);
    const W = canvas.width, H = canvas.height, s = state.scale, c = state.centre;
    ctx.clearRect(0, 0, W, H); ctx.fillStyle = "#1b1f1a"; ctx.fillRect(0, 0, W, H);
    const { x0, x1, y0, y1 } = mapWorldBounds(W, H, c, s);
    // ADR-780: terrain geometry shares the one north-up basis used by markers, picking, pan and
    // pinch — since ADR-780 that basis is the world frame itself, so tiles paint as a straight grid.
    ctx.save(); ctx.translate(W / 2, H / 2);
    const gx = worldToNorthUp(s, 0), gy = worldToNorthUp(0, s), bleed = 0.5 / s;
    ctx.transform(gx.x, gx.y, gy.x, gy.y, 0, 0); ctx.translate(-c.x, -c.y);
    if (tiles) {
      if (s >= 1) {
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const id = tiles.getTile(x, y); if (!id) continue;
          // Half a screen pixel of overdraw seals antialiased seams between tiles.
          // ADR-865: live flood water takes the flood tint; everything else its tile colour.
          ctx.fillStyle = isFloodTile(tiles, x, y) ? floodCss : TILE_COLORS[id % TILE_COLORS.length]!; ctx.fillRect(x - bleed, y - bleed, 1 + 2 * bleed, 1 + 2 * bleed);
        }
        // ADR-689/690: chunks the server no longer streams fall back to their remembered
        // copy, painted per tile (ADR-690) so explored ground is indistinguishable from
        // live ground until the chunk streams back in and takes over.
        for (let cy = Math.floor(y0 / CHUNK_SIZE); cy <= Math.floor(y1 / CHUNK_SIZE); cy++) for (let cx = Math.floor(x0 / CHUNK_SIZE); cx <= Math.floor(x1 / CHUNK_SIZE); cx++) {
          if (tiles.getChunk(cx, cy)) continue;
          const e = explored.get(cx, cy); if (!e) continue;
          const bx = cx * CHUNK_SIZE, by = cy * CHUNK_SIZE;
          for (let ly = 0; ly < CHUNK_SIZE; ly++) for (let lx = 0; lx < CHUNK_SIZE; lx++) {
            const id = e.tiles[ly * CHUNK_SIZE + lx]!; if (!id) continue;
            ctx.fillStyle = TILE_COLORS[id % TILE_COLORS.length]!; ctx.fillRect(bx + lx - bleed, by + ly - bleed, 1 + 2 * bleed, 1 + 2 * bleed);
          }
        }
      } else {
        // ADR-705 far zoom: FULL per-tile detail at every zoom. Each chunk — live or
        // remembered — paints from a cached 32x32 image of its real tiles, minified by
        // the canvas transform (smoothing on), so a one-tile river or path still reads
        // when zoomed out. This replaces the ADR-688/689 quadrant sampling, which
        // painted 16x16 blocks. Half a screen pixel of overlap seals the chunk seams.
        ctx.imageSmoothingEnabled = true;
        const ob = 0.5 / s;
        for (let cy = Math.floor(y0 / CHUNK_SIZE); cy <= Math.floor(y1 / CHUNK_SIZE); cy++) for (let cx = Math.floor(x0 / CHUNK_SIZE); cx <= Math.floor(x1 / CHUNK_SIZE); cx++) {
          const bx = cx * CHUNK_SIZE, by = cy * CHUNK_SIZE;
          const live = tiles.getChunk(cx, cy);
          if (live) {
            // ADR-865: a flood-holding live chunk bakes its flood tiles in the tint, keyed
            // on the pulse salt so the far-zoom tint pulses with the near painter's.
            const hasFlood = chunkFloodCached(live.key, live.version, live);
            ctx.drawImage(hasFlood
              ? chunkImage(live.key, live.version, (lx, ly) => live.get(lx, ly), (lx, ly) => chunkLocalFlood(live, lx, ly), floodRgb, `f${pulseBucket}`)
              : chunkImage(live.key, live.version, (lx, ly) => live.get(lx, ly)), bx - ob, by - ob, CHUNK_SIZE + 2 * ob, CHUNK_SIZE + 2 * ob);
            continue;
          }
          const e = explored.get(cx, cy); if (!e) continue;
          ctx.drawImage(chunkImage(`${cx},${cy}e`, e.v, (lx, ly) => e.tiles[ly * CHUNK_SIZE + lx]!), bx - ob, by - ob, CHUNK_SIZE + 2 * ob, CHUNK_SIZE + 2 * ob);
        }
      }
    }
    ctx.restore();
    // ADR-292: a fixed geographic grid makes the north-up axes unambiguous. ADR-780: with north on
    // the tile axis the grid is the straight tile grid itself. Unknown terrain is never invented.
    ctx.strokeStyle = "rgba(255,250,240,.12)"; ctx.lineWidth = 1; ctx.beginPath();
    const origin = worldToCanvas(0, 0, W, H, c, s), spacing = 8 * s;
    for (let x = ((origin.px % spacing) + spacing) % spacing; x < W; x += spacing) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let y = ((origin.py % spacing) + spacing) % spacing; y < H; y += spacing) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
    ctx.fillStyle = "rgba(27,31,26,.85)"; ctx.fillRect(8, 8, 100, 24);
    ctx.fillStyle = "#FFFAF0"; ctx.font = "bold 13px system-ui,sans-serif"; ctx.fillText("NORTH ↑", 16, 25);
    // Crosshair at the centre (the gamepad placement point).
    ctx.strokeStyle = "rgba(255,250,240,.8)"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(W / 2 - 8, H / 2); ctx.lineTo(W / 2 + 8, H / 2); ctx.moveTo(W / 2, H / 2 - 8); ctx.lineTo(W / 2, H / 2 + 8); ctx.stroke();
    // Markers (small but visible pins).
    for (const m of markers) { const { px, py } = worldToCanvas(m.x, m.y, W, H, c, s); if (px < -20 || px > W + 20 || py < -20 || py > H + 20) continue;
      ctx.fillStyle = markerPinColor(m.visibility); ctx.beginPath(); ctx.arc(px, py - 4, 5, 0, Math.PI * 2); ctx.fill(); ctx.fillRect(px - 1, py - 4, 2, 8);
      ctx.font = "bold 11px system-ui,sans-serif"; ctx.strokeStyle = "rgba(0,0,0,.8)"; ctx.lineWidth = 3; ctx.strokeText(m.label || "Marker", px + 8, py); ctx.fillStyle = "#FFFAF0"; ctx.fillText(m.label || "Marker", px + 8, py); }
    // ADR-586/588: abandoned structures as amber diamonds at their footprint centres —
    // discovered areas only, and only while the Structures toggle is on.
    // ADR-813: a claimed structure keeps the diamond but changes colour (green = claimed by
    // a player, violet = claimed by an AI human) and gains a white centre dot, so claimed
    // reads differently from unclaimed at a glance.
    ctx.strokeStyle = "rgba(0,0,0,.65)"; ctx.lineWidth = 1;
    for (const site of ruins) { const { px, py } = worldToCanvas(site.originX + site.width / 2, site.originY + site.height / 2, W, H, c, s); if (px < -20 || px > W + 20 || py < -20 || py > H + 20) continue;
      const claim = claims.get(siteKey(site));
      ctx.fillStyle = claim ? ruinClaimColor(claim.bot) : "#ffb347";
      ctx.beginPath(); ctx.moveTo(px, py - 5); ctx.lineTo(px + 5, py); ctx.lineTo(px, py + 5); ctx.lineTo(px - 5, py); ctx.closePath(); ctx.fill(); ctx.stroke();
      if (claim) { ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(px, py, 1.6, 0, Math.PI * 2); ctx.fill(); } }
    // ADR-806: discovery name labels (reading zoom only — at far zoom the labels would smear into
    // each other). Ruins take the structures' amber; water kinds a water blue. The label text is
    // the procedural name (or the generic label without a seed).
    // ADR-892: a geological discovery's name is drawn CENTRED on the feature's own location (lake
    // centre, river midpoint, falls, micro-biome centroid), with a small dot on the spot beneath
    // it. Labels are kept fully inside the canvas (no cut-off text) and never touch the compass
    // rose (top-right) or the NORTH badge (top-left); a label that would is nudged clear.
    if (s >= 1) {
      ctx.font = "bold 11px system-ui,sans-serif"; ctx.lineWidth = 3;
      const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
      const compassBox = { x0: W - 34 - 30, y0: 0, x1: W, y1: 34 + 30 };
      const northBox = { x0: 6, y0: 6, x1: 110, y1: 34 };
      const hits = (a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number }): boolean =>
        a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
      for (const d of discs) {
        const geo = mapSeed !== undefined && isGeologicalKind(d.kind);
        const anchor = geo ? discoveryAnchor(mapSeed!, d) : { x: d.cx * CHUNK_SIZE + CHUNK_SIZE / 2, y: d.cy * CHUNK_SIZE + CHUNK_SIZE / 2 };
        const { px, py } = worldToCanvas(anchor.x, anchor.y, W, H, c, s); if (px < -20 || px > W + 20 || py < -20 || py > H + 20) continue;
        ctx.fillStyle = d.kind >= DiscoveryKind.RuinBase && d.kind !== DiscoveryKind.Waterfall ? "#ffb347" : "#7fb3ff";
        const label = mapSeed !== undefined ? discoveryName(mapSeed, d) : discoveryLabel(d.kind);
        if (!geo) {
          ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = "rgba(0,0,0,.8)"; ctx.strokeText(label, px + 7, py + 4); ctx.fillStyle = "#FFFAF0"; ctx.fillText(label, px + 7, py + 4);
          continue;
        }
        const tw = (ctx.measureText?.(label)?.width ?? label.length * 6.5) + 4, th = 14;
        let lx = px, ly = py;
        const rect = (): { x0: number; y0: number; x1: number; y1: number } => ({ x0: lx - tw / 2, y0: ly - th / 2, x1: lx + tw / 2, y1: ly + th / 2 });
        // Inside the canvas.
        lx = Math.min(Math.max(lx, tw / 2 + 3), W - tw / 2 - 3);
        ly = Math.min(Math.max(ly, th / 2 + 3), H - th / 2 - 3);
        // Never touch the compass rose or the NORTH badge.
        if (hits(rect(), compassBox)) { if (compassBox.x0 - tw / 2 - 4 > tw / 2) lx = compassBox.x0 - tw / 2 - 4; else ly = compassBox.y1 + th / 2 + 4; }
        if (hits(rect(), northBox)) ly = northBox.y1 + th / 2 + 4;
        // Avoid stacking on another geological label: step below it.
        for (let guard = 0; guard < 4 && placed.some((q) => hits(rect(), q)); guard++) ly += th + 2;
        if (hits(rect(), compassBox)) lx = compassBox.x0 - tw / 2 - 4;
        ly = Math.min(ly, H - th / 2 - 3);
        placed.push(rect());
        ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI * 2); ctx.fill();
        ctx.save();
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.strokeStyle = "rgba(0,0,0,.85)"; ctx.strokeText(label, lx, ly); ctx.fillStyle = "#FFFAF0"; ctx.fillText(label, lx, ly);
        ctx.restore();
      }
      ctx.textAlign = "start"; ctx.textBaseline = "alphabetic";
    }
    // ADR-668: party/clan member dots — a filled disc in the group's pin colour with a white
    // ring (so a dot never reads as a placed pin), the member's name beside it, and their
    // health appended while they are hurt. Positions arrive at 2 Hz from the replicator, so
    // the dots track members live at map scale.
    for (const d of members) { const { px, py } = worldToCanvas(d.x, d.y, W, H, c, s); if (px < -20 || px > W + 20 || py < -20 || py > H + 20) continue;
      ctx.fillStyle = markerPinColor(d.kind); ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.stroke();
      const label = d.hp !== 255 && d.hp < 100 ? `${d.name} · ${d.hp}%` : d.name;
      ctx.font = "bold 11px system-ui,sans-serif"; ctx.strokeStyle = "rgba(0,0,0,.8)"; ctx.lineWidth = 3; ctx.strokeText(label, px + 8, py + 4); ctx.fillStyle = "#FFFAF0"; ctx.fillText(label, px + 8, py + 4); }
    // ADR-813: hired AI humans — a violet TRIANGLE (a shape no player marker uses: members are
    // discs, placed markers are pins, ruins are diamonds) with the same white ring and name
    // label treatment as member dots, health appended while hurt, so a hire reads as a person
    // on the map but never as a player.
    for (const d of hires) { const { px, py } = worldToCanvas(d.x, d.y, W, H, c, s); if (px < -20 || px > W + 20 || py < -20 || py > H + 20) continue;
      ctx.fillStyle = HIRED_BOT_COLOR; ctx.beginPath(); ctx.moveTo(px, py - 6); ctx.lineTo(px + 5.5, py + 4.5); ctx.lineTo(px - 5.5, py + 4.5); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.stroke();
      const label = d.hp !== 255 && d.hp < 100 ? `${d.name} · ${d.hp}%` : d.name;
      ctx.font = "bold 11px system-ui,sans-serif"; ctx.strokeStyle = "rgba(0,0,0,.8)"; ctx.lineWidth = 3; ctx.strokeText(label, px + 8, py + 4); ctx.fillStyle = "#FFFAF0"; ctx.fillText(label, px + 8, py + 4); }
    // Player arrow (always the true facing) + compass rose (settles north when standing still, like the HUD compass).
    if (t && facing && rose) { const { px, py } = worldToCanvas(t.x, t.y, W, H, c, s); const { heading } = facing;
      ctx.save(); ctx.translate(px, py); ctx.rotate(heading * Math.PI / 180); ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(6, 8); ctx.lineTo(0, 4); ctx.lineTo(-6, 8); ctx.closePath(); ctx.fill(); ctx.restore();
      // Rose: fixed N/E/S/W, needle = facing, or north when idle.
      const rx = W - 34, ry = 34; ctx.save(); ctx.translate(rx, ry); ctx.fillStyle = "rgba(43,28,36,.85)"; ctx.beginPath(); ctx.arc(0, 0, 26, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#FFFAF0"; ctx.font = "bold 11px system-ui,sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("N", 0, -17); ctx.fillText("S", 0, 17); ctx.fillText("E", 17, 0); ctx.fillText("W", -17, 0);
      ctx.rotate(rose.heading * Math.PI / 180); ctx.fillStyle = "#ff6b5e"; ctx.beginPath(); ctx.moveTo(0, -14); ctx.lineTo(4, 0); ctx.lineTo(-4, 0); ctx.closePath(); ctx.fill(); ctx.restore(); }
  };
  let raf = 0; const loop = timedOverlay("world-map", (): void => { if (!el.isConnected) return; draw(); raf = requestAnimationFrame(loop); }); raf = requestAnimationFrame(loop);
  draw();
  return { el, destroy: () => { cancelAnimationFrame(raf); explored.save(); saveMapView(seed0, { x: state.centre.x, y: state.centre.y, scale: state.scale, following: state.following }); } };
}
