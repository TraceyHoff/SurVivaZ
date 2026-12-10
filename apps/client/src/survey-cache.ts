/**
 * ADR-712: persistent survey cache. A finished relief survey is 64 KB of samples;
 * storing it per seed in localStorage makes re-opening the seed screen (or coming
 * back after entering the world) instant instead of paying the generator sweep
 * again. Entries are stamped with the build hash — any new build invalidates
 * them, so a stored survey can never disagree with the world the current build
 * generates. Only the most recent seed is retained (all of its strides), which
 * bounds storage to a few hundred KB. All access is best-effort: quota errors,
 * private mode, or corrupt entries simply miss the cache.
 */
import { PREVIEW, SURVEY_STRIDES, type WorldPreview } from "@engine/world";
import { BUILD_HASH } from "./error-log.js";

const INDEX_KEY = "survivaz.survey.index";
const keyFor = (seed: number, stride: number): string => `survivaz.survey.${seed}.${stride}`;

interface StoredSurvey { v: string; tiles: string; heights: string }

function storage(): Storage | undefined {
  try { return typeof localStorage !== "undefined" ? localStorage : undefined; } catch { return undefined; }
}

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function loadStoredSurvey(seed: number, stride: number): WorldPreview | undefined {
  const st = storage(); if (!st) return undefined;
  try {
    const raw = st.getItem(keyFor(seed, stride));
    if (!raw) return undefined;
    const d = JSON.parse(raw) as StoredSurvey;
    if (d.v !== BUILD_HASH) return undefined;
    const n = PREVIEW.width * PREVIEW.height;
    const tb = fromB64(d.tiles), hb = fromB64(d.heights);
    if (tb.length !== n * 2 || hb.length !== n * 2) return undefined;
    const tiles = new Uint16Array(tb.buffer, 0, n);
    const heights = new Int16Array(hb.buffer, 0, n);
    const origin = -(PREVIEW.width * stride) / 2;
    return { seed, tiles, heights, stride, x: origin, y: origin };
  } catch { return undefined; }
}

export function storeSurvey(seed: number, stride: number, p: WorldPreview): void {
  const st = storage(); if (!st) return;
  try {
    // retain only the latest seed: drop every stored survey for other seeds
    const prev = st.getItem(INDEX_KEY);
    if (prev && Number(prev) !== seed) {
      const old = Number(prev);
      for (const s of SURVEY_STRIDES) st.removeItem(keyFor(old, s));
    }
    const d: StoredSurvey = {
      v: BUILD_HASH,
      tiles: toB64(new Uint8Array(p.tiles.buffer, p.tiles.byteOffset, p.tiles.byteLength)),
      heights: toB64(new Uint8Array(p.heights.buffer, p.heights.byteOffset, p.heights.byteLength)),
    };
    st.setItem(keyFor(seed, stride), JSON.stringify(d));
    st.setItem(INDEX_KEY, String(seed));
  } catch { /* quota / private mode: the in-memory cache still serves this session */ }
}
