/**
 * Visible touch controls: draws @engine/input VirtualControls geometry (joystick ring + knob, action buttons) as
 * click-through DOM inside the UI root, so the player can see where to press, in and out of fullscreen.
 * Hooks: `#touch-overlay`, `[data-touch=<element id>]` with `data-pressed`. Hidden while a modal is open.
 */
import type { ElementGeometry } from "@engine/input";
import { iconImg, iconUrl, isIconFile } from "./game-icons.js";
import { timedOverlay } from "./overlay-phase.js"; // ADR-907

/** Icon + short caption per control (ADR-133): every visible control says what it does. */
export const TOUCH_LABELS: Record<string, { icon: string; text: string }> = {
  attack: { icon: "ic_sword.png", text: "Hit" }, context: { icon: "ic_hand.png", text: "Use" }, boost: { icon: "»", text: "Boost" }, reload: { icon: "↻", text: "Reload" },
  confirm: { icon: "✓", text: "Place" }, cancel: { icon: "✕", text: "Cancel" }, rotate: { icon: "⟳", text: "Rotate" },
  engine: { icon: "ic_key.png", text: "Engine" }, lights: { icon: "ic_bulb.png", text: "Lights" }, // ADR-170: only in the driving layout
  secondary: { icon: "ic_shield.png", text: "Block" }, crouch: { icon: "⤓", text: "Crouch" }, carry: { icon: "⇪", text: "Carry" }, sleep: { icon: "☾", text: "Sleep" }, // ADR-244
  mount: { icon: "♞", text: "Mount" }, // ADR-319: contextual (near a rideable animal / riding)
  target: { icon: "⌖", text: "Target" }, // ADR-776: contextual (a hostile in reach or a lock held)
};
/** The icon node for a control: a custom icon <img> for icon files, a text span for typographic glyphs. */
const iconNode = (icon: string): HTMLElement => { if (isIconFile(icon)) return iconImg(icon, 22); const s = document.createElement("span"); s.textContent = icon; return s; };
/** Swap a control's icon in place (the live caption path); replaces the node when the kind changes (text glyph ↔ icon file). */
const setIcon = (node: ChildNode, icon: string): void => {
  const wantImg = isIconFile(icon);
  if (wantImg && !(node instanceof HTMLImageElement)) { node.replaceWith(iconNode(icon)); return; }
  if (!wantImg && node instanceof HTMLImageElement) { node.replaceWith(iconNode(icon)); return; }
  if (node instanceof HTMLImageElement) { const u = iconUrl(icon); if (node.src !== u) node.src = u; }
  else node.textContent = icon;
};
/** ADR-244 touch context: which contextual stance buttons apply now and their live captions. */
export interface TouchCtx { reload: boolean; carry?: boolean; carrying?: boolean; sleep?: boolean; sleeping?: boolean; aim?: boolean; /** ADR-319 */ mount?: boolean; riding?: boolean; /** ADR-776 */ target?: boolean }
/** Live caption for a control (Carry↔Drop, Sleep↔Wake, Block↔Aim); falls back to TOUCH_LABELS. */
export function touchLabel(id: string, ctx: TouchCtx): { icon: string; text: string } | undefined {
  if (id === "carry" && ctx.carrying) return { icon: "⇩", text: "Drop" };
  if (id === "sleep" && ctx.sleeping) return { icon: "ic_sun.png", text: "Wake" };
  if (id === "secondary" && ctx.aim) return { icon: "◎", text: "Aim" };
  return TOUCH_LABELS[id];
}
const BG = (g: ElementGeometry): string => g.pressed ? "rgba(255,212,90,.45)" : `rgba(20,16,12,${g.kind === "joystick" ? ".12" : ".28"})`;
interface ControlState {
  visible: boolean; x: number; y: number; r: number; pressed: boolean;
  labelText: string; labelIcon: string;
  kvis: boolean; kx: number; ky: number;
}
export function mountTouchOverlay(root: HTMLElement, geometry: () => ElementGeometry[], hidden: () => boolean = () => false, label: (id: string) => { icon: string; text: string } | undefined = (id) => TOUCH_LABELS[id]): { destroy(): void; draw(): void } {
  const layer = document.createElement("div"); layer.id = "touch-overlay";
  layer.style.cssText = "position:absolute;inset:0;z-index:4;pointer-events:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none";
  const els = new Map<string, HTMLDivElement>(); const knobs = new Map<string, HTMLDivElement>();
  const cache = new Map<string, ControlState>();
  const live = new Set<string>();
  let layerHidden: boolean | undefined;
  root.append(layer);
  const draw = (): void => {
    const isHidden = hidden();
    if (isHidden !== layerHidden) { layerHidden = isHidden; layer.style.display = isHidden ? "none" : ""; }
    if (isHidden) return;
    const geo = geometry(); live.clear();
    for (let gi = 0; gi < geo.length; gi++) live.add(geo[gi]!.id);
    for (const [id, d] of els) {
      if (!live.has(id)) {
        const st = cache.get(id);
        if (!st || st.visible) {
          d.style.display = "none";
          if (st) st.visible = false;
        }
        const k = knobs.get(id);
        if (k && (!st || st.kvis)) {
          k.style.display = "none";
          if (st) st.kvis = false;
        }
      }
    }
    for (let gi = 0; gi < geo.length; gi++) {
      const g = geo[gi]!;
      let d = els.get(g.id);
      let st = cache.get(g.id);
      if (!d || !st) {
        d = document.createElement("div"); d.dataset["touch"] = g.id;
        d.style.cssText = "position:absolute;left:0;top:0;border-radius:50%;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1;color:#FFFAF0;font:700 17px system-ui,sans-serif;text-shadow:0 1px 2px #000;border:2px solid rgba(255,250,240,.45);opacity:.85;will-change:transform";
        const lab = label(g.id); if (lab) { const i = iconNode(lab.icon); const t = document.createElement("span"); t.textContent = lab.text; t.style.cssText = "font:600 9px system-ui,sans-serif;margin-top:1px"; d.append(i, t); d.setAttribute("aria-label", lab.text); } layer.append(d); els.set(g.id, d);
        if (g.kind === "joystick") { const k = document.createElement("div"); k.style.cssText = "position:absolute;left:0;top:0;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgba(255,250,240,.6);will-change:transform"; layer.append(k); knobs.set(g.id, k); }
        st = { visible: true, x: NaN, y: NaN, r: NaN, pressed: !g.pressed, labelText: lab?.text ?? "", labelIcon: lab?.icon ?? "", kvis: true, kx: NaN, ky: NaN };
        cache.set(g.id, st);
      }
      if (st.visible !== g.visible) { st.visible = g.visible; d.style.display = g.visible ? "flex" : "none"; }
      const cur = label(g.id);
      if (cur && d.childNodes.length >= 2 && (st.labelText !== cur.text || st.labelIcon !== cur.icon)) {
        st.labelText = cur.text; st.labelIcon = cur.icon;
        setIcon(d.firstChild!, cur.icon); d.lastChild!.textContent = cur.text; d.setAttribute("aria-label", cur.text);
      }
      const x = g.x - g.r, y = g.y - g.r;
      const posDirty = st.x !== x || st.y !== y;
      const pressDirty = st.pressed !== g.pressed;
      if (st.r !== g.r) { st.r = g.r; const sz = `${g.r * 2}px`; d.style.width = sz; d.style.height = sz; }
      if (posDirty || pressDirty) {
        st.x = x; st.y = y;
        const scale = g.pressed && g.kind === "button" ? " scale(0.93)" : "";
        d.style.transform = `translate3d(${x}px,${y}px,0)${scale}`;
      }
      if (pressDirty) { st.pressed = g.pressed; d.dataset["pressed"] = String(g.pressed); d.style.background = BG(g); }
      const k = knobs.get(g.id);
      if (k) {
        const kvis = !!g.knob;
        if (st.kvis !== kvis) { st.kvis = kvis; k.style.display = kvis ? "" : "none"; }
        if (g.knob && (st.kx !== g.knob.x || st.ky !== g.knob.y)) {
          st.kx = g.knob.x; st.ky = g.knob.y;
          k.style.transform = `translate3d(${g.knob.x}px,${g.knob.y}px,0)`;
        }
      }
    }
  };
  let raf = 0; const loop = timedOverlay("touch-overlay", (): void => { draw(); raf = requestAnimationFrame(loop); }); raf = requestAnimationFrame(loop);
  return { draw, destroy: () => { cancelAnimationFrame(raf); layer.remove(); } };
}

/** Context-gated control ids (ADR-133): shown only while their context holds. */
export function syncTouchHidden(hidden: Set<string>, ctx: TouchCtx): void {
  const show = (id: string, on: boolean): void => { if (on) hidden.delete(id); else hidden.add(id); };
  show("reload", ctx.reload);
  show("carry", !!(ctx.carry || ctx.carrying)); show("sleep", !!(ctx.sleep || ctx.sleeping)); // ADR-244: contextual, minimal
  show("mount", !!(ctx.mount || ctx.riding)); // ADR-319
  show("target", !!ctx.target); // ADR-776
}
