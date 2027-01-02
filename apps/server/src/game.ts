import { dismountOnLeave, installMountCommands, installRopeCommands, MountEvent, SharedWorldGenRes, bindGeologicalGenerator, bindAbandonedGenerator, bindAbandonedSpawnPoints, Dead, CraftCompleted, PiecePlaced, ItemConsumed, Died, DiscoveryMade, Respawned, CHRONICLE, CHRONICLE_ONCE, worldDays, hasDisease, maxSkillLevelOf, worldSeason, VitalsState, isBedKey, AbandonedSite, Health, Worker, type ChronicleEntry } from "@engine/gameplay";
import { MountEventEvt, ChronicleEvt } from "./protocol.js";
import { friendSpawn } from "./friend-spawn.js";
import { giveSandboxKit, sandboxPetKit, sandboxPetCorner, sandboxSpawn } from "./sandbox.js";
import { fixLegacyFloorZ, makeLegacyPieceFix, markLegacyAbandonedChunk, markStoredChunk, handLootTarget, Viewing, TerrainRes, terrainFromTileMap, noteKnownChunk, pendingStrikes, applyPendingStrikes, weatherSpells, chunkBurns, fishStock, queueWeatherCatchUp, runAfterWeatherCatchUp, cancelWeatherCatchUp, drainWeatherCatchUps, beginChunkBurnCatchUp, beginRegrowthCatchUp, snapshotChunkBurns, despawnChunkSurface, BarometerRead, WeatherStationRead, type WeatherStationReadEvent, encodeWeatherWindow, weatherRegionsOf } from "@engine/gameplay";
import { applyStanceInput, stanceBlocksActions, GameplayEdgeBits } from "@engine/gameplay"; // ADR-244
import { installInventoryOpCommands, installRoadCommands, NodeRegrow, installSignCommands, installPetCommands, installReadyCommands, installUiShieldCommands, markReady, pendingReady, PlayerReady, PetEvent, setWorldRules, worldRules, type WorldRulesOpts, installAnimalSkillCommands, installWorkerCommands, installDyeCommands, WorkerEvent, installTerrainCommands, installRampCommands, installItemRepairCommands, recordChunkDiscoveries, installPowerCommands, installWeatherStationCommands } from "@engine/gameplay";
import { parseChunkKey } from "@engine/world";
/** Authoritative game server: world + gameplay + streaming chunks + persistence + NetServer sessions. */
import { ChannelRegistry, CommandRejected, DEFAULT_TICK_HZ, FixedLoop, installCommandHandlers, cosmeticsHashes, type CosmeticCatalogLike, Membership, Owner, PlayerId, Season, SEASON_COUNT, TimeOfDay, Transform, World, type Entity, type PermissionsRes } from "@engine/core";
import { CHUNK_SIZE, ChunkManager, DEFAULT_PLAYER_CHUNKS_PER_BOT_CHUNK, ProceduralGenerator, DRAINAGE_GEN, TERRAIN_GEN, computeSpawnPoints, applyWorldgenHandoff, type WorldgenHandoffBox, chunkKeyOf, type BuildingGrid, type PopulationSpawner } from "@engine/world";
import { AI_SPAWN, computeAiSpawnPoints, type AiSpawnPoint, pickAiSpawnPoint, setAiSpawnPoints, spawnPoints, addTemporarySafeSpawnPoint, GAMEPLAY_COMMANDS, ARMS_COMMANDS, DISEASE_COMMANDS, HOTBAR_COMMANDS, RECLAIM_COMMANDS, MOVE_COMMANDS, stampAbandonedChunk, drainAbandonedStamps, ARMS_EVENT_RELIABILITY, Exploded, Reloaded, LightningStruck, LIGHTNING_AUDIBLE_RADIUS, VehicleStationOpened, installPartyCommands, PartyInvitePending, installClanCommands, ClanInvitePending, ClanStatus, syncSocialMembership, clanState, encodeClanState, decodeClanState, loadClanState, queueCommand, edgeCommands, spawnPlayer, spawnResourceNode, isSunkenCacheNode, setSpawnPoints, spawnPoints as worldSpawnPoints, pickSpawnPoint, spawnPointAt, gameplayDefs, worldgenBands, worldgenMicroBiomeNodes, computeWildCropTopUp, setIntent, IntentAction, nearestAttackTarget, targetLockOf, setTargetLock, cycleTargetLock, TargetMark, ResourceNode, PlayerIntent, registerGameplayCommands, installEconomy, installPopulation, installCustomization,
  appearanceServerHooks, applyReplication, installStallBuyHook, installViewBonus, setHitValidator, installPvp, PVP, installBedRespawn, installCraftQueue, installExpressionCommands, installVehicleCommands, installVehicleCraftCommands, installVehicleGuard, requestEmote, CraftQueue, CraftQueuesRes, playerNames, stallListing, listingRevision, stallOf, tillOf, StallHeader, StallOwnerKind, installMapMarkerCommands, MapMarker } from "@engine/gameplay";
import { AppearanceServer, ChatServer, GroupReplicator, NameSync, NetServer, StallResult, StallServer, TileSync, validateHit, type ClientSession, type ServerTransport, type StallHooks } from "@engine/net";
import { createAgentStore, type AgentIdentityStore } from "./agents.js";
import { AccountAssigned, ClaimAccount, SetName, WorldPersistence, loadChunkBurns, loadFishStock, loadPendingStrikes, loadSocial, loadWeatherSpells, warmWorldgen, tokenToHex, tokenToWords, wordsToName, wordsToToken, type SocialState, type WorldStore } from "@engine/persist";
import { giveRandomAppearance } from "./appearance.js";
export { botAppearance, giveBotAppearance } from "./appearance.js"; // ADR-252: AI humans' looks
import { SocialSync } from "./social_sync.js";
import { Act, applyDemoInput, installDemoWorld, rejectReasonCode, DevBotHello, DevPetKit, DEMO_COMMANDS, DEMO_EVENTS, ExplodedEvt, LightningStruckEvt, GAMEPLAY_NET_COMMANDS, Ping, Pong, ReloadedEvt, VehicleStationOpenedEvt, PetEventEvt, WorkerEventEvt, BarometerEvt, WeatherStationEvt, WeatherWindowEvt, DeleteMyProgressCmd, DELETE_PROGRESS_CONFIRM, ProgressDeleted } from "./protocol.js";
import { forgetPlayer, sweepForgottenPlayers, installSkillHandlers, setAiHumanPredicate } from "@engine/gameplay";

/** Pre-ADR-107 worlds started at 0.25 of the day and did not persist the day-clock epoch. */
export const LEGACY_START_TIME_OF_DAY = 0.25;
/** Restore TimeOfDay.epochTick from save meta (ADR-107): the saved epoch, else the legacy 0.25 start. */
export function restoreDayClock(world: World, meta: { dayEpochTick?: number }): void {
  const tod = world.env(TimeOfDay);
  tod.epochTick = meta.dayEpochTick !== undefined && Number.isFinite(meta.dayEpochTick) ? meta.dayEpochTick : -Math.round(LEGACY_START_TIME_OF_DAY * tod.dayLengthTicks);
}
/** ADR-261: seasons were 3 in-game days before ADR-261; saves without seasonLengthDays used that length. */
export const LEGACY_SEASON_LENGTH_DAYS = 3;
/**
 * ADR-239: restore the season phase (Season.offsetDays) from save meta; older saves keep the install default.
 * ADR-261: lengthDays / blendDays always come from current defs (installGameplay). If the save was written under a
 * different season length, the offset is rescaled so the world stays in the same season at the same fraction through it.
 * Call after restoreDayClock; `meta.tick` is the saved tick (world.tick is not restored yet).
 */
export function restoreSeason(world: World, meta: { seasonOffsetDays?: number; seasonLengthDays?: number; tick?: number }): void {
  if (!world.isRegistered(Season) || !world.has(world.environment, Season)) return;
  if (meta.seasonOffsetDays === undefined || !Number.isFinite(meta.seasonOffsetDays)) return;
  const L = world.env(Season).lengthDays; const oldL = meta.seasonLengthDays ?? LEGACY_SEASON_LENGTH_DAYS;
  const tod = world.env(TimeOfDay);
  if (L > 0 && oldL > 0 && oldL !== L && tod.dayLengthTicks > 0) {
    const days = ((meta.tick ?? world.tick) - tod.epochTick) / tod.dayLengthTicks;
    const oldCycle = oldL * SEASON_COUNT; const ph = (((days + meta.seasonOffsetDays) % oldCycle) + oldCycle) % oldCycle;
    const idx = Math.min(SEASON_COUNT - 1, Math.floor(ph / oldL)); const frac = (ph - idx * oldL) / oldL;
    const cycle = L * SEASON_COUNT; const off = Math.floor(idx * L + frac * L) - Math.floor(days); // whole-day offset (i32) that stays inside season idx
    world.set(world.environment, Season, { offsetDays: ((off % cycle) + cycle) % cycle });
  } else world.set(world.environment, Season, { offsetDays: meta.seasonOffsetDays });
}
export const CLAN_BLOB = "gameplay.clans";
/** Legacy origin spawn (camera fallback only). Players and bots spawn at `spawnPoints(world)` (ADR-106). */
export const SPAWN = { x: 16, y: 16 };

/** ADR-893: persistence round stats for ?diag=1 autosave attribution (WorldPersistence.stats
 *  + the store's last commit). Undefined when the server runs without a store. */
export interface PersistTelemetry {
  rounds: number; lastRoundChunks: number; lastRoundEncodeMs: number; lastRoundTicks: number;
  dirtyChunks: number; maxTickMs: number; lastCommitMs: number; pendingBatches: number;
}
/** ADR-860/893: server diag telemetry (see GameServer.telemetry). */
export interface ServerTelemetry {
  tickWorstMs: number; tickMeanMs: number;
  /** ADR-898: CUMULATIVE deferral-events summed over sessions (never reset) — not a queue
   *  depth; the live backlog is deferredLastTick/deferredDistinct/oldestDeferredAgeTicks. */
  deferred: number;
  /** ADR-898: entities budget-deferred last tick, summed over sessions. */
  deferredLastTick?: number;
  /** ADR-898: distinct entities currently outstanding-deferred, summed over sessions. */
  deferredDistinct?: number;
  /** ADR-898: oldest outstanding deferral age in ticks, max over sessions. */
  oldestDeferredAgeTicks?: number;
  /** ADR-893: ms since the retained window's worst tick finished (-1 when no tick ran yet). */
  tickWorstAgeMs: number;
  /** ADR-893: slowest single system call since the last telemetry read ("" before arming). */
  topSystem: string; topSystemMs: number;
  /** ADR-919: top systems that ran inside the retained window's worst tick (recorded from tick 0). */
  worstTickSystems?: string;
  /** ADR-924: worst single server.chunks tick (ms), its sub-timer breakdown, and cumulative incremental prep slices. */
  chunksWorstMs?: number; chunksWorstDetail?: string; chunkPrepSlices?: number;
  persist?: PersistTelemetry;
  /** ADR-896: server input-queue drops summed over sessions (diag). */
  inputDrops?: number;
  /** ADR-900: NetServer.perf of the last replicate (capture/send ms, records encoded vs cache-shared). */
  netCaptureMs?: number; netSendMs?: number; netEncoded?: number; netShared?: number;
  /** ADR-897: catch-up multi-consumed inputs summed over sessions (diag). */
  inputCatchUp?: number;
}
export interface GameServerOptions {
  /** ADR-140 dev/QA sandbox: kit + shared spawn for every joiner (never on in normal play). */
  devSandbox?: boolean;
  transport: ServerTransport;
  /** Persistent store; omit for an in-memory, non-persistent world. */
  store?: WorldStore;
  /** Used only for a new world; a save keeps its own seed. */
  seed?: number;
  tickHz?: number;
  autosaveSeconds?: number;
  playerSaveSeconds?: number;
  loadRadius?: number;
  buildings?: BuildingGrid;
  log?: (msg: string) => void;
  /** Cosmetics catalog (@engine/assets CosmeticCatalog). Enables customization: Appearance net messages + gameplay commands. */
  catalog?: CosmeticCatalogLike;
  /** Give each joining client (players and bots) a random valid Appearance as a placeholder until they set their own look. */
  randomAppearance?: boolean;
  /**
   * Game mode. "singleplayer" (local.ts) enables human bots (virtual players); "multiplayer" (the Node server,
   * default) forcibly disables them - no bot table entry, no virtual-player joins. Animals + zombies spawn in both.
   */
  mode?: GameMode;
  /** Singleplayer only: the host that connects a virtual player (a loopback client driven by an AgentController). */
  virtualPlayers?: VirtualPlayerHost;
  /** ADR-845: the seed screen's finished spawn points + region plans for this seed (ignored for any other seed). Installed before
   *  the first chunk / spawn-point read so a cold world start does not recompute them; never changes what the seed generates. */
  worldgenHandoff?: WorldgenHandoffBox;
  /** Override the seed's spawn points (tests / dev: e.g. [SPAWN] keeps every join co-located). */
  spawnPoints?: readonly { x: number; y: number }[];
  /** ADR-589: the world creator's chosen spawn point (index into the seed's twelve, picked on the
   * world-generation screen). The first human join spawns there instead of at the least-crowded
   * point; consumed once — a join later marked virtual (a bot) hands it back, and friend-code
   * guests (joinNearClient) and the dev sandbox keep their own placement. */
  spawnIndex?: number;
  /** Ambient population (zombies, animals, bots via PopulationSpawner). Default true. */
  population?: boolean;
  /** ADR-110: animal spawn-cap multiplier (mobile / lowend local hosts). */
  animalCapMul?: number;
  /** Player cap (all sessions, incl. a P2P host's own client); extra joins get RejectReason.ServerFull + serverFullDetail. */
  maxClients?: number;
  serverFullDetail?: string;
  /** Dev load-test flag (NET_DEV_BOTS=1): accept DevBotHello-tagged connections in multiplayer. Default false. */
  devBots?: boolean;
  /** ADR-295: only room-code hosts opt in; resolve their own client id at join time. */
  joinNearClient?: () => number | undefined;
  /** ADR-325: "world" (default) spreads AI humans over the seeded world-wide AI spawn points; "starters" keeps the ADR-106 starter-point placement (test fixtures). */
  aiSpawn?: "world" | "starters";
  /** Throttle deltas for distant owned entities (P2P mobile host bandwidth; ADR-102). */
  distantThrottle?: { nearTiles: number; interval: number };
  /** Chat (net ChatServer over core ChannelRegistry): local radius in tiles (default 48), per-player token bucket (default core 5 burst, 0.05/tick). */
  /** ADR-121 world rules for a NEW world (roaming hordes on/off, grace days); a save keeps its own. */
  worldRules?: WorldRulesOpts;
  chat?: { localRadius?: number; rate?: { capacity: number; refillPerTick: number }; maxLength?: number; /** chat replay ring on join (default 50; 0 = off) */ historySize?: number };
}
/** True when the dev bot flag is set in the environment (NET_DEV_BOTS=1). */
export const devBotsFromEnv = (env: Record<string, string | undefined>): boolean => env["NET_DEV_BOTS"] === "1";
export type GameMode = "singleplayer" | "multiplayer";
/** Resolved mode config: humanBots is true in singleplayer, and in multiplayer when AI humans are on (Task 22). */
export interface GameModeConfig { mode: GameMode; humanBots: boolean }
export function gameModeConfig(mode: GameMode = "multiplayer", wantBots = true, aiHumans = true): GameModeConfig { return { mode, humanBots: wantBots && (mode === "singleplayer" || aiHumans) }; }
/** Connects a virtual player whose server entity should appear at (x, y); returns false if it cannot. */
/** `kind` = the population entry's human_bot kind (e.g. a bots.json archetype); optional so older hosts still type-check. */
export interface VirtualPlayerHost { connect(x: number, y: number, kind?: string): boolean; disconnect(clientId: number): void }

/** claimed: ClaimAccount processed (saved record restored), so a held join-time look can no longer be overwritten by the restore. */
/** Records namespace of deleted account PlayerIds (ADR-099). */
export const DELETED_PLAYER_NS = "deletedPlayer";
/** Ticks between ProgressDeleted and dropping the connection (the client reconnects itself first). */
const DELETE_KICK_TICKS = 40;
interface Player { entity: Entity; account: string; name: string; claimed: boolean; /** virtual player (singleplayer human bot) */ bot?: boolean }

/** Alias kept for the menu/client code. */
export type ServerMode = GameMode;
export interface GameServer {
  /** "singleplayer" | "multiplayer" (see modeConfig for derived flags). */
  readonly mode: GameMode;
  world: World; net: NetServer; chunks: ChunkManager; persist: WorldPersistence | undefined; loop: FixedLoop;
  /** Core permissions resource: GroupRegistry (parties/clans), ClaimRegistry, policy. Saved with the world. */
  permissions: PermissionsRes;
  players: ReadonlyMap<number, Player>;
  /** Resolved mode flags: humanBots in singleplayer, and in multiplayer when AI humans are on (Task 22). */
  modeConfig: GameModeConfig;
  /** The world's twelve spawn points (deterministic per seed, ADR-106 + ADR-623). */
  spawnPoints: { x: number; y: number }[];
  /** Ambient population spawner (undefined with population: false). */
  population: PopulationSpawner | undefined;
  /** Singleplayer host: mark a joined session as a virtual player (false = refused, e.g. multiplayer). */
  markVirtual(clientId: number): boolean;
  /** ADR-324: a virtual player stepped off-screen (coarse travel) is not a chunk streaming source; true restores it. */
  setStreaming(clientId: number, on: boolean): void;
  stalls: StallServer; appearance: AppearanceServer | undefined;
  /** Local/party/clan/global/whisper chat with mentions + emotes; players and bots (loopback clients) both go through it. */
  chat: ChatServer;
  /** Persistent bot identities (relationship, party / clan memory): get / put / onChange; saved in the store's "agents" records. */
  agents: AgentIdentityStore;
  /** Wall-clock ms of recent world.step calls (filled by the host loop via step()). */
  step(dt: number): void;
  tickTimes: number[];
  /** ADR-860: diag telemetry — worst / mean world.step ms over the retained tickTimes window,
   *  plus the NetServer snapshot-budget deferral total across sessions. Surfaced to the
   *  client's ?diag=1 hitch line through the local-worker protocol (the audit's missing
   *  evidence: whether a band is worker tick stalls or snapshot-budget deferral).
   *  ADR-893: + the worst tick's age, the slowest single system since the last read (via
   *  world.profiler, armed on first telemetry() call — the poll exists only under ?diag=1,
   *  so normal play pays nothing), and the persistence round stats (autosave attribution:
   *  a pause on the ~30 s round cadence convicts the round; encode/commit ms say which half). */
  telemetry(): ServerTelemetry;
  /** Graceful shutdown: full save, close the store. Does not close the transport. */
  shutdown(): Promise<{ chunks: number; players: number }>;
}

export function createGameServer(o: GameServerOptions): GameServer {
  const log = o.log ?? (() => {});
  const tickHz = o.tickHz ?? DEFAULT_TICK_HZ;
  const meta = o.store?.readMeta();
  const seed = meta?.seed ?? o.seed ?? 1234;
  const world = new World({ seed, maxEntities: 1 << 18 });
  // Saved parties/clans/claims (throws on a corrupt record rather than starting empty and overwriting it).
  const permissions = installDemoWorld(world, "server", { tickHz, ...(o.store ? { social: loadSocial(o.store) } : {}) });
  // ADR-107: restore the saved day clock (meta.dayEpochTick); pre-ADR-107 saves fall back to their 0.25 start.
  if (meta) { restoreDayClock(world, meta); restoreSeason(world, meta); }
  // ADR-121: horde rules belong to the save. ADR-258: explicit host AI policy overrides its saved default.
  // ADR-535: zombies likewise belong to the save (meta wins over launch options — new-world-only, like hordes).
  setWorldRules(world, { ...o.worldRules, ...(meta?.hordes !== undefined ? { hordes: meta.hordes === 1 } : {}), ...(meta?.hordeGraceDays !== undefined ? { hordeGraceDays: meta.hordeGraceDays } : {}), ...(meta?.aiHumans !== undefined && o.worldRules?.aiHumans === undefined ? { aiHumans: meta.aiHumans === 1 } : {}), ...(meta?.zombies !== undefined ? { zombies: meta.zombies === 1 } : {}), ...(meta?.creative !== undefined ? { creative: meta.creative === 1 } : {}), ...(meta?.hardcore !== undefined ? { hardcore: meta.hardcore === 1 } : {}) }); // ADR-580/720: creative + hardcore belong to the save too (absent = off)
  if (meta) { world.tick = meta.tick; if (meta.schemaHash !== world.getSchemaHash()) log(`persist: save schema ${meta.schemaHash.toString(16)} != build ${world.getSchemaHash().toString(16)}; chunks with changed persistent components load read-only`); }
  // Clan rank masks / goals / contributions (gameplay ClanState) persist as the world blob "gameplay.clans", written on change.
  { const b = o.store?.readBlob(CLAN_BLOB); if (b) { try { loadClanState(world, decodeClanState(b.bytes)); } catch (e) { log(`persist: clan state unreadable: ${String(e)}`); } } }
  if (o.store) { const store = o.store; clanState(world).onChange = () => { if (closing) return; void store.write({ blobs: [{ key: CLAN_BLOB, format: 1, bytes: encodeClanState(clanState(world)), tick: world.tick }] }).catch((e) => log(`persist: clan save failed: ${String(e)}`)); }; }
  // ADR-796: pending lightning strikes persist as the social blob "lightning" — the SocialSaver
  // rewrites it whenever the store's seq moves; saved records are restored into the world here.
  if (o.store) { const ps = pendingStrikes(world); ps.load(loadPendingStrikes(o.store)); (permissions as SocialState).pendingStrikes = ps; }
  // ADR-798: the weather spell log and burn snapshots persist as the social blobs "spells"
  // and "burns" — same SocialSaver pattern; saved state is restored into the world here.
  if (o.store) { const sl = weatherSpells(world); sl.load(loadWeatherSpells(o.store)); (permissions as SocialState).weatherSpells = sl; const cb = chunkBurns(world); cb.load(loadChunkBurns(o.store)); (permissions as SocialState).chunkBurns = cb; }
  // ADR-859: per-body fish stock persists as the social blob "fishstock" — same SocialSaver
  // pattern; saved depletion + regrowth phase are restored into the world here, so a reload
  // no longer restocks ponds (ADR-858's session-scoped stock, reversed by the user).
  if (o.store) { const fs = fishStock(world); fs.load(loadFishStock(o.store)); (permissions as SocialState).fishStock = fs; }
  // ADR-428: the production generator runs the real worldgen bands (worldgen.json via gameplay defs).
  // Without `bands` it fell back to DEFAULT_BANDS (7 fossil kinds) and no wild crop / fruit tree
  // could ever spawn in a live world, on either the embedded or the dedicated server.
  const defs = gameplayDefs(world);
  // ADR-500: sunken caches — the generator scatters them on deep water only (its own rng stream, so the
  // land-node distribution is unchanged). The kind + chance come from the gameplay defs (resources.json /
  // worldgen.json); without them the pass is off.
  // ADR-533: sink-pond reeds — the generator scatters reed beds on sink-mud tiles only (its own rng
  // stream, same pattern). The kind comes from the gameplay defs; without it the pass is off.
  // ADR-742: natural drainage is world-gen v2. A save made before the drainGen stamp keeps the v1 generator, so
  // its unvisited chunks match the visited ones (no seams); a new world gets DRAINAGE_GEN and the stamp.
  const drainGen = !meta ? DRAINAGE_GEN : (meta.drainGen ?? 0);
  // ADR-862: the plains mask is world-gen v3 terrain. A save made before the terrainGen stamp keeps the
  // pre-862 field forever (every chunk, visited or not — no seams, no changed homesteads); a new world
  // gets TERRAIN_GEN and the stamp.
  const terrainGen = !meta ? TERRAIN_GEN : (meta.terrainGen ?? 0);
  // ADR-863: linked rivers + river widths are terrain v2 (on top of the v1 plains field). A save
  // stamped < 2 keeps the river plans it was created with forever; a new world gets TERRAIN_GEN.
  const generator = new ProceduralGenerator({ seed, bands: worldgenBands(defs), sunkenCacheKind: defs.resourceId("sunken_cache"), sunkenCacheChance: defs.worldgen.sunkenCacheChance, sinkReedKind: defs.resourceId("reed_bed"), microBiomeNodes: worldgenMicroBiomeNodes(defs), ...(drainGen >= 1 ? {} : { drainage: false as const }), ...(terrainGen >= 1 ? {} : { plains: false as const }), ...(terrainGen >= 2 ? {} : { linkedRivers: false as const }) });
  // ADR-665: gameplay reads of generated terrain (AI off-screen travel, network-river currents) share THIS generator —
  // regions the player's streaming / ADR-546 precompute warmed — and never build a cold region mid-tick (a 1536-tile
  // region build is ~1 s on a desktop core, seconds on a phone, and froze the singleplayer worker server).
  world.setResource(SharedWorldGenRes, { gen: generator, noColdBuilds: true });
  bindGeologicalGenerator(seed, generator); // ADR-917: reuse warmed region plans in geologicalDiscoveryVisits
  bindAbandonedGenerator(seed, generator); // ADR-924: reuse warmed region plans in stampAbandonedChunk / planAbandonedChunk
  // ADR-845: the seed screen already computed this seed's spawn points + region plans (off the UI thread): install them first, so the
  // cache below and computeSpawnPoints / the first chunk reads find them. Only a matching seed + plan-compatible generator takes them.
  const handoff = o.worldgenHandoff?.take();
  if (handoff) { const h = applyWorldgenHandoff(generator, handoff); log(`worldgen handoff: spawn points ${h.spawnPrimed ? "primed" : "kept"}, ${h.regions} region plan(s)`); }
  // ADR-827: a saved world's browser map cache (spawn points, region plans) is bound to this generator and imported BEFORE
  // anything asks for spawn points: a warm start skips the ~25 s spawn survey and the 0.5-1.4 s region builds. No cache: no-op.
  const warm = warmWorldgen(o.store, generator, log);
  // Twelve far-apart spawn points, deterministic per seed (ADR-106, ADR-672); the cache keeps them for the next start.
  const worldSpawn = o.spawnPoints?.length ? o.spawnPoints : computeSpawnPoints(generator);
  if (!o.spawnPoints?.length) warm.noteSpawnPoints(worldSpawn);
  setSpawnPoints(world, worldSpawn);
  if (!o.spawnPoints?.length) bindAbandonedSpawnPoints(seed, worldSpawn); // ADR-924: reuse computed spawn points in nearSpawn
  // ADR-325: AI humans spawn over world-wide seeded points (built lazily on the first bot spawn); explicit spawnPoints
  // (tests / custom maps) keep AI humans on those points.
  const worldAiSpawn = o.aiSpawn !== "starters"; // ADR-325 (fixtures may keep the ADR-106 starter placement)
  // ADR-827: the AI spawn points (3-6 s of generator reads on a desktop, built on the first bot spawn) are kept in the world's map cache,
  // keyed by everything they depend on besides the seed + generator: the AI spawn config, the unwalkable tile set and the starting points.
  const validAiPoints = (v: unknown): v is AiSpawnPoint[] => Array.isArray(v) && v.length > 0 && v.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && (p.source === "starter" || p.source === "world" || p.source === "site"));
  if (!o.spawnPoints?.length && worldAiSpawn) setAiSpawnPoints(world, () => {
    const unwalkable = gameplayDefs(world).worldgen.unwalkableTiles; const starters = spawnPoints(world);
    return warm.memo("aiSpawnPoints", { cfg: AI_SPAWN, unwalkable: [...unwalkable].sort((a, b) => a - b), starters }, validAiPoints, () => computeAiSpawnPoints(generator, seed, starters, unwalkable));
  });
  // ADR-514: floor-height stamp. A save without it predates the stamp: every record it holds (tick <= meta.tick) may carry
  // pre-ADR-511 3-level floor heights and is re-seated on load (fixLegacyFloorZ); records saved from now on are current.
  const floorStampTick = !meta ? 0 : meta.floorLevels === undefined ? meta.tick + 1 : meta.floorLevels === defs.building.levelHeight ? (meta.floorStampTick ?? 0) : meta.tick + 1;
  if (floorStampTick > 0 && meta?.floorLevels === undefined) log(`persist: save has no floor-height stamp; records saved before tick ${floorStampTick} get the ADR-514 floor re-seat`);
  // ADR-594: intact-structure stamp, same scheme: a save without it holds chunks stamped by the old ruined generator.
  const intactStampTick = !meta ? 0 : meta.intactStampTick === undefined ? meta.tick + 1 : meta.intactStampTick;
  if (intactStampTick > 0 && meta?.intactStampTick === undefined) log(`persist: save has no intact-structure stamp; abandoned sites in chunks saved before tick ${intactStampTick} are restored to intact on load (ADR-594)`);
  const persist = o.store ? new WorldPersistence({
    world, store: o.store, generator, regionPlans: generator, tickHz, log,
    ...(o.buildings ? { buildings: o.buildings } : {}),
    autosaveSeconds: o.autosaveSeconds ?? 30, playerSaveSeconds: o.playerSaveSeconds ?? 60,
    player: { exclude: [PlayerIntent] },
    // ADR-134: stored chunks keep their own (possibly depleted/relocated) nodes; only pre-persistence rows regenerate.
    regenerateNodes: (w, ents) => !ents.some((e) => w.has(e, ResourceNode) || w.has(e, NodeRegrow)),
    // ADR-429: stored chunks generated before the banded generator get the wild-crop / fruit-tree
    // kinds they are missing (one per kind, deterministic, idempotent — see wildCropTopUp.ts).
    topUpNodes: (w, chunk, ents) => computeWildCropTopUp(w, chunk, ents, generator.nodesInChunk(chunk.cx, chunk.cy)),
    ...(floorStampTick > 0 ? { legacyZ: { beforeTick: floorStampTick, fix: fixLegacyFloorZ } } : {}),
    legacyPieces: { fix: makeLegacyPieceFix(defs) }, // ADR-636: retired fitting pieces convert on load
    ...(intactStampTick > 0 ? { legacyChunk: { beforeTick: intactStampTick, mark: markLegacyAbandonedChunk } } : {}),
    storedChunk: markStoredChunk, // ADR-595: saved chunks never grow a new settlement building
    social: permissions,
    extraMeta: () => { const r = worldRules(world); return { hordes: r.hordes ? 1 : 0, hordeGraceDays: r.hordeGraceDays, aiHumans: r.aiHumans ? 1 : 0, zombies: r.zombies ? 1 : 0, creative: r.creative ? 1 : 0, hardcore: r.hardcore ? 1 : 0, floorLevels: defs.building.levelHeight, floorStampTick, intactStampTick, drainGen, terrainGen }; },
    ...(o.catalog ? { appearance: { catalog: o.catalog } } : {}),
  }) : undefined;
  let localPlayerIds = 1; // no store: ids only need to be unique for this run
  const loadRadius = o.loadRadius ?? 2;
  // ADR-379: maxLoadTimeMs is a real budget now — ChunkManager checks elapsed time after every chunk install
  // (load + onLoad stamp) and won't start a chunk the last chunk's cost says won't fit, so plain-chunk
  // updates stop at ~2 loads (~1.6 ms) and a site chunk ends its update. maxLoadsPerUpdate stays 4 as the
  // hard cap for cheap chunks.
  // ADR-546: the pending queue drains player-first (bots' far chunks behind the player's, with a
  // fairness floor of one bot chunk per DEFAULT_PLAYER_CHUNKS_PER_BOT_CHUNK player chunks, so bots
  // still load — ADR-370's nearest-first stays reverted: within each class the order is heading-ahead
  // first, then FIFO). The server chunk budget itself is unchanged (that's ADR-547's surface).
  const chunks = new ChunkManager({ provider: persist?.provider ?? generator, loadRadius, unloadMargin: 1, cacheSize: 64, maxLoadsPerUpdate: 4, maxLoadTimeMs: 2, playerChunksPerBotChunk: DEFAULT_PLAYER_CHUNKS_PER_BOT_CHUNK, prepareChunk: (cx, cy) => generator.prepareChunkRegionStep(cx, cy, 6), maxEvictionsPerUpdate: 4 });
  // ADR-428: node kinds are resource ids (worldgenBands), so spawn every kind the defs know — the old
  // 7-entry NODE_RESOURCES allowlist silently dropped every wild crop and fruit tree the generator
  // placed. Abandoned-site stamping on chunk load is preserved.
  chunks.onLoad((_c, nodes) => { for (const n of nodes) if (defs.resources.has(n.kind)) spawnResourceNode(world, n.kind, n.tx + 0.5, n.ty + 0.5); stampAbandonedChunk(world, _c.key); noteKnownChunk(world, _c.key); applyPendingStrikes(world, _c.key); queueWeatherCatchUp(world, _c.key); runAfterWeatherCatchUp(world, _c.key, beginChunkBurnCatchUp); runAfterWeatherCatchUp(world, _c.key, beginRegrowthCatchUp); }); // ADR-894: sliced settlers stepped by the pump, not the synchronous apply pair. // ADR-796: chunk joins the strike candidate set; pending strikes for it land now (after its nodes exist). ADR-798: then the weather it missed is integrated into its (fresh) surface, and any fire it unloaded with is advanced by the time away (after the surface, so spread dryness reads caught-up wetness). ADR-799: finally, regrow markers whose deadline elapsed while away are processed, so the chunk arrives already regrown instead of popping in a tick later. ADR-860: the weather integration itself is queued and sliced across ticks by the gameplay.weatherCatchUp pump (it measured ~11 ms per chunk over a full retained window — whole blown ticks inside this hook); the burn + regrowth follow-ups run when the surface lands, preserving the ADR-798/799 order, and the boot drain below runs the queue dry so entry chunks are caught up before the first tick exactly as the synchronous pass left them
  // ADR-798: snapshot burning chunks as they unload. Registered here — ahead of
  // persist.attach below — so the snapshot runs before persistence encodes/despawns them.
  // The chunk's ChunkSurface despawns with it too (surfaces are runtime state, recreated
  // and caught up on the next load — without this they would leak and keep ticking).
  chunks.onUnload((_c) => { snapshotChunkBurns(world, _c.key); despawnChunkSurface(world, _c.key); cancelWeatherCatchUp(world, _c.key); }); // ADR-860: a still-queued catch-up dies with the residency (the next load re-queues it)

  const mode = gameModeConfig(o.mode ?? "multiplayer", !!o.virtualPlayers, worldRules(world).aiHumans);
  const players = new Map<number, Player>();
  const markShown = new Map<Entity, Entity>(); // ADR-776: the entity each player's TargetMark currently sits on
  // ADR-776: keep each player's replicated TargetMark on their current lock target (and nowhere
  // else). targetLockOf validates as a side effect: a dead / tamed / out-of-range target loses
  // both the lock and its marker on the owner's next input frame.
  const syncTargetMark = (w: World, e: Entity, clientId: number): void => {
    const lock = targetLockOf(w, e); const shown = markShown.get(e);
    if (shown === lock) return;
    if (shown !== undefined) { if (w.isAlive(shown) && w.getField(shown, TargetMark, "by") === clientId) w.remove(shown, TargetMark); markShown.delete(e); }
    if (lock !== undefined) { if (w.has(lock, TargetMark)) w.set(lock, TargetMark, { by: clientId }); else w.add(lock, TargetMark, { by: clientId }); markShown.set(e, lock); }
  };
  let petCorner = false; // ADR-145 sandbox pet corner placed
  let creatorSpawnClient: number | undefined; // ADR-589: client that consumed o.spawnIndex (markVirtual hands it back for bots)
  // Spawn points chosen by the population spawner for virtual players still connecting. Always empty in multiplayer.
  const pendingSpots: { x: number; y: number }[] = []; let botSpawnN = 0; // ADR-325 pick salt
  const agents = createAgentStore(o.store, { tick: () => world.tick, log });
  let closing = false; // after shutdown() the save is final: disconnects no longer write
  const removeEntity = (e: Entity): void => { if (world.isAlive(e)) world.destroy(e); };

  const net: NetServer = new NetServer({
    world, tickHz, transport: o.transport,
    // ADR-500: sunken caches are deferred to the end of the NetId assignment pass, so adding the cache
    // kind can never shift a pre-existing node's NetId (and its NetId-seeded gather stream) — ADR-252.
    deferNetId: (w, e) => isSunkenCacheNode(w, e),
    ...(o.maxClients !== undefined ? { maxClients: o.maxClients } : {}), ...(o.serverFullDetail ? { serverFullDetail: o.serverFullDetail } : {}),
    ...(o.distantThrottle ? { distantThrottle: o.distantThrottle } : {}),
    commands: DEMO_COMMANDS, events: DEMO_EVENTS,
    hashesIfSent: cosmeticsHashes(o.catalog), // ADR-245: a client with a different skin palette / wearables is rejected ("cosmetics")
    forwardCoreRejections: false, // forwarded below with the net command def + a reason code (protocol.ts)
    applyInput: (w, e, cmd, clientId) => {
      // ADR-642 audit: a joined player who is still loading in (Task 14 PlayerReady not yet flipped)
      // neither moves nor acts — no stance, movement, edge commands, gather or attack. The vitals /
      // disease / damage freezes already treat them as not-in-the-game; input must agree, or a client
      // that keeps sending input through the build screen + character creation (or a hostile client
      // that simply never sends gameplay.ready) walks around invulnerable and can hit others.
      if (pendingReady(w, e)) return;
      if (cmd && players.get(clientId)?.entity === e) { // ADR-244 stance (before movement: a move input wakes a sleeper first)
        const b = cmd.edges ?? 0;
        applyStanceInput(w, e, { guard: !!(cmd.buttons & Act.Guard), crouch: !!(cmd.buttons & Act.Crouch), carry: !!(b & GameplayEdgeBits.Carry), rest: !!(b & GameplayEdgeBits.Rest), interact: !!(cmd.buttons & Act.Gather),
          active: !!(cmd.buttons & (Act.MoveUp | Act.MoveDown | Act.MoveLeft | Act.MoveRight | Act.Sprint | Act.Gather | Act.Attack)) || Math.hypot(cmd.moveX ?? 0, cmd.moveY ?? 0) > 0.3 || !!(b & ~(GameplayEdgeBits.Carry | GameplayEdgeBits.Rest)) });
      }
      applyDemoInput(w, e, cmd, 1 / tickHz); // riders: drive input (only the seat-0 driver steers, gameplay.vehicles)
      // ADR-180: edge pulses (exactly-once per seq) -> the same input-queue commands their net command twins use (Hotbar1..8 equip, Reload)
      if (cmd?.edges && players.get(clientId)?.entity === e) for (const c of edgeCommands(cmd.edges, w, e)) queueCommand(w, e, handlers.registry, handlers.registry.make(c.def, c.values as never));
      // ADR-776: the TargetNext edge cycles the target lock BEFORE the attack branch reads it, so
      // a switch and a swing arriving in the same frame already aim at the new target.
      if (cmd && players.get(clientId)?.entity === e && ((cmd.edges ?? 0) & GameplayEdgeBits.TargetNext)) cycleTargetLock(w, e, { x: cmd.aimX ?? 0, y: cmd.aimY ?? 0, ...(cmd.aimMode !== undefined ? { mode: cmd.aimMode } : {}) });
      if (cmd && (cmd.buttons & (Act.Gather | Act.Attack)) && players.get(clientId)?.entity === e && !stanceBlocksActions(w, e)) { // ADR-244: no attack / gather while carrying or asleep
        // Hand/interact is never combat. Only the dedicated primary/attack control may strike.
        // ADR-755: the attack picker is aim-aware and ranged-capable (nearestAttackTarget), and an
        // attack press that finds no target is a whiff — it must NOT fall through to gathering
        // (that turned attacks pressed mid-chase into grass-picking). The gather branch runs only
        // for the hand/interact button itself.
        // ADR-776: a live lock IS the target — a held attack keeps swinging at the marked creature
        // until it dies or leaves reach + grace. With no lock, the press acquires through the
        // ADR-755 picker and that acquisition becomes the lock.
        const attacking = (cmd.buttons & Act.Attack) && !(cmd.buttons & Act.Gather);
        const locked = attacking ? targetLockOf(w, e) : undefined;
        const foe = attacking ? locked ?? nearestAttackTarget(w, e, { x: cmd.aimX ?? 0, y: cmd.aimY ?? 0, ...(cmd.aimMode !== undefined ? { mode: cmd.aimMode } : {}) }) : undefined;
        if (foe !== undefined) { if (locked === undefined) setTargetLock(w, e, foe); setIntent(w, e, { action: IntentAction.Attack, target: foe }); }
        else if (cmd.buttons & Act.Gather) {
          // ADR-160: bare-handed loot: a loot bag in reach that is closer than any node opens instead of gathering
          const target = nearestNode(e); const nt = target !== undefined ? w.get(target, Transform) : undefined; const et = w.get(e, Transform);
          const bag = handLootTarget(w, e, nt && et ? Math.hypot(nt.x - et.x, nt.y - et.y) : Infinity);
          if (bag !== undefined) { if (!w.has(e, Viewing) || w.getField(e, Viewing, "container") !== bag) setIntent(w, e, { action: IntentAction.OpenContainer, target: bag }); }
          else if (target !== undefined) setIntent(w, e, { action: IntentAction.Gather, target });
        }
      }
      // ADR-776: validate the lock on every input frame and keep its marker in step — a target
      // that died to someone else or wandered off loses its chevron here, not on the next swing.
      if (cmd && players.get(clientId)?.entity === e) syncTargetMark(w, e, clientId);
    },
    onClientJoin: (s, w) => {
      const at0 = pickSpawnPoint(w, "join", s.clientId); // least crowded of the 4 (+ jitter)
      const hostId = o.joinNearClient?.(), friend = hostId !== undefined && hostId !== s.clientId ? players.get(hostId)?.entity : undefined;
      const near = friend !== undefined ? friendSpawn(w, friend) : undefined;
      // ADR-589: the creator's chosen point, for the first human join only (see spawnIndex).
      let chosen: ReturnType<typeof spawnPointAt> | undefined;
      if (near === undefined && !o.devSandbox && o.spawnIndex !== undefined && creatorSpawnClient === undefined) { creatorSpawnClient = s.clientId; chosen = spawnPointAt(w, o.spawnIndex, "join", s.clientId); }
      const at = near ?? (o.devSandbox ? sandboxSpawn(spawnPoints(w)[0] ?? at0, s.clientId) : chosen ?? at0);
      const e = spawnPlayer(w, { x: at.x, y: at.y, clientId: s.clientId });
      if (near) w.set(e, Transform, { z: near.z }); // saved-account restore below still wins
      // ADR-348: a friend-code guest arrives at a one-shot point near the host, far from any installed
      // spawn point — that arrival point is a safe centre for guestSafeSeconds, so the guest is not
      // ambushed while still loading in. (A returning player whose saved position restores instead
      // leaves an empty zone behind; beds cover their own respawn points.)
      if (near) addTemporarySafeSpawnPoint(w, { x: near.x, y: near.y }, PVP.guestSafeSeconds);
      // Task 14: vitals/disease/pet-hunger/spoilage freeze until this client sends gameplay.ready (or is a bot, see markVirtual)
      if (!w.has(e, PlayerReady)) w.add(e, PlayerReady, { ready: 0 });
      if (o.devSandbox) log(`sandbox kit: ${giveSandboxKit(w, e).length} items`);
      if (o.devSandbox && !petCorner) { petCorner = true; sandboxPetCorner(w, spawnPoints(w)[0] ?? at0); }
      net.netIds.assign(e);
      // random valid look (replicates; a restored player record or the client's own setAppearance replaces it)
      if (o.catalog && o.randomAppearance) giveRandomAppearance(w, e, o.catalog, Math.random);
      const account = tokenToHex(s.token); // provisional account = net session token until the client claims one
      players.set(s.clientId, { entity: e, account, name: "", claimed: false });
      persist?.trackPlayer(account, e);
      log(`join: client ${s.clientId}`);
    },
    onClientLeave: (s) => leave(s.clientId, "disconnect"),
  });

  applyReplication(net);
  net.setScope(PartyInvitePending, "owner"); // pending party invite: only the invitee sees it
  net.setScope(TargetMark, (w, e, clientId) => w.getField(e, TargetMark, "by") === clientId); // ADR-776: a lock marker replicates only to the player who owns the lock
  // ClanStatus carries the goal / raid target: only the owner and same-clan viewers receive it (Netcode review of 2897f2b)
  net.setScope(ClanStatus, (w, e, clientId) => {
    if (w.getField(e, Owner, "clientId") === clientId) return true;
    const clan = w.getField(e, ClanStatus, "clan") ?? 0; const viewer = players.get(clientId)?.entity;
    return clan !== 0 && viewer !== undefined && w.has(viewer, ClanStatus) && w.getField(viewer, ClanStatus, "clan") === clan;
  });
  net.setScope(ClanInvitePending, "owner"); // pending clan invite: only the invitee sees it
  net.setScope(CraftQueue, "owner"); // queued crafting: networked + persistent, progress only to its owner
  // Gameplay commands: core handlers (economy + customization) fed by the net mirrors from protocol.ts.
  const handlers = installCommandHandlers(world, registerGameplayCommands());
  installEconomy(world, handlers);
  installPvp(world, handlers); // gameplay.respawnPlayer
  installBedRespawn(world); // ADR-153: respawn beside your bed, else a world spawn point
  installCraftQueue(world, handlers); // gameplay.queueCraft / cancelQueuedCraft (server-only timers)
  installExpressionCommands(world, handlers); // gameplay.emote -> Expression
  installVehicleCommands(world, handlers); // gameplay.vehicle* (enter/exit/hitch/unhitch/station), ADR-096
  installVehicleCraftCommands(world, handlers);
  installRoadCommands(world, handlers); // gameplay.placeRoad / removeRoad (ADR-119)
  installTerrainCommands(world, handlers); // gameplay.terrain shovel raise / lower (ADR-263)
  installRampCommands(world, handlers); // gameplay.terrainRamp ramp grading (ADR-419)
  installInventoryOpCommands(world, handlers); // gameplay.splitStack / moveSlot (ADR-204)
  installPetCommands(world, handlers); // gameplay.petOffer / petCommand / petRename / dropItem (ADR-145)
  installMountCommands(world, handlers); // gameplay.mountFeed / Ride / Dismount / Saddle / Unsaddle / Repair / Rename (ADR-319 / ADR-320)
  installRopeCommands(world, handlers); // gameplay.ropeLead (ADR-351)
  installItemRepairCommands(world, handlers); // gameplay.itemRepair (ADR-474)
  installPowerCommands(world, handlers); // gameplay.powerToggle (ADR-590)
  installWeatherStationCommands(world, handlers); // gameplay.readWeatherStation (3-tier barometer)
  installAnimalSkillCommands(world, handlers); // gameplay.animalSkill (Task 15)
  installWorkerCommands(world, handlers); // gameplay.hireWorker / setWorkerJob / dismissWorker (Task 22)
  installDyeCommands(world, handlers); // gameplay.dye — hair / worn / held (Task 25)
  installReadyCommands(world, handlers); // Task 14: gameplay.ready — client finished loading
  installUiShieldCommands(world, handlers); // ADR-691: gameplay.uiShield — pause/guide/map open, hostiles stand down
  installSignCommands(world, handlers); // gameplay.placeSign / setSignText / removeSign (ADR-120) // gameplay.vehicleDeploy / vehicleRefuel / vehicleRepair (gameplay DESIGN.md §31)
  // ADR-102: server vehicle speed/teleport sanity (reverts the step) -> anomaly on the driver's session (AntiCheat scores it)
  installVehicleGuard(world, (v) => {
    const cid = v.driver !== undefined ? world.getField(v.driver, Owner, "clientId") : undefined; if (cid === undefined) return;
    for (const s of net.connected()) if (s.clientId === cid) { net.anomaly(s, v.kind, `vehicle ${v.distance.toFixed(2)} tiles`); break; }
  });
  installClanCommands(world, handlers); // gameplay.clan* on core GroupRegistry (GroupKind.Clan) + gameplay ClanState
  installPartyCommands(world, handlers); // gameplay.partyInvite / partyAccept / partyLeave / partyKick on core GroupRegistry
  installMapMarkerCommands(world, handlers); // gameplay.placeMapMarker / removeMapMarker (world-map markers)
  // Map markers must replicate regardless of AOI: a marker for a far-away location has to show on the world map
  // even when the player is nowhere near it. Flagging is idempotent and cheap (markers are few).
  net.onTick(() => { if (world.isRegistered(MapMarker)) for (const e of world.query([MapMarker])) net.setGlobal(e); });
  const rearmCrafts = (): void => world.resource(CraftQueuesRes).rearmAll(); // timers are not saved: re-arm after any load
  // Melee hits from players are re-checked with lag compensation (target rewound to what the attacker saw).
  setHitValidator(world, (attacker, target, check) => {
    let s: ClientSession | undefined; for (const [cid, p] of players) if (p.entity === attacker) { s = net.sessions.get(cid); break; }
    if (!s) return undefined; // not a connected player: nothing to rewind against
    const r = validateHit(net, s, attacker, target, { reach: check.reach, coneDeg: check.coneDeg });
    return r.ok ? undefined : r.reason;
  });
  // Watchtower sight: gameplay computes per-client chunk bonus; net caps it and applies hysteresis.
  installViewBonus(world, (c, n) => net.setViewRadiusBonus(c, n));
  if (o.catalog) installCustomization(world, { catalog: o.catalog, handlers });
  installSkillHandlers(world, handlers); // ADR-113
  let cmdSeq = 0;
  const INPUT_QUEUE = new Set([...GAMEPLAY_COMMANDS, ...ARMS_COMMANDS, ...DISEASE_COMMANDS, ...HOTBAR_COMMANDS, ...RECLAIM_COMMANDS, ...MOVE_COMMANDS].map(([d]) => d.name));
  const netDefOf = new Map<number, (typeof GAMEPLAY_NET_COMMANDS)[number]["net"]>(); // core command type -> net mirror
  for (const { core, net: def } of GAMEPLAY_NET_COMMANDS) {
    if (!o.catalog && (core.name === "gameplay.setAppearance" || core.name === "gameplay.equipCosmetic")) continue; // no catalog: unhandled
    const type = handlers.registry.register(core); netDefOf.set(type, def);
    net.onCommand(def, (s, payload) => {
      const p = players.get(s.clientId); if (!p || !world.isAlive(p.entity)) return;
      // Input-queue commands (gameplay.use / gameplay.place) have no core handler: they join the player's intent queue like an InputFrame command.
      if (INPUT_QUEUE.has(core.name)) { queueCommand(world, p.entity, handlers.registry, { type, values: payload as never }); return; }
      handlers.enqueue(p.entity, s.clientId, cmdSeq++, { type, values: payload as never });
    });
  }
  // Arms events -> clients. Exploded: every client whose AOI covers a chunk the blast circle touches. Reloaded: owner only.
  world.events.on(Exploded, (ev: { entity: Entity; item: number; owner: Entity; x: number; y: number; radius: number }) => {
    const rel = (ARMS_EVENT_RELIABILITY["gameplay.Exploded"] as string) === "reliable"; const payload = { entity: ev.entity, item: ev.item, owner: ev.owner, x: ev.x, y: ev.y, radius: ev.radius };
    const clients: number[] = [];
    for (const cid of net.sessions.keys()) {
      const chunks = net.relevantChunks(cid); if (!chunks) { clients.push(cid); continue; }
      if (circleTouches(chunks, ev.x, ev.y, ev.radius)) clients.push(cid);
    }
    if (clients.length) net.emitEvent(ExplodedEvt, payload, { reliable: rel, scope: { clients } });
  });
  // ADR-866: live lightning strikes -> clients close enough to see / hear them (bolt at the real
  // point, thunder delayed by distance). Scoped like Exploded with the audible radius.
  world.events.on(LightningStruck, (ev: { x: number; y: number; dry: boolean }) => {
    const clients: number[] = [];
    for (const cid of net.sessions.keys()) {
      const chunks = net.relevantChunks(cid); if (!chunks) { clients.push(cid); continue; }
      if (circleTouches(chunks, ev.x, ev.y, LIGHTNING_AUDIBLE_RADIUS)) clients.push(cid);
    }
    if (clients.length) net.emitEvent(LightningStruckEvt, { x: ev.x, y: ev.y, dry: ev.dry ? 1 : 0 }, { reliable: true, scope: { clients } });
  });
  world.events.on(Reloaded, (ev: { entity: Entity; item: number; ammo: number; rounds: number }) => {
    for (const [cid, p] of players) if (p.entity === ev.entity) { net.emitEvent(ReloadedEvt, { entity: ev.entity, item: ev.item, ammo: ev.ammo, rounds: ev.rounds }, { reliable: (ARMS_EVENT_RELIABILITY["gameplay.Reloaded"] as string) === "reliable", scope: { owner: cid } }); break; }
  });
  world.events.on(PetEvent, (ev: { entity: Entity; pet: Entity; result: number; value: number }) => { // ADR-145
    for (const [cid, p] of players) if (p.entity === ev.entity) { net.emitEvent(PetEventEvt, { pet: ev.pet, result: ev.result, value: ev.value }, { reliable: true, scope: { owner: cid } }); break; }
  });
  world.events.on(MountEvent, (ev: { entity: Entity; mount: Entity; result: number; value: number }) => { // ADR-319
    for (const [cid, p] of players) if (p.entity === ev.entity) { net.emitEvent(MountEventEvt, { mount: ev.mount, result: ev.result, value: ev.value }, { reliable: true, scope: { owner: cid } }); break; }
  });
  world.events.on(WorkerEvent, (ev: { entity: Entity; worker: Entity; result: number; value: number }) => { // Task 22
    for (const [cid, p] of players) if (p.entity === ev.entity) { net.emitEvent(WorkerEventEvt, { worker: ev.worker, result: ev.result, value: ev.value }, { reliable: true, scope: { owner: cid } }); break; }
  });
  // ADR-868: a barometer reading goes to the reading player's client only (it composes the text).
  world.events.on(BarometerRead, (ev: { entity: Entity; tendency: number; frontKind: number; dir: number; span: number; spellKind: number; spellSpan: number }) => {
    for (const [cid, p] of players) if (p.entity === ev.entity) { net.emitEvent(BarometerEvt, { entity: ev.entity, tendency: ev.tendency, frontKind: ev.frontKind, dir: ev.dir, span: ev.span, spellKind: ev.spellKind, spellSpan: ev.spellSpan }, { reliable: true, scope: { owner: cid } }); break; }
  });
  world.events.on(WeatherStationRead, (ev: WeatherStationReadEvent) => {
    for (const [cid, p] of players) if (p.entity === ev.entity) { net.emitEvent(WeatherStationEvt, { ...ev }, { reliable: true, scope: { owner: cid } }); break; }
  });
  world.events.on(VehicleStationOpened, (ev: { entity: Entity; vehicle: Entity; station: number; kind: number }) => {
    for (const [cid, p] of players) if (p.entity === ev.entity) { net.emitEvent(VehicleStationOpenedEvt, { vehicle: ev.vehicle, station: ev.station, kind: ev.kind }, { reliable: true, scope: { owner: cid } }); break; }
  });
  // Delete my progress (ADR-099): validated like every gameplay command (also bots' ADR-092 path, which is refused);
  // only ever acts on the sender's own account. Forgotten PlayerIds persist as "deletedPlayer" records so stalls /
  // buildings in chunks that stream in later are unowned too (sweep below).
  const deleting = new Set<string>(); // accounts whose row was deleted: never saved again by this connection
  const pendingKicks = new Map<number, number>(); // clientId -> tick to drop the connection (after ProgressDeleted flushes)
  const forgotten = new Set<number>(o.store?.listRecords(DELETED_PLAYER_NS).map((r) => Number(r.id)).filter((n) => n > 0) ?? []);
  handlers.on(DeleteMyProgressCmd, {
    validate: (v, c) => {
      const p = players.get(c.clientId); if (!p || p.entity !== c.actor) return "no_actor";
      if (p.bot) return "not_allowed"; if (!p.claimed) return "not_claimed"; if (v.confirm !== DELETE_PROGRESS_CONFIRM) return "bad_confirm";
      return undefined;
    },
    handle: (_v, c) => deleteProgress(c.clientId),
  });
  function deleteProgress(clientId: number): void {
    const p = players.get(clientId); if (!p || deleting.has(p.account)) return;
    const id = world.getField(p.entity, PlayerId, "id") ?? 0;
    const r = forgetPlayer(world, id); if (id) forgotten.add(id);
    deleting.add(p.account); persist?.untrackPlayer(p.account);
    void o.store?.write({ deletePlayers: [p.account], ...(id ? { records: [{ ns: DELETED_PLAYER_NS, id: String(id), format: 1, bytes: new Uint8Array(0), tick: world.tick, ownerKind: 0, ownerId: 0, chunk: "" as const }] } : {}) })
      .catch((e) => log(`persist: delete progress failed: ${String(e)}`));
    net.emitEvent(ProgressDeleted, { ok: 1 }, { scope: { owner: clientId } });
    pendingKicks.set(clientId, world.tick + DELETE_KICK_TICKS);
    log(`delete progress: client ${clientId} account ${p.account.slice(0, 8)}… player ${id} (party ${r.party ? "left" : "-"}, clan ${r.clan ? "left" : "-"}, ${r.stalls} stalls, ${r.structures} buildings unowned)`);
  }
  // ADR-720: hardcore death — a human player's death is permanent. ~15 s after death (the death
  // bag has long dropped and the death screen has been read), forget the character exactly like a
  // progress deletion: record deleted, party/clan left, structures unowned (the base becomes a
  // ruin others — or AI — can claim), connection dropped. Rejoining starts a fresh character.
  const HARDCORE_FORGET_TICKS = 300; // 15 s at 20 Hz
  world.addSystem("postSim", "server.hardcoreDeath", () => {
    if (!worldRules(world).hardcore) return;
    for (const [cid, p] of players) {
      if (p.bot || deleting.has(p.account) || !world.has(p.entity, Dead)) continue;
      const at = world.getField(p.entity, Dead, "tick") ?? world.tick;
      if (world.tick < at + HARDCORE_FORGET_TICKS) continue;
      log(`hardcore death: client ${cid} — character forgotten, world persists`);
      deleteProgress(cid);
    }
  });
  // ADR-868: regional-weather windows — each connected human gets the 3x3 weather cells
  // around its player, re-sent only when the packed window changes (q8 values settle, so a
  // steady sky costs nothing after the first send). The client blends its player-local
  // weather from the window; the home-cell Weather component keeps replicating as before
  // for everything else that reads it.
  const weatherWindowsSent = new Map<number, string>();
  world.addSystem("postSim", "server.weatherWindows", () => {
    const regions = weatherRegionsOf(gameplayDefs(world).environment);
    for (const cid of [...weatherWindowsSent.keys()]) if (!players.has(cid)) weatherWindowsSent.delete(cid);
    for (const [cid, p] of players) {
      if (p.bot) continue;
      const t = world.get(p.entity, Transform); if (!t) continue;
      const win = encodeWeatherWindow(world, t.x, t.y, regions);
      const key = `${win.cx},${win.cy}:${win.w.join(",")}`;
      if (weatherWindowsSent.get(cid) === key) continue;
      weatherWindowsSent.set(cid, key);
      const payload = { cx: win.cx, cy: win.cy, w0: 0, w1: 0, w2: 0, w3: 0, w4: 0, w5: 0, w6: 0, w7: 0, w8: 0, w9: 0, w10: 0, w11: 0, w12: 0, w13: 0, w14: 0, w15: 0, w16: 0, w17: 0 };
      const rec = payload as unknown as Record<string, number>;
      for (let i = 0; i < 18; i++) rec[`w${i}`] = win.w[i]!;
      net.emitEvent(WeatherWindowEvt, payload, { reliable: true, scope: { clients: [cid] } });
    }
  });
  // ADR-727: survival chronicle — milestone entries per PlayerId, persisted as a "chronicle"
  // store record, streamed to the owning client (join: full replay; then live). Rendered in
  // the Guide as "Your story so far". Human players only; event-driven + a slow poll for
  // day/season/illness/skill milestones (no per-tick work).
  interface ChronState { list: ChronicleEntry[]; seen: Set<number>; joinDay: number; loaded: boolean; sentAll: boolean }
  const chronicles = new Map<number, ChronState>();
  const CHRON_NS = "chronicle";
  const chronState = (pid: number): ChronState => {
    let st = chronicles.get(pid); if (st) return st;
    st = { list: [], seen: new Set(), joinDay: Math.floor(worldDays(world)), loaded: false, sentAll: false };
    chronicles.set(pid, st); return st;
  };
  const chronSave = (pid: number, st: ChronState): void => {
    void o.store?.write({ records: [{ ns: CHRON_NS, id: String(pid), format: 1, bytes: new TextEncoder().encode(JSON.stringify({ joinDay: st.joinDay, list: st.list })), tick: world.tick, ownerKind: 0, ownerId: 0, chunk: "" as const }] })
      .catch((e) => log(`persist: chronicle save failed: ${String(e)}`));
  };
  const chronSend = (pid: number, entry: ChronicleEntry): void => {
    for (const [cid, p] of players) {
      if (p.bot || (world.getField(p.entity, PlayerId, "id") ?? 0) !== pid) continue;
      net.emitEvent(ChronicleEvt, { code: entry.code, day: entry.day, value: entry.value }, { reliable: true, scope: { owner: cid } });
      return;
    }
  };
  const chronAdd = (pid: number, code: number, value = 0): void => {
    if (!pid) return;
    const st = chronState(pid);
    if (CHRONICLE_ONCE.has(code) && st.seen.has(code)) return;
    st.seen.add(code);
    const entry: ChronicleEntry = { code, day: Math.floor(worldDays(world)), value };
    st.list.push(entry); if (st.list.length > 96) st.list.splice(0, st.list.length - 96);
    chronSave(pid, st); chronSend(pid, entry);
  };
  const pidOfEntity = (e: Entity): number => world.getField(e, PlayerId, "id") ?? 0;
  const humanPid = (e: Entity): number => { // 0 for bots / non-players
    for (const [, p] of players) if (p.entity === e) return p.bot ? 0 : pidOfEntity(e);
    return 0;
  };
  world.events.on(CraftCompleted, (ev: { entity: Entity }) => { const pid = humanPid(ev.entity); if (pid) chronAdd(pid, CHRONICLE.FIRST_CRAFT); });
  world.events.on(PiecePlaced, (ev: { type: number; builder: Entity }) => {
    const pid = humanPid(ev.builder); if (!pid) return;
    chronAdd(pid, CHRONICLE.FIRST_BUILD);
    const key = gameplayDefs(world).pieces.get(ev.type)?.key;
    if (key && isBedKey(key)) chronAdd(pid, CHRONICLE.FIRST_BED);
  });
  world.events.on(ItemConsumed, (ev: { entity: Entity; item: number }) => {
    const pid = humanPid(ev.entity); if (!pid) return;
    const key = gameplayDefs(world).items.get(ev.item)?.key;
    if (key && gameplayDefs(world).vitals.hotMeals.items.includes(key)) chronAdd(pid, CHRONICLE.FIRST_MEAL);
  });
  world.events.on(PetEvent, (ev: { entity: Entity; result: number }) => { const pid = humanPid(ev.entity); if (pid && ev.result === 1) chronAdd(pid, CHRONICLE.FIRST_TAME); });
  world.events.on(MountEvent, (ev: { entity: Entity; result: number }) => { const pid = humanPid(ev.entity); if (pid && ev.result === 2) chronAdd(pid, CHRONICLE.FIRST_MOUNT); });
  world.events.on(Died, (ev: { entity: Entity; cause: number }) => {
    const pid = humanPid(ev.entity);
    if (pid) { chronAdd(pid, CHRONICLE.DEATH, ev.cause); return; }
    const src = world.getField(ev.entity, VitalsState, "lastDamageSource") ?? 0;
    if (src) { const kpid = humanPid(src as Entity); if (kpid) chronAdd(kpid, CHRONICLE.FIRST_KILL); }
  });
  world.events.on(Respawned, (ev: { entity: Entity }) => { const pid = humanPid(ev.entity); if (pid) chronAdd(pid, CHRONICLE.BACK_FROM_DEAD); });
  // ADR-806: every genuinely new discovery writes a story line (value = the discovery kind,
  // so the client can word it via discoveryLabel). Repeatable like DEATH; the chronicle
  // list cap (96) bounds it, and the ADR-498 store dedupes re-visits before this fires.
  world.events.on(DiscoveryMade, (ev: { entity: Entity; kind: number }) => { const pid = humanPid(ev.entity); if (pid) chronAdd(pid, CHRONICLE.DISCOVERED, ev.kind); });
  world.addSystem("postSim", "server.chronicle", () => {
    // Load + join replay (once per player per server run).
    for (const [, p] of players) {
      if (p.bot || !p.claimed) continue;
      const pid = pidOfEntity(p.entity); if (!pid) continue;
      const st = chronState(pid);
      if (!st.loaded) {
        st.loaded = true;
        const rec = o.store?.listRecords(CHRON_NS).find((r) => r.id === String(pid));
        if (rec) {
          try {
            const data = JSON.parse(new TextDecoder().decode(rec.bytes)) as { joinDay?: number; list?: ChronicleEntry[] };
            if (typeof data.joinDay === "number") st.joinDay = data.joinDay;
            for (const e of data.list ?? []) { st.list.push(e); st.seen.add(e.code); }
          } catch { /* a corrupt record starts a fresh chronicle */ }
        }
      }
      if (!st.sentAll) { st.sentAll = true; for (const e of st.list) chronSend(pid, e); }
    }
    if (world.tick % 100 !== 0) return;
    const day = Math.floor(worldDays(world));
    const season = worldSeason(world).index;
    for (const [, p] of players) {
      if (p.bot) continue;
      const pid = pidOfEntity(p.entity); if (!pid) continue;
      const st = chronState(pid);
      if (day - st.joinDay >= 7) chronAdd(pid, CHRONICLE.DAY_7);
      const defs = gameplayDefs(world);
      for (const d of defs.diseases) if (hasDisease(world, p.entity, d.key)) { chronAdd(pid, CHRONICLE.FIRST_ILLNESS); break; }
      const max = maxSkillLevelOf(world, p.entity) ?? 0;
      if (max >= 30) chronAdd(pid, CHRONICLE.SKILL_30);
      if (max >= 60) chronAdd(pid, CHRONICLE.SKILL_60);
      if (season === 2) chronAdd(pid, CHRONICLE.FIRST_WINTER);
      else if (st.seen.has(CHRONICLE.FIRST_WINTER)) chronAdd(pid, CHRONICLE.WINTER_SURVIVED);
    }
  });
  world.addSystem("postSim", "server.deleteProgress", () => {
    for (const [cid, t] of pendingKicks) if (world.tick >= t) leave(cid, "progress deleted");
    if (forgotten.size && world.tick % 100 === 0) sweepForgottenPlayers(world, forgotten);
  });
  // Gameplay rejections -> the issuing client (client.onCommandRejected / onGameplayRejected): net command + reason code + text.
  world.events.on(CommandRejected, (r) => {
    if (!net.sessions.get(r.clientId)?.conn) return;
    const def = netDefOf.get(r.type); net.rejectCommand(r.clientId, def ?? r.type, rejectReasonCode(r.reason), r.reason);
  });
  // Stall raw protocol (client.stalls): gameplay owns the purchase via the buy hook; owner ops go through the commands above.
  const stallHooks: StallHooks = {
    view: (w, target) => {
      const st = stallOf(w, target); const h = st !== undefined ? w.get(st, StallHeader) : undefined; if (st === undefined || !h) return undefined;
      return {
        open: h.open === 1, ownerKind: h.ownerKind, ownerId: h.ownerId, revision: listingRevision(w, st), stock: st, till: tillOf(w, st) ?? st,
        listing: (id) => { const l = stallListing(w, st, id); return l && l.enabled ? { listingId: id, slot: id, item: l.stockItem, count: l.stock, durability: 0, crafterId: 0, price: { itemId: l.priceItem, count: l.priceCount } } : undefined; },
      };
    },
    canManage: () => false, owner: () => StallResult.Denied, sold: () => {},
    saleRecipients: (_w, _st, v) => (v.ownerKind === StallOwnerKind.Player ? [v.ownerId] : []),
  };
  const names = playerNames(world);
  const nameSync = new NameSync(net, { names }); // crafter/buyer names for sale notifications + client.names
  const stalls = new StallServer(net, { hooks: stallHooks, names: nameSync, playerIdOf: (s) => { const e = players.get(s.clientId)?.entity; return (e !== undefined && world.getField(e, PlayerId, "id")) || 0; } });
  installStallBuyHook(stalls);
  // The buyer gets the sale record too (crafter provenance + names), unless they are also the recipient owner.
  stalls.saleLog.push((sale, st) => { const v = stallHooks.view(world, st); if (sale.buyerId && !(v && stallHooks.saleRecipients(world, st, v).includes(sale.buyerId))) stalls.notify(sale, [sale.buyerId]); });
  const appearance = o.catalog ? new AppearanceServer(net, {
    catalog: o.catalog,
    // The join-time look is held (AppearanceServer pending) until the account is claimed, then applied with initial=true:
    // a new player has no created look, so gameplay's first-join rule passes; a returning player's restored look wins.
    entityOf: (s) => { const p = players.get(s.clientId); return p?.claimed ? p.entity : undefined; },
    ...appearanceServerHooks(world, (e) => {
      for (const p of players.values()) if (p.entity === e && persist && !closing && !deleting.has(p.account)) { void persist.savePlayer(p.account, e, p.name).catch((x) => log(`persist: save failed ${String(x)}`)); break; }
    }),
  }) : undefined;

  // Clan roster (owner-scoped, members only) + online-player directory: see social_sync.ts.
  new SocialSync({ net, world, groups: permissions.groups, names: nameSync, claimed: function* () { for (const [c, p] of players) if (p.claimed) yield [c, p.entity] as [number, Entity]; } });
  // ADR-813: the group replicator (ADR-668's marker channel) — installed here so party/clan
  // member markers actually flow, extended with the world map's two new feeds at the same
  // 2 Hz cadence: the viewer's own hired AI humans (Worker.owner === viewer; a bot counts as a
  // bot because its player entity carries Worker) and claimed abandoned sites (AbandonedSite
  // claimed/claimedBy — world state, drawn only for ruins the viewer has discovered).
  const hpPct = (e: Entity): number => { const hp = world.getField(e, Health, "hp"), mx = world.getField(e, Health, "max"); return hp === undefined || !mx ? 255 : Math.max(0, Math.min(100, Math.round((100 * hp) / mx))); };
  new GroupReplicator(net, {
    groups: permissions.groups,
    playerIdOf: (s) => { const p = players.get(s.clientId); if (!p?.claimed) return undefined; const id = world.getField(p.entity, PlayerId, "id") ?? 0; return id || undefined; },
    markerHealth: (e) => { const v = hpPct(e); return v === 255 ? undefined : v; },
    hiredBots: (viewer) => {
      const out: { player: number; x: number; y: number; hp: number }[] = [];
      if (!world.isRegistered(Worker)) return out;
      for (const e of world.query([Worker, PlayerId, Transform])) {
        if ((world.getField(e, Worker, "owner") ?? 0) !== viewer) continue;
        const t = world.get(e, Transform)!; const pid = world.getField(e, PlayerId, "id") ?? 0; if (!pid) continue;
        out.push({ player: pid, x: t.x, y: t.y, hp: hpPct(e) });
      }
      return out;
    },
    claimedSites: () => {
      const out: { ox: number; oy: number; by: number; bot: boolean }[] = [];
      if (!world.isRegistered(AbandonedSite)) return out;
      const botPids = new Set<number>();
      if (world.isRegistered(Worker)) for (const e of world.query([Worker, PlayerId])) { const pid = world.getField(e, PlayerId, "id") ?? 0; if (pid) botPids.add(pid); }
      for (const e of world.query([AbandonedSite])) {
        if ((world.getField(e, AbandonedSite, "claimed") ?? 0) !== 1) continue;
        const by = world.getField(e, AbandonedSite, "claimedBy") ?? 0; if (!by) continue;
        out.push({ ox: world.getField(e, AbandonedSite, "originX") ?? 0, oy: world.getField(e, AbandonedSite, "originY") ?? 0, by, bot: botPids.has(by) });
      }
      return out;
    },
  });
  // ADR-498: a first chunk receipt is a first visit — record the chunk's discoveries (ruin / lake /
  // river) into the player's journal. The gameplay store dedups re-visits.
  new TileSync(net, { tiles: chunks, onFirstChunk: (clientId, key) => {
    const p = players.get(clientId); if (!p) return;
    const { cx, cy } = parseChunkKey(key);
    recordChunkDiscoveries(world, p.entity, cx, cy);
  } }); // tile replication: full chunks on AOI entry + per-tick deltas (sole tileChanges() drainer)

  function leave(clientId: number, why: string): void {
    const p = players.get(clientId); if (!p) return;
    players.delete(clientId); chunks.removeSource(clientId); offStream.delete(clientId); pendingKicks.delete(clientId);
    const shownMark = markShown.get(p.entity); // ADR-776: a departing player's lock marker goes with them
    if (shownMark !== undefined) { if (world.isAlive(shownMark) && world.getField(shownMark, TargetMark, "by") === clientId) world.remove(shownMark, TargetMark); markShown.delete(p.entity); }
    setTargetLock(world, p.entity, undefined);
    dismountOnLeave(world, p.entity); // ADR-319: off the mount before the save; the mount stays where it is
    if (deleting.delete(p.account)) persist?.untrackPlayer(p.account); // progress deleted (ADR-099): never re-save it
    else if (persist && !closing) { void persist.savePlayer(p.account, p.entity, p.name).catch((e) => log(`persist: save failed ${String(e)}`)); persist.untrackPlayer(p.account); }
    removeEntity(p.entity);
    // Forget the net session: identity across reconnects/restarts is the persistent account (ClaimAccount).
    net.removeSession(clientId);
    log(`leave: client ${clientId} (${why})${p.name ? ` "${p.name}"` : ""}`);
  }

  const chat = new ChatServer(net, {
    channels: new ChannelRegistry(permissions.groups, undefined, o.chat?.rate ?? { capacity: 5, refillPerTick: 0.05 }),
    localRadius: o.chat?.localRadius ?? 48, historySize: o.chat?.historySize ?? 50, ...(o.chat?.maxLength ? { maxLength: o.chat.maxLength } : {}),
    // account PlayerId (what parties/clans are keyed by); 0 until claimed would collide, so fall back to a negative-free offset
    playerIdOf: (s) => { const p = players.get(s.clientId); const id = p ? world.getField(p.entity, PlayerId, "id") ?? 0 : 0; return id || 0x40000000 + s.clientId; },
    // parties/clans live in the core GroupRegistry keyed by account PlayerId
    groupOf: (s, kind) => { const p = players.get(s.clientId); const id = p ? world.getField(p.entity, PlayerId, "id") ?? 0 : 0; return id ? permissions.groups.groupsOf(id).find((g) => g.kind === (kind === "party" ? 1 : 2))?.id : undefined; },
  });
  // Chat emotes drive the face like EmoteCmd: ChatDelivered.emote = emoteNames() index + 1 (requestEmote range-checks it).
  chat.log.push((d) => { if (!d.emote) return; const p = players.get(d.fromClient); if (p && world.isAlive(p.entity)) requestEmote(world, p.entity, d.emote); });
  net.onCommand(DevPetKit, (s) => { const p = players.get(s.clientId); if (o.devSandbox && p && world.isAlive(p.entity)) sandboxPetKit(world, p.entity); });
  net.onCommand(DevBotHello, (s) => {
    const p = players.get(s.clientId); if (!p) return;
    if (mode.mode === "multiplayer" && !o.devBots) { leave(s.clientId, "bot connection rejected: multiplayer server without NET_DEV_BOTS=1"); return; }
    p.bot = true;
  });
  net.onCommand(ClaimAccount, (s, payload) => {
    const p = players.get(s.clientId); if (!p) return;
    const zero = !payload.t0 && !payload.t1 && !payload.t2 && !payload.t3;
    let restored = 0;
    if (!zero) {
      const token = wordsToToken(payload);
      if (token !== p.account) {
        for (const [cid, other] of players) if (cid !== s.clientId && other.account === token) leave(cid, "account taken over by a new connection");
        persist?.untrackPlayer(p.account); p.account = token;
        const r = persist?.restorePlayer(token, p.entity);
        if (r) { restored = 1; rearmCrafts(); if (r.name && !p.name) p.name = r.name; log(`restore: client ${s.clientId} account ${token.slice(0, 8)}… (${r.restored.length} components${r.skipped.length ? `, skipped ${r.skipped.join(",")}` : ""})`); }
        persist?.trackPlayer(token, p.entity, p.name);
      }
    }
    assignIdentity(p.entity); p.claimed = true;
    if (p.name) names.set(world.getField(p.entity, PlayerId, "id")!, p.name);
    net.emitEvent(AccountAssigned, { ...tokenToWords(p.account), restored }, { scope: { owner: s.clientId } });
    chat.replay(s); // recent global + own party/clan/whisper lines (ChatServer.replay)
  });
  /** Account PlayerId (restored from the player record, else newly allocated) + Membership mirrored from the registry. */
  function assignIdentity(e: Entity): void {
    let id = world.getField(e, PlayerId, "id") ?? 0;
    if (!id) { id = persist ? persist.allocatePlayerId() : localPlayerIds++; if (world.has(e, PlayerId)) world.setField(e, PlayerId, "id", id); else world.add(e, PlayerId, { id }); }
    syncSocialMembership(world, e); // Membership + ClanStatus + clan base Tribe from the registry
  }
  net.onCommand(SetName, (s, payload) => {
    const p = players.get(s.clientId); if (!p) return;
    p.name = wordsToName(payload).replace(/[<>\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 20); persist?.trackPlayer(p.account, p.entity, p.name);
    const id = world.getField(p.entity, PlayerId, "id"); if (id) names.set(id, p.name);
  });
  net.onCommand(Ping, (s, payload) => net.emitEvent(Pong, { t: payload.t }, { scope: { owner: s.clientId } }));

  /** Nearest resource node within reach, from chunk membership (O(entities in 3x3 chunks)). */
  function nearestNode(e: Entity): Entity | undefined {
    const t = world.get(e, Transform); if (!t) return undefined;
    let best: Entity | undefined, bd = 2.25 * 2.25;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const set = persist ? persist.membership.entitiesIn(chunkKeyOf(t.x + dx * 32, t.y + dy * 32)) : undefined;
      for (const n of set ?? world.query([ResourceNode, Transform])) {
        if (!world.has(n, ResourceNode)) continue; const nt = world.get(n, Transform)!;
        const d = (nt.x - t.x) ** 2 + (nt.y - t.y) ** 2; if (d < bd) { bd = d; best = n; }
      }
      if (!persist) return best; // full scan done once
    }
    return best;
  }

  // ADR-924: per-tick sub-timer breakdown for the worst server.chunks tick (zero alloc on fast ticks).
  let chunksWorstMs = 0, chunksWorstDetail = "", chunkPrepSlices = 0;
  // Streaming: players are the interest sources. Runs before persist.track (registered by attach below).
  world.addSystem("postSim", "server.chunks", () => {
    const sysT0 = performance.now();
    // A watchtower's AOI bonus widens streaming too, so the extra chunks exist to be sent.
    // ADR-546: bots are deprioritised sources (priority 1) — the player's chunks drain first.
    for (const [cid, p] of players) { if (offStream.has(cid)) { chunks.removeSource(cid); continue; } const t = world.get(p.entity, Transform); if (t) chunks.setSource({ id: cid, x: t.x, y: t.y, radius: loadRadius + net.viewRadiusBonus(cid), priority: p.bot ? 1 : 0 }); }
    generator.lastPreparedPiece = "";
    const chunkT0 = performance.now();
    chunks.update();
    const chunkMs = performance.now() - chunkT0;
    const us = chunks.lastUpdateStats;
    const updPiece = generator.lastPreparedPiece;
    if (us.prepCalled > 0 && us.prepMs > 0.1) chunkPrepSlices++;
    // ADR-546/920/924: warm the siting plans of the regions the real players are about to enter (bots are
    // world-wide — warming around all of them would be wasted work). Skip on ticks where chunks.update()
    // already spent its load/warm budget so a region-plan piece never stacks on top of chunk work.
    let preMs = 0, prePiece = "";
    if (chunkMs < 2) {
      const preT0 = performance.now();
      generator.lastPreparedPiece = "";
      for (const p of players.values()) {
        if (p.bot) continue;
        const rem = 4 - (performance.now() - preT0);
        if (rem <= 0.2) break;
        const t = world.get(p.entity, Transform);
        if (t) generator.precomputeRegionPlans(t.x, t.y, rem);
      }
      preMs = performance.now() - preT0;
      prePiece = generator.lastPreparedPiece;
      if (prePiece && preMs > 0.1) chunkPrepSlices++;
    }
    const totalMs = performance.now() - sysT0;
    if (totalMs > chunksWorstMs) {
      chunksWorstMs = totalMs;
      chunksWorstDetail = `upd=${chunkMs.toFixed(1)}(inst=${us.installCount}/${us.installMs.toFixed(1)} prep=${us.prepMs.toFixed(1)}${updPiece ? ":" + updPiece : ""} load=${us.loadCount}/${us.loadMs.toFixed(1)} ev=${us.evictCount}/${us.evictMs.toFixed(1)}) pre=${preMs.toFixed(1)}${prePiece ? ":" + prePiece : ""}`;
    }
  });
  persist?.attach(chunks);
  // ADR-176/178: the authority's TerrainRes reads ChunkManager. It was never set, so every TerrainRes user silently fell
  // back to "no terrain": drinking (ADR-176), swim speed + Swim anim, water collision, zombie/animal pathing, horde
  // spawn checks, build slope/water validation.
  world.setResource(TerrainRes, terrainFromTileMap(chunks));
  // ADR-135: AI humans are virtual players; kill XP pays the aiHuman rate for them (not the PvP rate + anti-farming)
  setAiHumanPredicate(world, (e) => { for (const p of players.values()) if (p.entity === e) return !!p.bot; return false; });
  // Ambient population: zombies + animals everywhere; human bots in singleplayer, and in multiplayer when AI humans are on (Task 22).
  const population = o.population === false ? undefined : installPopulation(world, {
    tickHz, ...(o.animalCapMul !== undefined ? { animalCapMul: o.animalCapMul } : {}),
    chunks: () => chunks.activeKeys,
    tileAt: (tx, ty) => chunks.getTile(tx, ty),
    viewpoints: () => { const v: { x: number; y: number }[] = []; for (const p of players.values()) { if (p.bot) continue; const t = world.get(p.entity, Transform); if (t) v.push({ x: t.x, y: t.y }); } return v; },
    ...(o.buildings ? { buildings: o.buildings } : {}),
    humanBots: mode.humanBots && o.virtualPlayers ? {
      // human bots start at the least crowded world spawn point (ADR-106), not where the spawner rolled
      spawn: (_x, _y, kind?: string) => { const { x, y } = worldAiSpawn ? pickAiSpawnPoint(world, "bot", botSpawnN++, { pending: pendingSpots }) : pickSpawnPoint(world, "bot", pendingSpots.length); /* ADR-325: world-wide, away from players */ pendingSpots.push({ x, y }); if (kind !== undefined ? o.virtualPlayers!.connect(x, y, kind) : o.virtualPlayers!.connect(x, y)) return true; pendingSpots.pop(); return false; },
      despawn: (e) => { for (const [cid, p] of players) if (p.entity === e && p.bot) { o.virtualPlayers!.disconnect(cid); leave(cid, "bot despawned"); break; } },
    } : undefined,
    // bots placed at a far spawn point must not be culled for being out of the player's view
    persistent: (e) => { for (const p of players.values()) if (p.entity === e) return !!p.bot; return false; },
  });
  /**
   * Singleplayer host marks a joined session as a virtual player: it is placed at the spawner's chosen point and
   * tracked as population. Refused (false) when human bots are off for this mode (multiplayer with AI humans off).
   */
  const offStream = new Set<number>(); // ADR-324: off-screen virtual players (no chunk streaming around them)
  const setStreaming = (clientId: number, on: boolean): void => { if (on) offStream.delete(clientId); else if (players.get(clientId)?.bot) offStream.add(clientId); };
  const markVirtual = (clientId: number): boolean => {
    const p = players.get(clientId); if (!mode.humanBots || !p || p.bot) return false;
    p.bot = true; markReady(world, p.entity); // bots perceive the authoritative world directly: never "loading"
    if (creatorSpawnClient === clientId) creatorSpawnClient = undefined; // ADR-589: a bot that joined first hands the creator's chosen point back
    const spot = pendingSpots.shift() ?? (worldAiSpawn ? pickAiSpawnPoint(world, "bot.host", botSpawnN++, { exclude: p.entity }) : undefined); // ADR-325: host-added bots too
    if (spot) { world.setField(p.entity, Transform, "x", spot.x); world.setField(p.entity, Transform, "y", spot.y); }
    population?.adopt(p.entity, "human_bot"); return true;
  };
  // keep the spawn points warm (source ids -1..-4 never collide with client ids)
  worldSpawnPoints(world).forEach((p, i) => chunks.setSource({ id: -1 - i, x: p.x, y: p.y, radius: 1 }));
  // Load the spawn area before the first tick. Only spin on *queued* loads: an async provider (IndexedDB save) returns
  // Promises that settle on a later microtask, so waiting for in-flight loads here would never end (the "continue a
  // saved game -> blank light-blue world" hang: the worker/tab locked up in this loop). Those chunks install on their
  // own when the reads resolve (ChunkManager .then -> install); the tick loop's chunks.update() keeps streaming.
  for (let guard = 0; guard < 10_000; guard++) { chunks.update(); if (chunks.pendingLoads - chunks.inflightLoads <= 0) break; }
  // ADR-860: the boot drain's chunk loads queued their weather catch-ups instead of running
  // them inline; run the queue dry now, still at load time (behind the loading screen), so
  // the spawn area's surfaces are caught up before the first tick — the same end state the
  // synchronous ADR-798 pass produced. Async-provider chunks that install later queue as
  // usual and are pumped across their first ticks by gameplay.weatherCatchUp.
  drainWeatherCatchUps(world);
  // ADR-382: boot-area stamps complete synchronously, before the first tick, so the AI's
  // early gather/claim/campfire decisions see the same world as synchronous stamping
  // (ADR-203: the campfire came ~2400 ticks late when boot ruins were still assembling).
  // ADR-547: the boot drain STAYS — it runs once at load time, not frame time, and ADR-203
  // needs it. What ADR-547 removes is the `tick < 60` drain that used to run in step():
  // it completed every stamp for chunks loaded in the first 60 ticks synchronously in that
  // tick — exactly the world-entry window — so a site chunk still cost one 4–9 ms stamp
  // ending its tick. In-play stamps now stay time-sliced from tick 0: the postSim pump
  // (gameplay.abandonedStamps, <= ABANDONED_STAMP_PIECES_PER_TICK/tick) completes a site a
  // few ticks after its chunk loads. The chunk budget already counts the stamp whether it
  // lands in one tick or sliced (chunkManager.ts, ADR-379/378): a sliced stamp costs less
  // per tick, so more chunks fit — no accounting change is needed on either side.
  drainAbandonedStamps(world);
  rearmCrafts();

  const tickTimes: number[] = [];
  const tickEnds: number[] = []; // ADR-893: performance.now() at each retained tick's end (worst-tick age)
  const tickTops: (string | undefined)[] = []; // ADR-919: top-3 systems for slow/record ticks
  let topSystem = "", topSystemMs = 0;
  // ADR-919: arm world.profiler from tick 0 so the worst tick's culprit is captured even when
  // it happens before ?diag=1 polls or minutes before a screenshot. Zero per-tick allocations
  // on fast ticks: only tracks 3 scalar slots per tick and formats a string when a tick >= 15 ms.
  let s1Name = "", s1Ms = 0, s2Name = "", s2Ms = 0, s3Name = "", s3Ms = 0;
  world.profiler = (system, ms) => {
    if (ms > topSystemMs) { topSystemMs = ms; topSystem = system; }
    if (ms > s1Ms) { s3Name = s2Name; s3Ms = s2Ms; s2Name = s1Name; s2Ms = s1Ms; s1Name = system; s1Ms = ms; }
    else if (ms > s2Ms) { s3Name = s2Name; s3Ms = s2Ms; s2Name = system; s2Ms = ms; }
    else if (ms > s3Ms) { s3Name = system; s3Ms = ms; }
  };
  let retainedWorst = 0;
  const step = (dt: number): void => {
    s1Name = ""; s1Ms = 0; s2Name = ""; s2Ms = 0; s3Name = ""; s3Ms = 0;
    const t0 = performance.now(); world.step(dt); const t1 = performance.now();
    const dur = t1 - t0;
    tickTimes.push(dur); tickEnds.push(t1);
    if (dur >= 15 || dur > retainedWorst) {
      if (dur > retainedWorst) retainedWorst = dur;
      let summary = s1Name ? `${s1Name}:${s1Ms.toFixed(1)}ms` : "";
      if (s2Name && s2Ms >= 0.5) summary += `,${s2Name}:${s2Ms.toFixed(1)}ms`;
      if (s3Name && s3Ms >= 0.5) summary += `,${s3Name}:${s3Ms.toFixed(1)}ms`;
      tickTops.push(summary || undefined);
    } else {
      tickTops.push(undefined);
    }
    if (tickTimes.length > 4096) {
      tickTimes.splice(0, 2048); tickEnds.splice(0, 2048); tickTops.splice(0, 2048);
      retainedWorst = 0;
      for (let i = 0; i < tickTimes.length; i++) if (tickTimes[i]! > retainedWorst) retainedWorst = tickTimes[i]!;
    }
  };
  // ADR-860: read-only rollup of the tickTimes ring + NetServer deferrals (see the interface note).
  const telemetry = (): ServerTelemetry => {
    let worst = 0, worstAt = -1, worstIdx = -1, sum = 0;
    for (let i = 0; i < tickTimes.length; i++) { const t = tickTimes[i]!; if (t > worst) { worst = t; worstAt = tickEnds[i] ?? -1; worstIdx = i; } sum += t; }
    let deferred = 0, deferredLastTick = 0, deferredDistinct = 0, oldestDeferredAgeTicks = 0, inputDrops = 0, inputCatchUp = 0;
    for (const s of net.sessions.values()) { deferred += s.stats.deferred; deferredLastTick += s.stats.deferredLastTick; deferredDistinct += s.stats.deferredDistinct; oldestDeferredAgeTicks = Math.max(oldestDeferredAgeTicks, s.stats.oldestDeferredAgeTicks); inputDrops += s.stats.inputDrops; inputCatchUp += s.stats.inputCatchUp; }
    const out: ServerTelemetry = {
      tickWorstMs: worst, tickMeanMs: tickTimes.length ? sum / tickTimes.length : 0, deferred, deferredLastTick, deferredDistinct, oldestDeferredAgeTicks, inputDrops, inputCatchUp,
      netCaptureMs: net.perf.captureMs, netSendMs: net.perf.sendMs, netEncoded: net.perf.encoded, netShared: net.perf.shared,
      tickWorstAgeMs: worstAt >= 0 ? performance.now() - worstAt : -1,
      topSystem, topSystemMs,
      ...(worstIdx >= 0 && tickTops[worstIdx] !== undefined ? { worstTickSystems: tickTops[worstIdx]! } : {}),
      ...(chunksWorstMs > 0 ? { chunksWorstMs, chunksWorstDetail, chunkPrepSlices } : {}),
    };
    topSystem = ""; topSystemMs = 0; // per-read window: the next poll reports its own slowest system
    if (persist) {
      const ps = persist.stats, ss = persist.store.stats();
      out.persist = {
        rounds: ps.roundsCompleted, lastRoundChunks: ps.lastRoundChunks, lastRoundEncodeMs: ps.lastRoundEncodeMs,
        lastRoundTicks: ps.lastRoundTicks, dirtyChunks: ps.dirtyChunks, maxTickMs: ps.maxTickMs,
        lastCommitMs: ss.lastCommitMs, pendingBatches: ss.pendingBatches,
      };
    }
    return out;
  };
  const loop = new FixedLoop({ tickHz, step });
  return {
    world, net, chunks, persist, loop, permissions, players, spawnPoints: worldSpawnPoints(world), mode: mode.mode, modeConfig: mode, population, markVirtual, setStreaming, stalls, appearance, chat, agents, step, tickTimes, telemetry,
    async shutdown() {
      if (!persist || closing) return { chunks: 0, players: 0 };
      await agents.flush();
      const r = await persist.saveAll(); closing = true; await persist.store.close(); return r;
    },
  };
}
export type { ClientSession };

/** Does the circle (x, y, r) intersect any of these "cx,cy" chunk squares? Exact circle-vs-rect test per chunk. */
function circleTouches(chunks: ReadonlySet<string>, x: number, y: number, r: number): boolean {
  for (const k of chunks) {
    const c = k.indexOf(","); const x0 = Number(k.slice(0, c)) * CHUNK_SIZE, y0 = Number(k.slice(c + 1)) * CHUNK_SIZE;
    const dx = x - Math.max(x0, Math.min(x, x0 + CHUNK_SIZE)), dy = y - Math.max(y0, Math.min(y, y0 + CHUNK_SIZE));
    if (dx * dx + dy * dy <= r * r) return true;
  }
  return false;
}
