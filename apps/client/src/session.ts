/** Client network session: NetClient over WebSocket, account claim/restore, RTT. No DOM (testable headless). */
import { World, type Entity } from "@engine/core";
import { NetClient, NetRejectedError, WebSocketClientTransport, type ClientTransport, type NamedHashes, type WebSocketCtor } from "@engine/net";
import { AccountAssigned, ClaimAccount, SetName, nameToWords, tokenToWords, wordsToToken } from "@engine/persist";
import { applyDemoInput, VEHICLE_CLIENT_OPTIONS, installDemoWorld, DEMO_COMMANDS, DEMO_EVENTS, gameplayNet, DevPetKit, DeleteMyProgressCmd, DELETE_PROGRESS_CONFIRM, Ping, Pong, ProgressDeleted } from "@engine/server/protocol";

/** Minimal storage (localStorage in the browser, a Map in tests). */
export interface KeyValue { getItem(k: string): string | null; setItem(k: string, v: string): void }
/** Session detail when a P2P host leaves (tab close or Leave). */
export const HOST_ENDED = "Host ended the session";
export type SessionStatus = "idle" | "connecting" | "connected" | "disconnected" | "error";

export interface SessionOptions {
  storage: KeyValue;
  /** Storage namespace so two tabs/players on one origin keep separate accounts (e.g. ?player=2). */
  slot: string;
  /** Per-tick input for NetClient (e.g. an @engine/input InputFrame mapped to buttons + v2 fields). */
  sampleInput?: () => { buttons: number; aimX: number; aimY: number };
  /** Buttons-only shortcut (tests, bots); used when sampleInput is absent. */
  sampleButtons?: () => number;
  now?: () => number;
  wsCtor?: WebSocketCtor;
  /** Extra handshake hashes, awaited at connect (ADR-245: { cosmetics } once the art pack's catalog is loaded). */
  hashes?: () => Promise<NamedHashes | undefined> | NamedHashes | undefined;
}

/** ADR-846: non-critical entity spawns + despawns applied per frame (a post-entry AOI wave of hundreds spread over a few frames instead of one 100-200 ms task). */
export const CLIENT_STRUCTURAL_PER_FRAME = 48;

export class ClientSession {
  status: SessionStatus = "idle";
  detail = "";
  rttMs: number | undefined;
  restored = false;
  world: World | undefined;
  client: NetClient | undefined;
  /** Fired when the connection closes without a local disconnect() (detail = HOST_ENDED for a P2P host leaving). */
  onEnded: ((detail: string) => void) | undefined;
  /**
   * Fired when the server confirms "delete my progress" (ADR-099). The account token is kept (it is per slot and shared by
   * every server you play on); this server no longer has a record for it, so reconnecting starts a fresh character.
   */
  onProgressDeleted: (() => void) | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  constructor(private readonly o: SessionOptions) {}

  private key(k: string): string { return `engine.${k}.${this.o.slot}`; }
  get account(): string | null { return this.o.storage.getItem(this.key("account")); }
  get savedUrl(): string | null { return this.o.storage.getItem(this.key("server")); }
  get savedName(): string | null { return this.o.storage.getItem(this.key("name")); }

  /** Owned (locally predicted) player entity, if spawned. */
  get player(): Entity | undefined { const w = this.world; if (!w) return undefined; for (const e of w.predicted) return e; return undefined; }

  /** Connects with a fresh World (returned) so a reconnect never stacks net systems on an old world. */
  /** `transport` overrides the WebSocket (e.g. the in-browser local server's loopback; `url` is then a label). */
  async connect(url: string, name: string, transportOverride?: ClientTransport): Promise<World> {
    const hashes = this.o.hashes ? await this.o.hashes() : undefined; // before disconnect: the rest stays synchronous
    this.disconnect();
    this.o.storage.setItem(this.key("server"), url); this.o.storage.setItem(this.key("name"), name);
    const world = new World({ seed: 1 }); installDemoWorld(world, "client");
    const transport = transportOverride ?? new WebSocketClientTransport(url, this.o.wsCtor);
    const client = new NetClient({
      world, transport, commands: DEMO_COMMANDS, events: DEMO_EVENTS, ...(hashes ? { hashes } : {}),
      sampleInput: () => this.o.sampleInput?.() ?? { buttons: this.o.sampleButtons?.() ?? 0, aimX: 0, aimY: 0 },
      maxStructuralPerFrame: CLIENT_STRUCTURAL_PER_FRAME, // ADR-846
      ...VEHICLE_CLIENT_OPTIONS, applyInput: (w, e, cmd) => applyDemoInput(w, e, cmd),
    });
    this.world = world; this.client = client; this.status = "connecting"; this.detail = url; this.rttMs = undefined; this.restored = false;
    const now = this.o.now ?? (() => performance.now());
    client.onEvent(AccountAssigned, (p) => { this.o.storage.setItem(this.key("account"), wordsToToken(p)); this.restored = p.restored === 1; });
    client.onEvent(ProgressDeleted, () => { if (this.client === client) this.onProgressDeleted?.(); });
    client.onEvent(Pong, (p) => { this.rttMs = ((Math.round(now()) >>> 0) - p.t) >>> 0; });
    transport.onClose(() => {
      if (this.client !== client) return;
      const reason = (transport as { closeReason?: string }).closeReason; // RtcClientTransport (P2P)
      this.status = "disconnected"; this.detail = reason === "host-ended" ? HOST_ENDED : reason === "connection-lost" ? "lost connection to the host" : "connection closed"; this.stopPing();
      this.onEnded?.(this.detail);
    });
    try {
      await client.connect();
    } catch (e) {
      this.status = "error"; this.detail = e instanceof NetRejectedError ? e.message : String(e instanceof Error ? e.message : e);
      throw e;
    }
    this.status = "connected"; this.detail = url;
    const acct = this.account;
    client.sendCommand(ClaimAccount, acct && /^[0-9a-f]{32}$/.test(acct) ? tokenToWords(acct) : { t0: 0, t1: 0, t2: 0, t3: 0 });
    if (name) client.sendCommand(SetName, nameToWords(name));
    this.pingTimer = setInterval(() => { if (client.connected) client.sendCommand(Ping, { t: Math.round(now()) >>> 0 }); }, 1000);
    return world;
  }
  /** ADR-642: (re)send the player's display name. The build-first flow connects before character creation
   * runs, so a brand-new character's name only exists afterwards; SetName is idempotent server-side. */
  setName(name: string): void {
    const c = this.client; if (!c?.connected || !name) return;
    try { c.sendCommand(SetName, nameToWords(name)); } catch { /* a dead link surfaces through the session status */ }
  }
  /** Asks the server to delete this account's progress there (character, inventory, look, memberships). */
  deleteMyProgress(): boolean {
    const c = this.client; if (!c?.connected) return false;
    try { return c.sendCommand(gameplayNet(DeleteMyProgressCmd), { confirm: DELETE_PROGRESS_CONFIRM }) !== false; } catch { return false; }
  }
  /** ADR-145 QA (`?dev=sandbox`): ask a DEV_SANDBOX server for the pet kit (treats + a dachshund next to me). */
  devPetKit(): boolean { const c = this.client; if (!c?.connected) return false; try { return c.sendCommand(DevPetKit, { v: 1 }) !== false; } catch { return false; } }
  /** Call every frame after stepping the world: delivers events (account, pong). */
  poll(): void { this.client?.pollEvents(Infinity); }
  disconnect(): void {
    this.stopPing();
    const c = this.client; this.client = undefined;
    if (c) { c.close(); this.status = "disconnected"; this.detail = "disconnected"; }
  }
  private stopPing(): void { if (this.pingTimer) clearInterval(this.pingTimer); this.pingTimer = undefined; }
}
