import { cachedViewportSize, isDocumentHidden } from "./viewport-size.js";
import { timedOverlay } from "./overlay-phase.js"; // ADR-906
/**
 * ADR-609: a status icon floats over every generator and battery in view — a lightning bolt in the
 * ADR-212 disc (dark disc, gold ring) while the piece is powered, grey with a slash while it is off,
 * idle or empty — so the state of the power base reads at a glance without opening a window.
 * One overlay canvas in the ADR-161 loot-label pattern: no DOM nodes per icon, redrawn per frame
 * only while at least one icon is on screen. Scope is generators (every power source) and
 * batteries only; pylons and consumers do not get icons.
 */
import { Transform, type Entity, type World } from "@engine/core";
import { BuildPiece, Dead, gameplayDefs, LOOT_LABEL, Power, POWER } from "@engine/gameplay";
import { worldToScreen } from "@engine/world";
import { camIso, type CameraLike } from "./world-tools.js";

export type PowerIconState = "on" | "off";

/** Pure: the icon a piece shows — "on" (powered), "off" (unpowered), or undefined when the piece
 *  is not a generator / battery. A source is powered while it is switched on and producing; a
 *  battery while it is connected and either working or holding charge. */
export function powerIconState(w: World, e: Entity): PowerIconState | undefined {
  if (!w.isRegistered(Power) || !w.has(e, Power) || !w.isRegistered(BuildPiece) || !w.has(e, BuildPiece)) return undefined;
  const key = gameplayDefs(w).pieces.get(w.getField(e, BuildPiece, "type") ?? 0)?.key ?? "";
  const spec = POWER.pieces[key];
  if (!spec || (spec.role !== "source" && spec.role !== "battery")) return undefined;
  const p = w.get(e, Power)!;
  if (!p.on) return "off";
  if (spec.role === "battery") return p.active || p.level > 0 ? "on" : "off";
  return p.active ? "on" : "off";
}

export interface PowerIconPoint { key: Entity; gx: number; gy: number; state: PowerIconState; dist: number }

/** Pure: icon points (css px) for the generators / batteries within label range of the player. */
export function powerIconPoints(w: World, p: Entity, cam: CameraLike): PowerIconPoint[] {
  if (!w.isRegistered(Power) || !w.isRegistered(BuildPiece)) return [];
  const me = w.get(p, Transform); if (!me) return [];
  const z = cam.drawZoom;
  const hw = cam.viewW / cam.dpr / 2, hh = cam.viewH / cam.dpr / 2;
  const lift = 56 * Math.max(0.7, Math.min(1.6, z));
  const out: PowerIconPoint[] = [];
  const deadReg = w.isRegistered(Dead);
  for (const e of w.query([Power, BuildPiece, Transform])) {
    if (deadReg && w.has(e, Dead)) continue;
    const state = powerIconState(w, e); if (state === undefined) continue;
    const t = w.get(e, Transform)!;
    const dist = Math.hypot(t.x - me.x, t.y - me.y); if (dist > LOOT_LABEL.range) continue;
    const g = worldToScreen(t.x, t.y, t.z ?? 0, camIso(cam));
    const gx = (g.sx - cam.x) * z + hw, gy = (g.sy - cam.y) * z + hh;
    if (gx < -40 || gy < -40 || gx > hw * 2 + 40 || gy > hh * 2 + 40) continue;
    out.push({ key: e, gx, gy: gy - lift, state, dist });
  }
  out.sort((a, b) => a.dist - b.dist);
  return out;
}

/** The bolt glyph inside a disc of radius r centred at (x, y), in css px. */
export function drawPowerIcon(g: CanvasRenderingContext2D, x: number, y: number, state: PowerIconState): void {
  const r = 10;
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
  g.fillStyle = "rgba(20,16,12,.78)"; g.fill();
  g.lineWidth = 1.5; g.strokeStyle = state === "on" ? "#F2D27E" : "#8A8378"; g.stroke();
  g.beginPath(); // lightning bolt, hand-tuned polygon in disc units
  const pts: [number, number][] = [[1.6, -6.4], [-3.4, 0.8], [-0.4, 0.8], [-1.6, 6.4], [3.4, -0.8], [0.4, -0.8]];
  pts.forEach(([px, py], i) => (i ? g.lineTo(x + px, y + py) : g.moveTo(x + px, y + py)));
  g.closePath(); g.fillStyle = state === "on" ? "#FFD23E" : "#9A958A"; g.fill();
  if (state === "off") {
    g.beginPath(); g.moveTo(x - 6, y + 6); g.lineTo(x + 6, y - 6);
    g.lineWidth = 2; g.strokeStyle = "#C4553B"; g.stroke();
  }
}

export interface PowerIconDeps {
  world(): World; player(): Entity | undefined; camera(): CameraLike | undefined; hidden(): boolean;
}

export function mountPowerIcons(root: HTMLElement, d: PowerIconDeps): { destroy(): void } {
  const cv = document.createElement("canvas"); cv.id = "power-icons";
  cv.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:4"; root.append(cv);
  let raf = 0; let drewLast = false; let lastCount = -1;
  const tick = timedOverlay("power-icons", (): void => {
    raf = requestAnimationFrame(tick);
    if (isDocumentHidden()) return;
    try {
      const w = d.world(); const p = d.player(); const cam = d.camera();
      const pts = p === undefined || !cam || d.hidden() ? [] : powerIconPoints(w, p, cam);
      if (pts.length !== lastCount) { lastCount = pts.length; cv.dataset["count"] = String(pts.length); }
      if (!pts.length && !drewLast) return; // idle: zero canvas work
      const { w: W, h: H, dpr } = cachedViewportSize(root, 3);
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
      const g = cv.getContext("2d"); if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
      for (const q of pts) drawPowerIcon(g, q.gx, q.gy, q.state);
      drewLast = pts.length > 0;
    } catch { /* the overlay must never break a frame */ }
  });
  raf = requestAnimationFrame(tick);
  return { destroy: () => { cancelAnimationFrame(raf); cv.remove(); } };
}
