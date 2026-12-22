/**
 * ADR-851: the main-menu Characters screen — the roster list. Each character shows a small
 * static preview (the ADR-114 Canvas2D paper-doll, CharacterPreview2D; the palette sketch
 * when no art registry is loaded), its name, and Select / Edit / Delete actions, plus
 * New character. Create/Edit open the existing creator in roster mode (confirmLabel
 * "Save character" / "Save changes") — the creator is parameterized, never forked.
 * Delete is a two-step inline confirm. Input parity with the creator and boot menu:
 * touch / mouse, keyboard (arrows, Enter, Esc = Back) and gamepad (D-pad / stick, A, B).
 * The screen is an overlay above the boot menu (same z layer as the creator); closing it
 * returns to whichever menu screen opened it.
 */
import { navPad, PadEdges, padKeyEdge, traceAction, type PadControl } from "./pad-input.js";
import { markNavFocus } from "./back-history.js";
import { CharacterPreview2D, coreAppearanceBinding, parseCharArt, withCharArt } from "@engine/render";
import type { CosmeticCatalogLike } from "@engine/core";
import { drawPreview, showCharacterCreator, type CreatorPreviewSource, type StoredCharacter } from "./character-creator.js";
import { ROSTER_CAP, addToRoster, formatPlayTime, loadRoster, removeFromRoster, selectRosterCharacter, selectedRosterId, updateRosterCharacter, type RosterCharacter } from "./character-roster.js";

type RosterStoreArg = Parameters<typeof loadRoster>[0];
export interface RosterScreenOptions {
  root: HTMLElement;
  catalog: CosmeticCatalogLike | undefined;
  /** Real sprite previews (the loaded art registry + atlas sources), as the creator takes. */
  preview?: CreatorPreviewSource | undefined;
  /** ADR-852: the cosmetics catalog when it lands after the screen has opened (at menu time
   * the renderer build is deferred, ADR-761, so the catalog may not exist yet). Rows gain
   * sketch previews when it lands; the creator waits for it (with a visible loading note)
   * if the player asks first. Settles to undefined when the art never lands. */
  catalogReady?: Promise<CosmeticCatalogLike | undefined> | undefined;
  /** ADR-852: the sprite-preview source when the renderer lands; upgrades row previews
   * from the sketch to the real paper-doll. Settles to undefined if it never lands. */
  previewReady?: Promise<CreatorPreviewSource | undefined> | undefined;
  artBase?: string | undefined;
  /** ADR-851: open straight into the creator editing this roster id (in-game Edit character). */
  editId?: string | undefined;
  /** Gamepad poll (tests pass a stub); default navigator.getGamepads. */
  pads?: (() => readonly (Gamepad | null)[]) | undefined;
  /** Test hook: storage override for the roster functions. */
  store?: RosterStoreArg;
}

const ROW_W = 84, ROW_H = 108;
/** The creator's charArt read (ADR-240), duplicated so row previews bind the same art variant. */
const charArt = () => parseCharArt(new URLSearchParams(globalThis.location?.search ?? "").get("charArt"), (() => { try { return globalThis.localStorage?.getItem("charArt"); } catch { return null; } })());

/** One row's preview: Canvas2D paper-doll when art is available, else the palette sketch. */
function mountRowPreview(host: HTMLElement, o: Pick<RosterScreenOptions, "catalog" | "preview">, char: RosterCharacter): () => void {
  const doc = host.ownerDocument;
  const cat = o.catalog;
  if (o.preview && cat) {
    const cv = doc.createElement("canvas"); cv.dataset["role"] = "roster-preview"; cv.dataset["renderer"] = "canvas2d";
    cv.style.cssText = "border-radius:10px;display:block;image-rendering:pixelated";
    try {
      const binding = charArt() === "v1" ? coreAppearanceBinding(cat) : withCharArt(coreAppearanceBinding(cat), charArt(), o.preview.registry.ids.sprites);
      const pv = new CharacterPreview2D(cv, { registry: o.preview.registry, binding, appearance: char.appearance, sources: o.preview.sources, facing: 1 });
      const dpr = Math.min(3, doc.defaultView?.devicePixelRatio || 1);
      pv.resize(ROW_W, ROW_H, dpr); host.append(cv);
      void pv.setAppearance(char.appearance).then(() => pv.renderNow(0)).catch(() => undefined);
      return () => { pv.dispose(); cv.remove(); };
    } catch { cv.remove(); /* fall through to the sketch */ }
  }
  if (cat) {
    const cv = doc.createElement("canvas"); cv.width = 160; cv.height = 200; cv.dataset["role"] = "roster-preview"; cv.dataset["renderer"] = "sketch";
    cv.style.cssText = `width:${ROW_W}px;height:${ROW_H}px;border-radius:10px`;
    host.append(cv);
    try { const g = cv.getContext("2d"); if (g) drawPreview(g, cat, char.appearance, 1); } catch { /* no 2D canvas (tests) */ }
    return () => cv.remove();
  }
  return () => undefined;
}

/** Opens the Characters screen; resolves when it closes (Back / Esc / gamepad B). */
export function showCharacterRoster(o: RosterScreenOptions): Promise<void> {
  const doc = o.root.ownerDocument;
  const st = o.store;
  let disposed = false;
  let childOpen = false; // the creator is up: this screen's keys/pad stand down
  let confirmDeleteId: string | undefined;
  // ADR-853: row previews are the expensive part of a render (a CharacterPreview2D plus
  // its async sheet loads per character). They persist across re-renders keyed by
  // character id + appearance + art state, so a Select click or a delete confirm no
  // longer tears down and rebuilds every preview; a mount is rebuilt only when its
  // signature changes (edit, art upgrade) and disposed when its row leaves or the
  // screen closes.
  const previewMounts = new Map<string, { sig: string; host: HTMLElement; dispose: () => void }>();
  const previewHostFor = (char: RosterCharacter): HTMLElement => {
    const sig = `${JSON.stringify(char.appearance)}|${livePreview ? "pv" : liveCatalog ? "sk" : "none"}`;
    const hit = previewMounts.get(char.id);
    if (hit && hit.sig === sig) return hit.host;
    if (hit) { hit.dispose(); previewMounts.delete(char.id); }
    const host = doc.createElement("div"); host.style.cssText = `flex:none;width:${ROW_W}px;height:${ROW_H}px`;
    const dispose = mountRowPreview(host, { catalog: liveCatalog, preview: livePreview }, char);
    previewMounts.set(char.id, { sig, host, dispose });
    return host;
  };
  const disposePreviewMounts = (except?: ReadonlySet<string>): void => {
    for (const [id, m] of previewMounts) { if (except?.has(id)) continue; m.dispose(); previewMounts.delete(id); }
  };
  // ADR-852: the art (catalog / sprite previews) may land after the screen opens — the list
  // renders without it and upgrades in place when the readiness promises settle.
  let liveCatalog = o.catalog;
  let livePreview = o.preview;
  let catalogSettled = !o.catalogReady;

  const wrap = doc.createElement("div"); wrap.dataset["boot"] = "roster"; wrap.className = "boot roster"; wrap.setAttribute("role", "dialog"); wrap.setAttribute("aria-label", "Characters");
  wrap.setAttribute("style", "position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(30,20,28,.72);padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)");
  const panel = doc.createElement("div"); panel.className = "panel ui-scroll";
  panel.setAttribute("style", "max-height:calc(100dvh - 24px);box-sizing:border-box;width:min(760px,calc(100vw - 16px));max-width:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y;overscroll-behavior:contain;display:flex;flex-direction:column;gap:12px;background:#FFF3DC;border:3px solid #3B2433;border-radius:16px;padding:14px");
  const h = doc.createElement("h2"); h.textContent = "Characters"; h.style.cssText = "margin:0";
  const note = doc.createElement("p"); note.dataset["role"] = "roster-note"; note.style.cssText = "margin:0;font-size:14px";
  note.textContent = "Your characters are saved on this device. Select one, then start a game — you'll play as them in every world.";
  const list = doc.createElement("div"); list.dataset["role"] = "roster-list"; list.style.cssText = "display:flex;flex-direction:column;gap:8px";
  const foot = doc.createElement("div"); foot.style.cssText = "display:flex;flex-wrap:wrap;gap:8px";
  panel.append(h, note, list, foot); wrap.append(panel);
  const defaultNote = note.textContent;
  /** ADR-852: transient status on the note line (art loading / art failed) so a wait or a
   * failure is always visible on the screen itself, never a silent dead click. */
  const setStatus = (msg?: string): void => { note.textContent = msg ?? defaultNote; };

  let done: () => void = () => undefined;
  const mk = (t: string, act: string, fn: () => void, cls = "alt"): HTMLButtonElement => {
    const b = doc.createElement("button"); b.type = "button"; b.textContent = t; b.className = cls; b.dataset["action"] = act;
    b.style.minHeight = "44px"; b.addEventListener("click", fn); return b;
  };

  const openCreator = async (initial: RosterCharacter | undefined): Promise<void> => {
    if (childOpen || disposed) return;
    childOpen = true;
    try {
      // ADR-852: the creator needs the catalog. If it has not landed yet, wait for it with
      // the wait VISIBLE on the note line — never a dead click. If it never lands, say so
      // on the screen and stay on the list.
      if (!liveCatalog && o.catalogReady && !catalogSettled) {
        setStatus("Loading character art…");
        try { const c = await o.catalogReady; if (c) liveCatalog = c; } catch { /* settles as no art */ }
        catalogSettled = true;
        if (disposed) return;
        setStatus();
      }
      if (!liveCatalog) { setStatus("Character art couldn't load, so the creator can't open — check your connection, then reload the page."); return; }
      const seedChar: StoredCharacter | undefined = initial ? { v: 1, name: initial.name, appearance: initial.appearance, ...(initial.skinScheme !== undefined ? { skinScheme: initial.skinScheme } : {}) } : undefined;
      const c = await showCharacterCreator({ root: o.root, catalog: liveCatalog, initial: seedChar, title: initial ? "Edit character" : "Create your character",
        confirmLabel: initial ? "Save changes" : "Save character",
        ...(livePreview ? { preview: livePreview } : {}), ...(o.artBase ? { artBase: o.artBase } : {}), ...(o.pads ? { pads: o.pads } : {}) });
      if (disposed) return;
      if (c) {
        if (initial) updateRosterCharacter(initial.id, c, st);
        else { const added = addToRoster(c, st); if (added) selectRosterCharacter(added.id, st); } // a fresh character is the one you meant to play
      }
    } finally { childOpen = false; padHold = true; if (!disposed) render(); } // padHold: ignore the creator's closing press until the pad is released
  };

  function render(): void {
    list.replaceChildren();
    const chars = loadRoster(st);
    disposePreviewMounts(new Set(chars.map((c) => c.id))); // rows that left lose their previews
    const selId = selectedRosterId(st);
    if (!chars.length) {
      const p = doc.createElement("p"); p.dataset["role"] = "roster-empty"; p.style.cssText = "margin:0;font-size:15px";
      p.textContent = "No characters yet — create your first survivor.";
      list.append(p);
    }
    for (const char of chars) {
      const row = doc.createElement("div"); row.dataset["role"] = "roster-row"; row.dataset["id"] = char.id;
      row.style.cssText = "display:flex;gap:10px;align-items:center;background:#F6EAD2;border:2px solid #74432C;border-radius:12px;padding:8px";
      const host = previewHostFor(char);
      const mid = doc.createElement("div"); mid.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;align-items:flex-start";
      const name = doc.createElement("span"); name.dataset["role"] = "roster-name"; name.textContent = char.name;
      name.style.cssText = "font:700 19px Fredoka,system-ui,sans-serif;color:#3B2433;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%";
      mid.append(name);
      // ADR-853: the world + stats line (seed, mode, level, total time) under the name;
      // characters never played (or predating ADR-853) show the name only.
      if (char.stats) {
        const s = doc.createElement("span"); s.dataset["role"] = "roster-stats";
        s.textContent = `Seed ${char.stats.lastSeed} · ${char.stats.lastMode === "singleplayer" ? "Singleplayer" : "Multiplayer"}${char.stats.level !== undefined ? ` · Level ${char.stats.level}` : ""} · ${formatPlayTime(char.stats.totalPlayMs)} played`;
        s.style.cssText = "font:600 13px system-ui,sans-serif;color:#6B4A35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%";
        mid.append(s);
      }
      if (char.id === selId) { const badge = doc.createElement("span"); badge.dataset["role"] = "roster-selected"; badge.textContent = "✓ Selected"; badge.style.cssText = "font:700 13px system-ui,sans-serif;color:#2D5A2E"; mid.append(badge); }
      const actions = doc.createElement("div"); actions.style.cssText = "display:flex;flex-wrap:wrap;gap:6px";
      if (confirmDeleteId === char.id) {
        const q = doc.createElement("span"); q.textContent = `Delete ${char.name}?`; q.style.cssText = "font:600 14px system-ui,sans-serif;align-self:center";
        actions.append(q,
          mk("Delete", `roster-confirm-delete-${char.id}`, () => { confirmDeleteId = undefined; removeFromRoster(char.id, st); render(); }),
          mk("Cancel", `roster-cancel-delete-${char.id}`, () => { confirmDeleteId = undefined; render(); }));
      } else {
        actions.append(
          mk(char.id === selId ? "Selected" : "Select", `roster-select-${char.id}`, () => { selectRosterCharacter(char.id, st); render(); }, char.id === selId ? "alt" : ""),
          mk("Edit", `roster-edit-${char.id}`, () => { void openCreator(char); }),
          mk("Delete", `roster-delete-${char.id}`, () => { confirmDeleteId = char.id; render(); }));
      }
      mid.append(actions);
      row.append(host, mid);
      list.append(row);
    }
    foot.replaceChildren();
    const full = chars.length >= ROSTER_CAP;
    const add = mk(full ? `New character (roster full — ${ROSTER_CAP} max)` : "New character", "roster-new", () => { void openCreator(undefined); }, "");
    add.disabled = full;
    foot.append(add, mk("Back", "roster-back", () => done()));
    // Keep focus somewhere sensible after a re-render (keyboard / gamepad players).
    const active = doc.activeElement as HTMLElement | null;
    if (!active || !panel.contains(active)) (foot.querySelector("button") ?? add).focus();
  }
  render();

  // keyboard / gamepad focus navigation, mirroring the creator's loop
  const focusables = (): HTMLElement[] => Array.from(panel.querySelectorAll<HTMLElement>("button:not(:disabled)"));
  const move = (d: number): void => { const f = focusables(); if (!f.length) return; const i = f.indexOf(doc.activeElement as HTMLElement); const n = f[(i + d + f.length) % f.length]; n?.focus(); n?.scrollIntoView?.({ block: "nearest" }); };
  const onKey = (e: KeyboardEvent): void => {
    if (disposed || childOpen) return;
    const pk = padKeyEdge(e); if (pk !== undefined) { e.preventDefault(); if (pk) padDo(pk); return; }
    if (e.type !== "keydown") return;
    if (e.key === "Escape") { done(); e.preventDefault(); }
    else if (e.key === "ArrowDown") { move(1); e.preventDefault(); }
    else if (e.key === "ArrowUp") { move(-1); e.preventDefault(); }
  };
  doc.addEventListener("keydown", onKey); doc.addEventListener("keyup", onKey);
  const pads = o.pads ?? (() => (typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : []));
  const edges = new PadEdges(["UP", "DOWN", "A", "B"]);
  let padHold = false;
  const padDo = (c: PadControl): void => {
    traceAction(`roster ${c}`); markNavFocus();
    if (c === "DOWN") { move(1); return; }
    if (c === "UP") { move(-1); return; }
    if (c === "A") { const a = doc.activeElement as HTMLElement | null; if (a && panel.contains(a) && a.tagName === "BUTTON") a.click(); return; }
    if (c === "B") done();
  };
  const win = doc.defaultView;
  let raf = 0;
  const tick = (t: number): void => {
    if (disposed) return;
    if (!childOpen) {
      let gp = navPad(pads as never);
      if (gp && padHold) { if (gp.buttons.some((x) => x.pressed)) gp = undefined; else padHold = false; }
      if (!gp) edges.hold(navPad(pads as never));
      else for (const c of edges.step(gp, t)) { padDo(c); if (disposed) return; }
    }
    if (disposed) return;
    raf = win?.requestAnimationFrame?.(tick) ?? 0;
  };
  raf = win?.requestAnimationFrame?.(tick) ?? 0;
  o.root.append(wrap);
  (foot.querySelector("button") as HTMLElement | null)?.focus();
  // ADR-852: art landing after the open upgrades the rows in place (sketch previews when
  // the catalog lands, sprite previews when the renderer lands). A rejection settles as
  // "no art" — the list stays fully usable either way.
  if (o.catalogReady) void Promise.resolve(o.catalogReady).then((c) => {
    catalogSettled = true;
    if (disposed || !c) return;
    liveCatalog = c;
    if (!childOpen) render();
  }, () => { catalogSettled = true; });
  if (o.previewReady) void Promise.resolve(o.previewReady).then((p) => {
    if (disposed || !p) return;
    livePreview = p;
    if (!childOpen) render();
  }, () => undefined);
  if (o.editId) { const target = loadRoster(st).find((c) => c.id === o.editId); if (target) void openCreator(target); }
  return new Promise<void>((resolve) => {
    done = () => {
      if (disposed) return;
      disposed = true;
      disposePreviewMounts();
      doc.removeEventListener("keydown", onKey); doc.removeEventListener("keyup", onKey);
      if (raf) win?.cancelAnimationFrame?.(raf);
      wrap.remove();
      resolve();
    };
  });
}
