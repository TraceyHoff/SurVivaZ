import { cachedViewportSize, isDocumentHidden } from "./viewport-size.js";
import { timedOverlay } from "./overlay-phase.js"; // ADR-906
/**
 * ADR-776: the target-lock chevron — a bobbing marker over the creature your attacks are locked
 * onto. Built like the name tags (ADR-173): one 2D overlay canvas (#target-marker, pointer-events
 * none), redrawn only while a mark is on screen, working over WebGL and the Canvas2D fallback
 * (same CameraLike, via debugCamera). The server scopes TargetMark to the locking player, so any
 * TargetMark this client can see is its own lock — no identity check is needed here.
 */
import { PrevTransform, Transform, lerp, type Entity, type World } from "@engine/core";
import { TargetMark } from "@engine/gameplay";
import { worldToScreen } from "@engine/world";
import { camIso, type CameraLike } from "./world-tools.js";

export const TARGET_MARK = { lift: 74, size: 15, color: "#FF5340", stroke: "#2A1408" } as const;
export interface TargetMarkPoint { e: Entity; x: number; y: number }

/** Pure: the screen point over every marked entity's head, interpolated like the sprites are. */
export function targetMarkPoints(w: World, cam: CameraLike, alpha = 1): TargetMarkPoint[] {
  if (!w.isRegistered(TargetMark)) return [];
  const z = cam.drawZoom; const hw = cam.viewW / cam.dpr / 2, hh = cam.viewH / cam.dpr / 2; const iso = camIso(cam);
  const out: TargetMarkPoint[] = [];
  for (const e of w.query([TargetMark, Transform])) {
    const t = w.get(e, Transform)!; const pv = w.get(e, PrevTransform) ?? t;
    const x = lerp(pv.x, t.x, alpha), y = lerp(pv.y, t.y, alpha);
    const g = worldToScreen(x, y, t.z ?? 0, iso);
    const sx = (g.sx - cam.x) * z + hw, sy = (g.sy - cam.y) * z + hh - TARGET_MARK.lift * z;
    if (sx < -40 || sy < -40 || sx > hw * 2 + 40 || sy > hh * 2 + 40) continue;
    out.push({ e, x: sx, y: sy });
  }
  return out;
}

export interface TargetMarkerDeps { world(): World; camera(): CameraLike | undefined; hidden(): boolean; alpha(): number }
export function mountTargetMarker(root: HTMLElement, d: TargetMarkerDeps): { destroy(): void } {
  const cv = document.createElement("canvas"); cv.id = "target-marker"; cv.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:4"; root.append(cv);
  let raf = 0, drewLast = false;
  const tick = timedOverlay("target-marker", (): void => {
    raf = requestAnimationFrame(tick);
    if (isDocumentHidden()) return;
    try {
      const cam = d.camera();
      const pts = !cam || d.hidden() ? [] : targetMarkPoints(d.world(), cam, d.alpha());
      if (!pts.length && !drewLast) return;
      const { w: W, h: H, dpr } = cachedViewportSize(root, 3);
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = `${W}px`; cv.style.height = `${H}px`; }
      const g = cv.getContext("2d"); if (!g) return; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      drewLast = pts.length > 0; if (!drewLast) return;
      const bob = Math.sin(performance.now() / 280) * 3, s = TARGET_MARK.size;
      g.lineJoin = "round";
      for (const q of pts) {
        const y = q.y + bob;
        g.beginPath(); g.moveTo(q.x - s / 2, y - s / 2); g.lineTo(q.x + s / 2, y - s / 2); g.lineTo(q.x, y + s / 2); g.closePath();
        g.fillStyle = TARGET_MARK.color; g.fill();
        g.lineWidth = 2; g.strokeStyle = TARGET_MARK.stroke; g.stroke();
      }
    } catch { /* replica mid-swap */ }
  });
  raf = requestAnimationFrame(tick);
  return { destroy: () => { cancelAnimationFrame(raf); cv.remove(); } };
}
