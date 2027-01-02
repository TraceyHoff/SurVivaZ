import { registerNetIds } from "./netid.js";
import * as core from "@engine/core";
import { ENV_NET_ID, NetId, Owner, Transform, entityIndex, type ComponentDef, type Entity, type World , CommandRejected } from "@engine/core";
import { BitReader, BitWriter } from "./bits.js";
import { writeUtf8 } from "./utf8.js";
import { StaticServer, StaticSession, readChunkKey, type ReplicationClass } from "./static.js";
import { NetInterest, type InterestOptions, type Viewpoint } from "./interest.js";
import { CHUNK_SIZE as CHUNK } from "@engine/world";
import { PositionHistory } from "./lagcomp.js";
import { DEFAULT_COMMAND_RATE, MessageRegistry, TokenBucket, readPayload, writePayload, type MessageDef, type MessageDefBase, type Payload } from "./messages.js";
import {
  MsgType, NONE_U32, PROTOCOL_VERSION, RejectReason, TOKEN_BYTES, decodeHello, decodeInput, encodeReject,
  encodeWelcome, readHeader, tokenKey, writeHeader, type InputCmd, type NamedHashes,
} from "./protocol.js";
import { LayeredWorldState, NetSchema, captureState, writeDespawn, writeEnd, writeEntityRecord, type EntityState, type WorldState } from "./state.js";
import type { ConnId, ServerTransport } from "./transport/types.js";

/** Resolved value for a null (netId 0) entity field. */
export const NO_ENTITY = 0xffffffff;

/** Server-side netId <-> local entity mapping. NetIds are monotonic u32, never reused; ids below `first` are reserved. */
export class NetIdRegistry {
  /** ADR-369: bumped whenever a netId mapping is created or released; NetServer's per-client relevant-netId cache keys off it, so an entity that gains a netId while sitting still inside a client's AOI is never missed by a stale cache. */
  generation = 0;
  private next: number;
  private toEntity = new Map<number, Entity>();
  private toNet = new Map<number, number>(); // entity index -> netId
  constructor(private readonly world: World) {
    this.next = ENV_NET_ID + 1; // reserved for core's environment singleton
    world.onDespawn((e) => this.release(e));
    const ns = world.store(NetId);
    for (let k = 0; k < ns.size; k++) this.adopt(ns.dense[k]!);
  }
  /** Adds a NetId component (idempotent) and returns the netId. */
  assign(e: Entity): number {
    const known = this.netIdOf(e); if (known !== undefined) return known;
    if (this.world.has(e, NetId)) return this.adopt(e);
    const id = this.next++;
    this.world.add(e, NetId, { id });
    this.toEntity.set(id, e); this.toNet.set(entityIndex(e), id); this.generation++;
    return id;
  }
  /** Registers a NetId that was added directly (not via assign); reassigns if it collides. */
  adopt(e: Entity): number {
    const id = this.world.getField(e, NetId, "id")!;
    const owner = this.toEntity.get(id);
    if (owner === e) return id;
    if ((owner !== undefined && this.world.isAlive(owner)) || id === 0) { this.world.remove(e, NetId); return this.assign(e); }
    this.toEntity.set(id, e); this.toNet.set(entityIndex(e), id); this.generation++;
    if (id >= this.next) this.next = id + 1;
    return id;
  }
  entityOf(netId: number): Entity | undefined { return this.toEntity.get(netId); }
  netIdOf(e: Entity): number | undefined { const id = this.toNet.get(entityIndex(e)); return id !== undefined && this.toEntity.get(id) === e ? id : undefined; }
  get size(): number { return this.toEntity.size; }
  private release(e: Entity): void {
    const id = this.toNet.get(entityIndex(e));
    if (id !== undefined && this.toEntity.get(id) === e) { this.toEntity.delete(id); this.toNet.delete(entityIndex(e)); this.generation++; }
  }
}

/** Who receives a networked component. A function scope is a "viewers" hook (e.g. open containers); the owner always passes. */
export type ReplicationScope = "all" | "owner" | "none" | "party" | "clan" | ((world: World, entity: Entity, clientId: number) => boolean);
export type EventScope = "all" | { owner: number } | { clients: readonly number[] } | { nearby: { x: number; y: number } }
  /** Members (online) of a group id / of the party or clan of an entity's Owner. Needs a GroupScopeResolver (GroupReplicator). */
  | { group: number } | { groupOf: Entity; kind: "party" | "clan" };
/** Membership queries for group scopes; implemented by GroupReplicator over core's GroupRegistry. */
export interface GroupScopeResolver {
  share(clientA: number, clientB: number, kind: "party" | "clan"): boolean;
  groupOf(clientId: number, kind: "party" | "clan"): number | undefined;
  clientsOfGroup(group: number): number[];
}

export interface ClientSession {
  readonly clientId: number;
  readonly token: Uint8Array;
  conn: ConnId | undefined;
  /** Newest snapshot tick the client has decoded (delta baseline), -1 = none. */
  lastAckTick: number;
  lastReceivedSeq: number;
  lastProcessedSeq: number;
  /** Highest input seq whose edge record has been taken (edges are exactly-once per seq). */
  lastEdgeSeq: number;
  /** Edges of seqs whose input never arrived (slid out of the redundancy window) or was dropped: OR'd into the next applied input. */
  pendingEdges: number;
  /** Client's interpolation tick from its last input packet (for lag compensation), -1 = unknown. */
  lastViewTick: number;
  readonly inputQueue: InputCmd[];
  lastSnapshotBytes: number;
  fullSnapshots: number;
  stats: { commands: number; droppedCommands: number; rateLimited: number; /** ADR-898: CUMULATIVE deferral-events since session start (never reset; ~59.6/tick in the phone incident) — not a queue depth. See deferredLastTick/deferredDistinct/oldestDeferredAgeTicks for the live backlog. */ deferred: number; /** ADR-898: entities budget-deferred in the most recent replicate tick. */ deferredLastTick: number; /** ADR-898: distinct entities currently outstanding-deferred (firstDeferred set). */ deferredDistinct: number; /** ADR-898: age in ticks of the oldest outstanding deferral (0 when none). */ oldestDeferredAgeTicks: number; bytesSent: number; lateEdges: number; throttled: number; /** ADR-896: inputs shed from the over-full queue (diag) */ inputDrops: number; /** ADR-897: extra inputs consumed by catch-up multi-consume (diag) */ inputCatchUp: number; /** entity-records kept alive by AOI leave hysteresis (interestLinger) */ lingered: number };
  /** Smoothed round-trip time in ms from transport-level ping/pong (-1 until measured). */
  rttMs: number;
  /** Session was created from a stored token via `resumeToken` (e.g. after a server restart). */
  resumed: boolean;
}
interface SessionState extends ClientSession {
  static: StaticSession;
  /** ADR-547: entry-burst state — first tick the burst no longer applies, and static bytes sent while bursting. */
  staticBurstUntilTick: number;
  staticBurstBytes: number;
  /** Per-client distantThrottle override (setDistantThrottle); null = explicitly off. */
  throttle?: { nearTiles: number; interval: number } | null;
  views: Map<number, WorldState>;
  /** Per netId: tick+1 it was last sent at (0 = never). Grown on demand. */
  lastSent: Int32Array;
  /** ADR-898: per netId: tick+1 it was FIRST budget-deferred at (0 = not outstanding). Lazy:
   *  allocated empty, grown on first deferral. Prioritize staleness uses min(lastSent,
   *  firstDeferred) so a never-sent entity's priority ages instead of staying stale=1 forever
   *  (the starvation bug: far spawns deferred indefinitely under near churn). Cleared on
   *  send / despawn / baseline-revert. */
  firstDeferred: Int32Array;
  /** ADR: entity-level AOI leave hysteresis: netId -> tick until which an entity that dropped out of the AOI chunks keeps replicating. */
  linger: Map<number, number>;
  buckets: Map<number, TokenBucket>;
  commands: { def: MessageDefBase; payload: Record<string, number> }[];
  events: { reliable: boolean; def: MessageDefBase; payload: Record<string, number> }[];
  pingAt: number; pingNonce: number; lastPingSent?: number;
  /** In-process direct client (setDirect): no snapshots / statics / events / pings; entity refs checked against its AOI. */
  direct?: boolean;
}

export type AnomalyKind = "rateLimited" | "unknownCommand" | "malformed" | "inputFlood" | "badEntityRef" | "commandRejected" | "chatRateLimited" | "speed" | "teleport" | (string & {});
/** ADR-897: per-session input queue flood bound (~2 s at 20 Hz; was 8 = the rubberband shed). */
export const INPUT_QUEUE_MAX = 40;
/** ADR-897: backlog above this many queued inputs triggers catch-up multi-consume. */
export const INPUT_CATCHUP_THRESHOLD = 8;
/** ADR-897: most inputs applied in one tick while catching up (normal path: exactly 1). */
export const INPUT_CATCHUP_MAX_PER_TICK = 4;
/** ADR-898: bound on the cross-tick encoded-record cache (~2x a full AOI of records). */
export const ENC_CACHE_MAX_ENTRIES = 4096;

export type ApplyInput = (world: World, entity: Entity, cmd: InputCmd | null, clientId: number) => void;
export type CommandHandler<S extends core.Schema = core.Schema> = (session: ClientSession, payload: Payload<S>, world: World) => void;

export interface NetServerOptions {
  world: World;
  transport: ServerTransport;
  tickHz?: number;
  /** Per-client sent-view history used as delta baselines (default 32 ticks). Older acks get a full snapshot. */
  historySize?: number;
  maxInputQueue?: number;
  maxClients?: number;
  /** Human-readable detail sent with a ServerFull reject (e.g. "host cap 6 players (mobile host)"). */
  serverFullDetail?: string;
  applyInput?: ApplyInput;
  onClientJoin?: (session: ClientSession, world: World) => void;
  onClientLeave?: (session: ClientSession, world: World) => void;
  randomToken?: () => Uint8Array;
  /** Client->server commands and server->client events; same ordered lists on both peers. */
  commands?: readonly MessageDefBase[];
  events?: readonly MessageDefBase[];
  /** Extra handshake hashes (e.g. { assets: hash }). "schema" and "netdefs" are always checked. */
  hashes?: NamedHashes;
  /**
   * Hashes checked only when the client's Hello carries the name (ADR-245: { cosmetics }): a client shipping that
   * content must match (else RejectReason.HashMismatch, detail = name); one without it (Canvas2D debug view with no art
   * pack, dev load-test bots) is still let in.
   */
  hashesIfSent?: NamedHashes;
  /** Chunk area-of-interest; false = every entity is relevant to every client. */
  interest?: InterestOptions | false;
  /**
   * Entity-level AOI leave hysteresis (characters must not pop at the AOI edge). An entity the client already holds
   * that drops out of its relevant chunks keeps replicating while it is within `leaveChunks` extra chunks beyond the
   * chunk leave radius (radius + hysteresis) of any viewpoint, or for `minTicks` after it left (default: 1 chunk,
   * 2 s at tickHz). Despawns therefore happen only well outside view; `false` = despawn on chunk leave (old behaviour).
   */
  interestLinger?: { leaveChunks?: number; minTicks?: number } | false;
  /**
   * Per-client AOI radius bonus (setViewRadiusBonus): `max` chunks cap (default 2); a lowered bonus only takes
   * effect after it stayed lower for `holdTicks` (default 60) so stepping off a tower briefly doesn't thrash chunks.
   */
  viewBonus?: { max?: number; holdTicks?: number };
  /**
   * Entity fields in client commands (MessageDef.entityFields) arrive as NetIds. "aoi" (default): the target must be
   * alive AND currently held by that client (in a retained snapshot view, or in a static chunk it has) — unknown, stale
   * (despawned / reused) or out-of-AOI targets drop the command with a "badEntityRef" anomaly. "alive": any live entity.
   */
  entityRefs?: "aoi" | "alive";
  /** Soft per-client snapshot budget in bytes (default 16 KiB). Owned/global entities and despawns always go. */
  budgetBytes?: number;
  /**
   * Distance throttle for changed non-owned entities: beyond `nearTiles` of every one of the client's owned entities,
   * a delta update (never a spawn) is sent at most every `interval` ticks; skipped ticks keep the client's baseline
   * and the interpolation buffer bridges the gap. Targets fast movers (vehicles) that change every tick far away.
   */
  distantThrottle?: { nearTiles: number; interval: number };
  /** Per-client bytes per tick for streaming static chunks on entry (default 8 KiB); static change batches are not budgeted. */
  staticBudgetBytes?: number;
  /**
   * ADR-547: entry burst for the static channel. For the first `ticks` after a client connects
   * (default 100 ticks = 5 s at 20 Hz), static chunks stream at `bytes` per tick (default 4x the
   * steady staticBudgetBytes) until `totalBytes` have been sent under burst (default 512 KiB);
   * then the steady 8 KiB/tick budget applies again. The burst never throttles below the steady
   * budget: once less than one steady tick is left under `totalBytes`, the burst ends. The snapshot budget (budgetBytes, 16 KiB)
   * is untouched — the burst only changes the budget passed to the static channel, and the
   * budget only constrains stream parts (deltas/hits/leaves are unbudgeted either way). All
   * three bounds apply together: whichever trips first ends the burst. `false` (or ticks 0)
   * disables the burst: the steady budget applies from the first tick. A resumed session
   * (reconnect) gets a fresh burst window, since it re-streams its AOI.
   */
  entryStaticBurst?: { bytes?: number; ticks?: number; totalBytes?: number } | false;
  /**
   * A client presented a token this server does not know (e.g. stored before a restart). Return true to accept it:
   * a new session is created with that same token (session.resumed = true) and onClientJoin runs. Default: reject (BadToken).
   */
  resumeToken?: (token: Uint8Array, world: World) => boolean;
  /** Forward core CommandHandlers rejections (core.CommandRejected) to the issuing client (default true). */
  forwardCoreRejections?: boolean;
  /** Ping interval in ms for RTT measurement (default 1000; 0 disables). */
  pingIntervalMs?: number;
  /** Lag-compensation window in ticks (default tickHz = 1 s). */
  positionHistoryTicks?: number;
  /**
   * ADR-500: entities whose NetId assignment is deferred to the end of the replication pass, after every
   * other entity lacking one — they still take ordinary low-range ids, but they never sit ahead of a
   * pre-existing entity in the assignment order. The gameplay layer passes its sunken-cache predicate
   * here: a cache created during worldgen interleaved with resource nodes would otherwise shift every
   * subsequently created node's NetId, and the gather yield stream is seeded by NetId, so one new entity
   * type silently re-rolls every node's yields and can flip a deterministic canary like ADR-252. The
   * initial world's chunks all load before the first replication, so deferring caches within that pass
   * keeps every initial node's NetId identical to a world without caches. Default (unset) = no deferral.
   */
  deferNetId?: (world: World, e: Entity) => boolean;
}

function defaultToken(): Uint8Array {
  const c = (globalThis as unknown as { crypto?: { getRandomValues(a: Uint8Array): Uint8Array } }).crypto;
  if (!c) throw new Error("no crypto.getRandomValues; pass randomToken");
  return c.getRandomValues(new Uint8Array(TOKEN_BYTES));
}

/**
 * Authoritative server: handshake + sessions, commands and inputs (input phase), netId assignment,
 * chunk AOI, scoped per-client delta snapshots with a byte budget, and tick-stamped events (network phase).
 */
export class NetServer {
  readonly world: World;
  readonly netIds: NetIdRegistry;
  readonly schema: NetSchema;
  readonly commands: MessageRegistry;
  readonly events: MessageRegistry;
  readonly positions: PositionHistory;
  readonly interest: NetInterest | undefined;
  readonly sessions = new Map<number, ClientSession>();
  private byConn = new Map<ConnId, SessionState>();
  private byToken = new Map<string, SessionState>();
  private prevState: WorldState | undefined;
  private nextClientId = 1;
  private scopes = new Map<number, ReplicationScope>(); // comp index -> scope (absent = all)
  private ownerScoped = new Set<number>();
  private viewerScoped = new Map<number, (world: World, entity: Entity, clientId: number) => boolean>();
  private excluded = new Set<number>();
  private pubCache = new WeakMap<EntityState, EntityState>();
  /** ADR-900: cached "carries a viewer-scoped component" per immutable EntityState (filterFor
   *  probed every viewer-scoped ci on every consider). Cleared with pubCache on scope changes. */
  private viewerCache = new WeakMap<EntityState, boolean>();
  private globals = new Set<Entity>();
  private groupResolver: GroupScopeResolver | undefined;
  private rawHandlers = new Map<number, (s: ClientSession, r: BitReader) => void>();
  private tickHooks: ((tick: number) => void)[] = [];
  private anomalyHandlers: ((s: ClientSession, kind: AnomalyKind, detail: string) => void)[] = [];
  private ownedCache = new Map<number, Entity[]>();
  /** ADR-369: per-client cached relevant netIds, in the same order the chunk walk produces them. Rebuilt only when that client's AOI set changes (see replicate); keyed by netIds.generation so a netId gained while still inside the AOI forces a rebuild. */
  private relevantNetIds = new Map<number, { ids: number[]; gen: number }>();
  /** ADR-795: per-chunk netId lists, memoised across ticks. Until now the chunk walk in replicate()
   *  rebuilt every AOI chunk's list from scratch on every rebuild — and a moving player defeats the
   *  ADR-369 per-client cache almost every tick, so the walk (entitiesIn + netIdOf per entity) ran at
   *  full AOI size nearly every tick. A chunk's list is now re-walked only when membership changed in
   *  it (membership.onMove marks the chunk stale, drained at the next replicate) or when
   *  netIds.generation moved (a netId gained/lost anywhere can change any chunk's list — the same
   *  assumption the ADR-369 cache already makes). Lists are never mutated after their walk, so sharing
   *  one array across ticks and clients is safe, and for unchanged membership a fresh walk would
   *  produce exactly this list (same set, same iteration order): a pure memoisation. */
  private chunkNetIds = new Map<string, number[]>();
  private chunkNetIdsGen = -1;
  private chunkNetIdsStale = new Set<string>();
  private extraViews = new Map<number, readonly Viewpoint[]>();
  private staticCis = new Set<number>();
  private statics: StaticServer | undefined;
  private handlers = new Map<MessageDefBase, CommandHandler[]>();
  private ownerCi: number | undefined;
  readonly tickHz: number; readonly historySize: number; readonly budgetBytes: number; readonly staticBudgetBytes: number;
  /** ADR-547: resolved entry-burst tunables — per-tick burst budget, window in ticks, total burst-byte cap. */
  readonly entryBurstBytes: number; readonly entryBurstTicks: number; readonly entryBurstTotalBytes: number;
  /** Timings of the last network phase, for benchmarks. */
  private posX = new Float64Array(0);
  private curArr: (EntityState | undefined)[] = [];
  private stamp = new Int32Array(0);
  private stampSeq = 0;
  private posY = new Float64Array(0);
  /** ADR-834: incremental mirror of prevState (updated from capChanged/capDeleted + Transform changes). */
  private curSeeded = false;
  private curMaxId = 0;
  private lastStaticSize = 0;
  private globalsVersion = 0;
  /** ADR-898: encoded-record cache surviving across ticks, keyed by (current state, baseline
   *  state) identity — states are immutable/shared, so identity == equality and a hit is
   *  byte-identical. Ack-lag re-encode was the cost: with the baseline stuck, every deferred
   *  entity re-encoded against the same baseline every tick. Bounded: cleared whole when it
   *  exceeds ENC_CACHE_MAX entries (checked at replicate start; ~2x AOI) and on scope/class
   *  changes. Not cleared on ack advance: a deferred entity's baseline identity survives ack
   *  advances (its view entry keeps the old state), so clearing then would kill exactly the
   *  hits that matter; entries whose baseline moved simply stop being looked up. */
  private encCache = new Map<EntityState, Map<EntityState | typeof NO_BASE, EncodedRecord | null>>();
  private encCacheEntries = 0;
  private cachedGlobals: number[] = [];
  private cachedGlobalsNsMem = -1;
  private cachedGlobalsTfMem = -1;
  private cachedGlobalsVer = -1;
  private cachedGlobalsNetGen = -1;
  /**
   * ADR-375: per-tick scratch reused across clients and ticks so replicate() stops allocating per client
   * per tick. All of these are fully rewritten (or length-reset then filled) on every use and never retained
   * past the client iteration / prioritize() call that uses them; replicate() is single-threaded and
   * synchronous, so sharing them is safe.
   */
  private replMust: number[] = [];
  private replMustEs: EntityState[] = [];
  private replRest: number[] = [];
  private replRestEs: EntityState[] = [];
  /** ADR-500: per-tick scratch for deferNetId entities (see replicate): length-reset, then assigned after the pass. */
  private deferredNetIds: Entity[] = [];
  /** ADR-734: captureState delta out-arrays (reset per replicate; filled by captureState). */
  private capChanged: number[] = [];
  private capDeleted: number[] = [];
  /** ADR-734: per-client scratch for despawns collected by the fused linger pass. */
  private replDespawns: number[] = [];
  private readonly capDelta = { changed: this.capChanged, deleted: this.capDeleted };
  private prioScore = new Float64Array(0);
  private prioSorted = new Float64Array(0);
  /** Reused prioritize() output: only the first `ids.length` entries are valid; the buffer is overwritten on the next call. */
  private prioOrder: number[] = [];
  private prioHead: number[] = [];
  private prioTail: number[] = [];
  private prioCx: number[] = [];
  private prioCy: number[] = [];
  private prioTmpIds: number[] = [];
  private prioTmpEs: EntityState[] = [];
  readonly perf = { captureMs: 0, sendMs: 0, encoded: 0, shared: 0, relevantHits: 0, relevantBuilds: 0 };
  private readonly opts: NetServerOptions;

  constructor(opts: NetServerOptions) {
    this.opts = opts; this.world = opts.world;
    this.tickHz = opts.tickHz ?? 20; this.historySize = opts.historySize ?? 120; this.budgetBytes = opts.budgetBytes ?? 16 * 1024; this.staticBudgetBytes = opts.staticBudgetBytes ?? 8 * 1024;
    // ADR-547: burst 4x the steady static budget (32 KiB/tick at the 8 KiB default) for the first
    // 100 ticks (5 s at 20 Hz), capped at 512 KiB of burst bytes total. `false` / ticks 0 disables it.
    const burst = opts.entryStaticBurst;
    this.entryBurstBytes = burst === false ? 0 : (burst?.bytes ?? this.staticBudgetBytes * 4);
    this.entryBurstTicks = burst === false ? 0 : (burst?.ticks ?? 100);
    this.entryBurstTotalBytes = burst === false ? 0 : (burst?.totalBytes ?? 512 * 1024);
    this.schema = new NetSchema(this.world);
    this.ownerCi = this.schema.indexOf(Owner, this.world);
    this.netIds = new NetIdRegistry(this.world);
    registerNetIds(this.world, this.netIds);
    this.commands = new MessageRegistry(opts.commands);
    this.events = new MessageRegistry(opts.events);
    this.positions = new PositionHistory(this.world, opts.positionHistoryTicks ?? this.tickHz);
    if (opts.interest !== false) this.interest = new NetInterest(this.world, opts.interest ?? {});
    // ADR-795: membership changes mark the affected chunks' memoised netId lists stale (see chunkNetIds).
    if (this.interest) this.interest.membership.onMove = (_e, from, to) => { if (from !== undefined) this.chunkNetIdsStale.add(from); if (to !== undefined) this.chunkNetIdsStale.add(to); };
    const t = opts.transport;
    t.onMessage((c, b) => this.onMessage(c, b));
    t.onDisconnect((c) => this.onDisconnect(c));
    if (opts.forwardCoreRejections !== false) this.world.events.on(CommandRejected, (r) => this.rejectCommand(r.clientId, r.type, 0, r.reason, { seq: r.seq, core: true }));
    this.world.addSystem("input", "net.server.applyInputs", (w, dt) => this.inputPhase(w, dt));
    this.world.addSystem("network", "net.server.replicate", (w) => this.replicate(w));
  }

  /** Handshake hashes the client must match. */
  get requiredHashes(): NamedHashes {
    return { ...this.opts.hashes, schema: this.world.getSchemaHash(), netdefs: this.events.hash(this.commands.hash()) };
  }
  /** requiredHashes + hashesIfSent: what an in-process client (DirectTransport) sends. */
  get offeredHashes(): NamedHashes { return { ...this.opts.hashesIfSent, ...this.requiredHashes }; }
  sessionByConn(conn: ConnId): ClientSession | undefined { return this.byConn.get(conn); }

  // ---------------- scope / relevancy API ----------------
  /** Replication scope for a networked component (net-side registry; core ComponentDef has no custom fields). */
  setScope(def: ComponentDef, scope: ReplicationScope): this {
    const ci = this.schema.indexOf(def, this.world);
    if (ci === undefined) throw new Error(`${def.name} is not a replicated component`);
    if (def === Owner && scope !== "all") throw new Error("Owner must replicate to all");
    this.scopes.set(ci, scope); this.ownerScoped.delete(ci); this.viewerScoped.delete(ci); this.excluded.delete(ci);
    if (scope === "owner") this.ownerScoped.add(ci);
    else if (scope === "none") this.excluded.add(ci);
    else if (typeof scope === "function") this.viewerScoped.set(ci, scope);
    else if (scope === "party" || scope === "clan") {
      // visible to the owner and to members of the owner's party/clan
      this.viewerScoped.set(ci, (world, e, clientId) => {
        const owner = world.getField(e, Owner, "clientId"); const r = this.groupResolver;
        return owner !== undefined && owner !== 0 && !!r && r.share(owner, clientId, scope);
      });
    }
    this.pubCache = new WeakMap(); this.viewerCache = new WeakMap(); this.prevState = undefined; this.encCache.clear(); this.encCacheEntries = 0;
    return this;
  }
  getScope(def: ComponentDef): ReplicationScope { const ci = this.schema.indexOf(def, this.world); return (ci !== undefined && this.scopes.get(ci)) || "all"; }
  // ---------------- extension points (groups, chat, anti-cheat modules) ----------------
  /** Install the membership resolver used by "party"/"clan" scopes (GroupReplicator does this). */
  setGroupResolver(r: GroupScopeResolver | undefined): void { this.groupResolver = r; this.pubCache = new WeakMap(); this.viewerCache = new WeakMap(); this.encCache.clear(); this.encCacheEntries = 0; }
  get groups(): GroupScopeResolver | undefined { return this.groupResolver; }
  /** Handle a client->server message type (module-defined, see MsgType). Throwing counts as a malformed-message anomaly. */
  onRawMessage(type: number, fn: (session: ClientSession, r: BitReader) => void): void { this.rawHandlers.set(type, fn); }
  /** Send raw bytes to a connected client. Returns false if not connected. */
  sendRaw(clientId: number, bytes: Uint8Array, channel: "reliable" | "unreliable"): boolean {
    const s = this.sessions.get(clientId); if (!s?.conn) return false;
    this.opts.transport.send(s.conn, bytes, channel); s.stats.bytesSent += bytes.length; return true;
  }
  /**
   * Called once per network phase, BEFORE NetId assignment and snapshot capture: component writes (and entities
   * created) here replicate in this tick's snapshot. This is the supported late write phase for net modules and
   * gameplay; raw messages sent here go out ahead of this tick's snapshot (channels are not mutually ordered anyway).
   */
  onTick(fn: (tick: number) => void): void { this.tickHooks.push(fn); }
  /** Anti-cheat feed: rate-limited/unknown/malformed commands, input floods, rejections, module reports. */
  onAnomaly(fn: (s: ClientSession, kind: AnomalyKind, detail: string) => void): void { this.anomalyHandlers.push(fn); }
  /** Report an anomaly for a session (modules and gameplay can call this too). */
  anomaly(s: ClientSession, kind: AnomalyKind, detail = ""): void { for (const f of this.anomalyHandlers) f(s, kind, detail); }
  /** Entities owned by a client (Owner.clientId), as of the last input phase. */
  ownedEntities(clientId: number): readonly Entity[] { return this.ownedCache.get(clientId) ?? []; }
  /** Disconnect a client and forget its session (token no longer resumable). Safe inside onClientLeave. */
  kick(clientId: number): void { this.removeSession(clientId); }
  /** Connected sessions. */
  connected(): IterableIterator<ClientSession> { return this.byConn.values(); }
  /**
   * Tell a client its command was rejected: `reason` numeric code (0 = see detail), `detail` UTF-8 text, `seq` the
   * command's sequence if known. Core CommandHandlers rejections (core.CommandRejected) are forwarded automatically
   * with source "core", the core command type id, reason 0 and detail = core reason string.
   */
  rejectCommand(clientId: number, command: MessageDefBase | number, reason: number, detail = "", opts: { seq?: number; core?: boolean } = {}): void {
    const s = this.sessions.get(clientId); if (!s) return;
    const id = typeof command === "number" ? command : this.commands.id(command);
    const w = new BitWriter(); writeHeader(w, MsgType.CommandRejected); w.writeBool(!!opts.core); w.writeVarUint(id); w.writeVarUint(opts.seq === undefined ? 0 : opts.seq + 1);
    w.writeVarUint(reason); writeUtf8(w, detail);
    this.sendRaw(clientId, w.finish(), "reliable");
    this.anomaly(s, "commandRejected", `${id}:${reason}:${detail}`);
  }

  /**
   * Replication class of a networked component. "static": entities having any static-class component (and a
   * Transform) replicate ALL their replicated components over the static channel (per-chunk streaming on entry,
   * versioned chunk cache, reliable per-tick change batches) instead of snapshots. Scopes do not apply to them.
   * Set before clients join; default "dynamic".
   */
  setReplicationClass(def: ComponentDef, cls: ReplicationClass): this {
    const ci = this.schema.indexOf(def, this.world);
    if (ci === undefined) throw new Error(`${def.name} is not a replicated component`);
    if (def === Transform || def === Owner) throw new Error(`${def.name} cannot define a replication class`);
    if (cls === "static") this.staticCis.add(ci); else this.staticCis.delete(ci);
    this.statics = this.staticCis.size ? new StaticServer(this.schema, this.staticCis, this.schema.indexOf(Transform, this.world)) : undefined;
    this.encCache.clear(); this.encCacheEntries = 0;
    for (const s of this.sessions.values() as IterableIterator<SessionState>) s.static = new StaticSession();
    return this;
  }
  getReplicationClass(def: ComponentDef): ReplicationClass { const ci = this.schema.indexOf(def, this.world); return ci !== undefined && this.staticCis.has(ci) ? "static" : "dynamic"; }
  /** Static-channel state, for stats/tests. */
  get staticReplication(): StaticServer | undefined { return this.statics; }
  /** ADR-547: this client's entry-burst state (undefined = unknown client). `bursting` is whether the next replicate would stream at the burst budget. */
  entryBurst(clientId: number): { bursting: boolean; untilTick: number; bytes: number } | undefined {
    const s = this.sessions.get(clientId) as SessionState | undefined; if (!s) return undefined;
    return { bursting: this.world.tick < s.staticBurstUntilTick && this.entryBurstTotalBytes - s.staticBurstBytes >= this.staticBudgetBytes, untilTick: s.staticBurstUntilTick, bytes: s.staticBurstBytes };
  }
  staticStats(clientId: number): { bytes: number; streamedChunks: number; hits: number; streaming: number } | undefined {
    const s = this.sessions.get(clientId) as SessionState | undefined; if (!s) return undefined;
    return { bytes: s.static.bytes, streamedChunks: s.static.streamedChunks, hits: s.static.hits, streaming: s.static.streams.size };
  }
  /**
   * Extra AOI viewpoints for a client (e.g. a spectator camera, a remote-viewed turret), unioned with its owned
   * entities' positions. Pass [] to clear. `r` = chunk radius (default the grid radius).
   */
  private lastViews = new Map<number, readonly Viewpoint[]>();
  /** Chunks in the client's AOI as of the last send (undefined = interest disabled: everything is relevant). */
  relevantChunks(clientId: number): ReadonlySet<string> | undefined { return this.interest ? (this.interest.grid.get(clientId)?.chunks ?? NO_CHUNKS) : undefined; }
  /** The client's AOI viewpoints (owned entities + extra) as of the last send; for closest-first ordering. */
  viewpointsOf(clientId: number): readonly Viewpoint[] { return this.lastViews.get(clientId) ?? []; }
  private viewBonus = new Map<number, { target: number; eff: number; lowFor: number }>();
  /**
   * Extra AOI chunk radius for a client (watchtower, spyglass), added to every one of its viewpoints. Capped
   * server-side at viewBonus.max; raising applies on the next send, lowering after viewBonus.holdTicks. 0 clears.
   * Returns the capped target.
   */
  /**
   * Per-client distantThrottle override (ADR-105), e.g. headless virtual players that only perceive ~20 tiles: changed
   * entities beyond `nearTiles` of the client's owned entities get deltas every `interval` ticks. null = off for this
   * client, undefined = back to the server-wide option. Returns false for an unknown client.
   */
  setDistantThrottle(clientId: number, thr: { nearTiles: number; interval: number } | null | undefined): boolean {
    const s = this.sessions.get(clientId) as SessionState | undefined; if (!s) return false;
    if (thr === undefined) delete s.throttle; else s.throttle = thr; return true;
  }
  /**
   * Mark a session as an in-process direct client (ADR-105): it reads the authoritative world itself, so the server
   * skips its snapshot encode, static chunk stream, events and pings. Inputs, commands and raw messages still arrive
   * through onMessage (same decoding, rate limits and handlers). Entity refs in its commands must be alive and inside
   * its interest AOI (or global), instead of "in a snapshot it holds". Returns false for an unknown client.
   */
  setDirect(clientId: number, direct = true): boolean {
    const s = this.sessions.get(clientId) as SessionState | undefined; if (!s) return false;
    if (direct) s.direct = true; else delete s.direct; if (direct) { s.views.clear(); s.events.length = 0; } this.relevantNetIds.delete(clientId); return true;
  }
  /** Only network players occupy join slots. Direct clients are trusted in-process AI, never a wire flag. */
  private playerSlotCount(): number {
    let count = 0; for (const s of this.sessions.values()) if (!this.isDirect(s.clientId)) count++; return count;
  }
  isDirect(clientId: number): boolean { return (this.sessions.get(clientId) as SessionState | undefined)?.direct === true; }
  setViewRadiusBonus(clientId: number, chunks: number): number {
    const max = Math.max(0, Math.floor(this.opts.viewBonus?.max ?? 2));
    const target = Math.min(max, Math.max(0, Math.floor(Number.isFinite(chunks) ? chunks : 0)));
    const b = this.viewBonus.get(clientId);
    if (b) { b.target = target; if (target >= b.eff) { b.eff = target; b.lowFor = 0; } }
    else if (target) this.viewBonus.set(clientId, { target, eff: target, lowFor: 0 });
    return target;
  }
  /** The bonus currently applied to the client's AOI (after hysteresis). */
  viewRadiusBonus(clientId: number): number { return this.viewBonus.get(clientId)?.eff ?? 0; }
  private effectiveBonus(clientId: number): number {
    const b = this.viewBonus.get(clientId); if (!b) return 0;
    if (b.target < b.eff && ++b.lowFor >= (this.opts.viewBonus?.holdTicks ?? 60)) { b.eff = b.target; b.lowFor = 0; }
    if (!b.eff && !b.target) this.viewBonus.delete(clientId);
    return b.eff;
  }
  setViewpoints(clientId: number, views: readonly Viewpoint[]): void { if (views.length) this.extraViews.set(clientId, views); else this.extraViews.delete(clientId); }
  /** Always replicate this entity to every client regardless of AOI (entities without Transform are global automatically). */
  setGlobal(e: Entity, global = true): void {
    // ADR-898: bump only on an actual change. The map-marker hook calls this per marker per
    // tick; the unconditional bump forced a full NetId scan to rebuild cachedGlobals every tick.
    if (global) { if (!this.globals.has(e)) { this.globals.add(e); this.globalsVersion++; } }
    else if (this.globals.delete(e)) this.globalsVersion++;
  }

  // ---------------- commands & events API ----------------
  onCommand<S extends core.Schema>(def: MessageDef<S>, handler: CommandHandler<S>): () => void {
    this.commands.id(def as unknown as MessageDefBase);
    const d = def as unknown as MessageDefBase; const l = this.handlers.get(d) ?? []; l.push(handler as unknown as CommandHandler); this.handlers.set(d, l);
    return () => { const i = l.indexOf(handler as unknown as CommandHandler); if (i >= 0) l.splice(i, 1); };
  }
  /** Queue a tick-stamped event (entity fields = local entities; sent as NetIds). Flushed in this tick's network phase. */
  emitEvent<S extends core.Schema>(def: MessageDef<S>, payload: Payload<S>, opts: { reliable?: boolean; scope?: EventScope } = {}): void {
    const d = def as unknown as MessageDefBase; this.events.id(d);
    const p = { ...payload } as Record<string, number>; // entity fields are scalars; array fields pass through
    for (const f of d.entityFields) { const e = p[f]!; p[f] = e === NO_ENTITY ? 0 : this.netIds.netIdOf(e) ?? 0; }
    const scope = opts.scope ?? "all";
    const near = typeof scope === "object" && "nearby" in scope ? scope.nearby : undefined;
    let groupClients: Set<number> | undefined;
    if (typeof scope === "object" && ("group" in scope || "groupOf" in scope)) {
      const r = this.groupResolver; let gid: number | undefined;
      if ("group" in scope) gid = scope.group;
      else { const owner = this.world.isAlive(scope.groupOf) ? this.world.getField(scope.groupOf, Owner, "clientId") : undefined; gid = owner && r ? r.groupOf(owner, scope.kind) : undefined; }
      groupClients = new Set(gid !== undefined && r ? r.clientsOfGroup(gid) : []);
    }
    for (const s of this.byConn.values()) {
      if (typeof scope === "object") {
        if ("owner" in scope && s.clientId !== scope.owner) continue;
        if ("clients" in scope && !scope.clients.includes(s.clientId)) continue;
        if (groupClients && !groupClients.has(s.clientId)) continue;
        if (near && this.interest && !this.interest.covers(s.clientId, near.x, near.y)) continue;
      }
      if (s.direct) continue;
      s.events.push({ reliable: opts.reliable ?? true, def: d, payload: p });
    }
  }

  // ---------------- transport handling ----------------
  private reject(conn: ConnId, reason: RejectReason, detail = ""): void { this.opts.transport.send(conn, encodeReject(reason, detail), "reliable"); }

  private onMessage(conn: ConnId, bytes: Uint8Array): void {
    let r: BitReader; let h;
    try { r = new BitReader(bytes); h = readHeader(r); } catch { return; }
    if (h.version !== PROTOCOL_VERSION) { this.reject(conn, RejectReason.ProtocolMismatch, `v${PROTOCOL_VERSION}`); return; }
    try {
      if (h.type === MsgType.Hello) this.onHello(conn, r);
      else if (h.type === MsgType.Input) this.onInput(conn, r);
      else if (h.type === MsgType.Command) this.onCommandMsg(conn, r);
      else if (h.type === MsgType.Pong) this.onPong(conn, r);
      else if (this.rawHandlers.has(h.type)) { const s = this.byConn.get(conn); if (s) this.rawHandlers.get(h.type)!(s, r); }
      else if (h.type === MsgType.StaticCtl) { const s = this.byConn.get(conn); const kind = r.readBits(2); const key = readChunkKey(r); if (s && this.statics) this.statics.onCtl(s.static, kind, key); }
    } catch { const s = this.byConn.get(conn); if (s) this.anomaly(s, "malformed", `msg ${h.type}`); else this.reject(conn, RejectReason.Malformed); }
  }

  private onHello(conn: ConnId, r: BitReader): void {
    const hello = decodeHello(r);
    for (const [name, v] of Object.entries(this.requiredHashes)) {
      if (hello.hashes[name] !== v) { this.reject(conn, name === "schema" ? RejectReason.SchemaMismatch : RejectReason.HashMismatch, name); return; }
    }
    for (const [name, v] of Object.entries(this.opts.hashesIfSent ?? {})) {
      if (name in hello.hashes && hello.hashes[name] !== v) { this.reject(conn, RejectReason.HashMismatch, name); return; }
    }
    let s: SessionState | undefined;
    if (hello.token.some((b) => b !== 0)) {
      s = this.byToken.get(tokenKey(hello.token));
      if (!s && this.opts.resumeToken?.(hello.token, this.world)) {
        if (this.opts.maxClients !== undefined && this.playerSlotCount() >= this.opts.maxClients) { this.reject(conn, RejectReason.ServerFull, this.opts.serverFullDetail ?? ""); return; }
        s = this.newSession(conn, hello.token.slice(), true);
      } else {
        if (!s) { this.reject(conn, RejectReason.BadToken); return; }
        if (s.conn !== undefined) this.byConn.delete(s.conn);
        s.conn = conn; s.lastAckTick = -1; s.views.clear(); s.static = new StaticSession();
        s.firstDeferred.fill(0); s.linger.clear(); // ADR-899: resumed from no baseline (see onDisconnect)
        // ADR-547: a resumed session re-streams its AOI, so it gets a fresh burst window.
        s.staticBurstUntilTick = this.world.tick + this.entryBurstTicks; s.staticBurstBytes = 0;
      }
    } else {
      if (this.opts.maxClients !== undefined && this.playerSlotCount() >= this.opts.maxClients) { this.reject(conn, RejectReason.ServerFull, this.opts.serverFullDetail ?? ""); return; }
      s = this.newSession(conn, (this.opts.randomToken ?? defaultToken)(), false);
    }
    this.byConn.set(conn, s);
    this.opts.transport.send(conn, encodeWelcome({ clientId: s.clientId, token: s.token, tickHz: this.tickHz, serverTick: this.world.tick }), "reliable");
  }

  private newSession(conn: ConnId, token: Uint8Array, resumed: boolean): SessionState {
    const s: SessionState = {
      clientId: this.nextClientId++, token, conn, lastAckTick: -1, lastReceivedSeq: -1, lastProcessedSeq: -1, lastEdgeSeq: -1, pendingEdges: 0, lastViewTick: -1,
      inputQueue: [], lastSnapshotBytes: 0, fullSnapshots: 0, rttMs: -1, resumed,
      stats: { commands: 0, droppedCommands: 0, rateLimited: 0, deferred: 0, deferredLastTick: 0, deferredDistinct: 0, oldestDeferredAgeTicks: 0, bytesSent: 0, lateEdges: 0, throttled: 0, lingered: 0, inputDrops: 0, inputCatchUp: 0 },
      views: new Map(), lastSent: new Int32Array(256), firstDeferred: new Int32Array(0), linger: new Map(), static: new StaticSession(), buckets: new Map(), commands: [], events: [],
      pingAt: 0, pingNonce: 0,
      // ADR-547: fresh entry-burst window from the join tick.
      staticBurstUntilTick: this.world.tick + this.entryBurstTicks, staticBurstBytes: 0,
    };
    this.sessions.set(s.clientId, s); this.byToken.set(tokenKey(token), s);
    this.opts.onClientJoin?.(s, this.world);
    return s;
  }
  private clock(): number { return this.opts.transport.now ? this.opts.transport.now() : now(); }
  private onPong(conn: ConnId, r: BitReader): void {
    const s = this.byConn.get(conn); if (!s) return;
    const nonce = r.readBits(32); if (nonce !== s.pingNonce || !s.pingAt) return;
    const rtt = this.clock() - s.pingAt; s.pingAt = 0;
    s.rttMs = s.rttMs < 0 ? rtt : s.rttMs * 0.75 + rtt * 0.25;
  }
  private pings(): void {
    const iv = this.opts.pingIntervalMs ?? 1000; if (iv <= 0) return;
    const t = this.clock();
    for (const s of this.byConn.values()) {
      if (s.direct) continue;
      if (s.pingAt && t - s.pingAt < iv * 4) continue; // outstanding
      if (s.lastPingSent !== undefined && t - s.lastPingSent < iv) continue;
      s.pingNonce = (s.pingNonce + 1) >>> 0; s.pingAt = t; s.lastPingSent = t;
      const w = new BitWriter(); writeHeader(w, MsgType.Ping); w.writeBits(s.pingNonce, 32); w.writeBits(Math.min(65535, Math.max(0, Math.round(s.rttMs))), 16);
      this.opts.transport.send(s.conn!, w.finish(), "unreliable");
    }
  }
  private onInput(conn: ConnId, r: BitReader): void {
    const s = this.byConn.get(conn); if (!s) return;
    const m = decodeInput(r);
    if (m.ackTick !== NONE_U32 && m.ackTick > s.lastAckTick && m.ackTick <= this.world.tick) s.lastAckTick = m.ackTick;
    if (m.viewTick !== undefined && m.viewTick <= this.world.tick) s.lastViewTick = m.viewTick;
    for (const c of m.cmds) {
      if (c.seq <= s.lastReceivedSeq) continue;
      s.lastReceivedSeq = c.seq; delete c.edges; s.inputQueue.push(c);
    }
    // edge records: exactly once per seq (records arrive sorted; anything <= lastEdgeSeq was already taken)
    for (const e of m.edges ?? []) {
      if (e.seq <= s.lastEdgeSeq || e.seq > s.lastReceivedSeq) continue; // never ahead of the cmds it belongs to
      s.lastEdgeSeq = e.seq;
      const q = s.inputQueue.find((c) => c.seq === e.seq);
      if (q) q.edges = ((q.edges ?? 0) | e.edges) >>> 0;
      else { s.pendingEdges = (s.pendingEdges | e.edges) >>> 0; s.stats.lateEdges++; }
    }
    // ADR-897: the queue cap is a flood bound, not the rubberband mechanism. It used to sit at 8,
    // so any main-thread stall longer than ~0.4 s shed the oldest inputs and reconciliation
    // pulled the player back by the dropped displacement. The cap now holds ~2 s of inputs
    // (40 at 20 Hz) and inputPhase multi-consumes the backlog (see INPUT_CATCHUP_*), conserving
    // displacement exactly; shedding past the cap still preserves edge pulses and counts drops.
    const max = this.opts.maxInputQueue ?? INPUT_QUEUE_MAX;
    if (s.inputQueue.length > max) {
      this.anomaly(s, "inputFlood", `${s.inputQueue.length}`);
      const dropped = s.inputQueue.splice(0, s.inputQueue.length - max);
      s.stats.inputDrops += dropped.length; // ADR-896 diag counter
      for (const c of dropped) if (c.edges) s.pendingEdges = (s.pendingEdges | c.edges) >>> 0; // never lose a pulse
    }
  }

  private onCommandMsg(conn: ConnId, r: BitReader): void {
    const s = this.byConn.get(conn); if (!s) return;
    const id = r.readVarUint(); const vt = r.readVarUint() - 1;
    if (vt >= 0 && vt <= this.world.tick && vt > s.lastViewTick) s.lastViewTick = vt; // what the client saw when it issued this command
    const def = this.commands.get(id);
    if (!def) { s.stats.droppedCommands++; this.anomaly(s, "unknownCommand", `${id}`); return; }
    const payload = readPayload(r, def);
    let b = s.buckets.get(id); if (!b) { b = new TokenBucket(def.rate ?? DEFAULT_COMMAND_RATE); s.buckets.set(id, b); }
    if (!b.take()) { s.stats.rateLimited++; this.anomaly(s, "rateLimited", def.name); return; }
    s.commands.push({ def, payload });
  }

  private onDisconnect(conn: ConnId): void {
    const s = this.byConn.get(conn); if (!s) return;
    this.byConn.delete(conn); s.conn = undefined; s.views.clear(); s.events.length = 0; this.relevantNetIds.delete(s.clientId);
    s.stats.deferredLastTick = 0; s.stats.deferredDistinct = 0; s.stats.oldestDeferredAgeTicks = 0; // ADR-898: live backlog ends with the connection (cumulative deferred stays)
    s.firstDeferred.fill(0); s.linger.clear(); // ADR-899: a resumed session re-streams from no baseline — stale deferral stamps would age its first snapshots
    this.interest?.removeViewer(s.clientId);
    this.opts.onClientLeave?.(s, this.world);
  }

  removeSession(clientId: number): void {
    const s = this.sessions.get(clientId) as SessionState | undefined; if (!s) return;
    this.sessions.delete(clientId); this.byToken.delete(tokenKey(s.token)); this.interest?.removeViewer(clientId); this.extraViews.delete(clientId); this.viewBonus.delete(clientId); this.relevantNetIds.delete(clientId);
    if (s.conn !== undefined) { this.byConn.delete(s.conn); this.opts.transport.disconnect(s.conn); }
  }

  private ownedBy(w: World): Map<number, Entity[]> {
    const owned = new Map<number, Entity[]>();
    for (const e of w.query([Owner])) {
      const cid = w.getField(e, Owner, "clientId")!; if (cid === 0) continue;
      const l = owned.get(cid); if (l) l.push(e); else owned.set(cid, [e]);
    }
    return owned;
  }

  /** Whether `netId` is in what this client currently holds (any retained snapshot view, or a synced static chunk). */
  clientHolds(session: ClientSession, netId: number): boolean {
    const s = session as SessionState;
    if (s.direct) {
      const e = this.netIds.entityOf(netId); if (e === undefined || !this.world.isAlive(e)) return false;
      const t = this.world.get(e, Transform); if (!t || this.globals.has(e) || !this.interest) return true;
      return this.interest.covers(s.clientId, t.x, t.y);
    }
    for (const v of s.views.values()) if (v.has(netId)) return true;
    return this.statics?.knownTo(s.static, netId) ?? false;
  }

  // ---------------- input phase ----------------
  private inputPhase(w: World, dt: number): void {
    const owned = this.ownedBy(w); this.ownedCache = owned;
    for (const s of this.sessions.values() as IterableIterator<SessionState>) {
      for (const b of s.buckets.values()) b.refill(dt);
      const cmds = s.commands; s.commands = [];
      for (const c of cmds) {
        const p = { ...c.payload }; let ok = true;
        for (const f of c.def.entityFields) {
          const id = p[f]!; if (id === 0) { p[f] = NO_ENTITY; continue; }
          const e = this.netIds.entityOf(id);
          if (e === undefined || !w.isAlive(e) || (this.opts.entityRefs ?? "aoi") === "aoi" && !this.clientHolds(s, id)) { ok = false; break; }
          p[f] = e;
        }
        if (!ok) { s.stats.droppedCommands++; this.anomaly(s, "badEntityRef", c.def.name); continue; }
        s.stats.commands++;
        for (const h of this.handlers.get(c.def) ?? []) h(s, p, w);
      }
      // ADR-897: catch-up multi-consume. Normal path consumes exactly one input (no added lag).
      // When a stall burst left a backlog, consume up to INPUT_CATCHUP_MAX_PER_TICK inputs this
      // tick, each applied sequentially at the normal dt — total intended displacement, buttons,
      // aim and edges are conserved exactly (merging into one tick cannot: movement magnitude is
      // normalized, so a summed vector clamps at one tick of travel; raising the cap alone would
      // leave a permanent backlog = permanent input lag). Bounded by received seqs, so a client
      // cannot move faster than the inputs it actually sent; authoritative position simply
      // catches up to where prediction already is, shrinking the correction toward zero.
      let consumed = 0;
      for (;;) {
        const cmd = s.inputQueue.shift() ?? null;
        if (!cmd && consumed > 0) break; // backlog drained mid-tick: no synthetic stop input
        if (cmd) { s.lastProcessedSeq = cmd.seq; if (s.pendingEdges) { cmd.edges = ((cmd.edges ?? 0) | s.pendingEdges) >>> 0; s.pendingEdges = 0; } }
        if (this.opts.applyInput) for (const e of owned.get(s.clientId) ?? []) this.opts.applyInput(w, e, cmd, s.clientId);
        consumed++;
        if (!cmd || consumed >= INPUT_CATCHUP_MAX_PER_TICK || s.inputQueue.length <= INPUT_CATCHUP_THRESHOLD) break;
        s.stats.inputCatchUp++;
      }
    }
  }

  // ---------------- network phase ----------------
  /** Component view of `es` for `clientId` according to scopes. Returns shared objects whenever possible. */
  private filterFor(netEntity: Entity, es: EntityState, clientId: number): EntityState {
    if (!this.ownerScoped.size && !this.viewerScoped.size) return es;
    const owner = this.ownerCi !== undefined ? es.get(this.ownerCi)?.[0] : undefined;
    let hasViewer = this.viewerCache.get(es);
    if (hasViewer === undefined) {
      hasViewer = false;
      for (const ci of this.viewerScoped.keys()) if (es.has(ci)) { hasViewer = true; break; }
      this.viewerCache.set(es, hasViewer);
    }
    if (owner === clientId) return es; // owner sees owner- and viewer-scoped comps
    let pub = this.pubCache.get(es);
    if (!pub) {
      let restricted = hasViewer;
      if (!restricted) for (const ci of this.ownerScoped) if (es.has(ci)) { restricted = true; break; }
      if (!restricted) pub = es;
      else { const m = new Map(es); for (const ci of this.ownerScoped) m.delete(ci); for (const ci of this.viewerScoped.keys()) m.delete(ci); pub = m; }
      this.pubCache.set(es, pub);
    }
    if (!hasViewer) return pub;
    let m: Map<number, readonly number[]> | undefined;
    for (const [ci, fn] of this.viewerScoped) {
      const v = es.get(ci); if (!v || !fn(this.world, netEntity, clientId)) continue;
      m ??= new Map(pub); m.set(ci, v);
    }
    return m ?? pub;
  }

  private replicate(w: World): void {
    for (const f of this.tickHooks) f(w.tick); // before capture: hook writes must not be lost to the end-of-step bit clear
    const t0 = now();
    const ns = w.store(NetId);
    // Spread is deliberate here: adopt() can write the NetId store being iterated, so a snapshot preserves the old behaviour.
    for (const index of [...ns.changedIndices()]) { const e = ns.dense[ns.slot(index)]!; if (this.netIds.netIdOf(e) === undefined) this.netIds.adopt(e); }
    // ADR-369: iterate the generator directly (no per-store snapshot array); assign() only writes the NetId store, never `st`.
    // ADR-500: deferNetId entities (sunken caches) are collected and assigned after the pass, so they never
    // sit ahead of a pre-existing entity in the low-range assignment order. The initial world's chunks all
    // load before the first replication, so that pass gives every initial node its no-cache NetId.
    const deferred = this.deferredNetIds; deferred.length = 0;
    for (const st of this.schema.stores) for (const index of st.changedIndices()) {
      if (ns.has(index)) continue;
      const e = st.dense[st.slot(index)]!;
      if (this.opts.deferNetId?.(w, e)) deferred.push(e); else this.netIds.assign(e);
    }
    for (const e of deferred) if (!w.has(e, NetId)) this.netIds.assign(e);
    this.positions.record();
    this.capChanged.length = 0; this.capDeleted.length = 0;
    const cur = captureState(w, this.schema, this.prevState, this.excluded, this.capDelta);
    this.prevState = cur;
    const owned = this.ownedBy(w);
    const tf = w.store(Transform);
    // ADR-834: cache global entity netIds across ticks when membership & global flags are unchanged.
    if (this.cachedGlobalsNsMem !== ns.membership || this.cachedGlobalsTfMem !== tf.membership
      || this.cachedGlobalsVer !== this.globalsVersion || this.cachedGlobalsNetGen !== this.netIds.generation) {
      const g = this.cachedGlobals; g.length = 0;
      if (this.globals.size > 0 || tf.size !== ns.size) {
        for (let k = 0; k < ns.size; k++) { const e = ns.dense[k]!; if (!tf.has(entityIndex(e)) || this.globals.has(e)) g.push(ns.data.id[k]!); }
      }
      this.cachedGlobalsNsMem = ns.membership; this.cachedGlobalsTfMem = tf.membership;
      this.cachedGlobalsVer = this.globalsVersion; this.cachedGlobalsNetGen = this.netIds.generation;
    }
    const globals = this.cachedGlobals;
    const grid = this.interest;
    const viewsOf = new Map<number, readonly Viewpoint[]>(); this.lastViews = viewsOf;
    if (this.statics) this.statics.update(cur, this.capChanged, this.capDeleted);
    if (grid) {
      grid.sync();
      for (const s of this.byConn.values()) {
        const pos = (owned.get(s.clientId) ?? []).filter((e) => tf.has(entityIndex(e))).map((e) => ({ x: w.getField(e, Transform, "x")!, y: w.getField(e, Transform, "y")! }));
        const extra = this.extraViews.get(s.clientId);
        let vp: readonly Viewpoint[] = extra ? [...pos, ...extra] : pos;
        const bonus = this.effectiveBonus(s.clientId);
        if (bonus) vp = vp.map((v) => ({ x: v.x, y: v.y, r: (v.r ?? grid.grid.radius) + bonus }));
        viewsOf.set(s.clientId, vp);
        grid.setViewer(s.clientId, vp);
      }
      grid.update();
    }
    const t1 = now(); this.perf.captureMs = t1 - t0;
    const tick = w.tick;
    // ADR-369: one pass over cur (below) fills curArr and the per-tick positions; the old code walked cur.keys()
    // three times plus a full posX.fill(NaN). Every id in cur gets a posX/posY write in that pass, and every reader
    // of posX/posY only touches ids in cur (prioritize / distantThrottle) or ids guarded by curArr (linger),
    // so no fill is needed.
    // ADR-834: track maxId incrementally instead of scanning all 6,800+ cur.keys() every tick.
    const capChanged = this.capChanged, capDeleted = this.capDeleted;
    if (!this.curSeeded) {
      let maxId = 0; for (const id of cur.keys()) if (id > maxId) maxId = id;
      this.curMaxId = maxId;
    } else {
      for (let i = 0; i < capChanged.length; i++) { const id = capChanged[i]!; if (id > this.curMaxId) this.curMaxId = id; }
    }
    const maxId = this.curMaxId;
    if (this.posX.length <= maxId) {
      const nLen = maxId * 2 + 1;
      const nx = new Float64Array(nLen); nx.set(this.posX); this.posX = nx;
      const ny = new Float64Array(nLen); ny.set(this.posY); this.posY = ny;
    }
    if (this.curArr.length <= maxId) {
      const nLen = maxId * 2 + 1;
      const na = new Array<EntityState | undefined>(nLen);
      for (let i = 0; i < this.curArr.length; i++) na[i] = this.curArr[i];
      this.curArr = na;
      const nst = new Int32Array(nLen); nst.set(this.stamp); this.stamp = nst;
    }
    const scoped = this.ownerScoped.size > 0 || this.viewerScoped.size > 0;
    // ADR-795: netIds per chunk, memoised across ticks (see chunkNetIds): drain the membership
    // staleness marks gathered since the last replicate, or drop the whole memo when netIds were
    // re-assigned. The map is still shared by every client that sees a chunk this tick.
    if (grid) {
      if (this.chunkNetIdsGen !== this.netIds.generation) { this.chunkNetIds.clear(); this.chunkNetIdsGen = this.netIds.generation; this.chunkNetIdsStale.clear(); }
      else if (this.chunkNetIdsStale.size) { for (const k of this.chunkNetIdsStale) this.chunkNetIds.delete(k); this.chunkNetIdsStale.clear(); }
    }
    const chunkIds = this.chunkNetIds;
    // ADR-898: encoded-record cache keyed by (current state object, baseline state object),
    // surviving across ticks (was recreated per replicate): clients/ticks with the same
    // baseline for an entity share one encoding (states are immutable and shared, so identity
    // == equality). Bounded whole-clear; see encCache.
    if (this.encCacheEntries > ENC_CACHE_MAX_ENTRIES) { this.encCache.clear(); this.encCacheEntries = 0; }
    const enc = this.encCache;
    const record = (id: number, es: EntityState, old: EntityState | undefined): EncodedRecord | null => {
      let m = enc.get(es); if (!m) { m = new Map(); enc.set(es, m); }
      const k = old ?? NO_BASE; let r = m.get(k);
      if (r === undefined) {
        // ADR-375: keep the writer itself in the per-tick cache instead of snapshotBits()'s byte copy.
        // The writer is written exactly once, by this call, and never mutated afterwards, so its internal
        // buffer is stable for the rest of the tick; appendWriter() reads it without copying.
        const bw = new BitWriter();
        r = writeEntityRecord(bw, this.schema, id, es, old) ? { w: bw, bits: bw.bitLength, id } : null;
        if (r && r.id !== id) r = null;
        m.set(k, r); this.encCacheEntries++; this.perf.encoded++;
      } else this.perf.shared++;
      return r && r.id === id ? r : null;
    };
    this.perf.encoded = 0; this.perf.shared = 0; this.perf.relevantHits = 0; this.perf.relevantBuilds = 0;
    // ADR-834: maintain curArr, posX, posY incrementally from capChanged/capDeleted + Transform changes
    // instead of wiping and scanning all 6,800+ entities in cur every tick.
    const curArr = this.curArr;
    const staticIds = this.statics?.ids;
    const staticSize = staticIds ? staticIds.size : 0;
    const syncPos = (id: number): void => {
      const e = this.netIds.entityOf(id);
      if (e === undefined) { this.posX[id] = NaN; this.posY[id] = NaN; return; }
      const i = entityIndex(e);
      if (tf.has(i)) { const sl = tf.slot(i); this.posX[id] = tf.data.x[sl]!; this.posY[id] = tf.data.y[sl]!; }
      else { this.posX[id] = NaN; this.posY[id] = NaN; }
    };
    if (!this.curSeeded || staticSize !== this.lastStaticSize) {
      curArr.fill(undefined);
      cur.forEach((es, id) => {
        curArr[id] = staticIds && staticIds.has(id) ? undefined : es;
        syncPos(id);
      });
      this.curSeeded = true;
      this.lastStaticSize = staticSize;
    } else {
      for (let i = 0; i < capDeleted.length; i++) {
        const id = capDeleted[i]!;
        curArr[id] = undefined; this.posX[id] = NaN; this.posY[id] = NaN;
      }
      for (let i = 0; i < capChanged.length; i++) {
        const id = capChanged[i]!;
        const es = cur.get(id);
        curArr[id] = es && !(staticIds && staticIds.has(id)) ? es : undefined;
        syncPos(id);
      }
      // Also catch Transform changes on entities whose Transform is excluded from wire state (if any)
      for (const idx of tf.changedIndices()) {
        if (!ns.has(idx)) continue;
        const id = ns.data.id[ns.slot(idx)]!;
        if (id <= maxId) { const sl = tf.slot(idx); this.posX[id] = tf.data.x[sl]!; this.posY[id] = tf.data.y[sl]!; }
      }
    }
    const stamp = this.stamp;
    for (const s of this.byConn.values()) {
      if (s.direct) continue; // ADR-105: reads the authoritative world in-process
      const seq = ++this.stampSeq;
      const base = s.lastAckTick >= 0 ? s.views.get(s.lastAckTick) : undefined;
      if (!base) s.fullSnapshots++;
      // ADR-734: copy-on-write view (what the client will hold once it decodes this snapshot).
      // Starts as the acked baseline; the first write that actually changes an entry clones
      // it, so unchanged carries (old === es, throttled/deferred keeps) cost a Map.get, and a
      // tick with no effective change stores the baseline Map itself — the tick history then
      // shares Maps instead of retaining a fresh full copy per tick. Stored views are only
      // ever read after their tick (as baselines), never mutated, so sharing is safe.
      let viewMap: LayeredWorldState | undefined;
      const vset = (id: number, es: EntityState): void => {
        // ADR-900: unchanged carries stay out of the overlay even after viewMap exists (the
        // old code set every considered entity once the first change cloned the view, so the
        // overlay held the whole AOI and from() flattened the root every tick). The stored
        // view contents are identical: get(id) already returns es via the baseline.
        if (viewMap ? viewMap.get(id) === es : base?.get(id) === es) return;
        viewMap ??= LayeredWorldState.from(base);
        viewMap.set(id, es);
      };
      const vdel = (id: number): void => {
        if (viewMap ? !viewMap.has(id) : !base?.has(id)) return;
        viewMap ??= LayeredWorldState.from(base);
        viewMap.delete(id);
      };
      // ADR-375: reuse the server-level scratch lists (length-reset, then filled by consider() below).
      // They hold no references past this client iteration: the view Map keeps the EntityStates, not the lists.
      const must = this.replMust, mustEs = this.replMustEs, rest = this.replRest, restEs = this.replRestEs;
      // ADR-734: when the linger pass runs it also collects this client's despawns (same
      // base-order, written at the same point below), saving a second full baseline scan.
      const despawns = this.replDespawns; despawns.length = 0;
      let despawnsFused = false;
      must.length = 0; mustEs.length = 0; rest.length = 0; restEs.length = 0;
      const consider = (id: number, isMust: boolean): void => {
        if (stamp[id] === seq) return; const es0 = curArr[id]; if (!es0) return; stamp[id] = seq;
        let es = es0;
        if (scoped) { const e = this.netIds.entityOf(id); if (e !== undefined) es = this.filterFor(e, es0, s.clientId); }
        const old = base?.get(id);
        if (old === es) { vset(id, es); if (id < s.firstDeferred.length) s.firstDeferred[id] = 0; return; } // ADR-898: change reverted to baseline — no longer deferred
        if (isMust) { must.push(id); mustEs.push(es); } else { rest.push(id); restEs.push(es); }
      };
      for (const e of owned.get(s.clientId) ?? []) { const id = this.netIds.netIdOf(e); if (id !== undefined) consider(id, true); }
      for (const id of globals) consider(id, true);
      if (grid) {
        // ADR-369: cache this client's relevant netIds across ticks. InterestGrid already maintains the client's
        // relevant entity set incrementally; it is unchanged exactly when this tick's entered/left (entities and
        // chunks) are all empty, so a hit skips the per-chunk walk, the entitiesIn() scans and the netId lookups.
        // A netId gained while still inside the AOI (netIds.generation moved) forces a rebuild, as does any AOI
        // change. Order on a hit is the order the list was built in; an entity moving between two chunks that are
        // both still relevant keeps its old position in that order (the set is identical, only the walk order
        // differs) — prioritize() reorders `rest` by distance/staleness anyway, so only ties among equal
        // distance/staleness can come out in a different order, and every entity is still sent.
        const g = grid.grid.get(s.clientId);
        const cached = this.relevantNetIds.get(s.clientId);
        if (g !== undefined && cached !== undefined && cached.gen === this.netIds.generation
          && g.entered.length === 0 && g.left.length === 0 && g.enteredChunks.length === 0 && g.leftChunks.length === 0) {
          this.perf.relevantHits++;
          for (let i = 0; i < cached.ids.length; i++) consider(cached.ids[i]!, false);
        } else {
          this.perf.relevantBuilds++;
          const ids: number[] = [];
          for (const key of g?.chunks ?? []) {
            let chunk = chunkIds.get(key);
            if (!chunk) {
              chunk = [];
              for (const e of grid.membership.entitiesIn(key)) { const id = this.netIds.netIdOf(e); if (id !== undefined) chunk.push(id); }
              chunkIds.set(key, chunk);
            }
            for (let i = 0; i < chunk.length; i++) { ids.push(chunk[i]!); consider(chunk[i]!, false); }
          }
          this.relevantNetIds.set(s.clientId, { ids, gen: this.netIds.generation });
        }
        // entity-level leave hysteresis: held entities just outside the AOI chunks linger instead of despawning
        if (base && this.opts.interestLinger !== false) {
          despawnsFused = true;
          const lo = this.opts.interestLinger ?? {}; const extra = lo.leaveChunks ?? 1; const minT = lo.minTicks ?? Math.round(this.tickHz * 2);
          const vps = viewsOf.get(s.clientId) ?? []; const R0 = grid.grid.radius + grid.grid.hysteresis + extra;
          for (const id of base.keys()) {
            // ADR-900: linger.delete gated on a non-empty linger map (the common case is empty;
            // a delete probe per baseline id per tick was pure overhead). Same end state.
            if (stamp[id] === seq) { if (s.linger.size) s.linger.delete(id); continue; }
            if (!curArr[id]) { if (s.linger.size) s.linger.delete(id); despawns.push(id); continue; }
            const x = this.posX[id]!, y = this.posY[id]!; let keep = false;
            if (x === x) { const cx = Math.floor(x / CHUNK), cy = Math.floor(y / CHUNK);
              for (const v of vps) { const r = (v.r ?? grid.grid.radius) - grid.grid.radius + R0; if (Math.abs(cx - Math.floor(v.x / CHUNK)) <= r && Math.abs(cy - Math.floor(v.y / CHUNK)) <= r) { keep = true; break; } } }
            let until = s.linger.get(id); if (until === undefined) s.linger.set(id, (until = tick + minT));
            if (keep || tick < until) { consider(id, false); s.stats.lingered++; } // expired: entry kept until the despawn is acked (cleanup below), so a lagging ack can't restart it
            else despawns.push(id);
          }
          if (s.linger.size) for (const id of s.linger.keys()) if (!base.has(id)) s.linger.delete(id);
        }
      } else for (const id of cur.keys()) consider(id, false);
      // ---- encode against acked view ----
      const bw = new BitWriter();
      writeHeader(bw, MsgType.Snapshot);
      bw.writeBits(tick, 32); bw.writeBits(base ? s.lastAckTick : NONE_U32, 32);
      bw.writeBits(s.lastProcessedSeq < 0 ? NONE_U32 : s.lastProcessedSeq, 32);
      if (despawnsFused) { for (const id of despawns) { writeDespawn(bw, id); vdel(id); if (id < s.firstDeferred.length) s.firstDeferred[id] = 0; } }
      else if (base) for (const id of base.keys()) if (stamp[id] !== seq || curArr[id] === undefined) { writeDespawn(bw, id); vdel(id); if (id < s.firstDeferred.length) s.firstDeferred[id] = 0; }
      for (let i = 0; i < must.length; i++) {
        const id = must[i]!, es = mustEs[i]!; const r = record(id, es, base?.get(id));
        if (r) bw.appendWriter(r.w); vset(id, es);
        if (id < s.firstDeferred.length) s.firstDeferred[id] = 0; // ADR-898: owned/globals are unbudgeted — sent, deferral over
      }
      if (rest.length > 1 && bw.byteLength < this.budgetBytes) {
        const order = this.prioritize(rest, s, owned.get(s.clientId) ?? [], tick, Math.min(rest.length, prioritizeLimit(this.budgetBytes, this.schema.count))); // ADR-900: head bound budget/16+64 (was /8+64); sent prefix provably identical (see prioritizeLimit)
        // ADR-375: permute through reused scratch instead of rest.slice() / restEs.slice() copies.
        const tmpIds = this.prioTmpIds, tmpEs = this.prioTmpEs;
        tmpIds.length = rest.length; tmpEs.length = rest.length;
        for (let k = 0; k < rest.length; k++) { tmpIds[k] = rest[k]!; tmpEs[k] = restEs[k]!; }
        for (let k = 0; k < order.length; k++) { rest[k] = tmpIds[order[k]!]!; restEs[k] = tmpEs[order[k]!]!; }
      }
      const budgetBits = this.budgetBytes * 8 - 2;
      let deferredThisTick = 0; // ADR-898
      const thr = s.throttle === undefined ? this.opts.distantThrottle : (s.throttle ?? undefined); let vx: number[] | undefined, vy: number[] | undefined;
      if (thr && thr.interval > 1) {
        // ADR-375: no ownedIds Set — the owned entities are already in hand; netIdOf() is a Map lookup.
        vx = []; vy = [];
        for (const e of owned.get(s.clientId) ?? []) { const id = this.netIds.netIdOf(e); if (id === undefined) continue; const x = this.posX[id]; if (x !== undefined && !Number.isNaN(x)) { vx.push(x); vy.push(this.posY[id]!); } }
        if (!vx.length) vx = undefined;
      }
      for (let i = 0; i < rest.length; i++) {
        const id = rest[i]!, es = restEs[i]!; const old = base?.get(id);
        if (vx && old && thr && id < s.lastSent.length && s.lastSent[id]! > 0 && tick + 1 - s.lastSent[id]! < thr.interval) {
          const x = this.posX[id]; const near2 = thr.nearTiles * thr.nearTiles;
          if (x !== undefined && !Number.isNaN(x)) {
            let far = true; for (let k = 0; k < vx.length; k++) { const dx = x - vx[k]!, dy = this.posY[id]! - vy![k]!; if (dx * dx + dy * dy <= near2) { far = false; break; } }
            if (far) { vset(id, old); s.stats.throttled++; continue; }
          }
        }
        const r = record(id, es, old);
        if (!r) { vset(id, es); if (id < s.firstDeferred.length) s.firstDeferred[id] = 0; continue; }
        if (bw.bitLength + r.bits > budgetBits) {
          // defer this and everything after it: the client keeps its baseline value / does not get the spawn yet
          // ADR-898: stamp firstDeferred (once, until sent) so staleness ages from the first
          // deferral — a never-sent entity no longer sits at stale=1 behind near churn forever.
          // Supersede-safe: only the latest state vs the acked baseline is ever encoded/sent;
          // the baseline view entry is kept exactly as before (viewMap invariant untouched).
          for (let j = i; j < rest.length; j++) {
            const did = rest[j]!; const o = base?.get(did); if (o) vset(did, o);
            if (did >= s.firstDeferred.length) { const g = new Int32Array(Math.max(did + 1, s.firstDeferred.length * 2, 256)); g.set(s.firstDeferred); s.firstDeferred = g; }
            if (!s.firstDeferred[did]) s.firstDeferred[did] = tick + 1;
          }
          s.stats.deferred += rest.length - i;
          deferredThisTick = rest.length - i;
          break;
        }
        bw.appendWriter(r.w); vset(id, es);
        if (id >= s.lastSent.length) { const g = new Int32Array(Math.max(id + 1, s.lastSent.length * 2)); g.set(s.lastSent); s.lastSent = g; }
        s.lastSent[id] = tick + 1;
        if (id < s.firstDeferred.length) s.firstDeferred[id] = 0; // ADR-898: sent — deferral over
      }
      // ADR-898 live backlog telemetry: distinct outstanding + oldest age, pruned of the dead.
      // Scans only while a backlog exists (firstDeferred is empty in the common case).
      // ADR-899: also prune zombies — an entity deferred while in the AOI, then gone from the
      // considered set (stamp !== seq: left the AOI past linger) with nothing in the acked
      // baseline (never sent, or its despawn already acked) can never be sent or despawned
      // from here; its stamp only inflated distinct/oldest forever and kept this scan running
      // every tick. If it re-enters the AOI it defers afresh from that tick.
      s.stats.deferredLastTick = deferredThisTick;
      if (deferredThisTick > 0 || s.stats.deferredDistinct > 0) {
        let distinct = 0, oldest = 0; const fd = s.firstDeferred;
        for (let id = 0; id < fd.length; id++) {
          const since = fd[id]!; if (!since) continue;
          if (id >= curArr.length || curArr[id] === undefined) { fd[id] = 0; continue; } // died / went static while deferred
          if (stamp[id] !== seq && !base?.has(id)) { fd[id] = 0; continue; } // ADR-899 zombie prune (above)
          distinct++; const age = tick + 1 - since; if (age > oldest) oldest = age;
        }
        s.stats.deferredDistinct = distinct; s.stats.oldestDeferredAgeTicks = oldest;
      }
      writeEnd(bw);
      s.views.set(tick, viewMap ?? base ?? new Map<number, EntityState>());
      for (const t of s.views.keys()) if (t < s.lastAckTick || t <= tick - this.historySize) s.views.delete(t);
      const bytes = bw.finish(); s.lastSnapshotBytes = bytes.length; s.stats.bytesSent += bytes.length;
      this.opts.transport.send(s.conn!, bytes, "unreliable");
      this.flushEvents(s, tick);
      if (this.statics) {
        const rel = grid ? (grid.grid.get(s.clientId)?.chunks ?? NO_CHUNKS) : undefined;
        // ADR-547: entry burst — a fresh client streams its AOI at the burst budget until the
        // window (ticks), the total-byte cap, or the AOI itself runs out; the steady budget (and
        // the separate 16 KiB snapshot budget) apply after that. The cap is enforced by shrinking
        // the budget to the bytes left under it, so one burst tick can overshoot the cap by at
        // most one entity record — and the burst never throttles below the steady budget: once
        // less than one steady tick is left under the cap, the burst ends and the steady budget
        // applies (a sub-steady budget would stall the stream until the window expired).
        const burstLeft = this.entryBurstTotalBytes - s.staticBurstBytes;
        const bursting = tick < s.staticBurstUntilTick && burstLeft >= this.staticBudgetBytes;
        const staticBudget = bursting ? Math.min(Math.max(this.entryBurstBytes, this.staticBudgetBytes), burstLeft) : this.staticBudgetBytes;
        const msg = this.statics.build(s.static, tick, rel, viewsOf.get(s.clientId) ?? [], staticBudget);
        if (msg) { if (bursting) s.staticBurstBytes += msg.length; s.stats.bytesSent += msg.length; this.opts.transport.send(s.conn!, msg, "reliable"); }
      }
    }
    this.perf.sendMs = now() - t1;
    this.pings();
  }

  /**
   * Order by distance to the client's owned entities, discounted by staleness (ticks since last sent).
   * ADR-375: all working storage is reused server-level scratch — the old code allocated a Float64Array,
   * an order array, a sorted score copy, and head/tail arrays (+ a concat copy) per client per tick.
   * Returns the reused prioOrder buffer: only the first `ids.length` entries are valid, and the caller
   * must consume it before the next prioritize() call. The order produced is identical to the old code:
   * same scores, same stable sort, same threshold/head/tail partition (including ties at the threshold,
   * which fill `head` in index order until `limit`, with the rest in `tail` in index order).
   */
  private prioritize(ids: number[], s: SessionState, owned: Entity[], tick: number, limit = ids.length): number[] {
    const w = this.world; const tf = w.store(Transform); const px = this.posX, py = this.posY;
    const n = ids.length;
    const cx = this.prioCx, cy = this.prioCy; cx.length = 0; cy.length = 0;
    for (const e of owned) { const i = entityIndex(e); if (tf.has(i)) { const sl = tf.slot(i); cx.push(tf.data.x[sl]!); cy.push(tf.data.y[sl]!); } }
    if (this.prioScore.length < n) { const c = Math.max(n, (this.prioScore.length || 64) * 2); this.prioScore = new Float64Array(c); this.prioSorted = new Float64Array(c); }
    const score = this.prioScore;
    for (let k = 0; k < n; k++) {
      const id = ids[k]!; let d2 = 0;
      const x = id < px.length ? px[id]! : NaN, y = id < py.length ? py[id]! : NaN;
      if (cx.length && x === x) {
        d2 = Infinity;
        for (let c = 0; c < cx.length; c++) { const dx = x - cx[c]!, dy = y - cy[c]!; const d = dx * dx + dy * dy; if (d < d2) d2 = d; }
      }
      const ls = id < s.lastSent.length ? s.lastSent[id]! : 0;
      const fd = id < s.firstDeferred.length ? s.firstDeferred[id]! : 0;
      // ADR-898 starvation fix: staleness ages from the earlier of last-sent and first-deferred.
      // A never-sent entity used to read stale=1 forever (lastSent only set on send), so far
      // spawns deferred indefinitely under near churn; now score = d2/stale^2 falls without
      // bound as the deferral ages, guaranteeing eventual head-of-queue (bounded age for any
      // fixed churn distance/budget).
      const basis = ls && fd ? Math.min(ls, fd) : ls || fd;
      const stale = basis ? tick + 1 - basis : 1;
      score[k] = d2 / (stale * stale);
    }
    const order = this.prioOrder; order.length = n;
    for (let k = 0; k < n; k++) order[k] = k;
    if (limit <= 0) return order; // old code: threshold undefined, every index lands in `tail` in order
    if (limit >= n) { order.sort((a, b) => score[a]! - score[b]!); return order; }
    // Only the first ~limit can fit the budget: find the score threshold with a typed-array sort, fully order just those.
    const sorted = this.prioSorted; sorted.set(score.subarray(0, n)); sorted.subarray(0, n).sort();
    const thr = sorted[limit - 1]!;
    const head = this.prioHead, tail = this.prioTail; head.length = 0; tail.length = 0;
    for (let k = 0; k < n; k++) (score[k]! <= thr && head.length < limit ? head : tail).push(k);
    head.sort((a, b) => score[a]! - score[b]!);
    for (let k = 0; k < head.length; k++) order[k] = head[k]!;
    for (let k = 0; k < tail.length; k++) order[head.length + k] = tail[k]!;
    return order;
  }

  private flushEvents(s: SessionState, tick: number): void {
    if (!s.events.length) return;
    for (const reliable of [true, false]) {
      const list = s.events.filter((e) => e.reliable === reliable); if (!list.length) continue;
      const w = new BitWriter(); writeHeader(w, MsgType.Events); w.writeBits(tick, 32); w.writeVarUint(list.length);
      for (const ev of list) { w.writeVarUint(this.events.id(ev.def)); writePayload(w, ev.def, ev.payload); }
      this.opts.transport.send(s.conn!, w.finish(), reliable ? "reliable" : "unreliable");
    }
    s.events.length = 0;
  }
}

/** ADR-375: the cached record keeps its writer (written once, never mutated after) so appendWriter() can read it without a snapshotBits() byte copy. */
interface EncodedRecord { w: BitWriter; bits: number; id: number }
/**
 * ADR-900: how much of `rest` prioritize() fully sorts. The sent records are a prefix of the
 * sorted head (encoding stops at the budget), so the head only needs to cover every record
 * that can possibly fit. A Change record is at least 2 (kind) + 8 (varuint) + 2*schemaCount
 * mask bits; a Spawn at least 2 + 8 + schemaCount. So at most floor(budgetBits / minRecordBits)
 * rest records can ever be sent (must/despawn/header bytes only shrink that), and a head of
 * that many + 1 makes the sent prefix — and every snapshot byte — identical to a full sort.
 * The budget/16+64 term is the shipped-config bound (16 KiB -> 1088, vs ~550 fittable at the
 * 113-component schema and the old /8+64 = 2112 head); the fittable term keeps the proof
 * valid for small schemas / large budgets where records can be tiny.
 */
export function prioritizeLimit(budgetBytes: number, schemaCount: number): number {
  const minRecordBits = 10 + schemaCount; // spawn mask bound (change masks are 2x, never smaller)
  const fittable = Math.floor((budgetBytes * 8) / Math.max(1, minRecordBits)) + 1;
  return Math.max((budgetBytes >> 4) + 64, fittable);
}
const NO_BASE = Symbol("full");
const NO_CHUNKS: ReadonlySet<string> = new Set();
const now = (): number => (globalThis as { performance?: { now(): number } }).performance?.now() ?? 0;
