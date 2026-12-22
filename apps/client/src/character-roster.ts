/**
 * ADR-851: the main-menu character roster. Characters used to live only per save
 * (mode + slot, ADR-114's `survivaz.character.<kind>.<slot>`); the roster is the player's
 * own stable of characters, created and edited on the main menu (Characters screen) and
 * independent of any world. Entering a game requires a selected roster character; at
 * entry the selection is written through the per-slot store (saveCharacter), so the
 * SetAppearance / server checkAppearance flow downstream is exactly ADR-114's.
 *
 * Storage (this browser's localStorage only — per device, like saves; phone and Xbox
 * have separate rosters, no sync exists):
 *   survivaz.characters.v1        { v: 1, migrated?: boolean, characters: RosterCharacter[] }
 *   survivaz.character.selected   the selected roster id
 *   survivaz.character.lastEntry  the roster id applied at the most recent world entry
 *                                 (the in-game "Edit character" target at the next menu)
 * Corrupt or absent data reads as an empty roster — never a crash (loadCharacter's
 * defensive pattern). One-time migration imports existing per-slot characters so
 * nobody's ADR-114 character is lost.
 */
import { SLOT_COUNT, SKIN_TONE_SCHEME } from "@engine/core";
import { loadCharacter, migrateStoredSkin, saveCharacter, type CharacterSaveKind, type StoredCharacter } from "./character-creator.js";

export const ROSTER_KEY = "survivaz.characters.v1";
export const ROSTER_SELECTED_KEY = "survivaz.character.selected";
export const LAST_ENTRY_KEY = "survivaz.character.lastEntry";
/** The roster cap, named in the Characters UI when full. */
export const ROSTER_CAP = 12;

export interface RosterCharacter extends StoredCharacter { id: string; stats?: RosterStats }

/**
 * ADR-853: per-character play stats, stamped at world entry and accumulated while
 * in-world (see main.ts's play-time tracker). Optional throughout: characters created
 * before ADR-853 (or never played) have no stats and render name-only. Per-device
 * local, like the rest of the roster.
 */
export interface RosterStats {
  /** The mode of the most recent world entry. */
  lastMode: "singleplayer" | "multiplayer";
  /** The world seed of the most recent entry. */
  lastSeed: number;
  /** Character level (Progression) snapshotted at entry / last flush; absent when unreadable. */
  level?: number;
  /** Total in-world milliseconds across all sessions with this character. */
  totalPlayMs: number;
}
interface RosterPayload { v: 1; migrated?: boolean; characters: RosterCharacter[] }

type RosterStore = Pick<Storage, "getItem" | "setItem" | "removeItem"> & Partial<Pick<Storage, "key" | "length">>;
const defStore = (): RosterStore | undefined => { try { return localStorage; } catch { return undefined; } };

let idCounter = 0;
/** Stable unique roster id (crypto.randomUUID where available). */
export function newRosterId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `r${Date.now().toString(36)}${(++idCounter).toString(36)}${Math.floor(Math.random() * 0xffffffff).toString(36)}`;
}

const validStats = (s: unknown): RosterStats | undefined => {
  const v = s as RosterStats | null;
  if (!(v && (v.lastMode === "singleplayer" || v.lastMode === "multiplayer") && typeof v.lastSeed === "number" && Number.isFinite(v.lastSeed)
    && typeof v.totalPlayMs === "number" && Number.isFinite(v.totalPlayMs) && v.totalPlayMs >= 0)) return undefined;
  return { lastMode: v.lastMode, lastSeed: Math.trunc(v.lastSeed), totalPlayMs: Math.max(0, Math.trunc(v.totalPlayMs)),
    ...(typeof v.level === "number" && Number.isFinite(v.level) && v.level >= 0 ? { level: Math.trunc(v.level) } : {}) };
};

const validEntry = (e: unknown): RosterCharacter | undefined => {
  const c = e as RosterCharacter | null;
  if (!(c && typeof c.id === "string" && c.id && typeof c.name === "string" && Array.isArray(c.appearance?.parts) && c.appearance.parts.length === SLOT_COUNT)) return undefined;
  const stats = c.stats !== undefined ? validStats(c.stats) : undefined;
  return { v: 1, id: c.id, name: c.name, appearance: c.appearance, ...(c.skinScheme !== undefined ? { skinScheme: c.skinScheme } : {}), ...(stats ? { stats } : {}) };
};

const readPayload = (st: RosterStore): RosterPayload | undefined => {
  try {
    const raw = st.getItem(ROSTER_KEY); if (!raw) return undefined;
    const p = JSON.parse(raw) as RosterPayload | null;
    return p && p.v === 1 && Array.isArray(p.characters) ? p : undefined;
  } catch { return undefined; }
};

const writePayload = (st: RosterStore, characters: readonly RosterCharacter[], migrated: boolean): void => {
  try { st.setItem(ROSTER_KEY, JSON.stringify({ v: 1, migrated, characters: characters.map((c) => ({ ...c, skinScheme: SKIN_TONE_SCHEME })) } satisfies RosterPayload)); } catch { /* private mode */ }
};

/** ADR-851 one-time migration: import per-slot characters (ADR-114 keys) into the roster.
 * Returns false when the store cannot be enumerated (the scan retries on a later load). */
function importLegacyCharacters(st: RosterStore, into: RosterCharacter[]): boolean {
  if (typeof st.key !== "function" || typeof st.length !== "number") return false;
  const seen = new Set(into.map((c) => `${c.name}\n${JSON.stringify(c.appearance)}`));
  const keys: string[] = [];
  for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k) keys.push(k); }
  for (const k of keys) {
    const m = /^survivaz\.character\.(singleplayer|hosted|remote)\.(.+)$/.exec(k);
    if (!m || into.length >= ROSTER_CAP) continue;
    const c = loadCharacter(m[1] as CharacterSaveKind, m[2]!, st);
    if (!c) continue;
    const dedupe = `${c.name}\n${JSON.stringify(c.appearance)}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    into.push({ ...c, id: newRosterId() });
  }
  return true;
}

/** The roster, validated + skin-migrated; runs the one-time legacy import on first load. */
export function loadRoster(st: RosterStore | undefined = defStore()): RosterCharacter[] {
  if (!st) return [];
  const payload = readPayload(st);
  let chars: RosterCharacter[] = [];
  let dirty = false;
  for (const e of payload?.characters ?? []) {
    const v = validEntry(e);
    if (v) chars.push(v); else dirty = true;
  }
  if (chars.length > ROSTER_CAP) { chars = chars.slice(0, ROSTER_CAP); dirty = true; }
  chars = chars.map((c) => {
    if ((c.skinScheme ?? 0) >= SKIN_TONE_SCHEME) return c;
    dirty = true;
    return { ...migrateStoredSkin(c), id: c.id };
  });
  let migrated = payload?.migrated === true;
  if (!migrated && importLegacyCharacters(st, chars)) { migrated = true; dirty = true; }
  if (dirty) writePayload(st, chars, migrated);
  return chars;
}

const saveRoster = (st: RosterStore, chars: readonly RosterCharacter[]): void => {
  writePayload(st, chars, readPayload(st)?.migrated === true);
};

/** Adds a character (fresh id assigned); undefined when the roster is full. */
export function addToRoster(char: StoredCharacter, st: RosterStore | undefined = defStore()): RosterCharacter | undefined {
  if (!st) return undefined;
  const chars = loadRoster(st);
  if (chars.length >= ROSTER_CAP) return undefined;
  const entry: RosterCharacter = { v: 1, id: newRosterId(), name: char.name, appearance: char.appearance, skinScheme: SKIN_TONE_SCHEME };
  chars.push(entry); saveRoster(st, chars);
  return entry;
}

/** Replaces the roster entry `id` with an edited character (id kept). False when absent. */
export function updateRosterCharacter(id: string, char: StoredCharacter, st: RosterStore | undefined = defStore()): boolean {
  if (!st) return false;
  const chars = loadRoster(st);
  const i = chars.findIndex((c) => c.id === id);
  if (i < 0) return false;
  // ADR-853: an edit replaces name/appearance only — accumulated play stats survive it.
  chars[i] = { v: 1, id, name: char.name, appearance: char.appearance, skinScheme: SKIN_TONE_SCHEME, ...(chars[i]!.stats ? { stats: chars[i]!.stats } : {}) };
  saveRoster(st, chars);
  return true;
}

/** Removes a roster entry; clears the selection / last-entry pointers if they named it. */
export function removeFromRoster(id: string, st: RosterStore | undefined = defStore()): boolean {
  if (!st) return false;
  const chars = loadRoster(st);
  const next = chars.filter((c) => c.id !== id);
  if (next.length === chars.length) return false;
  saveRoster(st, next);
  try {
    if (st.getItem(ROSTER_SELECTED_KEY) === id) st.removeItem(ROSTER_SELECTED_KEY);
    if (st.getItem(LAST_ENTRY_KEY) === id) st.removeItem(LAST_ENTRY_KEY);
  } catch { /* ignore */ }
  return true;
}

export function selectedRosterId(st: RosterStore | undefined = defStore()): string | undefined {
  try { return st?.getItem(ROSTER_SELECTED_KEY) ?? undefined; } catch { return undefined; }
}

/** Selects a roster character (must exist), or clears the selection with undefined. */
export function selectRosterCharacter(id: string | undefined, st: RosterStore | undefined = defStore()): boolean {
  if (!st) return false;
  try {
    if (id === undefined) { st.removeItem(ROSTER_SELECTED_KEY); return true; }
    if (!loadRoster(st).some((c) => c.id === id)) return false;
    st.setItem(ROSTER_SELECTED_KEY, id);
    return true;
  } catch { return false; }
}

/** The selected roster character; a selection pointing at a deleted entry is cleared. */
export function selectedRosterCharacter(st: RosterStore | undefined = defStore()): RosterCharacter | undefined {
  if (!st) return undefined;
  const id = selectedRosterId(st);
  if (!id) return undefined;
  const found = loadRoster(st).find((c) => c.id === id);
  if (!found) { try { st.removeItem(ROSTER_SELECTED_KEY); } catch { /* ignore */ } return undefined; }
  return found;
}

/**
 * Entry-time application (ADR-851): the roster is the source at entry time only — the
 * selected character is written through the ADR-114 per-slot store, so SetAppearance on
 * join and the server's checkAppearance see exactly the old flow's character. Records
 * the entry in LAST_ENTRY_KEY for the in-game Edit character path. Returns the applied
 * per-slot character (no roster id — the slot store never carried one).
 */
export function applyRosterCharacterToSlot(kind: CharacterSaveKind, slot: string, char: RosterCharacter, st: RosterStore | undefined = defStore()): StoredCharacter {
  const applied: StoredCharacter = { v: 1, name: char.name, appearance: char.appearance, skinScheme: SKIN_TONE_SCHEME };
  if (st) {
    saveCharacter(kind, slot, applied, st);
    try { st.setItem(LAST_ENTRY_KEY, char.id); } catch { /* ignore */ }
  }
  return applied;
}

/**
 * ADR-853: stamp a world entry onto a character's stats — mode + seed of the world just
 * entered, plus the level snapshot when the caller could read one. Accumulated play
 * time is preserved. False when the id is not in the roster (deleted mid-session).
 */
export function recordRosterEntry(id: string, entry: { lastMode: RosterStats["lastMode"]; lastSeed: number; level?: number }, st: RosterStore | undefined = defStore()): boolean {
  if (!st) return false;
  const chars = loadRoster(st);
  const c = chars.find((x) => x.id === id);
  if (!c) return false;
  c.stats = { lastMode: entry.lastMode, lastSeed: Math.trunc(entry.lastSeed), totalPlayMs: c.stats?.totalPlayMs ?? 0,
    ...(entry.level !== undefined ? { level: entry.level } : c.stats?.level !== undefined ? { level: c.stats.level } : {}) };
  saveRoster(st, chars);
  return true;
}

/**
 * ADR-853: accumulate in-world time onto a character's stats (the session tracker in
 * main.ts flushes deltas here periodically and on page hide/leave, so a crash loses at
 * most one flush interval). The level snapshot refreshes when provided. False when the
 * id is not in the roster.
 */
export function addRosterPlayTime(id: string, deltaMs: number, level?: number, st: RosterStore | undefined = defStore()): boolean {
  if (!st || !(deltaMs > 0)) return false;
  const chars = loadRoster(st);
  const c = chars.find((x) => x.id === id);
  if (!c?.stats) return false;
  c.stats = { ...c.stats, totalPlayMs: c.stats.totalPlayMs + Math.trunc(deltaMs), ...(level !== undefined ? { level } : {}) };
  saveRoster(st, chars);
  return true;
}

/** ADR-853: compact play-time for the roster row ("45 m", "3 h 20 m", "26 h 5 m"). */
export function formatPlayTime(totalPlayMs: number): string {
  const mins = Math.floor(Math.max(0, totalPlayMs) / 60000);
  const h = Math.floor(mins / 60), m = mins % 60;
  return h > 0 ? `${h} h ${m} m` : `${m} m`;
}
