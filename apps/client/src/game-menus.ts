/**
 * In-game menus on the shared focus layer (./ui-nav.ts): pause (general menus + "Quit to main menu"), inventory,
 * crafting, build, character (details), wardrobe, party, clan, trade stalls, chat, settings, guide (ADR-363) and session (P2P). Each is a modal
 * shell with stable hooks for Gameplay/Art to fill: `.gm-modal[data-modal=<id>]`, `[data-role=body]`, `[data-role=close]`.
 * Touch: general menus live in the top-right bar; health opens character, world Interact opens furniture/stalls.
 * Keyboard hotkeys (no text field focused): Esc pause, I/Tab inventory, C crafting, B build, K character, P party,
 * L clan, J skills, Enter or / chat, O settings. Gamepad: Start pause, LB+RS character, D-pad/stick + A/B inside menus.
 */
import { deleteConfirm } from "./delete-progress.js";
import { bindTypingFullscreenExit } from "./fullscreen.js";
import { errorLog } from "./error-log.js";
import { UINav, type ContextStack } from "./ui-nav.js";
import { loadSettings, saveSettings, tempUnitControl } from "./menu.js";
import { morph } from "./ui-diff.js";
import { audioSettingsRows, type AudioControls } from "./audio/settings-ui.js";
import { fxSettingsRows, type FxControls } from "./fx/settings-ui.js";
import { GAMEPLAY_PANELS, createIconWarmer, gameplayBody, pageContainer, pageSkillCategory, type GameplayPanel, type GameplaySource } from "./gameplay-panels.js";
import { runWarmQueue, type WarmOptions, type WarmUnit } from "./panel-warm.js"; // ADR-846
import { buildGuidePanel, type GuideLiveContext } from "./guide-panel.js";
import { dayCount, dayHours } from "./day-clock.js";
import { hudAirTemp } from "./hud-temp.js";
import type { BindingSource, TutDevice } from "./tutorial/labels.js";
import { iconImg, isIconFile } from "./game-icons.js";
import { GUIDE_BOOK_ICON_FILE } from "./guide-art.js";
import { seasonAtDays, Transform, Weather } from "@engine/core";
import { closeContainerIntent, discoveriesOf, visibleDiscoveries, type ChronicleEntry, inventoryPanelTitle, onlineTargets, openContainerIntent, openStallIntent, isPetOwner, Pet, Viewing } from "@engine/gameplay";
import { DEFAULT_QUALITY_PRESET, loadPreset, parsePreset, savePreset, QUALITY_PRESETS, type QualityPreset } from "@engine/render";

/** `data-chan` value per @engine/net ChatChannel number (Global 0 … System 6); omitted/unknown = "system". */
export const CHAT_CHAN_NAMES: Readonly<Record<number, string>> = { 0: "global", 1: "local", 2: "party", 3: "clan", 4: "trade", 5: "whisper", 6: "system" };
/** Contextual panels are absent from pause: world Interact opens furniture/stalls; the health cluster opens character. */
export const CONTEXT_ONLY_MENUS: ReadonlySet<string> = new Set(["station", "camper", "character", "wardrobe", "trade", "mount", "paint", "thermostat"]);
/** ADR-762: the unified game window ("hub") — one window, opened from the bag button, hosting these
 * menus as tabs. They no longer appear in the pause menu or on the menu bar; their hotkeys and the
 * bag button open the hub on the matching tab. AI Humans ("worker") also leaves the pause menu: it
 * is managed at the Crew Station (ADR-763) or by walking up to an AI human. */
export const HUB_MENUS: readonly string[] = ["inventory", "crafting", "build", "skills", "party", "clan", "pet", "map"];
export const PAUSE_HIDDEN_MENUS: ReadonlySet<string> = new Set([...HUB_MENUS, "worker"]);
export interface MenuDef { id: string; title: string; icon: string; hotkeys: string[]; bar?: boolean; text: string }
export const GAME_MENUS: readonly MenuDef[] = [
  { id: "inventory", title: "Inventory", icon: "ic_backpack.png", hotkeys: ["KeyI", "Tab"], bar: true, text: "Your items and equipment." },
  { id: "crafting", title: "Crafting", icon: "ic_hammer.png", hotkeys: ["KeyC"], bar: true, text: "Recipes you can craft by hand. More recipes at stations." },
  { id: "station", title: "Crafting Station", icon: "ic_anvil.png", hotkeys: [], text: "Recipes made at this station." },
  { id: "build", title: "Build", icon: "ic_build.png", hotkeys: ["KeyB"], bar: true, text: "Pick a piece to place." },
  { id: "character", title: "Character", icon: "ic_shirt.png", hotkeys: ["KeyK"], text: "Your vitals, temperature, diseases and insulation." },
  { id: "wardrobe", title: "Wardrobe", icon: "ic_shirt.png", hotkeys: [], text: "Change your look at a wardrobe." },
  { id: "party", title: "Party", icon: "ic_people.png", hotkeys: ["KeyP"], bar: true, text: "Your party: invite, kick or leave." },
  { id: "clan", title: "Clan", icon: "ic_shield.png", hotkeys: ["KeyL"], text: "Clan members, ranks and goals." },
  { id: "trade", title: "Trade stalls", icon: "ic_scales.png", hotkeys: [], text: "Browse and run trade stalls." },
  { id: "skills", title: "Skills", icon: "ic_star.png", hotkeys: ["KeyJ"], bar: true, text: "Each skill tree levels from its own activities; spend its points there (ADR-209)." },
  { id: "camper", title: "Camper Station", icon: "ic_camper.png", hotkeys: [], text: "Craft, cook, refuel and use storage inside a parked camper." },
  { id: "pet", title: "Pets", icon: "ic_paw.png", hotkeys: ["KeyY"], text: "Tame, feed and command your pets (ADR-145)." },
  { id: "mount", title: "Mount", icon: "ic_paw.png", hotkeys: [], text: "Ride, saddle, feed or tame a mount (ADR-319). Opens with U / pad LB+X / touch Mount near one." },
  { id: "paint", title: "Paint", icon: "ic_house.png", hotkeys: [], text: "Paint a build piece with your clan colours (ADR-771). Opens with Use on a paintable piece while holding the paint brush." },
  { id: "thermostat", title: "Thermostat", icon: "ic_house.png", hotkeys: [], text: "Set target temperature and power for a heater or air conditioner." },
  { id: "worker", title: "AI Humans", icon: "ic_farmer.png", hotkeys: [], text: "Hire AI humans to work for you (Task 22)." },
  { id: "map", title: "World Map", icon: "ic_map.png", hotkeys: ["KeyM"], bar: true, text: "Your location, facing and markers. Tap a spot to place a marker." },
  { id: "chat", title: "Chat", icon: "ic_chat.png", hotkeys: ["Enter", "Slash"], bar: true, text: "" },
  { id: "settings", title: "Settings", icon: "⚙", hotkeys: ["KeyO"], text: "" },
  { id: "guide", title: "Guide", icon: GUIDE_BOOK_ICON_FILE, hotkeys: [], text: "How everything in SurVivaZ works — controls, diseases, temperature, building, AI humans, animals and more." },
];
const CSS = `@keyframes gm-backdrop-in{from{opacity:0}to{opacity:1}}
@keyframes gm-panel-in{from{opacity:0;transform:translate3d(0,8px,0) scale(.975)}to{opacity:1;transform:none}}
.gm-modal{position:absolute;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;background:rgba(10,8,6,.55);
padding:calc(8px + var(--sat,0px)) calc(8px + var(--sar,0px)) calc(8px + var(--sab,0px)) calc(8px + var(--sal,0px));box-sizing:border-box;pointer-events:auto;touch-action:pan-y;animation:gm-backdrop-in .12s ease-out both}
.gm-panel{background:#F6EAD2;color:#3B2433;border:3px solid #74432C;border-radius:14px;box-shadow:0 4px 0 #432C24;max-width:min(560px,94vw);max-height:100%;max-height:calc(100dvh - var(--sat,0px) - var(--sab,0px) - 16px);overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y;overscroll-behavior:contain;scroll-behavior:smooth;
padding:12px 14px;display:flex;flex-direction:column;gap:10px;font:600 15px Fredoka,system-ui,sans-serif;box-sizing:border-box;min-width:min(300px,90vw);animation:gm-panel-in .14s cubic-bezier(.2,.9,.25,1) both}
@media (prefers-reduced-motion:reduce){.gm-modal,.gm-panel{animation:none;scroll-behavior:auto}}
.gm-panel header{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}.gm-panel h2{margin:0;font-size:20px;color:#74432C;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.gm-panel header [data-role=close]{flex-shrink:0}
.gm-panel p{margin:0;font-size:14px}.gm-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px}
.gm-panel button,.gm-panel input,.gm-panel select{font:700 16px Fredoka,system-ui,sans-serif;min-height:44px;min-width:44px;border-radius:10px;box-sizing:border-box}
.gm-panel button{color:#FFFAF0;background:#5A9A4A;border:3px solid #3B2433;box-shadow:0 3px 0 #2D5A2E;padding:6px 12px;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;transition:transform .08s ease-out,filter .08s ease-out}
.gm-panel button:active:not(:disabled){transform:translateY(1px) scale(.97)}
.gm-panel button.alt{background:#C98A4B;box-shadow:0 3px 0 #74432C}
.gm-panel input{border:3px solid #4A2F3D;background:#FFFAF0;color:#3B2433;padding:6px 10px}.gm-panel input[type=checkbox]{min-height:28px;min-width:28px}
.gm-panel label{display:flex;justify-content:space-between;align-items:center;gap:12px;font-size:15px}
.gm-panel :focus-visible,.gm-panel button:focus{outline:3px solid #FFD45A;outline-offset:2px}
.gm-panel .hint{font-size:12px;color:#61402E}
/* ADR-762: the unified game window — a wide panel, icon+label tab rail on the left, the active
   tab's content on the right; on narrow screens the rail becomes a horizontal icon strip on top. */
.gm-panel.gm-hub{max-width:min(920px,96vw);width:min(920px,96vw)}
.gm-hub-wrap{display:flex;gap:12px;min-height:0;flex:1}
.gm-hub-rail{display:flex;flex-direction:column;gap:6px;flex:0 0 158px}
.gm-hub-rail button{display:flex;align-items:center;gap:8px;justify-content:flex-start;padding:6px 10px;position:relative}
.gm-hub-rail button[aria-pressed="true"]{background:#5A9A4A;box-shadow:0 3px 0 #2D5A2E}
.gm-hub-rail button[aria-pressed="false"]{background:#C98A4B;box-shadow:0 3px 0 #74432C}
.gm-hub-rail button img{flex:0 0 auto}
.gm-hub-rail button[data-badge]::after{content:attr(data-badge);position:absolute;top:-5px;right:-5px;min-width:16px;height:16px;padding:0 3px;box-sizing:border-box;border-radius:8px;background:#D9412B;color:#fff;font:700 11px/16px system-ui,sans-serif;pointer-events:none}
.gm-hub-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;overflow-y:auto;-webkit-overflow-scrolling:touch}
/* ADR-772: hub body children keep their natural height and the body scrolls (the standalone
   panels' behaviour). Without this, the rows whose own overflow is not visible-by-default —
   the build category / tier tab strips and the piece grid — are the only shrinkable children
   in the column and get crushed to slivers whenever a tab's content is taller than the body,
   while the details section (overflow visible) keeps its full height. */
.gm-hub-body>*{flex-shrink:0}
@media (max-width:700px){.gm-hub-wrap{flex-direction:column}.gm-hub-rail{flex-direction:row;flex-wrap:wrap;flex:0 0 auto}.gm-hub-rail button{flex:1 1 30%;justify-content:center}.gm-hub-rail button .gm-hub-label{display:none}}
/* ADR-770: the top-right cluster reads as one designed unit — the menubar row tucks directly
   under the minimap card (--mmh, set only while the map is actually on screen) sharing its
   corner radius, border weight and soft shadow. */
#game-menubar{position:absolute;top:calc(6px + var(--sat,0px) + var(--mmh,0px));right:calc(6px + var(--sar,0px));z-index:12;display:flex;gap:6px;pointer-events:auto}
#game-menubar button{width:44px;height:44px;border-radius:14px;border:2px solid #3B2433;background:rgba(246,234,210,.92);box-shadow:0 2px 8px rgba(0,0,0,.30);font:20px system-ui,sans-serif;padding:0;touch-action:manipulation;cursor:pointer}
#game-menubar button:focus-visible{outline:3px solid #FFD45A}
#game-menubar .gm-more{display:none}
#game-menubar button[data-badge]{position:relative}#game-menubar button[data-badge]::after{content:attr(data-badge);position:absolute;top:-5px;right:-5px;min-width:16px;height:16px;padding:0 3px;box-sizing:border-box;border-radius:8px;background:#D9412B;color:#fff;font:700 11px/16px system-ui,sans-serif;pointer-events:none}
/* ADR-133: on phones (coarse pointer, short landscape) only the primary menus + "More" + Menu show; the rest fold behind More */
@media (pointer:coarse) and (max-height:500px),(max-width:700px){#game-menubar{gap:4px}#game-menubar button{width:44px;height:44px;font-size:18px;background:rgba(246,234,210,.72)}
#game-menubar .gm-more{display:block}#game-menubar:not([data-expanded=true]) .gm-secondary{display:none}}
/* ADR-821: Dedicated PC & Xbox wide-screen layouts (>= 960x600). Mobile phones (< 960px wide or < 600px tall) never match and stay 100% untouched. */
@media (min-width:960px) and (min-height:600px){
  .gm-modal{padding:14px 18px;background:rgba(12,9,7,.62)}
  .gm-panel{padding:16px 20px;gap:12px;border-radius:16px;box-shadow:0 6px 0 #432C24,0 16px 38px rgba(0,0,0,.48)}
  .gm-panel header{padding-bottom:8px;border-bottom:2px solid rgba(116,67,44,.28)}
  .gm-panel h2{font-size:22px;letter-spacing:.2px}
  .gm-panel .hint{padding-top:6px;border-top:1px solid rgba(116,67,44,.22);font-size:12.5px;opacity:.9}
  /* Unified Game Hub: balanced wide shell with framed left tab rail and generous workspace */
  .gm-panel.gm-hub{width:min(1340px,95vw);max-width:min(1340px,95vw);max-height:calc(100dvh - 28px)}
  .gm-panel.gm-hub .gm-hub-wrap{gap:16px}
  .gm-panel.gm-hub .gm-hub-rail{flex:0 0 172px;gap:7px;padding-right:14px;border-right:2px solid rgba(116,67,44,.26)}
  .gm-panel.gm-hub .gm-hub-rail button{padding:8px 12px;min-height:46px;font-size:15.5px;border-radius:12px}
  .gm-panel.gm-hub .gm-hub-body{gap:10px;padding-right:2px}
  /* World Map tab & standalone map: fill almost the entire viewport so PC/Xbox players see far more of the world */
  .gm-panel.gm-hub[data-active-tab="map"]{width:min(1440px,96vw);max-width:min(1440px,96vw);height:min(880px,calc(100dvh - 28px))}
  .gm-panel.gm-hub[data-active-tab="map"] .gm-hub-body{overflow-y:hidden;padding-right:0}
  .gm-panel.gm-hub[data-active-tab="map"] .gm-hub-body > [data-role=world-map]{flex:1 1 auto;min-height:0}
  .gm-modal[data-menu="map"] .gm-panel{width:min(1380px,96vw);max-width:min(1380px,96vw);height:min(860px,calc(100dvh - 28px))}
  .gm-modal[data-menu="map"] .gm-panel > [data-role=body]{flex:1 1 auto;min-height:0;overflow:hidden}
  /* Standalone wide modals: Guide, Character, Trade, Wardrobe, Worker, Camper, Settings, Chat */
  .gm-modal[data-menu="guide"] .gm-panel{width:min(1140px,94vw);max-width:min(1140px,94vw)}
  .gm-modal[data-menu="character"] .gm-panel{width:min(940px,94vw);max-width:min(940px,94vw)}
  .gm-modal[data-menu="trade"] .gm-panel,.gm-modal[data-menu="wardrobe"] .gm-panel,.gm-modal[data-menu="worker"] .gm-panel,.gm-panel[data-panel="camper-station"]{width:min(1160px,95vw);max-width:min(1160px,95vw)}
  .gm-modal[data-menu="settings"] .gm-panel,.gm-modal[data-menu="chat"] .gm-panel{width:min(780px,94vw);max-width:min(780px,94vw)}
  .gm-modal[data-menu="pause"] .gm-panel{width:min(540px,90vw);max-width:min(540px,90vw)}
  .gm-modal[data-menu="pause"] .gm-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
}`;
/** Menu bar entries that stay visible on phones; the rest fold behind "More" (ADR-133). */
export const PRIMARY_BAR_MENUS: ReadonlySet<string> = new Set(["inventory", "build"]);

/** Sendable ChatChannel ids (@engine/net ChatChannel: Global 0, Local 1, Party 2, Clan 3, Trade 4). */
export const CHAT_CHANNELS: readonly [string, number][] = [["Local", 1], ["Global", 0], ["Party", 2], ["Clan", 3], ["Trade", 4], ["Whisper", 5]];

export interface GameMenusOptions {
  root: HTMLElement;
  /** ADR-117 audio mixer controls (Settings volume rows). */
  audio?: AudioControls;
  /** ADR-214 visual-effects settings rows. */
  fx?: FxControls;
  input?: ContextStack;
  /** "Quit to main menu": caller exits fullscreen and returns to the main menu. */
  onQuit: () => void;
  /** ADR-727: the local player's survival chronicle (rendered in the Guide). */
  chronicle?: () => ChronicleEntry[] | undefined;
  /** Session entry (P2P / dedicated): shown in the pause menu when set. */
  session?: () => SessionInfo | undefined;
  /** Chat send hook: main.ts wires it to NetClient.chat (core ChatServer). `channel` is a ChatChannel id. */
  onChat?: (text: string, channel: number, to?: number) => void;
  /** Real gameplay data + command sender for the inventory/crafting/build/character/party/clan/trade panels. */
  gameplay?: GameplaySource;
  /** World-map panel body (world-map.ts): built fresh on each open so its canvas loop starts with the panel. */
  mapBody?: () => Node[];
  /** ADR-691: notified when the pause menu, guide, or world map opens or closes (hostiles stand down while open). */
  onUiShield?: (open: boolean | number) => void;
  /**
   * "Delete my progress" in Settings (ADR-099): what deleting means in the current mode (singleplayer save, or your
   * character on this server). `run` returns the message to show; throw to show an error. undefined = no entry.
   */
  /** Settings → Graphics quality (render preset, persisted by @engine/render): apply to the live renderer. */
  setQuality?: (p: QualityPreset) => void;
  /** ADR-116: the live renderer's quality controller (Auto label + detected tier). */
  /** ADR-121: the current world's rules (read-only in game; set for new worlds in the main menu Settings). */
  worldRules?: () => { hordes: boolean; hordeGraceDays: number; aiHumans: boolean; zombies: boolean; creative: boolean; hardcore: boolean } | undefined;
  qualityInfo?: () => { autoLabel(): string; detected?: { name: string; klass: string; remembered: boolean } | undefined } | undefined;
  deleteProgress?: () => { label: string; message: string; settingsOption: boolean; run: (o: { resetSettings: boolean }) => Promise<string> } | undefined;
  showMenuBar?: boolean;
  getGamepads?: UINavOptions["getGamepads"];
  pollGamepads?: boolean;
}
type UINavOptions = ConstructorParameters<typeof UINav>[0];

export class GameMenus {
  readonly nav: UINav; readonly bar: HTMLElement | undefined; private chatLog: { text: string; chan: string }[] = []; private chatChannel = 1; private whisperTo = 0; private statusLine = ""; private uiShieldOpen = 0;
  /** ADR-691: pause menu, guide, or world map anywhere on the stack = the player is reading.
   *  ADR-873: the level is reported — 2 while the Guide is open (full shield: hostiles stand down AND
   *  hunger, thirst and temperature stop worsening), 1 for the pause menu / world map alone (hostiles
   *  stand down, as before), 0 when none is open. */
  private syncUiShield(): void {
    const guide = this.nav.isOpenId("guide");
    const menu = this.nav.isOpenId("pause") || this.nav.isOpenId("map") || (this.nav.isOpenId("hub") && this.hubTab === "map");
    const open = guide ? 2 : menu ? 1 : 0;
    if (open === this.uiShieldOpen) return;
    this.uiShieldOpen = open; this.o.onUiShield?.(open);
  }
  constructor(private readonly o: GameMenusOptions) {
    if (!document.getElementById("gm-style")) { const st = document.createElement("style"); st.id = "gm-style"; st.textContent = CSS; document.head.append(st); }
    const hotkeys: Record<string, () => void> = {};
    for (const m of GAME_MENUS) for (const k of m.hotkeys) hotkeys[k] = () => this.toggle(m.id); // ADR-762: toggle() routes hub menus to the hub
    // ADR-762: onPage keys off eff (the active hub tab when the top modal is the hub), not top.
    this.nav = new UINav({ root: o.root, onPause: () => this.pause(), onStackChange: () => this.syncUiShield(), onPage: (d, kind) => { const top = this.nav.top; const eff = top === "hub" ? this.hubTab : top; if (eff === "inventory" && pageContainer(d)) this.refresh(); else if (eff === "skills") { pageSkillCategory(d); this.refresh(); } else cycleTabs(this.nav, d, kind ?? "tab"); }, ...(o.input ? { input: o.input } : {}), hotkeys, ...(o.getGamepads ? { getGamepads: o.getGamepads } : {}), ...(o.pollGamepads !== undefined ? { pollGamepads: o.pollGamepads } : {}) });
    if (o.showMenuBar !== false) {
      const bar = document.createElement("nav"); bar.id = "game-menubar"; bar.setAttribute("aria-label", "Game menus");
      const add = (id: string, icon: string, title: string, fn: () => void): void => { const b = document.createElement("button"); b.type = "button"; b.dataset["open"] = id; b.dataset["tip"] = title; b.setAttribute("aria-label", title); if (isIconFile(icon)) b.append(iconImg(icon, 24, title)); else b.textContent = icon; b.addEventListener("pointerdown", (e) => e.stopPropagation()); b.addEventListener("click", (e) => { e.stopPropagation(); fn(); }); bar.append(b); };
      // ADR-762: the bar keeps the bag (opens the unified window), Chat, and Menu — every other
      // menu lives inside the hub now, so the old per-menu buttons and the "More" fold are gone.
      const inv = GAME_MENUS.find((m) => m.id === "inventory")!;
      add("inventory", inv.icon, "Game window", () => this.toggle("inventory"));
      const chat = GAME_MENUS.find((m) => m.id === "chat")!;
      add("chat", chat.icon, chat.title, () => this.toggle("chat"));
      add("pause", "☰", "Menu", () => this.pause());
      o.root.append(bar); this.bar = bar;
    }
  }
  /**
   * ADR-846: warm the first-open costs of the game window in idle time (see panel-warm.ts): the icon-key set, then the Inventory and Crafting
   * builders (built into a DETACHED element and dropped — refresh() already builds panels that way), then the Map body. Idempotent; never runs
   * while a menu is open or the tab is hidden; a failing unit is skipped.
   */
  startWarm(opts: WarmOptions = {}): () => void {
    if (this.warmCancel) return this.warmCancel;
    // ADR-860: the detached panel builds and the map build are one-shot units (one synchronous
    // DOM construction each — they cannot slice themselves), so the queue starts them only in
    // a genuinely idle slot or on a timeout slot with frames in budget; the icon warmer is
    // sliceable and keeps its bounded-step behaviour in any slot.
    const detached = (id: GameplayPanel): WarmUnit => ({ name: id, oneShot: true, run: () => { if (this.o.gameplay) { const host = document.createElement("div"); host.append(...this.gameplayNodes(id)); } return true; } });
    const icons = createIconWarmer();
    const units: WarmUnit[] = [
      { name: "icons", run: (ms) => icons.step(ms) },
      detached("inventory"), detached("crafting"),
      { name: "map", oneShot: true, run: () => { if (this.o.mapBody) { const host = document.createElement("div"); host.append(...this.o.mapBody()); } return true; } },
    ];
    this.warmCancel = runWarmQueue(units, { paused: () => this.nav.isOpen || (typeof document !== "undefined" && document.visibilityState === "hidden"), ...opts });
    return this.warmCancel;
  }
  private warmCancel: (() => void) | undefined;
  destroy(): void { this.warmCancel?.(); if (this.uiShieldOpen) { this.uiShieldOpen = 0; this.o.onUiShield?.(0); } this.nav.destroy(); this.bar?.remove(); }

  private panel(id: string, title: string, body: Node[], buttons: [string, () => void, (string | undefined)?, (string | undefined)?][] = []): HTMLElement {
    const m = document.createElement("div"); m.className = "gm-modal";
    m.addEventListener("pointerdown", (e) => { if (e.target === m) this.nav.close(); }); // tap outside closes
    const p = document.createElement("div"); p.className = "gm-panel"; p.setAttribute("aria-label", title);
    const camper = id === "camper"; if (camper) { p.dataset["panel"] = "camper-station"; p.dataset["key"] = String(this.camperTarget ?? 0); }
    const h = document.createElement("header"); if (camper) h.dataset["role"] = "title"; const h2 = document.createElement("h2"); h2.textContent = title;
    const x = document.createElement("button"); x.type = "button"; x.className = "alt"; x.dataset["role"] = "close"; x.setAttribute("aria-label", `Close ${title}`); x.dataset["tip"] = "Close (B)"; if (camper) x.dataset["key"] = "close"; x.textContent = "✕"; x.addEventListener("pointerdown", (e) => e.stopPropagation()); x.addEventListener("click", () => this.nav.close());
    h.append(h2, x);
    const b = document.createElement("div"); b.dataset["role"] = "body"; if (!camper) b.style.cssText = "display:flex;flex-direction:column;gap:8px"; /* camper: grid areas from gameplay-panels.css */ b.append(...body);
    const actions = document.createElement("div"); actions.className = "gm-grid";
    for (const [t, fn, cls, icon] of buttons) { const bt = document.createElement("button"); bt.type = "button"; if (icon) bt.append(iconImg(icon, 20, t)); bt.append(document.createTextNode(t)); if (cls) bt.className = cls; bt.dataset["action"] = t; bt.addEventListener("pointerdown", (e) => e.stopPropagation()); bt.addEventListener("click", fn); actions.append(bt); }
    p.append(h, b); if (buttons.length) p.append(actions);
    const hint = document.createElement("div"); hint.className = "hint"; hint.textContent = "Tap · Tab/arrows + Enter, Esc back · D-pad + A, B back"; p.append(hint);
    m.append(p); m.dataset["menu"] = id; return m;
  }
  /** ADR-198: Settings → Error log. Plain buttons in the modal, so ui-nav's focus layer makes them D-pad / A / B navigable. */
  private errorLogPanel(): HTMLElement {
    const log = errorLog(), entries = log.list();
    const pre = document.createElement("pre"); pre.dataset["role"] = "error-log";
    pre.style.cssText = "margin:0;max-height:45vh;overflow:auto;white-space:pre-wrap;word-break:break-word;font:12px/1.35 ui-monospace,monospace;background:#FFFAF0;border:2px solid #74432C;border-radius:8px;padding:8px";
    pre.textContent = entries.length ? [...entries].reverse().map((e) => `${new Date(e.t).toLocaleString()}  ${e.code}  ${e.kind}${e.count > 1 ? ` ×${e.count}` : ""}\n${e.message.split("\n").slice(0, 3).join("\n")}`).join("\n\n") : "No errors recorded. 🎉";
    const status = this.para(`${entries.length} entr${entries.length === 1 ? "y" : "ies"} · build ${entries[0]?.build ?? ""}`); status.dataset["role"] = "status";
    const copy = (): void => { const t = log.text(); const done = (ok: boolean): void => { status.textContent = ok ? "Copied — paste it into your bug report." : "Copy blocked — select the text above and copy it."; };
      try { void navigator.clipboard.writeText(t).then(() => done(true), () => done(false)); } catch { done(false); } };
    return this.panel("error-log", "Error log", [status, pre], [["Copy", copy], ["Clear", () => { log.clear(); this.nav.close(); }, "alt"], ["Back", () => this.nav.close(), "alt"]]);
  }
  private para(t: string): HTMLElement { const p = document.createElement("p"); p.textContent = t; return p; }

  /** ADR-172: unread / pending count on a menu-bar button (chat lines, party / clan invites); mirrored on ⋯ when it is a collapsed secondary button. 0 clears. */
  setBadge(id: string, n: number): void {
    if (n > 0) this.badges.set(id, n); else this.badges.delete(id);
    // ADR-762: a hub tab's badge shows on its rail button (when the hub is open) and as a dot on
    // the bag button, so invites stay visible from the HUD now the per-menu bar buttons are gone.
    const rail = this.o.root.querySelector<HTMLElement>(`[data-hub-tab="${id}"]`);
    if (rail) { if (n > 0) rail.dataset["badge"] = n > 9 ? "9+" : String(n); else delete rail.dataset["badge"]; }
    const bar = this.bar; if (!bar) return;
    const b = bar.querySelector<HTMLElement>(`[data-open="${id}"]`); if (b) { if (n > 0) b.dataset["badge"] = n > 9 ? "9+" : String(n); else delete b.dataset["badge"]; }
    const bag = bar.querySelector<HTMLElement>('[data-open="inventory"]');
    if (bag) { if ([...this.badges.keys()].some((k) => HUB_MENUS.includes(k))) bag.dataset["badge"] = "•"; else delete bag.dataset["badge"]; }
  }
  badge(id: string): number { return this.badges.get(id) ?? 0; }
  private badges = new Map<string, number>();
  build(id: string): HTMLElement {
    if (id === "chat" && this.badges.has("chat")) this.setBadge("chat", 0);
    if (id === "hub") return this.hubPanel();
    if (id === "pause") return this.pausePanel();
    if (id === "guide") return this.guidePanel();
    if (id === "settings") return this.settingsPanel();
    if (id === "chat") return this.chatPanel();
    if (id === "delete-progress") return this.deletePanel();
    if (id === "error-log") return this.errorLogPanel();
    if (id === "session") { const s = this.o.session?.(); return this.panel("session", "Session", s ? sessionBody(s, (t) => this.para(t)) : [this.para("Not in a shared session.")],
      s ? [...(s.actions?.() ?? []).map(([t, fn]): [string, () => void] => [t, () => { this.nav.closeAll(); fn(); }]), [s.leaveLabel, () => { this.nav.closeAll(); s.onLeave(); }, "alt"]] : []); }
    const m = GAME_MENUS.find((d) => d.id === id); if (!m) throw new Error(`unknown menu ${id}`);
    if (id === "map" && this.o.mapBody) return this.panel(id, m.title, this.o.mapBody());
    if (this.o.gameplay && (GAMEPLAY_PANELS as readonly string[]).includes(id)) return this.panel(id, this.panelTitle(id, m.title), this.gameplayNodes(id as GameplayPanel));
    return this.panel(id, m.title, [this.para(m.text)]);
  }
  private gameplayNodes(id: GameplayPanel): Node[] {
    const status = this.para(this.statusLine); status.dataset["role"] = "status"; status.setAttribute("aria-live", "polite");
    return [status, ...gameplayBody(id, { ...this.o.gameplay!, stall: () => this.stallTarget ?? this.o.gameplay!.stall?.(), camper: () => this.camperTarget, station: () => this.stationTarget, pet: () => this.petTarget, selectPet: (e) => this.selectPet(e), mount: () => this.mountTarget, paint: () => this.paintTarget, thermostat: () => this.thermostatTarget, openSaddlebag: (m) => this.openStorage(m), worker: () => this.workerTarget, selectWorker: (e) => this.selectWorker(e), crewStation: () => this.crewStationMode }, { para: (t) => this.para(t), rerender: () => this.refresh(), status: (t) => { this.statusLine = t; }, close: () => this.nav.closeAll() })];
  }
  /** Re-render the open gameplay panel from live world state by diffing (only changed nodes are touched, focus kept).
   *  No-op when no gameplay panel is open. Returns the number of DOM mutations. */
  /** ADR-205: set the open gameplay panel's status line (e.g. a friendly server-reject text) and re-render. */
  notice(text: string): void { this.statusLine = text; this.refresh(); }
  /** ADR-390: inventory window title is the open container's display name (or "Inventory"). */
  private panelTitle(id: string, fallback: string): string {
    if (id !== "inventory" || !this.o.gameplay) return fallback;
    const c = this.o.gameplay.ctx(); if (!c) return fallback;
    return inventoryPanelTitle(c.world, c.player);
  }
  private applyPanelTitle(id: string, title: string): void {
    const p = this.o.root.querySelector<HTMLElement>(`[data-menu="${id}"] .gm-panel`); if (!p) return;
    p.setAttribute("aria-label", title);
    const h2 = p.querySelector("header h2"); if (h2) h2.textContent = title;
    const close = p.querySelector<HTMLElement>('[data-role=close]'); if (close) close.setAttribute("aria-label", `Close ${title}`);
  }
  refresh(): number {
    const id = this.nav.top; if (!id || !this.o.gameplay) return 0;
    if (id === "hub") { // ADR-762: morph the hub's active tab content in place
      const tab = this.hubTab; if (!(GAMEPLAY_PANELS as readonly string[]).includes(tab)) return 0;
      const body = this.o.root.querySelector<HTMLElement>('[data-menu="hub"] .gm-hub-body'); if (!body) return 0;
      const next = body.cloneNode(false) as HTMLElement; next.append(...this.gameplayNodes(tab as GameplayPanel));
      const n = morph(body, next);
      if (tab === "inventory") this.applyHubTitle(this.panelTitle("inventory", "Inventory"));
      return n;
    }
    if (!(GAMEPLAY_PANELS as readonly string[]).includes(id)) return 0;
    const body = this.o.root.querySelector<HTMLElement>(`[data-menu="${id}"] [data-role=body]`); if (!body) return 0;
    const next = body.cloneNode(false) as HTMLElement; next.append(...this.gameplayNodes(id as GameplayPanel));
    const n = morph(body, next);
    if (id === "inventory") this.applyPanelTitle(id, this.panelTitle(id, "Inventory"));
    return n;
  }
  /** Open the trade panel on a specific stall (interact). */
  openStall(stall: number): void { this.stallTarget = stall; this.o.gameplay?.send(openStallIntent(stall)); if (this.nav.top === "trade") this.refresh(); else this.nav.open("trade", this.build("trade")); }
  stallTarget: number | undefined;
  /** Open the camper station panel on a vehicle (gameplay.vehicleStationOpened event); asks the server to open its storage. */
  openCamper(vehicle: number): void {
    this.camperTarget = vehicle; this.o.gameplay?.send(openContainerIntent(vehicle));
    if (this.nav.top === "camper") { this.o.root.querySelector<HTMLElement>("[data-panel=camper-station]")?.setAttribute("data-key", String(vehicle)); this.refresh(); } else this.nav.open("camper", this.build("camper"));
  }
  camperTarget: number | undefined;
  /** ADR-160: open a loot bag by hand (Interact / click): ask the server to open it and show it in the inventory panel. */
  openLoot(bag: number): void { this.o.gameplay?.send(openContainerIntent(bag as never)); if (this.nav.top === "inventory") this.refresh(); else this.open("inventory"); }
  /** Open a plain base-storage piece (chest, box, shelf) the same way: ask the server to open its Storage
   *  attachment and show it in the inventory panel once its Container replicates (panel refreshes 4×/s). */
  openStorage(piece: number): void { this.o.gameplay?.send(openContainerIntent(piece as never)); if (this.nav.top === "inventory") this.refresh(); else this.open("inventory"); }
  /** ADR-136: open a station's crafting panel (Interact near a workbench, forge, campfire …). */
  openStation(entity: number, kind: number): void {
    this.stationTarget = { entity, kind }; if (kind === 1 || kind === 3) this.o.gameplay?.send(openContainerIntent(entity)); // fired: fuel deposits need the container open
    if (this.nav.top === "station") this.refresh(); else this.nav.open("station", this.build("station"));
  }
  stationTarget: { entity: number; kind: number } | undefined;
  /** ADR-145: open the pet panel on a pet / tameable animal (Interact next to it); asks the server to open an owned pet's bag. */
  openPet(pet: number | undefined): void {
    this.selectPet(pet);
    if (this.nav.top === "pet") this.refresh(); else this.nav.open("pet", this.build("pet"), () => this.closePetBag());
  }
  selectPet(pet: number | undefined): void {
    this.petTarget = pet; const c = this.o.gameplay?.ctx();
    if (pet === undefined || !c || !isPetOwner(c.world, c.player, pet as never)) return;
    const now = performance.now(); if (this.petOpenAt.pet === pet && now - this.petOpenAt.t < 800) return; // the panel re-asks until the bag replicates
    this.petOpenAt = { pet, t: now }; this.o.gameplay?.send(openContainerIntent(pet as never));
  }
  private petOpenAt = { pet: -1, t: 0 };
  /** ADR-319: open the mount panel on a mount / wild rideable animal (Mount.Menu next to it, or riding). */
  openMount(m: number): void { this.mountTarget = m; if (this.nav.top === "mount") this.refresh(); else this.nav.open("mount", this.build("mount")); }
  mountTarget: number | undefined;
  /** ADR-771: open the Paint panel on a build piece (Use on it with the paint brush in hand). */
  openPaint(piece: number): void { this.paintTarget = piece; if (this.nav.top === "paint") this.refresh(); else this.nav.open("paint", this.build("paint")); }
  paintTarget: number | undefined;
  /** Open the minimal Thermostat control panel for a powered heater or air conditioner. */
  openThermostat(piece: number): void { if (this.nav.top !== "thermostat" || this.thermostatTarget !== piece) this.statusLine = ""; this.thermostatTarget = piece; if (this.nav.top === "thermostat") this.refresh(); else this.nav.open("thermostat", this.build("thermostat")); }
  thermostatTarget: number | undefined;
  /** Task 22: open the worker panel on an AI human (Interact next to it); no bag to open, unlike pets. */
  openWorker(worker: number | undefined): void {
    this.crewStationMode = false;
    this.selectWorker(worker);
    if (this.nav.top === "worker") this.refresh(); else this.nav.open("worker", this.build("worker"));
  }
  selectWorker(worker: number | undefined): void { this.workerTarget = worker; }
  workerTarget: number | undefined;
  /** ADR-763: the worker panel is showing the Crew Station roster (opened at a crew_board piece). */
  crewStationMode = false;
  /** ADR-763: open the crew roster at a Crew Station: the worker panel with no single worker picked. */
  openCrewStation(): void {
    this.crewStationMode = true;
    this.selectWorker(undefined);
    if (this.nav.top === "worker") this.refresh(); else this.nav.open("worker", this.build("worker"));
  }
  /** Closing the pet panel closes the pet's bag on the server (so it stops replicating and the pack panel is normal again). */
  private closePetBag(): void { const c = this.o.gameplay?.ctx(); const v = c?.world.isRegistered(Viewing) ? c.world.getField(c.player, Viewing, "container") : undefined;
    if (v !== undefined && c!.world.isRegistered(Pet) && c!.world.has(v as never, Pet)) this.o.gameplay?.send(closeContainerIntent()); this.petOpenAt = { pet: -1, t: 0 }; }
  petTarget: number | undefined;
  /** Append an incoming chat line (from NetClient.chat). */
  /** `channel`: ChatChannel number (1 global … 5 whisper) or omitted for client/system lines -> `data-chan`. */
  /** `notify` (ADR-172): count it on the chat button's unread badge while the chat panel is closed (main.ts: not for your own lines). */
  pushChat(line: string, channel?: number, notify = false): void {
    if (notify && this.nav.top !== "chat") this.setBadge("chat", this.badge("chat") + 1);
    this.chatLog.push({ text: line, chan: (channel === undefined ? undefined : CHAT_CHAN_NAMES[channel]) ?? "system" }); if (this.chatLog.length > 200) this.chatLog.splice(0, this.chatLog.length - 200);
    const log = this.o.root.querySelector<HTMLElement>("[data-menu=chat] [data-role=chat-log]"); if (log) { const lp = this.para(line); lp.dataset["chan"] = this.chatLog.at(-1)!.chan; log.append(lp); log.scrollTop = log.scrollHeight; }
  }
  toggle(id: string): void {
    if (HUB_MENUS.includes(id)) { // ADR-762: hub menus toggle the unified window on their tab
      if (this.nav.top === "hub" && this.hubTab === id) this.nav.close();
      else this.openHub(id);
      return;
    }
    if (id === "trade") this.stallTarget = undefined; this.nav.toggle(id, () => this.build(id), id === "pet" ? () => this.closePetBag() : undefined);
  }
  open(id: string): void { if (HUB_MENUS.includes(id)) { this.openHub(id); return; } this.nav.open(id, this.build(id)); }
  /** ADR-762: the unified game window's active tab. */
  hubTab = "inventory";
  /** Open the unified window on a tab (or switch to it when already open). */
  openHub(tab: string): void {
    this.hubTab = HUB_MENUS.includes(tab) ? tab : "inventory";
    if (this.nav.top === "hub") this.setHubTab(this.hubTab);
    else {
      this.nav.open("hub", this.build("hub"), () => this.closePetBag());
      // ADR-762: land pad/keyboard focus in the section's content, not on the rail or the close
      // button (a plain focus() call, so the panels' focus handlers — slot selection, hint
      // rebuilds — run exactly as if the player had stepped there with the D-pad).
      // ADR-846: preventScroll — the first control sits at the top of the body (nothing to scroll into view), and a plain focus() forced a synchronous layout (33-59 ms on a 4x phone).
      this.nav.stack_top()?.querySelector<HTMLElement>('.gm-hub-body button:not([disabled]), .gm-hub-body input:not([disabled])')?.focus({ preventScroll: true });
      this.nav.hints(); // the focus may have re-rendered the section (slot selection) — rebuild the pad hints from the settled DOM
    }
  }
  private applyHubTitle(title: string): void {
    const p = this.o.root.querySelector<HTMLElement>('[data-menu="hub"] .gm-panel'); if (!p) return;
    p.setAttribute("aria-label", title);
    const h2 = p.querySelector("header h2"); if (h2) h2.textContent = title;
  }
  /** Switch the hub's tab: rebuild the rail states, title, and content in place. */
  private setHubTab(tab: string): void {
    this.hubTab = tab;
    const root = this.o.root;
    const hubEl = root.querySelector<HTMLElement>('[data-menu="hub"] .gm-panel.gm-hub');
    if (hubEl) hubEl.dataset["activeTab"] = tab;
    root.querySelectorAll<HTMLElement>("[data-hub-tab]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset["hubTab"] === tab)));
    const m = GAME_MENUS.find((d) => d.id === tab);
    this.applyHubTitle(tab === "inventory" ? this.panelTitle("inventory", "Inventory") : (m?.title ?? "Game"));
    const body = root.querySelector<HTMLElement>('[data-menu="hub"] .gm-hub-body'); if (!body) return;
    body.replaceChildren(...this.hubTabNodes(tab));
    this.syncUiShield();
  }
  private hubTabNodes(tab: string): Node[] {
    if (tab === "map") return this.o.mapBody ? this.o.mapBody() : [this.para("The world map is unavailable here.")];
    if (this.o.gameplay && (GAMEPLAY_PANELS as readonly string[]).includes(tab)) return this.gameplayNodes(tab as GameplayPanel);
    const m = GAME_MENUS.find((d) => d.id === tab);
    return [this.para(m?.text ?? "")];
  }
  /** ADR-762: the unified game window — tab rail + the active tab's content, one modal. */
  private hubPanel(): HTMLElement {
    const modal = document.createElement("div"); modal.className = "gm-modal"; modal.dataset["menu"] = "hub";
    modal.addEventListener("pointerdown", (e) => { if (e.target === modal) this.nav.close(); });
    const p = document.createElement("div"); p.className = "gm-panel gm-hub";
    const tab = this.hubTab;
    p.dataset["activeTab"] = tab;
    const m0 = GAME_MENUS.find((d) => d.id === tab);
    p.setAttribute("aria-label", tab === "inventory" ? this.panelTitle("inventory", "Inventory") : (m0?.title ?? "Game"));
    const h = document.createElement("header");
    const h2 = document.createElement("h2"); h2.textContent = tab === "inventory" ? this.panelTitle("inventory", "Inventory") : (m0?.title ?? "Game");
    const x = document.createElement("button"); x.type = "button"; x.className = "alt"; x.dataset["role"] = "close"; x.setAttribute("aria-label", "Close"); x.dataset["tip"] = "Close (B)"; x.textContent = "✕";
    x.addEventListener("pointerdown", (e) => e.stopPropagation()); x.addEventListener("click", () => this.nav.close());
    h.append(h2, x);
    const wrap = document.createElement("div"); wrap.className = "gm-hub-wrap";
    const rail = document.createElement("div"); rail.className = "gm-hub-rail"; rail.dataset["tabs"] = "tab"; rail.setAttribute("aria-label", "Game window sections");
    for (const id of HUB_MENUS) {
      const m = GAME_MENUS.find((d) => d.id === id)!;
      const b = document.createElement("button"); b.type = "button"; b.dataset["hubTab"] = id; b.dataset["key"] = id;
      b.setAttribute("aria-pressed", String(id === tab)); b.setAttribute("aria-label", m.title); b.dataset["tip"] = m.title;
      if (isIconFile(m.icon)) b.append(iconImg(m.icon, 24, m.title));
      const label = document.createElement("span"); label.className = "gm-hub-label"; label.textContent = m.title; b.append(label);
      const badge = this.badges.get(id); if (badge) b.dataset["badge"] = badge > 9 ? "9+" : String(badge);
      b.addEventListener("pointerdown", (e) => e.stopPropagation());
      b.addEventListener("click", () => this.setHubTab(id));
      rail.append(b);
    }
    // ADR-768: the body carries the standard panel role "body" (the .gm-hub-body class keeps the
    // hub layout) — gameplay-panels.css keys every panel content rule (item icons inside the
    // slot / recipe / build buttons, grids, detail panes) on [data-role=body], so a hub-only
    // role left the hub's buttons bare. Hub code finds this element by its class instead.
    const body = document.createElement("div"); body.className = "gm-hub-body"; body.dataset["role"] = "body";
    body.append(...this.hubTabNodes(tab));
    // ADR-762: opening the hub lands pad/keyboard focus in the section's content (UINav focuses
    // [autofocus] first), not on the rail or the close button — the rail stays one D-pad step away.
    // (focus lands in the body via openHub's post-open focus — see there)
    wrap.append(rail, body);
    const hint = document.createElement("div"); hint.className = "hint"; hint.textContent = "Tap a section · LB/RB switches sections · Esc back · D-pad + A, B back";
    p.append(h, wrap, hint);
    modal.append(p);
    return modal;
  }
  pause(): void { if (this.nav.top === "pause") return; this.nav.open("pause", this.build("pause")); }
  /** ADR-363: the guide opens stacked over the pause menu (Esc / ✕ / B closes back to pause; the pause
   *  menu stays in the stack, so singleplayer pause — main.ts keys it on isOpenId("pause") — is preserved). */
  private guidePanel(): HTMLElement {
    // ADR-498: the in-game Guide carries the journal — the local player's discoveries, read fresh on
    // each open (the panel is built per open, so the list is current). The boot panel has no player
    // and passes no journal, so it keeps the 15 static sections.
    const c = this.o.gameplay?.ctx();
    // ADR-892: the journal lists major geological discoveries once each (minor ponds, small crags,
    // hot springs and repeat per-chunk entries of one feature are not listed).
    const journal = c ? visibleDiscoveries(c.world.seed, discoveriesOf(c.world, c.player)) : undefined;
    // ADR-871: pass live field-manual context (season, weather, air temp, clock, world rules, active input device).
    let live: GuideLiveContext | undefined;
    const rules = this.o.worldRules?.();
    const rawInp = this.o.input as ({ activeDevice?: { deviceClass?: string }; bindings?: BindingSource["bindings"]; profile?: BindingSource["profile"] } | undefined);
    const dc = rawInp?.activeDevice?.deviceClass;
    const device: TutDevice | undefined = dc === "gamepad" || dc === "touch" || dc === "keyboardMouse" ? dc : undefined;
    const bindings: BindingSource | undefined = rawInp?.bindings ? { bindings: (d, ctx) => rawInp.bindings!(d, ctx), ...(rawInp.profile ? { profile: (d) => rawInp.profile!(d) } : {}) } : undefined;
    if (c) {
      let season: number | undefined; let weather: number | undefined; let airTempC: number | undefined; let hours: number | undefined;
      try {
        const days = dayCount();
        hours = dayHours();
        season = seasonAtDays(c.world, days).index;
        weather = c.world.env(Weather).kind;
        const tf = c.world.get(c.player, Transform);
        airTempC = hudAirTemp(c.world, days, undefined, tf ? { x: tf.x, y: tf.y } : undefined);
      } catch { /* world without full env singleton in minimal unit tests */ }
      live = { ...(season !== undefined ? { season } : {}), ...(weather !== undefined ? { weather } : {}), ...(airTempC !== undefined ? { airTempC } : {}), ...(hours !== undefined ? { hours } : {}), ...(rules ? { worldRules: rules } : {}), ...(device ? { device } : {}), ...(bindings ? { bindings } : {}) };
    } else if (rules || device || bindings) {
      live = { ...(rules ? { worldRules: rules } : {}), ...(device ? { device } : {}), ...(bindings ? { bindings } : {}) };
    }
    const el = this.panel("guide", "Guide", [buildGuidePanel(undefined, journal, this.o.chronicle?.(), c?.world.seed, live)]);
    // ADR-387: the Guide page header shows the book icon (runtime-painted, guide-art.ts) instead of
    // the bare heading — the same icon as the Guide's entry buttons.
    const h2 = el.querySelector("h2");
    if (h2) h2.prepend(iconImg(GUIDE_BOOK_ICON_FILE, 24, "Guide"), document.createTextNode(" "));
    return el;
  }

  private pausePanel(): HTMLElement {
    const items: [string, () => void, (string | undefined)?, (string | undefined)?][] = [["Resume", () => this.nav.close()]];
    if (this.o.session?.()) items.push(["Session", () => this.open("session")]); // ADR-236: multiplayer status / room code / leave live here, not over the game
    for (const m of GAME_MENUS) if (!CONTEXT_ONLY_MENUS.has(m.id) && !PAUSE_HIDDEN_MENUS.has(m.id)) items.push([m.title, () => this.open(m.id), undefined, m.id === "guide" ? GUIDE_BOOK_ICON_FILE : undefined]); // ADR-762: hub menus + AI Humans live in the game window / at the Crew Station, not in Pause
    items.push(["Quit to main menu", () => { this.nav.closeAll(); this.o.onQuit(); }, "alt"]);
    return this.panel("pause", "Paused", [], items);
  }
  private settingsPanel(): HTMLElement {
    const s = loadSettings();
    const hud = document.createElement("input"); hud.type = "checkbox"; hud.checked = s.showHud;
    const fs = document.createElement("input"); fs.type = "checkbox"; fs.checked = s.fullscreen;
    const l1 = document.createElement("label"); l1.append("Show HUD (next start)", hud);
    const l2 = document.createElement("label"); l2.append("Fullscreen when playing", fs);
    const th = document.createElement("input"); th.type = "checkbox"; th.checked = s.toolHints !== false; th.dataset["key"] = "tool-hints"; // ADR-126
    const l5 = document.createElement("label"); l5.append("Show tool needed near resources", th);
    const nt = document.createElement("input"); nt.type = "checkbox"; nt.checked = s.nameTags !== false; nt.dataset["key"] = "name-tags"; // ADR-173
    const l6 = document.createElement("label"); l6.append("Show player names", nt);
    const lw = document.createElement("input"); lw.type = "checkbox"; lw.checked = s.ledgeWarnings !== false; lw.dataset["key"] = "ledge-warnings"; // ADR-306
    const l8 = document.createElement("label"); l8.append("Hidden ledge warnings", lw);
    const mm = document.createElement("input"); mm.type = "checkbox"; mm.checked = s.minimap !== false; mm.dataset["key"] = "minimap"; // ADR-764
    const l9 = document.createElement("label"); l9.append("Show minimap", mm);
    const tu = tempUnitControl(s); const l7 = tu.el; // ADR-239/243: °F / °C toggle, first row
    const q = document.createElement("select");
    const qi = this.o.qualityInfo?.(); // ADR-116: Auto shows what it picked; the detected device tier is listed below
    for (const p of QUALITY_PRESETS) { const o = document.createElement("option"); o.value = p; o.textContent = p === "auto" ? (qi ? `${qi.autoLabel()} — adaptive` : "Auto (adaptive)") : p[0]!.toUpperCase() + p.slice(1); q.append(o); }
    q.value = loadPreset();
    const l3 = document.createElement("label"); l3.append("Graphics quality", q);
    if (qi?.detected) { const d = document.createElement("small"); d.dataset["role"] = "detected-tier"; d.style.cssText = "display:block;opacity:.75";
      d.textContent = `Detected: ${qi.detected.name[0]!.toUpperCase()}${qi.detected.name.slice(1)} (${qi.detected.klass}${qi.detected.remembered ? ", remembered" : ""})`; l3.append(d); }
    const del = this.o.deleteProgress?.();
    const wr = this.o.worldRules?.(); const l4 = document.createElement("small"); l4.dataset["role"] = "world-rules"; l4.style.cssText = "display:block;opacity:.8";
    // ADR-535: hordes read as effectively off when zombies are off — the director forces it (see hordes.ts).
    // ADR-539: predator packs run instead of hordes whenever hordes are off (zombies off or hordes off).
    l4.textContent = wr ? `This world: zombies ${wr.zombies ? "ON" : "OFF"} · zombie hordes ${wr.hordes && wr.zombies ? `ON (after ${wr.hordeGraceDays} in-game days)` : "OFF"} · predator packs ${!wr.zombies || !wr.hordes ? "ON" : "OFF"} · AI humans ${wr.aiHumans ? "ON" : "OFF"}${wr.creative ? " · CREATIVE" : ""}${wr.hardcore ? " · HARDCORE" : ""}` : ""; // ADR-580: creative shown when on
    return this.panel("settings", "Settings", [l7, l1, l2, l5, l6, l8, l9, l3, ...(wr ? [l4] : []), ...(this.o.fx ? [fxSettingsRows(this.o.fx)] : []), ...(this.o.audio ? [audioSettingsRows(this.o.audio)] : [])], [...(del ? [[del.label, () => this.open("delete-progress"), "alt"] as [string, () => void, string]] : []), ["🐞 Error log", () => this.open("error-log"), "alt"],["Save", () => { saveSettings({ ...loadSettings(), showHud: hud.checked, fullscreen: fs.checked, toolHints: th.checked, nameTags: nt.checked, ledgeWarnings: lw.checked, minimap: mm.checked, ...tu.patch() }); const qp = parsePreset(q.value) ?? DEFAULT_QUALITY_PRESET; savePreset(qp); this.o.setQuality?.(qp); this.nav.close(); }], ["Back", () => this.nav.close(), "alt"]]);
  }
  private deletePanel(): HTMLElement {
    const d = this.o.deleteProgress?.();
    if (!d) return this.panel("delete-progress", "Delete progress", [this.para("Nothing to delete here.")]);
    const c = deleteConfirm({ message: d.message, settingsOption: d.settingsOption, onCancel: () => this.nav.close(), onConfirm: (o) => d.run(o), ...(this.o.getGamepads ? { getGamepads: this.o.getGamepads as never } : {}) });
    return this.panel("delete-progress", d.label, [c.el]);
  }
  private chatPanel(): HTMLElement {
    const log = document.createElement("div"); log.dataset["role"] = "chat-log"; log.style.cssText = "max-height:30vh;overflow:auto;font-size:14px";
    for (const l of this.chatLog.slice(-50)) { const p = this.para(l.text); p.dataset["chan"] = l.chan; log.append(p); }
    const input = document.createElement("input"); input.dataset["role"] = "chat-input"; input.placeholder = "Say something…"; input.maxLength = 200; input.setAttribute("aria-label", "Chat message"); input.autofocus = true; bindTypingFullscreenExit(input); // Task 20: in-game chat is a fullscreen text field too
    const send = (): void => { const t = input.value.trim(); if (!t) return; if (this.chatChannel === 5 && !this.whisperTo) { this.pushChat("(pick who to whisper)"); return; }
      if (this.o.onChat) this.o.onChat(t, this.chatChannel, this.chatChannel === 5 ? this.whisperTo : undefined); else this.pushChat(t, this.chatChannel); input.value = ""; };
    /** Whisper picker: online directory (gameplay.onlinePlayer) + nearby players. */
    const picker = document.createElement("div"); picker.className = "gm-grid"; picker.dataset["role"] = "whisper-picker";
    const fillPicker = (): void => {
      picker.replaceChildren(); picker.hidden = this.chatChannel !== 5; const g = this.o.gameplay; const c = g?.ctx(); if (picker.hidden || !c) return;
      const ts = onlineTargets(c, g!.social); if (!ts.length) picker.append(this.para("Nobody online."));
      for (const t of ts.slice(0, 16)) { const b = document.createElement("button"); b.type = "button"; b.textContent = t.name; b.dataset["key"] = `whisper-${t.playerId}`; const on = t.playerId === this.whisperTo; b.className = on ? "" : "alt"; b.setAttribute("aria-pressed", String(on));
        b.addEventListener("pointerdown", (e) => e.stopPropagation()); b.addEventListener("click", () => { this.whisperTo = t.playerId; fillPicker(); }); picker.append(b); }
    };
    const chans = document.createElement("div"); chans.className = "gm-grid"; chans.dataset["role"] = "chat-channels"; chans.dataset["tabs"] = "tab";
    for (const [n, c] of CHAT_CHANNELS) { const b = document.createElement("button"); b.type = "button"; b.className = c === this.chatChannel ? "" : "alt"; b.textContent = n; b.dataset["key"] = `chan-${c}`; b.setAttribute("aria-pressed", String(c === this.chatChannel));
      b.addEventListener("pointerdown", (e) => e.stopPropagation()); b.addEventListener("click", () => { this.chatChannel = c; for (const o of Array.from(chans.children)) { const on = o === b; (o as HTMLElement).className = on ? "" : "alt"; o.setAttribute("aria-pressed", String(on)); } fillPicker(); }); chans.append(b); }
    fillPicker();
    const m = this.panel("chat", "Chat", [log, chans, picker, input], [["Send", send]]); // header ✕, Esc, B and tap-outside close it; no second Close button
    { const sb = m.querySelector<HTMLElement>("[data-action=Send]")!; sb.dataset["role"] = "submit"; sb.dataset["pad"] = "X"; }
    return m;
  }
}

/** ADR-139: gamepad menu actions from the gamepad profile; modifier combos win over plain Select. */
/** ADR-200: LB/RB (kind "tab") and LT/RT (kind "page") step the top modal's `[data-tabs=tab|page]` button group (pressed = current), keeping pad focus on it. */
export function cycleTabs(nav: UINav, d: number, kind: "tab" | "page"): boolean {
  const m = nav.stack_top();
  // ADR-762: the hub carries two tab groups at once (its section rail + the open section's own
  // groups, e.g. build categories). Shoulders cycle the group the player is actually in: the
  // one holding focus first, then the hub body's group, and only then the modal's first group.
  const ae = m?.ownerDocument?.activeElement as HTMLElement | null | undefined;
  const focused = ae && m?.contains(ae) ? ae.closest<HTMLElement>("[data-tabs]") : null;
  let g = focused && (kind === "page" ? focused.dataset["tabs"] === "page" : focused.dataset["tabs"] !== "page") ? focused : null;
  g ??= m?.querySelector<HTMLElement>(`.gm-hub-body [data-tabs=${kind}]`) ?? m?.querySelector<HTMLElement>(`[data-tabs=${kind}]`) ?? (kind === "tab" ? m?.querySelector<HTMLElement>("[data-tabs]") : null) ?? null;
  if (!g) return false;
  const bs = Array.from(g.querySelectorAll<HTMLButtonElement>("button")).filter((b) => !b.disabled); if (bs.length < 2) return false;
  const i = Math.max(0, bs.findIndex((b) => b.getAttribute("aria-pressed") === "true" || !b.classList.contains("alt")));
  const key = bs[(i + d + bs.length) % bs.length]!.dataset["key"]; bs[(i + d + bs.length) % bs.length]!.click();
  const n = key ? m?.querySelector<HTMLElement>(`[data-key="${key}"]`) : undefined; n?.focus(); return true;
}
export function padMenuAction(i: { pressed(a: string): boolean }): "crafting" | "chat" | "inventory" | "character" | undefined {
  if (i.pressed("ToggleCharacter")) return "character";
  return i.pressed("ToggleCrafting") ? "crafting" : i.pressed("OpenChat") ? "chat" : i.pressed("ToggleInventory") ? "inventory" : undefined;
}

/** ADR-236: Pause → Session (the in-game home of what the old connect / P2P boxes showed over the game). */
export interface SessionInfo {
  label: string; leaveLabel: string; onLeave: () => void;
  /** Live rows (re-read every 500 ms while open): e.g. Room code, Server, Status, Ping, Account. */
  rows?: () => [string, string][];
  /** Live player list (P2P host). */
  players?: () => { name: string; host?: boolean }[];
  /** Extra buttons before Leave, read when the panel opens (e.g. Reconnect while disconnected). */
  actions?: () => [string, () => void][];
}
export function sessionBody(s: SessionInfo, para: (t: string) => HTMLElement): Node[] {
  const label = para(s.label); label.dataset["role"] = "session-label";
  const dl = document.createElement("dl"); dl.dataset["role"] = "session-rows"; dl.style.cssText = "display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0;font-size:14px";
  const ul = document.createElement("ul"); ul.dataset["role"] = "session-players"; ul.style.cssText = "margin:0;padding-left:18px;font-size:14px;max-height:30vh;overflow:auto";
  const render = (): void => {
    const rows = s.rows?.() ?? []; dl.replaceChildren(...rows.flatMap(([k, v]) => { const dt = document.createElement("dt"); dt.textContent = k; dt.style.cssText = "font-weight:700;opacity:.8";
      const dd = document.createElement("dd"); dd.textContent = v; dd.dataset["row"] = k.toLowerCase().replace(/\s+/g, "-"); dd.style.cssText = "margin:0;overflow-wrap:anywhere"; return [dt, dd]; }));
    const ps = s.players?.() ?? []; ul.hidden = !ps.length;
    ul.replaceChildren(...ps.map((p) => { const li = document.createElement("li"); li.dataset["role"] = "player"; if (p.host) li.dataset["host"] = "1"; li.textContent = p.host ? `${p.name} (host)` : p.name; return li; }));
  };
  render();
  if (s.rows || s.players) { const t = setInterval(() => { if (!dl.isConnected) { clearInterval(t); return; } render(); }, 500); }
  return [label, dl, ul];
}
