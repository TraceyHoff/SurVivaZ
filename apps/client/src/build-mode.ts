import { buildFailText } from "./build-hud.js";
/**
 * Client build mode: the Build panel's "Place" starts it; it pushes the input "Building" context so the Build.* bindings
 * apply on every device, and every frame turns the aim into `preview` via @engine/gameplay buildPreviewFor
 * (snap + reach clamp + validatePlacement). The Renderer draws the ghost from `buildPreview`.
 *
 * ADR-136 (building on every platform):
 *  - keyboard+mouse: cursor aims; LMB place, RMB / R / Q rotate, wheel piece, Shift+wheel tier, PgUp/PgDn floor,
 *    H repair / U upgrade / X demolish (press twice) on the targeted piece, Esc cancel.
 *  - gamepad: right stick moves a free build cursor (relative to the player, clamped to reach, follows the player);
 *    A / RT place, RB / LB rotate, D-pad left/right piece, up/down tier, LT + up/down floor, tap X repair,
 *    tap Y upgrade, hold X demolish, B cancel.
 *  - touch: tap the world to position the ghost, drag to adjust (lifted above the finger), Confirm places;
 *    the compact HUD carries floor ▲▼ and the contextual Repair / Upgrade / Demolish buttons.
 *  - a placed piece under the aim is the `target`; `context` lists its labelled actions (shown only when targeted).
 *
 * ADR-316 demolish mode (no ghost): ToggleDemolish (Delete / Backspace / pad LB+B / the build menu's and HUD's "Demolish" button) enters a
 * Building session without a piece: no hologram, the aimed (KBM / pad) or tapped (touch) piece gets the amber footprint
 * outline, the HUD shows its name, refund and a reason when it can't be demolished. KBM / pad confirm (LMB / A / X /
 * hold X) arms then demolishes; on touch a tap selects and the HUD's fixed Confirm button demolishes. Cancel exits.
 * ADR-318 move: Build.Move (F / hold Y / HUD "Move") lifts a fully repaired own piece into the normal hologram; confirm
 * sends one server-validated MoveCmd (same entity, state kept), Cancel puts it back (nothing was sent).
 */
import { BuildPiece, moveIntent, validateMove, snapPlacement, snapPointPreviews, validatePlacement, buildPreviewFor, fineEligible, FINE_ROT, FINE_ROT_STEPS, rotationSteps, buildView, demolishIntent, gameplayDefs, moveVector, pieceFootprintOutline, pieceTargetAt, placementTarget, placePreviewIntent, previewSlot, reclaimIntent, repairIntent, rotateStep, structures, upgradeIntent,
  type BuildPreview, type BuildSelection, type ItemCount, type MenuCtx, type MenuIntent, type PieceTarget, type PlacementAim, type SnapSegment } from "@engine/gameplay";
import { Transform, type Entity } from "@engine/core";
import { rotateScreenVec } from "@engine/input";

export type BuildDevice = "keyboardMouse" | "gamepad" | "touch";
export interface BuildModeInput { pressed(action: string): boolean; /** held state (ADR-222 confirm latch); optional for older fakes */ down?(action: string): boolean; push(context: string): void; pop(context?: string): void; vector?(action: string): readonly number[];
  /** ADR-253 camera view quarter: the pad cursor moves camera-relative (stick up = up on screen in every view). */ readonly viewQuarter?: number }
export interface BuildModeOptions {
  input: BuildModeInput;
  ctx(): MenuCtx | undefined;
  /** Current aim: AimResolver.resolve() (mode 1 world point, mode 0 direction incl. last move dir). */
  aim(): PlacementAim | undefined;
  send(i: MenuIntent): boolean;
  /** Active device class (defaults to keyboardMouse). */
  device?(): BuildDevice;
  now?(): number;
  /** Called on start/stop (e.g. swap the touch layout to the "building" one with the rotate button). */
  onActiveChange?(active: boolean): void;
  /** ToggleBuild while placing (pad LB+Y): back to the piece picker. */
  onPickPiece?(): void;
  /** ADR-315: a placement was sent (the ghost it confirmed): e.g. briefly show a new Claim Flag's border. */
  onPlaced?(p: BuildPreview): void;
  /** ADR-224: Cancel (B / Esc) after a menu-started placement goes back to the build menu (once Cancel is released). */
  onBack?(): void;
  /** ADR-171: road tool / sign placing from inside build mode (HUD 🛣 / 🪧, KBM T / N, pad LT+X / LT+Y). Build mode stops first. */
  tools?: { road(): void; sign(): void };
  /** ADR-824: build mode SFX callback (rotate / invalid ghost). */
  sound?(key: string): void;
}
export type BuildActionId = "repair" | "upgrade" | "demolish" | "reclaim" | "move";
export interface BuildContextAction { id: BuildActionId; label: string; hint: string; enabled: boolean; armed?: boolean;
  /** ADR-316: why a disabled Demolish / Move can't run ("Not your claim", "Repair it first"). */ why?: string }
export interface BuildContextView { target: PieceTarget; title: string; actions: BuildContextAction[];
  /** ADR-316/317: "Refund: 10 Wood, 4 Stone (100%)" (demolish mode / when targeted). */ refund: string }
/** Gamepad cursor speed (tiles/s at full stick). */
export const PAD_CURSOR_SPEED = 5;
/** ADR-228: per-frame placement queries rerun once the aim moved this many tiles or this long passed (inputs unchanged). */
export const REFRESH_STEP = 0.125, REFRESH_MAX_MS = 100;
export const DEMOLISH_CONFIRM_MS = 3000;
const HINTS: Record<BuildDevice, Record<BuildActionId, string>> = {
  keyboardMouse: { repair: "H", upgrade: "U", demolish: "X", reclaim: "C", move: "F" },
  gamepad: { repair: "X", upgrade: "Y", demolish: "hold X", reclaim: "", move: "hold Y" },
  touch: { repair: "", upgrade: "", demolish: "", reclaim: "", move: "" },
};
/** ADR-316 demolish mode: confirm key per device (LMB / A arm, again to confirm). */
const DEMOLISH_MODE_HINT: Record<BuildDevice, string> = { keyboardMouse: "Aim at a piece · click / X demolish · F move · Del / Esc exit", gamepad: "Aim at a piece · A / hold X demolish · hold Y move · B exit", touch: "Tap a piece to select it · ✓ / Demolish confirms" };
export const demolishModeHint = (d: BuildDevice): string => DEMOLISH_MODE_HINT[d];
const label = (k: string): string => k.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
/** ADR-813: identity of a ghost's snapped slot (position + rotation + level) for snap cycling. */
const snapSlotKey = (p: BuildPreview): string => `${p.x}|${p.y}|${p.fine ? FINE_ROT | p.rot : p.rot}|${p.level}`;

export class BuildMode {
  private sel: BuildSelection | undefined; rot = 0; level = 0;
  /** ADR-316: demolish mode (a Building session without a ghost; also the base a move returns to). */
  private editing = false;
  /** ADR-318: the piece being moved (its BuildSelection carries `moving`) and its target snapshot (outline stays on it). */
  private moveFrom: PieceTarget | undefined;
  /** Renderer contract: undefined when not placing. */
  preview: BuildPreview | undefined;
  /** Placed piece under the aim (drives the contextual menu). */
  target: PieceTarget | undefined;
  /** Gamepad cursor offset from the player (world tiles); touch point (world). */
  padOffset: { x: number; y: number } | undefined; touchPoint: { x: number; y: number } | undefined;
  private demolishArmedAt = -Infinity; private lastT: number | undefined;
  /** ADR-169: grid snap assist (Build.ToggleSnap: G / R3 / HUD "Snap" chip). On = an invalid aim snaps to the nearest valid
   * grid cell around it (facing aim + gamepad cursor; a pointed mouse cell / touch tap stays exact so a red ghost says why); off = the ghost sits exactly on the aimed cell, red when it can't be placed. */
  snap = true;
  /** ADR-171: leave build mode and open the road tool / place (or edit) a sign. */
  tool(id: "road" | "sign"): void { const t = this.o.tools; if (!t) return; this.stop(); if (id === "road") t.road(); else t.sign(); }
  get hasTools(): boolean { return !!this.o.tools; }
  /** ADR-174: 15° step (0..23) used while snap is off for pieces that may go off-grid (fineEligible). */
  fineRot = 0;
  /** Snap is off and the selected piece can be placed off-grid: 1/16-tile position, 15° rotation steps. */
  get freePlacing(): boolean { const c = this.o.ctx(); const def = this.sel && c ? gameplayDefs(c.world).pieces.get(this.sel.piece) : undefined; return !this.snap && !!def && fineEligible(def); }
  /** Rot sent with the preview / PlaceCmd (FINE_ROT | step when free placing). */
  get requestRot(): number { return this.freePlacing ? FINE_ROT | this.fineRot : this.rot; }
  toggleSnap(): void {
    const c = this.o.ctx(); const n = this.sel && c ? rotationSteps(c.world, this.sel.piece) : 16; // keep the heading across the switch
    if (this.snap) this.fineRot = Math.round((this.rot * FINE_ROT_STEPS) / n) % FINE_ROT_STEPS; else this.rot = Math.round((this.fineRot * n) / FINE_ROT_STEPS) % n;
    this.snap = !this.snap; this.toast = this.snap ? "Snap on" : "Snap off"; this.refresh(); }
  /** ADR-813: the cycled snap point the player picked on an anchor piece (slot key + anchor);
   * refresh() holds the ghost on it while the aim stays on that piece and clears it when the
   * anchor changes or the slot stops being offered (placed, occupied, rotated away). */
  private snapPick: { anchor: Entity; key: string } | undefined;
  /**
   * ADR-813: the snap button while the piece indicator is on a placed piece — cycle the ghost
   * through that piece's available snap points (gameplay's snapPointPreviews, the shared
   * placement code for keyboard, gamepad and touch), one press per point, wrapping. Returns
   * false when the press should fall through to the ADR-169 toggle: not placing, a move in
   * flight, the aim not on a piece, or the piece offering this selection no snap points.
   * Exactly one available point consumes the press and changes nothing (no toggle, no flicker).
   */
  cycleSnapPoint(): boolean {
    const c = this.o.ctx(); if (!c || !this.sel || this.moveFrom) return false;
    this.refresh();
    const anchor = this.target?.entity; if (anchor === undefined) return false;
    const opts = snapPointPreviews(c.world, c.player, { ...this.sel, autoRot: this.rotLockAt === undefined }, this.requestRot, anchor, this.level);
    if (!opts.length) return false;
    if (opts.length === 1) return true;
    const cur = this.snapPick && this.snapPick.anchor === anchor ? this.snapPick.key : this.preview ? snapSlotKey(this.preview) : "";
    const i = opts.findIndex((p) => snapSlotKey(p) === cur);
    const next = opts[(i + 1) % opts.length]!;
    this.snapPick = { anchor, key: snapSlotKey(next) };
    this.toast = `Snap ${((i + 1) % opts.length) + 1} of ${opts.length}`;
    this.refresh();
    return true;
  }
  /** The snap button on every device (Build.ToggleSnap, the HUD Snap chip): cycle snap points
   * when the indicator is on a piece; toggle snap assist otherwise (ADR-169, unchanged). */
  pressSnap(): void { if (!this.cycleSnapPoint()) this.toggleSnap(); }
  /** Last action feedback for the HUD ("Repaired", "Press X again to demolish", ...). */
  toast = "";
  constructor(private readonly o: BuildModeOptions) {}
  get active(): boolean { return this.sel !== undefined || this.editing; }
  /** ADR-316: demolish mode with no ghost (not placing, not moving). */
  get demolishMode(): boolean { return this.editing && !this.sel; }
  /** ADR-318: the entity currently lifted for a move. */
  get moving(): Entity | undefined { return this.moveFrom?.entity; }
  get selection(): BuildSelection | undefined { return this.sel; }
  private now(): number { return this.o.now?.() ?? (typeof performance !== "undefined" ? performance.now() : Date.now()); }
  private device(): BuildDevice { return this.o.device?.() ?? "keyboardMouse"; }
  /** ADR-222: true until Build.PlaceConfirm has been observed up after start(). */
  private confirmLatch = false;
  get awaitingRelease(): boolean { return this.confirmLatch; }
  private fromMenu = false; private pendingBack = false;
  start(sel: BuildSelection, opts?: { fromMenu?: boolean }): void {
    const was = this.active; this.editing = false; this.moveFrom = undefined; const previousPiece = this.sel?.piece; this.sel = { ...sel };
    if (was && previousPiece !== sel.piece) { this.rot = 0; this.fineRot = 0; this.rotLockAt = undefined; this.disarm(); this.toast = ""; }
    this.fromMenu = !!opts?.fromMenu; this.pendingBack = false;
    // ADR-222: the press that chose the piece (pad A / Enter / click on a menu tile) must never also place it. Placement
    // only confirms after PlaceConfirm has been seen released at least one frame after entering build mode.
    this.confirmLatch = true;
    if (!was) { this.rotLockAt = undefined; this.rot = 0; this.fineRot = 0; this.level = 0; this.padOffset = undefined; this.touchPoint = undefined; this.disarm(); this.o.input.push("Building"); this.o.onActiveChange?.(true); }
    this.refresh();
  }
  /** Update an active picker selection without exiting Building or losing its cursor/floor. */
  select(sel: BuildSelection): void {
    if (!this.active) return;
    this.start(sel, { fromMenu: this.fromMenu });
  }
  /**
   * ADR-316: enter demolish mode without a hologram (from normal play, the build menu, or while placing). The entering
   * press is latched like start() so it never also confirms.
   */
  startDemolish(): void {
    const was = this.active; this.sel = undefined; this.moveFrom = undefined; this.preview = undefined; this.editing = true;
    this.fromMenu = false; this.pendingBack = false; this.confirmLatch = true; this.disarm(); this.toast = this.device() === "touch" ? "" : DEMOLISH_MODE_HINT[this.device()];
    if (this.device() === "touch") { this.touchPoint = undefined; this.target = undefined; }
    if (!was) { this.level = 0; this.padOffset = undefined; this.touchPoint = undefined; this.target = undefined; this.o.input.push("Building"); this.o.onActiveChange?.(true); }
    this.refresh();
  }
  /** ADR-316 touch: a tap selects the piece under the finger (empty ground clears the selection). */
  selectAt(p: { x: number; y: number } | undefined): void { if (!this.demolishMode) return; this.touchPoint = p; this.disarm(); this.refresh(); }
  /** ADR-318: lift the targeted piece into the normal hologram (refusals toast their reason; nothing is sent until confirm). */
  startMove(): boolean {
    this.refresh(); const t = this.target; const c = this.o.ctx(); if (!t || !c || this.moveFrom) return false;
    if (t.moveReason) { this.toast = buildFailText(t.moveReason); return false; }
    this.editing = true; this.moveFrom = t; this.snapPick = undefined; this.disarm(); this.confirmLatch = true; this.rotLockAt = { x: NaN, y: NaN }; this.level = t.level;
    if (t.rot >= FINE_ROT) { this.snap = false; this.fineRot = t.rot & ~FINE_ROT; } else this.rot = t.rot;
    if (this.device() === "touch") { const tr = c.world.get(t.entity, Transform); if (tr) this.touchPoint = { x: tr.x, y: tr.y }; }
    this.sel = { piece: t.piece, tier: t.tier, variant: t.variant, paint: t.paint, moving: t.entity };
    this.toast = `Moving ${label(t.pieceKey)}: place it, or cancel to put it back`; this.refresh(); return true;
  }
  /** ADR-318: cancel a move: the piece never left (nothing was sent), back to demolish mode. */
  cancelMove(): void { if (!this.moveFrom) return; this.sel = undefined; this.preview = undefined; this.moveFrom = undefined; this.toast = "Move cancelled"; this.refresh(); }
  stop(): void { if (!this.active) return; this.editing = false; this.moveFrom = undefined; this.sel = undefined; this.preview = undefined; this.target = undefined; this.snapPick = undefined; this.touchPoint = undefined; this.padOffset = undefined; this.disarm(); this.o.input.pop("Building"); this.o.onActiveChange?.(false); }
  rotate(dir: 1 | -1): void { const c = this.o.ctx(); if (!this.sel || !c) return; if (this.freePlacing) { this.fineRot = (this.fineRot + dir + FINE_ROT_STEPS) % FINE_ROT_STEPS; this.o.sound?.("build.rotate"); this.refresh(); return; } // ADR-211: step from the rotation shown (a corner may have auto-fitted it); RB then overrides auto-fit at this junction
    const shown = this.preview?.request.rot; if (this.preview?.magnet !== undefined && shown !== undefined && shown < FINE_ROT) this.rot = shown;
    this.rot = rotateStep(c.world, this.sel.piece, this.rot, dir); this.o.sound?.("build.rotate"); this.rotLockAt = this.preview ? { x: Math.round(this.preview.x), y: Math.round(this.preview.y) } : { x: NaN, y: NaN }; this.refresh(); }
  /** ADR-211: junction where the player last rotated by hand (corner auto-fit off there; moving to another junction re-enables it). */
  private rotLockAt: { x: number; y: number } | undefined;
  setLevel(dir: 1 | -1): void { const c = this.o.ctx(); if (!this.active || !c) return; const max = gameplayDefs(c.world).building.maxLevel; this.level = Math.max(0, Math.min(max, this.level + dir)); this.disarm(); this.refresh(); }
  /** Cycle the piece (all pieces, catalog order) keeping tier when the new piece has it. */
  cyclePiece(dir: 1 | -1): void {
    const c = this.o.ctx(); if (!this.sel || !c || this.moveFrom) return; const all = buildView(c); if (!all.length) return;
    const i = all.findIndex((p) => p.id === this.sel!.piece); const next = all[(((i + dir) % all.length) + all.length) % all.length]!;
    const tier = next.tiers.some((t) => t.tier === this.sel!.tier) ? this.sel.tier : next.tiers[0]!.tier;
    this.sel = { piece: next.id, tier, variant: 0, paint: this.sel.paint }; this.rot = 0; this.rotLockAt = undefined; this.fineRot = 0; this.refresh();
  }
  cycleTier(dir: 1 | -1): void {
    const c = this.o.ctx(); if (!this.sel || !c || this.moveFrom) return; const p = buildView(c).find((x) => x.id === this.sel!.piece); if (!p || p.tiers.length < 2) return;
    const i = p.tiers.findIndex((t) => t.tier === this.sel!.tier); this.sel = { ...this.sel, tier: p.tiers[Math.max(0, Math.min(p.tiers.length - 1, i + dir))]!.tier }; this.refresh();
  }
  /** Touch: world point under the finger (tap positions, drag adjusts). */
  setTouchPoint(p: { x: number; y: number } | undefined): void { this.touchPoint = p; this.disarm(); this.refresh(); }
  /** Place at the current preview; false when invalid / not sent. */
  place(): boolean {
    // Confirm the model the ghost was drawn from. HUD clicks, stick release and camera
    // movement must not resolve a different aim inside confirmation.
    const p = this.preview, c = this.o.ctx(); if (!p || !c) { this.toast = "Choose a build location"; return false; }
    const mv = this.moveFrom;
    // ADR-347: re-validate the slot the hologram shows (the snapped ghost), not the raw aim it was derived
    // from — magnet / assist / bump / corner auto-fit move the ghost off the request, so judging the request
    // could refuse a green ghost or confirm a different slot.
    const slot = previewSlot(p);
    const sn = mv ? undefined : snapPlacement(c.world, { piece: p.piece, tier: p.tier, variant: p.variant, level: p.level, ...slot });
    const reason = mv ? (c.world.isAlive(mv.entity) ? validateMove(c.world, c.player, mv.entity, { ...slot, level: p.level }) : 1)
      : typeof sn === "number" ? sn : validatePlacement(c.world, c.player, sn!);
    p.reason = reason; p.valid = reason === 0;
    if (reason) { this.toast = buildFailText(reason); this.o.sound?.("build.ghost_invalid"); return false; }
    if (mv) { // ADR-318: one atomic command; back to demolish mode either way (the server re-validates and fails cleanly)
      const sent = this.o.send(moveIntent(mv.entity, p)); this.toast = sent ? `Moving ${label(mv.pieceKey)}…` : "Not connected";
      this.sel = undefined; this.preview = undefined; this.moveFrom = undefined; this.confirmLatch = true; this.target = undefined; if (this.device() === "touch") this.touchPoint = undefined; this.refresh(); return sent;
    }
    const sent = this.o.send(placePreviewIntent(p)); this.toast = sent ? "Building…" : "Not connected"; if (sent) this.o.onPlaced?.(p); return sent;
  }
  private disarm(): void { this.demolishArmedAt = -Infinity; }
  get demolishArmed(): boolean { return this.now() - this.demolishArmedAt < DEMOLISH_CONFIRM_MS; }
  /** Contextual Repair / Upgrade / Demolish on the targeted piece. Demolish needs a second press unless `confirmed`. */
  act(id: BuildActionId, confirmed = false): boolean {
    this.refresh(); const t = this.target; if (!t) return false;
    if (id === "move") return this.startMove();
    if (id === "repair") {
      if (t.hp >= t.maxHp) { this.toast = "Nothing to repair"; return false; }
      if (!t.onClaim) { this.toast = "Place a Claim Flag first"; return false; }
      if (!t.repairUnlocked) { this.toast = "Locked: learn it in the skill tree"; return false; }
      if (!t.canAfford.repair) { this.toast = "Can't afford repair"; return false; }
      this.toast = "Repairing…"; return this.o.send(repairIntent(t.entity));
    }
    if (id === "upgrade") { if (!t.canUpgrade || t.nextTier === undefined) { this.toast = !t.onClaim ? "Place a Claim Flag first" : "Already top tier"; return false; } if (!t.canAfford.upgrade) { this.toast = `Need materials for ${label(t.nextTierKey!)}`; return false; } this.toast = `Upgrading to ${label(t.nextTierKey!)}…`; return this.o.send(upgradeIntent(t.entity, t.nextTier)); }
    if (id === "reclaim") { if (!t.canReclaim) { this.toast = t.onClaim ? "Nothing to reclaim" : "Place a Claim Flag first"; return false; } this.toast = "Reclaiming…"; return this.o.send(reclaimIntent(t.entity)); }
    const name = label(t.pieceKey);
    const verb = t.pickup ? "Pick up" : "Demolish"; // ADR-250: pickup pieces (basic_storage_box) refund in full
    if (t.demolishReason) { this.disarm(); this.toast = buildFailText(t.demolishReason); return false; } // ADR-317: the server refuses too
    if (!confirmed && !this.demolishArmed) { this.demolishArmedAt = this.now(); this.toast = `${verb} ${name}? Press again to confirm`; return false; }
    this.disarm(); this.toast = t.pickup ? `Picking up ${name}…` : `Demolishing ${name}…`; return this.o.send(demolishIntent(t.entity));
  }
  /** World-tile outline of the aimed piece so the HUD can show exactly what Demolish / Repair / Upgrade will hit. */
  get targetOutline(): { segments: SnapSegment[]; z: number } | undefined {
    const c = this.o.ctx(); const t = this.moveFrom ?? this.target; return c && t && c.world.isAlive(t.entity) ? pieceFootprintOutline(c.world, t.entity) : undefined;
  }
  get context(): BuildContextView | undefined {
    const t = this.target; if (!t) return undefined; const h = HINTS[this.device()]; const armed = this.demolishArmed;
    const name = label(t.pieceKey); const hp = Math.round((100 * t.hp) / Math.max(1, t.maxHp));
    const title = armed ? `${t.pickup ? "Pick up" : "Demolish"} ${name}? · ${label(t.tierKey)} · ${hp}%` : `${name} · ${label(t.tierKey)} · ${hp}%`;
    const c = this.o.ctx(); const names = (l: readonly ItemCount[]): string => l.map((i) => `${i.count} ${c ? (gameplayDefs(c.world).items.get(i.item)?.name ?? "?") : "?"}`).join(", ");
    const refund = t.demolishReason ? "" : t.refund.length ? `Refund: ${names(t.refund)} (${t.refundFull ? "100%" : "50%"})` : "Refund: nothing";
    const dWhy = t.demolishReason ? buildFailText(t.demolishReason) : undefined, mWhy = t.moveReason ? buildFailText(t.moveReason) : undefined;
    return { target: t, title, refund, actions: [
      { id: "repair", label: "Repair", hint: h.repair, enabled: t.canRepair && t.canAfford.repair },
      { id: "upgrade", label: t.nextTierKey ? `Upgrade → ${label(t.nextTierKey)}` : "Upgrade", hint: h.upgrade, enabled: t.canUpgrade && t.canAfford.upgrade },
      ...(t.canReclaim ? [{ id: "reclaim" as const, label: "Reclaim", hint: h.reclaim, enabled: true }] : []),
      { id: "demolish", label: t.pickup ? (armed ? `Confirm pick up ${name}` : "Pick up") : armed ? `Confirm demolish ${name}` : "Demolish", hint: h.demolish, enabled: !t.demolishReason, armed, ...(dWhy ? { why: dWhy } : {}) },
      { id: "move", label: "Move", hint: h.move, enabled: !t.moveReason, ...(mWhy ? { why: mWhy } : {}) },
    ] };
  }
  /** Aim actually used: touch point / gamepad cursor override the resolver's aim. */
  private aim(c: MenuCtx): PlacementAim | undefined {
    const dev = this.device(); const pt = c.world.get(c.player, Transform);
    if (dev === "touch" && this.touchPoint) return { mode: 1, ...this.touchPoint };
    if (dev === "gamepad" && this.padOffset && pt) return { mode: 1, x: pt.x + this.padOffset.x, y: pt.y + this.padOffset.y };
    return this.o.aim();
  }
  /** ADR-228: the last full refresh's inputs (everything but the aim point), aim and time, for the per-frame throttle. */
  private lastRefresh: { key: string; x: number; y: number; at: number } | undefined;
  /** ADR-228 bench/test counter: full (snap + validate + target) refreshes actually computed. */
  refreshes = 0;
  /**
   * `throttled` (the per-frame call only): skip the snap/validate/target queries while nothing but the aim changed and
   * the aim moved less than REFRESH_STEP tiles within REFRESH_MAX_MS since the last full pass; every explicit action
   * (place, rotate, level, tier, piece, snap toggle, target actions) still refreshes exactly. The view eases the ghost.
   */
  private refresh(throttled = false): void {
    const c = this.o.ctx(); if (!this.active || !c) { this.preview = undefined; this.target = undefined; this.lastRefresh = undefined; return; }
    const aim = this.aim(c);
    if (!this.sel) { // ADR-316 demolish mode: no ghost, only the target under the aim (touch: only a tapped piece)
      this.preview = undefined; this.lastRefresh = undefined;
      const prev = this.target?.entity; const ta = this.device() === "touch" && !this.touchPoint ? undefined : placementTarget(c.world, c.player, aim);
      this.target = ta ? pieceTargetAt(c.world, c.player, ta, this.level) : undefined; if (this.target?.entity !== prev) this.disarm(); return;
    }
    // ADR-169: off = never assist; on = the default (facing / pad-cursor aims snap, a pointed mouse / tap cell stays exact so a red ghost says why)
    const assist = !this.snap ? false : this.device() === "gamepad" ? true : undefined; // pad cursor is imprecise: snap it too
    const sel = { ...this.sel, autoRot: this.rotLockAt === undefined };
    { const pt = c.world.get(c.player, Transform); const s = this.sel; const now = this.now();
      const key = `${s.piece}|${s.tier}|${s.variant}|${s.paint}|${sel.autoRot ? 1 : 0}|${this.requestRot}|${this.level}|${assist}|${aim?.mode}|${pt?.x}|${pt?.y}|${c.world.tick}|${c.player}|${c.world.isRegistered(BuildPiece) ? structures(c.world).count : 0}`;
      const ax = aim?.x ?? NaN, ay = aim?.y ?? NaN; const L = this.lastRefresh;
      if (throttled && L && L.key === key && now - L.at < REFRESH_MAX_MS && Math.abs(ax - L.x) < REFRESH_STEP && Math.abs(ay - L.y) < REFRESH_STEP) return;
      this.lastRefresh = { key, x: ax, y: ay, at: now }; this.refreshes++; }
    this.preview = buildPreviewFor(c.world, c.player, sel, this.requestRot, aim, this.level, assist);
    if (this.rotLockAt && this.preview && (Math.round(this.preview.x) !== this.rotLockAt.x || Math.round(this.preview.y) !== this.rotLockAt.y)) {
      this.rotLockAt = undefined; this.preview = buildPreviewFor(c.world, c.player, { ...this.sel, autoRot: true }, this.requestRot, aim, this.level, assist);
    }
    if (this.moveFrom) { this.target = c.world.isAlive(this.moveFrom.entity) ? this.moveFrom : undefined; if (!this.target) { this.sel = undefined; this.moveFrom = undefined; this.preview = undefined; this.toast = "That piece is gone"; } return; }
    const at = placementTarget(c.world, c.player, aim);
    const prev = this.target?.entity; this.target = pieceTargetAt(c.world, c.player, at, this.level);
    if (this.target?.entity !== prev) this.disarm();
    // ADR-813: hold the ghost on the cycled snap point while the aim stays on its anchor piece.
    if (this.snapPick) {
      const anchor = this.target?.entity;
      if (anchor !== this.snapPick.anchor) this.snapPick = undefined;
      else {
        const opts = snapPointPreviews(c.world, c.player, { ...this.sel, autoRot: this.rotLockAt === undefined }, this.requestRot, anchor!, this.level);
        const hit = opts.find((p) => snapSlotKey(p) === this.snapPick!.key);
        if (hit) this.preview = hit; else this.snapPick = undefined;
      }
    }
  }
  private padCursor(c: MenuCtx): void {
    const v = this.o.input.vector?.("Build.Nudge"); const t = this.now(); const dt = this.lastT === undefined ? 0 : Math.min(0.1, (t - this.lastT) / 1000); this.lastT = t;
    if (!v || Math.hypot(v[0] ?? 0, v[1] ?? 0) < 0.2) return;
    if (!this.padOffset) { const pt = c.world.get(c.player, Transform); const at = placementTarget(c.world, c.player, this.o.aim()); this.padOffset = pt && at ? { x: at.x - pt.x, y: at.y - pt.y } : { x: 0, y: 0 }; }
    const r = rotateScreenVec([v[0] ?? 0, v[1] ?? 0], this.o.input.viewQuarter ?? 0); const m = moveVector(0, { x: r[0], y: r[1] }); const reach = gameplayDefs(c.world).building.buildReach;
    let x = this.padOffset.x + m.dx * PAD_CURSOR_SPEED * dt, y = this.padOffset.y + m.dy * PAD_CURSOR_SPEED * dt; const d = Math.hypot(x, y); if (d > reach) { x *= reach / d; y *= reach / d; }
    this.padOffset = { x, y };
  }
  /** Per frame, after input.update(). */
  update(): void {
    // ADR-224: back to the menu only after Cancel is released (the same press must not also close the reopened menu)
    if (this.pendingBack && !this.active) { if (!(this.o.input.down?.("Build.Cancel") ?? false)) { this.pendingBack = false; this.o.onBack?.(); } return; }
    if (!this.active) return; const i = this.o.input; const c = this.o.ctx(); const dev = this.device();
    if (i.pressed("ToggleBuild") && this.o.onPickPiece) { this.o.onPickPiece(); return; }
    if (i.pressed("Build.Cancel")) { if (this.demolishArmed) { this.disarm(); this.toast = ""; return; } if (this.moveFrom) { this.cancelMove(); return; } const back = this.fromMenu && !!this.o.onBack; this.stop(); this.pendingBack = back; return; }
    if (i.pressed("Build.RoadTool")) { this.tool("road"); return; } if (i.pressed("Build.PlaceSign")) { this.tool("sign"); return; }
    // ADR-316: Delete / LB+B toggles: placing or moving -> demolish mode; demolish mode -> normal play
    if (i.pressed("ToggleDemolish")) { if (this.demolishMode) this.stop(); else this.startDemolish(); return; }
    if (i.pressed("Build.ToggleSnap")) this.pressSnap();
    if (c && dev === "gamepad") this.padCursor(c);
    if (!this.sel) { // ADR-316 demolish mode: floor, aim, contextual actions; confirm arms then demolishes (pad hold X confirms at once)
      const lv = i.pressed("Build.LevelUp") ? 1 : i.pressed("Build.LevelDown") ? -1 : 0; if (lv) this.setLevel(lv); else this.refresh(true);
      if (i.pressed("Build.Move")) this.startMove();
      else if (i.pressed("Build.RepairMode")) this.act("repair");
      else if (i.pressed("Build.UpgradeMode")) this.act("upgrade");
      else if (i.pressed("Build.DemolishMode")) this.act("demolish", dev === "gamepad");
      else if (i.pressed("Build.PlaceConfirm") && !this.confirmLatch) this.act("demolish", dev === "touch"); // touch ✓ is the confirmation tap
      if (this.confirmLatch && !(i.down?.("Build.PlaceConfirm") ?? i.pressed("Build.PlaceConfirm"))) this.confirmLatch = false;
      return;
    }
    // LevelUp/Down win over TierNext/Prev (pad: LT + D-pad up/down shares the D-pad with tier).
    const lvl = i.pressed("Build.LevelUp") ? 1 : i.pressed("Build.LevelDown") ? -1 : 0;
    if (lvl) this.setLevel(lvl);
    else if (i.pressed("Build.TierNext")) this.cycleTier(1); else if (i.pressed("Build.TierPrev")) this.cycleTier(-1);
    else if (i.pressed("Build.PieceNext")) this.cyclePiece(1); else if (i.pressed("Build.PiecePrev")) this.cyclePiece(-1);
    if (i.pressed("Build.RotateCW")) this.rotate(1); else if (i.pressed("Build.RotateCCW")) this.rotate(-1); else if (!(i.pressed("Build.PlaceConfirm") && !this.confirmLatch)) this.refresh(true);
    if (this.moveFrom) { if (i.pressed("Build.PlaceConfirm") && !this.confirmLatch) this.place(); } // moving: only place / rotate / cancel
    else if (i.pressed("Build.Move")) this.startMove();
    else if (i.pressed("Build.RepairMode")) this.act("repair");
    else if (i.pressed("Build.UpgradeMode")) this.act("upgrade");
    else if (i.pressed("Build.DemolishMode")) this.act("demolish", dev === "gamepad"); // pad: the 500ms hold is the confirmation
    else if (i.pressed("Build.PlaceConfirm") && !this.confirmLatch) this.place();
    if (this.confirmLatch && !(i.down?.("Build.PlaceConfirm") ?? i.pressed("Build.PlaceConfirm"))) this.confirmLatch = false;
  }
}
