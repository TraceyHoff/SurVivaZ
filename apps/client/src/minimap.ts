/**
 * ADR-764: the HUD minimap — a small live map in the top-right corner (the pause button tucks
 * below it via the --mmh offset on #game-menubar). It paints the streamed tiles around the
 * player with the world map's own TILE_COLORS, north up, the player as a facing arrow at the
 * centre. Unexplored / unstreamed ground stays dark. Toggle: Settings → Minimap (default on),
 * read live so flipping it applies without a reload. Redraws at 5 Hz and only when the view
 * actually changed (player tile, facing, or tile source), so it costs nothing while standing
 * still.
 * ADR-769: the wrap mounts inside the UI root (#game-root) — fullscreen targets that element,
 * so a body-level element never rendered in game (the map showed on the boot menu only);
 * visibility is also gated on a live world (player + streamed tiles), so the menu stays
 * clean and --mmh is applied only while the map is actually on screen.
 * ADR-773: the repaint signature includes a hash of the viewed tiles themselves (loaded-chunk
 * count + probe tiles across the view), not just the player's position — tiles stream into
 * the same TileMap after the first paint, and a position-only signature left the map black
 * until the player moved.
 */
import { Transform, type Entity, type World } from "@engine/core";
import { TILE_COLORS } from "@engine/render";
import type { TileMap } from "@engine/world";
import { FLOOD_TINT_RGB, isFloodTile } from "./flood-tint.js";
import { loadSettings } from "./menu.js";
import { mountUi } from "./ui-root.js";

export const MINIMAP_SPAN = 56; // tiles across the minimap
export const MINIMAP_CSS_PX = 150;
const DARK: [number, number, number] = [26, 21, 16]; // unexplored ground

const hexCache = new Map<string, [number, number, number]>();
function rgb(hex: string): [number, number, number] {
  let c = hexCache.get(hex);
  if (!c) { c = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]; hexCache.set(hex, c); }
  return c;
}

/** Pure raster: `size`×`size` RGBA pixels of the tile field centred on (cx, cy), spanning
 * MINIMAP_SPAN tiles. Exported for tests.
 * ADR-865: `floodAt` (optional) paints live flood water in the static flood tint; it is
 * consulted exactly where tileAt is — once per unique sampled tile — so the ADR-831
 * sampling cost class is unchanged. */
export function minimapPixels(tileAt: (x: number, y: number) => number, cx: number, cy: number, size: number, out?: Uint8ClampedArray<ArrayBuffer>, floodAt?: (x: number, y: number) => boolean): Uint8ClampedArray<ArrayBuffer> {
  // ADR-831: sample each unique tile at most once (row copyWithin + x-run cache) — bit-identical
  // output with ~29x fewer tileAt() chunk lookups at 300x300 and zero per-redraw allocation when `out` is reused.
  const px = out && out.length === size * size * 4 ? out : new Uint8ClampedArray(size * size * 4) as Uint8ClampedArray<ArrayBuffer>;
  const half = MINIMAP_SPAN / 2;
  const x0 = cx - half, y0 = cy - half, step = MINIMAP_SPAN / size;
  const rowBytes = size * 4;
  let prevWy = Number.NaN, prevRowOff = 0;
  for (let y = 0; y < size; y++) {
    const wy = Math.floor(y0 + y * step);
    const rowOff = y * rowBytes;
    if (wy === prevWy) { px.copyWithin(rowOff, prevRowOff, prevRowOff + rowBytes); continue; }
    prevWy = wy; prevRowOff = rowOff;
    let prevWx = Number.NaN, r = DARK[0], g = DARK[1], b = DARK[2];
    for (let x = 0; x < size; x++) {
      const wx = Math.floor(x0 + x * step);
      if (wx !== prevWx) {
        prevWx = wx;
        const id = tileAt(wx, wy);
        const c = id && floodAt && floodAt(wx, wy) ? FLOOD_TINT_RGB : id ? rgb(TILE_COLORS[id % TILE_COLORS.length]!) : DARK;
        r = c[0]; g = c[1]; b = c[2];
      }
      const i = rowOff + x * 4;
      px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
    }
  }
  return px;
}

/** ADR-773: a cheap fingerprint of what the minimap would paint around (cx, cy): the number
 * of loaded chunks plus a 5×5 probe grid of tile ids across the view (probes sit 14 tiles
 * apart, closer than a 32-tile chunk, so a chunk arriving anywhere in view flips a probe).
 * Folds in-place tile edits too (dug channels, floods). Exported for tests. */
export function minimapViewHash(tm: TileMap, cx: number, cy: number): number {
  let h = tm.chunkCount | 0;
  const bx = Math.floor(cx), by = Math.floor(cy);
  for (const oy of [-28, -14, 0, 14, 28]) for (const ox of [-28, -14, 0, 14, 28]) {
    // ADR-865: a probe tile's flood state joins its id — a FLOW_FLOOD mark landing on (or
    // draining off) an already-water probe tile changes no id, but the tint must repaint.
    h = (Math.imul(h, 31) + (tm.getTile(bx + ox, by + oy) ?? 0) + (isFloodTile(tm, bx + ox, by + oy) ? 0x10000 : 0)) | 0;
  }
  return h;
}

export interface MinimapHandle { destroy(): void; el: HTMLElement }

export function mountMinimap(world: () => World, player: () => Entity | undefined, tiles: () => TileMap | undefined, doc: Document = document, onDrawMs?: (ms: number) => void): MinimapHandle {
  const wrap = doc.createElement("div");
  wrap.id = "game-minimap";
  wrap.setAttribute("aria-hidden", "true");
  wrap.style.cssText = `position:absolute;top:calc(6px + var(--sat,0px));right:calc(6px + var(--sar,0px));z-index:11;width:${MINIMAP_CSS_PX}px;height:${MINIMAP_CSS_PX}px;border-radius:14px;border:2px solid #3B2433;background:#1a1510;box-shadow:0 4px 14px rgba(0,0,0,.35);overflow:hidden;pointer-events:none`;
  const dpr = Math.min(2, doc.defaultView?.devicePixelRatio || 1);
  const size = Math.round(MINIMAP_CSS_PX * dpr);
  const canvas = doc.createElement("canvas");
  canvas.width = size; canvas.height = size;
  canvas.style.cssText = "width:100%;height:100%;display:block";
  const north = doc.createElement("span");
  north.textContent = "N";
  north.style.cssText = "position:absolute;top:2px;left:50%;transform:translateX(-50%);font:700 11px Fredoka,system-ui,sans-serif;color:#FFFAF0;text-shadow:0 1px 3px #000,0 0 6px #000";
  wrap.append(canvas, north);
  mountUi(wrap, doc); // ADR-769: inside #game-root, so fullscreen renders it (see ui-root.ts)
  const ctx = canvas.getContext("2d");
  // ADR-893: the minimap toggle is read at most once a second (the ledge-warning /
  // name-tags precedent in main.ts) — loadSettings() is a localStorage read + JSON.parse,
  // and draw() runs every 200 ms. loadSettings itself stays a fresh read (ADR-579).
  let minimapOn = true, minimapSettingAt = 0;
  let lastSig = "";
  let lastTiles: TileMap | undefined;
  let imgBuf: ImageData | undefined;
  const draw = (): void => { const drawT0 = onDrawMs ? performance.now() : 0; try { drawInner(); } finally { if (onDrawMs) onDrawMs(performance.now() - drawT0); } };
  const drawInner = (): void => {
    const w = world(); const p = player(); const tm = tiles();
    // ADR-769: the map belongs to the game, not the boot menu — it shows only while a world
    // is up (player + streamed tiles); the menubar offset follows the same condition, so the
    // top-right buttons never float under an empty gap.
    { const n = performance.now(); if (n >= minimapSettingAt) { minimapSettingAt = n + 1000; minimapOn = loadSettings().minimap !== false; } }
    const show = minimapOn && p !== undefined && tm !== undefined;
    // ADR-903: style writes only on change (unconditional --mmh invalidated style 5x/s)
    const disp = show ? "" : "none"; if (wrap.style.display !== disp) wrap.style.display = disp;
    const mmh = show ? `${MINIMAP_CSS_PX + 8}px` : "0px";
    if (doc.documentElement.style.getPropertyValue("--mmh") !== mmh) doc.documentElement.style.setProperty("--mmh", mmh);
    if (!show || !ctx) return;
    if (!w.has(p, Transform)) return;
    const t = w.get(p, Transform)!;
    const sig = `${Math.round(t.x * 2)}:${Math.round(t.y * 2)}:${Math.round(t.facing * 8)}:${tm === lastTiles ? 1 : 0}:${minimapViewHash(tm, t.x, t.y)}`;
    lastTiles = tm;
    if (sig === lastSig) return;
    lastSig = sig;
    if (!imgBuf) imgBuf = new ImageData(size, size);
    minimapPixels((x, y) => tm.getTile(x, y) ?? 0, t.x, t.y, size, imgBuf.data as Uint8ClampedArray<ArrayBuffer>, (x, y) => isFloodTile(tm, x, y));
    ctx.putImageData(imgBuf, 0, 0);
    // player arrow at the centre, rotated to facing (0 = east, north up)
    const c = size / 2, r = Math.max(6, size * 0.055);
    ctx.save(); ctx.translate(c, c); ctx.rotate(t.facing);
    ctx.beginPath(); ctx.moveTo(r, 0); ctx.lineTo(-r * 0.75, r * 0.62); ctx.lineTo(-r * 0.75, -r * 0.62); ctx.closePath();
    ctx.fillStyle = "#FFFAF0"; ctx.fill(); ctx.lineWidth = Math.max(1.5, dpr); ctx.strokeStyle = "#3B2433"; ctx.stroke();
    ctx.restore();
  };
  draw();
  const timer = setInterval(draw, 200);
  return { el: wrap, destroy(): void { clearInterval(timer); wrap.remove(); doc.documentElement.style.setProperty("--mmh", "0px"); } };
}
