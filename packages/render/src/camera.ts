/**
 * Isometric camera: a 2D pan/zoom over iso pixel space (output of worldToScreen).
 * Owned by the client app (not an ECS component) so input can drive it at frame rate.
 */
import { screenToWorld, worldToScreen, DEFAULT_ISO, type IsoConfig } from "@engine/world";

export interface Rect { x0: number; y0: number; x1: number; y1: number }

export class IsoCamera {
  /** Center of the view in iso pixels. */
  x = 0; y = 0;
  zoom = 1;
  minZoom = 0.25; maxZoom = 4;
  /** Drawing-buffer size in device pixels. */
  viewW = 1; viewH = 1;
  /** CSS->device pixel ratio, so zoom=1 means 1 iso px = 1 CSS px. */
  dpr = 1;

  constructor(readonly iso: IsoConfig = { ...DEFAULT_ISO }) {}

  /** Snap the effective device scale (zoom x dpr) to quarter steps >= 1 so non-integer zooms (ADR-100 ~1.4) x
   *  fractional DPRs (2.625) sample the atlas on a stable grid; the view center snaps to whole device pixels. */
  snap = true;
  /** ADR-825: true while the camera is actively panning/following; uses sub-pixel center to eliminate 1-device-px stair-stepping and re-snaps when settled. */
  panMoving = false;
  /** ADR-825: true while zoom is actively transitioning (indoor/build/wheel/pinch/pad); uses continuous scale to eliminate quarter-step pulsing and re-snaps when settled. */
  zoomMoving = false;
  get scale(): number { const s = this.zoom * this.dpr; return this.snap && !this.zoomMoving && s >= 1 ? Math.round(s * 4) / 4 : s; }
  /** Effective CSS zoom actually drawn (zoom after scale snapping). */
  get drawZoom(): number { return this.scale / this.dpr; }

  /** ADR-253 view rotation (quarter turns 0..3) — lives on the (renderer-owned) IsoConfig so every projection agrees. */
  get view(): number { return (this.iso.view ?? 0) & 3; }
  /**
   * ADR-253: rotate the view to quarter `q`, keeping the world point under the view centre (or `pivot`, e.g. the
   * player, at height z) at the same screen position. Instant snap: no per-frame cost, no tween of axis-aligned art.
   */
  setView(q: number, pivot?: { x: number; y: number; z?: number }): void {
    const k = ((Math.round(q) % 4) + 4) % 4; if (k === this.view) return;
    const z = pivot?.z ?? 0; const p = pivot ?? screenToWorld(this.x, this.y, 0, this.iso);
    const before = worldToScreen(p.x, p.y, z, this.iso); const dx = this.x - before.sx, dy = this.y - before.sy;
    this.iso.view = k; const after = worldToScreen(p.x, p.y, z, this.iso); this.x = after.sx + dx; this.y = after.sy + dy;
  }

  setViewport(w: number, h: number, dpr: number): void {
    if (Number.isFinite(w) && w > 0) this.viewW = w;
    if (Number.isFinite(h) && h > 0) this.viewH = h;
    if (Number.isFinite(dpr) && dpr > 0) this.dpr = dpr;
  }

  /** Center the camera on a world (tile-unit) position. */
  lookAt(wx: number, wy: number, wz = 0): void {
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return;
    const s = worldToScreen(wx, wy, wz, this.iso);
    if (Number.isFinite(s.sx) && Number.isFinite(s.sy)) { this.x = s.sx; this.y = s.sy; }
  }

  /** Pan by a CSS-pixel delta (e.g. a mouse drag). */
  panScreen(dxCss: number, dyCss: number): void {
    if (!Number.isFinite(dxCss) || !Number.isFinite(dyCss)) return;
    const z = this.drawZoom; if (!Number.isFinite(z) || z <= 0) return;
    this.x -= dxCss / z; this.y -= dyCss / z;
  }

  /** Zoom by factor keeping the iso point under the given CSS pixel fixed. */
  zoomAt(factor: number, cssX: number, cssY: number): void {
    if (!Number.isFinite(factor) || factor <= 0 || !Number.isFinite(cssX) || !Number.isFinite(cssY)) return;
    const before = this.cssToIso(cssX, cssY);
    this.zoom = Math.min(this.maxZoom, Math.max(this.minZoom, this.zoom * factor));
    const after = this.cssToIso(cssX, cssY);
    if (Number.isFinite(before.x - after.x) && Number.isFinite(before.y - after.y)) {
      this.x += before.x - after.x; this.y += before.y - after.y;
    }
  }

  cssToIso(cssX: number, cssY: number): { x: number; y: number } {
    const w = this.viewW / this.dpr, h = this.viewH / this.dpr;
    const z = this.drawZoom; return { x: this.x + (cssX - w / 2) / z, y: this.y + (cssY - h / 2) / z };
  }

  /** World position on ground plane z under a CSS pixel. */
  cssToWorld(cssX: number, cssY: number, z = 0): { x: number; y: number } {
    const p = this.cssToIso(cssX, cssY); return screenToWorld(p.x, p.y, z, this.iso);
  }

  /** Visible rect in iso pixels, expanded by margin (iso px). */
  visibleRect(margin = 0, out: Rect = { x0: 0, y0: 0, x1: 0, y1: 0 }): Rect {
    const hw = this.viewW / (2 * this.scale), hh = this.viewH / (2 * this.scale);
    out.x0 = this.x - hw - margin; out.x1 = this.x + hw + margin;
    out.y0 = this.y - hh - margin; out.y1 = this.y + hh + margin;
    return out;
  }

  /** Uniform for GLSL_COMMON's uView. */
  viewUniform(out: Float32Array): Float32Array {
    const k = Number.isFinite(this.scale) && this.scale > 0 ? this.scale : 1;
    const vw = Number.isFinite(this.viewW) && this.viewW > 0 ? this.viewW : 1;
    const vh = Number.isFinite(this.viewH) && this.viewH > 0 ? this.viewH : 1;
    let cx = Number.isFinite(this.x) ? this.x : 0;
    let cy = Number.isFinite(this.y) ? this.y : 0;
    if (this.snap && !this.panMoving && k > 0) { cx = Math.round(cx * k) / k + ((vw & 1) ? 0.5 / k : 0); cy = Math.round(cy * k) / k + ((vh & 1) ? 0.5 / k : 0); }
    out[0] = cx; out[1] = cy; out[2] = (2 * k) / vw; out[3] = (-2 * k) / vh;
    return out;
  }
}
