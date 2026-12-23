/**
 * ADR-856: the character picker — the character creator's replacement in every player flow.
 * Instead of hand-building a look in the creator, the player is dealt a set of generated
 * characters rolled by the BOT pipeline (core's randomAppearance — the very
 * function the server rolls AI humans with, ADR-252), three male and three female with the
 * sex fixed per slot. A card can be rerolled on its own (its slot keeps its sex, so the
 * set stays 3/3) or the whole set can be rerolled at once. Picking a card and giving it
 * a name saves it — through the roster store when opened from the Characters screen.
 * Unsaved sets are ephemeral: nothing persists until Save.
 *
 * ADR-857: the set is SIX (was twelve at ADR-856 — the user asked for a smaller deal);
 * on phone-width viewports the cards and buttons shrink (pickerCompactViewport) so the
 * set fits without a scroll hunt; and a Map Loading-style overlay (the world-generation
 * screen's .map-loading, ADR-693) covers the grid from open until every portrait has
 * RENDERED — a card counts as rendered when its current mount has painted: a sprite
 * preview once CharacterPreview2D.setAppearance has resolved and renderNow has run, a
 * palette sketch synchronously once drawPreview has run. While a previewReady promise is
 * still in flight the sprite form is still coming, so sketches do not count as final and
 * the overlay holds; once it settles empty/rejected the sketches ARE the final state and
 * the overlay lifts. The overlay covers only the grid — the name row and footer (Back
 * included) stay live underneath it, exactly as the world-gen controls stay live around
 * their overlay. Once lifted it never re-covers: rerolls repaint in place.
 *
 * ADR-858: each card's buttons sit ON the card — Choose at the top centre, Reroll at
 * the bottom centre — replacing the under-card button row, which was wider than the
 * card and overlapped the neighbouring card's buttons on phone widths.
 *
 * ADR-852 rule, as with the roster screen: the picker opens IMMEDIATELY. The catalog may
 * still be landing (the renderer build is deferred at menu time, ADR-761), so the grid
 * shows a visible "Loading character art…" state and rolls the set when the catalog
 * settles; if the art never lands the screen says so and Back still works — never a
 * silent wait, never a dead click. Previews are the roster rows' paper-doll (sprite
 * preview when the registry is up, palette sketch with just the catalog, nothing yet
 * while the catalog is in flight).
 *
 * Input parity with the roster/creator: touch / mouse, keyboard (arrows, Enter,
 * Esc = Back) and gamepad (D-pad / stick, A, B = Back; A on the name field opens the
 * shared on-screen keyboard, as the creator did — Xbox Edge has no usable system one).
 */
import { navPad, PadEdges, padKeyEdge, traceAction, type PadControl } from "./pad-input.js";
import { installKeyboardViewport } from "./keyboard-viewport.js";
import { bindTypingFullscreenExit, exitFullscreenForTyping } from "./fullscreen.js";
import { markNavFocus } from "./back-history.js";
import { CharacterPreview2D, coreAppearanceBinding, parseCharArt, withCharArt } from "@engine/render";
import { BODY_TYPES, SKIN_TONE_SCHEME, randomAppearance, type AppearanceValue, type CosmeticCatalogLike } from "@engine/core";
import { drawPreview, NAME_MAX, cleanName, type CreatorPreviewSource, type StoredCharacter } from "./character-creator.js";
import { randomName } from "./random-names.js";
import { buildSignEditor } from "./sign-editor.js";
import { UINav } from "./ui-nav.js";

export const PICKER_SET_SIZE = 6;
/** Sex is fixed per slot: the first half of the set is male, the second female (BODY_TYPES order). */
export const PICKER_SLOT_BODIES: readonly number[] = Array.from({ length: PICKER_SET_SIZE }, (_, i) => (i < PICKER_SET_SIZE / 2 ? 0 : 1));

/** ADR-857: compact (phone) sizing for the picker — the codebase's phone test, the creator's
 * shape (ADR-843): a max-width media query at the menu stylesheet's phone breakpoint, or a
 * small viewport dimension either way up (a landscape phone's width is its height). */
export function pickerCompactViewport(win: Window | null | undefined): boolean {
  if (!win) return false;
  try { if (typeof win.matchMedia === "function" && win.matchMedia("(max-width: 560px)").matches) return true; } catch { /* fall through to the dimension test */ }
  return Math.min(win.innerWidth || 9999, win.innerHeight || 9999) <= 560;
}

/** A fresh set of six, rolled by the bot pipeline with each slot's sex pinned. */
export function rollPickerSet(cat: CosmeticCatalogLike, rnd: () => number): AppearanceValue[] {
  return PICKER_SLOT_BODIES.map((bt) => randomAppearance(cat, rnd, bt));
}

/** Per-card reroll (the user's ADR-856 amendment): only slot `i` is re-rolled, with its
 * sex preserved, so the set stays 3 male / 3 female. Returns a new array. */
export function rerollPickerSlot(cat: CosmeticCatalogLike, set: readonly AppearanceValue[], i: number, rnd: () => number): AppearanceValue[] {
  const next = [...set];
  const cur = next[i];
  if (cur) next[i] = randomAppearance(cat, rnd, cur.bodyType);
  return next;
}

export interface PickerOptions {
  root: HTMLElement;
  /** The cosmetics catalog, when it already exists at open time. */
  catalog?: CosmeticCatalogLike | undefined;
  /** ADR-852: the catalog when it lands after the picker opened; settles to undefined
   * when the art never lands (the picker then says so and only Back works). */
  catalogReady?: Promise<CosmeticCatalogLike | undefined> | undefined;
  /** Real sprite previews (the loaded art registry + atlas sources), as the roster takes. */
  preview?: CreatorPreviewSource | undefined;
  /** ADR-852: the sprite-preview source when the renderer lands; upgrades card previews
   * from the sketch to the real paper-doll. Settles to undefined if it never lands. */
  previewReady?: Promise<CreatorPreviewSource | undefined> | undefined;
  /** "New character" (default) or "Change look" (roster Edit). */
  title?: string | undefined;
  /** The Save button's label. Default "Save character"; roster Edit passes "Save changes". */
  confirmLabel?: string | undefined;
  /** Change-look mode: the name field starts filled with the character's existing name. */
  initialName?: string | undefined;
  /** Gamepad poll (tests pass a stub); default navigator.getGamepads. */
  pads?: (() => readonly (Gamepad | null)[]) | undefined;
  /** Roll source for the generated sets (tests pin the stream); default Math.random. */
  rnd?: (() => number) | undefined;
}

const CARD_W = 84, CARD_H = 108;
/** ADR-857 compact (phone) card geometry: preview 68x88 in an 88 px card (desktop: 84x108 in 104 px). */
const CARD_W_COMPACT = 68, CARD_H_COMPACT = 88;
/** The creator's charArt read (ADR-240), duplicated so card previews bind the same art variant. */
const charArt = () => parseCharArt(new URLSearchParams(globalThis.location?.search ?? "").get("charArt"), (() => { try { return globalThis.localStorage?.getItem("charArt"); } catch { return null; } })());

/** One card's preview: Canvas2D paper-doll when art is available, else the palette sketch.
 * (The roster rows' mount, ADR-851/853, at the same size; the picker keeps its own mounts.)
 * ADR-857: `painted` resolves when the mount has RENDERED (see the header): for a sprite
 * preview, once setAppearance has resolved and the first renderNow has run; for a sketch,
 * immediately (drawPreview is synchronous). A failed sprite build falls through to the
 * sketch, whose paint is the card's rendered state. */
function mountCardPreview(host: HTMLElement, cat: CosmeticCatalogLike, preview: CreatorPreviewSource | undefined, look: AppearanceValue, w: number, h: number): { dispose: () => void; painted: Promise<void> } {
  const doc = host.ownerDocument;
  if (preview) {
    const cv = doc.createElement("canvas"); cv.dataset["role"] = "picker-preview"; cv.dataset["renderer"] = "canvas2d";
    cv.style.cssText = "border-radius:10px;display:block;image-rendering:pixelated";
    try {
      const binding = charArt() === "v1" ? coreAppearanceBinding(cat) : withCharArt(coreAppearanceBinding(cat), charArt(), preview.registry.ids.sprites);
      const pv = new CharacterPreview2D(cv, { registry: preview.registry, binding, appearance: look, sources: preview.sources, facing: 1 });
      const dpr = Math.min(3, doc.defaultView?.devicePixelRatio || 1);
      pv.resize(w, h, dpr); host.append(cv);
      const painted = pv.setAppearance(look).then(() => { pv.renderNow(0); }).catch(() => undefined);
      return { dispose: () => { pv.dispose(); cv.remove(); }, painted };
    } catch { cv.remove(); /* fall through to the sketch */ }
  }
  const cv = doc.createElement("canvas"); cv.width = 160; cv.height = 200; cv.dataset["role"] = "picker-preview"; cv.dataset["renderer"] = "sketch";
  cv.style.cssText = `width:${w}px;height:${h}px;border-radius:10px`;
  host.append(cv);
  try { const g = cv.getContext("2d"); if (g) drawPreview(g, cat, look, 1); } catch { /* no 2D canvas (tests) */ }
  return { dispose: () => cv.remove(), painted: Promise.resolve() };
}

/** Opens the picker; resolves with the named character on Save, or undefined on Back. */
export function showCharacterPicker(o: PickerOptions): Promise<StoredCharacter | undefined> {
  const doc = o.root.ownerDocument;
  const rnd = o.rnd ?? Math.random;
  let disposed = false;
  let liveCatalog = o.catalog;
  let livePreview = o.preview;
  let catalogSettled = !o.catalogReady || !!liveCatalog;
  let set: AppearanceValue[] | undefined; // rolled when the catalog exists
  let selected: number | undefined;
  if (liveCatalog) set = rollPickerSet(liveCatalog, rnd);

  const wrap = doc.createElement("div"); wrap.dataset["boot"] = "picker"; wrap.className = "boot picker"; wrap.setAttribute("role", "dialog"); wrap.setAttribute("aria-label", o.title ?? "New character");
  wrap.setAttribute("style", "position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(30,20,28,.72);padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)");
  // ADR-857: phone-width viewports get compact cards/buttons so the set of six fits at a glance.
  const compact = pickerCompactViewport(doc.defaultView);
  if (compact) wrap.dataset["compact"] = "1";
  const cardW = compact ? CARD_W_COMPACT : CARD_W, cardH = compact ? CARD_H_COMPACT : CARD_H;
  const panel = doc.createElement("div"); panel.className = "panel ui-scroll";
  panel.setAttribute("style", `max-height:calc(100dvh - 24px - var(--kb-inset,0px));box-sizing:border-box;width:min(760px,calc(100vw - 16px));max-width:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y;overscroll-behavior:contain;display:flex;flex-direction:column;gap:${compact ? 8 : 12}px;background:#FFF3DC;border:3px solid #3B2433;border-radius:16px;padding:${compact ? 10 : 14}px`);
  const h = doc.createElement("h2"); h.textContent = o.title ?? "New character"; h.style.cssText = "margin:0";
  const note = doc.createElement("p"); note.dataset["role"] = "picker-note"; note.style.cssText = "margin:0;font-size:14px";
  note.textContent = "Six survivors, rolled like the world's own people. Reroll a card — or the whole set — then choose one, give them a name, and save.";
  const grid = doc.createElement("div"); grid.dataset["role"] = "picker-grid"; grid.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;justify-content:center";
  // ADR-857: the Map Loading-style overlay (menu.ts .map-loading, the world-generation
  // screen's cover) sits over the GRID ONLY while portraits render — the panel's name row
  // and footer stay live around it, as the world-gen controls do around theirs.
  const gridWrap = doc.createElement("div"); gridWrap.style.cssText = "position:relative";
  const overlay = doc.createElement("div"); overlay.className = "map-loading"; overlay.dataset["role"] = "picker-loading-overlay"; overlay.setAttribute("aria-hidden", "true");
  const mlScan = doc.createElement("div"); mlScan.className = "ml-scan";
  const mlLabel = doc.createElement("div"); mlLabel.className = "ml-label"; mlLabel.textContent = "Loading portraits…";
  const mlDots = doc.createElement("div"); mlDots.className = "ml-dots"; mlDots.append(doc.createElement("span"), doc.createElement("span"), doc.createElement("span"));
  overlay.append(mlScan, mlLabel, mlDots);
  gridWrap.append(grid, overlay);
  const msg = doc.createElement("p"); msg.dataset["role"] = "picker-msg"; msg.style.cssText = "margin:0;min-height:1.2em;font-size:14px";
  const foot = doc.createElement("div"); foot.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;align-items:center";
  panel.append(h, note, gridWrap, msg, foot); wrap.append(panel);

  let done: (v: StoredCharacter | undefined) => void = () => undefined;
  const mk = (t: string, act: string, fn: () => void, cls = "alt"): HTMLButtonElement => {
    const b = doc.createElement("button"); b.type = "button"; b.textContent = t; b.className = cls; b.dataset["action"] = act;
    b.style.minHeight = compact ? "34px" : "44px"; // ADR-857: compact phone buttons
    if (compact) { b.style.fontSize = "14px"; b.style.padding = "4px 10px"; }
    b.addEventListener("click", fn); return b;
  };

  // Card previews persist across re-renders keyed by slot + appearance + art state
  // (the ADR-853 roster pattern): a selection click never rebuilds the previews;
  // a rerolled slot's changed appearance rebuilds only its own mount.
  const previewMounts = new Map<number, { sig: string; host: HTMLElement; dispose: () => void; painted: Promise<void> }>();
  const previewHostFor = (i: number, look: AppearanceValue): HTMLElement => {
    const sig = `${JSON.stringify(look)}|${livePreview ? "pv" : "sk"}`;
    const hit = previewMounts.get(i);
    if (hit && hit.sig === sig) return hit.host;
    if (hit) { hit.dispose(); previewMounts.delete(i); }
    const host = doc.createElement("div"); host.style.cssText = `flex:none;width:${cardW}px;height:${cardH}px`;
    const m = mountCardPreview(host, liveCatalog!, livePreview, look, cardW, cardH);
    previewMounts.set(i, { sig, host, dispose: m.dispose, painted: m.painted });
    return host;
  };
  const disposePreviewMounts = (): void => { for (const m of previewMounts.values()) m.dispose(); previewMounts.clear(); };

  // ADR-857: the loading overlay's state machine (see the header for "rendered"). It lifts
  // exactly once — when the set exists, no preview upgrade is still in flight, and every
  // card's current mount has painted — and never re-covers (rerolls repaint in place).
  // A catalog that settled without art lifts it too: the failure text underneath must show.
  let revealed = false;
  let overlayGen = 0;
  // The sprite form is still coming while a previewReady promise is unsettled and no
  // preview source is in hand yet; sketches mounted meanwhile are not the final state.
  let previewPending = !!o.previewReady && !livePreview;
  const setOverlay = (on: boolean): void => { overlay.hidden = !on; grid.setAttribute("aria-busy", String(on)); };
  const updateOverlay = (): void => {
    if (disposed || revealed) return;
    const gen = ++overlayGen;
    if (!set) { setOverlay(!(catalogSettled && !liveCatalog)); return; } // catalog failed: show the failure text
    if (previewPending) { setOverlay(true); return; }
    const paints = [...previewMounts.values()].map((m) => m.painted);
    if (paints.length < set.length) { setOverlay(true); return; }
    setOverlay(true);
    void Promise.allSettled(paints).then(() => {
      if (disposed || revealed || gen !== overlayGen) return;
      revealed = true; setOverlay(false);
    });
  };

  function render(): void {
    grid.replaceChildren();
    if (!set) {
      const p = doc.createElement("p"); p.dataset["role"] = "picker-loading"; p.style.cssText = "margin:0;font-size:15px";
      p.textContent = catalogSettled ? "Character art couldn't load, so no survivors can be rolled — check your connection, then reload the page." : "Loading character art…";
      grid.append(p);
      updateOverlay();
      return;
    }
    set.forEach((look, i) => {
      const card = doc.createElement("div"); card.dataset["role"] = "picker-card"; card.dataset["index"] = String(i); card.dataset["body"] = BODY_TYPES[look.bodyType] ?? "male";
      if (selected === i) card.dataset["selected"] = "1";
      card.style.cssText = `display:flex;flex-direction:column;gap:6px;align-items:center;background:#F6EAD2;border:${selected === i ? "3px solid #2D5A2E" : "2px solid #74432C"};border-radius:12px;padding:${compact ? 6 : 8}px;width:${compact ? 88 : 104}px;box-sizing:border-box`;
      // ADR-858: the card's buttons live ON the card — Choose at its top centre,
      // Reroll at its bottom centre (the user's ruling after the ADR-857 phone
      // screenshot showed the old under-card row overflowing: each card's Reroll
      // half-buried under the next card's Choose). DOM order per card is Choose
      // then Reroll, so keyboard/gamepad focus order is unchanged.
      const choose = mk(selected === i ? "Chosen" : "Choose", `picker-choose-${i}`, () => { selected = i; msg.textContent = ""; render(); }, selected === i ? "" : "alt");
      choose.dataset["cardPos"] = "top";
      const sex = doc.createElement("span"); sex.dataset["role"] = "picker-sex"; sex.textContent = (BODY_TYPES[look.bodyType] ?? "male") === "female" ? "Female" : "Male";
      sex.style.cssText = "font:700 13px system-ui,sans-serif;color:#3B2433";
      const reroll = mk("Reroll", `picker-reroll-${i}`, () => { if (liveCatalog && set) { set = rerollPickerSlot(liveCatalog, set, i, rnd); render(); } });
      reroll.dataset["cardPos"] = "bottom";
      card.append(choose, previewHostFor(i, look), sex, reroll);
      grid.append(card);
    });
    updateOverlay();
    // Keep focus somewhere sensible after a re-render (keyboard / gamepad players).
    const active = doc.activeElement as HTMLElement | null;
    if (!active || !panel.contains(active)) (grid.querySelector("button") ?? foot.querySelector("button"))?.focus();
  }

  // ---- name row + actions (built once: re-renders never rebuild the input) ----
  const nameIn = doc.createElement("input"); nameIn.type = "text"; nameIn.maxLength = NAME_MAX; nameIn.placeholder = "Survivor name"; nameIn.value = o.initialName ?? "";
  nameIn.dataset["role"] = "picker-name"; nameIn.setAttribute("autocomplete", "nickname"); nameIn.setAttribute("enterkeyhint", "done"); nameIn.id = "picker-name-input";
  nameIn.style.cssText = `min-height:${compact ? 36 : 44}px;font:600 18px system-ui;padding:4px 8px;box-sizing:border-box;flex:1;min-width:140px`;
  bindTypingFullscreenExit(nameIn);
  let wrapTouched = false;
  wrap.addEventListener("pointerdown", () => { wrapTouched = true; }, true);
  nameIn.addEventListener("focus", () => { if (wrapTouched) exitFullscreenForTyping(); try { nameIn.scrollIntoView?.({ block: "nearest" }); } catch { /* headless harnesses */ } });
  const nl = doc.createElement("label"); nl.textContent = "Name"; nl.htmlFor = nameIn.id; nl.style.cssText = `min-height:${compact ? 36 : 44}px;display:flex;align-items:center;cursor:pointer`;
  nl.addEventListener("pointerdown", () => exitFullscreenForTyping());
  nl.addEventListener("click", () => { nameIn.focus(); });
  const rollName = mk("Roll", "picker-roll-name", () => {
    const bt = (selected !== undefined ? set?.[selected]?.bodyType : undefined) ?? set?.[0]?.bodyType ?? 0;
    nameIn.value = randomName(bt, Math.random, nameIn.value); msg.textContent = "";
  });
  rollName.setAttribute("aria-label", "Roll a random name"); rollName.title = "Roll a random name";
  let padActive = false;
  const save = mk(o.confirmLabel ?? "Save character", "picker-save", () => {
    if (selected === undefined || !set) { msg.textContent = "Pick a character first — tap Choose on a card."; return; }
    const n = cleanName(nameIn.value);
    if (!n) { msg.textContent = "Pick a name for your survivor."; nameIn.focus(); if (padActive) openNameOsk(); return; }
    done({ v: 1, name: n, appearance: set[selected]!, skinScheme: SKIN_TONE_SCHEME });
  }, "");
  foot.append(nl, nameIn, rollName,
    mk("Reroll all", "picker-reroll-all", () => { if (liveCatalog) { set = rollPickerSet(liveCatalog, rnd); selected = undefined; msg.textContent = ""; render(); } }),
    mk("Back", "picker-back", () => done(undefined)),
    save);
  render();

  // Gamepad name entry (Xbox Edge has no usable system keyboard): A on the name field
  // opens the shared on-screen keyboard editor, exactly as the creator did (ADR-851's
  // flow had it; the picker keeps it so gamepad players can still name a character).
  let oskNav: UINav | undefined;
  let padHold = false;
  const openNameOsk = (): void => {
    if (oskNav) return;
    const nav = new UINav({ root: wrap, history: false, ignoreBoot: true, ...(o.pads ? { getGamepads: o.pads as never } : {}) }); oskNav = nav;
    const ed = buildSignEditor({ kindName: "survivor name", saveLabel: "Use name", maxLen: NAME_MAX, initial: nameIn.value, keyboard: true,
      close: () => nav.close(), onSave: (t) => { if (t) { nameIn.value = t; msg.textContent = ""; } } });
    ed.dataset["role"] = "picker-osk";
    nav.open("picker-name", ed, () => { setTimeout(() => nav.destroy(), 0); oskNav = undefined; padHold = true; (cleanName(nameIn.value) ? save : nameIn).focus(); });
  };

  // keyboard / gamepad focus navigation, mirroring the roster screen's loop
  const focusables = (): HTMLElement[] => Array.from(panel.querySelectorAll<HTMLElement>("input,button:not(:disabled)"));
  const move = (d: number): void => { const f = focusables(); if (!f.length) return; const i = f.indexOf(doc.activeElement as HTMLElement); const n = f[(i + d + f.length) % f.length]; n?.focus(); n?.scrollIntoView?.({ block: "nearest" }); };
  const onKey = (e: KeyboardEvent): void => {
    if (disposed || oskNav) return;
    const pk = padKeyEdge(e); if (pk !== undefined) { e.preventDefault(); padActive = true; if (pk) padDo(pk); return; }
    if (e.type !== "keydown") return;
    if (e.key === "Escape") { done(undefined); e.preventDefault(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowRight") { move(1); e.preventDefault(); }
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { move(-1); e.preventDefault(); }
    else if (e.key === "Enter" && doc.activeElement === nameIn) { save.click(); e.preventDefault(); }
  };
  doc.addEventListener("keydown", onKey); doc.addEventListener("keyup", onKey);
  const pads = o.pads ?? (() => (typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : []));
  const edges = new PadEdges(["UP", "DOWN", "LEFT", "RIGHT", "A", "B"]);
  const padDo = (c: PadControl): void => {
    traceAction(`picker ${c}`); markNavFocus();
    if (c === "DOWN" || c === "RIGHT") { move(1); return; }
    if (c === "UP" || c === "LEFT") { move(-1); return; }
    if (c === "A") { const a = doc.activeElement as HTMLElement | null; if (a === nameIn) { openNameOsk(); return; } if (a && panel.contains(a) && a.tagName === "BUTTON") a.click(); return; }
    if (c === "B") done(undefined);
  };
  const win = doc.defaultView;
  let raf = 0;
  const tick = (t: number): void => {
    if (disposed) return;
    if (!oskNav) {
      let gp = navPad(pads as never);
      if (gp && padHold) { if (gp.buttons.some((x) => x.pressed)) gp = undefined; else padHold = false; }
      if (!gp) edges.hold(navPad(pads as never));
      else { if (gp.buttons.some((x) => x.pressed)) padActive = true; for (const c of edges.step(gp, t)) { padDo(c); if (disposed) return; } }
    }
    if (disposed) return;
    raf = win?.requestAnimationFrame?.(tick) ?? 0;
  };
  raf = win?.requestAnimationFrame?.(tick) ?? 0;
  o.root.append(wrap);
  const kbWin = doc.defaultView;
  const uninstallKb = kbWin ? installKeyboardViewport(wrap, kbWin) : undefined;
  (grid.querySelector("button") ?? nameIn).focus();
  // ADR-852: art landing after the open upgrades the picker in place — the catalog
  // landing rolls the set; the preview source landing upgrades sketches to paper-dolls.
  // A rejection settles as "no art": the screen says so and Back still works.
  if (o.catalogReady) void Promise.resolve(o.catalogReady).then((c) => {
    catalogSettled = true;
    if (disposed) return;
    if (c && !liveCatalog) { liveCatalog = c; set = rollPickerSet(c, rnd); }
    render();
  }, () => { catalogSettled = true; if (!disposed) render(); });
  if (o.previewReady) void Promise.resolve(o.previewReady).then((p) => {
    previewPending = false; // ADR-857: settled either way — sketches are final if no source came
    if (disposed) return;
    if (!p) { updateOverlay(); return; }
    livePreview = p;
    render();
  }, () => { previewPending = false; if (!disposed) updateOverlay(); });
  return new Promise<StoredCharacter | undefined>((resolve) => {
    done = (v) => {
      if (disposed) return;
      disposed = true;
      disposePreviewMounts();
      uninstallKb?.();
      doc.removeEventListener("keydown", onKey); doc.removeEventListener("keyup", onKey);
      if (raf) win?.cancelAnimationFrame?.(raf);
      wrap.remove();
      resolve(v);
    };
  });
}
