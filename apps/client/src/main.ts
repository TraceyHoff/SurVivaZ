import { FramePacer, clampEaseDt } from "./frame-pacer.js";
import { rfxFormsWithArt } from "./roof-menu.js";
import { trackNoteQueue } from "./footprints.js"; // ADR-724
import { discoveryFeed, discoveryText, siteDistance } from "./discovery.js"; // ADR-731/732
import { markNavFocus } from "./back-history.js";
import { HeapTrend, MEMORY_BUDGETS, isConsoleHost, menuHostCap, memoryProfileFor } from "./memory-budget.js";
import { debugCamera, mountLootLabels } from "./loot-labels.js";
import { mountPowerIcons } from "./power-icons.js";
import { mountGuardOverlay } from "./guard-overlay.js";
import { mountLedgeWarning } from "./ledge-warning.js";
import { mountNameTags } from "./name-tags.js";
import { mountTargetMarker } from "./target-marker.js";
import { mountPetStatus } from "./pet-status.js";
import { isWorldReady, waitForWorldReady } from "./ready.js";
import { saveTierSeedUnion, type TierSeedAtlas } from "./tier-seed.js";
import { describeDrainOutcome, drainUntilRendered } from "./first-view-drain.js";
import { mountSnapOverlay } from "./snap-overlay.js";
import { deleteIndexedDb, lastPlayedKey } from "./delete-progress.js";
import { CHAT_TAG, chatLine, chatSender } from "./chat-line.js";
import { intentPayload } from "./send-intent.js";
import { LoadCostBreakdown, LoadProgress, serverLocationNote, slice, worldBuildStages, worldEnterStages } from "./load-progress.js";
import { attachZoom, USER_ZOOM_MAX, USER_ZOOM_MIN, type ZoomControl } from "./camera-zoom.js";
import { attachCameraRotate, screenDirToWorld, type CameraRotateControl } from "./camera-rotate.js";
let camZoom: ZoomControl | undefined; let padZoomT = 0; // ADR-177
let camRot: CameraRotateControl | undefined; // ADR-253
let camEntrySeen = false; // ADR-781: the current player entity has had its entry view reset
import { mountUi } from "./ui-root.js";
import { showRenderError, glInfo } from "./glcheck.js";
import { BUILD_HASH, errorLog, installGlobalErrorCapture, logRecoverable } from "./error-log.js";
import { dynImport, raceDeadline } from "./stale-build.js"; // ADR-681: lazy imports heal deploy skew by reloading once
import { assetBytes, assetCacheName, assetHashGate, versionedAssetUrl, setAssetCacheVersion, loadAssetContentHashes, contentHashOf, setRenderErrorSink, Sprite, planCacheStats, packStats } from "@engine/render";
import { startDiag } from "./diag.js";
import { setWarmPhaseSink } from "./panel-warm.js"; // ADR-905
import { setOverlayPhaseSink } from "./overlay-phase.js"; // ADR-906
import { drawMark, drawPhase, setDrawPhaseSink } from "./draw-phase.js"; // ADR-907
import { PERF_DEFAULT_MS, PERF_SEED, PERF_SETUP_TIMEOUT_MS, markPerfError, parsePerfParam, perfDbName, perfMsOverride, perfSlot, runPerfScenario, type PerfScenario } from "./perf-scenarios.js"; // ADR-894
import { installFullscreenRestore, exitFullscreen } from "./fullscreen.js";
import { uiRoot, safeAreaInsets } from "./ui-root.js";
import { GameMenus, padMenuAction } from "./game-menus.js";
import { BuildMode } from "./build-mode.js";
import { mountBuildHud, onTouchControl } from "./build-hud.js";
import { mountToolHint, toolIconFrame } from "./tool-hint.js";
import { CLAIM_HINT_KIND, DOOR_HINT_KIND, PAINT_HINT_KIND, WEATHER_HINT_KIND, POWER_HINT_KIND, mountStationHint , THERMOSTAT_HINT_KIND } from "./station-hint.js";
import { mountForecastCard, type ForecastCardHandle } from "./weather-forecast-ui.js";
import { ClaimView, mountClaimOverlay } from "./claim-overlay.js";
import { mountWorldTools, type WorldToolsHandle } from "./world-tools.js";
import { syncUnderground } from "./underground.js";
import { syncPrecipTemp } from "./hud-temp.js";
import { mountVehicleControls, type VehicleControls } from "./vehicle-controls.js";
import { mountMountControls, type MountControls } from "./mount-controls.js";
import { mountRopeControls, type RopeControls } from "./rope-controls.js"; // ADR-351
import { mountRopeOverlay } from "./rope-overlay.js"; // ADR-351
import { mountEventText, mountRejectText, mountRenameIntent } from "@engine/gameplay";
import { mountTouchOverlay, syncTouchHidden, touchLabel, type TouchCtx } from "./touch-overlay.js";
import { stanceMode, StanceMode, liftableNear, bedNear } from "@engine/gameplay";
/**
 * Client bootstrap: fixed-step loop + WebGL2 IsoRenderer view (./view.ts, Art's pack) + network session.
 * Falls back to the Canvas2D debug draw with ?renderer=debug or when WebGL2 / the art fails to load.
 * URL params: ?server=ws://host:7777 (default: same host, port 7777), ?player=N (separate saved account per N),
 *             ?offline=1 (skip the menu: singleplayer), ?menu=0 (skip the menu: legacy connect overlay), ?bots=N,
 *             ?ice=<JSON RTCIceServer[]> (P2P STUN/TURN override, also VITE_ICE_SERVERS), ?renderer=debug, ?time=0..24 / ?weather=clear|rain|storm|snow|fog|overcast|heat|blizzard|windy|mediumfog|heavyfog &intensity=0..1, ?season=summer|fall|winter|0..3 (view-only overrides), ?hud=0,
 *             ?diag=1 (diagnostics panel + long-frame dump), ?perf=entry|idle|retier[&perfMs=N] (ADR-894 scripted smoothness scenarios, throwaway seeded world; perf-scenarios.ts).
 */
import { BODY_TYPES, cosmeticsHashes, createGameLoop, World, PlayerId, Transform, PrevTransform, lerp, entityIndex, InputState, type FixedLoop, type Entity } from "@engine/core";
import { TileMap, worldToScreen, screenToWorld, DEFAULT_ISO, ProceduralGenerator, computeSpawnPoints, CHUNK_SIZE, tileToChunk, tileToLocal } from "@engine/world";
import { structureDumpText, collectStructureDump, type StructureDumpPiece } from "./structure-dump.js";
import { paintedCacheStats, flushPaintedStores, requestPersistentStorage } from "./painted-cache.js"; // ADR-899 diag counters (leaf module: TDZ-safe at startDiag)
import { buildingFaceReport } from "./building-diag.js";
import { InputSystem, AimResolver, DEFAULT_ACTIONS, DEFAULT_CONTEXTS, DEFAULT_PROFILES, DEFAULT_TOUCH_LAYOUTS } from "@engine/input";
import { attachBrowserInput } from "@engine/input/browser";
import { ClanRoster, ClanRosterMember, OnlinePlayer, VehicleStationOpenedEvt, PetEventEvt, WorkerEventEvt, MountEventEvt, ChronicleEvt, LightningStruckEvt, WeatherWindowEvt, BarometerEvt, WeatherStationEvt, gameplayNet, installDemoWorld, onGameplayRejected } from "@engine/server/protocol";
import { terrainRejectText } from "./terrain-reject.js";
import { inventoryOpRejectText } from "./inventory-reject.js";
import { netIdOf, ChatChannel, type ChatDelivered } from "@engine/net";
import { WorldRules, worldRules, ROADS, holdsRangedWeapon, hostileNear, TargetMark, Sign, signText, Road, StallHeader, buildView, listItemIntents, setStallOpenIntent, stallView, nearestStall, inventoryView, selectHotbarIntent, equipIntent, useIntent, moveSlotIntent, hotbarConsumes, gameplayDefs, BuildPiece, compassOf, applyWeatherWindow, barometerText, weatherStationEventText, forecastFromEvent, readWeatherStationIntent, weatherRegionsOf, type WeatherWindow } from "@engine/gameplay";
import { replicaTerrain } from "./replica-terrain.js";
import { SocialDirectory, hasCreatedLook, setAppearanceIntent, interactPanel, petEventText, workerEventText, petRenameIntent, readyIntent, uiShieldIntent, toggleDoorIntent, powerToggleIntent, Power, UseCmd, GatherCmd, FishCmd, farmPrompt, TerrainRes, type MenuCtx, type MenuIntent } from "@engine/gameplay";
import { ClientSession } from "./session.js";
import { mountNetStatus, pingLabel } from "./net-status.js";
import type { SessionInfo } from "./game-menus.js";
import { IsoView, groundZ, type ViewOverrides } from "./view.js";
import { mountFx, saveFx } from "./fx/index.js";
import { mountHud } from "./hud.js";
import { mountMinimap } from "./minimap.js";
import { mountGatherFx } from "./gather-fx.js";
import { panelIcon } from "./gameplay-panels.js";
import { mountHotbar, hotbarCells, hotbarCycle } from "./hotbar.js";
import { createWorldMap, hireDotsFrom, memberDotsFrom, type ClaimMarkLike } from "./world-map.js";
/** ADR-813: stable empty claims map for the map source when no client is connected. */
const EMPTY_CLAIMS: ReadonlyMap<string, ClaimMarkLike> = new Map();
import { mountCompassHud, createIdleTracker, idleCompass } from "./compass-hud.js";
import { CLIENT_FRAME_MAPPING, gateEdges } from "./frame-mapping.js";
import { buildSignEditor } from "./sign-editor.js";
import { controlLabel, mountFarmPrompt, quickUseFires, type PromptDevice } from "./farm-prompt.js";
import { attachContextRecovery, effectiveLevel, retryIsoAtSafe } from "./gl-recovery.js";
import { BootUI, loadSettings, newWorldRules } from "./menu.js";
import { EDIT_CHAR_KEY, creatorShotFromQuery, creatorShotLook, loadCharacter, previewModeFromQuery, showCharacterCreator, type CharacterSaveKind, type CreatorPreviewSource, type StoredCharacter } from "./character-creator.js";
import { LAST_ENTRY_KEY, addRosterPlayTime, applyRosterCharacterToSlot, recordRosterEntry, selectedRosterCharacter } from "./character-roster.js";
import { showCharacterRoster } from "./character-roster-screen.js";
import { releaseSurveyPool } from "./survey-parallel.js";
import { setPaletteSessionPlaying } from "./palette-parallel.js"; // ADR-846: no palette-worker teardown mid-play
import { clearSeedHandoff, takeSeedHandoff } from "./seed-handoff.js";
import { sampleDayClock, sunFraction } from "./day-clock.js";
import { ENTRY_GUIDE_KEY, entryGuideSeen, markEntryGuideSeen, shouldAutoOpenEntryGuide } from "./entry-guide.js"; // ADR-873: the Guide replaces the tutorial
import { Progression, HotbarSelection, ResourceNode, toolHint, Animal, LootBag, openContainer } from "@engine/gameplay";
import { AudioSystem } from "./audio/index.js";
import { strikeFlashScale, thunderCue } from "./audio/thunder.js";
import { commandAudioKey } from "./audio/events.js";
import { mountDeathScreen, type DeathScreen } from "./death-screen.js";
import { mountPadDebug } from "./pad-input.js";
import { RespawnCmd, partyView, clanView, Dead } from "@engine/gameplay"; // ADR-894: Dead for the perf sample
// ADR-200: Xbox Edge — deliver the controller as a Gamepad (not emulated mouse/keys) so UINav owns menu navigation.
// ADR-213: index.html sets it before any module runs too; pad keys (if Edge still emulates) are handled everywhere.
try { const nv = navigator as Navigator & { gamepadInputEmulation?: string }; if ("gamepadInputEmulation" in nv) nv.gamepadInputEmulation = "gamepad"; } catch { /* read-only on some engines */ }

const canvas = document.getElementById("game") as HTMLCanvasElement;
/** Everything (canvas, HUD, touch overlay, menu bar, modals) lives in this root; fullscreen targets it (ADR-095). */
const root = uiRoot();
const params = new URLSearchParams(location.search);
/** ADR-894: ?perf=entry|idle|retier — scripted smoothness scenarios in a throwaway seeded
 *  world (perf-scenarios.ts: save-safety + cut storm/horde). Unknown/cut names error via
 *  data-perf-error at the boot branch below instead of hanging. */
const perfParse = parsePerfParam(params.get("perf"));
const perfScenario: PerfScenario | undefined = perfParse.kind === "scenario" ? perfParse.scenario : undefined;
const perfSeed = ((): number => { const v = params.get("seed"); const n = v !== null && v !== "" ? Number(v) : NaN; return Number.isInteger(n) && n > 0 && n < 2_147_483_648 ? n : PERF_SEED; })(); // ADR-894: sane int seed only
// ADR-213: ?padDebug=1 — raw gamepad / pad-key readout for diagnosing real controllers (Xbox Edge)
if (params.get("padDebug") === "1") mountPadDebug();
/** Clan roster + online directory from the server (reset per client). */
const social = new SocialDirectory();
let ctx: CanvasRenderingContext2D | null = null;
/** Canvas the Canvas2D debug view draws on; declared before isoReady (?renderer=debug calls fallback() synchronously: ADR-164). */
let debugCanvas = canvas;
let iso: IsoView | undefined;
const WEATHERS = ["clear", "rain", "storm", "snow", "fog", "overcast", "heat", "blizzard", "windy", "coldsnap", "heatlightning", "mediumfog", "heavyfog"]; // index = WeatherKind id
const WEATHER_ALIASES: Record<string, string> = { lightfog: "fog", light_fog: "fog", medium_fog: "mediumfog", heavy_fog: "heavyfog", densefog: "heavyfog", dense_fog: "heavyfog" };
const SEASONS = ["summer", "fall", "winter", "spring"]; // ADR-239 ?season= view override (name or 0..3 fractional blend)
const num = (k: string): number | undefined => { const v = params.get(k); return v === null || !Number.isFinite(Number(v)) ? undefined : Number(v); };
setAssetCacheVersion(BUILD_HASH);
void loadAssetContentHashes(new URL(`${import.meta.env.BASE_URL}art/`, location.href).href); // ADR-661 (shared with prefetch-art.ts's load)
const wq = params.get("weather"); const wi = wq ? WEATHERS.indexOf(WEATHER_ALIASES[wq.toLowerCase()] ?? wq.toLowerCase()) : -1;
const sq = params.get("season"); const si = sq ? (SEASONS.indexOf(sq === "autumn" ? "fall" : sq) >= 0 ? SEASONS.indexOf(sq === "autumn" ? "fall" : sq) : Number.isFinite(Number(sq)) ? Number(sq) : -1) : -1;
const seasonOv = si >= 0 ? { season: si } : {};
const serverParam = params.get("server");
/** Main menu unless a URL param already picks the mode (?offline=1, ?server=, ?menu=0: tests/screenshots). */
/** ?creator=shot&seed=N[&facing=0..7][&body=|sex=][&freeze=1][&timeout=ms]: deterministic creator capture (no menu / world); sets window.__creatorReady (ADR-124, ADR-130). */
const creatorShot = creatorShotFromQuery(params);
const useMenu = !creatorShot && !serverParam && perfParse.kind === "none" && params.get("offline") !== "1" && params.get("menu") !== "0"; // ADR-894: ?perf= (any value) skips the menu
const boot = useMenu ? new BootUI(import.meta.env.BASE_URL) : undefined;
/** ADR-118: weighted boot stages -> the loading bar (monotonic; BootUI eases the fill and walks the zombie). */
// ADR-198: persistent error log — uncaught errors / unhandled rejections are recorded even when no overlay shows.
installGlobalErrorCapture(window);
// ADR-201: errors @engine/render used to swallow (retier, page-in, ktx2, Canvas2D image loads) land in the log; only user-visible ones get the overlay
setRenderErrorSink((r) => { if (r.visible) showRenderError(`Renderer: ${r.where}`, r.error instanceof Error ? r.error.stack ?? r.error.message : String(r.error)); else logRecoverable(r.where, r.error); });
errorLog().ctx = { renderer: () => (iso ? ((iso.renderer as { kind?: string }).kind === "webgpu" ? "webgpu" : iso.renderer.gl ? "webgl2" : "canvas2d") : ctx ? "debug" : "booting"), gpu: () => (iso ? glInfo(iso.renderer.gl).split(" | ")[0] ?? "" : "n/a") };
const loadProgress = new LoadProgress();
/** ADR-370: client cost breakdown (boot / world-ready / warm-up timings) for ?diag=1 + window.__survivazLoadCost. */
const loadCost = new LoadCostBreakdown();
/** ADR-543: where the singleplayer server runs — set once singleplayer starts; ?diag=1 shows it (undefined on the menu / before start). */
let serverLocation: string | undefined;
const bootT0 = performance.now();
/** ADR-810: ms from module eval until the main menu was shown (undefined while still on the
 *  loading screen) — the number the Xbox report is about; rides buildingReport so ?diag=1
 *  shows it even before the renderer exists. */
let menuShownMs: number | undefined;
/** ADR-810: deadline for the p2p chunk on the menu's critical path (see the boot IIFE). */
const P2P_MENU_IMPORT_MS = 3000;
{ const w = globalThis as { __survivazLoadCost?: () => string }; w.__survivazLoadCost = () => loadCost.format(); }
/**
 * ADR-844: while a build / world-entry screen is up, the renderer's boot-stage reports (atlas counts, shader warm-up) are real
 * work that screen is waiting on — so they feed THAT screen's own progress through this route instead of writing the shared bar
 * directly (which parked the build bar near 96 % at "Creating world" and flashed "Loading sprite atlases" over its label).
 */
let stageRoute: ((fraction: number, label: string) => void) | undefined;
/** ADR-844: set when the boot screen has finished (menu on its way). The renderer keeps building after that (ADR-761), and its reports then go to a fresh LoadProgress — the boot one is complete and would swallow them. */
let bootComplete = false;
const renderProgress = new LoadProgress();
const onStage = (id: string, f: number, label?: string): void => {
  const lp = bootComplete ? renderProgress : loadProgress; const v = lp.update(id, f, label);
  if (stageRoute) stageRoute(v, lp.label); else if (!bootComplete) boot?.progress(v, lp.label);
};
onStage("renderer", 0);
const glLevel = effectiveLevel(location.search);
const wantIso = glLevel !== "debug" && typeof WebGL2RenderingContext !== "undefined";
/**
 * ADR-761: with the menu in play, the renderer build is DEFERRED until the player's first
 * interaction (pointer / key / gamepad-connected) or their menu choice, whichever comes first.
 * It used to start at page load, so by the time the main menu appeared on Xbox the tab already
 * held the full decoded atlas set (~1.3 GB peak on the ADR-751 harness) — and the first
 * controller press there (which flips Edge's controller mode and re-surfaces the page) tipped
 * the tab into "out of memory", while entering with the mouse first (build long settled, boot
 * DOM gone) worked. Now the menu itself is light: the press that used to crash merely STARTS
 * the build in the background, exactly as it ran during boot before. Every session path still
 * awaits isoReady, so a world is never entered before the renderer lands; non-menu entries
 * (?menu=0, ?server=, ?offline=1, creator shots) start the build immediately as before.
 */
let isoStarted = false; let isoStartMs: number | undefined; let isoResolve: () => void = () => {};
const isoReady: Promise<void> = new Promise<void>((res) => { isoResolve = res; });
let bootCatalogResolve: (c: import("@engine/core").CosmeticCatalogLike | undefined) => void = () => {};
const bootCatalogReady: Promise<import("@engine/core").CosmeticCatalogLike | undefined> = new Promise((res) => { bootCatalogResolve = res; });
/** View-only overrides (?time=/?weather=/?season=), kept by reference: IsoView reads them
 *  every frame, so the ADR-894 retier scenario can step `season` mid-run. */
const viewOv: ViewOverrides = { ...(num("time") !== undefined ? { hours: num("time")! } : {}), ...(wi >= 0 ? { weather: wi, intensity: num("intensity") ?? 1 } : {}), ...seasonOv, onCatalogReady: (c) => bootCatalogResolve(c) };
const startIso = (): void => {
  if (isoStarted) return; isoStarted = true; isoStartMs = Math.round(performance.now() - bootT0);
  void (wantIso ? (async () => {
  const v = await IsoView.create(canvas, import.meta.env.BASE_URL, viewOv, onStage);
  const onResize = (): void => v.resize(innerWidth, innerHeight, devicePixelRatio || 1); addEventListener("resize", onResize);
  // Task 19: rotating the phone must reflow without a reload. Rotation fires resize on most browsers, but
  // orientationchange covers ones that fire it first / report stale metrics on resize alone; onResize is cheap
  // when nothing changed, and the camera zoom + keyboard-viewport helpers also listen to resize.
  addEventListener("orientationchange", onResize); onResize();
  attachContextRecovery(canvas, { notify: showRenderError });
  // ADR-541: lazy getter — browserInput is created below (main.ts:170), after this async block starts, so the
  // VirtualControls object cannot be passed directly; the getter is only called on pointer events, long after init.
  camZoom = attachZoom(v.renderer.camera, canvas, { enabled: () => !document.querySelector("[data-boot=menu]"), controls: () => browserInput.controls });
  iso = v; (window as { __view?: unknown }).__view = { ready: true, renderer: "iso", iso: v };
})().catch((e: unknown) => {
  // keep the sprite renderer: retry once at safe quality (still full art) before the Canvas2D debug view
  if (glLevel !== "safe" && retryIsoAtSafe()) { boot?.fail("Graphics hiccup — reloading at safe quality…"); return; }
  boot?.progress(loadProgress.value, "3D renderer unavailable — using the simple view");
  console.warn("IsoRenderer unavailable, using debug renderer", e); showRenderError("3D renderer unavailable — showing debug view", e instanceof Error ? e.message + ((e as { info?: unknown }).info ? `\n${JSON.stringify((e as { info?: unknown }).info).slice(0, 300)}` : "") : String(e)); fallback(); }) : Promise.resolve(fallback())).then(() => { bootCatalogResolve(iso?.registry.cosmetics?.size ? iso.registry.cosmetics : undefined); isoResolve(); });
};
if (!useMenu) startIso();
else {
  const kick = (): void => startIso(); addEventListener("pointerdown", kick, { once: true }); addEventListener("keydown", kick, { once: true }); addEventListener("gamepadconnected", kick, { once: true });
  // ADR-767: warm the build once the menu has painted and the main thread goes idle, so on Xbox
  // the atlas set is built and settled BEFORE the first controller press instead of starting on
  // that press and starving pad input for ~a minute (user report 2026-12-12). ADR-761's crash
  // came from the build peak landing ON Edge's controller-mode flip; a settled build is the
  // state the mouse-first path always worked from. The interaction kicks above still win when
  // the player is faster than the idle slot, and every session path still awaits isoReady.
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(() => startIso(), { timeout: 5000 }); else setTimeout(startIso, 2500);
}
function fallback(): void {
  // a WebGL context may already own #game: draw Canvas2D on an overlay (input stays bound to #game)
  const c = document.createElement("canvas"); c.id = "game-debug"; c.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none";
  mountUi(c); debugCanvas = c; ctx = c.getContext("2d");
  (window as { __view?: unknown }).__view = { ready: true, renderer: "debug" };
}

// Input (@engine/input, see packages/input/README.md): keyboard/mouse, gamepad and touch -> one InputFrame per tick.
const input = new InputSystem(performance, { actions: DEFAULT_ACTIONS, contexts: DEFAULT_CONTEXTS, profiles: DEFAULT_PROFILES });
input.push("Gameplay");
/** The layout's top-row menu buttons (inventory/crafting/map/chat/social/build/back) are replaced by the DOM menu bar
 * (./game-menus.ts): real, visible, focusable buttons that also work for mouse; the HUD sits where chat/social were. */
const MENU_BAR_IDS = new Set(["inventory", "crafting", "map", "chat", "social", "build", "back"]);
const touchLayout = { ...DEFAULT_TOUCH_LAYOUTS.gameplay, elements: DEFAULT_TOUCH_LAYOUTS.gameplay.elements.filter((e) => !MENU_BAR_IDS.has(e.id)) };
/** ADR-170: the driving layout adds Engine / Lights buttons (right side, clear of reload / hotbar / attack); swapped in only while seated. */
const driveTouchLayout = { ...touchLayout, elements: [...touchLayout.elements,
  { id: "boost", kind: "button" as const, anchor: { x: 0.05, y: 0.42 }, radius: 22, control: "touch.btn.sprint", label: "Boost" },
  { id: "engine", kind: "button" as const, anchor: { x: 0.86, y: 0.4 }, radius: 20, control: "touch.btn.engine", label: "Engine" },
  { id: "lights", kind: "button" as const, anchor: { x: 0.94, y: 0.4 }, radius: 20, control: "touch.btn.lights", label: "Lights" }] };
let vehicleCtl: VehicleControls | undefined;
let mountCtl: MountControls | undefined; // ADR-319
let ropeCtl: RopeControls | undefined; // ADR-351
const gameplayTouchLayout = (): typeof touchLayout => (vehicleCtl?.driving ? driveTouchLayout : touchLayout) as typeof touchLayout;
const browserInput = attachBrowserInput(canvas, input, { ...(matchMedia("(pointer: coarse)").matches ? { virtualLayout: touchLayout } : {}), insets: () => safeAreaInsets() });
let menus: GameMenus | undefined;
/** ADR-117 audio (Web Audio mixer + snapshot-driven director); low-CPU mode follows LOW_END-style detection. */
const audio = new AudioSystem({ base: import.meta.env.BASE_URL, lowEnd: params.get("gl") === "lowend" || (navigator.hardwareConcurrency ?? 8) <= 4 || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 2, fetchBytes: assetBytes });
audio.start();
document.addEventListener("visibilitychange", () => audio.mixer.setSuspended("hidden", document.hidden));
wireUiSounds(audio);
let farm: ReturnType<typeof mountFarmPrompt> | undefined;
const safeFarmPrompt = (p: NonNullable<typeof session.player>): ReturnType<typeof farmPrompt> => { try { return farmPrompt(world, p); } catch { return undefined; } };
/** ADR-133: context-only touch controls (Reload only with a ranged weapon in hand). */
/** ADR-244: carry / sleep buttons appear only near a liftable bag / free bed (or while carrying / asleep, captioned Drop / Wake). */
let touchCtxCache: TouchCtx = { reload: false }; let touchCtxAt = 0;
const touchContext = (): TouchCtx => {
  const now = performance.now(); if (now - touchCtxAt < 150) return touchCtxCache; touchCtxAt = now;
  const p = session.player;
  try {
    if (p === undefined) return (touchCtxCache = { reload: false });
    const m = stanceMode(world, p), ranged = holdsRangedWeapon(world, p);
    return (touchCtxCache = { reload: ranged, aim: ranged, carrying: m === StanceMode.Carry, sleeping: m === StanceMode.Sleep,
      carry: m === StanceMode.None && liftableNear(world, p) !== undefined, sleep: m !== StanceMode.Sleep && bedNear(world, p) !== undefined,
      riding: !!mountCtl?.riding, mount: !mountCtl?.riding && !!mountCtl?.near(),
      target: (world.isRegistered(TargetMark) && [...world.query([TargetMark])].length > 0) || hostileNear(world, p, 12) !== undefined }); // ADR-776
  } catch { return (touchCtxCache = { reload: false }); }
};
if (browserInput.controls) { const c = browserInput.controls; mountTouchOverlay(root, () => { syncTouchHidden(c.hidden, touchContext()); return c.geometry(); }, () => !menus || menus.nav.isOpen, (id) => touchLabel(id, touchContext())); }
/** Set by the active mode: what "Quit to main menu" must do first (save / end the P2P session / disconnect). */
let leaveCurrent: (() => Promise<void> | void) | undefined;
/** Set by the active mode: Settings → "Delete my progress" (ADR-099); undefined hides the entry. */
let deleteInfo: (() => { label: string; message: string; settingsOption: boolean; run: (o: { resetSettings: boolean }) => Promise<string> } | undefined) | undefined;
let sessionInfo: (() => SessionInfo) | undefined;
// ADR-727: chronicle state (seed + player keyed localStorage mirror).
const chronicleEntries: { code: number; day: number; value: number }[] = [];
const chronicleKey = (): string => `chronicle-${menuWorldSeed ?? world.seed ?? "world"}-${session.player && world.isRegistered(PlayerId) ? world.getField(session.player, PlayerId, "id") ?? 0 : 0}`;
const chronicleRestore = (): void => {
  chronicleEntries.length = 0;
  if (perfScenario) return; // ADR-894: never read/write a chronicle mirror from a perf world
  try {
    const raw = localStorage.getItem(chronicleKey());
    if (raw) for (const e of JSON.parse(raw) as { code: number; day: number; value: number }[]) chronicleEntries.push(e);
  } catch { /* fresh story */ }
};
let menuWorldSeed: number | undefined;
// ADR-853: roster play stats. Entry stamps mode + seed onto the entered character's
// roster record; in-world time accumulates onto it with a 30 s flush plus a flush on
// page hide/leave, so a crash loses at most one interval. The level snapshot reads the
// local player's Progression level — the same source the character sheet shows.
let rosterPlayCharId: string | undefined;
let rosterPlayLastFlush = 0;
const rosterLevelNow = (): number | undefined => {
  try {
    const p = session.player;
    if (p !== undefined && world.isRegistered(Progression) && world.has(p, Progression)) {
      const lv = world.getField(p, Progression, "level");
      if (typeof lv === "number" && Number.isFinite(lv)) return lv;
    }
  } catch { /* not readable yet */ }
  return undefined;
};
const flushRosterPlayTime = (): void => {
  if (!rosterPlayCharId) return;
  const nowMs = performance.now();
  const delta = nowMs - rosterPlayLastFlush;
  rosterPlayLastFlush = nowMs;
  if (delta > 0) addRosterPlayTime(rosterPlayCharId, delta, rosterLevelNow());
};
const startRosterPlayTracking = (charId: string, mode: "singleplayer" | "multiplayer", seed: number): void => {
  const level = rosterLevelNow();
  recordRosterEntry(charId, { lastMode: mode, lastSeed: seed, ...(level !== undefined ? { level } : {}) });
  rosterPlayCharId = charId;
  rosterPlayLastFlush = performance.now();
};
setInterval(() => { if (enteredWorld) flushRosterPlayTime(); }, 30000);
document.addEventListener("visibilitychange", () => { if (document.hidden) flushRosterPlayTime(); });
window.addEventListener("pagehide", flushRosterPlayTime);
/** ADR-873: true only once world entry has fully completed (loading overlay lifted, world ready). The entry Guide stays off screen until then. */
let enteredWorld = false;
/** ADR-153: death screen (mounted below). */
let deathUi: DeathScreen | undefined;
/** ADR-873: the in-game Guide opens by itself once, the first time this browser enters a world. */
let entryGuideChecked = false;
function maybeOpenEntryGuide(): void {
  if (perfScenario) return; // ADR-894: no Guide (or seen-stamp) in a scripted perf run
  if (entryGuideChecked || !enteredWorld || !menus || session.player === undefined || deathUi?.dead) return;
  if (document.querySelector(".creator:not([hidden]),#boot:not([hidden])")) return; // still behind a loading / creator screen
  entryGuideChecked = true;
  let store: Storage | undefined; try { store = localStorage; } catch { /* private mode */ }
  if (!shouldAutoOpenEntryGuide(store, params.get("guide"))) return;
  markEntryGuideSeen(store); // once per browser: closing it never brings it back on its own
  if (!menus.nav.isOpenId("guide")) menus.open("guide"); // opening the Guide raises the full guide shield (ADR-873)
}
function startMenus(): void {
  if (menus) return;
  menus = new GameMenus({ root, input, audio: audio.mixer, fx: { get: () => fxLayer.settings(), set: (v) => { saveFx(v); fxLayer.apply(v); }, click: () => audio.ui("ui.click") }, worldRules: () => (world.isRegistered(WorldRules) && world.has(world.environment, WorldRules) ? worldRules(world) : undefined), chronicle: () => chronicleEntries, onQuit: quitToMenu, session: () => sessionInfo?.(), deleteProgress: () => deleteInfo?.(), setQuality: (p) => iso?.renderer.setQualityPreset(p), qualityInfo: () => (iso && "quality" in iso.renderer ? (iso.renderer as { quality: { autoLabel(): string; detected?: { name: string; klass: string; remembered: boolean } | undefined } }).quality : undefined), gameplay: { ctx: menuCtx, send: sendIntent, social, clanTint: (t) => iso?.registry.clanPaletteForTint(t)?.primary, clanTint2: (t) => iso?.registry.clanPaletteForTint(t)?.secondary, onBuildSelect: (sel) => buildMode.select(sel), startPlacing: (sel) => buildMode.start(sel, { fromMenu: true }), startDemolish: () => buildMode.startDemolish(), roofForms: () => rfxFormsWithArt(iso?.registry), worldTools: worldToolsApi, renamePet, renameMount },
    onChat: (text, channel, to) => { if (!session.client?.chat.send(channel as ChatChannel, text, to ? { to } : {})) menus?.pushChat("(not connected — message not sent)"); },
    onUiShield: (open) => { sendIntent(uiShieldIntent(open)); },
    mapBody: () => { const m = createWorldMap({ world: () => world, player: () => session.player, tiles: () => session.client?.tiles.tiles, send: sendIntent, seed: () => menuWorldSeed, members: () => { const c = session.client; if (!c) return []; return memberDotsFrom(c.groups.markers, c.groups.groups.values(), (id) => c.names.display(id)); }, hires: () => { const c = session.client; if (!c) return []; return hireDotsFrom(c.groups.hires, (id) => c.names.display(id)); }, claims: () => session.client?.groups.claims ?? EMPTY_CLAIMS }); return [m.el]; } });
}
/** Live data for the gameplay panels: the replicated world + local player; names via NetClient's NamesClient. */
function menuCtx(): MenuCtx | undefined {
  const p = session.player; const c = session.client; if (p === undefined || !c) return undefined;
  const names = { get: (id: number): string | undefined => { const n = c.names.get(id); if (n === undefined && id) c.names.want([id]); return n; } };
  const catalog = iso?.registry.cosmetics?.size ? iso.registry.cosmetics : undefined; // wardrobe palettes / eye list / secondary rows
  return { world, player: p, names, tick: c.serverTickEstimate, ...(catalog ? { catalog } : {}) };
}
/** ADR-145: pet rename modal (sign editor; on-screen keyboard on gamepad) -> PetRenameCmd. */
function renamePet(pet: Entity, current: string): void {
  let handle: { close(): void } | undefined; let closed = false;
  const close = (): void => { if (closed) return; closed = true; if (handle) handle.close(); else ed.remove(); };
  const ed = buildSignEditor({ kindName: "Pet name", saveLabel: "Save name", maxLen: 16, initial: current, keyboard: promptDevice() === "gamepad", close,
    onSave: (t) => { sendIntent(petRenameIntent(pet, t)); } });
  if (menus) handle = menus.nav.open("pet-rename", ed, () => { closed = true; menus?.refresh(); }); else root.append(ed);
}
/** ADR-319: mount rename modal (same editor as pets) -> MountRenameCmd. */
function renameMount(m: Entity, current: string): void {
  let handle: { close(): void } | undefined; let closed = false;
  const close = (): void => { if (closed) return; closed = true; if (handle) handle.close(); else ed.remove(); };
  const ed = buildSignEditor({ kindName: "Mount name", saveLabel: "Save name", maxLen: 16, initial: current, keyboard: promptDevice() === "gamepad", close,
    onSave: (t) => { sendIntent(mountRenameIntent(m, t)); } });
  if (menus) handle = menus.nav.open("mount-rename", ed, () => { closed = true; menus?.refresh(); }); else root.append(ed);
}
/** Panel intent -> bridged gameplay net command; Entity args become NetIds (unbridged commands such as PaintCmd return false). */
function sendIntent(i: MenuIntent): boolean {
  const c = session.client; if (!c) return false;
  try {
    const def = gameplayNet(i.cmd); const args = intentPayload(i.args as Record<string, number | number[]>, i.entities, (def as unknown as { entityFields: readonly string[] }).entityFields, (e) => netIdOf(world, e as never));
    const ok = args !== undefined && c.sendCommand(def, args as never) !== false;
    if (ok) { const ak = commandAudioKey(i.cmd.name); if (ak) audio.ui(ak); }
    return ok;
  } catch { return false; }
}
let chatWired: unknown;
/** ADR-868: the latest regional-weather window from the server (applied per frame at the player). */
let weatherWindow: WeatherWindow | undefined;
/** Hook NetClient.chat (core ChatServer, already run by the server) into the chat panel once per client. */
function wireChat(): void {
  const c = session.client; if (!c || chatWired === c || !menus) return; chatWired = c; social.reset();
  c.chat.on((m: ChatDelivered) => { const me = session.player !== undefined ? world.getField(session.player, PlayerId, "id") : undefined; menus?.pushChat(chatLine(m.channel, chatSender(m.fromPlayer, (id) => c.names.get(id)), m.text), m.channel, m.fromPlayer !== me); if (m.fromPlayer !== me) audio.ui("ui.chat"); });
  // owner-scoped social replication (Netcode SocialSync) → clan roster, invite lists, whisper picker
  c.onEvent(ClanRoster, (e) => social.onRoster(e)); c.onEvent(ClanRosterMember, (e) => social.onMember(e)); c.onEvent(OnlinePlayer, (e) => social.onOnline(e));
  // camper interior station used (server VehicleStationOpened, owner only) → camper station panel
  c.onEvent(VehicleStationOpenedEvt, (e) => { if (e.vehicle) menus?.openCamper(e.vehicle); });
  // ADR-145 pet feedback (owner only): tamed / refused / shied / fed / level up -> toast + panel refresh
  c.onEvent(PetEventEvt, (e) => { const t = petEventText(world, e.pet as never, e.result, e.value); if (t) farm?.toast(t); if (e.result === 1 && e.pet) menus?.openPet(e.pet); else menus?.refresh(); });
  // ADR-727: survival chronicle entries (owner only) — collected for the Guide's "Your story"
  // section and mirrored to localStorage per (seed, player) so the story survives page reloads
  // even before the server replays it.
  c.onEvent(ChronicleEvt, (e) => {
    const entry = { code: e.code, day: e.day, value: e.value };
    if (!chronicleEntries.some((x) => x.code === entry.code && x.day === entry.day && x.value === entry.value)) {
      chronicleEntries.push(entry);
      chronicleEntries.sort((a, b) => a.day - b.day);
      if (!perfScenario) try { localStorage.setItem(chronicleKey(), JSON.stringify(chronicleEntries)); } catch { /* best effort */ } // ADR-894
    }
  });
  // Task 22 worker feedback (owner only): hired / job set / released -> toast + panel refresh
  // ADR-319 / ADR-320 mount feedback (owner only): taming progress, tamed, spooked, saddle changes, blocked actions -> toast + panel refresh
  c.onEvent(MountEventEvt, (e) => { const t = mountEventText(e.result, e.value); if (t) farm?.toast(t); if (e.result === 2 && e.mount) menus?.openMount(e.mount); else menus?.refresh(); });
  c.onEvent(WorkerEventEvt, (e) => { const t = workerEventText(world, e.worker as never, e.result, e.value); if (t) farm?.toast(t); menus?.refresh(); });
  // ADR-866: a real lightning strike (the server scopes it to the audible radius): the bolt
  // lands at the strike's real position, and the thunder arrives after the sound-travel delay,
  // faded by distance — flash and bang belong to the same strike now.
  c.onEvent(LightningStruckEvt, (e) => {
    const p = session.player; if (p === undefined) return;
    const t = world.get(p, Transform); if (!t) return;
    const dist = Math.hypot(e.x - t.x, e.y - t.y);
    iso?.renderer.strikeLightning(e.x, e.y, strikeFlashScale(dist));
    const cue = thunderCue(dist, e.dry === 1); if (cue) audio.strikeThunder(cue);
  });
  // ADR-868: regional weather — the server streams the 3x3 cells around the player (on
  // change only); the frame loop blends the player-local sample from the latest window.
  c.onEvent(WeatherWindowEvt, (e) => {
    weatherWindow = { cx: e.cx, cy: e.cy, w: [e.w0, e.w1, e.w2, e.w3, e.w4, e.w5, e.w6, e.w7, e.w8, e.w9, e.w10, e.w11, e.w12, e.w13, e.w14, e.w15, e.w16, e.w17] };
  });
  // ADR-868: a barometer reading (owner only) — the composed forecast as a toast.
  c.onEvent(BarometerEvt, (e) => { farm?.toast(barometerText(e)); });
  c.onEvent(WeatherStationEvt, (e) => {
    if (e.tier === 3 && e.powered) forecastCard?.show(forecastFromEvent(e));
    else farm?.toast(weatherStationEventText(e));
  });
  // ADR-205 / ADR-264: inventory ops and shovel edits rejected by the server -> specific panel text + toast
  onGameplayRejected(c, (r) => {
    const t = inventoryOpRejectText(r.command, r.reason) ?? terrainRejectText(r.command, r.reason) ?? mountRejectText(r.command.name, r.reason);
    if (r.command.name === "gameplay.toggleDoor" && /lock/i.test(String(r.reason))) audio.ui("door.locked");
    else if (r.command.name === "gameplay.place") audio.ui("build.ghost_invalid");
    else if (r.command.name === "gameplay.attack" && /ammo|empty/i.test(String(r.reason))) audio.ui("weapon.dry");
    if (t) { menus?.notice(t); farm?.toast(t); }
  });
  c.chat.onReject((ch, reason) => menus?.pushChat(`(${CHAT_TAG[ch] ?? "?"} message rejected: ${reason})`));
}
/** Pause menu "Quit to main menu": leave fullscreen, end the session, back to the main menu. */
function quitToMenu(): void {
  exitFullscreen();
  void Promise.resolve().then(() => leaveCurrent?.()).catch(() => {}).finally(() => {
    if (useMenu) { backToMenu(""); return; }
    const q = new URLSearchParams(location.search); for (const k of ["offline", "menu", "server", "autoconnect"]) q.delete(k);
    location.assign(`${location.pathname}${q.size ? `?${q}` : ""}`);
  });
}
let cam = { sx: 0, sy: 0 }; // camera offset from render(), for mouse aim
const aim = new AimResolver(input, { screenToWorld: (x, y) => iso ? iso.renderer.camera.cssToWorld(x, y) : screenToWorld(x - innerWidth / 2 + cam.sx, y - innerHeight / 2 + cam.sy),
  dirToWorld: (x, y) => screenDirToWorld(x, y, input.viewQuarter) }); // ADR-253: stick / touch aim is camera-relative
/** Input actions -> InputFrame (frame-mapping.ts, ADR-180); `inGameplay` is set by onUiFrame (runs first) so sim edges only fire in plain gameplay. */
let inGameplay = false;
const inputState = new InputState();
function sampleInput(): { buttons: number; aimX: number; aimY: number } {
  const p = session.player; const pt = p !== undefined ? world.get(p, Transform) : undefined;
  input.update(); onUiFrame();
  input.writeFrame(inputState, CLIENT_FRAME_MAPPING, p !== undefined && pt ? aim.resolve(world, p, pt) : undefined);
  const { tick: _t, commands: _c, actions, edges, ...rest } = inputState.sample(world.tick);
  // Every frame field goes to NetClient (spread into its InputCmd); net encodes the v2 fields once its InputCmd carries them.
  const e = gateEdges(edges, inGameplay); const cmd = { buttons: actions, ...rest, ...(e !== undefined ? { edges: e } : {}) }; return cmd;
}

const SLOT = perfScenario ? perfSlot(perfScenario) : params.get("player") ?? "1"; // ADR-894: perf session keys never share a player slot
const stampPlayed = (m: "singleplayer" | "hosted"): void => { if (perfScenario) return; try { localStorage.setItem(lastPlayedKey(m, SLOT), String(Date.now())); } catch { /* private mode */ } }; // ADR-894: no last-played stamp from a perf run
// ADR-245: send the art pack's cosmetics hash once it is loaded (no catalog, e.g. the debug view: none sent)
const session = new ClientSession({ storage: localStorage, slot: SLOT, sampleInput,
  hashes: async () => { await isoReady.catch(() => undefined); const c = iso?.registry.cosmetics; return c?.size ? cosmeticsHashes(c) : undefined; } });
let world = new World({ seed: 1234 }); installDemoWorld(world, "client");
installFullscreenRestore();
/** ADR-860: latest server telemetry for ?diag=1, polled ~1/s while a local server runs (the
 *  poll exists only under ?diag=1, so normal play pays nothing). Filled from the worker
 *  protocol in singleplayer, or read straight off the in-tab game (in-tab fallback / host).
 *  ADR-895: declared BEFORE startDiag — startDiag builds the perf dump synchronously at
 *  module scope, so a later declaration is a TDZ crash that black-screens ?diag=1/?perf=. */
let spTelemetry: import("./local-worker-protocol.js").ServerTelemetry | undefined;
let spTelemetryStop: (() => void) | undefined;
// ADR-893: long-frame recorder context, sampled in frame() only while ?diag=1 is on
// (moving/idle, chunk-border crossing, quality-tier step, autosave round just completed).
const diagTags = { x: 0, y: 0, at: 0, moving: false, chunk: "", borderAt: -1e9, tier: "", tierStepAt: -1e9, rounds: -1, saveAt: -1e9 };
const diag = startDiag({ renderer: () => iso?.renderer, entities: () => world.entityCount, tick: () => world.tick, player: () => session.player, loadCost: () => loadCost.format(), serverLocation: () => serverLocation, serverTelemetry: () => spTelemetry,
  longFrameTags: () => {
    const now = performance.now(); const tags: string[] = [diagTags.moving ? "moving" : "idle"];
    if (menus?.nav.isOpen) tags.push("menu");
    if (now - diagTags.borderAt < 2000) tags.push("border");
    if (diagTags.tier) tags.push(`tier:${diagTags.tier}`);
    if (now - diagTags.tierStepAt < 2000) tags.push("tierStep");
    if (now - diagTags.saveAt < 2000) tags.push("saveRound");
    return tags;
  },
  // ADR-896: additive dump counters, sampled at dump-read time only (diag/perf). iso/session
  // are declared above startDiag, so the install-time first buildDump is TDZ-safe (ADR-895).
  counters: () => {
    const at = iso?.renderer.atlas; const cl = session.client;
    return {
      ...(at?.retierStats ? { retier: { runs: at.retierStats.runs, futile: at.retierStats.futile, entry: at.retierStats.entry,
        staged: at.swapStats.staged, legacy: at.swapStats.legacy, legacyFirstBuild: at.swapStats.legacyFirstBuild,
        settleCaps: 0, drainCaps: 0, drains: 0,
        // ADR-899: per-settle ms + trigger, tier-seed applied, side-bit drops, painted cache
        settleCalls: at.settleStats.calls, settleRebuilds: at.settleStats.rebuilds,
        settleMsLast: at.settleStats.msLast, settleMsTotal: at.settleStats.msTotal,
        settleTriggerLast: at.settleStats.triggerLast, settleTriggers: { ...at.settleStats.triggers },
        seedRequested: at.tierSeedStats?.requested ?? 0, seedApplied: at.tierSeedStats?.applied ?? 0,
        tintBitDropped: at.tintBitDropped, sideBitDropped: at.sideBitDropped,
        paintedHits: paintedCacheStats.hits, paintedMisses: paintedCacheStats.misses, paintedStores: paintedCacheStats.stores,
        paintedWorkerFallbacks: paintedCacheStats.workerFallbacks, paintedStoreFailures: paintedCacheStats.storeFailures, paintedLookupErrors: paintedCacheStats.lookupErrors, paintedStoresPending: paintedCacheStats.storesPending, planCacheHits: planCacheStats.hits, planCacheMisses: planCacheStats.misses, planCacheStores: planCacheStats.stores, packRuns: packStats.runs, packHits: packStats.hits } } : {}),
      ...(cl ? { net: { inbox: cl.inboxCount, inboxBytes: cl.inboxBytes, inboxMax: cl.stats.inboxMax, inboxBytesMax: cl.stats.inboxBytesMax,
        coalesced: cl.stats.coalesced, staticBacklog: cl.staticBacklog, staticBacklogMax: cl.stats.staticBacklogMax, staticDeferred: cl.stats.staticDeferred,
        pendingInputs: cl.pendingInputs, correctionLast: cl.stats.lastCorrection, correctionMax: cl.stats.maxCorrection,
        snapshots: cl.stats.snapshots },
        tiles: { msgs: cl.tiles.stats.fulls + cl.tiles.stats.deltas + cl.tiles.stats.hits, bytes: cl.tiles.stats.bytes } } : {}),
      ...(at?.vramStats && iso?.renderer?.fallback ? { atlas: { evictions: at.vramStats.evictions, refusals: at.pageBudgetRefusals,
        refusalBackoffHits: at.refusalBackoffHits, pageFaults: at.pageFaults,
        fallbackStep: iso.renderer.fallback.step, fallbackName: iso.renderer.fallback.name,
        hotScale: at.tiers.hotScale, coldScale: at.tiers.coldScale,
        pagesQ: at.pageInBacklog.queue, pagesI: at.pageInBacklog.inflight,
        // ADR-900: per-pool plan + wear pool summary (existed on the manager, never surfaced)
        pools: at.vramStats.pools, wearPool: at.wearPoolInfo, gpuMB: at.stats.gpuMB } } : {}),
    };
  },
  // ADR-566: pieces + raw chunk.height terrain within 12 tiles of the player, for verbatim ADR-562 harness rebuilds.
  structureDump: () => {
    try {
      const p = session.player; const pt = p !== undefined ? world.get(p, Transform) : undefined;
      const tiles = session.client?.tiles.tiles;
      if (!pt || !tiles || !world.isRegistered(BuildPiece)) return undefined;
      const defs = gameplayDefs(world); const pieces: StructureDumpPiece[] = [];
      for (const e of world.query([BuildPiece, Transform])) {
        const t = world.get(e, Transform)!; const bp = world.get(e, BuildPiece)!;
        const def = defs.pieces.get(bp.type); if (!def) continue;
        pieces.push({ key: def.key, x: t.x, y: t.y, z: t.z, rot: bp.rot, tier: bp.tier, variant: bp.variant });
      }
      return structureDumpText({ center: { x: pt.x, y: pt.y }, view: iso?.renderer.camera.view ?? 0, pieces,
        heightAt: (tx, ty) => { const c = tiles.getChunk(tileToChunk(tx), tileToChunk(ty)); return c ? c.height[tileToLocal(ty) * CHUNK_SIZE + tileToLocal(tx)] : undefined; } });
    } catch { return undefined; }
  },
  // ADR-600: which build / asset bucket / atlas pages this phone has, plus the nearest building's wall-vs-roof numbers per face.
  buildingReport: () => {
    try {
      const gate = assetHashGate();
      const L: string[] = [`front menu ${menuShownMs !== undefined ? `${menuShownMs}ms` : "not shown yet"} hashes ${gate.state}${gate.ms ? ` ${gate.ms}ms` : ""}`,
        `build ${BUILD_HASH} assetCache ${assetCacheName()} urls ${contentHashOf(new URL(`${import.meta.env.BASE_URL}art/manifests.index.json`, location.href).href) ? "content-hashed" : versionedAssetUrl("x") === "x" ? "bare" : "versioned"}`];
      const ats = iso?.registry.atlases; if (ats) L.push(`atlases ${[...ats.values()].filter((a) => /^building_t\d/.test(a.key)).map((a) => `${a.key} ${a.columns}x${a.rows}@${a.frameW}x${a.frameH}`).join(" ")}`);
      const p = session.player; const pt = p !== undefined ? world.get(p, Transform) : undefined; const tiles = session.client?.tiles.tiles;
      if (!pt || !tiles || !world.isRegistered(BuildPiece)) return L;
      const defs = gameplayDefs(world); const pieces: StructureDumpPiece[] = [];
      for (const e of world.query([BuildPiece, Transform])) { const t = world.get(e, Transform)!; const bp = world.get(e, BuildPiece)!; const def = defs.pieces.get(bp.type); if (def) pieces.push({ key: def.key, x: t.x, y: t.y, z: t.z, rot: bp.rot, tier: bp.tier, variant: bp.variant }); }
      const data = collectStructureDump({ center: { x: pt.x, y: pt.y }, pieces, heightAt: (tx, ty) => { const c = tiles.getChunk(tileToChunk(tx), tileToChunk(ty)); return c ? c.height[tileToLocal(ty) * CHUNK_SIZE + tileToLocal(tx)] : undefined; } });
      return [...L, ...buildingFaceReport(data, { x: pt.x, y: pt.y })];
    } catch { return undefined; }
  },
  snapshot: () => session.client ? { received: session.client.latestTick >= 0, latestTick: session.client.latestTick, snapshots: session.client.stats.snapshots } : undefined,
  // ADR-254 / ADR-919: never run synchronous full-map computeSpawnPoints() on the main thread while
  // the menu or boot screen is up (froze Galaxy A16 for ~5 s and delayed startIso to 6.1 s under ?diag=1).
  // Compute lazily only after enteredWorld so the menu and renderer startup stay unblocked.
  spawnPoints: (() => { let c: { seed: number; points: { x: number; y: number }[] } | undefined; return () => { if (!enteredWorld) return undefined; return (c ??= (() => { const seed = Number(params.get("seed") ?? menuWorldSeed ?? 1234); return { seed, points: computeSpawnPoints(new ProceduralGenerator({ seed })) }; })()); }; })() });
// ADR-908: phase sinks register at module scope right after startDiag. ADR-905/906/907
// placed this line inside the structureDump callback, so warm/ovl/draw-split read 0.0
// on the phone until a structure dump happened to run.
// ADR-911: worker onmessage named msg out of other
if (diag) { setWarmPhaseSink((_n, ms) => diag.phase("warm", ms)); setOverlayPhaseSink((n, ms) => diag.phase(n === "worker-msg" ? "msg" : "overlay", ms)); setDrawPhaseSink((n, ms) => diag.phase(n, ms)); }
// Ground: replicated tiles from the server (net TileClient, `session.client.tiles.tiles`) once connected;
// a placeholder ground is drawn only while offline.
const placeholder = new TileMap();
for (let y = -64; y < 96; y++) for (let x = -64; x < 96; x++) placeholder.setTile(x, y, 1 + ((x * 7 + y * 13) & 3) % 3);

const colors = ["#000", "#3a5", "#495", "#874"];
/** ADR-122 road / sign tools (world-tools.ts), mounted after the menus; the Build panel reaches them through this. */
let worldTools: WorldToolsHandle | undefined;
const worldToolsApi = { road: (n: number) => worldTools?.road(n), roadSurface: () => worldTools?.roadSurface() ?? 0, placeSign: () => worldTools?.placeSign() ?? false, editNearestSign: () => worldTools?.editNearestSign() ?? false, surfaces: ROADS.surfaces.map((x) => x.name) };
/** Build mode (aim-point placement); `buildMode.preview` is the Renderer's buildPreview. */
// ADR-315: client-local claim border view (Use / hand on a Claim Flag toggles it; a just-placed flag shows it briefly)
const claimView = new ClaimView();
function toggleClaimView(flag: Entity): void { const on = claimView.toggle(flag); farm?.toast(on ? "Claim border shown" : "Claim border hidden"); }
const buildMode = new BuildMode({ input, ctx: () => menuCtx(), send: (i) => sendIntent(i), onPlaced: (p) => { if (p.claim) claimView.placed(p.x, p.y, p.claim.radius, performance.now()); }, device: () => promptDevice(), onPickPiece: () => menus?.open("build"), onBack: () => menus?.open("build"),
  tools: { road: () => worldTools?.road(), sign: () => { if (!worldTools?.editNearestSign()) worldTools?.placeSign(); } },
  aim: () => { const p = session.player; const pt = p !== undefined ? world.get(p, Transform) : undefined; return p !== undefined && pt ? aim.resolve(world, p, pt) : undefined; },
  sound: (k) => audio.ui(k), onActiveChange: (on) => { const c = browserInput.controls; if (c) c.layout = on ? buildTouchLayout : gameplayTouchLayout(); } });
const buildHud = mountBuildHud(root, { buildMode, device: () => promptDevice(), target: canvas,
  screenToWorld: (x, y) => iso ? iso.renderer.camera.cssToWorld(x, y) : screenToWorld(x - innerWidth / 2 + cam.sx, y - innerHeight / 2 + cam.sy),
  blocked: (x, y) => onTouchControl(buildTouchLayout, x, y, innerWidth, innerHeight) });
const buildTouchLayout = { ...DEFAULT_TOUCH_LAYOUTS.building, elements: DEFAULT_TOUCH_LAYOUTS.building.elements.filter((e) => !MENU_BAR_IDS.has(e.id)) };
/** ADR-142: ?dev=sandbox exposes read-only QA handles (build preview, world, player) for automated browser tests. */
{ // ADR-212: memory budget profile + heap-floor leak watchdog (diagnostics only; no UI). window.__survivazMem() for QA/soak.
  const mobile = /android|iphone|ipad|mobile/i.test(navigator.userAgent) || (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches); const prof = MEMORY_BUDGETS[memoryProfileFor(navigator.userAgent, location.search, mobile)];
  const trend = new HeapTrend(); let warned = false; const pm = (): { usedJSHeapSize: number } | undefined => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  setInterval(() => { const m = pm(); if (!m) return; trend.push(performance.now(), m.usedJSHeapSize);
    if (!warned && (trend.leaking(prof) || m.usedJSHeapSize / 1048576 > prof.jsHeapSoftMB)) { warned = true; console.warn(`[memory] ${prof.name} budget: heap ${(m.usedJSHeapSize / 1048576).toFixed(0)} MB, floor slope ${trend.slopeMBPerMin().toFixed(2)} MB/min`); } }, 5000);
  (window as { __survivazMem?: unknown }).__survivazMem = () => ({ profile: prof.name, budget: prof, usedMB: (pm()?.usedJSHeapSize ?? 0) / 1048576, floorMB: trend.lastFloorMB, slopeMBPerMin: trend.slopeMBPerMin(), windows: trend.windows, leaking: trend.leaking(prof), domNodes: document.getElementsByTagName("*").length });
}
if (params.get("dev") === "sandbox") (window as { __qa?: unknown }).__qa = { input, G: () => import("@engine/gameplay"), C: () => import("@engine/core"), R: () => import("@engine/render") /* ADR-656 parity QA */, iso: () => iso, view: () => camRot?.view, setView: (q: number) => camRot?.set(q), entryGuide: () => ({ key: ENTRY_GUIDE_KEY, seen: (() => { try { return entryGuideSeen(localStorage); } catch { return false; } })(), checked: entryGuideChecked }), petKit: () => session.devPetKit(), session: () => session, buildMode, send: (i: MenuIntent) => sendIntent(i), ctx: () => menuCtx(), gp: { buildView, listItemIntents, setStallOpenIntent, stallView, nearestStall, inventoryView, gameplayDefs }, world: () => world, player: () => session.player, menus: () => menus, stalls: () => world.isRegistered(StallHeader) ? [...world.query([StallHeader])].length : 0, roads: () => world.isRegistered(Road) ? [...world.query([Road])].length : 0, signs: () => world.isRegistered(Sign) ? [...world.query([Sign, Transform])].map((e) => signText(world, e)) : [], nodes: () => world.isRegistered(ResourceNode) ? [...world.query([ResourceNode, Transform])].filter((n) => world.getField(n, ResourceNode, "amount") !== 0).map((n) => { const t = world.get(n, Transform)!; const d = gameplayDefs(world).resources.get(world.getField(n, ResourceNode, "kind")!); return { x: t.x, y: t.y, key: d?.key, tool: d?.requiredTool }; }) : [], hint: () => { const p = session.player; return p !== undefined ? toolHint(world, p) : undefined; }, animals: () => world.isRegistered(Animal) ? [...world.query([Animal, Transform])].map((e) => { const t = world.get(e, Transform)!; return { e, x: t.x, y: t.y, kind: world.getField(e, Animal, "kind") }; }) : [], net: () => session.client ? { ...session.client.stats, pending: (session.client as unknown as { pending?: unknown[] }).pending?.length } : undefined, zoom: () => ({ user: camZoom?.user, indoor: camZoom?.indoor, cam: iso?.renderer.camera.zoom, cut: iso?.renderer.indoor }), pos: () => { const p = session.player; const t = p !== undefined ? world.get(p, Transform) : undefined; return t ? { x: t.x, y: t.y } : undefined; } };
/** ADR-179/180: Hotbar1..8 (1-8 keys / D-pad, LB+D-pad) now reach the sim as frame edges; only the
 * pad RB/LB tap cycle (HotbarNext/Prev, which needs the filled-slot list) is sent from here, so nothing fires twice. */
function hotbarInput(): void {
  let slot = -1;
  if (promptDevice() === "gamepad") { const dir = input.pressed("HotbarNext") ? 1 : input.pressed("HotbarPrev") ? -1 : 0;
    if (dir) { const c = menuCtx(); if (c) { try { const cells = hotbarCells(inventoryView(c)); const bar = hotbarCycle(cells, cells.findIndex((x) => x.equipped), dir); slot = bar >= 0 ? cells[bar]!.slot : -1; } catch { /* no inventory yet */ } } } }
  if (slot >= 0) sendIntent(equipIntent(slot));
}
/** Per input update: build mode, and the shared Interact action (E / pad X / touch interact) opening stall / wardrobe panels. */
function onUiFrame(): void {
  inGameplay = false;
  { const t = performance.now(); if (t - hotbarT > 120) { hotbarT = t; hotbar.update(hotbarVisible()); compassHud.update(hotbarVisible() && enteredWorld && !document.querySelector(".boot")); } } // ADR-905: no compass on loading screens // ADR-179 (rebuilds only on change)
  if (input.pressed("ToggleMap")) menus?.toggle("map");
  if (deathUi?.dead) { buildMode.stop(); return; } // ADR-153: dead: only the death screen takes input
  maybeOpenEntryGuide(); // ADR-873
  if (promptDevice() === "gamepad") markNavFocus(); // ADR-142: pad users get a visible menu focus ring
  lootAutoOpen(); // ADR-160 (tracks the open bag even while a menu is up, so closing the panel does not reopen it)
  if (menus?.nav.isOpen) { if (menus.nav.top !== "build") buildMode.stop(); return; }
  // ADR-781: every world entry starts at the canonical view (quarter 0) — a fresh player entity
  // appearing (join, rejoin, respawn into a new body) resets the camera instead of reviving
  // whatever quarter the last session ended on.
  if (session.player !== undefined && !camEntrySeen) { camEntrySeen = true; camRot?.set(0); }
  if (session.player === undefined) camEntrySeen = false;
  camRot?.poll(); // ADR-253: gameplay, build mode and the road tool all rotate (menus own the D-pad / brackets)
  if (buildMode.active) { worldTools?.road(0); buildMode.update(); buildHud.update(); return; }
  buildHud.update();
  worldTools?.update(); if (worldTools?.tool.active) return; // ADR-122: the Road context owns A/B/X/Y/RS while laying
  { const t = performance.now(), dt = padZoomT ? clampEaseDt(t - padZoomT) : 0; padZoomT = t; if (promptDevice() === "gamepad") camZoom?.nudge(input.axis("Camera.Zoom"), dt); } // ADR-177: hold RB + D-pad ↑/↓
  inGameplay = true; hotbarInput(); // ADR-179/180
  if (input.pressed("ToggleBuild") && promptDevice() === "gamepad") { menus?.open("build"); return; } // ADR-136: pad LB+Y (KBM B is a UINav hotkey)
  if (input.pressed("ToggleDemolish")) { buildMode.startDemolish(); return; } // ADR-316: Delete / Backspace / pad LB+B: demolish mode, no hologram
  { const id = padMenuAction(input); if (id) { menus?.open(id); return; } } // ADR-139: pad-only bindings: Select = inventory, LB+Select = crafting, RB+Select = chat
  if (input.pressed("QuickUse") && farm) { const p = session.player; if (p !== undefined && quickUseFires(safeFarmPrompt(p))) farm.trigger(); }
  if (vehicleCtl?.update()) return; // ADR-170: enter / exit (Interact), engine + headlights while driving
  if (ropeCtl?.update()) return; // ADR-351: attach the rope to a leadable animal in reach (Interact, rope equipped)
  if (mountCtl?.update()) return; // ADR-319: get on / off (Interact), mount panel (Mount.Menu)
  if (input.pressed("Interact") && !(session.player !== undefined && stanceMode(world, session.player) >= StanceMode.Carry && stanceMode(world, session.player) !== StanceMode.Aim)) { /* ADR-244: carrying → Interact drops; asleep → wakes */ const c = menuCtx(); const t = c && interactPanel(c); if (t?.panel === "trade") menus?.openStall(t.stall); else if (t?.panel === "station") menus?.openStation(t.station, t.kind); else if (t?.panel === "pet") menus?.openPet(t.pet); else if (t?.panel === "worker") menus?.openWorker(t.worker); else if (t?.panel === "crew") menus?.openCrewStation(); else if (t?.panel === "paint") menus?.openPaint(t.piece); else if (t?.panel === "loot") menus?.openLoot(t.bag); else if (t?.panel === "storage") menus?.openStorage(t.piece); else if (t?.panel === "lootLocked") farm?.toast("That death bag belongs to another player for 60 seconds"); else if (t?.panel === "wardrobe") menus?.open("wardrobe"); else if (t?.panel === "door") sendIntent(toggleDoorIntent(t.piece)); else if (t?.panel === "weather") sendIntent(readWeatherStationIntent(t.piece)); else if (t?.panel === "thermostat") menus?.openThermostat(t.piece); else if (t?.panel === "power") sendIntent(powerToggleIntent(t.piece, !t.on)); /* ADR-590: Use flips the switch, never a panel */ else if (t?.panel === "claim") toggleClaimView(t.piece); else if (t) menus?.open("character"); }
}
/** ADR-160: a loot bag the server opened for us (primary click / tap fallback) shows in the inventory panel once. */
let lootShown: number | undefined;
function lootAutoOpen(): void {
  const c = menuCtx(); if (!c || !world.isRegistered(LootBag)) return; const box = openContainer(c);
  const bag = box !== undefined && world.has(box, LootBag) ? box : undefined;
  if (bag !== undefined && bag !== lootShown && !menus?.nav.isOpen) menus?.open("inventory");
  lootShown = bag;
}
/** Panel refresh cadence: 250ms, 500ms on low-end devices (few cores / little memory / ?gl=lowend). */
const LOW_END = params.get("gl") === "lowend" || (navigator.hardwareConcurrency ?? 8) <= 4 || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 2;
export const MENU_REFRESH_MS = LOW_END ? 500 : 250;
let menuRefreshAt = 0;
/** ADR-172: a party / clan invite used to show only inside its panel. Now a toast plus a badge on Party / clan when one arrives; the badge clears when the invite is answered or expires. */
let inviteSeen = { party: 0, clan: 0 }; let inviteCheckAt = 0;
function inviteNotices(): void {
  const now = performance.now(); if (now < inviteCheckAt || !menus) return; inviteCheckAt = now + 400;
  const c = menuCtx(); if (!c) return;
  let pi: ReturnType<typeof partyView>["invite"]; let ci: ReturnType<typeof clanView>["invite"];
  try { pi = partyView(c).invite; ci = clanView(c).invite; } catch { return; }
  const pk = pi?.party ?? 0, ck = ci?.clan ?? 0;
  if (pk !== inviteSeen.party) { if (pi) farm?.toast(`${pi.fromName} invited you to a party: open Party`); menus.setBadge("party", pi ? 1 : 0); }
  if (ck !== inviteSeen.clan) { if (ci) farm?.toast(`${ci.fromName} invited you to a clan: open Clan`); menus.setBadge("clan", ci ? 1 : 0); }
  inviteSeen = { party: pk, clan: ck };
}
let indoorT = 0;
let renderAlpha = 1; // ADR-173: name tags follow the same interpolated position as the sprites
function render(w: World, alpha: number): void {
  const drawT0 = drawMark(); // ADR-907: pre segment (no clock read without diag)
  renderAlpha = alpha;
  wireChat();
  try { deathUi?.frame(); } catch { /* never break a frame */ }
  const dayFrac = sampleDayClock(w, session.client, alpha); // ADR-115: one clock for lighting + HUD
  const sunFrac = sunFraction(w, dayFrac); // ADR-283: seasonal sunrise / sunset for day-night audio + FX
  audioFrame(w, sunFrac);
  inviteNotices();
  if (menus?.nav.isOpen) { const now = performance.now(); if (now >= menuRefreshAt) { menuRefreshAt = now + MENU_REFRESH_MS; menus.refresh(); } }
  iso?.syncGhost(buildMode.preview, w);
  if (iso) {
    iso.status = { localServer: spStatus?.state ?? (session.client ? "n/a (remote)" : "idle"), snapshots: session.client?.stats.snapshots ?? 0, ...(spStatus?.error ? { error: spStatus.error } : {}) };
    { const t = performance.now(); const dt = indoorT ? clampEaseDt(t - indoorT) : 0; camZoom?.setIndoor(iso.renderer.indoor, dt); camZoom?.setBuild(buildMode.active, dt); indoorT = t; } // ADR-206: ease in under a roof; building mode zooms in further for precise placement
    try { syncUnderground(iso.renderer as { underground?: number }, w, session.player); } catch { /* never break a frame */ } // ADR-263
    try { syncPrecipTemp(iso.renderer as { precipTempC: number | undefined }, w, session.player); } catch { /* never break a frame */ } // ADR-867: precipitation type follows the player's local air temperature
    iso.corrections = session.client; fxLayer.pre();
    const before = iso.renderer.completeFrames;
    drawPhase("pre", drawT0); // ADR-907: HUD/audio/ghost/camZoom/fx.pre end; sync+gl timed in IsoView
    iso.render(w, session.client?.tiles.tiles, session.player, alpha, dayFrac);
    if (iso.renderer.completeFrames !== before) camRot?.frameComplete();
    { const fxT0 = drawMark(); try { fxLayer.draw(sunFrac); } catch { /* effects must never break a frame */ } drawPhase("fx", fxT0); } // ADR-907
    { const diagT0 = drawMark(); diag?.afterRender(); drawPhase("diag", diagT0); } return; // ADR-907: diag's own cost
  }
  if (!ctx) return;
  const canvas = debugCanvas;
  const dpr = devicePixelRatio || 1;
  if (canvas.width !== innerWidth * dpr) { canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr; }
  const p = session.player; const pt = p !== undefined ? w.get(p, Transform) : undefined;
  cam = worldToScreen(pt?.x ?? 16, pt?.y ?? 16);
  ctx.setTransform(dpr, 0, 0, dpr, (innerWidth / 2 - cam.sx) * dpr, (innerHeight / 2 - cam.sy) * dpr);
  ctx.clearRect(-1e5, -1e5, 2e5, 2e5);
  const { tileW: tw, tileH: th } = DEFAULT_ISO;
  const map: TileMap = session.client?.tiles.tiles ?? placeholder;
  const cx = Math.floor(pt?.x ?? 16), cy = Math.floor(pt?.y ?? 16);
  for (let y = cy - 20; y < cy + 20; y++) for (let x = cx - 20; x < cx + 20; x++) {
    const s = worldToScreen(x, y); ctx.fillStyle = colors[map.getTile(x, y)] ?? "#333";
    ctx.beginPath(); ctx.moveTo(s.sx, s.sy); ctx.lineTo(s.sx + tw / 2, s.sy + th / 2); ctx.lineTo(s.sx, s.sy + th); ctx.lineTo(s.sx - tw / 2, s.sy + th / 2); ctx.fill();
  }
  const ts = w.store(Transform), ps = w.store(PrevTransform);
  for (const e of w.query([Transform])) {
    const i = entityIndex(e); const cur = ts.get(i)!; const prev = ps.get(i) ?? cur;
    const s = worldToScreen(lerp(prev.x, cur.x, alpha), lerp(prev.y, cur.y, alpha));
    ctx.fillStyle = e === p ? "#fd4" : w.predicted.has(e) ? "#fd4" : "#9cf"; ctx.beginPath(); ctx.arc(s.sx, s.sy + th / 2 - 12, e === p ? 10 : 6, 0, Math.PI * 2); ctx.fill();
  }
}

// ADR-831: on touch/mobile devices cap client catch-up steps to 2 per frame so a single slow frame
// cannot trigger a 5-step spiral of death (the singleplayer server runs in its own Web Worker at 20 Hz).
const mobileMaxSteps = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches ? 2 : 5;
const mobileStepBudget = /android|iphone|ipad|ipod|mobile/i.test(typeof navigator !== "undefined" ? navigator.userAgent : "") && !isConsoleHost() ? { maxStepMsPerFrame: 32 } : {};
// ADR-906: diag-only advance() interior split (step vs draw); absent diag = no clock.
const loopPhase = diag ? { phaseClock: () => performance.now(), onPhase: (name: "step" | "draw", ms: number, steps: number) => diag.phase(name, ms, steps) } : {};
let loop: FixedLoop = createGameLoop(world, { render, smoothVsync: true, maxStepsPerFrame: mobileMaxSteps, ...mobileStepBudget, ...loopPhase });
function useWorld(w: World): void { world = w; loop = createGameLoop(w, { render, smoothVsync: true, maxStepsPerFrame: mobileMaxSteps, ...mobileStepBudget, ...loopPhase }); sendStoredLook(); }

// ---- ADR-114 character creator (?creator=shot harness only since ADR-851 moved it to the menu roster) ----
async function runCreatorShot(shot: NonNullable<typeof creatorShot>): Promise<void> {
  const w = window as { __creatorReady?: unknown }; const t0 = performance.now(); let stage = "art";
  const timer = setTimeout(() => { if (!w.__creatorReady) w.__creatorReady = { ok: false, error: "timeout", seed: shot.seed, facing: shot.facing, stage, ms: Math.round(performance.now() - t0), hidden: document.visibilityState }; }, shot.timeoutMs);
  await isoReady; stage = "catalog"; await iso?.ensureWearShards(); const catalog = iso?.registry.cosmetics?.size ? iso.registry.cosmetics : undefined;
  if (!catalog) { clearTimeout(timer); w.__creatorReady = { ok: false, seed: shot.seed, error: "customization pack not loaded" }; return; }
  const appearance = creatorShotLook(catalog, shot.seed, shot.body); stage = "creator";
  void showCharacterCreator({ root: uiRoot(), catalog, initial: { v: 1, name: `Survivor ${shot.seed}`, appearance }, title: "Create your character", pads: () => [],
    preview: iso ? { registry: iso.registry, sources: iso.renderer.atlas.sources, mode: params.get("preview") === "2d" ? "canvas2d" : "auto" } : undefined, artBase: `${import.meta.env.BASE_URL}art/ui/creator/`,
    shot: { facing: shot.facing, freeze: shot.freeze, onStage: (s) => { stage = s; }, onReady: ({ renderer }) => { clearTimeout(timer); if (!w.__creatorReady) w.__creatorReady = { ok: true, seed: shot.seed, facing: shot.facing, body: appearance.bodyType, freeze: shot.freeze, renderer, appearance, ms: Math.round(performance.now() - t0) }; } } });
}
let activeChar: StoredCharacter | undefined;
/** ADR-852: the roster's art readiness, resolved independently of the screen. The catalog
 * settles as soon as one exists — the ADR-837 boot-catalog path lands long before the full
 * renderer build — and the sprite-preview source settles when the renderer itself lands.
 * Both settle to undefined when the build falls back or fails; neither ever rejects. */
function rosterCatalogReady(): Promise<import("@engine/core").CosmeticCatalogLike | undefined> {
  return (async () => {
    const early = await bootCatalogReady;
    if (early) return early;
    await isoReady; await iso?.ensureWearShards();
    return iso?.registry.cosmetics?.size ? iso.registry.cosmetics : undefined;
  })().catch(() => undefined);
}
function rosterPreviewReady(): Promise<CreatorPreviewSource | undefined> {
  return (async () => {
    await isoReady;
    return iso ? { registry: iso.registry, sources: iso.renderer.atlas.sources, mode: previewModeFromQuery(params) } : undefined;
  })().catch(() => undefined);
}
/** ADR-851: the main-menu Characters screen, opened over the boot menu. ADR-852: it opens
 * IMMEDIATELY. The ADR-851 version awaited the deferred renderer build (isoReady, ADR-761)
 * and the wear shards before showing anything, so on a slow or stalled build the Characters
 * button — and, through the menu's selected-character gate, Singleplayer and Join too — was
 * a dead click: no screen, no feedback, and a rejection anywhere in the chain became an
 * unhandled promise at the fire-and-forget call site with done() never called. Now the list
 * renders at once (names, selection and actions need no art), previews upgrade when the
 * catalog / registry land, the picker waits on the catalog with a visible loading note,
 * failures surface the error overlay, and done() always runs — the menu is never wedged. */
function openRosterScreen(done: () => void, editId?: string): void {
  let finished = false;
  const finish = (): void => { if (!finished) { finished = true; done(); } };
  try {
    startIso(); // a gamepad-only session may not have kicked the deferred build yet (ADR-761)
    const catalog = iso?.registry.cosmetics?.size ? iso.registry.cosmetics : undefined;
    void showCharacterRoster({ root: uiRoot(), catalog, catalogReady: rosterCatalogReady(), previewReady: rosterPreviewReady(),
      ...(iso && catalog ? { preview: { registry: iso.registry, sources: iso.renderer.atlas.sources, mode: previewModeFromQuery(params) } } : {}),
      ...(editId ? { editId } : {}), artBase: `${import.meta.env.BASE_URL}art/ui/creator/` })
      .then(finish, (e: unknown) => { showRenderError("Characters couldn't open", e instanceof Error ? e.message : String(e)); finish(); });
  } catch (e) { showRenderError("Characters couldn't open", e instanceof Error ? e.message : String(e)); finish(); }
}
const playerName = (): string => activeChar?.name ?? session.savedName ?? "";
/** On join: send the stored look as SetAppearance (server validates: catalog, unlocks, first-join gate). Existing
 * characters (Wardrobe.created) keep their server look unless the creator was just used to edit it. */
let lookSent: World | undefined, lookEdited = false;
function sendStoredLook(): void {
  const c = activeChar; if (!c) return; const w = world; let tries = 0;
  const t = setInterval(() => {
    if (world !== w || lookSent === w || ++tries > 100) { clearInterval(t); return; }
    const p = session.player; if (p === undefined) return;
    clearInterval(t); lookSent = w;
    if (hasCreatedLook(w, p) && !lookEdited) return;
    if (!sendIntent(setAppearanceIntent(c.appearance))) console.warn("appearance not sent");
  }, 100);
}

let pumpLocal: ((ms: number) => void) | undefined;
function pollServerTelemetry(read: () => Promise<import("./local-worker-protocol.js").ServerTelemetry | undefined>): void {
  spTelemetryStop?.(); spTelemetryStop = undefined; spTelemetry = undefined;
  if (params.get("diag") !== "1" && !perfScenario) return; // ADR-894: perf dump carries persist/server too
  const timer = setInterval(() => { void read().then((t) => { if (t) spTelemetry = t; }, () => { /* a stopped server just stops answering */ }); }, 1000);
  spTelemetryStop = () => clearInterval(timer);
}
/** Singleplayer local-server status (./local.ts localStatus) once singleplayer starts; diag + camera fallback. */
let spStatus: { state: string; error: string | undefined } | undefined;
const settings = loadSettings();
/** Singleplayer: in-browser authoritative server (lazy chunk) in "singleplayer" mode; human bots spawn automatically. */
async function startSingleplayer(chosenSeed?: number, spawnIndex?: number): Promise<void> {
  const { createLocalServer, openBrowserStore, localStatus } = await dynImport(() => import("./local.js"));
  spStatus = localStatus;
  try {
    // ADR-579: settings are re-read here, not taken from the module-level snapshot (which is
    // captured at page load): a rule changed in the Settings screen this session — zombies off
    // above all — must reach world creation, or the world is created under the stale rule and
    // the save locks it in (the ADR-535 toggle appeared broken: zombies in a "zombies-off" world).
    const fresh = loadSettings();
    // ADR-894: perf runs use default population/rules, not the player's stored settings
    // (a zombies-off/hardcore/bots=12 profile would make the evidence unrepresentative);
    // an explicit ?bots= still wins for driver experiments.
    const bots = perfScenario ? Number(params.get("bots") ?? 3) : Number(params.get("bots") ?? fresh.bots);
    const rules = perfScenario ? { hordes: true, hordeGraceDays: 3, aiHumans: true, zombies: true, creative: false, hardcore: false } : newWorldRules(fresh);
    localStatus.state = "opening-store";
    stampPlayed("singleplayer");
    const devSandbox = !perfScenario && params.get("dev") === "sandbox"; // ADR-140: QA sandbox, own throwaway save slot (ADR-894: perf is not sandbox — no starter kit/shared spawn)
    // ADR-894 save safety: perf gets its own throwaway DB (deleted before the run by the
    // scenario setup), never engine-local-*/engine-p2p-host-*/engine-sandbox.
    const dbName = perfScenario ? perfDbName(perfScenario) : devSandbox ? "engine-sandbox" : `engine-local-${params.get("player") ?? "1"}`;
    // ADR-646: the wear shards MUST be merged before the catalog is read here. ADR-555 defers them
    // out of the boot manifest, and ADR-642's build-first flow starts the server before character
    // creation (the old ensureWearShards caller) — so the server started with NO catalog: no
    // customization handlers, no placeholder looks, and every creator look silently dropped,
    // leaving the renderer's dressed default on every character. The build/loading screen is up
    // for this wait (startSingleplayer runs inside buildWorld / enterWorld).
    // ADR-837: wait only for the merged manifest + wear shards (bootCatalogReady, ~0.5 s) instead
    // of the full GPU setRegistry/upload/warmup (isoReady, 5-25 s), so the singleplayer Web Worker
    // boots, opens IndexedDB, computes mapCache/aiSpawnPoints, and spawns the world IN PARALLEL
    // with IsoView.create(). If iso already exists, ensureWearShards() merges any deferred shards.
    await iso?.ensureWearShards();
    const earlyCatalog = await bootCatalogReady;
    const catalog = (iso?.registry.cosmetics?.size ? iso.registry.cosmetics : undefined) ?? earlyCatalog;
    const log = (m: string): void => console.info(`[local] ${m}`);
    // ADR-105: run the server sim + bots in a Web Worker (keeps the main thread for render/input, big win on phones);
    // ?worker=0, no Worker support, or a worker that fails/stalls on startup falls back to the in-tab server.
    const { startWorkerServer } = await dynImport(() => import("./local-bridge.js"));
    // ADR-845: the seed screen's spawn points + region plans for this seed (computed off-thread while the player was choosing; an in-flight
    // survey is awaited briefly — finishing it beats redoing it cold). One-shot: nothing of it stays on the main thread once the server has it.
    const handoff = chosenSeed !== undefined ? await takeSeedHandoff(chosenSeed) : undefined;
    releaseSurveyPool(); // ADR-843: a survey that was still running at world entry has finished now — terminate the workers
    // ADR-254: ?seed=N forces a reproducible world; otherwise createLocalServer picks a random seed for a new save.
    const seedParam = params.get("seed"); const seedOpt = perfScenario ? { seed: perfSeed } : chosenSeed !== undefined ? { seed: chosenSeed } : seedParam != null && seedParam !== "" && Number.isFinite(Number(seedParam)) ? { seed: Number(seedParam) } : {}; // ADR-894: fixed perf seed unless ?seed= overrides
    let local: import("./local-bridge.js").LocalServerHandle | undefined = params.get("worker") === "0" ? undefined
      : await startWorkerServer({ dbName, bots, devSandbox, worldRules: rules, catalog, status: localStatus, log, timeoutMs: 45000, ...seedOpt, ...(spawnIndex !== undefined ? { spawnIndex } : {}), ...(handoff ? { worldgenHandoff: handoff } : {}) });
    if (!local) {
      const store = await openBrowserStore(dbName);
      localStatus.state = "starting";
      const inTab = await createLocalServer({ store, bots, devSandbox, worldRules: rules, ...seedOpt, ...(spawnIndex !== undefined ? { spawnIndex } : {}), ...(handoff ? { worldgenHandoff: handoff.box } : {}), ...(catalog ? { catalog } : {}), log });
      pumpLocal = inTab.pump; if (devSandbox) (window as { __qaServer?: unknown }).__qaServer = inTab.game; // ADR-145 QA: in-tab server (?worker=0)
      local = { inWorker: false, createTransport: () => inTab.createTransport(), save: async () => { await inTab.game.persist?.saveAll(); }, telemetry: async () => inTab.game.telemetry(), stop: () => inTab.stop() };
    }
    await isoReady; await iso?.ensureWearShards();
    log(local.inWorker ? "server running in Web Worker" : "server running in tab");
    // ADR-543: the console line above is invisible on a phone screenshot — put the same fact where ?diag=1
    // and window.__survivazLoadCost() can show it (read paths only; no behaviour change).
    serverLocation = serverLocationNote(local.inWorker, params.get("worker") === "0");
    loadCost.note(serverLocation);
    const srv = local;
    pollServerTelemetry(() => srv.telemetry()); // ADR-860: ?diag=1 only (see pollServerTelemetry)
    let wiped = false; // after "Delete save" nothing may write the slot again
    const onSpPagehide = (): void => { if (!wiped) void srv.save(); };
    addEventListener("pagehide", onSpPagehide);
    leaveCurrent = async () => { removeEventListener("pagehide", onSpPagehide); spTelemetryStop?.(); spTelemetryStop = undefined; if (!wiped) await srv.save(); };
    deleteInfo = perfScenario ? undefined : () => ({ label: "Delete save", settingsOption: true, // ADR-894: no delete entry pointing at a perf slot
      message: `Delete singleplayer save slot ${SLOT}: the world, your character, inventory, bots' memories and appearance. This can't be undone.`,
      run: async ({ resetSettings }) => {
        wiped = true; pumpLocal = undefined; session.onEnded = undefined; session.disconnect();
        await srv.stop(); // closes the IndexedDB connection so the delete isn't blocked by this tab
        const { wipeSingleplayerSave } = await dynImport(() => import("./delete-progress.js"));
        const r = await wipeSingleplayerSave({ slot: SLOT, resetSettings });
        setTimeout(() => backToMenu(r.ok ? r.message : `${r.message} Then use Main menu → Manage saves.`), r.ok ? 1200 : 4000);
        if (!r.ok) throw new Error(r.message);
        return r.message;
      } });
    localStatus.state = "connecting";
    useWorld(await session.connect("local", playerName(), srv.createTransport()));
    localStatus.state = "running";
    sessionInfo = () => ({ label: `Singleplayer · World seed: ${menuWorldSeed ?? chosenSeed ?? seedOpt.seed ?? "random"}`, leaveLabel: "Main menu", onLeave: quitToMenu });
  } catch (e) {
    localStatus.state = "failed"; localStatus.error = e instanceof Error ? e.message : String(e);
    showRenderError("Singleplayer failed to start", `${localStatus.error}\nReload, or close other tabs of the game — please report this text.`);
    throw e;
  }
}
/** P2P: return to the main menu with a one-shot notice (the menu flow is one-shot, so reload). */
const P2P_NOTICE_KEY = "engine-p2p-notice";
/** ADR-236: a multiplayer session ending lands on the Multiplayer page (its notice shown there). */
const MENU_PAGE_KEY = "engine-menu-page";
function backToMenu(notice: string, page?: "multiplayer"): void {
  try { sessionStorage.setItem(P2P_NOTICE_KEY, notice); if (page) sessionStorage.setItem(MENU_PAGE_KEY, page); } catch { /* private mode */ }
  location.reload();
}
async function p2pSignaling(): Promise<import("./p2p.js").Signaling> {
  const { PeerJsSignaling, resolveIceServers } = await dynImport(() => import("./p2p.js"));
  return new PeerJsSignaling({ iceServers: resolveIceServers(params.get("ice") ?? import.meta.env["VITE_ICE_SERVERS"]) });
}
/** Host game: authoritative server in this tab (mode "multiplayer"), guests over WebRTC, room code via signaling. */
async function startHost(chosenSeed?: number, spawnIndex?: number): Promise<void> {
  const [{ startP2PHost }, { openBrowserStore }, { hostPlayerCap, detectDevice }] = await Promise.all([dynImport(() => import("./host.js")), dynImport(() => import("./local.js")), dynImport(() => import("./p2p.js"))]);
  const cap = hostPlayerCap(detectDevice(), settings.hostCap);
  let host: import("./host.js").P2PHost;
  try {
    stampPlayed("hosted");
    // ADR-646: same catalog handoff as startSingleplayer — merge the deferred wear shards before
    // reading the catalog, or the hosted server starts without customization and drops every look.
    await isoReady; await iso?.ensureWearShards();
    const handoff = chosenSeed !== undefined ? await takeSeedHandoff(chosenSeed) : undefined; // ADR-845 (the hosted server runs in this tab)
    releaseSurveyPool();
    host = await startP2PHost({ ...(chosenSeed !== undefined ? { seed: chosenSeed } : {}), ...(spawnIndex !== undefined ? { spawnIndex } : {}), ...(handoff ? { worldgenHandoff: handoff.box } : {}), worldRules: newWorldRules(), signaling: await p2pSignaling(), store: await openBrowserStore(`engine-p2p-host-${params.get("player") ?? "1"}`), cap: cap.cap, capDetail: cap.detail,
      ...(iso?.registry.cosmetics?.size ? { catalog: iso.registry.cosmetics } : {}), log: (m) => console.info(`[host] ${m}`) });
  } catch (e) { backToMenu(`Couldn't host: ${e instanceof Error ? e.message : String(e)}`, "multiplayer"); return; }
  pumpLocal = host.local.pump;
  pollServerTelemetry(async () => host.local.game.telemetry()); // ADR-860: the hosted server is in-tab — read its telemetry directly (?diag=1 only)
  const { formatRoomCode } = await dynImport(() => import("./p2p.js"));
  const end = (): void => { void host.leave().finally(() => backToMenu("Session ended.", "multiplayer")); };
  leaveCurrent = () => host.leave();
  deleteInfo = () => ({ label: "Delete hosted world", settingsOption: false,
    message: "The hosted world can't be deleted while you are hosting it. End the session first, then use Main menu → Manage saves → Delete hosted world.",
    run: () => Promise.reject(new Error("End the session first (Pause → End session), then delete it from the main menu.")) });
  // ADR-236: room code, players and status live in Pause → Session (no box over the game)
  sessionInfo = () => ({ label: `World seed: ${host.local.game.world.seed} · Hosting${cap.mobile ? " (mobile)" : ""} · keep this tab open. Friends join from Multiplayer → Join a friend.`, leaveLabel: "End session", onLeave: end,
    rows: () => [["Room code", formatRoomCode(host.code)], ["Players", `${host.players().length}/${host.cap}`], ["Status", session.status]],
    players: () => host.players() });
  const onHostUnload = (): void => host.unload();
  addEventListener("beforeunload", onHostUnload);
  addEventListener("pagehide", onHostUnload);
  const origLeaveHost = leaveCurrent;
  leaveCurrent = () => { removeEventListener("beforeunload", onHostUnload); removeEventListener("pagehide", onHostUnload); spTelemetryStop?.(); spTelemetryStop = undefined; return origLeaveHost?.(); };
  useWorld(await session.connect("p2p-host", playerName(), host.hostTransport));
  host.hostClientId = session.client?.clientId;
}
/** Join with code: guest over WebRTC; "Host ended the session" (or a lost link) returns to the menu. */
async function startJoin(raw: string): Promise<void> {
  const [{ guestTransport }, { normalizeRoomCode, formatRoomCode }] = await Promise.all([dynImport(() => import("./host.js")), dynImport(() => import("./p2p.js"))]);
  const code = normalizeRoomCode(raw);
  if (!code) { backToMenu("That isn't a valid room code (6 letters/digits, e.g. ABC-234).", "multiplayer"); return; }
  session.onEnded = (detail) => backToMenu(detail, "multiplayer");
  leaveCurrent = () => { session.onEnded = undefined; session.disconnect(); };
  deleteInfo = () => remoteDeleteInfo("this host", () => { session.onEnded = undefined; session.disconnect(); backToMenu("Your progress on that host was deleted. Join again to start fresh."); });
  sessionInfo = () => ({ label: `Joined a friend's game (room ${formatRoomCode(code)}).`, leaveLabel: "Leave", onLeave: () => { session.onEnded = undefined; session.disconnect(); backToMenu("You left the session.", "multiplayer"); },
    rows: () => [["Room code", formatRoomCode(code)], ["Status", statusText()], ["Ping", pingLabel(session.rttMs)]] });
  netStatus ??= mountNetStatus(session, uiRoot());
  try { useWorld(await session.connect(`p2p:${code}`, playerName(), guestTransport(await p2pSignaling(), code))); }
  catch (e) { session.onEnded = undefined; backToMenu(`Couldn't join ${formatRoomCode(code)}: ${e instanceof Error ? e.message : String(e)}`, "multiplayer"); }
}
/** Remote server / P2P guest: ask the server to delete *my* character (DeleteMyProgressCmd, ADR-099); resolves on ProgressDeleted. */
function remoteDeleteInfo(where: string, after: () => void): NonNullable<ReturnType<NonNullable<typeof deleteInfo>>> {
  return { label: "Delete my progress", settingsOption: false,
    message: `Delete your character on ${where}: inventory, appearance, party/clan membership (leadership passes on) and market stalls. Other players are not affected. This can't be undone.`,
    run: () => new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => { session.onProgressDeleted = undefined; reject(new Error("No answer from the server — try again later.")); }, 10_000);
      session.onProgressDeleted = () => { clearTimeout(t); session.onProgressDeleted = undefined; resolve("Progress deleted. Starting a new character…"); setTimeout(after, 800); };
      if (!session.deleteMyProgress()) { clearTimeout(t); session.onProgressDeleted = undefined; reject(new Error("Not connected.")); }
    }) };
}
const statusText = (): string => `${session.status}${session.detail && session.detail !== session.savedUrl && session.status !== "connected" ? ` (${session.detail})` : ""}`;
function connectRemote(url: string): void {
  leaveCurrent = () => session.disconnect();
  // ADR-236: Pause → Session replaces the old connect box: server, status, ping, account, Reconnect / Disconnect
  sessionInfo = () => ({ label: "Dedicated server.", leaveLabel: session.status === "connected" ? "Disconnect" : "Main menu",
    onLeave: () => { session.disconnect(); if (useMenu) backToMenu("Disconnected from the server.", "multiplayer"); },
    rows: () => [["Server", url], ["Status", statusText()], ["Ping", session.status === "connected" ? pingLabel(session.rttMs) : "—"], ["Account", session.account ? `${session.account.slice(0, 8)}…${session.restored ? " (restored)" : ""}` : "new"]],
    actions: () => session.status === "connected" || session.status === "connecting" ? [] : [["Reconnect", () => connectTo(url, playerName())]] });
  deleteInfo = () => session.status === "connected" ? remoteDeleteInfo("this server", () => {
    // the server kicks us shortly; reconnect with the same token = a fresh character (the roster
    // character is re-applied on the next menu entry; here the in-game character panel opens)
    session.disconnect(); session.connect(url, session.savedName ?? "").then((w) => { useWorld(w); menus?.open("character"); }, (e: unknown) => console.warn("reconnect failed", e));
  }) : undefined;
}
const connectTo = (url: string, name: string): void => { connectRemote(url); session.connect(url, name).then(useWorld, (e: unknown) => console.warn("connect failed", e)); };
let netStatus: ReturnType<typeof mountNetStatus> | undefined;
const defaultUrl = serverParam ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.hostname || "localhost"}:7777`;
/**
 * Task 14: once the world is loaded (session connected, player spawned, nearby chunks streamed), tell the
 * server with gameplay.ready — until then the server freezes this player's vitals, diseases, pet hunger
 * and pack spoilage, so nothing drains while the player is still loading in.
 */
/** ADR-370: bounded warm-up drain after the world is ready — the first frames already draw under the loading overlay, so their stream page-ins are queued; wait for the queue to drain (or the window to expire) before the overlay lifts.
 * ADR-374: before draining, page the sprites actually on screen tier-0. The boot warm-up could
 * only page visible-pin art (no world existed yet, so no first-view set was knowable); now the
 * player has spawned and frames have synced the view world, so the sprite ids in iso.view are
 * the first view — warmupKeysForSprites turns them into page keys and warmupFirstView requests
 * them first (it pumps while it waits, so this does not stall the way the boot window used
 * to). The drain after it covers whatever the draws queued. A failure here must never block
 * ready: the drain still runs and the overlay still lifts on its own timeout.
 * ADR-544: the two 1500 ms windows above are replaced by one shared 25 s cap (first-view-drain.ts):
 * the overlay no longer lifts on a timer while pages are still landing — it lifts once pending
 * == 0, or at the cap if the drain is pathological. The cap sits inside the 30 s absolute
 * READY_TIMEOUT_MS; the user accepted a 20–30 s loading screen for a finished world. */
/** ADR-643: the renderer's own account of what the view still owes (terrain builds deferred by the
 * ADR-577 budget, an atlas settle in flight) plus its complete-frame serial. */
const viewRenderState = (): { terrainPending: number; settling: boolean; completeFrames: number; retierDue: boolean } => {
  const r = iso?.renderer as unknown as { viewRenderPending?: () => { terrain: number; settling: boolean; retierDue?: boolean }; completeFrames: number } | undefined;
  const p = r?.viewRenderPending?.() ?? { terrain: 0, settling: false };
  return { terrainPending: p.terrain, settling: p.settling, completeFrames: r?.completeFrames ?? 0, retierDue: p.retierDue === true };
};
/** ADR-660: the pre-entry re-tier (IsoRenderer.settleForEntry; Canvas2D has none — resolves false).
 *  ADR-899: the first-view sprite ids ride along so the atlas marks them used before judging
 *  the re-tier — the settle used to plan against whatever the overlay frames happened to draw. */
const settleForEntry = async (ids?: Iterable<number>): Promise<boolean> => {
  const r = iso?.renderer as unknown as { settleForEntry?: (ids?: Iterable<number>) => Promise<boolean> } | undefined;
  return (await r?.settleForEntry?.(ids)) ?? false;
};
/** ADR-797: stamp the re-tier spacing clock when the entry overlay lifts, so the first in-play
 *  re-tier's fast gap runs from entry instead of firing a few seconds into play. */
const stampRetierClock = (): void => {
  diag?.markEntry(); diag?.markHide(); // ADR-893/896: entry-relative records + overlay-hide marker
  // ADR-846: idle-time warm of the first Crafting / Inventory / Map open (icon set + panel builders), after the entry churn (0-6 s).
  // ADR-860: the warm queue's one-shot builds may start on a timeout slot only while the quality
  // governor's frame EMA is at its 20 ms target — never on frames already over budget (an
  // unknown EMA, e.g. the Canvas2D path, counts as over budget: genuine idle slots still run).
  if (!perfScenario) setTimeout(() => menus?.startWarm({ overBudget: () => (iso?.renderer.quality?.governor.ema ?? Infinity) > 20 }), 6000); // ADR-894: warm map build would write the session map view from a perf world
  setPaletteSessionPlaying(true); // ADR-846: HUD-ready — palette workers stay up for the session (their teardown blocked the main thread mid-play)
  const r = iso?.renderer as unknown as { stampRetierClock?: () => void } | undefined;
  r?.stampRetierClock?.();
};
/** ADR-662: store the entry view's drawn atlas set (a few seconds in, once the first frames have drawn it) so the
 *  next boot's atlas plan starts from it (tier-seed.ts). */
const rememberTierPlan = (): void => { if (perfScenario) return; /* ADR-894: a perf entry must not overwrite the player tier plan */ const save = (): void => { const n = saveTierSeedUnion(iso?.renderer.atlas as unknown as TierSeedAtlas | undefined); if (n) loadCost.note(`tier plan remembered: ${n} atlases`); }; save(); setTimeout(save, 5000); }; // ADR-901: union at entry + entry+5s (thin seed re-armed futile settles)
/** ADR-643: instant probe — is the view already fully rendered? (Zero-timeout page-in probe plus
 *  the render state; a complete frame follows within a frame or two of all three clearing.) */
const viewRenderedNow = async (): Promise<boolean> => {
  const view = iso; if (!view) return true;
  const st = viewRenderState();
  if (st.terrainPending > 0 || st.settling || st.retierDue) return false; // ADR-660: a due re-tier is settled behind the build screen
  const probe = await view.renderer.atlas.warmupDrain?.(0);
  return probe === undefined || probe.drained;
};
/** ADR-897 (user ruling 2026-12-29): the loading screen stays until the world truly finishes
 *  loading — every entry path awaits the settle + drain to genuine completion (the old
 *  "background" settle for new characters raced the reshown probe and could finish in game as a
 *  freeze + pop; ADR-851 removed the creator wait it was hiding behind). `progress` feeds the
 *  loading screen's rendering stage so a long honest wait reads as progress, not a hang. */
const drainFirstView = async (progress?: (fraction: number, label: string) => void): Promise<void> => {
  const view = iso; if (!view) return;
  // ADR-797: request the deferred wear shards at entry — the join flow never called this, so
  // phones entered with an empty cosmetics catalog and the first replicated look triggered the
  // registry rebuild mid-world instead. Singleplayer/host already load them pre-entry (ADR-646),
  // so this is an idempotent no-op there. Never rejects (failures stay deferred for a retry).
  await view.ensureWearShards();
  // ADR-643: entry waits for a fully RENDERED view, not just paged-in textures — the collector
  // re-reads the view's sprites every pass (a new character's look, sent after the creator, lands
  // in the view a few snapshots later and must be paged in too), and the wait ends only when a
  // complete frame has been presented with terrain builds done and the atlas settled.
  // ADR-898: narrow the want set to the actual first view — camera-visible (generous margin
  // for tall art anchored below the rect) or player-near (radius covers the viewport diagonal
  // at the current zoom, so a camera that has not snapped to the player yet cannot exclude the
  // spawn view). Sprites without a position, or no player position yet, are always included:
  // narrowing must never drop art the first frame draws. The old collect took every replicated
  // sprite in the AOI, so the capped warm-up budget spent itself on far art and far refused
  // pages held the drain.
  const collect = (): number[] => {
    const ids: number[] = [];
    const p = session.player; const pt = p !== undefined ? world.get(p, Transform) : undefined;
    const cam = view.renderer.camera; const rect = cam.visibleRect(512);
    const radius = 48 + Math.hypot(cam.viewW, cam.viewH) / (2 * Math.max(0.01, cam.scale)) / 16;
    for (const ve of view.view.query([Sprite])) {
      const id = view.view.getField(ve, Sprite, "spriteId"); if (id === undefined) continue;
      const x = view.view.getField(ve, Transform, "x"); const y = view.view.getField(ve, Transform, "y");
      if (x === undefined || y === undefined || !pt) { ids.push(id); continue; }
      if (Math.hypot(x - pt.x, y - pt.y) <= radius) { ids.push(id); continue; }
      const s = worldToScreen(x, y, 0, view.renderer.iso);
      if (s.sx >= rect.x0 && s.sx <= rect.x1 && s.sy >= rect.y0 && s.sy <= rect.y1) ids.push(id);
    }
    return ids;
  };
  // ADR-837: behind the loading screen there is no interactive frame budget to protect — lift
  // TilemapRenderer.syncBudgetMs to Infinity so all 25 initial chunks build in 1 frame (~0.2 s)
  // instead of dribbling at 4 ms/frame across 7-14 s, then restore the 4 ms gameplay budget.
  // ADR-899: pre-mark the first-view set used on every collect (so the drain's own retierDue
  // check and the settle both plan against the view being entered, not the overlay frames),
  // and re-collect at settle time so looks that landed during the drain are marked too.
  // The ADR-898 drain predicate itself is untouched.
  const collectMarked = (): number[] => {
    const ids = collect();
    const at = view.renderer.atlas as unknown as { markUsed?: (id: number) => void };
    for (const id of ids) at.markUsed?.(id);
    return ids;
  };
  const rSync = view.renderer as unknown as { setTerrainSyncBudget?: (ms: number) => number };
  const prevTerrainBudget = rSync.setTerrainSyncBudget?.(Number.POSITIVE_INFINITY);
  let r: Awaited<ReturnType<typeof drainUntilRendered>>;
  try {
    r = await drainUntilRendered(view.renderer.atlas, collectMarked, viewRenderState, { settle: () => settleForEntry(collectMarked()),
      // ADR-898: pages fraction is proportional to landed/want (was a fixed 0.3 that sat at
      // 83% overall for the whole 180 s incident); pending counts queue + first-view want.
      onProgress: progress ? (p) => progress(p.phase === "pages" ? (p.want > 0 ? 0.05 + 0.5 * Math.min(1, p.landed / p.want) : 0.3) : p.phase === "settle" ? 0.6 : p.phase === "terrain" ? 0.8 : 0.95,
        p.phase === "pages" ? `Loading world art… (${p.pending} pages left${p.refused ? `, ${p.refused} refused` : ""})` : p.phase === "settle" ? "Sharpening world art…" : p.phase === "terrain" ? "Building terrain…" : "Rendering the world") : undefined });
  } finally {
    if (prevTerrainBudget !== undefined) rSync.setTerrainSyncBudget?.(prevTerrainBudget);
  }
  if (r.settles) loadCost.note(`entry re-tier: ${r.settles} settle(s) behind the loading screen${r.settleCapped ? " (SAFETY bound fired: settle stalled)" : ""}`);
  loadCost.note(`entry drain total ${r.ms}ms (settle ${r.settleMs ?? 0}ms, ${r.slices ?? 0} slice(s))`); // ADR-902 attribution
  { const rt = (iso?.renderer.atlas as unknown as { rebuildTimings?: Record<string, number> } | undefined)?.rebuildTimings; // ADR-903: settle interior (last rebuild)
    if (rt && r.settles) loadCost.note(`settle phases fetch ${Math.round(rt.fetchDecode ?? 0)} fit ${Math.round(rt.fitBudget ?? 0)} (search ${Math.round(rt.fitBudgetSearch ?? 0)} resizes ${Math.round(rt.fitBudgetResizes ?? 0)}) layout ${Math.round(rt.layout ?? 0)} upload ${Math.round(rt.upload ?? 0)} tables ${Math.round(rt.tables ?? 0)} bodies ${Math.round(rt.bodies ?? 0)} restore ${Math.round(rt.restore ?? 0)} resizeWait ${Math.round(rt.resizeChainWait ?? 0)} resizeRun ${Math.round(rt.resizeChainRun ?? 0)} loads ${rt.fetchDecodeLoads ?? 0} cache ${rt.fetchDecodeCacheHits ?? 0} net ${rt.fetchDecodeNetwork ?? 0} retained ${rt.retainedCount ?? 0}/${Math.round((rt.retainedBytes ?? 0) / 1048576)}MB reuse ${rt.reuseHits ?? 0} blobHits ${rt.blobHits ?? 0} skip ${rt.fetchSkips ?? 0} halve ${Math.round(rt.halveSide ?? 0)} planHit ${rt.fitPlanCacheHit ?? 0} pack ${rt.fitPackRuns ?? 0}/${rt.fitPackHits ?? 0} rz ${rt.fitResizeCount ?? 0}/${Math.round((rt.fitResizePx ?? 0)/1e6)}Mpx legacyReuse ${rt.reuseLegacyHits ?? 0} layoutG ${Math.round(rt.layoutGroups ?? 0)} layoutP ${Math.round(rt.layoutPack ?? 0)} restorePages ${rt.restorePages ?? 0} rect ${Math.round(rt.layoutRect ?? 0)} rectSkip ${rt.rectSkip ?? 0} fetchLoad ${Math.round(rt.fetchLoadMs ?? 0)} fetchDec ${Math.round(rt.fetchDecPhaseMs ?? 0)} restoreRefused ${rt.restoreRefused ?? 0}`); } // ADR-905/906/907
  if (r.capped) { loadCost.note("entry drain SAFETY bound fired: entered with the first view unfinished"); progress?.(1, "Loading took too long — entering anyway"); }
  if (r.retierDueOutstanding) loadCost.note("entry re-tier still due after max settles (futile plan); in-game re-tier will follow");
  diag?.noteDrain({ settleCapped: !!r.settleCapped, drained: !r.capped, refused: r.refusedOutstanding, waitReason: r.waitReason }); // ADR-896 cap-hit counters; ADR-898 refused/wait-reason
  if (!r.drain) return;
  loadCost.record("warmup-drain", r.drain.ms);
  if (r.warmup) loadCost.note(`world-entry warm-up: ${r.warmup.resident}/${r.warmup.requested + r.warmup.alreadyResident} first-view pages resident in ${r.warmup.ms}ms${r.warmup.refused ? ` (${r.warmup.refused} refused, fallback + retry in play)` : r.warmup.timedOut ? ` (timed out, ${r.warmup.stillPending} pending)` : ""}`);
  loadCost.note(r.drain.drained ? `first-view pages drained in ${r.drain.ms}ms` : `${r.drain.pending} queued page(s) still pending after ${r.drain.ms}ms`);
  loadCost.note(describeDrainOutcome(r)); // ADR-898: names the actual outstanding sub-conditions
  // ADR-901: painted stores must LAND before entry completes. ADR-900 made them
  // fire-and-forget; on the phone they then competed with registry/entry storage work and
  // a reload (or quota failure, previously uncounted) left every warm boot repainting
  // ~21 s. The loading screen is still up here, so awaiting them (bounded) trades a
  // one-time cold-boot wait for warm boots that actually hit. Persist request rides along.
  if (paintedCacheStats.storesPending > 0) {
    const f0 = performance.now();
    await Promise.race([flushPaintedStores(), new Promise((res) => setTimeout(res, 10000))]);
    loadCost.note(`painted stores flushed in ${Math.round(performance.now() - f0)}ms (pending ${paintedCacheStats.storesPending}, failures ${paintedCacheStats.storeFailures})`);
  }
  void requestPersistentStorage();
};
const signalReady = async (): Promise<void> => {
  const t0 = performance.now();
  const ok = await waitForWorldReady(session);
  loadCost.record("world-ready", performance.now() - t0);
  if (ok) { await drainFirstView(); stampRetierClock(); sendIntent(readyIntent()); diag?.markReady(); rememberTierPlan(); }
};
/** ADR-642: poll until the server has spawned the local player (the build screen's creating completion). */
const waitForPlayerSpawn = async (timeoutMs = 15000): Promise<boolean> => {
  const t0 = Date.now();
  while (session.player === undefined && session.status === "connected" && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 100));
  return session.player !== undefined;
};
/**
 * ADR-642: build the world on its own screen, right after the generation screen and BEFORE character
 * creation: creating (server start + player spawn) → loading (the 5x5 chunk block generating and
 * streaming in — the real readyFraction; this is where a new world spends its time, a save just reads
 * storage) → rendering (the ADR-544 first-view drain). Returns "failed" only when the start itself
 * failed (the error is already surfaced — the caller stops); a ready-wait timeout still returns
 * "built", and entry then falls back to the standard loading screen, exactly as tolerant as before.
 * The gameplay.ready signal is NOT sent here: the Task 14 freeze (extended to damage by ADR-642) holds
 * the player safe at spawn through character creation, and entry sends the signal.
 */
const buildWorld = async (choice: { kind: "singleplayer" | "host"; seed?: number; spawnIndex?: number; spawnName?: string }, returningChar = false): Promise<"built" | "failed"> => {
  if (!boot) return "failed";
  const bp = new LoadProgress(worldBuildStages(!iso)); // ADR-844: cold renderer -> weights that follow where the time really goes
  const seed = choice.seed ?? menuWorldSeed; // a save's seed rides menuWorldSeed (the menu's saved-seed lookup)
  boot.showBuild({ ...(seed !== undefined ? { seed } : {}), ...(choice.spawnIndex !== undefined ? { spawnIndex: choice.spawnIndex } : {}), ...(choice.spawnName !== undefined ? { spawnName: choice.spawnName } : {}) });
  boot.setBuildPhase("creating", "active");
  boot.progress(bp.begin("creating"), bp.label);
  stageRoute = (v, label) => { boot.progress(bp.update("creating", slice(v), label), bp.label); }; // ADR-844: renderer prep fills the first part of "creating"
  try {
    if (choice.kind === "singleplayer") await startSingleplayer(choice.seed, choice.spawnIndex);
    else await startHost(choice.seed, choice.spawnIndex);
  } catch { stageRoute = undefined; clearSeedHandoff(); return "failed"; }
  stageRoute = undefined;
  clearSeedHandoff(); // ADR-845: consumed by the start above; a failed start must not leave ~14 MB of plans staged
  if (session.status !== "connected") return "failed"; // startHost's failure path already returns to the menu
  await waitForPlayerSpawn();
  boot.progress(bp.update("creating", 1), bp.label); boot.setBuildPhase("creating", "done"); boot.setBuildPhase("loading", "active");
  const t0 = performance.now();
  await waitForWorldReady(session, { onProgress: (f) => boot.progress(bp.update("loading", f), bp.label) });
  loadCost.record("world-ready", performance.now() - t0);
  // ADR-642 audit: the connection died during the build (worker crash, transport error) — stop here
  // rather than opening character creation over a dead world. A plain ready-timeout with a live
  // connection still proceeds (the entry fallback finishes the wait on the standard screen).
  // (Re-read into a fresh binding: TS narrowed session.status to "connected" at the check above,
  // but the awaits in between can change it.)
  const statusAfterWait: string = session.status;
  if (statusAfterWait === "error" || statusAfterWait === "disconnected") return "failed";
  boot.progress(bp.update("loading", 1), bp.label); boot.setBuildPhase("loading", "done"); boot.setBuildPhase("rendering", "active");
  // ADR-837: returning characters skip the character creator, so settle behind this single
  // build screen ("await") instead of background-starting a re-tier that immediately forces
  // reshown=true and a second loading screen 1 ms later.
  void returningChar; // ADR-897: every character awaits the full drain behind the build screen
  await drainFirstView((f, label) => boot.progress(bp.update("rendering", f, label), bp.label));
  boot.progress(bp.update("rendering", 1), bp.label); boot.setBuildPhase("rendering", "done");
  await boot.finish("World ready");
  return "built";
};
/** Task 14: the second loading screen — same style as the first — over a world start, until it is loaded. */
const enterWorld = async (start: () => Promise<unknown>): Promise<void> => {
  chronicleRestore(); // ADR-727: reload the local mirror for this world
  if (!boot) { await start(); await signalReady(); return; }
  boot.showLoading("Loading world…");
  const wp = new LoadProgress(worldEnterStages(!iso)); // ADR-844: one monotonic bar across renderer prep + chunk stream-in
  stageRoute = (v, label) => { boot.progress(wp.update("preparing", v, label), wp.label); };
  let started = false;
  try { await start(); started = true; } catch (e) { console.error("start failed", e); }
  stageRoute = undefined;
  if (started) {
    const t0 = performance.now();
    const ok = await waitForWorldReady(session, { onProgress: (f) => boot.progress(wp.update("loading", f, f >= 1 ? "Ready" : "Loading world…"), wp.label) });
    loadCost.record("world-ready", performance.now() - t0);
    if (ok) { boot.progress(wp.update("rendering", 0, "Rendering the world"), wp.label);
      await drainFirstView((f, label) => boot.progress(wp.update("rendering", f, label), wp.label));
      boot.progress(wp.update("rendering", 1), wp.label);
      stampRetierClock(); sendIntent(readyIntent()); diag?.markReady(); rememberTierPlan(); }
    else if (started) { console.warn("world-ready safety bound fired: entering without the full chunk block"); loadCost.note("world-ready SAFETY bound fired"); }
  }
  boot.hide();
};
/**
 * ADR-894 slice 6: scripted perf scenarios (?perf=entry|idle|retier). Unattended: wipe the
 * throwaway perf DB, enter a fresh seeded singleplayer world through the same offline path
 * (?offline=1) a player entry uses — worker server, roster bypassed, no clicks — then run
 * the bounded window and finalize the dump + data-perf-done. Save safety: perf-scenarios.ts.
 * entry = fresh entry + first minutes standing at spawn (streaming/bots/autosave/retier
 * grace); idle = settle, then stand still; retier = zoom out/in + season flip + quality
 * step to force atlas page-in/re-tier (storage it perturbs is snapshotted and restored).
 */
async function runPerf(scenario: PerfScenario): Promise<void> {
  const durationMs = perfMsOverride(params.get("perfMs"), PERF_DEFAULT_MS[scenario]);
  menuWorldSeed = perfSeed; // ADR-894: seed-keyed mirrors use the perf seed, never the session key
  // ADR-894: a perf run must not persist into real settings — the quality governor's
  // remembered device tier (written after 30 s stable, inside every scenario window)
  // and the session map-view/explored keys are snapshotted and restored around the run.
  const guardKeys = ["survivaz.render.deviceTier", "survivaz.mapView.session", "survivaz.explored.session"] as const;
  const guardSaved = guardKeys.map((k) => { try { return localStorage.getItem(k); } catch { return null; } });
  let setupMs = 0;
  const sample = (): Record<string, unknown> => {
    const p = session.player; const pt = p !== undefined ? world.get(p, Transform) : undefined;
    const at = iso?.renderer.atlas as unknown as { retierStats?: { runs: number } } | undefined;
    return {
      setupMs, entities: world.entityCount, worldSeed: world.seed ?? null,
      playerDead: p !== undefined && world.isRegistered(Dead) ? world.has(p, Dead) : null,
      playerPos: pt ? { x: Math.round(pt.x * 10) / 10, y: Math.round(pt.y * 10) / 10 } : null,
      tier: iso?.renderer.quality?.tier.name ?? null,
      zoom: camZoom ? Math.round(camZoom.user * 100) / 100 : null,
      retierRuns: at?.retierStats?.runs ?? null,
      renderer: iso ? ((iso.renderer as { kind?: string }).kind ?? (iso.renderer.gl ? "webgl2" : "canvas2d")) : "debug",
    };
  };
  const act = async (wait: (ms: number) => Promise<void>): Promise<Record<string, unknown>> => {
    if (scenario === "entry") { await wait(durationMs); return sample(); }
    if (scenario === "idle") {
      const settleMs = Math.min(15_000, Math.floor(durationMs / 4));
      await wait(settleMs);
      const start = sample();
      await wait(durationMs - settleMs);
      return { settleMs, start, end: sample() };
    }
    // retier: steps scale with the window so ?perfMs= smoke runs stay proportional.
    if (!iso || !camZoom) throw new Error("retier scenario needs the iso renderer (debug view has no atlas)");
    const keys = ["engine-settings", "survivaz.render.quality", "survivaz-zoom-reset-542"] as const;
    const saved = keys.map((k) => { try { return localStorage.getItem(k); } catch { return null; } });
    const origZoom = camZoom.user, origSeason = viewOv.season;
    const origPreset = ["auto", "low", "medium", "high", "ultra", "full"].includes(saved[1] ?? "") ? saved[1]! : "auto"; // ADR-894: never hand setQualityPreset an unvalidated stored value
    const step = (f: number): Promise<void> => wait(Math.max(250, Math.floor(durationMs * f)));
    const before = sample();
    try {
      await step(0.15); // settle after entry
      camZoom.setUser(USER_ZOOM_MIN); await step(0.15); // zoom out: widest view, most sheets paged
      camZoom.setUser(USER_ZOOM_MAX); await step(0.15); // zoom in: closest view
      viewOv.season = 2; await step(0.25); // winter: seasonal sprite variants page in
      viewOv.season = 0; iso.renderer.setQualityPreset("low" as never); await step(0.15); // tier step down
      iso.renderer.setQualityPreset(origPreset as never); camZoom.setUser(origZoom); await step(0.15);
    } finally {
      if (origSeason === undefined) delete viewOv.season; else viewOv.season = origSeason;
      // camZoom persists zoom 300 ms after setUser; outlast that timer (the last step
      // floors at 250 ms, which does not) so the snapshot restore below is final.
      await wait(400);
      keys.forEach((k, i) => { try { const v = saved[i] ?? null; if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } });
    }
    return { before, after: sample() };
  };
  await runPerfScenario({
    scenario, seed: perfSeed, durationMs,
    setupTimeoutMs: perfMsOverride(params.get("perfSetupMs"), PERF_SETUP_TIMEOUT_MS),
    setup: async () => {
      const t0 = performance.now();
      startMenus();
      // No IndexedDB = the store falls back to memory (fresh by construction); nothing to wipe.
      if (typeof indexedDB !== "undefined") {
        const del = await deleteIndexedDb(perfDbName(scenario));
        if (del === "blocked") throw new Error(`${perfDbName(scenario)} is open in another tab; close it so the perf world starts fresh`);
      }
      await startSingleplayer();
      await signalReady();
      enteredWorld = true;
      if (session.player === undefined) throw new Error("perf world entered without a player (world-ready timed out)");
      setupMs = Math.round(performance.now() - t0);
    },
    act,
    publish: (info) => diag?.setScenario(info),
  });
  guardKeys.forEach((k, i) => { try { const v = guardSaved[i] ?? null; if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } });
}
if (perfParse.kind === "error") {
  markPerfError(document, perfParse.message); // ADR-894: unknown/cut scenario — honest error, no hang, no world started
} else if (perfScenario && creatorShot) {
  markPerfError(document, "?perf= cannot combine with ?creator=shot");
} else if (perfScenario) {
  void runPerf(perfScenario);
} else if (creatorShot) {
  runCreatorShot(creatorShot).catch((e: unknown) => { (window as { __creatorReady?: unknown }).__creatorReady = { ok: false, seed: creatorShot.seed, error: String(e) }; });
} else if (boot) {
  void (async () => {
    // ADR-761: the menu no longer waits for the renderer build (see startIso) — the boot-cost
    // records land whenever it resolves, and the menu shows as soon as the boot screen finishes.
    void isoReady.then(() => { const bootMs = performance.now() - bootT0; loadCost.record("boot", bootMs);
    // ADR-380: split the boot bucket into the sub-phases IsoView.create timed (renderer / manifest / painted /
    // registry.* / warmup / variants / lighting). The remainder ("other": module start, BootUI, menu setup) is
    // whatever the timed phases do not cover — it must stay >= 0, so a clock-skew negative is dropped, never shown.
    if (iso?.bootPhases?.length) {
      let sub = 0;
      // ADR-548: parent-marked entries (painted.<group>, registry.* splits) are parts of a phase
      // already counted — render them, but keep them out of the "other" residual.
      for (const p of iso.bootPhases) { loadCost.recordSub("boot", p.name, p.ms); if (!p.parent) sub += p.ms; }
      const other = Math.round(bootMs - sub);
      if (other > 0) loadCost.recordSub("boot", "other", other);
      if (isoStartMs !== undefined) loadCost.note(`boot defer: renderer start at ${isoStartMs}ms (other includes defer+tail)`); // ADR-903
    }
    if (iso?.warmupResult) { const w = iso.warmupResult; loadCost.note(`boot warm-up: ${w.resident}/${w.requested + w.alreadyResident} first-view pages resident in ${w.ms}ms${w.refused ? ` (${w.refused} refused, fallback + retry in play)` : w.timedOut ? ` (timed out, ${w.stillPending} pending)` : ""}`); }
    // ADR-548: cold-atlas bytes + body-page count (registry note, not ms) and the painted PNG total
    // (blob.size sum) — both ride the same ?diag=1 + __survivazLoadCost() path as the warm-up note.
    if (iso?.registryNote) loadCost.note(iso.registryNote);
    if (iso?.paintedAtlasBytes?.length) { const total = iso.paintedAtlasBytes.reduce((s, a) => s + a.bytes, 0); loadCost.note(`painted PNG: ${(total / 1048576).toFixed(1)} MB in ${iso.paintedAtlasBytes.length} atlases`); } });
    loadProgress.complete(); bootComplete = true; await boot.finish("Ready");
    let notice: string | undefined, page: string | null = null;
    try { notice = sessionStorage.getItem(P2P_NOTICE_KEY) ?? undefined; sessionStorage.removeItem(P2P_NOTICE_KEY); page = sessionStorage.getItem(MENU_PAGE_KEY); sessionStorage.removeItem(MENU_PAGE_KEY); } catch { /* ignore */ }
    // ADR-810: the menu used to await the p2p chunk unconditionally — a chunk fetch that
    // stalls without rejecting (dynImport only heals rejections) would hold the loading
    // screen forever. Race it: the only value needed pre-menu is the host-cap label, which
    // is display-only (the real cap is computed from p2p.js again when a host starts), so
    // on timeout/failure the menu proceeds with the desktop default label and a diag note.
    // ADR-903: host-cap label computed synchronously (menuHostCap mirrors p2p.hostPlayerCap);
    // the p2p chunk import was starved 6.752s behind boot work on the phone for a display-only
    // label. Real cap still recomputed from p2p.js when a host starts.
    const hc = menuHostCap((navigator as { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile === true || (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches), isConsoleHost(), settings.hostCap);
    loadCost.note("p2p label sync (ADR-903)");
    menuShownMs = Math.round(performance.now() - bootT0);
    loadCost.record("menu", menuShownMs);
    // ADR-918: a busy phone menu may never reach an idle slot before the 5 s timeout.
    // After the menu has painted, start the same renderer build sooner. Console keeps its existing timing.
    if (typeof navigator !== "undefined" && /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent) && !isConsoleHost() && typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(() => { setTimeout(() => startIso(), 250); }));
    }
    // ADR-851: a pending in-game "Edit character" (session flag or ?editchar=1) opens the roster
    // edit for the character used at the last entry, once, on the main menu.
    let rosterEditId: string | undefined;
    try {
      let editAsked = params.get("editchar") === "1";
      if (sessionStorage.getItem(EDIT_CHAR_KEY)) { editAsked = true; sessionStorage.removeItem(EDIT_CHAR_KEY); }
      if (editAsked) rosterEditId = localStorage.getItem(LAST_ENTRY_KEY) ?? undefined;
    } catch { /* private mode */ }
    const choice = await boot.menu({ slot: SLOT, hostedStatic: import.meta.env["VITE_DEFAULT_OFFLINE"] === "1", defaultUrl, ...(notice ? { notice } : {}), ...(page === "multiplayer" ? { page } : {}),
      characters: { open: (done, editId) => { openRosterScreen(done, editId); }, ...(rosterEditId ? { editId: rosterEditId } : {}) },
      ...(params.has("seed") ? { initialSeed: params.get("seed")! } : {}),
      savedSeed: async (mode) => {
        const { openBrowserStore } = await dynImport(() => import("./local.js"));
        const db = mode === "host" ? `engine-p2p-host-${SLOT}` : params.get("dev") === "sandbox" ? "engine-sandbox" : `engine-local-${SLOT}`;
        const store = await openBrowserStore(db);
        try { const seed = store.readMeta()?.seed; menuWorldSeed = seed; return seed; }
        finally { await store.close(); }
      },
      mp: { hostCap: `${hc.cap}${hc.mobile ? " (mobile host)" : ""}` },
      // ADR-483: the start menu Settings shows the in-game rows too — same audio/FX/quality
      // controls GameMenus wires in (main.ts:219), so they live-apply here as well.
      audio: audio.mixer,
      fx: { get: () => fxLayer.settings(), set: (v) => { saveFx(v); fxLayer.apply(v); }, click: () => audio.ui("ui.click") },
      setQuality: (p) => iso?.renderer.setQualityPreset(p),
      qualityInfo: () => (iso && "quality" in iso.renderer ? (iso.renderer as { quality: { autoLabel(): string; detected?: { name: string; klass: string; remembered: boolean } | undefined } }).quality : undefined) });
    releaseSurveyPool(); // ADR-843: terminate idle New World seed-survey workers (~48 MB) immediately on world entry
    if (choice.kind !== "singleplayer" && choice.kind !== "host") clearSeedHandoff(); // ADR-845: only a started world consumes the staged seed-screen plans; any other entry frees them now
    startIso(); // ADR-761: a menu choice always starts the build (session paths below await isoReady)
    if (choice.kind === "singleplayer" || choice.kind === "host") menuWorldSeed = choice.seed ?? menuWorldSeed;
    const kind: CharacterSaveKind = choice.kind === "singleplayer" ? "singleplayer" : choice.kind === "host" ? "hosted" : "remote";
    const before = loadCharacter(kind, SLOT);
    // ADR-851: the character comes from the main-menu roster — the menu gated the choice on a
    // selection, so it is known BEFORE the build and the build's connect carries the name and
    // look exactly as a returning ADR-114 character did. Applying it writes through the per-slot
    // store, so nothing downstream (SetAppearance, checkAppearance, savedName restores) changes.
    const selected = selectedRosterCharacter();
    if (!selected) { backToMenu("Create or select a character first — Main menu → Characters."); return; }
    activeChar = applyRosterCharacterToSlot(kind, SLOT, selected);
    lookEdited = !before || JSON.stringify(before) !== JSON.stringify(activeChar);
    let built = false;
    let buildSpawn: number | undefined;
    let buildSpawnName: string | undefined;
    if (choice.kind === "singleplayer" || choice.kind === "host") {
      buildSpawn = choice.spawnIndex;
      buildSpawnName = choice.spawnName;
      if (await buildWorld(choice, !!before) === "failed") return; // the failure is already surfaced (error overlay / menu reload)
      built = true;
    }
    // ADR-851: no creator waits after the build — the character came from the menu roster and
    // was applied above, so the build screen comes down as soon as the name/look send has run
    // (the ADR-644 frozen-world wait is gone with the entry-flow creator).
    if (!built) boot.hide();
    // ADR-553: the boot rebuild pages in no body sheet eagerly (no appearance exists yet), so
    // tell the atlas the local player's body type now that it is known — its pages land before
    // enterWorld, and the first frame is dressed. A missing appearance (remote restore with no
    // stored character) leaves the type unset; the ADR-544 drain pages the first-view bodies in
    // before the overlay lifts instead.
    if (activeChar.appearance && iso) {
      const bt = BODY_TYPES[activeChar.appearance.bodyType];
      if (bt) await iso.renderer.atlas.setLocalBodyType(bt);
    }
    // ADR-642: the name + look send for a built world (a no-op when the build's connect already
    // carried them — with the roster they always ride from the start, as a returning character's did).
    if (built) { session.setName(activeChar.name); sendStoredLook(); }
    if (built) boot.hide(); // ADR-851: nothing waits on a creator — the roster character is confirmed
    startMenus();
    if (built && isWorldReady(session)) {
      // ADR-643: the view usually finished rendering during character creation — but if it hasn't
      // (atlas still settling, terrain builds pending, the new look's pages still landing), the
      // build screen comes back for that wait: the player is only loaded in on a finished view.
      // ADR-837: returning characters (before !== undefined) already ran drainFirstView("await")
      // to completion/cap inside buildWorld 1 ms ago with no character creator in between, so
      // never flash a second loading screen or run a second drain for them.
      const reshown = !before && !(await viewRenderedNow());
      if (reshown && boot) {
        boot.showBuild({ ...(menuWorldSeed !== undefined ? { seed: menuWorldSeed } : {}), ...(buildSpawn !== undefined ? { spawnIndex: buildSpawn } : {}), ...(buildSpawnName !== undefined ? { spawnName: buildSpawnName } : {}) });
        boot.setBuildPhase("creating", "done"); boot.setBuildPhase("loading", "done"); boot.setBuildPhase("rendering", "active");
      }
      // ADR-660: the probe above just proved the view rendered (pages resident, terrain built, no settle or re-tier
      // due) and the build screen is already down — the player is looking at the finished world, so they may move
      // NOW. signalReady's wait + drain would hold the loading-input gate (ADR-642) for up to its 25 s cap while
      // the world sits on screen, frozen, whenever anything new walked into view meanwhile.
      if (!reshown) { stampRetierClock(); sendIntent(readyIntent()); diag?.markReady(); }
      else await signalReady(); // ADR-642: entry is the ready signal, sent once the view is fully rendered (ADR-643)
      rememberTierPlan();
      if (reshown && boot) { await boot.finish("World ready"); boot.hide(); }
    }
    else if (built) await enterWorld(async () => {}); // the build's ready wait timed out: the standard screen finishes the job
    else await enterWorld(async () => {
      if (choice.kind === "singleplayer") await startSingleplayer(choice.seed, choice.spawnIndex);
      else if (choice.kind === "host") await startHost(choice.seed, choice.spawnIndex);
      else if (choice.kind === "join") await startJoin(choice.code);
      else { // multiplayer: remote server, no local human bots. ADR-236: no box over the game; a failed first connect returns to the Multiplayer page
        netStatus ??= mountNetStatus(session, uiRoot());
        connectRemote(choice.url);
        session.connect(choice.url, playerName()).then(useWorld, (e: unknown) => backToMenu(`Couldn't connect to ${choice.url}: ${e instanceof Error ? e.message : String(e)}`, "multiplayer"));
      }
    });
    enteredWorld = true; // ADR-873: entry (and its loading screen) is over — the entry Guide may open now
    // ADR-853: stamp this entry (mode + world seed) on the roster character and start
    // accumulating its play time. Host/join/remote are all multiplayer; the seed is the
    // menu's chosen seed for local worlds, else the connected world's own seed.
    startRosterPlayTracking(selected.id, choice.kind === "singleplayer" ? "singleplayer" : "multiplayer", menuWorldSeed ?? world.seed ?? 0);
  })().catch((e: unknown) => {
    console.error("start failed", e);
    // ADR-810: a failure before the menu ever showed used to leave the loading screen up
    // forever with the error only in the console. The loading screen must always resolve:
    // surface the failure on the boot screen itself (menu-less flows keep the console path —
    // their own error screens take over once a session starts).
    if (menuShownMs === undefined) boot?.fail(`Startup failed: ${e instanceof Error ? e.message : String(e)} — reload the page to try again.`);
  });
} else if (!serverParam && (params.get("offline") === "1" || (params.get("menu") === "0" && import.meta.env["VITE_DEFAULT_OFFLINE"] === "1"))) {
  startMenus(); startSingleplayer().then(async () => { await signalReady(); enteredWorld = true; }).catch((e: unknown) => console.error("local server failed", e));
} else {
  // ?server= / ?menu=0 (tests, QA links): connect straight away, no box over the game (ADR-236); Pause → Session has
  // Reconnect / Disconnect and the tiny indicator shows problems. ?autoconnect=0 = stay idle until Session → Reconnect.
  startMenus(); netStatus ??= mountNetStatus(session, uiRoot());
  const url = serverParam ?? session.savedUrl ?? defaultUrl;
  connectRemote(url);
  if (params.get("autoconnect") !== "0") { connectTo(url, session.savedName ?? ""); void signalReady().then(() => { enteredWorld = true; }); }
}

const promptDevice = (): PromptDevice => { const c = input.activeDevice?.deviceClass; return c === "gamepad" || c === "touch" ? c : "keyboardMouse"; };
// ADR-153: death screen + Respawn (mouse / touch / keyboard / gamepad) and the death-bag compass; above the menus.
deathUi = mountDeathScreen(root, { world: () => world, player: () => session.player, visible: () => enteredWorld && !document.querySelector(".boot"), // ADR-905: no respawn screen on loading screens
  respawn: () => { const c = session.client; if (!c?.connected) return false; try { return c.sendCommand(gameplayNet(RespawnCmd), {} as never) !== false; } catch { return false; } },
  onDeath: () => { menus?.nav.closeAll(); buildMode.stop(); }, view: () => input.viewQuarter,
  hardcore: () => world.isRegistered(WorldRules) && world.has(world.environment, WorldRules) ? worldRules(world).hardcore : false, // ADR-720
  onLeave: () => quitToMenu() });
// ADR-253: four 90° views (KBM [ / ], pad RB + D-pad ←/→ or LT + D-pad ←/→ in build mode, ⟲ / ⟳ HUD for mouse / touch)
camRot = attachCameraRotate({ target: () => iso?.renderer, input, root, frameBoundary: true, spinTarget: () => canvas,
  pivot: () => iso?.rotationPivot(),
  onChange: (q) => { audio.mixer.view = q; },
  hidden: () => !!document.querySelector("[data-boot=menu]") || !!deathUi?.dead || !!menus?.nav.isOpen || session.player === undefined });
farm = mountFarmPrompt(root, {
  world: () => world, player: () => session.player, device: promptDevice, hidden: () => !!menus?.nav.isOpen || buildMode.active || !!vehicleCtl?.driving,
  key: (action) => controlLabel(input.bindings(promptDevice(), "Gameplay").find((b) => b.binding.action === action)?.binding.control),
  use: (p) => { if (p.action === "Harvest") { if (p.target !== undefined) sendIntent({ cmd: GatherCmd, args: { target: p.target }, entities: ["target"] }); } else if (p.action === "Fish") sendIntent({ cmd: FishCmd, args: {} }); else if (p.slot !== undefined) sendIntent({ cmd: UseCmd, args: { slot: p.slot } }); },
});
// ADR-179: visible hotbar (inventory slots 1..8) bottom-centre; equips like the Hotbar1..8 bindings
const hotbar = mountHotbar({ selectedSlot: () => session.player !== undefined ? world.getField(session.player, HotbarSelection, "slot") : undefined, device: promptDevice, equip: (slot) => sendIntent(selectHotbarIntent(slot)),
  activate: (slot) => { const c = menuCtx(); sendIntent(c && hotbarConsumes(c.world, c.player, slot) ? useIntent(slot) : selectHotbarIntent(slot)); }, /* ADR-289: single tap selects, double tap uses / equips */ icon: (icon, item) => panelIcon(world, icon, String(item)),
  move: (from, to) => sendIntent(moveSlotIntent(from, to)), /* ADR-231: drag between HUD hotbar slots */
  view: () => { const c = menuCtx(); if (!c) return undefined; try { return inventoryView(c); } catch { return undefined; } } });
let hotbarT = 0;
const hotbarVisible = (): boolean => !deathUi?.dead && !menus?.nav.isOpen && !buildMode.active && !worldTools?.tool.active && !document.querySelector("[data-boot=menu]");
// Compass HUD (Task 9): top-centre strip, same visibility as the hotbar, updated with it.
// Task 10: while the player moves the compass shows their facing; once they stand still it settles north.
const compassIdle = createIdleTracker();
const compassHud = mountCompassHud({ view: () => input.viewQuarter, heading: () => { const p = session.player; if (p === undefined) return undefined; const t = world.get(p, Transform); if (!t) return undefined; return compassIdle.isIdle(t, performance.now()) ? idleCompass() : compassOf(t.facing); } });
// ADR-119..121: sign labels, road drag tool (G), sign placing (N), settlement label, horde toasts + cues
vehicleCtl = mountVehicleControls(root, { world: () => world, player: () => session.player, send: (i) => sendIntent(i), input,
  toast: (t) => farm?.toast(t), onDrivingChange: () => { const c = browserInput.controls; if (c && !buildMode.active) c.layout = gameplayTouchLayout(); } });
mountCtl = mountMountControls(root, { world: () => world, player: () => session.player, send: (i) => sendIntent(i), input, toast: (t) => farm?.toast(t), openMenu: (m) => menus?.openMount(m) }); // ADR-319
ropeCtl = mountRopeControls({ world: () => world, player: () => session.player, send: (i) => sendIntent(i), input, toast: (t) => farm?.toast(t) }); // ADR-351
worldTools = mountWorldTools(root, { world: () => world, player: () => session.player, camera: () => iso?.renderer.camera, tiles: () => session.client?.tiles.tiles, send: (i) => sendIntent(i), hidden: () => !!menus?.nav.isOpen || buildMode.active || !!vehicleCtl?.driving, sound: (k) => audio.ui(k),
  input, device: promptDevice, canvas,
  openModal: (id, el, onClose) => menus ? menus.nav.open(id, el, onClose) : (root.append(el), { close: () => el.remove() }),
  onControl: (x, y) => { const r = canvas.getBoundingClientRect(); return !!browserInput.controls?.geometry().some((g) => g.visible && Math.hypot(g.x - (x - r.left), g.y - (y - r.top)) <= g.r + 8); } });
// ADR-128: node health bars + hit particles + "+3 Wood" pickup toasts
mountGatherFx(root, { world: () => world, player: () => session.player, camera: () => iso?.renderer.camera, hidden: () => !!menus?.nav.isOpen || buildMode.active || !!vehicleCtl?.driving, device: promptDevice,
  icon: (item, key) => panelIcon(world, key, String(item)) });
// ADR-214: pooled VFX layer (impacts, muzzle/tracers, swings, deaths, explosions, fire embers, footsteps, ambient life,
// screen cues) on both renderers; fed by the replicated world + the audio director's events, drawn after iso.render.
const fxLayer = mountFx(root, { world: () => world, player: () => session.player, renderer: () => iso?.renderer as never, view: () => iso,
  audio: () => audio, ground: (x, y, z) => groundZ(session.client?.tiles.tiles, x, y, z), tile: (x, y) => session.client?.tiles.tiles.getTile(x, y) ?? 3,
  hidden: () => !!menus?.nav.isOpen, lowEnd: LOW_END, console: memoryProfileFor(navigator.userAgent, location.search, false) === "console" });
{ const qa = (window as { __qa?: Record<string, unknown> }).__qa; if (qa) qa["fx"] = fxLayer; }
// ADR-291: readable held guard even on the default v1 art (no block frames).
mountGuardOverlay(root, { world: () => world, alpha: () => renderAlpha,
  camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined),
  hidden: () => !!menus?.nav.isOpen, ground: (x, y, z) => groundZ(session.client?.tiles.tiles, x, y, z) });
// ADR-306: color-coded hidden-ledge drop arrow (Settings → Hidden ledge warnings).
let ledgeWarnOn = true, ledgeWarnAt = 0;
mountLedgeWarning(root, { world: () => world, player: () => session.player, alpha: () => renderAlpha,
  camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined),
  hidden: () => !!menus?.nav.isOpen || buildMode.active || !!vehicleCtl?.driving,
  enabled: () => { const n = performance.now(); if (n >= ledgeWarnAt) { ledgeWarnAt = n + 1000; ledgeWarnOn = loadSettings().ledgeWarnings !== false; } return ledgeWarnOn; },
  ground: (x, y, z) => groundZ(session.client?.tiles.tiles, x, y, z) });
// ADR-196: build ghost validity outline + magnet snap-edge highlight (WebGL2 and Canvas2D)
mountClaimOverlay(root, { world: () => world, player: () => session.player, view: claimView, preview: () => (buildMode.active ? buildMode.preview : undefined),
  camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined), hidden: () => !!menus?.nav.isOpen,
  ground: (x, y) => groundZ(session.client?.tiles.tiles, x, y, 0) });
// ADR-351: the visible rope between a holder and the animal they lead (player-led and AI-human-led alike)
mountRopeOverlay(root, { world: () => world,
  camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined), hidden: () => !!menus?.nav.isOpen,
  ground: (x, y) => groundZ(session.client?.tiles.tiles, x, y, 0) });
mountSnapOverlay(root, { preview: () => (buildMode.active ? buildMode.preview : undefined), target: () => (buildMode.active ? buildMode.targetOutline : undefined), camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined), hidden: () => !!menus?.nav.isOpen, groundZ: () => iso?.ghostZ });
// ADR-161: floating loot-bag / dropped-item labels with the Interact prompt
let nameTagsOn = true, nameTagsAt = 0; // settings read at most once a second (no per-frame JSON parse)
mountNameTags(root, { artBase: `${import.meta.env.BASE_URL}art/`, world: () => world, player: () => session.player, alpha: () => renderAlpha, enabled: () => { const n = performance.now(); if (n >= nameTagsAt) { nameTagsAt = n + 1000; nameTagsOn = loadSettings().nameTags !== false; } return nameTagsOn; },
  camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined),
  names: () => { const c = session.client; return c ? { get: (id: number) => { const n = c.names.get(id); if (n === undefined && id) c.names.want([id]); return n; } } : undefined; },
  hidden: () => !!menus?.nav.isOpen });
// ADR-776: the target-lock chevron over the marked creature's head
mountTargetMarker(root, { world: () => world, alpha: () => renderAlpha,
  camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined),
  hidden: () => !!menus?.nav.isOpen });
// Task 14: floating badge above each pet showing what it is doing (guard / fight / return / follow / stay / eat)
mountPetStatus(root, { world: () => world, camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined), hidden: () => !!menus?.nav.isOpen, alpha: () => renderAlpha });
mountLootLabels(root, { world: () => world, player: () => session.player, camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined), hidden: () => !!menus?.nav.isOpen || buildMode.active || !!vehicleCtl?.driving,
  device: promptDevice, key: () => controlLabel(input.bindings(promptDevice(), "Gameplay").find((b) => b.binding.action === "Interact")?.binding.control) });
// ADR-609: powered / unpowered bolt icons over generators and batteries
mountPowerIcons(root, { world: () => world, player: () => session.player, camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined), hidden: () => !!menus?.nav.isOpen || buildMode.active || !!vehicleCtl?.driving });
const forecastCard: ForecastCardHandle = mountForecastCard(root);
// ADR-212: hand symbol + Interact hint over the station Interact would open (same pick as interactPanel)
mountStationHint(root, { world: () => world, player: () => session.player, camera: () => iso?.renderer.camera ?? (ctx ? debugCamera(cam, innerWidth, innerHeight, devicePixelRatio || 1) : undefined),
  hidden: () => !!menus?.nav.isOpen || buildMode.active || !!vehicleCtl?.driving, device: promptDevice,
  key: () => controlLabel(input.bindings(promptDevice(), "Gameplay").find((b) => b.binding.action === "Interact")?.binding.control),
  pick: () => { const pt0 = diag ? performance.now() : 0; const c = menuCtx(); const t = c && interactPanel(c); if (diag) diag.phase("timer", performance.now() - pt0); return !t ? undefined : t.panel === "station" ? { station: t.station, kind: t.kind } : t.panel === "door" ? { door: t.piece } : t.panel === "claim" ? { claim: t.piece } : t.panel === "weather" ? { weather: t.piece } : t.panel === "thermostat" ? { thermostat: t.piece } : t.panel === "power" ? { power: t.piece } : t.panel === "paint" ? { paint: t.piece } : "other"; },
  open: (st, kind) => { if (kind === DOOR_HINT_KIND) sendIntent(toggleDoorIntent(st)); else if (kind === CLAIM_HINT_KIND) toggleClaimView(st); else if (kind === THERMOSTAT_HINT_KIND) menus?.openThermostat(st); else if (kind === POWER_HINT_KIND) sendIntent(powerToggleIntent(st, (world.getField(st, Power, "on") ?? 1) === 0)); else if (kind === WEATHER_HINT_KIND) sendIntent(readWeatherStationIntent(st)); else if (kind === PAINT_HINT_KIND) menus?.openPaint(st); else menus?.openStation(st, kind); },
  art: () => toolIconFrame(iso?.registry, "hand", Math.min(3, devicePixelRatio || 1) * (promptDevice() === "touch" ? 44 : 34) / 32) });
// ADR-126: tool-needed symbol over the nearest resource node (Settings toggle, live)
let toolHintsOn = true, toolHintsAt = 0; // ADR-893: settings read at most once a second (the scan runs every 150 ms; no per-scan JSON parse)
mountToolHint(root, { world: () => world, player: () => session.player, camera: () => iso?.renderer.camera, hidden: () => !!menus?.nav.isOpen || buildMode.active || !!vehicleCtl?.driving,
  enabled: () => { const n = performance.now(); if (n >= toolHintsAt) { toolHintsAt = n + 1000; toolHintsOn = loadSettings().toolHints !== false; } return toolHintsOn; }, device: promptDevice,
  art: (icon) => toolIconFrame(iso?.registry, icon, Math.min(3, devicePixelRatio || 1) * (promptDevice() === "touch" ? 44 : 34) / 32) });
// ADR-178: the replica gets a TerrainRes over replicated tiles (was a water-only probe, ADR-128) so predicted swim /
// water collision match the server; nearWater / "Drink water" read it too. Declared before the HUD mount (ADR-674)
// so the altitude row can read the same lookup.
const replicaTerrainRes = replicaTerrain(() => session.client?.tiles.tiles);
if (params.get("hud") !== "0") mountMinimap(() => world, () => session.player, () => session.client?.tiles.tiles, document, diag ? (ms) => diag.phase("timer", ms) : undefined);
if (params.get("hud") !== "0" && settings.showHud) mountHud(() => world, () => session.player, { ...(num("time") !== undefined ? { hours: num("time")! } : {}), ...(wi >= 0 ? { weather: wi } : {}), ...seasonOv, heightAt: (x, y) => replicaTerrainRes.heightAt(x, y) }, () => menus?.toggle("character"));

const framePacer = new FramePacer(performance.now());
document.addEventListener("visibilitychange", () => {
  framePacer.onVisibilityChange(document.hidden, performance.now());
  if (!document.hidden) { padZoomT = 0; indoorT = 0; }
});
let frameNo = 0;
// ADR-731: approaching an abandoned building discovers it — toast naming the type, and
// the in-game map gains its marker. Checked twice a second from the frame loop; the
// enumeration window is the 5x5 chunks around the player.
const checkDiscoveries = (): void => {
  if (perfScenario) return; // ADR-894: no discovery marks/toasts from a perf world
  const p = session.player; if (p === undefined || !world.has(p, Transform)) return;
  const seed = menuWorldSeed ?? world.seed; if (seed === undefined) return;
  const t = world.get(p, Transform)!;
  // ADR-732: poll the async feed (worker-pool enumeration, cached per window) —
  // never enumerate synchronously on the render thread (multi-second freezes).
  const fresh = discoveryFeed.poll(seed, t.x, t.y);
  if (!fresh.length) return;
  fresh.sort((a, b) => siteDistance(a, t.x, t.y) - siteDistance(b, t.x, t.y));
  farm?.toast(discoveryText(fresh[0]!, seed)); // nearest only: a town cluster discovers quietly beyond the first
};
function audioFrame(w: World, dayFrac: number | undefined): void {
  try {
    audio.mixer.pollGamepadUnlock(navigator.getGamepads?.() as never);
    const inGame = session.player !== undefined; const paused = !!menus?.nav.isOpenId("pause") && !!spStatus; // singleplayer pause: world audio stops, UI stays live
    audio.frame(w, session.player, session.client?.tiles.tiles, dayFrac, !inGame ? "menu" : "game", performance.now() / 1000, session.client?.serverTickEstimate, paused);
  } catch { /* audio must never break a frame */ }
}
/** UI sounds: button clicks (touch/mouse/gamepad A all dispatch click), hover/focus, toasts. */
function wireUiSounds(a: AudioSystem): void {
  let hoverAt = 0; const hover = (t: EventTarget | null): void => { const now = performance.now(); if (now - hoverAt < 60 || !(t instanceof HTMLElement) || !t.closest("button,select,[role=button]")) return; hoverAt = now; a.ui("ui.hover"); };
  document.addEventListener("click", (e) => { const b = e.target instanceof HTMLElement ? e.target.closest("button") : null; if (!b || /^(vol-|mute-|audio-)/.test(b.dataset["key"] ?? "")) return; a.ui(b.closest('[data-menu="guide"]') && (b.getAttribute("role") === "tab" || /next|prev|page|chapter|chronicle/i.test(b.textContent ?? "")) ? "ui.page_turn" : /compass/i.test(b.dataset["role"] ?? b.getAttribute("aria-label") ?? "") ? "ui.compass" : /back|close|cancel/i.test(b.textContent ?? "") ? "ui.back" : "ui.click"); }, true);
  document.addEventListener("pointerover", (e) => hover(e.target), true);
  document.addEventListener("focusin", (e) => hover(e.target), true);
  document.addEventListener("keydown", (e) => { if (e.code === "KeyH" && !e.repeat && a.driving && !menus?.nav.isOpen && !(e.target instanceof HTMLInputElement)) a.horn(); });
  // ADR-809/840: observe #farm-toast directly (not document.body subtree) so HUD/label DOM mutations
  // never fire the toast audio observer on every frame.
  const bindToastObs = (toast: HTMLElement): void => {
    new MutationObserver(() => {
      if (!toast.textContent) return;
      if (toast.dataset["kind"] === "warn") a.ui("ui.toast.warn");
      else if (toast.dataset["kind"] !== "levelup" && toast.dataset["kind"] !== "track") a.ui("ui.notify");
    }).observe(toast, { childList: true });
  };
  const existingToast = document.getElementById("farm-toast");
  if (existingToast) bindToastObs(existingToast);
  else {
    const waitObs = new MutationObserver(() => {
      const t = document.getElementById("farm-toast");
      if (t) { waitObs.disconnect(); bindToastObs(t); }
    });
    waitObs.observe(document.body, { childList: true, subtree: true });
  }
}
function frame(now: number): void { requestAnimationFrame(frame); const dt = framePacer.step(now); frameNo++; try { if (!world.getResource(TerrainRes)) world.setResource(TerrainRes, replicaTerrainRes);
  // ADR-893: ?diag=1 long-frame phase split — pump (in-tab/host server step), advance
  // (client sim + render), poll (snapshot apply). Timed only when the diag handle exists.
  if (diag) { const t0 = performance.now(); pumpLocal?.(dt); const t1 = performance.now(); loop.advance(dt); const t2 = performance.now(); session.poll(); const t3 = performance.now();
    diag.phase("pump", t1 - t0); diag.phase("advance", t2 - t1); diag.phase("poll", t3 - t2);
    // Recorder context sampling (diag-only): movement, chunk border, tier step, save round.
    const p = session.player; const pt = p !== undefined ? world.get(p, Transform) : undefined;
    if (pt) { if (now - diagTags.at >= 500) { diagTags.moving = Math.hypot(pt.x - diagTags.x, pt.y - diagTags.y) > 0.25; if (diagTags.moving) diag.markFirstMove(); diagTags.x = pt.x; diagTags.y = pt.y; diagTags.at = now; }
      const ck = `${tileToChunk(pt.x)},${tileToChunk(pt.y)}`; if (diagTags.chunk && ck !== diagTags.chunk) diagTags.borderAt = now; diagTags.chunk = ck; }
    const tier = iso?.renderer.quality?.tier.name ?? ""; if (tier && diagTags.tier && tier !== diagTags.tier) diagTags.tierStepAt = now; if (tier) diagTags.tier = tier;
    const rounds = spTelemetry?.persist?.rounds; if (rounds !== undefined) { if (diagTags.rounds >= 0 && rounds > diagTags.rounds) diagTags.saveAt = now; diagTags.rounds = rounds; }
  } else { pumpLocal?.(dt); loop.advance(dt); session.poll(); }
  const tailT0 = diag ? performance.now() : 0; // ADR-902: name the frame tail inside long-frame other
  if (weatherWindow && session.player !== undefined) { const t = world.get(session.player, Transform); if (t) applyWeatherWindow(world, weatherWindow, t.x, t.y, weatherRegionsOf(gameplayDefs(world).environment)); } while (trackNoteQueue.length) { const n = trackNoteQueue.shift()!; farm?.toast(n, "track"); } if (frameNo % 30 === 0) checkDiscoveries(); if (diag) diag.phase("tail", performance.now() - tailT0); } catch (e) { showRenderError("Frame error", e instanceof Error ? e.stack ?? e.message : String(e)); } }
requestAnimationFrame(frame);
export const buildPreview = () => buildMode.preview;
